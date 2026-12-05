// SoneVibe V3 analytics builder.
//
// Standalone from scripts/v3-stats. Reads BNB Chain with public keyless RPCs and
// writes a 7-day UTC daily volume file. An eth_getLogs chunk is kept only when two
// different endpoints return the same logs. A log's identity is its block hash,
// transaction hash, log index, address, topics, and data. An empty chunk also needs
// a third strong endpoint (not publicnode, not bsc-dataseed) to return no logs.
// Anything unconfirmed aborts publication. The last ready file is left untouched.
//
// The first run backfills from the factory deploy block. A per-run time budget stops
// the scan early, saves the confirmed-block cache, and does not mark the daily file
// ready. The next run continues, so the backfill finishes across runs instead of
// being killed by the job timeout with nothing saved.
//
// Env:
//   V3_ANALYTICS_OUT        daily JSON path (default: ./out/v3-analytics.json)
//   V3_ANALYTICS_CACHE      confirmed-block cache path (default: ./out/cache.json)
//   V3_ANALYTICS_BUDGET_MS  per-run budget (default: 8 minutes). Keep this several
//                           minutes under the workflow timeout-minutes.
//   V3_ANALYTICS_RPCS       optional comma-separated keyless BNB Chain RPC URLs.
//   V3_ANALYTICS_LOG_RANGE  max blocks per eth_getLogs (default: 5000)

import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Interface, formatUnits, getAddress, id as topicId } from "ethers";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA_VERSION = 1;
const CHAIN_ID = 56;
const FACTORY = "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0";
const FACTORY_DEPLOY_BLOCK = 137120115;
const WBNB = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
const USDT = "0x55d398326f99059fF775485246999027B3197955";
const PCS_V2_FACTORY = "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
// Same stablecoin list as scripts/v3-stats/index.mjs and docs/js/v3.js.
const STABLES = [
  "0x55d398326f99059ff775485246999027b3197955",
  "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
  "0xe9e7cea3dedca5984780bafc599bd69add087d56",
  "0xc5f0f7b66764f6ec8c8dff7ba683102295e16409",
  "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d"
];
const DEFAULT_RPCS = [
  "https://bsc.publicnode.com",
  "https://bsc-rpc.publicnode.com",
  "https://bsc-dataseed.bnbchain.org",
  "https://bsc-dataseed1.defibit.io",
  "https://bsc-dataseed1.ninicoin.io",
  "https://bsc.rpc.sentio.xyz",
  "https://bsc.api.pocket.network",
  "https://bsc.mytokenpocket.vip"
];
const WINDOW_7D_SECONDS = 7 * 24 * 3600;
const EIGHT_DAYS_SECONDS = 8 * 24 * 3600;
const CONFIRMATIONS = 3;
// Blocks at the tip are scanned again every run and replace cached swaps there.
const REORG_MARGIN = 128;
const MAX_CACHE_BYTES = 20 * 1024 * 1024;
const BUDGET_MS = Math.max(60_000, Number(process.env.V3_ANALYTICS_BUDGET_MS) || 8 * 60 * 1000);
const MAX_RANGE = Math.max(50, Number(process.env.V3_ANALYTICS_LOG_RANGE) || 5000);
const MAX_CHUNK_ATTEMPTS = 16;
let learnedRange = MAX_RANGE;
const OUT = resolve(process.env.V3_ANALYTICS_OUT || resolve(HERE, "out/v3-analytics.json"));
const CACHE_PATH = resolve(process.env.V3_ANALYTICS_CACHE || resolve(HERE, "out/cache.json"));

function assertKeyless(url) {
  let parsed;
  try { parsed = new URL(url); }
  catch { throw new Error("Bad RPC URL"); }
  if (parsed.username || parsed.password || parsed.search) {
    throw new Error("RPC URL must be keyless (no user, password, or query)");
  }
  if (/\/[A-Za-z0-9_-]{20,}(?:\/|$)/.test(parsed.pathname)) {
    throw new Error("RPC URL path looks like an API key");
  }
  if (!/^https:$/.test(parsed.protocol)) throw new Error("RPC URL must be https");
}

const RPCS = [...new Set((process.env.V3_ANALYTICS_RPCS || DEFAULT_RPCS.join(","))
  .split(",").map((s) => s.trim()).filter(Boolean))];
RPCS.forEach(assertKeyless);

const factoryIface = new Interface([
  "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)",
  "event FeeAmountEnabled(uint24 indexed fee, int24 indexed tickSpacing)",
  "function getPool(address, address, uint24) view returns (address)"
]);
const poolIface = new Interface([
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)"
]);
const erc20Iface = new Interface([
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

const startedAt = Date.now();
const overBudget = () => Date.now() - startedAt > BUDGET_MS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lc = (a) => String(a).toLowerCase();
const round = (v, d) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));
const toFloat = (amount, decimals) => Number(formatUnits(amount, decimals));

let rpcIndex = 0;
const rpcHeads = new Map();
const blockCache = new Map();

async function rpcOnce(url, method, params) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "sonevibe-v3-analytics" },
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
      throw new Error(typeof rpcMessage === "string" && rpcMessage ? rpcMessage : "HTTP " + res.status);
    }
    if (!("result" in json)) throw new Error("Malformed RPC response");
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

function isRangeError(error) {
  return /range|limit|too many|exceed|10000 results|block range|max results/i.test(String(error && error.message));
}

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
    if (overBudget()) throw new Error("time budget");
    const url = RPCS[rpcIndex % RPCS.length];
    try {
      return await rpcAt(url, method, params, minHead);
    } catch (error) {
      last = error;
      if (method === "eth_getLogs" && isRangeError(error)) throw error;
      if (String(error && error.message) === "time budget") throw error;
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

function endpointFamily(url) {
  const host = endpointHost(url);
  if (host.endsWith("publicnode.com")) return "publicnode";
  if (/dataseed|defibit\.io|ninicoin\.io|bnbchain\.org|binance\.org/.test(host)) return "dataseed";
  return host;
}

function endpointIsWeak(url) {
  const family = endpointFamily(url);
  return family === "publicnode" || family === "dataseed";
}

// Same identity as scripts/v3-stats/index.mjs: position plus address, topics, and data.
function logKey(log) {
  if (!log || log.blockHash == null || log.transactionHash == null || log.logIndex == null
      || log.address == null || log.data == null || !Array.isArray(log.topics)) {
    throw new Error("eth_getLogs entry missing blockHash, transactionHash, logIndex, address, topics or data");
  }
  const topics = log.topics.map((topic) => String(topic).toLowerCase()).join(",");
  return [
    String(log.blockHash).toLowerCase(),
    String(log.transactionHash).toLowerCase(),
    BigInt(log.logIndex).toString(16),
    String(log.address).toLowerCase(),
    topics,
    String(log.data).toLowerCase()
  ].join(":");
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
  const pairs = [];
  for (let i = 0; i < RPCS.length; i++) {
    for (let j = i + 1; j < RPCS.length; j++) {
      const penalty = (endpointIsWeak(RPCS[i]) ? 2 : 0) + (endpointIsWeak(RPCS[j]) ? 2 : 0) + (endpointFamily(RPCS[i]) === endpointFamily(RPCS[j]) ? 1 : 0);
      pairs.push({ i, j, penalty });
    }
  }
  pairs.sort((a, b) => a.penalty - b.penalty || a.i - b.i || a.j - b.j);
  return pairs;
}

// Same dual-RPC confirmation as scripts/v3-stats/index.mjs. Stops between chunks when
// the time budget is spent, or when a chunk cannot be confirmed. `confirmedTo` is the
// last block whose logs were accepted (inclusive), or `from - 1` when none were.
async function confirmRange(filter, from, to, acceptChunk) {
  if (from > to) return { confirmedTo: to, status: "done" };
  const pairs = logPairs();
  const preferred = Math.max(1, pairs.filter((p) => p.penalty === 0).length || pairs.length);
  let size = learnedRange;
  let successStreak = 0;
  let start = from;
  while (start <= to) {
    if (overBudget()) return { confirmedTo: start - 1, status: "budget" };
    let chunkSize = size;
    let confirmed = null;
    let confirmedEnd = start - 1;
    let last = "no attempt";
    let pairIndex = 0;
    let samePairMisses = 0;
    let spanSeen = new Set();
    let spanKey = "";
    let attempts = 0;
    for (; attempts < MAX_CHUNK_ATTEMPTS; attempts++) {
      if (overBudget()) return { confirmedTo: start - 1, status: "budget" };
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
          last = rangeErr.message || "range error";
          // Ask another pair before shrinking. One endpoint's limit must not
          // pin every later chunk to the smallest size.
          if (pairIndex + 1 < Math.min(pairs.length, 2) && chunkSize === size) {
            console.log("getLogs " + span + " range error, next pair (" + hostA + ", " + hostB + ")");
            successStreak = 0;
            rotate(false);
            continue;
          }
          const next = Math.max(50, Math.floor(chunkSize / 2));
          const nextEnd = Math.min(start + next - 1, to);
          console.log("getLogs " + span + " retry " + (attempts + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": range error, next " + next + " (" + hostA + ", " + hostB + ")");
          chunkSize = next;
          size = next;
          learnedRange = size;
          successStreak = 0;
          if (nextEnd === end) rotate(false);
          continue;
        }
        if (rejected.length) {
          last = rejected.map((error) => error && error.message).join(" | ");
          console.log("getLogs " + span + " retry " + (attempts + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": error (" + hostA + ", " + hostB + ") " + String(last).slice(0, 160));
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
        if (covers && setA.size > 0) {
          confirmed = [...setA.values()];
          confirmedEnd = end;
          console.log("getLogs " + span + " confirmed " + setA.size + " (" + hostA + " = " + hostB + ") budget " + Math.round((Date.now() - startedAt) / 1000) + "s");
          break;
        }
        if (covers && setA.size === 0) {
          // A pair of empty pages is not enough: publicnode and bsc-dataseed can
          // omit logs. Only a third strong endpoint returning 0 confirms the gap.
          const strongThirds = RPCS.filter((url) => url !== urlA && url !== urlB && !endpointIsWeak(url));
          if (!strongThirds.length) {
            last = "0 logs, no strong third endpoint";
            console.log("getLogs " + span + " retry " + (attempts + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + last);
            rotate(false);
            await sleep(200);
            continue;
          }
          let agreed = false;
          let sawRange = false;
          for (const third of strongThirds) {
            const hostC = endpointHost(third);
            try {
              const setC = dedupeLogs(await rpcAt(third, "eth_getLogs", params, end));
              for (const key of setC.keys()) spanSeen.add(key);
              if (setC.size === 0 && spanSeen.size === 0) {
                confirmed = [];
                confirmedEnd = end;
                console.log("getLogs " + span + " confirmed 0 (" + hostA + " = " + hostB + " = " + hostC + ")");
                agreed = true;
              } else {
                last = "0 " + hostA + "+" + hostB + " vs " + setC.size + " " + hostC;
                console.log("getLogs " + span + " retry " + (attempts + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + last);
              }
              break;
            } catch (error) {
              last = hostC + ": " + ((error && error.message) || error);
              console.log("getLogs " + span + " third " + String(last).slice(0, 160));
              if (isRangeError(error)) sawRange = true;
            }
          }
          if (agreed) break;
          if (sawRange && chunkSize > 50) {
            const next = Math.max(50, Math.floor(chunkSize / 2));
            console.log("getLogs " + span + " retry " + (attempts + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": third range error, next " + next);
            chunkSize = next;
            size = next;
            learnedRange = size;
            successStreak = 0;
            continue;
          }
          rotate(false);
          await sleep(200);
          continue;
        }
        last = setA.size + " vs " + setB.size;
        const missing = identical ? spanSeen.size - setA.size : 0;
        console.log("getLogs " + span + " retry " + (attempts + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + setA.size + " " + hostA + " vs " + setB.size + " " + hostB + (missing ? " (missing " + missing + " already seen)" : ""));
        if (samePairMisses < 1) samePairMisses++;
        else if (chunkSize > 50) {
          chunkSize = Math.max(50, Math.floor(chunkSize / 2));
          size = Math.min(size, chunkSize);
          learnedRange = size;
          successStreak = 0;
          console.log("getLogs shrinking disagreed span to " + chunkSize);
          rotate(false);
        } else {
          rotate(true);
        }
        await sleep(200);
      } catch (error) {
        last = error && error.message ? error.message : String(error);
        if (last === "time budget") return { confirmedTo: start - 1, status: "budget" };
        console.log("getLogs " + span + " retry " + (attempts + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + String(last).slice(0, 160));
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
      console.error("eth_getLogs " + start + "-" + end + " unconfirmed after " + attempts + " attempts: " + last);
      return { confirmedTo: start - 1, status: "unconfirmed", error: last };
    }
    try {
      acceptChunk(confirmed, start, confirmedEnd);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      console.error("Chunk " + start + "-" + confirmedEnd + " rejected:", message);
      return { confirmedTo: start - 1, status: "unconfirmed", error: message };
    }
    successStreak++;
    if (successStreak >= 8 && size < MAX_RANGE) {
      size = Math.min(MAX_RANGE, size * 2);
      learnedRange = size;
      successStreak = 0;
      console.log("getLogs chunk size now " + size);
    }
    start = confirmedEnd + 1;
  }
  return { confirmedTo: to, status: "done" };
}

async function blockAt(n) {
  if (blockCache.has(n)) return blockCache.get(n);
  const b = await rpc("eth_getBlockByNumber", ["0x" + n.toString(16), false], n);
  if (!b) throw new Error("Block " + n + " not found");
  const block = { number: n, timestamp: Number(BigInt(b.timestamp)) };
  blockCache.set(n, block);
  return block;
}

async function firstBlockAfter(ts, lo, hi) {
  while (lo < hi) {
    if (overBudget()) throw new Error("time budget");
    const mid = Math.floor((lo + hi) / 2);
    if ((await blockAt(mid)).timestamp >= ts) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch { return null; }
}

function writeAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, path);
}

function cacheBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

// Old caches stored a long confirmation key. After a chunk is confirmed, block and
// log index are enough: log index is unique inside a block, and the reorg margin
// replaces the tip. Events that cannot be read are not dropped one by one.
function normalizeSwapEvent(ev) {
  if (!ev || typeof ev !== "object") return null;
  let logIndex = ev.logIndex;
  if (!Number.isInteger(logIndex) && typeof ev.key === "string") {
    const hex = ev.key.split(":")[2];
    if (hex && /^[0-9a-f]+$/i.test(hex)) logIndex = Number(BigInt("0x" + hex));
  }
  if (!Number.isInteger(ev.blockNumber) || !Number.isInteger(logIndex)) return null;
  if (typeof ev.pool !== "string" || typeof ev.amount0 !== "string" || typeof ev.amount1 !== "string") return null;
  return { pool: ev.pool, blockNumber: ev.blockNumber, logIndex, amount0: ev.amount0, amount1: ev.amount1 };
}

function eventId(ev) {
  return ev.blockNumber + ":" + ev.logIndex;
}

// Drop only events before cutoffBlock. Caller must keep cutoffBlock at or before
// the 7-day window, so chart swaps are never removed here.
function pruneEventsBefore(events, cutoffBlock) {
  return events.filter((ev) => ev.blockNumber >= cutoffBlock);
}

function emptyCache() {
  return {
    schemaVersion: SCHEMA_VERSION,
    chainId: CHAIN_ID,
    factory: FACTORY,
    discovery: { scannedToBlock: FACTORY_DEPLOY_BLOCK - 1, pools: [] },
    swaps: { fromBlock: null, toBlock: null, pools: [], events: [] }
  };
}

function loadCache() {
  const raw = readJson(CACHE_PATH);
  if (!raw || raw.schemaVersion !== SCHEMA_VERSION || raw.chainId !== CHAIN_ID || lc(raw.factory || "") !== lc(FACTORY)) {
    return emptyCache();
  }
  if (!raw.discovery || !Number.isInteger(raw.discovery.scannedToBlock) || !Array.isArray(raw.discovery.pools)) {
    return emptyCache();
  }
  if (!raw.swaps || !Array.isArray(raw.swaps.events) || !Array.isArray(raw.swaps.pools)) return emptyCache();
  const events = [];
  for (const ev of raw.swaps.events) {
    const next = normalizeSwapEvent(ev);
    if (!next) return emptyCache();
    events.push(next);
  }
  raw.swaps.events = events;
  return raw;
}

function cacheUsable(cache) {
  return cache && cache.schemaVersion === SCHEMA_VERSION && lc(cache.factory) === lc(FACTORY);
}

// UTC days overlapping [startTs, endTs], oldest first. A day is partial when the
// window does not cover that whole calendar day (the first and last day usually).
function buildDays(startTs, endTs) {
  const days = [];
  let t = Math.floor(startTs / 86400) * 86400;
  const last = Math.floor(endTs / 86400) * 86400;
  for (; t <= last; t += 86400) {
    const dayEnd = t + 86400 - 1;
    const coveredStart = Math.max(t, startTs);
    const coveredEnd = Math.min(dayEnd, endTs);
    days.push({
      day: new Date(t * 1000).toISOString().slice(0, 10),
      startTs: coveredStart,
      endTs: coveredEnd,
      partial: coveredStart > t || coveredEnd < dayEnd
    });
  }
  return days;
}

function ymdToUnix(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const ts = Date.UTC(y, mo - 1, d) / 1000;
  const back = new Date(ts * 1000);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return ts;
}

function validateReady(doc) {
  if (!doc || doc.ready !== true || doc.schemaVersion !== SCHEMA_VERSION || doc.chainId !== CHAIN_ID) {
    throw new Error("Bad analytics document");
  }
  if (lc(doc.factory) !== lc(FACTORY)) throw new Error("Bad factory");
  if (!Number.isInteger(doc.updatedAt) || doc.updatedAt <= 0) throw new Error("Bad updatedAt");
  const daily = doc.totals && doc.totals.daily;
  if (!Array.isArray(daily) || (daily.length !== 7 && daily.length !== 8)) throw new Error("Daily series must be 7 or 8 UTC days");
  let prev = null;
  let swaps = 0;
  let volume = 0;
  let fees = 0;
  daily.forEach((row, i) => {
    const ts = ymdToUnix(row.day);
    if (ts == null) throw new Error("Bad day");
    if (prev != null && ts !== prev + 86400) throw new Error("Days are not consecutive");
    prev = ts;
    if (typeof row.volumeUsd !== "number" || !Number.isFinite(row.volumeUsd) || row.volumeUsd < 0) throw new Error("Bad volume");
    if (typeof row.feesUsd !== "number" || !Number.isFinite(row.feesUsd) || row.feesUsd < 0) throw new Error("Bad fees");
    if (!Number.isInteger(row.swaps) || row.swaps < 0) throw new Error("Bad swaps");
    if (typeof row.partial !== "boolean") throw new Error("Bad partial flag");
    const edge = i === 0 || i === daily.length - 1;
    if (!edge && row.partial) throw new Error("Only the first and last day may be partial");
    swaps += row.swaps;
    volume += row.volumeUsd;
    fees += row.feesUsd;
  });
  if (swaps !== doc.totals.swaps7d) throw new Error("Daily swaps do not add up");
  if (Math.abs(volume - doc.totals.volume7dUsd) > 0.05) throw new Error("Daily volume does not add up");
  if (Math.abs(fees - doc.totals.fees7dUsd) > 0.05) throw new Error("Daily fees do not add up");
  if (!Array.isArray(doc.pools)) throw new Error("Bad pools");
}

function spotPrice(sqrtPriceX96, d0, d1) {
  const s = Number(sqrtPriceX96) / 2 ** 96;
  return s * s * 10 ** (d0 - d1);
}

function stubDocument(updatedAt) {
  return {
    schemaVersion: SCHEMA_VERSION,
    chainId: CHAIN_ID,
    factory: FACTORY,
    updatedAt,
    ready: false,
    notes: ["Backfill in progress. Daily bars are not ready. Do not chart this file."]
  };
}

function existingIsReady() {
  const prev = readJson(OUT);
  return !!(prev && prev.ready === true && prev.schemaVersion === SCHEMA_VERSION && prev.chainId === CHAIN_ID && lc(prev.factory || "") === lc(FACTORY));
}

function leavePublishedFile(updatedAt) {
  if (existingIsReady()) {
    console.log("Leaving the previous ready file in place.");
    return;
  }
  writeAtomic(OUT, stubDocument(updatedAt));
  console.log("Wrote not-ready file (no daily bars).");
}

if (process.argv.includes("--days")) {
  const end = Number(process.argv[process.argv.indexOf("--days") + 1]);
  if (!Number.isFinite(end)) {
    console.error("Usage: node index.mjs --days <unix-seconds>");
    process.exit(1);
  }
  const days = buildDays(end - WINDOW_7D_SECONDS, end);
  console.log(JSON.stringify(days.map(({ day, partial }) => ({ day, partial })), null, 2));
  console.log("count", days.length);
  process.exit(0);
}

async function main() {
  if (RPCS.length < 2) throw new Error("Need at least two keyless RPC endpoints");
  console.log("Budget", Math.round(BUDGET_MS / 1000) + "s", "| RPCs", RPCS.map(endpointHost).join(", "));
  const chainId = Number(BigInt(await rpc("eth_chainId", [])));
  if (chainId !== CHAIN_ID) throw new Error("Wrong chain: " + chainId);
  const head = Number(BigInt(await rpc("eth_blockNumber", [])));
  const snapshot = head - CONFIRMATIONS;
  const tag = "0x" + snapshot.toString(16);
  const end = await blockAt(snapshot);
  const startTs = end.timestamp - WINDOW_7D_SECONDS;
  console.log("Snapshot", snapshot, new Date(end.timestamp * 1000).toISOString());

  const cache = loadCache();
  if (!cacheUsable(cache)) throw new Error("Cache failed its own checks");

  if (Number.isInteger(cache.logRange) && cache.logRange >= 50 && cache.logRange <= MAX_RANGE) learnedRange = cache.logRange;
  const save = () => {
    cache.logRange = learnedRange;
    const bytes = cacheBytes(cache);
    if (bytes > MAX_CACHE_BYTES) {
      throw new Error("cache.json would be " + bytes + " bytes after dropping events older than 8 days, over the 20 MB cap. Not publishing.");
    }
    writeAtomic(CACHE_PATH, cache);
  };

  const incomplete = (reason) => {
    save();
    console.log("Incomplete (" + reason + "). Confirmed-block cache saved. Daily file was not published as ready.");
    leavePublishedFile(end.timestamp);
    return 0;
  };

  // 1. Pool discovery, one confirmed chunk at a time.
  let scanFrom = cache.discovery.scannedToBlock + 1;
  if (scanFrom < FACTORY_DEPLOY_BLOCK) scanFrom = FACTORY_DEPLOY_BLOCK;
  if (scanFrom <= snapshot) {
    const known = new Map(cache.discovery.pools.map((p) => [lc(p.address), p]));
    const found = await confirmRange(
      { address: FACTORY, topics: [[TOPIC_POOL_CREATED, TOPIC_FEE_ENABLED]] },
      scanFrom,
      snapshot,
      (logs, _from, toBlock) => {
        for (const log of logs) {
          if (!log.topics || log.topics[0] !== TOPIC_POOL_CREATED) continue;
          const ev = factoryIface.parseLog(log);
          known.set(lc(ev.args.pool), {
            address: getAddress(ev.args.pool),
            token0: getAddress(ev.args.token0),
            token1: getAddress(ev.args.token1),
            fee: Number(ev.args.fee),
            tickSpacing: Number(ev.args.tickSpacing),
            createdBlock: Number(BigInt(log.blockNumber))
          });
        }
        cache.discovery.pools = [...known.values()].sort((a, b) => a.createdBlock - b.createdBlock);
        cache.discovery.scannedToBlock = toBlock;
        save();
      }
    );
    if (found.status !== "done") return incomplete("discovery " + found.status);
  } else if (cache.discovery.scannedToBlock < snapshot) {
    cache.discovery.scannedToBlock = snapshot;
  }
  const pools = cache.discovery.pools.slice();
  console.log("Pools", pools.length, "| discovery through", cache.discovery.scannedToBlock);

  // 2. Swap logs across the 7-day window (not before the factory).
  let needFrom;
  try {
    needFrom = Math.max(
      FACTORY_DEPLOY_BLOCK,
      await firstBlockAfter(startTs, Math.max(FACTORY_DEPLOY_BLOCK, snapshot - 4_000_000), snapshot)
    );
  } catch (error) {
    if (String(error && error.message) === "time budget") return incomplete("window lookup budget");
    throw error;
  }
  console.log("Swap scan from", needFrom, "to", snapshot);

  let eightDayBlock = needFrom;
  try {
    eightDayBlock = await firstBlockAfter(
      end.timestamp - EIGHT_DAYS_SECONDS,
      Math.max(FACTORY_DEPLOY_BLOCK, snapshot - 5_000_000),
      snapshot
    );
  } catch (error) {
    if (String(error && error.message) === "time budget") return incomplete("8-day prune budget");
    throw error;
  }
  // Never move the prune point into the 7-day window.
  const keepFrom = Math.min(eightDayBlock, needFrom);
  const beforePrune = cache.swaps.events.length;
  cache.swaps.events = pruneEventsBefore(cache.swaps.events, keepFrom);
  if (cache.swaps.fromBlock != null && cache.swaps.fromBlock < keepFrom) {
    cache.swaps.fromBlock = keepFrom;
    if (cache.swaps.toBlock < keepFrom - 1) cache.swaps.toBlock = keepFrom - 1;
  }
  console.log("Pruned", beforePrune - cache.swaps.events.length, "events older than 8 days (keep from block " + keepFrom + ")");

  if (cache.swaps.fromBlock == null || cache.swaps.fromBlock > needFrom) {
    cache.swaps = { fromBlock: needFrom, toBlock: needFrom - 1, pools: [], events: [] };
  } else if (cache.swaps.fromBlock < needFrom) {
    cache.swaps.events = cache.swaps.events.filter((ev) => ev.blockNumber >= needFrom);
    cache.swaps.fromBlock = needFrom;
    if (cache.swaps.toBlock < needFrom - 1) cache.swaps.toBlock = needFrom - 1;
  }

  if (cache.swaps.fromBlock != null && cache.swaps.toBlock >= cache.swaps.fromBlock) {
    // Trust only blocks that were already 128 behind the tip when they were saved.
    // Anything newer is scanned again and replaces the cached swaps.
    const rewindTo = Number.isInteger(cache.swaps.stableTo)
      ? cache.swaps.stableTo
      : Math.max(cache.swaps.fromBlock - 1, cache.swaps.toBlock - REORG_MARGIN);
    if (rewindTo < cache.swaps.toBlock) {
      const before = cache.swaps.events.length;
      cache.swaps.events = cache.swaps.events.filter((ev) => ev.blockNumber <= rewindTo);
      console.log("Re-scanning from block", rewindTo + 1, "(dropped", before - cache.swaps.events.length, "cached events inside the", REORG_MARGIN, "block reorg margin)");
      cache.swaps.toBlock = rewindTo;
    }
  }

  const covered = new Set(cache.swaps.pools.map(lc));
  const missing = pools.filter((p) => !covered.has(lc(p.address)));
  const seen = new Set(cache.swaps.events.map(eventId));

  const takeSwaps = (logs) => {
    for (const log of logs) {
      const blockNumber = Number(BigInt(log.blockNumber));
      const logIndex = Number(BigInt(log.logIndex));
      const id = blockNumber + ":" + logIndex;
      if (seen.has(id)) continue;
      const ev = poolIface.parseLog(log);
      if (!ev || ev.name !== "Swap") continue;
      seen.add(id);
      cache.swaps.events.push({
        pool: getAddress(log.address),
        blockNumber,
        logIndex,
        amount0: ev.args.amount0.toString(),
        amount1: ev.args.amount1.toString()
      });
    }
  };

  if (missing.length && cache.swaps.toBlock >= cache.swaps.fromBlock) {
    const backfill = await confirmRange(
      { address: missing.map((p) => p.address), topics: [TOPIC_SWAP] },
      cache.swaps.fromBlock,
      cache.swaps.toBlock,
      (logs) => takeSwaps(logs)
    );
    if (backfill.status !== "done") return incomplete("new-pool backfill " + backfill.status);
    cache.swaps.pools = pools.map((p) => getAddress(p.address));
    save();
  } else if (!missing.length) {
    cache.swaps.pools = pools.map((p) => getAddress(p.address));
  }

  if (cache.swaps.toBlock < snapshot) {
    const addresses = pools.map((p) => p.address);
    const from = cache.swaps.toBlock + 1;
    if (addresses.length && from <= snapshot) {
      const forward = await confirmRange(
        { address: addresses, topics: [TOPIC_SWAP] },
        from,
        snapshot,
        (logs, _from, toBlock) => {
          takeSwaps(logs);
          cache.swaps.toBlock = toBlock;
          cache.swaps.pools = pools.map((p) => getAddress(p.address));
          save();
        }
      );
      if (forward.status !== "done") return incomplete("swap scan " + forward.status);
    } else {
      cache.swaps.toBlock = snapshot;
      cache.swaps.pools = pools.map((p) => getAddress(p.address));
    }
  }

  if (cache.swaps.fromBlock > needFrom || cache.swaps.toBlock < snapshot) {
    return incomplete("swap coverage gap");
  }
  cache.swaps.stableTo = Math.max(cache.swaps.fromBlock - 1, snapshot - REORG_MARGIN);
  const coveredNow = new Set(cache.swaps.pools.map(lc));
  if (pools.some((p) => !coveredNow.has(lc(p.address)))) return incomplete("pool not covered");

  // 3. Prices at the snapshot, same rules as v3-stats. Then bucket confirmed swaps.
  const tokenCache = new Map();
  async function tokenMeta(address) {
    const key = lc(address);
    if (tokenCache.has(key)) return tokenCache.get(key);
    try {
      const [dec] = await call(erc20Iface, address, "decimals", [], tag);
      let symbol = "";
      try { [symbol] = await call(erc20Iface, address, "symbol", [], tag); } catch { symbol = ""; }
      const decimals = Number(dec);
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error("bad decimals");
      const meta = { address: getAddress(address), symbol: String(symbol).slice(0, 32), decimals };
      tokenCache.set(key, meta);
      return meta;
    } catch (error) {
      console.log("Token metadata failed for", address, "-", error && error.message);
      tokenCache.set(key, null);
      return null;
    }
  }

  const states = [];
  for (const p of pools) {
    if (overBudget()) return incomplete("pricing budget");
    try {
      const [onFactory] = await call(factoryIface, FACTORY, "getPool", [p.token0, p.token1, p.fee], tag);
      if (lc(onFactory) !== lc(p.address)) throw new Error("factory.getPool mismatch for " + p.address);
      const t0 = await tokenMeta(p.token0);
      const t1 = await tokenMeta(p.token1);
      const slot0 = await call(poolIface, p.address, "slot0", [], tag);
      const [liquidity] = await call(poolIface, p.address, "liquidity", [], tag);
      states.push({
        ...p,
        t0, t1,
        sqrtPriceX96: BigInt(slot0[0]),
        liquidity: BigInt(liquidity),
        priced: !!(t0 && t1)
      });
    } catch (error) {
      console.log("Pool state failed for", p.address, "-", error && error.message);
      return incomplete("pool state");
    }
  }

  const prices = new Map();
  STABLES.forEach((a) => prices.set(a, { usd: 1, source: "stablecoin" }));
  const ref = states
    .filter((s) => s.priced && s.liquidity > 0n && s.sqrtPriceX96 > 0n && [lc(s.token0), lc(s.token1)].sort().join() === [lc(USDT), lc(WBNB)].sort().join())
    .sort((a, b) => (b.liquidity > a.liquidity ? 1 : -1))[0];
  try {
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
  } catch (error) {
    console.log("WBNB price failed -", error && error.message);
    return incomplete("price");
  }
  if (!(prices.get(lc(WBNB)) && prices.get(lc(WBNB)).usd > 0)) return incomplete("invalid WBNB price");

  for (const base of [lc(USDT), lc(WBNB)]) {
    for (const s of states.filter((x) => x.priced && x.liquidity > 0n && x.sqrtPriceX96 > 0n).sort((a, b) => (b.liquidity > a.liquidity ? 1 : -1))) {
      const is0 = lc(s.token0) === base;
      const is1 = lc(s.token1) === base;
      if (!is0 && !is1) continue;
      const other = lc(is0 ? s.token1 : s.token0);
      if (prices.has(other)) continue;
      const p = spotPrice(s.sqrtPriceX96, s.t0.decimals, s.t1.decimals);
      const basePerOther = is0 ? 1 / p : p;
      const usd = basePerOther * prices.get(base).usd;
      if (Number.isFinite(usd) && usd > 0) prices.set(other, { usd, source: "SoneVibe V3 pool " + s.address });
    }
  }
  const priceOf = (s, side) => {
    if (!s.priced) return null;
    let p0 = prices.has(lc(s.token0)) ? prices.get(lc(s.token0)).usd : null;
    let p1 = prices.has(lc(s.token1)) ? prices.get(lc(s.token1)).usd : null;
    const spot = s.sqrtPriceX96 > 0n ? spotPrice(s.sqrtPriceX96, s.t0.decimals, s.t1.decimals) : null;
    if (p0 == null && p1 != null && spot) p0 = spot * p1;
    if (p1 == null && p0 != null && spot) p1 = p0 / spot;
    return side === 0 ? p0 : p1;
  };
  states.forEach((s) => { s.p0 = priceOf(s, 0); s.p1 = priceOf(s, 1); s.priced = s.p0 != null && s.p1 != null; });

  const days = buildDays(startTs, end.timestamp);
  if (days.length !== 7 && days.length !== 8) throw new Error("Unexpected day count " + days.length);
  let boundaries;
  try {
    boundaries = [];
    for (const day of days) {
      boundaries.push(await firstBlockAfter(day.startTs, Math.max(FACTORY_DEPLOY_BLOCK, snapshot - 4_000_000), snapshot));
    }
    boundaries.push(snapshot + 1);
  } catch (error) {
    if (String(error && error.message) === "time budget") return incomplete("day boundary budget");
    throw error;
  }

  const byPool = new Map(states.map((s) => [lc(s.address), s]));
  const blank = () => days.map((d) => ({ day: d.day, partial: d.partial, volume: 0, fees: 0, swaps: 0 }));
  const totalsDaily = blank();
  const perPool = new Map(states.map((s) => [lc(s.address), blank()]));

  function dayIndex(blockNumber) {
    for (let i = 0; i < days.length; i++) {
      if (blockNumber >= boundaries[i] && blockNumber < boundaries[i + 1]) return i;
    }
    return -1;
  }

  let pricedVolume = 0;
  let pricedFees = 0;
  let swapCount = 0;
  for (const ev of cache.swaps.events) {
    if (ev.blockNumber < needFrom || ev.blockNumber > snapshot) continue;
    const pool = byPool.get(lc(ev.pool));
    if (!pool) continue;
    const idx = dayIndex(ev.blockNumber);
    if (idx < 0) continue;
    const amount0 = BigInt(ev.amount0);
    const amount1 = BigInt(ev.amount1);
    const in0 = amount0 > 0n ? amount0 : 0n;
    const in1 = amount1 > 0n ? amount1 : 0n;
    const row = perPool.get(lc(pool.address))[idx];
    row.swaps += 1;
    totalsDaily[idx].swaps += 1;
    swapCount += 1;
    if (!pool.priced) continue;
    const vol = toFloat(in0, pool.t0.decimals) * pool.p0 + toFloat(in1, pool.t1.decimals) * pool.p1;
    const fee0 = in0 * BigInt(pool.fee) / 1000000n;
    const fee1 = in1 * BigInt(pool.fee) / 1000000n;
    const fees = toFloat(fee0, pool.t0.decimals) * pool.p0 + toFloat(fee1, pool.t1.decimals) * pool.p1;
    if (!Number.isFinite(vol) || !Number.isFinite(fees) || vol < 0 || fees < 0) {
      throw new Error("Non-finite swap value");
    }
    row.volume += vol;
    row.fees += fees;
    totalsDaily[idx].volume += vol;
    totalsDaily[idx].fees += fees;
    pricedVolume += vol;
    pricedFees += fees;
  }

  const asDaily = (rows) => rows.map((row) => ({
    day: row.day,
    volumeUsd: round(row.volume, 2),
    feesUsd: round(row.fees, 4),
    swaps: row.swaps,
    partial: row.partial
  }));
  const daily = asDaily(totalsDaily);
  const doc = {
    schemaVersion: SCHEMA_VERSION,
    chainId: CHAIN_ID,
    factory: FACTORY,
    updatedAt: end.timestamp,
    updatedAtIso: new Date(end.timestamp * 1000).toISOString(),
    ready: true,
    window: {
      seconds: WINDOW_7D_SECONDS,
      fromTimestamp: startTs,
      toTimestamp: end.timestamp,
      fromBlock: needFrom,
      toBlock: snapshot
    },
    totals: {
      volume7dUsd: round(pricedVolume, 2),
      fees7dUsd: round(pricedFees, 4),
      swaps7d: swapCount,
      daily
    },
    pools: states.map((s) => {
      const rows = asDaily(perPool.get(lc(s.address)));
      return {
        address: s.address,
        fee: s.fee,
        token0: s.t0 ? { address: s.t0.address, symbol: s.t0.symbol, decimals: s.t0.decimals } : { address: getAddress(s.token0), symbol: "", decimals: null },
        token1: s.t1 ? { address: s.t1.address, symbol: s.t1.symbol, decimals: s.t1.decimals } : { address: getAddress(s.token1), symbol: "", decimals: null },
        priced: s.priced,
        volume7dUsd: s.priced ? round(rows.reduce((a, r) => a + r.volumeUsd, 0), 2) : null,
        fees7dUsd: s.priced ? round(rows.reduce((a, r) => a + r.feesUsd, 0), 4) : null,
        swaps7d: rows.reduce((a, r) => a + r.swaps, 0),
        daily: s.priced ? rows : rows.map((r) => ({ day: r.day, volumeUsd: null, feesUsd: null, swaps: r.swaps, partial: r.partial }))
      };
    }),
    notes: [
      "UTC calendar days overlapping the last 7 * 86400 seconds, oldest first.",
      "Days with no swaps are present with zeros. They are not filled in from neighbouring days.",
      "partial is true when that calendar day is only partly inside the 7-day window (normally the first and the last day).",
      "volumeUsd is the sum of swap input amounts valued at the snapshot on-chain price. feesUsd is input amount x fee tier. Unpriced pools are excluded from totals.",
      "The same pricing rules as scripts/v3-stats: stablecoins at $1, WBNB from the SoneVibe V3 USDT/WBNB pool (PancakeSwap V2 if that pool has no liquidity), other tokens through a V3 pool against USDT or WBNB.",
      "Logs were kept only when two keyless RPCs returned the same eth_getLogs result (block hash, transaction hash, log index, address, topics, and data). An empty chunk also required a third strong endpoint to return no logs."
    ]
  };
  // Totals are the rounded sum of rounded days so the published total matches the bars.
  doc.totals.volume7dUsd = round(daily.reduce((a, row) => a + row.volumeUsd, 0), 2);
  doc.totals.fees7dUsd = round(daily.reduce((a, row) => a + row.feesUsd, 0), 4);
  try {
    validateReady(doc);
  } catch (error) {
    console.error(error && error.message ? error.message : error);
    return incomplete("validation");
  }
  save();
  writeAtomic(OUT, doc);
  console.log("Wrote ready file", OUT);
  console.log("--- daily ---");
  for (const row of daily) {
    console.log(row.day, "vol=" + row.volumeUsd, "fees=" + row.feesUsd, "swaps=" + row.swaps, row.partial ? "partial" : "full");
  }
  console.log("sum volume7dUsd=" + doc.totals.volume7dUsd, "fees7dUsd=" + doc.totals.fees7dUsd, "swaps7d=" + doc.totals.swaps7d);
  return 0;
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

// Local mock of eth_getLogs. No network. Proves the confirmation rules.
async function selfTest() {
  const base = {
    blockHash: "0x" + "ab".repeat(32),
    transactionHash: "0x" + "cd".repeat(32),
    logIndex: "0x1",
    address: "0x" + "11".repeat(20),
    topics: ["0x" + "22".repeat(32)],
    data: "0x01"
  };
  const changed = { ...base, data: "0x02" };
  assert(logKey(base) !== logKey(changed), "logKey ignored data");
  assert(logKey(base) !== logKey({ ...base, address: "0x" + "33".repeat(20) }), "logKey ignored address");
  assert(logKey(base) !== logKey({ ...base, topics: ["0x" + "44".repeat(32)] }), "logKey ignored topics");

  const seven = 1000;
  const eight = 800;
  const events = [
    { blockNumber: eight - 1, logIndex: 1 },
    { blockNumber: eight, logIndex: 1 },
    { blockNumber: seven, logIndex: 1 }
  ];
  const kept = pruneEventsBefore(events, eight);
  assert(kept.length === 2 && kept.every((ev) => ev.blockNumber >= eight), "8-day prune dropped a kept event");
  assert(kept.some((ev) => ev.blockNumber === seven), "8-day prune dropped a 7-day event");
  assert(!kept.some((ev) => ev.blockNumber < eight), "8-day prune kept an older event");

  const huge = { events: "x".repeat(MAX_CACHE_BYTES) };
  assert(cacheBytes(huge) > MAX_CACHE_BYTES, "20 MB check did not trip");
  assert(cacheBytes({ events: [] }) < MAX_CACHE_BYTES, "small cache looked oversized");

  const hosts = RPCS.map(endpointHost);
  const strong = hosts.filter((host) => !host.endsWith("publicnode.com") && !host.includes("dataseed") && !host.endsWith("defibit.io") && !host.endsWith("ninicoin.io") && !host.endsWith("bnbchain.org") && !host.endsWith("binance.org"));
  assert(strong.length >= 2, "self-test needs at least two strong RPCs, got " + hosts.join(","));
  const pages = new Map();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const host = new URL(url).host;
    const req = JSON.parse(opts.body);
    let result = "0x10";
    if (req.method === "eth_getLogs") result = pages.get(host) || [];
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const filter = { address: "0x" + "11".repeat(20), topics: ["0x" + "22".repeat(32)] };
  try {
    pages.clear();
    const emptyOk = await confirmRange(filter, 1, 1, () => {});
    assert(emptyOk.status === "done" && strong.length >= 3, "three strong endpoints returning 0 should confirm (" + emptyOk.status + ", strong " + strong.length + ")");

    const onlyTwo = strong.slice(0, 2);
    const saved = RPCS.slice();
    RPCS.length = 0;
    for (const host of onlyTwo) RPCS.push("https://" + host);
    pages.clear();
    const noThird = await confirmRange(filter, 2, 2, () => {});
    assert(noThird.status === "unconfirmed", "empty pair without a strong third must not confirm (" + noThird.status + ")");

    RPCS.length = 0;
    saved.forEach((url) => RPCS.push(url));
    const weakHost = hosts.find((host) => host.endsWith("publicnode.com"));
    if (weakHost && strong.length >= 1) {
      RPCS.length = 0;
      RPCS.push("https://" + strong[0], "https://" + weakHost);
      pages.clear();
      const weakOnly = await confirmRange(filter, 3, 3, () => {});
      assert(weakOnly.status === "unconfirmed", "a weak third must not confirm an empty chunk (" + weakOnly.status + ")");
    }

    RPCS.length = 0;
    saved.forEach((url) => RPCS.push(url));
    if (strong.length >= 3) {
      const log = { ...base, blockNumber: "0x3", logIndex: "0x1" };
      pages.set(strong[2], [log]);
      const disagreed = await confirmRange(filter, 4, 4, () => {});
      assert(disagreed.status === "unconfirmed", "a strong third that sees a log must block an empty pair (" + disagreed.status + ")");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log("self-test ok");
}

if (process.argv.includes("--self-test")) {
  selfTest().then(() => process.exit(0)).catch((error) => {
    console.error(error && error.stack ? error.stack : error);
    process.exit(1);
  });
} else {
  main().then((code) => {
    process.exit(code || 0);
  }).catch((error) => {
    console.error("v3-analytics failed, daily file not replaced:", error && error.stack ? error.stack : error);
    process.exit(1);
  });
}
