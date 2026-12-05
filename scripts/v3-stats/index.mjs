// SoneVibe V3 stats builder.
//
// Reads BNB Chain directly (no third-party indexer) and writes docs/data/v3-stats.json:
// pools from factory PoolCreated logs, TVL from pool token balances, and 24h volume / fees
// from pool Swap logs. An eth_getLogs chunk is kept only when two endpoints return the
// same logs. A chunk both call empty is kept only when a third endpoint also returns
// no logs. Confirmed per-pool swap totals are stored on the output as swapCache so the
// next run only fetches blocks after that cache. Any error aborts the run before the
// output is written, so the last good file is kept and nothing partial or invented is
// ever published.
//
// Env:
//   V3_STATS_RPCS        comma-separated BNB Chain RPC URLs (two or more; rotated for calls)
//   V3_STATS_OUT         output path (default: ../../docs/data/v3-stats.json)
//   V3_STATS_LOG_RANGE   max blocks per eth_getLogs call (default: 5000)
//   V3_STATS_TO_BLOCK    optional snapshot block (default: head - 3). Must be <= head - 3.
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
let selfTesting = false;
let clockOffset = 0;
function now() {
  return Date.now() + clockOffset;
}
const sleep = (ms) => new Promise((resolve) => {
  if (selfTesting) {
    clockOffset += ms;
    resolve();
    return;
  }
  setTimeout(resolve, ms);
});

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
function endpointFamily(url) {
  const host = endpointHost(url);
  if (host.endsWith("publicnode.com")) return "publicnode";
  if (/dataseed|defibit\.io|ninicoin\.io|bnbchain\.org|binance\.org/.test(host)) return "dataseed";
  return host;
}

// publicnode (bsc.publicnode.com and bsc-rpc.publicnode.com) and dataseed
// (defibit, ninicoin, bnbchain, binance) are weak for eth_getLogs. They are not
// called for eth_getLogs at all, so they cannot count as a strong vote or shrink a span.
function endpointIsWeak(url) {
  const family = endpointFamily(url);
  return family === "publicnode" || family === "dataseed";
}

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

function pageSignature(set) {
  return [...set.keys()].sort().join("\n");
}

function noteStrongPage(pages, url, set) {
  if (endpointIsWeak(url)) return;
  pages.set(url, { sig: pageSignature(set), size: set.size, logs: [...set.values()] });
}

// Two strong endpoints that currently hold the same non-empty logKey set.
// Different non-empty sets are a conflict. Empty pages do not conflict with a
// non-empty set; they only count toward the three-strong empty confirmation.
function strongAgreement(pages) {
  const nonempty = [];
  const zeroHosts = [];
  for (const [url, page] of pages) {
    if (page.size > 0) nonempty.push([url, page]);
    else zeroHosts.push(endpointHost(url));
  }
  const sigs = new Set(nonempty.map(([, page]) => page.sig));
  if (sigs.size > 1) return { conflict: true };
  if (nonempty.length >= 2) return { ok: true, logs: nonempty[0][1].logs, hosts: nonempty.map(([url]) => endpointHost(url)) };
  if (nonempty.length === 0 && pages.size > 0) return { empty: true, zeros: zeroHosts.length, hosts: zeroHosts };
  return { pending: true };
}

function logPairs() {
  const strong = [];
  for (let i = 0; i < RPCS.length; i++) if (!endpointIsWeak(RPCS[i])) strong.push(i);
  if (strong.length < 2) throw new Error("eth_getLogs needs two distinct strong RPC endpoints");
  const pairs = [];
  for (let a = 0; a < strong.length; a++) {
    for (let b = a + 1; b < strong.length; b++) {
      const penalty = endpointFamily(RPCS[strong[a]]) === endpointFamily(RPCS[strong[b]]) ? 1 : 0;
      pairs.push({ i: strong[a], j: strong[b], penalty });
    }
  }
  pairs.sort((x, y) => x.penalty - y.penalty || x.i - y.i || x.j - y.j);
  return pairs;
}

// Strong endpoints that are not this pair. Weak endpoints are never asked for eth_getLogs.
function thirdEndpoints(urlA, urlB) {
  const skip = new Set([urlA, urlB]);
  return RPCS.filter((url) => !skip.has(url) && !endpointIsWeak(url));
}

// Chunked eth_getLogs over [from, to]. Responses are kept per strong endpoint for
// the current span. The chunk is accepted as soon as two distinct strong endpoints
// have returned the same non-empty logKey set. An empty reply from anyone else is
// a lagging endpoint and does not block that. An empty chunk is accepted only when
// three strong endpoints have each returned no logs. Weak endpoints never count.
// Two strong endpoints with different non-empty sets fail closed. An HTTP 429 cools
// that strong endpoint; each empty chunk may wait for it up to six times, backing
// off from 4s to 30s, without spending an attempt. A range error from a strong
// endpoint still halves the span (minimum 50). An unconfirmed chunk throws.
async function getLogs(filter, from, to) {
  const out = [];
  const pairs = logPairs();
  const preferred = Math.max(1, pairs.filter((p) => p.penalty === 0).length || pairs.length);
  const cooledUntil = new Map();
  const isCooled = (url) => (cooledUntil.get(url) || 0) > now();
  const rateLimited = (error) => /429|too many requests|rate limit/i.test(String(error && error.message));
  let size = MAX_RANGE;
  let start = from;
  while (start <= to) {
    let chunkSize = size;
    let confirmed = null;
    let confirmedEnd = start - 1;
    let last = "no attempt";
    let pairIndex = 0;
    let spanKey = "";
    let strongPages = new Map();
    let coolWaits = 0;
    let spins = 0;
    const cool = (url) => {
      const ms = Math.min(30000, 4000 * 2 ** coolWaits);
      cooledUntil.set(url, now() + ms);
    };
    for (let attempt = 0; attempt < MAX_CHUNK_ATTEMPTS; attempt++) {
      const end = Math.min(start + chunkSize - 1, to);
      const span = start + "-" + end;
      if (span !== spanKey) {
        strongPages = new Map();
        spanKey = span;
      }
      const pair = pairs[pairIndex % pairs.length];
      const urlA = RPCS[pair.i];
      const urlB = RPCS[pair.j];
      const hostA = endpointHost(urlA);
      const hostB = endpointHost(urlB);
      const params = [{ ...filter, fromBlock: "0x" + start.toString(16), toBlock: "0x" + end.toString(16) }];
      if ((isCooled(urlA) || isCooled(urlB)) && spins < pairs.length) {
        const open = pairs.some((p) => !isCooled(RPCS[p.i]) && !isCooled(RPCS[p.j]));
        if (open) {
          spins++;
          pairIndex++;
          if (pairIndex >= pairs.length) pairIndex = 0;
          attempt--;
          continue;
        }
      }
      spins = 0;
      const rotate = (shrink) => {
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
        if (settled[0].status === "rejected" && rateLimited(settled[0].reason)) cool(urlA);
        if (settled[1].status === "rejected" && rateLimited(settled[1].reason)) cool(urlB);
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
        noteStrongPage(strongPages, urlA, setA);
        noteStrongPage(strongPages, urlB, setB);
        if (setA.size === 0 && setB.size > 0) console.log("getLogs " + span + " lagging endpoint " + hostA);
        if (setB.size === 0 && setA.size > 0) console.log("getLogs " + span + " lagging endpoint " + hostB);
        const decision = strongAgreement(strongPages);
        if (decision.ok) {
          confirmed = decision.logs;
          confirmedEnd = end;
          console.log("getLogs " + span + " confirmed " + confirmed.length + " (" + decision.hosts.join(" = ") + ")");
          break;
        }
        if (decision.conflict) {
          last = "strong endpoints disagree";
          console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + last);
          rotate(true);
          await sleep(200);
          continue;
        }
        if (decision.empty && decision.zeros >= 3) {
          confirmed = [];
          confirmedEnd = end;
          console.log("getLogs " + span + " confirmed 0 (" + decision.hosts.join(" = ") + ")");
          break;
        }
        if (decision.empty) {
          const thirds = thirdEndpoints(urlA, urlB).filter((url) => !endpointIsWeak(url) && !isCooled(url) && !strongPages.has(url));
          if (!thirds.length) {
            const waitUrls = RPCS.filter((url) => !endpointIsWeak(url) && isCooled(url) && !strongPages.has(url));
            if (waitUrls.length && coolWaits < 6) {
              coolWaits++;
              const backoff = 4000 * 2 ** (coolWaits - 1);
              const remaining = Math.min(...waitUrls.map((url) => cooledUntil.get(url) - now()));
              const ms = Math.min(30000, Math.max(remaining, backoff));
              console.log("getLogs " + span + " waiting " + ms + "ms for a cooled strong endpoint");
              await sleep(ms);
              attempt--;
              continue;
            }
            last = "0 logs, no strong third endpoint";
            console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + last);
            rotate(false);
            await sleep(200);
            continue;
          }
          let agreed = false;
          let sawRange = false;
          let sawOther = false;
          for (const third of thirds) {
            const hostC = endpointHost(third);
            try {
              const setC = dedupeLogs(await rpcAt(third, "eth_getLogs", params, end));
              noteStrongPage(strongPages, third, setC);
              const again = strongAgreement(strongPages);
              if (setC.size > 0 && setA.size === 0) console.log("getLogs " + span + " lagging endpoint " + hostA);
              if (setC.size > 0 && setB.size === 0) console.log("getLogs " + span + " lagging endpoint " + hostB);
              if (again.ok) {
                confirmed = again.logs;
                confirmedEnd = end;
                console.log("getLogs " + span + " confirmed " + confirmed.length + " (" + again.hosts.join(" = ") + ")");
                agreed = true;
                break;
              }
              if (again.empty && again.zeros >= 3) {
                confirmed = [];
                confirmedEnd = end;
                console.log("getLogs " + span + " confirmed 0 (" + again.hosts.join(" = ") + ")");
                agreed = true;
                break;
              }
              if (again.conflict) {
                last = "strong endpoints disagree";
                sawOther = true;
                console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + last);
                break;
              }
              last = "0 vs " + setC.size + " " + hostC;
              sawOther = setC.size > 0;
              if (!sawOther) continue;
              console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + last);
              break;
            } catch (error) {
              last = hostC + ": " + ((error && error.message) || error);
              console.log("getLogs " + span + " third " + String(last).slice(0, 180));
              if (rateLimited(error)) {
                cool(third);
                continue;
              }
              if (isRangeError(error)) {
                sawRange = true;
                continue;
              }
              sawOther = true;
              break;
            }
          }
          if (agreed) break;
          if (sawRange && !sawOther && chunkSize > 50) {
            const next = Math.max(50, Math.floor(chunkSize / 2));
            console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": third range error, next " + next);
            chunkSize = next;
            size = next;
            continue;
          }
          rotate(false);
          await sleep(200);
          continue;
        }
        last = setA.size + " vs " + setB.size;
        console.log("getLogs " + span + " retry " + (attempt + 1) + "/" + MAX_CHUNK_ATTEMPTS + ": " + setA.size + " " + hostA + " vs " + setB.size + " " + hostB);
        rotate(false);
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

// swapCache buckets are keyed by block. Empty blocks are omitted; [fromBlock, toBlock]
// is the contiguous span those buckets were confirmed over. Amounts stay decimal strings.
const DECIMAL_INT = /^(0|[1-9][0-9]*)$/;

function readSwapCache(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "missing" };
  if (raw.chainId !== CHAIN_ID) return { ok: false, reason: raw.chainId == null ? "malformed" : "different chainId" };
  if (typeof raw.factory !== "string" || !raw.factory) return { ok: false, reason: "malformed" };
  if (lc(raw.factory) !== lc(FACTORY)) return { ok: false, reason: "different factory" };
  if (raw.v !== 1) return { ok: false, reason: "malformed" };
  const fromBlock = raw.fromBlock;
  const toBlock = raw.toBlock;
  if (!Number.isInteger(fromBlock) || !Number.isInteger(toBlock) || fromBlock > toBlock) return { ok: false, reason: "malformed" };
  if (!raw.buckets || typeof raw.buckets !== "object" || Array.isArray(raw.buckets)) return { ok: false, reason: "malformed" };
  const blocks = new Map();
  for (const [key, pools] of Object.entries(raw.buckets)) {
    if (!DECIMAL_INT.test(key)) return { ok: false, reason: "malformed" };
    const block = Number(key);
    if (!Number.isSafeInteger(block) || String(block) !== key || block < fromBlock || block > toBlock) return { ok: false, reason: "malformed" };
    if (!pools || typeof pools !== "object" || Array.isArray(pools)) return { ok: false, reason: "malformed" };
    const rows = new Map();
    for (const [addr, row] of Object.entries(pools)) {
      if (!/^0x[0-9a-f]{40}$/.test(addr) || !row || typeof row !== "object") return { ok: false, reason: "malformed" };
      if (typeof row.in0 !== "string" || typeof row.in1 !== "string" || !Number.isSafeInteger(row.count) || row.count < 0) return { ok: false, reason: "malformed" };
      if (!DECIMAL_INT.test(row.in0) || !DECIMAL_INT.test(row.in1)) return { ok: false, reason: "malformed" };
      rows.set(addr, { in0: BigInt(row.in0), in1: BigInt(row.in1), count: row.count });
    }
    blocks.set(block, rows);
  }
  return { ok: true, fromBlock, toBlock, blocks };
}

// Full scan unless the cache is the same factory and chain and its confirmed span
// covers the start of this 7d window without a gap. A bad cache is not an error.
function planSwapScan(prev, pools, fromBlock7d, toBlock) {
  const fail = (reason) => ({ full: true, reason, scanFrom: fromBlock7d, blocks: new Map() });
  if (!prev || prev.swapCache == null) return fail("missing");
  const cache = readSwapCache(prev.swapCache);
  if (!cache.ok) return fail(cache.reason);
  if (!prev.discovery || cache.toBlock !== prev.discovery.scannedToBlock) return fail("not contiguous with discovery");
  if (cache.fromBlock > fromBlock7d || cache.toBlock + 1 < fromBlock7d) return fail("not contiguous with the 7d window");
  const known = new Set((prev.pools || []).map((p) => lc(p.address)));
  for (const p of pools) {
    if (p.createdBlock <= cache.toBlock && !known.has(lc(p.address))) return fail("pool " + p.address + " is inside the cached range but was not cached");
  }
  const blocks = new Map();
  for (const [block, rows] of cache.blocks) {
    if (block < fromBlock7d || block > toBlock) continue;
    const copy = new Map();
    for (const [addr, row] of rows) copy.set(addr, { in0: row.in0, in1: row.in1, count: row.count });
    blocks.set(block, copy);
  }
  return { full: false, reason: "cache through " + cache.toBlock, scanFrom: Math.max(fromBlock7d, cache.toBlock + 1), blocks };
}

function sumSwapBuckets(blocks, addr, lo, hi) {
  let in0 = 0n, in1 = 0n, count = 0;
  for (const [block, rows] of blocks) {
    if (block < lo || block > hi) continue;
    const row = rows.get(addr);
    if (!row) continue;
    in0 += row.in0;
    in1 += row.in1;
    count += row.count;
  }
  return { in0, in1, count };
}

function ingestSwapLogs(blocks, logs, lo, hi, known) {
  for (const log of logs) {
    const block = Number(BigInt(log.blockNumber));
    if (!Number.isSafeInteger(block) || block < lo || block > hi) throw new Error("Swap log block " + log.blockNumber + " is outside " + lo + "-" + hi);
    const addr = lc(log.address);
    if (!known.has(addr)) throw new Error("Swap log for unknown pool " + log.address);
    const ev = poolIface.parseLog(log);
    const amount0 = BigInt(ev.args.amount0);
    const amount1 = BigInt(ev.args.amount1);
    let rows = blocks.get(block);
    if (!rows) {
      rows = new Map();
      blocks.set(block, rows);
    }
    let row = rows.get(addr);
    if (!row) {
      row = { in0: 0n, in1: 0n, count: 0 };
      rows.set(addr, row);
    }
    if (amount0 > 0n) row.in0 += amount0;
    if (amount1 > 0n) row.in1 += amount1;
    row.count += 1;
  }
}

function serializeSwapCache(blocks, fromBlock, toBlock) {
  const buckets = {};
  const nums = [...blocks.keys()].filter((block) => block >= fromBlock && block <= toBlock).sort((a, b) => a - b);
  for (const block of nums) {
    const pools = {};
    for (const addr of [...blocks.get(block).keys()].sort()) {
      const row = blocks.get(block).get(addr);
      if (row.count === 0) continue;
      pools[addr] = { in0: row.in0.toString(), in1: row.in1.toString(), count: row.count };
    }
    if (Object.keys(pools).length) buckets[String(block)] = pools;
  }
  return { v: 1, chainId: CHAIN_ID, factory: FACTORY, fromBlock, toBlock, buckets };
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
  let toBlock = head - CONFIRMATIONS;
  if (process.env.V3_STATS_TO_BLOCK != null && process.env.V3_STATS_TO_BLOCK !== "") {
    const rawPin = process.env.V3_STATS_TO_BLOCK.trim();
    const pinned = Number(rawPin);
    const maxPin = head - CONFIRMATIONS;
    if (!DECIMAL_INT.test(rawPin) || !Number.isSafeInteger(pinned) || String(pinned) !== rawPin || pinned < FACTORY_DEPLOY_BLOCK || pinned > maxPin) {
      throw new Error("V3_STATS_TO_BLOCK must be an integer from " + FACTORY_DEPLOY_BLOCK + " through " + maxPin);
    }
    toBlock = pinned;
  }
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

  // 4. Swap logs over the 7d window. 24h is the suffix [fromBlock, toBlock] of that
  // same span. Confirmed per-block totals are reused; only blocks after the cache are
  // fetched. Fees below are still input amount × the pool's fee tier.
  const fromBlock = Math.max(FACTORY_DEPLOY_BLOCK, await firstBlockAfter(end.timestamp - WINDOW_SECONDS, Math.max(FACTORY_DEPLOY_BLOCK, toBlock - 400000), toBlock));
  const start = await blockAt(fromBlock);
  const fromBlock7d = Math.max(FACTORY_DEPLOY_BLOCK, await firstBlockAfter(
    end.timestamp - WINDOW_7D_SECONDS,
    Math.max(FACTORY_DEPLOY_BLOCK, toBlock - 4000000),
    toBlock
  ));
  if (fromBlock7d > fromBlock) throw new Error("7d window starts after the 24h window");
  const start7d = await blockAt(fromBlock7d);
  const plan = planSwapScan(prev, pools, fromBlock7d, toBlock);
  console.log(plan.full ? "Swap scan full (" + plan.reason + ")" : "Swap scan incremental (" + plan.reason + ")", plan.scanFrom, "→", toBlock);
  const swapBlocks = plan.blocks;
  if (plan.scanFrom <= toBlock) {
    const knownPools = new Set(pools.map((p) => lc(p.address)));
    for (let i = 0; i < pools.length; i += 25) {
      const addresses = pools.slice(i, i + 25).map((p) => p.address);
      const logs = await getLogs({ address: addresses, topics: [TOPIC_SWAP] }, plan.scanFrom, toBlock);
      ingestSwapLogs(swapBlocks, logs, plan.scanFrom, toBlock, knownPools);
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
    const day = sumSwapBuckets(swapBlocks, lc(s.address), fromBlock, toBlock);
    const w = sumSwapBuckets(swapBlocks, lc(s.address), fromBlock7d, toBlock);
    const in0 = day.in0;
    const in1 = day.in1;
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
    totals.swaps24h += day.count;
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
      swaps24h: day.count,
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
    pools: outPools,
    swapCache: serializeSwapCache(swapBlocks, fromBlock7d, toBlock)
  };
  const roundTrip = readSwapCache(result.swapCache);
  if (!roundTrip.ok || roundTrip.fromBlock !== fromBlock7d || roundTrip.toBlock !== toBlock) throw new Error("swapCache failed to round-trip");
  for (const s of states) {
    const addr = lc(s.address);
    const day = sumSwapBuckets(roundTrip.blocks, addr, fromBlock, toBlock);
    const weekTotals = sumSwapBuckets(roundTrip.blocks, addr, fromBlock7d, toBlock);
    const liveDay = sumSwapBuckets(swapBlocks, addr, fromBlock, toBlock);
    const liveWeek = sumSwapBuckets(swapBlocks, addr, fromBlock7d, toBlock);
    if (day.count !== liveDay.count || day.in0 !== liveDay.in0 || day.in1 !== liveDay.in1
        || weekTotals.count !== liveWeek.count || weekTotals.in0 !== liveWeek.in0 || weekTotals.in1 !== liveWeek.in1) {
      throw new Error("swapCache does not match swap totals for " + s.address);
    }
  }
  validate(result);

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

function assertTest(cond, message) {
  if (!cond) throw new Error(message);
}

// No network. Covers strong quorum, disagreeing strong pages, and the zero rule.
async function selfTest() {
  selfTesting = true;
  const saved = RPCS.slice();
  const originalFetch = globalThis.fetch;
  const base = {
    blockHash: "0x" + "ab".repeat(32),
    transactionHash: "0x" + "cd".repeat(32),
    logIndex: "0x1",
    address: "0x" + "11".repeat(20),
    topics: ["0x" + "22".repeat(32)],
    data: "0x01",
    blockNumber: "0x1"
  };
  const other = { ...base, data: "0x02" };
  const sentio = "bsc.rpc.sentio.xyz";
  const pocket = "bsc.api.pocket.network";
  const tokenpocket = "bsc.mytokenpocket.vip";
  const publicnode = "bsc.publicnode.com";
  const dataseed = "bsc-dataseed.bnbchain.org";
  let dataseedGets = 0;
  assertTest(endpointIsWeak("https://" + publicnode), "bsc.publicnode.com must be weak");
  assertTest(endpointIsWeak("https://" + dataseed), "bsc-dataseed must be weak");
  assertTest(endpointIsWeak("https://bsc-rpc.publicnode.com"), "bsc-rpc.publicnode.com must be weak");
  assertTest(!endpointIsWeak("https://" + sentio), "sentio must be strong");
  const pages = new Map();
  globalThis.fetch = async (url, opts) => {
    const host = new URL(url).host;
    const req = JSON.parse(opts.body);
    let result = "0x100000";
    if (req.method === "eth_getLogs") {
      if (host === dataseed) dataseedGets++;
      const spec = pages.get(host);
      const value = typeof spec === "function" ? spec(req) : (spec || []);
      if (value && value.httpStatus) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "HTTP " + value.httpStatus } }), {
          status: value.httpStatus,
          headers: { "content-type": "application/json" }
        });
      }
      if (value && value.error) {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: value.error } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
      result = value;
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const use = (...hosts) => {
    RPCS.length = 0;
    rpcHeads.clear();
    hosts.forEach((host) => RPCS.push("https://" + host));
  };
  const filter = { address: base.address, topics: base.topics };
  try {
    let pocketCalls = 0;
    use(sentio, pocket, publicnode);
    pages.set(sentio, [base]);
    pages.set(pocket, () => (++pocketCalls === 1 ? [] : [base]));
    pages.set(publicnode, []);
    const accepted = await getLogs(filter, 1, 1);
    assertTest(accepted.length === 1 && accepted[0].data === "0x01", "a: strong agreement with a publicnode 0 was not accepted");
    console.log("self-test a: accepted 1");

    use(sentio, pocket, publicnode);
    pages.set(sentio, [base]);
    pages.set(pocket, [other]);
    pages.set(publicnode, []);
    let disagreed = false;
    try {
      await getLogs(filter, 1, 1);
    } catch (error) {
      disagreed = /unconfirmed/.test(String(error && error.message)) && /disagree/.test(String(error && error.message));
    }
    assertTest(disagreed, "b: different non-empty strong sets must fail closed");
    console.log("self-test b: rejected");

    use(sentio, pocket);
    pages.set(sentio, []);
    pages.set(pocket, []);
    let twoEmpty = false;
    try {
      await getLogs(filter, 1, 1);
    } catch (error) {
      twoEmpty = /unconfirmed/.test(String(error && error.message)) && /no strong third/.test(String(error && error.message));
    }
    assertTest(twoEmpty, "c: two strong endpoints returning 0 must not confirm");
    console.log("self-test c: rejected");

    use(sentio, pocket, tokenpocket);
    pages.set(sentio, []);
    pages.set(pocket, []);
    pages.set(tokenpocket, []);
    const empty = await getLogs(filter, 1, 1);
    assertTest(Array.isArray(empty) && empty.length === 0, "d: three strong endpoints returning 0 must confirm");
    console.log("self-test d: accepted 0");

    use(sentio, pocket, tokenpocket);
    let tokenpocketCalls = 0;
    pages.set(sentio, []);
    pages.set(pocket, []);
    pages.set(tokenpocket, () => (++tokenpocketCalls === 1 ? { httpStatus: 429 } : []));
    const waited = await getLogs(filter, 1, 1);
    assertTest(Array.isArray(waited) && waited.length === 0, "e: empty chunk must be accepted after the cooled third recovers");
    assertTest(tokenpocketCalls >= 2, "e: the cooled third was not called again");
    console.log("self-test e: accepted 0");

    use(sentio, pocket, tokenpocket, dataseed);
    dataseedGets = 0;
    let bursts = 0;
    pages.set(sentio, []);
    pages.set(pocket, []);
    pages.set(tokenpocket, () => (++bursts <= 5 ? { httpStatus: 429 } : []));
    pages.set(dataseed, { error: "limit exceeded" });
    const afterBurst = await getLogs(filter, 1, 1);
    assertTest(Array.isArray(afterBurst) && afterBurst.length === 0, "f: empty chunk must be accepted after several 429s");
    assertTest(dataseedGets === 0, "f: dataseed was sent eth_getLogs (" + dataseedGets + ")");
    console.log("self-test f: accepted 0");

    use(sentio, pocket, tokenpocket);
    const spans = [];
    pages.set(sentio, (req) => {
      const width = Number(BigInt(req.params[0].toBlock)) - Number(BigInt(req.params[0].fromBlock)) + 1;
      spans.push(width);
      if (width > 1000) return { error: "block range exceeded" };
      return [];
    });
    pages.set(pocket, []);
    pages.set(tokenpocket, []);
    const shrunk = await getLogs(filter, 1, 5000);
    assertTest(Array.isArray(shrunk) && shrunk.length === 0, "g: a strong range error must not abort the scan");
    assertTest(spans.some((width) => width > 1000) && spans.some((width) => width <= 1000), "g: strong range error did not shrink the span");
    console.log("self-test g: shrunk");

    use(sentio, dataseed);
    dataseedGets = 0;
    let tooFew = false;
    try {
      await getLogs(filter, 1, 1);
    } catch (error) {
      tooFew = /two distinct strong RPC endpoints/.test(String(error && error.message));
    }
    assertTest(tooFew, "fewer than two strong endpoints must fail closed");
    assertTest(dataseedGets === 0, "weak fallback was used when only one strong endpoint was configured");
  } finally {
    selfTesting = false;
    clockOffset = 0;
    globalThis.fetch = originalFetch;
    RPCS.length = 0;
    saved.forEach((url) => RPCS.push(url));
    rpcHeads.clear();
  }
  console.log("self-test ok");
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly && process.argv.includes("--self-test")) {
  selfTest().catch((error) => {
    console.error(error && error.stack ? error.stack : error);
    process.exit(1);
  });
} else if (invokedDirectly) {
  main().catch((error) => {
    console.error("v3-stats failed, output not written:", error && error.stack ? error.stack : error);
    process.exit(1);
  });
}

export { getLogs, logKey, planSwapScan, readSwapCache, thirdEndpoints, TOPIC_SWAP };
