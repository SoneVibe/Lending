// SoneVibe V3 stats builder.
//
// Reads BNB Chain directly (no third-party indexer) and writes docs/data/v3-stats.json:
// pools from factory PoolCreated logs, TVL from pool token balances, and 24h volume / fees
// from pool Swap logs. An eth_getLogs chunk is kept only when two endpoints return the
// same logs. Any error aborts the run before the output is written, so the last good
// file is kept and nothing partial or invented is ever published.
//
// Env:
//   V3_STATS_RPCS        comma-separated BNB Chain RPC URLs (two or more; rotated for calls)
//   V3_STATS_OUT         output path (default: ../../docs/data/v3-stats.json)
//   V3_STATS_LOG_RANGE   max blocks per eth_getLogs call (default: 5000)
//   GITHUB_OUTPUT        when set, "commit=true|false" is appended for the workflow

import { readFileSync, writeFileSync, renameSync, mkdirSync, appendFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Interface, formatUnits, getAddress, id as topicId } from "ethers";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA_VERSION = 1;
const CHAIN_ID = 56;
const FACTORY = "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0";
// Block of the factory deployment tx 0x2f5d63de…7c89 (OwnerChanged + FeeAmountEnabled logs).
const FACTORY_DEPLOY_BLOCK = 137120115;
const WBNB = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
const USDT = "0x55d398326f99059fF775485246999027B3197955";
const PCS_V2_FACTORY = "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
// Same list as docs/js/v3.js: stablecoins counted as $1, matched by address only.
const STABLES = [
  "0x55d398326f99059ff775485246999027b3197955", // USDT
  "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", // USDC
  "0xe9e7cea3dedca5984780bafc599bd69add087d56", // BUSD
  "0xc5f0f7b66764f6ec8c8dff7ba683102295e16409", // FDUSD
  "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d"  // USD1
];
const DEFAULT_RPCS = [
  "https://bsc.publicnode.com",
  "https://bsc-rpc.publicnode.com",
  "https://bsc-dataseed.bnbchain.org",
  "https://bsc-dataseed1.defibit.io",
  "https://bsc-dataseed1.ninicoin.io",
  // Keyless confirmers for eth_getLogs. No API key in the URL.
  "https://bsc.rpc.sentio.xyz",
  "https://bsc.api.pocket.network",
  "https://bsc.mytokenpocket.vip"
];
const WINDOW_SECONDS = 24 * 3600;
const WINDOW_7D_SECONDS = 7 * 24 * 3600;
const CONFIRMATIONS = 3;
const REFRESH_SECONDS = 55 * 60;

const RPCS = [...new Set((process.env.V3_STATS_RPCS || DEFAULT_RPCS.join(","))
  .split(",").map((s) => s.trim()).filter(Boolean))];
const OUT = resolve(process.env.V3_STATS_OUT || resolve(HERE, "../../docs/data/v3-stats.json"));
const MAX_RANGE = Math.max(50, Number(process.env.V3_STATS_LOG_RANGE) || 5000);
const MAX_CHUNK_ATTEMPTS = 8;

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpcOnce(url, method, params, parentSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  const onParent = () => ctrl.abort();
  if (parentSignal) {
    if (parentSignal.aborted) ctrl.abort();
    else parentSignal.addEventListener("abort", onParent, { once: true });
  }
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
    if (parentSignal) parentSignal.removeEventListener("abort", onParent);
  }
}

function isRangeError(error) {
  return /range|limit|too many|exceed|10000 results|block range|max results/i.test(String(error && error.message));
}

// `minHead`: skip an endpoint whose head is behind the block we need, so a lagging
// node can never return an empty (wrong) log page.
async function rpcAt(url, method, params, minHead) {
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

async function rpc(method, params, minHead) {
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

// publicnode can return a short page, and dataseed often returns "limit exceeded".
// Pairs from those families are tried after every other endpoint.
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
  pairs.sort((a, b) => a.penalty - b.penalty || a.i - b.i || a.j - b.j);
  return pairs;
}

// Chunked eth_getLogs over [from, to]. Both endpoints of a pair must pass minHead.
// The chunk is kept only when their deduped keys match and include every key either
// endpoint has already returned for this same span. Partial pages are not merged.
// Each chunk starts on the strongest pair. Range errors still halve the span (minimum
// 50) and that cap is kept. An unconfirmed chunk throws.
async function getLogs(filter, from, to) {
  const out = [];
  const pairs = logPairs();
  const preferred = Math.max(1, pairs.filter((p) => p.penalty === 0).length || pairs.length);
  let size = MAX_RANGE;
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
        const rangeErr = rejected.find((error) => isRangeError(error));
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
        if (isRangeError(error) && chunkSize > 50) {
          chunkSize = Math.max(50, Math.floor(chunkSize / 2));
          size = chunkSize;
        } else {
          rotate(false);
        }
        await sleep(200);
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

async function blockAt(n) {
  const b = await rpc("eth_getBlockByNumber", ["0x" + n.toString(16), false], n);
  if (!b) throw new Error("Block " + n + " not found");
  return { number: n, timestamp: Number(BigInt(b.timestamp)) };
}

// First block with timestamp >= ts, searched between lo and hi.
async function firstBlockAfter(ts, lo, hi) {
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await blockAt(mid)).timestamp >= ts) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

// daily7d block lookups only. Hard caps: 8 midnight boundaries and 5
// eth_getBlockByNumber calls each (the 5th closes a 2-block gap at an integer
// second). 45s wall clock. These calls never use bsc.mytokenpocket.vip.
const DAILY_BUDGET_MS = 45000;
const DAILY_MAX_BOUNDARIES = 8;
const DAILY_MAX_RPC_PER_BOUNDARY = 5;
const DAILY_NOTE = "daily7d splits the 7d window into UTC days, valued at the snapshot price. The first and last days are partial.";

function utcMidnight(ts) {
  const date = new Date(ts * 1000);
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000);
}

function dayString(ts) {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

function sleepSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error("daily7d time budget exceeded"));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("daily7d time budget exceeded"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function dailyRpcUrls() {
  return RPCS.filter((url) => endpointHost(url) !== "bsc.mytokenpocket.vip");
}

// One eth_getBlockByNumber through rpcOnce (the same client rpc() uses). A failure
// burns one of this boundary's 4 calls, then waits with rpc()'s backoff and rotates
// to the next non-mytokenpocket endpoint.
async function dailyBlockTimestamp(n, signal, slot, cache) {
  if (cache.has(n)) return cache.get(n);
  if (signal.aborted) throw new Error("daily7d time budget exceeded");
  if (slot.used >= DAILY_MAX_RPC_PER_BOUNDARY) {
    throw new Error("midnight lookup stopped at " + DAILY_MAX_RPC_PER_BOUNDARY + " RPC calls");
  }
  const urls = dailyRpcUrls();
  if (!urls.length) throw new Error("no RPC endpoint left after excluding mytokenpocket");
  const url = urls[slot.rot % urls.length];
  slot.rot += 1;
  slot.used += 1;
  slot.total += 1;
  let result;
  try {
    result = await rpcOnce(url, "eth_getBlockByNumber", ["0x" + n.toString(16), false], signal);
  } catch (error) {
    if (signal.aborted) throw new Error("daily7d time budget exceeded");
    if (slot.used >= DAILY_MAX_RPC_PER_BOUNDARY) throw error;
    // Same backoff as rpc(): 300ms times the attempt number, capped at 5.
    await sleepSignal(300 * Math.min(slot.used, 5), signal);
    return dailyBlockTimestamp(n, signal, slot, cache);
  }
  if (!result || result.timestamp == null) throw new Error("Block " + n + " not found");
  const ts = Number(BigInt(result.timestamp));
  if (!Number.isFinite(ts)) throw new Error("Bad timestamp for block " + n);
  cache.set(n, ts);
  return ts;
}

// Jump from the lower anchor by the block time measured on the segment just
// crossed (the window average on the first probe). At most 4 new block reads.
// This is not a bisection of the whole 7d range.
async function firstBlockAtOrAfter(midnight, lo, loTs, hi, hiTs, signal, slot, cache) {
  slot.used = 0;
  if (!(lo < hi && loTs < midnight && hiTs >= midnight)) {
    throw new Error("midnight " + midnight + " is outside the known window");
  }
  let rate = (hiTs - loTs) / (hi - lo);
  let hiIsProbe = false;
  if (!(rate > 0)) throw new Error("bad block time");
  while (hi > lo + 1) {
    if (slot.used >= DAILY_MAX_RPC_PER_BOUNDARY) {
      throw new Error("midnight " + midnight + " not resolved in " + DAILY_MAX_RPC_PER_BOUNDARY + " RPC calls");
    }
    let est;
    if (hiIsProbe && hiTs > loTs) {
      est = lo + Math.round((midnight - loTs) / ((hiTs - loTs) / (hi - lo)));
    } else {
      est = lo + Math.max(1, Math.round((midnight - loTs) / rate));
    }
    if (est <= lo) est = lo + 1;
    if (est >= hi) est = hi - 1;
    // Integer timestamps make the last second a short plateau. Step back across
    // that second instead of moving one block at a time.
    if (hiIsProbe && est >= hi - 1) {
      const back = Math.max(2, Math.round((Math.max(0, hiTs - midnight) + 1) / rate));
      const jumped = hi - back;
      if (jumped > lo && jumped < hi) est = jumped;
    }
    const before = hi - lo;
    const ts = await dailyBlockTimestamp(est, signal, slot, cache);
    if (ts >= midnight) {
      hi = est;
      hiTs = ts;
      hiIsProbe = true;
    } else {
      if (est > lo && ts > loTs) rate = (ts - loTs) / (est - lo);
      lo = est;
      loTs = ts;
    }
    if (hi - lo >= before) throw new Error("midnight " + midnight + " bracket did not shrink");
  }
  if (loTs < midnight && hiTs >= midnight) return hi;
  throw new Error("midnight " + midnight + " bracket did not cross");
}

async function resolveDayBounds(startTs, endTs, fromBlock, toBlock, signal, slot) {
  const cache = new Map([[fromBlock, startTs], [toBlock, endTs]]);
  const days = [];
  const lastMidnight = utcMidnight(endTs);
  for (let cursor = utcMidnight(startTs); cursor <= lastMidnight; cursor += 86400) days.push(cursor);
  if (days.length < 1 || days.length > DAILY_MAX_BOUNDARIES) {
    throw new Error("7d window covers " + days.length + " UTC days");
  }
  const interior = days.filter((ts) => ts > startTs);
  if (interior.length > DAILY_MAX_BOUNDARIES) throw new Error("more than " + DAILY_MAX_BOUNDARIES + " midnight boundaries");
  const blocks = [fromBlock];
  let lo = fromBlock;
  let loTs = startTs;
  for (const midnight of interior) {
    const found = await firstBlockAtOrAfter(midnight, lo, loTs, toBlock, endTs, signal, slot, cache);
    if (found < lo || found > toBlock) throw new Error("midnight block " + found + " left the 7d window");
    blocks.push(found);
    lo = found;
    loTs = cache.get(found);
  }
  blocks.push(toBlock + 1);
  return { days: days.map(dayString), blocks, lookups: interior.length, rpcCalls: slot.total };
}

function dayIndex(blockNumber, blocks) {
  for (let i = 0; i < blocks.length - 1; i++) {
    if (blockNumber >= blocks[i] && blockNumber < blocks[i + 1]) return i;
  }
  return -1;
}

function swapBlockNumber(log) {
  try {
    const n = Number(BigInt(log.blockNumber));
    return Number.isSafeInteger(n) ? n : null;
  } catch (error) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const lc = (a) => String(a).toLowerCase();
const round = (v, d) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));
const toFloat = (amount, decimals) => Number(formatUnits(amount, decimals));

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

// token1 per token0 as a float, from slot0.sqrtPriceX96.
function spotPrice(sqrtPriceX96, d0, d1) {
  const s = Number(sqrtPriceX96) / 2 ** 96;
  return s * s * 10 ** (d0 - d1);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const chainId = Number(BigInt(await rpc("eth_chainId", [])));
  if (chainId !== CHAIN_ID) throw new Error("Wrong chain: " + chainId);
  const head = Number(BigInt(await rpc("eth_blockNumber", [])));
  const toBlock = head - CONFIRMATIONS;
  const tag = "0x" + toBlock.toString(16);
  const end = await blockAt(toBlock);
  console.log("Snapshot block", toBlock, new Date(end.timestamp * 1000).toISOString());

  // 1. Pools: previous list + incremental PoolCreated scan.
  const prev = readPrevious();
  const known = new Map();
  let scanFrom = FACTORY_DEPLOY_BLOCK;
  if (prev) {
    prev.pools.forEach((p) => known.set(lc(p.address), {
      address: p.address, token0: p.token0.address, token1: p.token1.address, fee: p.fee,
      tickSpacing: p.tickSpacing, createdBlock: p.createdBlock
    }));
    scanFrom = prev.discovery.scannedToBlock + 1;
  }
  const factoryLogs = scanFrom <= toBlock
    ? await getLogs({ address: FACTORY, topics: [[TOPIC_POOL_CREATED, TOPIC_FEE_ENABLED]] }, scanFrom, toBlock)
    : [];
  for (const log of factoryLogs) {
    if (log.topics[0] !== TOPIC_POOL_CREATED) continue;
    const ev = factoryIface.parseLog(log);
    known.set(lc(ev.args.pool), {
      address: getAddress(ev.args.pool), token0: getAddress(ev.args.token0), token1: getAddress(ev.args.token1),
      fee: Number(ev.args.fee), tickSpacing: Number(ev.args.tickSpacing), createdBlock: Number(BigInt(log.blockNumber))
    });
  }
  const pools = [...known.values()].sort((a, b) => a.createdBlock - b.createdBlock);
  if (prev && prev.pools.length > pools.length) throw new Error("Pool list shrank; refusing to write.");
  console.log("Pools:", pools.length, "(scanned", scanFrom, "→", toBlock + ")");

  // 2. State snapshot at toBlock (read first: public nodes only keep recent state).
  const states = [];
  for (const p of pools) {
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

  // 3. USD prices, same rules as the page: stables = $1, WBNB from the SoneVibe V3
  // USDT/WBNB pool (PancakeSwap V2 reserves if it has no liquidity), others via a pool vs USDT/WBNB.
  const prices = new Map();
  STABLES.forEach((a) => prices.set(a, { usd: 1, source: "stablecoin" }));
  const ref = states
    .filter((s) => [lc(s.token0), lc(s.token1)].sort().join() === [lc(USDT), lc(WBNB)].sort().join() && s.liquidity > 0n && s.sqrtPriceX96 > 0n)
    .sort((a, b) => (b.liquidity > a.liquidity ? 1 : -1))[0];
  if (ref) {
    const p = spotPrice(ref.sqrtPriceX96, ref.t0.decimals, ref.t1.decimals);
    const wbnbUsd = lc(ref.token0) === lc(WBNB) ? p : 1 / p;
    prices.set(lc(WBNB), { usd: wbnbUsd, source: "SoneVibe V3 pool " + ref.address });
  } else {
    const [pair] = await call(v2FactoryIface, PCS_V2_FACTORY, "getPair", [USDT, WBNB], tag);
    const [r0, r1] = await call(v2PairIface, pair, "getReserves", [], tag);
    const [t0] = await call(v2PairIface, pair, "token0", [], tag);
    const wbnbUsd = lc(t0) === lc(USDT) ? Number(r0) / Number(r1) : Number(r1) / Number(r0);
    prices.set(lc(WBNB), { usd: wbnbUsd, source: "PancakeSwap V2 pair " + getAddress(pair) });
  }
  if (!(prices.get(lc(WBNB)).usd > 0)) throw new Error("Invalid WBNB price");
  for (const base of [lc(USDT), lc(WBNB)]) {
    for (const s of states.filter((x) => x.liquidity > 0n && x.sqrtPriceX96 > 0n).sort((a, b) => (b.liquidity > a.liquidity ? 1 : -1))) {
      const is0 = lc(s.token0) === base;
      const is1 = lc(s.token1) === base;
      if (!is0 && !is1) continue;
      const other = lc(is0 ? s.token1 : s.token0);
      if (prices.has(other)) continue;
      const p = spotPrice(s.sqrtPriceX96, s.t0.decimals, s.t1.decimals); // token1 per token0
      const basePerOther = is0 ? 1 / p : p;
      const usd = basePerOther * prices.get(base).usd;
      if (Number.isFinite(usd) && usd > 0) prices.set(other, { usd, source: "SoneVibe V3 pool " + s.address });
    }
  }
  const priceOf = (s, side) => {
    let p0 = prices.has(lc(s.token0)) ? prices.get(lc(s.token0)).usd : null;
    let p1 = prices.has(lc(s.token1)) ? prices.get(lc(s.token1)).usd : null;
    const spot = s.sqrtPriceX96 > 0n ? spotPrice(s.sqrtPriceX96, s.t0.decimals, s.t1.decimals) : null;
    if (p0 == null && p1 != null && spot) p0 = spot * p1;
    if (p1 == null && p0 != null && spot) p1 = p0 / spot;
    return side === 0 ? p0 : p1;
  };

  // 4. 24h Swap logs for every pool.
  const fromBlock = Math.max(FACTORY_DEPLOY_BLOCK, await firstBlockAfter(end.timestamp - WINDOW_SECONDS, Math.max(FACTORY_DEPLOY_BLOCK, toBlock - 400000), toBlock));
  const start = await blockAt(fromBlock);
  const swaps = new Map(pools.map((p) => [lc(p.address), []]));
  for (let i = 0; i < pools.length; i += 25) {
    const addresses = pools.slice(i, i + 25).map((p) => p.address);
    const logs = await getLogs({ address: addresses, topics: [TOPIC_SWAP] }, fromBlock, toBlock);
    for (const log of logs) {
      const ev = poolIface.parseLog(log);
      swaps.get(lc(log.address)).push({
        amount0: BigInt(ev.args.amount0), amount1: BigInt(ev.args.amount1),
        blockNumber: swapBlockNumber(log)
      });
    }
  }

  // 4b. Last 7 days of Swap logs. The 24h window above is left as-is; this adds
  // the earlier part of the 7-day span (or from factory deployment, if later).
  // Fees below are input amount × the pool's fee tier, same rule as the 24h fees.
  const fromBlock7d = Math.max(FACTORY_DEPLOY_BLOCK, await firstBlockAfter(
    end.timestamp - WINDOW_7D_SECONDS,
    Math.max(FACTORY_DEPLOY_BLOCK, toBlock - 4000000),
    toBlock
  ));
  if (fromBlock7d > fromBlock) throw new Error("7d window starts after the 24h window");
  const start7d = await blockAt(fromBlock7d);
  const week = new Map(pools.map((p) => [lc(p.address), { in0: 0n, in1: 0n, count: 0 }]));
  const earlier = new Map(pools.map((p) => [lc(p.address), []]));
  for (const [addr, list] of swaps) {
    const acc = week.get(addr);
    acc.count += list.length;
    for (const sw of list) {
      if (sw.amount0 > 0n) acc.in0 += sw.amount0;
      if (sw.amount1 > 0n) acc.in1 += sw.amount1;
    }
  }
  if (fromBlock7d < fromBlock) {
    for (let i = 0; i < pools.length; i += 25) {
      const addresses = pools.slice(i, i + 25).map((p) => p.address);
      const logs = await getLogs({ address: addresses, topics: [TOPIC_SWAP] }, fromBlock7d, fromBlock - 1);
      for (const log of logs) {
        const ev = poolIface.parseLog(log);
        const acc = week.get(lc(log.address));
        if (!acc) continue;
        const amount0 = BigInt(ev.args.amount0);
        const amount1 = BigInt(ev.args.amount1);
        if (amount0 > 0n) acc.in0 += amount0;
        if (amount1 > 0n) acc.in1 += amount1;
        acc.count += 1;
        earlier.get(lc(log.address)).push({
          amount0, amount1, blockNumber: swapBlockNumber(log)
        });
      }
    }
  }

  // 5. Per-pool and protocol numbers.
  const outPools = [];
  const totals = { tvlUsd: 0, volume24hUsd: 0, fees24hUsd: 0, lpFees24hUsd: 0, swaps24h: 0, pools: states.length, pricedPools: 0 };
  totals.volume7dUsd = 0;
  totals.fees7dUsd = 0;
  totals.lpFees7dUsd = 0;
  totals.swaps7d = 0;
  for (const s of states) {
    const list = swaps.get(lc(s.address));
    let in0 = 0n, in1 = 0n;
    for (const sw of list) {
      if (sw.amount0 > 0n) in0 += sw.amount0;
      if (sw.amount1 > 0n) in1 += sw.amount1;
    }
    // Fees are charged on the input token. feeProtocol: low 4 bits token0, high 4 bits token1 (1/N share).
    const fee0 = in0 * BigInt(s.fee) / 1000000n;
    const fee1 = in1 * BigInt(s.fee) / 1000000n;
    const fp0 = s.feeProtocol % 16;
    const fp1 = s.feeProtocol >> 4;
    const lp0 = fp0 ? fee0 - fee0 / BigInt(fp0) : fee0;
    const lp1 = fp1 ? fee1 - fee1 / BigInt(fp1) : fee1;
    const p0 = priceOf(s, 0);
    const p1 = priceOf(s, 1);
    const priced = p0 != null && p1 != null;
    const usd = (a0, a1) => (priced ? toFloat(a0, s.t0.decimals) * p0 + toFloat(a1, s.t1.decimals) * p1 : null);
    const tvlUsd = usd(s.b0, s.b1);
    const volume24hUsd = usd(in0, in1);
    const fees24hUsd = usd(fee0, fee1);
    const lpFees24hUsd = usd(lp0, lp1);
    const feeApr = priced && tvlUsd > 0 ? lpFees24hUsd * 365 / tvlUsd * 100 : null;
    const w = week.get(lc(s.address));
    const fee0w = w.in0 * BigInt(s.fee) / 1000000n;
    const fee1w = w.in1 * BigInt(s.fee) / 1000000n;
    const lp0w = fp0 ? fee0w - fee0w / BigInt(fp0) : fee0w;
    const lp1w = fp1 ? fee1w - fee1w / BigInt(fp1) : fee1w;
    const volume7dUsd = usd(w.in0, w.in1);
    const fees7dUsd = usd(fee0w, fee1w);
    const lpFees7dUsd = usd(lp0w, lp1w);
    if (priced) {
      totals.pricedPools++;
      totals.tvlUsd += tvlUsd;
      totals.volume24hUsd += volume24hUsd;
      totals.fees24hUsd += fees24hUsd;
      totals.lpFees24hUsd += lpFees24hUsd;
      totals.volume7dUsd += volume7dUsd;
      totals.fees7dUsd += fees7dUsd;
      totals.lpFees7dUsd += lpFees7dUsd;
    }
    totals.swaps24h += list.length;
    totals.swaps7d += w.count;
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
      swaps24h: list.length,
      volume24h: { token0: formatUnits(in0, s.t0.decimals), token1: formatUnits(in1, s.t1.decimals), usd: round(volume24hUsd, 2) },
      fees24h: { token0: formatUnits(fee0, s.t0.decimals), token1: formatUnits(fee1, s.t1.decimals), usd: round(fees24hUsd, 4), lpUsd: round(lpFees24hUsd, 4) },
      feeApr: round(feeApr, 4),
      swaps7d: w.count,
      volume7d: { token0: formatUnits(w.in0, s.t0.decimals), token1: formatUnits(w.in1, s.t1.decimals), usd: round(volume7dUsd, 2) },
      fees7d: { token0: formatUnits(fee0w, s.t0.decimals), token1: formatUnits(fee1w, s.t1.decimals), usd: round(fees7dUsd, 4), lpUsd: round(lpFees7dUsd, 4) }
    });
  }
  const anyPriced = totals.pricedPools > 0;
  const result = {
    schemaVersion: SCHEMA_VERSION,
    chainId: CHAIN_ID,
    factory: FACTORY,
    updatedAt: end.timestamp,
    updatedAtIso: new Date(end.timestamp * 1000).toISOString(),
    window: { seconds: WINDOW_SECONDS, fromBlock, toBlock, fromTimestamp: start.timestamp, toTimestamp: end.timestamp },
    window7d: { seconds: WINDOW_7D_SECONDS, fromBlock: fromBlock7d, toBlock, fromTimestamp: start7d.timestamp, toTimestamp: end.timestamp },
    discovery: { deployBlock: FACTORY_DEPLOY_BLOCK, scannedToBlock: toBlock },
    prices: Object.fromEntries([...prices.entries()].map(([a, v]) => [getAddress(a), { usd: round(v.usd, 8), source: v.source }])),
    notes: [
      "TVL = token balances held by each pool contract, valued with on-chain prices.",
      "Volume = sum of swap input amounts in the window, valued at the current on-chain price.",
      "Fees = volume x fee tier; lpUsd excludes the protocol share (slot0.feeProtocol).",
      "Fee APR = LP fees (24h) x 365 / TVL. Variable, not guaranteed.",
      "Totals include only pools whose tokens have an on-chain USD price.",
      "7d volume = sum of swap input amounts over the last 7 days (from factory deployment if that is later), valued at the current on-chain price.",
      "7d fees = each swap's input amount × that pool's fee tier. lpUsd excludes the protocol share (slot0.feeProtocol) read at the snapshot block."
    ],
    totals: {
      tvlUsd: anyPriced ? round(totals.tvlUsd, 2) : null,
      volume24hUsd: anyPriced ? round(totals.volume24hUsd, 2) : null,
      fees24hUsd: anyPriced ? round(totals.fees24hUsd, 4) : null,
      lpFees24hUsd: anyPriced ? round(totals.lpFees24hUsd, 4) : null,
      feeApr: anyPriced && totals.tvlUsd > 0 ? round(totals.lpFees24hUsd * 365 / totals.tvlUsd * 100, 4) : null,
      swaps24h: totals.swaps24h,
      pools: totals.pools,
      pricedPools: totals.pricedPools,
      volume7dUsd: anyPriced ? round(totals.volume7dUsd, 2) : null,
      fees7dUsd: anyPriced ? round(totals.fees7dUsd, 4) : null,
      lpFees7dUsd: anyPriced ? round(totals.lpFees7dUsd, 4) : null,
      swaps7d: totals.swaps7d
    },
    pools: outPools
  };
  validate(result);
  // daily7d is optional. A lookup, budget, or sum failure drops it and leaves
  // every other field as validate() just accepted it.
  const dailySlot = { used: 0, rot: 0, total: 0 };
  try {
    const daily = await withinDailyBudget((signal) => buildDaily7d({
      signal, slot: dailySlot, states, swaps, earlier, priceOf, start7d, end, fromBlock7d, toBlock
    }));
    checkDaily(daily.totals, result.totals.volume7dUsd, result.totals.swaps7d, "totals");
    for (const pool of result.pools) {
      const rows = daily.byPool.get(lc(pool.address));
      checkDaily(rows, pool.volume7d && pool.volume7d.usd, pool.swaps7d, pool.address);
      pool.daily7d = rows;
    }
    result.totals.daily7d = daily.totals;
    result.notes.push(DAILY_NOTE);
    console.log("daily7d ready | boundaries " + daily.boundaries + " | extra RPC calls " + dailySlot.total);
  } catch (error) {
    for (const pool of result.pools) delete pool.daily7d;
    delete result.totals.daily7d;
    const noteAt = result.notes.indexOf(DAILY_NOTE);
    if (noteAt >= 0) result.notes.splice(noteAt, 1);
    console.log("daily7d omitted: " + (error && error.message ? error.message : error) + " | extra RPC calls " + dailySlot.total);
  }

  // Reached only after pool discovery, prices, both swap windows and validate().
  const material = isMaterial(prev, result);
  // Without material changes, still refresh about hourly so the page never shows the file as stale (> 2h).
  const refreshDue = !prev || end.timestamp - Number(prev.updatedAt) >= REFRESH_SECONDS;
  const commit = material || refreshDue;
  mkdirSync(dirname(OUT), { recursive: true });
  const tmp = OUT + ".tmp";
  writeFileSync(tmp, JSON.stringify(result, null, 2) + "\n");
  renameSync(tmp, OUT);
  console.log("Wrote", OUT, "| pools", result.pools.length, "| swaps24h", totals.swaps24h,
    "| TVL $" + result.totals.tvlUsd, "| vol24h $" + result.totals.volume24hUsd, "| material", material, "| commit", commit);
  console.log("7d window", fromBlock7d, "→", toBlock, "| swaps7d", totals.swaps7d,
    "| vol7d $" + result.totals.volume7dUsd, "| fees7d $" + result.totals.fees7dUsd);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "commit=" + commit + "\n");
}

function dailyClose(sum, target, days, label) {
  const tolerance = Math.max(0.02, days * 0.01);
  if (Math.abs(sum - target) > tolerance) throw new Error(label + " daily volume " + sum + " != " + target);
}

function checkDaily(daily, volumeUsd, swaps, label) {
  if (!Array.isArray(daily) || daily.length < 1 || daily.length > 8) throw new Error("Bad daily7d length for " + label);
  let volume = 0;
  let count = 0;
  let previous = "";
  for (const row of daily) {
    if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) || (previous && row.day <= previous)) throw new Error("Bad daily7d day for " + label);
    previous = row.day;
    if (!Number.isInteger(row.swaps) || row.swaps < 0) throw new Error("Bad daily7d swaps for " + label);
    count += row.swaps;
    if (volumeUsd == null) {
      if (row.volumeUsd != null || row.feesUsd != null) throw new Error("Unpriced daily7d USD for " + label);
    } else if (typeof row.volumeUsd !== "number" || !Number.isFinite(row.volumeUsd) || row.volumeUsd < 0) {
      throw new Error("Bad daily7d volume for " + label);
    } else {
      volume += row.volumeUsd;
    }
  }
  if (count !== swaps) throw new Error("daily7d swaps " + count + " != " + swaps + " for " + label);
  if (typeof volumeUsd === "number") dailyClose(volume, volumeUsd, daily.length, label);
}

function validate(r) {
  const finiteOrNull = (v) => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);
  if (!(r.window.fromBlock <= r.window.toBlock)) throw new Error("Bad window");
  if (!Object.values(r.totals).every(finiteOrNull)) throw new Error("Bad totals");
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
}

async function withinDailyBudget(fn) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DAILY_BUDGET_MS);
  let rejectBudget;
  const budget = new Promise((_, reject) => { rejectBudget = reject; });
  budget.catch(() => {});
  const onAbort = () => rejectBudget(new Error("daily7d time budget exceeded"));
  ctrl.signal.addEventListener("abort", onAbort, { once: true });
  const work = Promise.resolve().then(() => fn(ctrl.signal));
  work.catch(() => {});
  try {
    return await Promise.race([work, budget]);
  } finally {
    clearTimeout(timer);
    ctrl.signal.removeEventListener("abort", onAbort);
    ctrl.abort();
  }
}

async function buildDaily7d(ctx) {
  const slot = ctx.slot;
  const bounds = await resolveDayBounds(
    ctx.start7d.timestamp, ctx.end.timestamp, ctx.fromBlock7d, ctx.toBlock, ctx.signal, slot
  );
  const byPool = new Map();
  const totals = bounds.days.map((day) => ({ day, volume: 0, fees: 0, swaps: 0 }));
  for (const s of ctx.states) {
    const buckets = bounds.days.map((day) => ({ day, in0: 0n, in1: 0n, swaps: 0 }));
    const add = (sw) => {
      if (!Number.isSafeInteger(sw.blockNumber)) throw new Error("swap is missing a block number");
      const idx = dayIndex(sw.blockNumber, bounds.blocks);
      if (idx < 0) throw new Error("swap block " + sw.blockNumber + " is outside the 7d days");
      if (sw.amount0 > 0n) buckets[idx].in0 += sw.amount0;
      if (sw.amount1 > 0n) buckets[idx].in1 += sw.amount1;
      buckets[idx].swaps += 1;
    };
    const key = lc(s.address);
    for (const sw of ctx.swaps.get(key) || []) add(sw);
    for (const sw of ctx.earlier.get(key) || []) add(sw);
    const weekCount = (ctx.swaps.get(key) || []).length + (ctx.earlier.get(key) || []).length;
    if (buckets.reduce((sum, bucket) => sum + bucket.swaps, 0) !== weekCount) {
      throw new Error("daily swap count does not match the 7d count for " + s.address);
    }
    const p0 = ctx.priceOf(s, 0);
    const p1 = ctx.priceOf(s, 1);
    const priced = p0 != null && p1 != null;
    const usd = (a0, a1) => (priced ? toFloat(a0, s.t0.decimals) * p0 + toFloat(a1, s.t1.decimals) * p1 : null);
    byPool.set(key, buckets.map((bucket, index) => {
      const fee0 = bucket.in0 * BigInt(s.fee) / 1000000n;
      const fee1 = bucket.in1 * BigInt(s.fee) / 1000000n;
      const volumeDay = usd(bucket.in0, bucket.in1);
      const feesDay = usd(fee0, fee1);
      if (priced) {
        totals[index].volume += volumeDay;
        totals[index].fees += feesDay;
      }
      totals[index].swaps += bucket.swaps;
      return {
        day: bucket.day,
        volumeUsd: round(volumeDay, 2),
        feesUsd: round(feesDay, 4),
        swaps: bucket.swaps
      };
    }));
  }
  const anyPriced = ctx.states.some((s) => ctx.priceOf(s, 0) != null && ctx.priceOf(s, 1) != null);
  return {
    boundaries: bounds.lookups,
    rpcCalls: slot.total,
    byPool,
    totals: totals.map((day) => ({
      day: day.day,
      volumeUsd: anyPriced ? round(day.volume, 2) : null,
      feesUsd: anyPriced ? round(day.fees, 4) : null,
      swaps: day.swaps
    }))
  };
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

main().catch((error) => {
  console.error("v3-stats failed, output not written:", error && error.stack ? error.stack : error);
  process.exit(1);
});
