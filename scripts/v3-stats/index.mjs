// SoneVibe V3 stats builder.
//
// Reads BNB Chain, Base, Soneium, Astar, or Polkadot Hub directly (no third-party indexer) and writes chain-specific stats:
// pools from factory PoolCreated logs, TVL from pool token balances, and 24h / 7d volume
// and fees from pool Swap logs. totals.daily7d splits the 7d window into UTC days.
// Volume is the stablecoin side of each swap, counted once. Fees are the input amount
// times the PoolCreated fee tier. A version 2 checkpoint stores both swap deltas so the
// next run only rescans the overlap plus new blocks. An eth_getLogs chunk is kept only
// when two endpoints return the same logs. Any error aborts before the output is written.
// A checkpoint that fails validation is discarded and the run rebuilds from factory
// deployment. The public file is written only when the scan has reached the snapshot
// block, so a partial backfill never replaces it.
//
// Env:
//   V3_STATS_NETWORK     bnb (default), base, soneium, astar, or polkadot-hub.
//   V3_STATS_RPCS        comma-separated RPC URLs for that network (two or more; rotated for calls)
//   V3_STATS_OUT         output path (default: docs/data/v3-stats.json, or the network suffix)
//   V3_STATS_STATE       checkpoint path (default: ./checkpoint.json)
//   V3_STATS_LOG_RANGE   max blocks per eth_getLogs call (default: 5000)
//   V3_STATS_TO_BLOCK    snapshot block (default: head minus 3 confirmations)
//   V3_STATS_BLOCK_HASH  required hash of that block, when set
//   V3_STATS_STEP        max new blocks in one run (default: 5000000 on BNB and Base, 100000 on Soneium, Astar, and Polkadot Hub)
//   GITHUB_OUTPUT        when set, "commit=true" is appended after a checkpoint is saved

import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Interface, formatUnits, getAddress, id as topicId } from "ethers";
import { CHAIN_ID, FACTORY, DEPLOY as FACTORY_DEPLOY_BLOCK, OVERLAP, emptyState, loadCheckpoint, rewind, saveCheckpoint, foldAggregates } from "./checkpoint.mjs";
import { STABLE_ANCHOR, NETWORK_STABLES, WRAPPED_NATIVE, NETWORKS, NETWORK_ID, DEPLOYED, FILE_SUFFIX, DEFAULT_RPCS, DEFAULT_LOG_RANGE, DEFAULT_STEP, VERIFY_CHAIN_ID } from "./network.mjs";
import { POLKADOT_HUB_FEES, ZERO_ADDRESS, REVIVE_DISCOVERY_NOTE, WDOT_MINT_BURN_NOTE, TOPIC_TRANSFER, TOPIC_DEPOSIT, TOPIC_WITHDRAWAL, discoveryCalls, accountWdotMintBurnLogs, discardWdotMintBurn, loadPolkadotHubManifest } from "./polkadot-hub.mjs";
export { FACTORY, FACTORY_DEPLOY_BLOCK };
import { STABLES, USDT, ETH, ETH_USDT_POOL, ethUsdtPrice, quoteSwap, stableLegs, spotPrice, recordUnpricedFee, unpricedFeesByToken } from "./volume.mjs";
import { poolTvl, TVL_METHOD } from "../../docs/js/v3/valuation.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA_VERSION = 1;
// Block of the factory deployment tx 0x2f5d63de…7c89 (OwnerChanged + FeeAmountEnabled logs).
const WBNB = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
const PCS_V2_FACTORY = "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
const WINDOW_SECONDS = 24 * 3600;
const WINDOW_7D_SECONDS = 7 * 24 * 3600;
const CONFIRMATIONS = 3;
const REFRESH_SECONDS = 55 * 60;

const RPCS = [...new Set((process.env.V3_STATS_RPCS || DEFAULT_RPCS.join(","))
  .split(",").map((s) => s.trim()).filter(Boolean))];
const ownOut = resolve(HERE, `../../docs/data/v3-stats${FILE_SUFFIX}.json`);
const ownState = resolve(HERE, `checkpoint${FILE_SUFFIX}.json`);
const OUT = resolve(process.env.V3_STATS_OUT || ownOut);
const STATE = resolve(process.env.V3_STATS_STATE || ownState);
const protectedFiles = new Set();
for (const item of Object.values(NETWORKS)) {
  protectedFiles.add(resolve(HERE, `../../docs/data/v3-stats${item.suffix}.json`));
  protectedFiles.add(resolve(HERE, `checkpoint${item.suffix}.json`));
}
for (const file of [OUT, STATE]) {
  if (protectedFiles.has(file) && file !== ownOut && file !== ownState) {
    throw new Error("Refusing to write the other network's files");
  }
}
const MAX_RANGE = Math.max(50, Number(process.env.V3_STATS_LOG_RANGE) || DEFAULT_LOG_RANGE);
const MAX_CHUNK_ATTEMPTS = 8;

function integerEnv(name, fallback, min, max) {
  if (process.env[name] == null || process.env[name] === "") return fallback;
  const n = Number(process.env[name]);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error("Invalid " + name);
  return n;
}

const factoryIface = new Interface([
  "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)",
  "event FeeAmountEnabled(uint24 indexed fee, int24 indexed tickSpacing)",
  "function getPool(address, address, uint24) view returns (address)",
  "function feeAmountTickSpacing(uint24) view returns (int24)"
]);
const poolIface = new Interface([
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)"
]);
const poolMetaIface = new Interface([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function tickSpacing() view returns (int24)"
]);
const erc20Iface = new Interface([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)"
]);
const v2FactoryIface = new Interface(["function getPair(address, address) view returns (address)"]);
const v2PairIface = new Interface([
  "function getReserves() view returns (uint112, uint112, uint32)",
  "function token0() view returns (address)"
]);
const TOPIC_POOL_CREATED = topicId("PoolCreated(address,address,uint24,int24,address)");
const TOPIC_FEE_ENABLED = topicId("FeeAmountEnabled(uint24,int24)");
const TOPIC_SWAP = topicId("Swap(address,address,int256,int256,uint160,uint128,int24)");

// ---------------------------------------------------------------------------
// JSON-RPC with rotation and retries.
// ---------------------------------------------------------------------------
let rpcIndex = 0;
const rpcHeads = new Map();
const verifiedNetworks = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpcOnce(url, method, params) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "sonevibe-v3-stats" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: ctrl.signal
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); }
    catch { throw new Error("HTTP " + res.status); }
    if (!res.ok || json.error) {
      const rpcMessage = json.error
        ? (typeof json.error === "string" ? json.error : json.error.message)
        : json.message;
      const err = new Error(typeof rpcMessage === "string" && rpcMessage ? rpcMessage : "HTTP " + res.status);
      err.rpc = json.error || null;
      throw err;
    }
    if (!("result" in json)) throw new Error("Malformed RPC response");
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

function errorText(err) {
  return typeof err === "string" ? err : String(err && err.message);
}

// Block-range and result-size failures only. HTTP 429, "too many requests",
// and "rate limit" are throttling, so they stay out of this check.
function isRangeError(error) {
  return /block range|range exceed|exceeds? (the )?(max|limit)|limited to \d+ blocks|max(imum)? results|too many results|query returned more than/i.test(errorText(error));
}

function isRateLimit(err) {
  const text = errorText(err);
  return /\b429\b/.test(text) || /too many requests|rate.?limit/i.test(text);
}

function rateLimitDelayMs(attempt) {
  return Math.min(4000, 1000 * 2 ** attempt);
}

// `minHead`: skip an endpoint whose head is behind the block we need, so a lagging
// node can never return an empty (wrong) log page.
async function rpcAt(url, method, params, minHead) {
  if (VERIFY_CHAIN_ID && !verifiedNetworks.has(url)) {
    if (Number(BigInt(await rpcOnce(url, "eth_chainId", []))) !== CHAIN_ID) throw new Error("Wrong network at " + endpointHost(url));
    verifiedNetworks.add(url);
  }
  if (minHead != null) {
    let head = rpcHeads.get(url);
    if (head == null || head < minHead) {
      head = Number(BigInt(await rpcOnce(url, "eth_blockNumber", [])));
      rpcHeads.set(url, head);
    }
    if (head < minHead) throw new Error("endpoint behind (" + head + " < " + minHead + ")");
  }
  return rpcOnce(url, method, params);
}

export async function rpc(method, params, minHead) {
  let last;
  for (let attempt = 0; attempt < RPCS.length * 3; attempt++) {
    const url = RPCS[rpcIndex % RPCS.length];
    try {
      return await rpcAt(url, method, params, minHead);
    } catch (error) {
      last = error;
      if (method === "eth_getLogs" && isRangeError(error)) throw error;
      rpcIndex++;
      await sleep(300 * Math.min(attempt + 1, 5));
    }
  }
  throw new Error(method + " failed on every RPC: " + (last && last.message));
}

async function ethCall(to, data, blockTag) {
  return rpc("eth_call", [{ to, data }, blockTag]);
}

async function call(iface, to, fn, args, blockTag) {
  const raw = await ethCall(to, iface.encodeFunctionData(fn, args || []), blockTag);
  return iface.decodeFunctionResult(fn, raw);
}

function endpointHost(url) {
  try { return new URL(url).host; } catch { return url; }
}

// eth_getLogs pairs use only non-weak endpoints when at least two exist, then drop same-family pairs when a cross-family pair remains.
function endpointFamily(url) {
  const host = endpointHost(url);
  if (host.endsWith("publicnode.com")) return "publicnode";
  if (/dataseed|defibit\.io|ninicoin\.io|bnbchain\.org|binance\.org/.test(host)) return "dataseed";
  return host;
}

function logKey(log) {
  if (!log || log.blockHash == null || log.transactionHash == null || log.logIndex == null) {
    throw new Error("eth_getLogs entry missing blockHash, transactionHash or logIndex");
  }
  return log.blockHash.toLowerCase() + ":" + log.transactionHash.toLowerCase() + ":" + BigInt(log.logIndex).toString(16);
}

function dedupeLogs(logs) {
  if (!Array.isArray(logs)) throw new Error("eth_getLogs result is not an array");
  const byKey = new Map();
  for (const log of logs) {
    if (log && log.removed === true) continue;
    byKey.set(logKey(log), log);
  }
  return byKey;
}

function sameLogKeys(a, b) {
  if (a.size !== b.size) return false;
  for (const key of a.keys()) if (!b.has(key)) return false;
  return true;
}

function logPairs() {
  if (RPCS.length < 2) throw new Error("eth_getLogs needs two distinct RPC endpoints");
  const weak = (url) => {
    if (NETWORK_ID !== "bnb") return false;
    const family = endpointFamily(url);
    return family === "publicnode" || family === "dataseed";
  };
  const pairs = [];
  for (let i = 0; i < RPCS.length; i++) {
    for (let j = i + 1; j < RPCS.length; j++) {
      const penalty = (weak(RPCS[i]) ? 2 : 0) + (weak(RPCS[j]) ? 2 : 0) + (endpointFamily(RPCS[i]) === endpointFamily(RPCS[j]) ? 1 : 0);
      pairs.push({ i, j, penalty });
    }
  }
  let usable = RPCS.filter((url) => !weak(url)).length >= 2
    ? pairs.filter((pair) => !weak(RPCS[pair.i]) && !weak(RPCS[pair.j]))
    : pairs;
  if (usable.some(({ i, j }) => endpointFamily(RPCS[i]) !== endpointFamily(RPCS[j]))) {
    usable = usable.filter(({ i, j }) => endpointFamily(RPCS[i]) !== endpointFamily(RPCS[j]));
  }
  usable.sort((a, b) => a.penalty - b.penalty || a.i - b.i || a.j - b.j);
  return usable;
}

// Chunked eth_getLogs over [from, to]. Both endpoints of a pair must pass minHead.
// The chunk is kept only when their deduped keys match and include every key either
// endpoint has already returned for this same span. Partial pages are not merged.
// Each chunk starts on the strongest pair. Range errors still halve the span (minimum
// 50) and that cap is kept. Rate limits keep the same span, back off, and rotate.
// An unconfirmed chunk throws.
export async function getLogs(filter, from, to, initialRange) {
  const out = [];
  const pairs = logPairs();
  const preferred = Math.max(1, pairs.filter((p) => p.penalty === 0).length || pairs.length);
  let size = initialRange || MAX_RANGE;
  let start = from;
  while (start <= to) {
    let chunkSize = size;
    let confirmed = null;
    let confirmedEnd = start - 1;
    let last = "no attempt";
    let pairIndex = 0;
    let samePairMisses = 0;
    let spanSeen = new Set();
    let spanKey = "";
    for (let attempt = 0; attempt < MAX_CHUNK_ATTEMPTS; attempt++) {
      const end = Math.min(start + chunkSize - 1, to);
      const span = start + "-" + end;
      if (span !== spanKey) {
        spanSeen = new Set();
        spanKey = span;
        samePairMisses = 0;
      }
      const pair = pairs[pairIndex % pairs.length];
      const urlA = RPCS[pair.i];
      const urlB = RPCS[pair.j];
      const hostA = endpointHost(urlA);
      const hostB = endpointHost(urlB);
      const params = [{ ...filter, fromBlock: "0x" + start.toString(16), toBlock: "0x" + end.toString(16) }];
      const rotate = (shrink) => {
        samePairMisses = 0;
        pairIndex++;
        if (shrink && pairIndex % preferred === 0 && chunkSize > 50) {
          chunkSize = Math.max(50, Math.floor(chunkSize / 2));
          pairIndex = 0;
        } else if (pairIndex >= pairs.length) {
          pairIndex = 0;
        }
      };
      try {
        const settled = await Promise.allSettled([
          rpcAt(urlA, "eth_getLogs", params, end),
          rpcAt(urlB, "eth_getLogs", params, end)
        ]);
        const rejected = settled.filter((item) => item.status === "rejected").map((item) => item.reason);
        const rateErr = rejected.find((error) => isRateLimit(error));
        const rangeErr = rejected.find((error) => isRangeError(error) && !isRateLimit(error));
        if (rateErr && !rangeErr) {
          const wait = rateLimitDelayMs(attempt);
          last = rateErr.message || "rate limit";
          console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": rate limit, wait " + wait + "ms (" + hostA + ", " + hostB + ")");
          rotate(false);
          await sleep(wait);
          continue;
        }
        if (rangeErr && chunkSize > 50) {
          const next = Math.max(50, Math.floor(chunkSize / 2));
          const nextEnd = Math.min(start + next - 1, to);
          last = rangeErr.message || "range error";
          console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": range error, next " + next + " (" + hostA + ", " + hostB + ")");
          chunkSize = next;
          size = next;
          if (nextEnd === end) rotate(false);
          continue;
        }
        if (rejected.length) {
          last = rejected.map((error) => error && error.message).join(" | ");
          console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": error (" + hostA + ", " + hostB + ") " + String(last).slice(0, 160));
          rotate(false);
          await sleep(200);
          continue;
        }
        const setA = dedupeLogs(settled[0].value);
        const setB = dedupeLogs(settled[1].value);
        for (const key of setA.keys()) spanSeen.add(key);
        for (const key of setB.keys()) spanSeen.add(key);
        const identical = sameLogKeys(setA, setB);
        let covers = identical;
        if (covers) for (const key of spanSeen) if (!setA.has(key)) covers = false;
        if (covers) {
          confirmed = [...setA.values()];
          confirmedEnd = end;
          console.log("getLogs " + span + " confirmed " + setA.size + " (" + hostA + " = " + hostB + ")");
          break;
        }
        last = setA.size + " vs " + setB.size;
        const missing = identical ? spanSeen.size - setA.size : 0;
        console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + setA.size + " " + hostA + " vs " + setB.size + " " + hostB + (missing ? " (missing " + missing + " already seen)" : ""));
        if (samePairMisses < 1) samePairMisses++;
        else rotate(true);
        await sleep(200);
      } catch (error) {
        last = error && error.message ? error.message : String(error);
        console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + String(last).slice(0, 160));
        if (isRateLimit(error)) {
          rotate(false);
          await sleep(rateLimitDelayMs(attempt));
        } else if (isRangeError(error) && chunkSize > 50) {
          chunkSize = Math.max(50, Math.floor(chunkSize / 2));
          size = chunkSize;
          await sleep(200);
        } else {
          rotate(false);
          await sleep(200);
        }
      }
    }
    if (!confirmed) {
      const end = Math.min(start + Math.max(chunkSize, 1) - 1, to);
      throw new Error("eth_getLogs " + start + "-" + end + " unconfirmed after " + MAX_CHUNK_ATTEMPTS + " attempts: " + last);
    }
    out.push(...confirmed);
    start = confirmedEnd + 1;
  }
  return out;
}

const blockTimeCache = new Map();
async function blockAt(n) {
  const hit = blockTimeCache.get(n);
  if (hit) return hit;
  const b = await rpc("eth_getBlockByNumber", ["0x" + n.toString(16), false], n);
  if (!b || !b.hash) throw new Error("Block " + n + " not found");
  const row = { number: n, timestamp: Number(BigInt(b.timestamp)), hash: String(b.hash).toLowerCase(), confirmed: false };
  if (!Number.isSafeInteger(row.timestamp)) throw new Error("Block " + n + " has a bad timestamp");
  blockTimeCache.set(n, row);
  return row;
}

// Snapshot and anchor headers are kept only when two endpoints return the same hash.
export async function confirmedHeader(n) {
  const hit = blockTimeCache.get(n);
  if (hit && hit.confirmed) return hit;
  const pairs = logPairs();
  let last = "no attempt";
  const attempts = Math.min(Math.max(pairs.length, 1), 4);
  for (let attempt = 0; attempt < attempts; attempt++) {
    const pair = pairs[attempt % pairs.length];
    const urlA = RPCS[pair.i];
    const urlB = RPCS[pair.j];
    try {
      const params = ["0x" + n.toString(16), false];
      const [a, b] = await Promise.all([
        rpcAt(urlA, "eth_getBlockByNumber", params, n),
        rpcAt(urlB, "eth_getBlockByNumber", params, n)
      ]);
      if (!a || !b || !a.hash || !b.hash) {
        last = "missing header";
        continue;
      }
      if (String(a.hash).toLowerCase() !== String(b.hash).toLowerCase() || a.timestamp !== b.timestamp) {
        last = "header mismatch " + endpointHost(urlA) + " vs " + endpointHost(urlB);
        continue;
      }
      const row = {
        number: n,
        timestamp: Number(BigInt(a.timestamp)),
        hash: String(a.hash).toLowerCase(),
        confirmed: true
      };
      if (!Number.isSafeInteger(row.timestamp)) throw new Error("Block " + n + " has a bad timestamp");
      blockTimeCache.set(n, row);
      return row;
    } catch (error) {
      last = error && error.message ? error.message : String(error);
    }
  }
  throw new Error("Block " + n + " header not confirmed: " + last);
}

let boundaryResolver = null;

// Optional. The BNB entrypoint installs a shorter search. Unset keeps the loop below.
export function setBoundaryResolver(fn) {
  boundaryResolver = typeof fn === "function" ? fn : null;
}

// First block with timestamp >= ts, searched between lo and hi.
// The chosen block and its predecessor are confirmed by two endpoints.
export async function firstBlockAfter(ts, lo, hi) {
  if (boundaryResolver) {
    const block = await boundaryResolver(ts, lo, hi);
    if (!Number.isSafeInteger(block) || block < lo || block > hi) {
      throw new Error("Window boundary out of range");
    }
    const chosen = await confirmedHeader(block);
    if (chosen.timestamp < ts) throw new Error("Window boundary " + block + " is before " + ts);
    if (block > FACTORY_DEPLOY_BLOCK) {
      const prev = await confirmedHeader(block - 1);
      if (prev.timestamp >= ts) throw new Error("Window boundary " + block + " is not the first block at or after " + ts);
    }
    return block;
  }
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await blockAt(mid)).timestamp >= ts) hi = mid;
    else lo = mid + 1;
  }
  const chosen = await confirmedHeader(lo);
  if (chosen.timestamp < ts) throw new Error("Window boundary " + lo + " is before " + ts);
  if (lo > FACTORY_DEPLOY_BLOCK) {
    const prev = await confirmedHeader(lo - 1);
    if (prev.timestamp >= ts) throw new Error("Window boundary " + lo + " is not the first block at or after " + ts);
  }
  return lo;
}

// Base blocks can be produced faster than the BNB lookback estimates. Use
// timestamps across the deployment range; binary search costs O(log(blocks)).
export function windowStartBlock(end, seconds) {
  const estimate = seconds === WINDOW_SECONDS ? 400_000 : 4_000_000;
  const lo = STABLE_ANCHOR ? FACTORY_DEPLOY_BLOCK : Math.max(FACTORY_DEPLOY_BLOCK, end.number - estimate);
  return firstBlockAfter(end.timestamp - seconds, lo, end.number);
}

// UTC calendar day of a unix timestamp, matching the analytics page (YYYY-MM-DD).
function utcDayString(ts) {
  const date = new Date(ts * 1000);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return date.getUTCFullYear() + "-" + month + "-" + day;
}

function utcDayStart(ts) {
  const date = new Date(ts * 1000);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000;
}

function validUtcDay(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const date = Number(day.slice(8, 10));
  const utc = new Date(Date.UTC(year, month - 1, date));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date;
}

function isNextUtcDay(prev, next) {
  const year = Number(prev.slice(0, 4));
  const month = Number(prev.slice(5, 7));
  const date = Number(prev.slice(8, 10));
  return utcDayString(Date.UTC(year, month - 1, date) / 1000 + 86400) === next;
}

// One entry per UTC day touched by [fromTs, toTs]. `block` is the first block of that
// day inside the window (the window start, for the partial first day). Days with no
// blocks share the next day's first block so swaps fall on the day of their timestamp.
async function dailyWindow(fromTs, toTs, fromBlock, toBlock) {
  if (!(fromTs <= toTs) || !(fromBlock <= toBlock)) throw new Error("Bad daily window");
  const days = [];
  let lo = fromBlock;
  for (let midnight = utcDayStart(fromTs); midnight <= utcDayStart(toTs); midnight += 86400) {
    const block = midnight <= fromTs ? fromBlock : await firstBlockAfter(midnight, lo, toBlock);
    if (block < lo || block > toBlock) throw new Error("daily boundary out of range");
    days.push({ day: utcDayString(midnight), block });
    lo = block;
  }
  if (days.length < 1 || days.length > 8) throw new Error("daily7d span is " + days.length + " days");
  return days;
}

function dayIndexForBlock(days, blockNumber) {
  let idx = 0;
  for (let i = 1; i < days.length; i++) {
    if (blockNumber >= days[i].block) idx = i;
    else break;
  }
  return idx;
}

// Checkpoints deliberately contain no recipients. Re-read only occupied spans,
// checking both RPCs against each other and every swap in the published window.
// No recipient identifiers leave this function, even on an incomplete read.
async function recipientActivity(swaps) {
  const recipients = new Map();
  let topRecipientSwaps = 0;
  const deadline = Date.now() + 60_000;
  try {
    const { i, j } = logPairs()[0];
    swaps.sort((a, b) => a.block - b.block);
    for (let start = 0; start < swaps.length;) {
      if (Date.now() >= deadline) return null;
      const from = swaps[start].block;
      let end = start + 1;
      while (end < swaps.length && swaps[end].block < from + MAX_RANGE) end++;
      const batch = swaps.slice(start, end);
      start = end;
      const to = batch.at(-1).block;
      const filter = {
        address: [...new Set(batch.map(s => s.pool))], topics: [TOPIC_SWAP],
        fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16)
      };
      const [a, b] = await Promise.all([i, j].map(async index =>
        dedupeLogs(await rpcAt(RPCS[index], "eth_getLogs", [filter], to))));
      if (!sameLogKeys(a, b) || a.size !== batch.length) return null;
      const expected = new Map(batch.map(s => [s.tx + ":" + s.logIndex, s]));
      for (const [key, log] of a) {
        const other = b.get(key);
        const tx = lc(log.transactionHash);
        const id = tx + ":" + Number(BigInt(log.logIndex));
        const swap = expected.get(id);
        expected.delete(id);
        if (!swap || lc(log.address) !== lc(swap.pool) ||
            lc(other.address) !== lc(swap.pool) || Number(BigInt(log.blockNumber)) !== swap.block ||
            Number(BigInt(other.blockNumber)) !== swap.block || lc(log.data) !== lc(other.data) ||
            log.topics.length !== 3 || other.topics.length !== 3 || lc(log.topics[0]) !== TOPIC_SWAP ||
            log.topics.some((topic, n) => lc(topic) !== lc(other.topics[n]))) return null;
        const { recipient, amount0, amount1 } = poolIface.parseLog(log).args;
        if (amount0 !== BigInt(swap.amount0) || amount1 !== BigInt(swap.amount1)) return null;
        const row = recipients.get(recipient) || { swaps: 0, transactions: new Set() };
        row.transactions.add(tx);
        topRecipientSwaps = Math.max(topRecipientSwaps, ++row.swaps);
        recipients.set(recipient, row);
      }
    }
  } catch {
    return null; // Optional RPC reads must not block the core stats publication.
  }
  return {
    swaps: swaps.length, uniqueRecipients: recipients.size, topRecipientSwaps,
    repeatRecipients: [...recipients.values()].filter(row => row.transactions.size > 1).length
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const lc = (a) => String(a).toLowerCase();
const round = (v, d) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));
const toFloat = (amount, decimals) => Number(formatUnits(amount, decimals));

// Pre-#146 fee APR. The basis is the old pool TVL, not the independent-price TVL.
export function feeAprFromBasis(lpFees24hUsd, aprBasisUsd) {
  return aprBasisUsd > 0 && typeof lpFees24hUsd === "number" ? lpFees24hUsd * 365 / aprBasisUsd * 100 : null;
}

// Official Chainlink BSC standard proxies, from the data-feeds list that
// https://docs.chain.link/data-feeds/price-feeds/addresses?network=bnb-chain renders
// (reference directory https://reference-data-directory.vercel.app/feeds-bsc-mainnet.json).
// Heartbeats are the directory values. Stale if updatedAt is older than heartbeat + 300s.
const CHAINLINK_BSC = {
  [lc(WBNB)]: { address: "0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE", heartbeat: 27, pair: "BNB / USD" },
  [lc(ETH)]: { address: "0x9ef1B8c0E4F7dc8bF5719Ea496883DC6401d5b2e", heartbeat: 60, pair: "ETH / USD" },
  "0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c": { address: "0x264990fbd0A4796A3E3d8E37C4d5F87a3aCa5Ebf", heartbeat: 60, pair: "BTC / USD" }
};
const CHAINLINK_STALE_MARGIN_SEC = 300;
const SPCXB = "0xbe9D156892E55e7154BcD3cB0FEA677F9D3103E1";
const DEFILLAMA_SPCXB = "https://coins.llama.fi/prices/current/bsc:" + SPCXB;
const feedIface = new Interface([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
  "function description() view returns (string)"
]);

// Pure Chainlink acceptance check. Wrong decimals, a mismatched description, or a
// stale updatedAt all return null. Exported so the indexer tests can cover those cases.
export function chainlinkUsdFromRound({ decimals, description, pair, answer, updatedAt, snapshotTs, heartbeat }) {
  if (Number(decimals) !== 8) return null;
  if (String(description) !== pair) return null;
  if (typeof answer !== "bigint" || answer <= 0n) return null;
  if (!Number.isInteger(updatedAt) || updatedAt <= 0) return null;
  const age = snapshotTs - updatedAt;
  if (age < -60 || age > heartbeat + CHAINLINK_STALE_MARGIN_SEC) return null;
  const usd = Number(answer) / 10 ** 8;
  return Number.isFinite(usd) && usd > 0 ? usd : null;
}

async function readChainlinkUsd(feed, snapshotTs, blockTag) {
  try {
    const [decimals] = await call(feedIface, feed.address, "decimals", [], blockTag);
    const [description] = await call(feedIface, feed.address, "description", [], blockTag);
    const round = await call(feedIface, feed.address, "latestRoundData", [], blockTag);
    return chainlinkUsdFromRound({
      decimals,
      description,
      pair: feed.pair,
      answer: round.answer,
      updatedAt: Number(round.updatedAt),
      snapshotTs,
      heartbeat: feed.heartbeat
    });
  } catch {
    return null;
  }
}

const SPCXB_CACHE_MAX_AGE_SEC = 24 * 3600;
const SPCXB_JUMP = 0.5;

function numericField(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function cachedSpcxbRow(prev) {
  const row = prev && prev.priceCache && prev.priceCache.spcxb;
  if (!row || !numericField(row.usd) || row.usd <= 0) return null;
  return row;
}

// A cached SPCXB price is usable only when confidence is at least 0.9 and the
// timestamp is at most 24h old. Otherwise the token is unpriced.
export function usableCachedSpcxb(prev, nowSec) {
  const row = cachedSpcxbRow(prev);
  if (!row) return null;
  if (!numericField(row.confidence) || row.confidence < 0.9) return null;
  if (!numericField(row.timestamp) || nowSec - row.timestamp > SPCXB_CACHE_MAX_AGE_SEC || row.timestamp - nowSec > 60) return null;
  return row;
}

function jumpTooFar(usd, reference) {
  return numericField(reference) && reference > 0 && Math.abs(usd - reference) / reference > SPCXB_JUMP;
}

// Fresh DefiLlama quotes need numeric price, confidence, and timestamp.
// A quote more than 50% away from the last cached price, or from the pool spot
// when no cache exists, is discarded. Pool spot is never used as the TVL price.
export function acceptFreshSpcxbQuote(row, nowSec, referenceUsd) {
  if (!row || !numericField(row.price) || !numericField(row.confidence) || !numericField(row.timestamp)) return null;
  if (!(row.price > 0) || row.confidence < 0.9) return null;
  if (nowSec - row.timestamp > 3600 || row.timestamp - nowSec > 60) return null;
  if (jumpTooFar(row.price, referenceUsd)) return null;
  return { usd: row.price, source: "defillama", timestamp: row.timestamp, confidence: row.confidence, cached: false };
}

export async function readSpcxbUsd(prev, nowSec, spotUsd, fetchImpl = fetch) {
  const cachedRow = cachedSpcxbRow(prev);
  const referenceUsd = cachedRow ? cachedRow.usd : spotUsd;
  let timer;
  try {
    const ctrl = new AbortController();
    timer = setTimeout(() => ctrl.abort(), 15000);
    const res = await fetchImpl(DEFILLAMA_SPCXB, { signal: ctrl.signal, headers: { "user-agent": "sonevibe-v3-stats" } });
    if (!res.ok) throw new Error("DefiLlama HTTP " + res.status);
    const body = await res.json();
    const row = body && body.coins && (body.coins["bsc:" + SPCXB] || body.coins["bsc:" + lc(SPCXB)]);
    const accepted = acceptFreshSpcxbQuote(row, nowSec, referenceUsd);
    if (accepted) return accepted;
  } catch {
    // Fall through to a still-valid cached value.
  } finally {
    if (timer) clearTimeout(timer);
  }
  const cached = usableCachedSpcxb(prev, nowSec);
  if (cached) return { usd: cached.usd, source: "defillama-cached", timestamp: cached.timestamp, confidence: cached.confidence, cached: true };
  return null;
}

function readPrevious() {
  try {
    const prev = JSON.parse(readFileSync(OUT, "utf8"));
    if (prev.schemaVersion !== SCHEMA_VERSION || prev.chainId !== CHAIN_ID || lc(prev.factory) !== lc(FACTORY)) return null;
    if (!Array.isArray(prev.pools) || !prev.discovery || !Number.isInteger(prev.discovery.scannedToBlock)) return null;
    return prev;
  } catch (error) {
    return null;
  }
}

const tokenCache = new Map();
async function tokenMeta(address, blockTag) {
  const key = lc(address);
  if (tokenCache.has(key)) return tokenCache.get(key);
  const [dec] = await call(erc20Iface, address, "decimals", [], blockTag);
  let symbol = "";
  try {
    [symbol] = await call(erc20Iface, address, "symbol", [], blockTag);
  } catch (error) {
    symbol = "";
  }
  const meta = { address: getAddress(address), symbol: String(symbol).slice(0, 32), decimals: Number(dec) };
  tokenCache.set(key, meta);
  return meta;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function markCommit() {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "commit=true\n");
}

function blankAcc() {
  return { in0: 0n, in1: 0n, base: 0n, feeBase: 0n, lpBase: 0n, priced: 0, unpriced: 0, feeTokens: new Map(), count: 0 };
}

function addQuote(acc, quote, feeProtocol) {
  acc.in0 += quote.in0;
  acc.in1 += quote.in1;
  acc.count += 1;
  if (quote.unpriced) {
    acc.unpriced += 1;
    recordUnpricedFee(acc.feeTokens, quote);
    return;
  }
  acc.priced += 1;
  acc.base += quote.volume1e18;
  acc.feeBase += quote.feeUsd1e18;
  const feeToken = quote.feeTokenAmount;
  const fp = quote.inputSide === 0 ? feeProtocol % 16 : feeProtocol >> 4;
  const lpToken = fp && feeToken > 0n ? feeToken - feeToken / BigInt(fp) : feeToken;
  acc.lpBase += feeToken === 0n ? 0n : quote.feeUsd1e18 * lpToken / feeToken;
}

function pricedUsd(base, pricedCount) {
  if (pricedCount === 0) return 0;
  const n = Number(formatUnits(base, 18));
  if (!Number.isFinite(n) || n < 0) throw new Error("Bad USD total");
  return n;
}

function tvlNote() {
  if (NETWORK_ID === "base") {
    return "TVL uses pool balances and on-chain spots from pools with active liquidity, anchored to native USDC or bridged USDT at an assumed $1. Spot prices can be manipulated; pools without a usable price are omitted from priced TVL.";
  }
  if (NETWORK_ID === "soneium") {
    return "TVL uses pool balances and on-chain spots from pools with active liquidity, anchored to bridged USDC (USDC.e) or USDT at an assumed $1. Spot prices can be manipulated; pools without a usable price are omitted from priced TVL.";
  }
  if (NETWORK_ID === "astar") {
    return "TVL uses pool balances and on-chain spots from pools with active liquidity, anchored to Astar USDC and USDT at an assumed $1. Spot prices can be manipulated; pools without a usable price are omitted from priced TVL.";
  }
  if (NETWORK_ID === "polkadot-hub") {
    return "TVL uses pool balances and on-chain spots from pools with active liquidity, anchored to Polkadot Hub USDt and USDC at an assumed $1. Spot prices can be manipulated; pools without a usable price are omitted from priced TVL.";
  }
  if (STABLE_ANCHOR) {
    return "TVL uses pool balances and on-chain spots from pools with active liquidity, anchored to that network's stablecoins at an assumed $1. Spot prices can be manipulated; pools without a usable price are omitted from priced TVL.";
  }
  return "TVL on BNB Chain counts a token only at an independent price: stablecoins at $1, WBNB/ETH/BTCB from Chainlink, SPCXB from DefiLlama. SONEVIBE is excluded by address. A token with no independent price counts $0. feeApr still uses aprBasisUsd, the previous on-chain TVL basis. Other networks keep their previous TVL valuation.";
}

// Polkadot Hub only. PoolCreated logs miss pools opened through Substrate Revive.call.
// getPool across the configured tokens and fee tiers, plus pools named in the
// deployment file, fills those in. A pool already found in logs keeps its log row.
async function discoverPolkadotHubPools(known, state, blockTag) {
  const manifest = loadPolkadotHubManifest();
  const tokens = [];
  for (const token of manifest.tokens || []) tokens.push(token.address);
  for (const stable of NETWORK_STABLES) tokens.push(stable);
  if (WRAPPED_NATIVE) tokens.push(WRAPPED_NATIVE);
  const calls = discoveryCalls(tokens, POLKADOT_HUB_FEES);
  let found = 0;
  for (const query of calls) {
    const [pool] = await call(factoryIface, FACTORY, "getPool", [query.tokenA, query.tokenB, query.fee], blockTag);
    if (!pool || lc(pool) === lc(ZERO_ADDRESS) || known.has(lc(pool))) continue;
    const row = await readPolkadotHubPool(pool, blockTag);
    if (row.fee !== query.fee) throw new Error("factory.getPool fee mismatch for " + row.address);
    known.set(lc(row.address), row);
    found++;
  }
  for (const listed of manifest.pools || []) {
    const addr = listed && listed.address;
    if (!addr || known.has(lc(addr))) continue;
    const row = await readPolkadotHubPool(addr, blockTag);
    if (listed.token0 && lc(row.token0) !== lc(listed.token0)) throw new Error("listed pool token0 mismatch for " + row.address);
    if (listed.token1 && lc(row.token1) !== lc(listed.token1)) throw new Error("listed pool token1 mismatch for " + row.address);
    if (listed.fee != null && row.fee !== Number(listed.fee)) throw new Error("listed pool fee mismatch for " + row.address);
    known.set(lc(row.address), row);
    found++;
  }
  for (const fee of POLKADOT_HUB_FEES) {
    if (state.feeTiers.some((row) => row.fee === fee)) continue;
    const [spacing] = await call(factoryIface, FACTORY, "feeAmountTickSpacing", [fee], blockTag);
    if (Number(spacing) === 0) continue;
    state.feeTiers.push({ fee, tickSpacing: Number(spacing), block: FACTORY_DEPLOY_BLOCK });
  }
  console.log("Polkadot Hub state discovery:", calls.length, "getPool calls,", found, "pools absent from PoolCreated logs.", REVIVE_DISCOVERY_NOTE);
}

async function readPolkadotHubPool(address, blockTag) {
  const [token0] = await call(poolMetaIface, address, "token0", [], blockTag);
  const [token1] = await call(poolMetaIface, address, "token1", [], blockTag);
  const [fee] = await call(poolMetaIface, address, "fee", [], blockTag);
  const [tickSpacing] = await call(poolMetaIface, address, "tickSpacing", [], blockTag);
  const [onFactory] = await call(factoryIface, FACTORY, "getPool", [token0, token1, fee], blockTag);
  if (lc(onFactory) !== lc(address)) throw new Error("state-discovered pool is not on the factory: " + address);
  return {
    address: getAddress(address),
    token0: getAddress(token0),
    token1: getAddress(token1),
    fee: Number(fee),
    tickSpacing: Number(tickSpacing),
    createdBlock: FACTORY_DEPLOY_BLOCK
  };
}

async function main() {
  if (!DEPLOYED || typeof FACTORY !== "string" || !FACTORY || !Number.isSafeInteger(FACTORY_DEPLOY_BLOCK)) {
    throw new Error(NETWORK_ID + " is pre-deploy. Factory address and deployBlock are empty, so this run does not scan.");
  }
  // BNB keeps its stablecoin list. Base, Soneium, Astar, and Polkadot Hub each have their own stable-anchor list.
  // Other networks must not reuse either list, so a scan cannot publish an invented TVL.
  if (NETWORK_ID !== "bnb" && !STABLE_ANCHOR) {
    throw new Error(NETWORK_ID + " has no stablecoin valuation configured. Refusing to write stats.");
  }
  if (STABLE_ANCHOR && (NETWORK_STABLES.length === 0 || !WRAPPED_NATIVE)) {
    throw new Error(NETWORK_ID + " stable-anchor valuation is incomplete. Refusing to write stats.");
  }
  if (STATE === OUT) throw new Error("Checkpoint and public output must be different files");
  const chainId = Number(BigInt(await rpc("eth_chainId", [])));
  if (chainId !== CHAIN_ID) throw new Error("Wrong chain: " + chainId);
  const head = Number(BigInt(await rpc("eth_blockNumber", [])));
  const safeHead = head - CONFIRMATIONS;
  if (safeHead < FACTORY_DEPLOY_BLOCK) throw new Error("Chain head is before the factory deployment");
  const target = integerEnv("V3_STATS_TO_BLOCK", safeHead, FACTORY_DEPLOY_BLOCK, head);
  const step = integerEnv("V3_STATS_STEP", DEFAULT_STEP, OVERLAP + 1, 10_000_000);

  let loaded = loadCheckpoint(STATE);
  if (loaded.rebuilt) console.log("Full rebuild from block", FACTORY_DEPLOY_BLOCK, "(" + loaded.reason + ")");
  let state = loaded.state;
  if (state.anchor) {
    const header = await confirmedHeader(state.anchor.number);
    if (header.hash !== state.anchor.hash.toLowerCase()) {
      console.log("Anchor mismatch at block", state.anchor.number, "; full rebuild from", FACTORY_DEPLOY_BLOCK);
      state = emptyState();
    }
  }
  if (state.cursor > target) {
    console.log("Checkpoint cursor", state.cursor, "is ahead of block", target, "; full rebuild");
    state = emptyState();
  }
  let rewound;
  try {
    rewound = state.anchor ? rewind(state) : { state, scanFrom: FACTORY_DEPLOY_BLOCK };
  } catch (error) {
    console.log((error && error.message ? error.message : error) + "; full rebuild from " + FACTORY_DEPLOY_BLOCK);
    state = emptyState();
    rewound = { state, scanFrom: FACTORY_DEPLOY_BLOCK };
  }
  state = rewound.state;
  const scanFrom = rewound.scanFrom;
  const toBlock = Math.min(target, scanFrom - 1 + step);
  const end = await confirmedHeader(toBlock);
  if (process.env.V3_STATS_BLOCK_HASH && end.hash !== process.env.V3_STATS_BLOCK_HASH.toLowerCase()) {
    throw new Error("Block " + toBlock + " hash " + end.hash + " != " + process.env.V3_STATS_BLOCK_HASH);
  }
  console.log("Snapshot block", toBlock, end.hash, new Date(end.timestamp * 1000).toISOString());

  // 1. Pools already in the checkpoint. A cold start can take pool addresses from the
  // previous public file so the factory scan is only the new blocks. Swap amounts are
  // never copied from that file; they come from logs or from the version 2 checkpoint.
  const prevPools = readPrevious();
  const known = new Map(state.pools.map((p) => [lc(p.address), p]));
  let factoryFrom = scanFrom;
  if (!STABLE_ANCHOR && !state.pools.length && prevPools && Number.isInteger(prevPools.discovery.scannedToBlock)) {
    for (const p of prevPools.pools) {
      known.set(lc(p.address), {
        address: getAddress(p.address), token0: getAddress(p.token0.address), token1: getAddress(p.token1.address),
        fee: p.fee, tickSpacing: p.tickSpacing, createdBlock: p.createdBlock
      });
    }
    factoryFrom = Math.max(scanFrom, prevPools.discovery.scannedToBlock + 1);
  }
  const factoryLogs = factoryFrom <= toBlock
    ? await getLogs({ address: FACTORY, topics: [[TOPIC_POOL_CREATED, TOPIC_FEE_ENABLED]] }, factoryFrom, toBlock, STABLE_ANCHOR ? MAX_RANGE : 20000)
    : [];
  for (const log of factoryLogs) {
    if (STABLE_ANCHOR && log.topics[0] === TOPIC_FEE_ENABLED) {
      const {fee, tickSpacing} = factoryIface.parseLog(log).args;
      state.feeTiers.push({ fee: Number(fee), tickSpacing: Number(tickSpacing), block: Number(BigInt(log.blockNumber)) });
    }
    if (log.topics[0] !== TOPIC_POOL_CREATED) continue;
    const ev = factoryIface.parseLog(log);
    known.set(lc(ev.args.pool), {
      address: getAddress(ev.args.pool), token0: getAddress(ev.args.token0), token1: getAddress(ev.args.token1),
      fee: Number(ev.args.fee), tickSpacing: Number(ev.args.tickSpacing), createdBlock: Number(BigInt(log.blockNumber))
    });
  }
  if (NETWORK_ID === "polkadot-hub") {
    await discoverPolkadotHubPools(known, state, "0x" + toBlock.toString(16));
  }
  state.pools = [...known.values()].sort((a, b) => a.createdBlock - b.createdBlock || a.address.localeCompare(b.address));
  console.log("Pools:", state.pools.length, "(factory", factoryFrom, "→", toBlock + ", swaps from", scanFrom + ")");

  const seen = new Set(state.swaps.map((swap) => swap.tx.toLowerCase() + ":" + swap.logIndex));
  if (state.pools.length && scanFrom <= toBlock) {
    for (let i = 0; i < state.pools.length; i += 25) {
      const group = state.pools.slice(i, i + 25);
      const from = Math.max(scanFrom, Math.min(...group.map((p) => p.createdBlock)));
      const logs = await getLogs({ address: group.map((p) => p.address), topics: [TOPIC_SWAP] }, from, toBlock);
      for (const log of logs) {
        const pool = known.get(lc(log.address));
        const block = Number(BigInt(log.blockNumber));
        if (!pool || block < pool.createdBlock || block < scanFrom || block > toBlock) continue;
        const ev = poolIface.parseLog(log);
        const amount0 = BigInt(ev.args.amount0);
        const amount1 = BigInt(ev.args.amount1);
        if (amount0 === 0n || amount1 === 0n) {
          console.log("one-sided swap", block, pool.address, amount0.toString(), amount1.toString());
        }
        const legs = stableLegs(amount0, amount1, pool.token0, pool.token1);
        const tx = String(log.transactionHash).toLowerCase();
        const logIndex = Number(BigInt(log.logIndex));
        const id = tx + ":" + logIndex;
        if (seen.has(id)) throw new Error("Duplicate swap " + id);
        seen.add(id);
        state.swaps.push({
          block, pool: pool.address, tx, logIndex,
          amount0: amount0.toString(), amount1: amount1.toString(),
          stable0: legs.stable0.toString(), stable1: legs.stable1.toString()
        });
      }
    }
  }

  // WDOT emits Transfer(0x0 -> user) alongside Deposit, and Transfer(user -> 0x0)
  // alongside Withdrawal. accountWdotMintBurnLogs counts each mint or burn once.
  // discardWdotMintBurn drops that total so it is not added to TVL or volume.
  // Pool balances below come only from balanceOf.
  if (NETWORK_ID === "polkadot-hub" && scanFrom <= toBlock) {
    const wdotLogs = await getLogs({
      address: WRAPPED_NATIVE,
      topics: [[TOPIC_TRANSFER, TOPIC_DEPOSIT, TOPIC_WITHDRAWAL]]
    }, scanFrom, toBlock);
    const accounted = accountWdotMintBurnLogs(wdotLogs);
    if (discardWdotMintBurn(accounted) !== null) {
      throw new Error("WDOT mint/burn events must not be added to TVL or volume");
    }
    console.log("WDOT mint/burn counted once: mints", accounted.mints.toString(), "burns", accounted.burns.toString(), "dropped Deposit/Withdrawal duplicates", accounted.droppedDuplicates + ".", WDOT_MINT_BURN_NOTE);
  }

  const anchorNumber = Math.max(FACTORY_DEPLOY_BLOCK - 1, toBlock - OVERLAP);
  const anchor = await confirmedHeader(anchorNumber);
  if ((await confirmedHeader(toBlock)).hash !== end.hash) throw new Error("Snapshot block changed during the scan");
  const fromBlock7d = await windowStartBlock(end, WINDOW_7D_SECONDS);
  state.cursor = toBlock;
  state.anchor = { number: anchor.number, hash: anchor.hash };
  state.swaps = state.swaps.filter((swap) => swap.block <= toBlock);
  state.counts = { pools: state.pools.length, swaps: state.swaps.length };

  // 2. State snapshot at the confirmed block. The block tag is explicit, so this is not "latest".
  const tag = "0x" + toBlock.toString(16);
  const states = [];
  for (const p of state.pools) {
    const [onFactory] = await call(factoryIface, FACTORY, "getPool", [p.token0, p.token1, p.fee], tag);
    if (lc(onFactory) !== lc(p.address)) throw new Error("factory.getPool mismatch for " + p.address);
    const [t0, t1] = [await tokenMeta(p.token0, tag), await tokenMeta(p.token1, tag)];
    const slot0 = await call(poolIface, p.address, "slot0", [], tag);
    const [liquidity] = await call(poolIface, p.address, "liquidity", [], tag);
    const [b0] = await call(erc20Iface, p.token0, "balanceOf", [p.address], tag);
    const [b1] = await call(erc20Iface, p.token1, "balanceOf", [p.address], tag);
    states.push({
      ...p, t0, t1,
      sqrtPriceX96: BigInt(slot0[0]), tick: Number(slot0[1]), feeProtocol: Number(slot0[5]),
      liquidity: BigInt(liquidity), b0: BigInt(b0), b1: BigInt(b1)
    });
  }
  // Rows stay for the 7d window plus a margin. Older swaps roll into the
  // all-time aggregates once. The line stays at or before the anchor, so the
  // overlap rewind replays is never inside the aggregate.
  const pruneBefore = Math.max(FACTORY_DEPLOY_BLOCK, fromBlock7d - 5000);
  const through = Math.min(state.anchor.number, pruneBefore - 1);
  const poolsByAddress = new Map(state.pools.map((pool) => [lc(pool.address), pool]));
  const decimalsOf = new Map();
  for (const row of states) {
    decimalsOf.set(lc(row.token0), row.t0.decimals);
    decimalsOf.set(lc(row.token1), row.t1.decimals);
  }
  const quoteStored = (swap) => {
    const pool = poolsByAddress.get(lc(swap.pool));
    if (!pool) throw new Error("Swap pool missing while folding aggregates: " + swap.pool);
    return quoteSwap({
      amount0: BigInt(swap.amount0),
      amount1: BigInt(swap.amount1),
      token0: pool.token0,
      token1: pool.token1,
      decimals0: decimalsOf.get(lc(pool.token0)),
      decimals1: decimalsOf.get(lc(pool.token1)),
      fee: pool.fee,
      ethPrice: null
    });
  };
  state = foldAggregates(state, through, quoteStored);
  state.counts = { pools: state.pools.length, swaps: state.swaps.length };
  saveCheckpoint(STATE, state);
  markCommit();
  if (toBlock < target) {
    console.log("BACKFILL", toBlock, "of", target, "; public snapshot unchanged");
    return;
  }

  // 3. USD prices, same rules as the page: stables = $1, WBNB from the SoneVibe V3
  // USDT/WBNB pool (PancakeSwap V2 reserves if it has no liquidity), others via a pool vs USDT/WBNB.
  const prices = new Map();
  STABLES.forEach((a) => prices.set(a, { usd: 1, source: "stablecoin" }));
  // ETH for TVL comes only from the ETH/USDT pool, and only when that spot is usable.
  // A missing price stays unset. It is not filled from this pool's spot or from WBNB.
  const ethPool = !STABLE_ANCHOR && states.find((s) => lc(s.address) === lc(ETH_USDT_POOL));
  const ethPrice = ethUsdtPrice(ethPool ? {
    address: ethPool.address,
    token0: ethPool.token0,
    token1: ethPool.token1,
    liquidity: ethPool.liquidity,
    sqrtPriceX96: ethPool.sqrtPriceX96,
    decimals0: ethPool.t0.decimals,
    decimals1: ethPool.t1.decimals
  } : null);
  if (ethPrice != null) prices.set(lc(ETH), { usd: ethPrice, source: "SoneVibe V3 pool " + ETH_USDT_POOL });
  const ref = states
    .filter((s) => [lc(s.token0), lc(s.token1)].sort().join() === [lc(USDT), lc(WBNB)].sort().join() && s.liquidity > 0n && s.sqrtPriceX96 > 0n)
    .sort((a, b) => (b.liquidity > a.liquidity ? 1 : -1))[0];
  if (!STABLE_ANCHOR && ref) {
    const p = spotPrice(ref.sqrtPriceX96, ref.t0.decimals, ref.t1.decimals);
    const wbnbUsd = lc(ref.token0) === lc(WBNB) ? p : 1 / p;
    prices.set(lc(WBNB), { usd: wbnbUsd, source: "SoneVibe V3 pool " + ref.address });
  } else if (!STABLE_ANCHOR) {
    const [pair] = await call(v2FactoryIface, PCS_V2_FACTORY, "getPair", [USDT, WBNB], tag);
    const [r0, r1] = await call(v2PairIface, pair, "getReserves", [], tag);
    const [t0] = await call(v2PairIface, pair, "token0", [], tag);
    const wbnbUsd = lc(t0) === lc(USDT) ? Number(r0) / Number(r1) : Number(r1) / Number(r0);
    prices.set(lc(WBNB), { usd: wbnbUsd, source: "PancakeSwap V2 pair " + getAddress(pair) });
  }
  if (!STABLE_ANCHOR && !(prices.get(lc(WBNB)).usd > 0)) throw new Error("Invalid WBNB price");
  for (const base of (STABLE_ANCHOR ? [...NETWORK_STABLES, WRAPPED_NATIVE] : [USDT, WBNB]).map(lc)) {
    if (!prices.has(base)) continue;
    for (const s of states.filter((x) => x.liquidity > 0n && x.sqrtPriceX96 > 0n).sort((a, b) => (b.liquidity > a.liquidity ? 1 : -1))) {
      const is0 = lc(s.token0) === base;
      const is1 = lc(s.token1) === base;
      if (!is0 && !is1) continue;
      const other = lc(is0 ? s.token1 : s.token0);
      if ((!STABLE_ANCHOR && other === lc(ETH)) || prices.has(other)) continue;
      const p = spotPrice(s.sqrtPriceX96, s.t0.decimals, s.t1.decimals); // token1 per token0
      const basePerOther = is0 ? 1 / p : p;
      const usd = basePerOther * prices.get(base).usd;
      if (Number.isFinite(usd) && usd > 0) prices.set(other, { usd, source: "SoneVibe V3 pool " + s.address });
    }
  }
  const priceOf = (s, side) => {
    let p0 = prices.has(lc(s.token0)) ? prices.get(lc(s.token0)).usd : null;
    let p1 = prices.has(lc(s.token1)) ? prices.get(lc(s.token1)).usd : null;
    const spot = s.sqrtPriceX96 > 0n && (!STABLE_ANCHOR || s.liquidity > 0n) ? spotPrice(s.sqrtPriceX96, s.t0.decimals, s.t1.decimals) : null;
    if (p0 == null && p1 != null && spot && (STABLE_ANCHOR || lc(s.token0) !== lc(ETH))) p0 = spot * p1;
    if (p1 == null && p0 != null && spot && (STABLE_ANCHOR || lc(s.token1) !== lc(ETH))) p1 = p0 / spot;
    return side === 0 ? p0 : p1;
  };

  // Independent TVL prices for BNB. Displayed token usd and aprBasisUsd keep the
  // previous on-chain derivation above. WBNB TVL no longer uses the V3 pool spot.
  const prevSnapshot = readPrevious();
  const tvlPrices = new Map();
  let spcxbQuote = null;
  if (!STABLE_ANCHOR) {
    for (const stable of STABLES) tvlPrices.set(lc(stable), { usd: 1, source: "anchor" });
    for (const [token, feed] of Object.entries(CHAINLINK_BSC)) {
      const usd = await readChainlinkUsd(feed, end.timestamp, tag);
      if (usd != null) tvlPrices.set(token, { usd, source: "chainlink" });
    }
    spcxbQuote = await readSpcxbUsd(prevSnapshot, Math.floor(Date.now() / 1000), prices.get(lc(SPCXB))?.usd ?? null);
    if (spcxbQuote) tvlPrices.set(lc(SPCXB), { usd: spcxbQuote.usd, source: spcxbQuote.source });
  }
  const bnbAnchors = STABLES.map(lc);

  // 4. Windows over the swaps stored in the checkpoint. Both deltas are kept, so the
  // stablecoin output is available when it was not the input. Nothing here re-reads logs.
  const fromBlock = await windowStartBlock(end, WINDOW_SECONDS);
  if (fromBlock7d > fromBlock) throw new Error("7d window starts after the 24h window");
  const start = await confirmedHeader(fromBlock);
  const start7d = await confirmedHeader(fromBlock7d);
  const dailyDays = await dailyWindow(start7d.timestamp, end.timestamp, fromBlock7d, toBlock);
  const dailyOut = dailyDays.map((d) => ({ day: d.day, volumeUsd: 0, feesUsd: 0, swaps: 0, unpricedSwaps: 0 }));
  const byState = new Map(states.map((s) => [lc(s.address), s]));
  const dayAcc = new Map(states.map((s) => [lc(s.address), blankAcc()]));
  const weekAcc = new Map(states.map((s) => [lc(s.address), blankAcc()]));
  const dailyAcc = dailyDays.map(() => new Map());
  for (const sw of state.swaps) {
    if (sw.block < fromBlock7d || sw.block > toBlock) continue;
    const s = byState.get(lc(sw.pool));
    if (!s) throw new Error("Swap for a pool that is not in the snapshot: " + sw.pool);
    const quote = quoteSwap({
      amount0: BigInt(sw.amount0), amount1: BigInt(sw.amount1),
      token0: s.token0, token1: s.token1,
      decimals0: s.t0.decimals, decimals1: s.t1.decimals,
      fee: s.fee, ethPrice
    });
    if (quote.stable0.toString() !== sw.stable0 || quote.stable1.toString() !== sw.stable1) {
      throw new Error("Stored stable leg does not match swap " + sw.tx + ":" + sw.logIndex);
    }
    addQuote(weekAcc.get(lc(s.address)), quote, s.feeProtocol);
    const dayIndex = dayIndexForBlock(dailyDays, sw.block);
    let part = dailyAcc[dayIndex].get(lc(s.address));
    if (!part) dailyAcc[dayIndex].set(lc(s.address), part = blankAcc());
    addQuote(part, quote, s.feeProtocol);
    if (sw.block >= fromBlock) addQuote(dayAcc.get(lc(s.address)), quote, s.feeProtocol);
  }

  function volumeFigure(acc) {
    if (acc.count === 0) return 0;
    if (acc.priced === 0) return null;
    return pricedUsd(acc.base, acc.priced);
  }

  function feeFigure(acc, base) {
    if (acc.count === 0) return 0;
    if (acc.priced === 0) return null;
    return pricedUsd(base, acc.priced);
  }

  // 5. Per-pool and protocol numbers.
  // Volume and fee USD share the stable leg. Fee USD is that volume times the
  // PoolCreated tier / 1_000_000. An unpriced swap increments unpricedSwaps once
  // and adds to neither figure. Its input-token fee is kept in the token amounts.
  const outPools = [];
  const totals = { tvlUsd: 0, aprBasisUsd: 0, volume24hUsd: 0, fees24hUsd: 0, lpFees24hUsd: 0, swaps24h: 0, pools: states.length, pricedPools: 0 };
  totals.volume7dUsd = 0;
  totals.fees7dUsd = 0;
  totals.lpFees7dUsd = 0;
  totals.swaps7d = 0;
  let unpriced24 = 0;
  let unpriced7 = 0;
  for (const s of states) {
    const day = dayAcc.get(lc(s.address));
    const w = weekAcc.get(lc(s.address));
    const in0 = day.in0;
    const in1 = day.in1;
    const fee0 = in0 * BigInt(s.fee) / 1000000n;
    const fee1 = in1 * BigInt(s.fee) / 1000000n;
    const p0 = priceOf(s, 0);
    const p1 = priceOf(s, 1);
    const priced = p0 != null && p1 != null;
    const aprBasisUsd = priced ? toFloat(s.b0, s.t0.decimals) * p0 + toFloat(s.b1, s.t1.decimals) * p1 : null;
    let tvlUsd = aprBasisUsd;
    let tvlMeta = null;
    if (!STABLE_ANCHOR) {
      const q0 = tvlPrices.get(lc(s.token0));
      const q1 = tvlPrices.get(lc(s.token1));
      tvlMeta = poolTvl({
        chainId: CHAIN_ID,
        token0: s.token0,
        token1: s.token1,
        amount0: toFloat(s.b0, s.t0.decimals),
        amount1: toFloat(s.b1, s.t1.decimals),
        price0: q0 ? q0.usd : p0,
        price1: q1 ? q1.usd : p1,
        source0: q0 ? q0.source : (p0 != null ? "pool-spot" : null),
        source1: q1 ? q1.source : (p1 != null ? "pool-spot" : null),
        poolAddress: s.address,
        anchors: bnbAnchors
      });
      tvlUsd = tvlMeta.usd;
    }
    const volume24hUsd = volumeFigure(day);
    const fees24hUsd = feeFigure(day, day.feeBase);
    const lpFees24hUsd = feeFigure(day, day.lpBase);
    const feeApr = feeAprFromBasis(lpFees24hUsd, aprBasisUsd);
    const fee0w = w.in0 * BigInt(s.fee) / 1000000n;
    const fee1w = w.in1 * BigInt(s.fee) / 1000000n;
    const volume7dUsd = volumeFigure(w);
    const fees7dUsd = feeFigure(w, w.feeBase);
    const lpFees7dUsd = feeFigure(w, w.lpBase);
    if (priced) {
      totals.pricedPools++;
      totals.aprBasisUsd += aprBasisUsd;
      if (STABLE_ANCHOR) totals.tvlUsd += tvlUsd;
    }
    if (!STABLE_ANCHOR) totals.tvlUsd += tvlUsd;
    if (typeof fees24hUsd === "number" && day.priced > 0) {
      totals.fees24hUsd += fees24hUsd;
      totals.lpFees24hUsd += lpFees24hUsd;
    }
    if (typeof fees7dUsd === "number" && w.priced > 0) {
      totals.fees7dUsd += fees7dUsd;
      totals.lpFees7dUsd += lpFees7dUsd;
    }
    if (typeof volume24hUsd === "number" && day.priced > 0) totals.volume24hUsd += volume24hUsd;
    if (typeof volume7dUsd === "number" && w.priced > 0) totals.volume7dUsd += volume7dUsd;
    unpriced24 += day.unpriced;
    unpriced7 += w.unpriced;
    totals.swaps24h += day.count;
    totals.swaps7d += w.count;
    for (let i = 0; i < dailyOut.length; i++) {
      const part = dailyAcc[i].get(lc(s.address));
      if (!part) continue;
      dailyOut[i].swaps += part.count;
      dailyOut[i].unpricedSwaps += part.unpriced;
      if (part.priced > 0) {
        const dayVolume = pricedUsd(part.base, part.priced);
        const dayFees = pricedUsd(part.feeBase, part.priced);
        if (!Number.isFinite(dayVolume) || dayVolume < 0 || !Number.isFinite(dayFees) || dayFees < 0) {
          throw new Error("Bad daily USD for pool " + s.address);
        }
        dailyOut[i].volumeUsd += dayVolume;
        dailyOut[i].feesUsd += dayFees;
      }
    }
    outPools.push({
      address: s.address,
      token0: { address: s.t0.address, symbol: s.t0.symbol, decimals: s.t0.decimals, usd: round(p0, 8) },
      token1: { address: s.t1.address, symbol: s.t1.symbol, decimals: s.t1.decimals, usd: round(p1, 8) },
      fee: s.fee,
      tickSpacing: s.tickSpacing,
      createdBlock: s.createdBlock,
      sqrtPriceX96: s.sqrtPriceX96.toString(),
      tick: s.tick,
      liquidity: s.liquidity.toString(),
      feeProtocol: s.feeProtocol,
      balances: { token0: formatUnits(s.b0, s.t0.decimals), token1: formatUnits(s.b1, s.t1.decimals) },
      tvlUsd: round(tvlUsd, 2),
      aprBasisUsd: round(aprBasisUsd, 2),
      ...(!STABLE_ANCHOR ? {
        tvlMethod: TVL_METHOD,
        tvlComplete: tvlMeta.complete,
        unpricedTokens: tvlMeta.unpricedTokens.map((addr) => getAddress(addr)),
        ...(tvlMeta.excludedOwnToken.length ? {
          ownToken: {
            address: getAddress(tvlMeta.excludedOwnToken[0].address),
            amount: formatUnits(lc(s.token0) === lc(tvlMeta.excludedOwnToken[0].address) ? s.b0 : s.b1, lc(s.token0) === lc(tvlMeta.excludedOwnToken[0].address) ? s.t0.decimals : s.t1.decimals),
            notionalUsd: round(tvlMeta.excludedOwnToken[0].notionalUsd, 2),
            priceSource: "pool-spot",
            includedInTvl: false
          }
        } : {})
      } : {}),
      swaps24h: day.count,
      volume24h: { token0: formatUnits(in0, s.t0.decimals), token1: formatUnits(in1, s.t1.decimals), usd: round(volume24hUsd, 2) },
      fees24h: { token0: formatUnits(fee0, s.t0.decimals), token1: formatUnits(fee1, s.t1.decimals), usd: round(fees24hUsd, 4), lpUsd: round(lpFees24hUsd, 4) },
      feeApr: round(feeApr, 4),
      swaps7d: w.count,
      // Reuse the per-pool UTC buckets behind totals. No additional RPCs.
      daily7d: dailyDays.map(({ day }, i) => {
        const part = dailyAcc[i].get(lc(s.address)) || blankAcc();
        return { day, volumeUsd: round(volumeFigure(part), 4), swaps: part.count, unpricedSwaps: part.unpriced };
      }),
      volume7d: { token0: formatUnits(w.in0, s.t0.decimals), token1: formatUnits(w.in1, s.t1.decimals), usd: round(volume7dUsd, 2) },
      fees7d: { token0: formatUnits(fee0w, s.t0.decimals), token1: formatUnits(fee1w, s.t1.decimals), usd: round(fees7dUsd, 4), lpUsd: round(lpFees7dUsd, 4) }
    });
  }
  const volume24Published = totals.swaps24h > 0 && unpriced24 === totals.swaps24h ? null : round(totals.volume24hUsd, 2);
  const volume7Published = totals.swaps7d > 0 && unpriced7 === totals.swaps7d ? null : round(totals.volume7dUsd, 2);
  const fees24Published = totals.swaps24h > 0 && unpriced24 === totals.swaps24h ? null : round(totals.fees24hUsd, 4);
  const fees7Published = totals.swaps7d > 0 && unpriced7 === totals.swaps7d ? null : round(totals.fees7dUsd, 4);
  const lp24Published = totals.swaps24h > 0 && unpriced24 === totals.swaps24h ? null : round(totals.lpFees24hUsd, 4);
  const lp7Published = totals.swaps7d > 0 && unpriced7 === totals.swaps7d ? null : round(totals.lpFees7dUsd, 4);
  let historyVolume = BigInt(state.aggregates.volume1e18);
  let historyFees = BigInt(state.aggregates.fees1e18);
  let historySwaps = state.aggregates.swaps;
  let historyUnpriced = state.aggregates.unpricedSwaps;
  const historyFeesByToken = new Map();
  for (const [addr, row] of Object.entries(state.aggregates.unpricedFeesByToken)) {
    historyFeesByToken.set(getAddress(addr), { amount: BigInt(row.amount), decimals: row.decimals });
  }
  for (const swap of state.swaps) {
    if (swap.block > toBlock) continue;
    const quoted = quoteStored(swap);
    historySwaps += 1;
    if (quoted.unpriced) {
      historyUnpriced += 1;
      recordUnpricedFee(historyFeesByToken, quoted);
    } else {
      historyVolume += quoted.volume1e18;
      historyFees += quoted.feeUsd1e18;
    }
  }
  const historyAllUnpriced = historySwaps > 0 && historyUnpriced === historySwaps;
  const history = {
    fromBlock: FACTORY_DEPLOY_BLOCK,
    toBlock,
    volumeUsd: historyAllUnpriced ? null : round(Number(formatUnits(historyVolume, 18)), 2),
    feesUsd: historyAllUnpriced ? null : round(Number(formatUnits(historyFees, 18)), 4),
    swaps: historySwaps,
    unpricedSwaps: historyUnpriced,
    unpricedFeesByToken: unpricedFeesByToken(historyFeesByToken)
  };
  const anyPriced = totals.pricedPools > 0;
  const notes = [
    tvlNote(),
    "Volume = the stablecoin side of each swap, counted once, at $1 of that stablecoin (by address and decimals). It does not use a snapshot or spot price.",
    "Fee USD = that stable-leg volume × the pool fee tier from PoolCreated / 1000000. The fee token amount is the input × the same tier. lpUsd excludes the protocol share (slot0.feeProtocol) at the snapshot.",
    "A swap with no stablecoin leg is counted once in unpricedSwaps. Its volumeUsd and feesUsd are omitted, not reported as zero. history.unpricedFeesByToken keeps those fees in each input token's own units.",
    "Changing the snapshot price changes TVL. It does not change historical volume or fee USD.",
    "volume token0 and token1 are input amounts. volume usd is the stablecoin side.",
    "Fee APR = LP fees (24h) x 365 / TVL. Variable, not guaranteed.",
    "daily7d = each UTC day in the 7d window, oldest first: day, volumeUsd, feesUsd, swaps, unpricedSwaps. Days with no swaps are zeros. Sums match the 7d totals.",
    "activity24h counts pool Swap recipients, including contracts and routers, not people. Repeat means at least two distinct transactions. topRecipientSwaps counts events, not volume. Null means incomplete coverage. History and volume may include bots and experiments, not just organic trading."
  ];
  if (NETWORK_ID === "polkadot-hub") notes.push(REVIVE_DISCOVERY_NOTE, WDOT_MINT_BURN_NOTE);
  const result = {
    schemaVersion: SCHEMA_VERSION,
    chainId: CHAIN_ID,
    factory: FACTORY,
    updatedAt: end.timestamp,
    updatedAtIso: new Date(end.timestamp * 1000).toISOString(),
    window: { seconds: WINDOW_SECONDS, fromBlock, toBlock, fromTimestamp: start.timestamp, toTimestamp: end.timestamp },
    window7d: { seconds: WINDOW_7D_SECONDS, fromBlock: fromBlock7d, toBlock, fromTimestamp: start7d.timestamp, toTimestamp: end.timestamp },
    discovery: { deployBlock: FACTORY_DEPLOY_BLOCK, scannedToBlock: toBlock, ...(STABLE_ANCHOR ? { blockHash: end.hash, feeTiers: [...state.feeTiers].sort((a,b) => a.fee-b.fee) } : {}) },
    prices: Object.fromEntries([...prices.entries()].map(([a, v]) => [getAddress(a), { usd: round(v.usd, 8), source: v.source }])),
    ...(!STABLE_ANCHOR ? {
      priceCache: spcxbQuote && !spcxbQuote.cached
        ? { spcxb: { usd: spcxbQuote.usd, timestamp: spcxbQuote.timestamp, confidence: spcxbQuote.confidence, source: "defillama" } }
        : (prevSnapshot && prevSnapshot.priceCache ? prevSnapshot.priceCache : undefined)
    } : {}),
    notes,
    history,
    activity24h: fromBlock === FACTORY_DEPLOY_BLOCK && start.timestamp > end.timestamp - WINDOW_SECONDS
      ? null : await recipientActivity(state.swaps.filter(s => s.block >= fromBlock && s.block <= toBlock)),
    totals: {
      tvlUsd: anyPriced || (STABLE_ANCHOR && states.length === 0) || !STABLE_ANCHOR ? round(totals.tvlUsd, 2) : null,
      aprBasisUsd: anyPriced ? round(totals.aprBasisUsd, 2) : null,
      volume24hUsd: volume24Published,
      fees24hUsd: fees24Published,
      lpFees24hUsd: lp24Published,
      feeApr: anyPriced && totals.aprBasisUsd > 0 && typeof lp24Published === "number" ? round(lp24Published * 365 / totals.aprBasisUsd * 100, 4) : null,
      swaps24h: totals.swaps24h,
      pools: totals.pools,
      pricedPools: totals.pricedPools,
      volume7dUsd: volume7Published,
      fees7dUsd: fees7Published,
      lpFees7dUsd: lp7Published,
      swaps7d: totals.swaps7d,
      // 4 decimal places keeps the sum of the days within $0.01 of the rounded 7d totals.
      daily7d: dailyOut.map((row) => ({
        day: row.day,
        volumeUsd: round(row.volumeUsd, 4),
        feesUsd: round(row.feesUsd, 4),
        swaps: row.swaps,
        unpricedSwaps: row.unpricedSwaps
      }))
    },
    pools: outPools
  };
  const prev = readPrevious();
  if (prev && prev.pools.length > result.pools.length) throw new Error("Pool list shrank; refusing to write.");
  if (prev && Number.isInteger(prev.discovery.scannedToBlock) && toBlock < prev.discovery.scannedToBlock) {
    throw new Error("Refusing to replace a newer snapshot");
  }
  validate(result);

  // Reached only after the scan, the state snapshot and validate(). The checkpoint
  // is already saved. This write is the public file, and only for a complete window.
  const material = isMaterial(prev, result);
  mkdirSync(dirname(OUT), { recursive: true });
  const tmp = OUT + ".tmp";
  writeFileSync(tmp, JSON.stringify(result, null, 2) + "\n");
  renameSync(tmp, OUT);
  console.log("PUBLISHED", OUT, "| pools", result.pools.length, "| swaps24h", totals.swaps24h,
    "| TVL $" + result.totals.tvlUsd, "| vol24h $" + result.totals.volume24hUsd, "| material", material);
  console.log("7d window", fromBlock7d, "→", toBlock, "| swaps7d", totals.swaps7d,
    "| vol7d $" + result.totals.volume7dUsd, "| fees7d $" + result.totals.fees7dUsd);
  console.log("daily7d", result.totals.daily7d.map((row) => row.day + " $" + row.volumeUsd + " /" + row.swaps).join(" | "));
  console.log("ACCEPTANCE", JSON.stringify({
    block: toBlock,
    hash: end.hash,
    pools: result.pools.length,
    swaps24h: result.totals.swaps24h,
    swaps7d: result.totals.swaps7d,
    volume24hUsd: result.totals.volume24hUsd,
    volume7dUsd: result.totals.volume7dUsd,
    fees24hUsd: result.totals.fees24hUsd,
    fees7dUsd: result.totals.fees7dUsd,
    tvlUsd: result.totals.tvlUsd,
    daily7d: result.totals.daily7d,
    history: result.history
  }));
}

function validate(r) {
  const finiteOrNull = (v) => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (!(r.window.fromBlock <= r.window.toBlock)) throw new Error("Bad window");
  if (!r.history || r.history.fromBlock !== FACTORY_DEPLOY_BLOCK || r.history.toBlock !== r.window.toBlock) throw new Error("Bad history window");
  if (!Number.isInteger(r.history.swaps) || r.history.swaps < r.totals.swaps7d) throw new Error("History swaps below the 7d count");
  if (!Number.isInteger(r.history.unpricedSwaps) || r.history.unpricedSwaps < 0 || r.history.unpricedSwaps > r.history.swaps) throw new Error("Bad history unpriced count");
  if (!r.history.unpricedFeesByToken || typeof r.history.unpricedFeesByToken !== "object" || Array.isArray(r.history.unpricedFeesByToken)) throw new Error("Bad history fee map");
  if (typeof r.history.volumeUsd === "number" && typeof r.totals.volume7dUsd === "number" && r.history.volumeUsd + 0.02 < r.totals.volume7dUsd) throw new Error("History volume below the 7d volume");
  if (typeof r.history.feesUsd === "number" && typeof r.totals.fees7dUsd === "number" && r.history.feesUsd + 0.02 < r.totals.fees7dUsd) throw new Error("History fees below the 7d fees");
  if (!Object.entries(r.totals).every(([key, value]) => key === "daily7d" || finiteOrNull(value))) throw new Error("Bad totals");
  for (const p of r.pools) {
    if (![p.tvlUsd, p.volume24h.usd, p.fees24h.usd, p.fees24h.lpUsd, p.feeApr].every(finiteOrNull)) throw new Error("Bad numbers for pool " + p.address);
  }
  if (!r.window7d || !(r.window7d.fromBlock <= r.window7d.toBlock)) throw new Error("Bad 7d window");
  if (![r.totals.volume7dUsd, r.totals.fees7dUsd, r.totals.lpFees7dUsd].every(finiteOrNull)) throw new Error("Bad 7d totals");
  if (!Number.isInteger(r.totals.swaps7d) || r.totals.swaps7d < 0) throw new Error("Bad 7d swap count");
  if (typeof r.totals.volume7dUsd === "number" && typeof r.totals.volume24hUsd === "number" && r.totals.volume7dUsd + 0.02 < r.totals.volume24hUsd) {
    throw new Error("7d volume below 24h volume");
  }
  if (r.totals.swaps7d < r.totals.swaps24h) throw new Error("7d swaps below 24h swaps");
  for (const p of r.pools) {
    if (!p.volume7d || !p.fees7d || !Number.isInteger(p.swaps7d)) throw new Error("Missing 7d numbers for pool " + p.address);
    if (![p.volume7d.usd, p.fees7d.usd, p.fees7d.lpUsd].every(finiteOrNull)) throw new Error("Bad 7d numbers for pool " + p.address);
    if (p.swaps7d < p.swaps24h) throw new Error("7d swaps below 24h for pool " + p.address);
  }
  assertDaily7d(r);
}

// Fail closed when the published days do not add up to the published 7d totals.
function assertDaily7d(r) {
  const days = r.totals && r.totals.daily7d;
  if (!Array.isArray(days) || days.length < 1 || days.length > 8) throw new Error("Bad daily7d length");
  const fromTs = r.window7d && r.window7d.fromTimestamp;
  const toTs = r.window7d && r.window7d.toTimestamp;
  if (typeof fromTs !== "number" || typeof toTs !== "number" || !(fromTs <= toTs)) throw new Error("Bad daily7d window");
  if (days[0].day !== utcDayString(fromTs) || days[days.length - 1].day !== utcDayString(toTs)) {
    throw new Error("daily7d does not cover the 7d window");
  }
  let volume = 0, fees = 0, swaps = 0;
  let prev = "";
  for (const row of days) {
    if (!row || !validUtcDay(row.day)) throw new Error("Bad daily7d day");
    if (prev && !isNextUtcDay(prev, row.day)) throw new Error("daily7d days are not consecutive");
    prev = row.day;
    for (const key of ["volumeUsd", "feesUsd", "swaps", "unpricedSwaps"]) {
      const value = row[key];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Bad daily7d " + key);
    }
    if (!Number.isInteger(row.swaps) || !Number.isInteger(row.unpricedSwaps) || row.unpricedSwaps > row.swaps) {
      throw new Error("Bad daily7d swap counts");
    }
    volume += row.volumeUsd;
    fees += row.feesUsd;
    swaps += row.swaps;
  }
  if (swaps !== r.totals.swaps7d) throw new Error("daily7d swaps do not match swaps7d (" + swaps + " != " + r.totals.swaps7d + ")");
  const close = (sum, total, label) => {
    if (typeof total === "number") {
      // 1e-6 absorbs binary float dust on a difference that is exactly one cent.
      if (Math.abs(sum - total) > 0.01 + 1e-6) throw new Error("daily7d " + label + " differs from the 7d total by more than 0.01 (" + sum + " vs " + total + ")");
    } else if (sum !== 0) {
      throw new Error("daily7d " + label + " set without a 7d total");
    }
  };
  close(volume, r.totals.volume7dUsd, "volume");
  close(fees, r.totals.fees7dUsd, "fees");
}

// A change is "material" when the pool set or swap counts change, or a USD figure moves by more than 1%.
function isMaterial(prev, next) {
  if (prev && (!prev.totals || !("volume7dUsd" in prev.totals) || !("swaps7d" in prev.totals))) return true;
  if (!prev || prev.pools.length !== next.pools.length) return true;
  const near = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * 0.01));
  const byAddr = new Map(prev.pools.map((p) => [lc(p.address), p]));
  for (const p of next.pools) {
    const o = byAddr.get(lc(p.address));
    if (!o || o.swaps24h !== p.swaps24h || !near(o.tvlUsd, p.tvlUsd) || !near(o.volume24h.usd, p.volume24h.usd)) return true;
  }
  return !near(prev.totals.tvlUsd, next.totals.tvlUsd) || !near(prev.totals.volume24hUsd, next.totals.volume24hUsd);
}

function selfCheckDaily7d() {
  const fromTs = Date.UTC(2026, 11, 3, 3, 44, 25) / 1000;
  const toTs = Date.UTC(2026, 11, 5, 16, 8, 31) / 1000;
  if (utcDayString(fromTs) !== "2026-12-03" || utcDayString(toTs) !== "2026-12-05") throw new Error("daily7d self-check day");
  if (utcDayStart(fromTs) !== Date.UTC(2026, 11, 3) / 1000) throw new Error("daily7d self-check midnight");
  const bounds = [
    { day: "2026-12-03", block: 100 },
    { day: "2026-12-04", block: 200 },
    { day: "2026-12-05", block: 200 }
  ];
  if (dayIndexForBlock(bounds, 100) !== 0 || dayIndexForBlock(bounds, 199) !== 0 || dayIndexForBlock(bounds, 200) !== 2) {
    throw new Error("daily7d self-check bucket");
  }
  const sample = () => ({
    window7d: { fromTimestamp: fromTs, toTimestamp: toTs },
    totals: {
      volume7dUsd: 3.01,
      fees7dUsd: 0.01,
      swaps7d: 4,
      daily7d: [
        { day: "2026-12-03", volumeUsd: 1, feesUsd: 0.004, swaps: 1, unpricedSwaps: 1 },
        { day: "2026-12-04", volumeUsd: 0, feesUsd: 0, swaps: 0, unpricedSwaps: 0 },
        { day: "2026-12-05", volumeUsd: 2.01, feesUsd: 0.006, swaps: 3, unpricedSwaps: 0 }
      ]
    }
  });
  assertDaily7d(sample());
  const edge = sample();
  edge.totals.daily7d[2].volumeUsd = 2.02;
  assertDaily7d(edge);
  const bad = sample();
  bad.totals.daily7d[2].volumeUsd = 2.03;
  let rejected = false;
  try { assertDaily7d(bad); } catch { rejected = true; }
  if (!rejected) throw new Error("daily7d self-check did not reject a bad sum");
  const gap = sample();
  gap.totals.daily7d.splice(1, 1);
  rejected = false;
  try { assertDaily7d(gap); } catch { rejected = true; }
  if (!rejected) throw new Error("daily7d self-check did not reject a missing day");
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  selfCheckDaily7d();
  if (process.argv.includes("--self-check")) {
    console.log("daily7d self-check ok");
    process.exit(0);
  }
  if (!DEPLOYED) {
    console.log("v3-stats: " + NETWORK_ID + " is pre-deploy (factory and deployBlock are empty). No scan and no output.");
    process.exit(0);
  }
  const started = Date.now();
  main().then(() => {
    console.log("elapsed_s", ((Date.now() - started) / 1000).toFixed(1));
  }).catch((error) => {
    console.error("v3-stats failed, output not written:", error && error.stack ? error.stack : error);
    process.exit(1);
  });
}
