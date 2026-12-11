// Version 3 checkpoint for the V3 stats indexer.
//
// Recent swaps are stored as both deltas. Swaps that fall behind the 7-day
// window are rolled once into all-time aggregates (exact 1e18 stable units).
// aggregatedThroughBlock stays at or before the replay start, so the 64-block
// overlap is never added twice. A version 2 file, a bad aggregate, or a bad
// checksum is discarded and the caller rebuilds from the factory block.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { getAddress } from "ethers";
import { stableLegs } from "./volume.mjs";
import { CHAIN_ID, FACTORY, DEPLOY, STABLE_ANCHOR } from "./network.mjs";
export { CHAIN_ID, FACTORY, DEPLOY };

export const VERSION = STABLE_ANCHOR ? 4 : 3; // Stable-anchor networks store fee tiers. Base stays on version 4.
export const OVERLAP = 64;

const MAX_INT = (1n << 255n) - 1n;
const BODY_KEYS = ["version", "chainId", "factory", "deployBlock", "cursor", "anchor", "counts", "pools", "swaps", "aggregates"];
if (STABLE_ANCHOR) BODY_KEYS.push("feeTiers");
const AGG_KEYS = ["aggregatedThroughBlock", "volume1e18", "fees1e18", "swaps", "unpricedSwaps", "unpricedFeesByToken"];
const POOL_KEYS = ["address", "token0", "token1", "fee", "tickSpacing", "createdBlock"];
const SWAP_KEYS = ["block", "pool", "tx", "logIndex", "amount0", "amount1", "stable0", "stable1"];

export function emptyAggregates() {
  return {
    aggregatedThroughBlock: DEPLOY - 1,
    volume1e18: "0",
    fees1e18: "0",
    swaps: 0,
    unpricedSwaps: 0,
    unpricedFeesByToken: {}
  };
}

export function emptyState() {
  return {
    version: VERSION,
    chainId: CHAIN_ID,
    factory: FACTORY,
    deployBlock: DEPLOY,
    cursor: DEPLOY - 1,
    anchor: null,
    counts: { pools: 0, swaps: 0 },
    pools: [],
    ...(STABLE_ANCHOR ? { feeTiers: [] } : {}),
    swaps: [],
    aggregates: emptyAggregates()
  };
}

function unexpected(obj, keys) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "not an object";
  const extra = Object.keys(obj).filter((key) => !keys.includes(key));
  return extra.length ? "unexpected field " + extra[0] : "";
}

function address(value) {
  try { return getAddress(value); }
  catch { return ""; }
}

function intString(value, signed) {
  if (typeof value !== "string") return null;
  const pattern = signed ? /^-?(0|[1-9]\d*)$/ : /^(0|[1-9]\d*)$/;
  if (!pattern.test(value)) return null;
  if (value === "-0") return null;
  try {
    const n = BigInt(value);
    if (n > MAX_INT || n < -MAX_INT) return null;
    return n;
  } catch {
    return null;
  }
}

function safeInt(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

// Returns "" when the in-memory state is valid, otherwise a short reason.
export function validateState(state) {
  const extra = unexpected(state, BODY_KEYS);
  if (extra) return extra;
  if (state.version !== VERSION) return "unsupported checkpoint version";
  if (state.chainId !== CHAIN_ID) return "wrong chain";
  if (address(state.factory) !== FACTORY) return "wrong factory";
  if (state.deployBlock !== DEPLOY) return "wrong deploy block";
  if (!safeInt(state.cursor, DEPLOY - 1, Number.MAX_SAFE_INTEGER)) return "bad cursor";
  if (!Array.isArray(state.pools) || !Array.isArray(state.swaps)) return "bad rows";
  if (STABLE_ANCHOR && (!Array.isArray(state.feeTiers) || state.feeTiers.some(row =>
    unexpected(row, ["fee", "tickSpacing", "block"]) || !safeInt(row.fee, 1, 999999) ||
    !safeInt(row.tickSpacing, 1, 16383) || !safeInt(row.block, DEPLOY, state.cursor)) ||
    new Set(state.feeTiers.map(row => row.fee)).size !== state.feeTiers.length)) return "bad fee tiers";
  if (state.cursor < DEPLOY) {
    if (state.anchor !== null) return "anchor set before the factory deployment";
    if (state.pools.length || state.swaps.length) return "rows before the factory deployment";
  } else {
    if (!state.anchor || unexpected(state.anchor, ["number", "hash"])) return "bad anchor";
    const anchorBlock = Math.max(DEPLOY - 1, state.cursor - OVERLAP);
    if (!safeInt(state.anchor.number, DEPLOY - 1, state.cursor) || state.anchor.number !== anchorBlock) return "bad anchor block";
    if (typeof state.anchor.hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(state.anchor.hash)) return "bad anchor hash";
  }
  if (!state.counts || unexpected(state.counts, ["pools", "swaps"])) return "bad counts";
  if (state.counts.pools !== state.pools.length || state.counts.swaps !== state.swaps.length) return "count mismatch";
  const aggregateReason = validateAggregates(state);
  if (aggregateReason) return aggregateReason;

  const pools = new Map();
  const seenPool = new Set();
  for (const pool of state.pools) {
    if (unexpected(pool, POOL_KEYS)) return "bad pool field";
    const poolAddress = address(pool.address);
    const token0 = address(pool.token0);
    const token1 = address(pool.token1);
    if (!poolAddress || !token0 || !token1 || poolAddress === token0 || token0 === token1) return "bad pool address";
    if (seenPool.has(poolAddress.toLowerCase())) return "duplicate pool";
    seenPool.add(poolAddress.toLowerCase());
    if (!safeInt(pool.fee, 1, 999999)) return "bad pool fee";
    if (!safeInt(pool.tickSpacing, -8388607, 8388607) || pool.tickSpacing === 0) return "bad tick spacing";
    if (!safeInt(pool.createdBlock, DEPLOY, state.cursor)) return "bad pool block";
    if (state.anchor && pool.createdBlock > state.cursor) return "pool after cursor";
    pools.set(poolAddress.toLowerCase(), { ...pool, address: poolAddress, token0, token1 });
  }

  const seenLog = new Set();
  for (const swap of state.swaps) {
    if (unexpected(swap, SWAP_KEYS)) return "bad swap field";
    const pool = pools.get(String(swap.pool).toLowerCase());
    if (!pool) return "swap pool is not in the checkpoint";
    if (!safeInt(swap.block, pool.createdBlock, state.cursor)) return "bad swap block";
    if (state.aggregates && swap.block <= state.aggregates.aggregatedThroughBlock) return "swap inside the aggregate";
    if (!safeInt(swap.logIndex, 0, 1_000_000)) return "bad log index";
    if (typeof swap.tx !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(swap.tx)) return "bad swap transaction";
    const id = swap.tx.toLowerCase() + ":" + swap.logIndex;
    if (seenLog.has(id)) return "duplicate swap";
    seenLog.add(id);
    const amount0 = intString(swap.amount0, true);
    const amount1 = intString(swap.amount1, true);
    const stable0 = intString(swap.stable0, false);
    const stable1 = intString(swap.stable1, false);
    if (amount0 == null || amount1 == null) return "bad swap amount";
    if (stable0 == null || stable1 == null) return "bad stable amount";
    let legs;
    try { legs = stableLegs(amount0, amount1, pool.token0, pool.token1); }
    catch { return "bad swap amount"; }
    if (legs.stable0 !== stable0 || legs.stable1 !== stable1) return "stable leg does not match the swap amounts";
  }
  return "";
}

function validateAggregates(state) {
  const agg = state.aggregates;
  if (!agg || unexpected(agg, AGG_KEYS)) return "bad aggregate";
  if (!safeInt(agg.aggregatedThroughBlock, DEPLOY - 1, state.cursor < DEPLOY ? DEPLOY - 1 : state.cursor)) return "bad aggregate block";
  if (state.anchor && agg.aggregatedThroughBlock > state.anchor.number) return "aggregate overlaps the replay";
  if (!state.anchor && agg.aggregatedThroughBlock !== DEPLOY - 1) return "bad aggregate block";
  const volume = intString(agg.volume1e18, false);
  const fees = intString(agg.fees1e18, false);
  if (volume == null || fees == null) return "bad aggregate amount";
  if (!safeInt(agg.swaps, 0, Number.MAX_SAFE_INTEGER) || !safeInt(agg.unpricedSwaps, 0, Number.MAX_SAFE_INTEGER)) return "bad aggregate count";
  if (agg.unpricedSwaps > agg.swaps) return "bad aggregate count";
  if (state.cursor < DEPLOY && (agg.swaps !== 0 || agg.unpricedSwaps !== 0 || volume !== 0n || fees !== 0n)) return "aggregate before deployment";
  if (!agg.unpricedFeesByToken || typeof agg.unpricedFeesByToken !== "object" || Array.isArray(agg.unpricedFeesByToken)) return "bad aggregate fees";
  for (const [addr, row] of Object.entries(agg.unpricedFeesByToken)) {
    if (!address(addr)) return "bad aggregate fee token";
    if (!row || typeof row !== "object" || Array.isArray(row)) return "bad aggregate fee token";
    if (intString(row.amount, false) == null) return "bad aggregate fee amount";
    if (!safeInt(row.decimals, 0, 36)) return "bad aggregate fee decimals";
  }
  return "";
}

// Roll swaps at or before `through` into the all-time aggregates exactly once.
// `through` must not move backward and must not pass the anchor, so the overlap
// that rewind() will replay is still stored as rows.
export function foldAggregates(state, through, quote) {
  const current = state.aggregates.aggregatedThroughBlock;
  if (!Number.isSafeInteger(through) || through < current) throw new Error("aggregate cursor moved backward");
  if (state.anchor && through > state.anchor.number) throw new Error("aggregate cursor overlaps the replay window");
  let volume = BigInt(state.aggregates.volume1e18);
  let fees = BigInt(state.aggregates.fees1e18);
  let swaps = state.aggregates.swaps;
  let unpricedSwaps = state.aggregates.unpricedSwaps;
  const feeTokens = new Map();
  for (const [addr, row] of Object.entries(state.aggregates.unpricedFeesByToken)) {
    feeTokens.set(getAddress(addr), { amount: BigInt(row.amount), decimals: row.decimals });
  }
  const kept = [];
  for (const swap of state.swaps) {
    if (swap.block <= current) throw new Error("row is already inside the aggregate");
    if (swap.block > through) {
      kept.push(swap);
      continue;
    }
    const quoted = quote(swap);
    swaps += 1;
    if (quoted.unpriced) {
      unpricedSwaps += 1;
      if (quoted.feeTokenAmount > 0n) {
        const addr = getAddress(quoted.feeToken);
        const prev = feeTokens.get(addr) || { amount: 0n, decimals: quoted.feeDecimals };
        if (prev.decimals !== quoted.feeDecimals) throw new Error("Fee token decimals changed for " + addr);
        prev.amount += quoted.feeTokenAmount;
        feeTokens.set(addr, prev);
      }
    } else {
      volume += quoted.volume1e18;
      fees += quoted.feeUsd1e18;
    }
  }
  const unpricedFeesByToken = {};
  for (const addr of [...feeTokens.keys()].sort((a, b) => a.localeCompare(b))) {
    const row = feeTokens.get(addr);
    unpricedFeesByToken[addr] = { amount: row.amount.toString(), decimals: row.decimals };
  }
  return {
    ...state,
    swaps: kept,
    aggregates: {
      aggregatedThroughBlock: through,
      volume1e18: volume.toString(),
      fees1e18: fees.toString(),
      swaps,
      unpricedSwaps,
      unpricedFeesByToken
    },
    counts: { pools: state.pools.length, swaps: kept.length }
  };
}

function normalize(state) {
  const pools = state.pools.map((pool) => ({
    address: getAddress(pool.address),
    token0: getAddress(pool.token0),
    token1: getAddress(pool.token1),
    fee: pool.fee,
    tickSpacing: pool.tickSpacing,
    createdBlock: pool.createdBlock
  })).sort((a, b) => a.createdBlock - b.createdBlock || a.address.localeCompare(b.address));
  const swaps = state.swaps.map((swap) => ({
    block: swap.block,
    pool: getAddress(swap.pool),
    tx: swap.tx.toLowerCase(),
    logIndex: swap.logIndex,
    amount0: BigInt(swap.amount0).toString(),
    amount1: BigInt(swap.amount1).toString(),
    stable0: BigInt(swap.stable0).toString(),
    stable1: BigInt(swap.stable1).toString()
  })).sort((a, b) => a.block - b.block || a.logIndex - b.logIndex || a.tx.localeCompare(b.tx));
  return {
    version: VERSION,
    chainId: CHAIN_ID,
    factory: FACTORY,
    deployBlock: DEPLOY,
    cursor: state.cursor,
    anchor: state.anchor ? { number: state.anchor.number, hash: state.anchor.hash.toLowerCase() } : null,
    counts: { pools: pools.length, swaps: swaps.length },
    aggregates: normalizeAggregates(state.aggregates),
    ...(STABLE_ANCHOR ? { feeTiers: state.feeTiers.map(({ fee, tickSpacing, block }) => ({ fee, tickSpacing, block })).sort((a,b) => a.fee-b.fee) } : {}),
    pools,
    swaps
  };
}

function normalizeAggregates(agg) {
  const fees = {};
  for (const addr of Object.keys(agg.unpricedFeesByToken).sort((a, b) => a.localeCompare(b))) {
    const row = agg.unpricedFeesByToken[addr];
    fees[getAddress(addr)] = { amount: BigInt(row.amount).toString(), decimals: row.decimals };
  }
  return {
    aggregatedThroughBlock: agg.aggregatedThroughBlock,
    volume1e18: BigInt(agg.volume1e18).toString(),
    fees1e18: BigInt(agg.fees1e18).toString(),
    swaps: agg.swaps,
    unpricedSwaps: agg.unpricedSwaps,
    unpricedFeesByToken: fees
  };
}

function checksumOf(body) {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

export function loadCheckpoint(file) {
  if (!existsSync(file)) return { state: emptyState(), rebuilt: true, reason: "no checkpoint" };
  let parsed;
  try { parsed = JSON.parse(readFileSync(file, "utf8")); }
  catch { return { state: emptyState(), rebuilt: true, reason: "checkpoint is not JSON" }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { state: emptyState(), rebuilt: true, reason: "checkpoint envelope is not an object" };
  }
  const extra = unexpected(parsed, ["checksum", "body"]);
  if (extra) return { state: emptyState(), rebuilt: true, reason: extra };
  if (typeof parsed.checksum !== "string" || !/^[0-9a-f]{64}$/.test(parsed.checksum)) {
    return { state: emptyState(), rebuilt: true, reason: "bad checksum" };
  }
  const reason = validateState(parsed.body);
  if (reason) return { state: emptyState(), rebuilt: true, reason };
  const body = normalize(parsed.body);
  if (checksumOf(body) !== parsed.checksum) {
    return { state: emptyState(), rebuilt: true, reason: "checksum mismatch" };
  }
  return { state: body, rebuilt: false, reason: "" };
}

export function saveCheckpoint(file, state) {
  const reason = validateState(state);
  if (reason) throw new Error("Refusing to save an invalid checkpoint: " + reason);
  const body = normalize(state);
  const payload = JSON.stringify({ checksum: checksumOf(body), body }, null, 2) + "\n";
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  writeFileSync(tmp, payload);
  renameSync(tmp, file);
}

// Drop the overlap (blocks after the anchor) so the next scan can replace it.
// All-time aggregates stop at or before the anchor, so they are kept as-is.
// An aggregate that reaches into the overlap cannot be unwound and is rejected.
export function rewind(state) {
  if (!state.anchor) return { state: emptyState(), scanFrom: DEPLOY };
  const keep = state.anchor.number;
  if (!state.aggregates || state.aggregates.aggregatedThroughBlock > keep) {
    throw new Error("aggregate overlaps the replay window");
  }
  const pools = state.pools.filter((pool) => pool.createdBlock <= keep);
  const swaps = state.swaps.filter((swap) => swap.block <= keep && swap.block > state.aggregates.aggregatedThroughBlock);
  return {
    state: {
      ...state,
      ...(STABLE_ANCHOR ? { feeTiers: state.feeTiers.filter(row => row.block <= keep) } : {}),
      pools,
      swaps,
      aggregates: state.aggregates,
      counts: { pools: pools.length, swaps: swaps.length }
    },
    scanFrom: keep + 1
  };
}
