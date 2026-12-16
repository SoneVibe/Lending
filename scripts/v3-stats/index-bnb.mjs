// BNB Chain stats entrypoint.
//
// .github/workflows/v3-stats.yml runs this file. Base, Soneium, Astar, and
// Polkadot Hub keep running scripts/v3-stats/index.mjs, which this file does
// not modify.
//
// On 2026-12-16 the shared defaults confirmed eth_getLogs with
// bsc.rpc.sentio.xyz against bsc.api.pocket.network and bsc.mytokenpocket.vip.
// Sentio returned range errors and then aborted the request, so the 20-minute
// job ended before the checkpoint was saved. Pocket and TokenPocket agreed on
// Swap logs for the three SoneVibe pools from block 139658402 to the head, in
// pages of 5000 blocks, and rejected 10000. They sometimes answer
// eth_getBlockByNumber with result null around the 7-day boundary. index.mjs
// treats that null as the header and stops, and with both of them configured
// it asks only that pair to confirm headers (PublicNode and the dataseeds are
// weak BNB families, so they are not in the log pair). A missing header is
// read from a dataseed or PublicNode, which still have it, and returned for
// that request. The two log endpoints start at different header sources, so
// the pair still has to agree. If none of them have it, the response is an
// RPC error and the next endpoint is tried.
//
// V3_STATS_STEP caps one run. index.mjs writes the checkpoint and sets
// commit=true before it returns, including when the scan stops short of the
// head. The public JSON is still written only when the scan reaches the snapshot.
//
// Window boundaries use resolveBnbBoundary instead of the shared binary search.
// It measures the tip block time (0.45s only when that sample is unusable),
// brackets the estimate, then binary-searches inside the bracket. Intermediate
// headers come from one RPC. firstBlockAfter then confirms the chosen block
// and its predecessor on two RPCs, including each UTC midnight. Snapshot,
// anchor, 24h, and 7d blocks are confirmed again by the existing calls in main.
// A failed run throws before the public JSON is replaced. Nothing here is
// written into the checkpoint.

import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const BNB_STATS_RPCS = [
  "https://bsc.api.pocket.network",
  "https://bsc.mytokenpocket.vip",
  "https://bsc-rpc.publicnode.com",
  "https://bsc.publicnode.com",
  "https://bsc-dataseed.binance.org",
  "https://bsc-dataseed1.defibit.io"
];

export const BNB_STATS_STEP = "100000";
export const BNB_STATS_LOG_RANGE = "5000";
// Factory deployment block on BNB. Matches network.mjs. The predecessor of this
// block is not required, same as firstBlockAfter.
export const BNB_DEPLOY_BLOCK = 137120115;
// BNB block time after the Fermi hard fork (14 Jan 2026). Used only when the
// latest-vs-latest-1000 sample is missing or outside the sane range.
export const FALLBACK_BLOCK_TIME_SEC = 0.45;
// Same per-call limit as rpcOnce in index.mjs.
export const HEADER_TIMEOUT_MS = 25000;
const MIN_BLOCK_TIME_SEC = 0.2;
const MAX_BLOCK_TIME_SEC = 3;
const INITIAL_RADIUS = 32;
const MAX_DOUBLINGS = 20;
const MAX_PROBES = 64;
const MAX_RETRY_ATTEMPTS = 5;
const MAX_DELAY_MS = 10_000;
const MAX_TOTAL_BACKOFF_MS = 90_000;

const retryBudget = { remainingMs: MAX_TOTAL_BACKOFF_MS };

export function resetBnbRetryBudget() {
  retryBudget.remainingMs = MAX_TOTAL_BACKOFF_MS;
}

// Header sources only. Not used to confirm logs.
export const BNB_HEADER_FALLBACKS = [
  "https://bsc-dataseed.binance.org",
  "https://bsc-dataseed1.defibit.io",
  "https://bsc-rpc.publicnode.com"
];

function endpointHost(url) {
  try { return new URL(url).host; }
  catch { return "unknown"; }
}

const reportedHeaders = new Set();
function reportHeader(line) {
  if (reportedHeaders.has(line)) return;
  reportedHeaders.add(line);
  console.log(line);
}

// null: the caller should use the original response body. Otherwise a replacement body.
export function bnbHeaderBody(method, json) {
  if (method !== "eth_getBlockByNumber" || !json || json.error || json.result != null) return null;
  return {
    jsonrpc: "2.0",
    id: json.id ?? 1,
    error: { code: -32000, message: "block header unavailable" }
  };
}

// Pocket and TokenPocket are the log pair. Start them on different header
// sources so a confirmed header is two backends, not the same dataseed twice.
export function headerFallbackOrder(url, fallbacks = BNB_HEADER_FALLBACKS) {
  const host = endpointHost(url);
  const start = host.includes("mytokenpocket") ? 1 : 0;
  const ordered = [];
  for (let i = 0; i < fallbacks.length; i++) {
    const candidate = fallbacks[(start + i) % fallbacks.length];
    if (endpointHost(candidate) !== host) ordered.push(candidate);
  }
  return ordered;
}

export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(MAX_DELAY_MS, Math.round(seconds * 1000));
  const when = Date.parse(String(value));
  if (Number.isFinite(when)) return Math.min(MAX_DELAY_MS, Math.max(0, when - now));
  return null;
}

// attempt is the 1-based retry (1 = first retry after the initial try).
export function retryDelayMs(attempt, retryAfter, random = Math.random, now = Date.now()) {
  const parsed = parseRetryAfter(retryAfter, now);
  const base = parsed == null ? Math.min(MAX_DELAY_MS, 250 * 2 ** Math.max(0, attempt - 1)) : parsed;
  const jitter = Math.floor(Math.max(0, Number(random()) || 0) * 200);
  return Math.min(MAX_DELAY_MS, base + jitter);
}

export function isRetryableStatus(status, text) {
  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) return true;
  if (typeof text !== "string" || !/too many requests/i.test(text)) return false;
  if (status !== 200) return true;
  try {
    const json = JSON.parse(text);
    return Boolean(json && json.error);
  } catch {
    return false;
  }
}

export function isRetryableThrown(err) {
  if (!err) return false;
  const name = err.name || "";
  const msg = String(err.message || err);
  if (name === "AbortError" || name === "TimeoutError") return true;
  return /aborted|timeout|timed out|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up/i.test(msg);
}

function budgetFor(hooks) {
  if (hooks && hooks.budget) return hooks.budget;
  return retryBudget;
}

async function spendDelay(attempt, retryAfter, hooks) {
  const sleep = hooks && hooks.sleep ? hooks.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const random = hooks && hooks.random ? hooks.random : Math.random;
  const now = hooks && hooks.now ? hooks.now : Date.now;
  const delay = retryDelayMs(attempt, retryAfter, random, now());
  const budget = budgetFor(hooks);
  if (delay > budget.remainingMs) throw new Error("RPC retry budget exhausted");
  budget.remainingMs -= delay;
  await sleep(delay);
  return delay;
}

function responseFrom(status, text, contentType) {
  return new Response(text, {
    status: status || 200,
    headers: { "content-type": contentType || "application/json" }
  });
}

// Retries the same URL. Rotation stays with the caller so a log pair is not collapsed onto one host.
export async function callWithRetry(originalFetch, url, options, hooks) {
  const attempts = hooks && hooks.maxAttempts ? hooks.maxAttempts : MAX_RETRY_ATTEMPTS;
  let request = options;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await originalFetch(url, request);
      const text = await res.text();
      const contentType = res.headers && res.headers.get ? (res.headers.get("content-type") || "application/json") : "application/json";
      if (isRetryableStatus(res.status, text) && attempt < attempts) {
        const retryAfter = res.headers && res.headers.get ? res.headers.get("retry-after") : null;
        await spendDelay(attempt, retryAfter, hooks);
        continue;
      }
      return responseFrom(res.status, text, contentType);
    } catch (err) {
      lastError = err;
      if (!isRetryableThrown(err) || attempt >= attempts) throw err;
      if (err && (err.name === "AbortError" || /aborted/i.test(String(err.message || "")))) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 25000);
        if (typeof timer.unref === "function") timer.unref();
        request = { ...(options || {}), signal: ctrl.signal };
      }
      await spendDelay(attempt, null, hooks);
    }
  }
  throw lastError || new Error("RPC retry budget exhausted");
}

export function requestedBlock(options) {
  if (!options || typeof options.body !== "string") return null;
  try {
    const tag = JSON.parse(options.body).params?.[0];
    if (typeof tag !== "string") return null;
    if (tag === "latest" || tag === "earliest" || tag === "pending" || tag === "safe" || tag === "finalized") return null;
    return BigInt(tag);
  } catch {
    return null;
  }
}

// B2: a fallback header is usable only when it is the block that was requested.
export function headerNumberMatches(requested, result) {
  if (requested == null) return true;
  if (!result || result.number == null) return false;
  try { return BigInt(result.number) === requested; }
  catch { return false; }
}

export async function bnbFetch(originalFetch, url, options, fallbacks = BNB_HEADER_FALLBACKS, hooks) {
  const res = await callWithRetry(originalFetch, url, options, hooks);
  let method = "";
  if (options && typeof options.body === "string") {
    try { method = JSON.parse(options.body).method || ""; }
    catch { method = ""; }
  }
  if (method !== "eth_getBlockByNumber") return res;
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); }
  catch {
    return new Response(text, {
      status: res.status,
      headers: { "content-type": res.headers.get("content-type") || "text/plain" }
    });
  }
  const replacement = bnbHeaderBody(method, json);
  if (!replacement) {
    return new Response(text, { status: res.status, headers: { "content-type": "application/json" } });
  }
  const asked = endpointHost(url);
  const wanted = requestedBlock(options);
  for (const fallback of headerFallbackOrder(url, fallbacks)) {
    let altText = "";
    try {
      const alt = await callWithRetry(originalFetch, fallback, options, hooks);
      altText = await alt.text();
    } catch {
      continue;
    }
    let altJson;
    try { altJson = JSON.parse(altText); }
    catch { continue; }
    if (!altJson || altJson.error || !altJson.result || !altJson.result.hash) continue;
    if (!headerNumberMatches(wanted, altJson.result)) continue;
    reportHeader("bnb header missing at " + asked + "; used " + endpointHost(fallback));
    return Response.json({ jsonrpc: "2.0", id: json.id ?? altJson.id ?? 1, result: altJson.result });
  }
  reportHeader("bnb header unavailable at " + asked);
  return Response.json(replacement, { status: res.status || 200 });
}

export function measuredBlockTime(latest, earlier, latestNumber, earlierNumber) {
  const span = latestNumber - earlierNumber;
  const dt = latest.timestamp - earlier.timestamp;
  if (!(span > 0) || !(dt > 0)) return FALLBACK_BLOCK_TIME_SEC;
  const measured = dt / span;
  if (!(measured >= MIN_BLOCK_TIME_SEC) || measured > MAX_BLOCK_TIME_SEC) return FALLBACK_BLOCK_TIME_SEC;
  return measured;
}

async function assertPredecessor(block, ts, get) {
  if (block > BNB_DEPLOY_BLOCK) {
    const prev = await get(block - 1);
    if (prev.timestamp >= ts) {
      throw new Error("Window boundary " + block + " is not the first block at or after " + ts);
    }
    return;
  }
  if (block < BNB_DEPLOY_BLOCK) throw new Error("Window boundary " + block + " is before factory deployment");
}

// Smallest block in [lo, hi] with timestamp >= ts. Predecessor timestamp is < ts,
// except when the result is the factory deploy block.
export async function resolveBnbBoundary(ts, lo, hi, fetchHeader) {
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo > hi) {
    throw new Error("Bad boundary search");
  }
  if (typeof fetchHeader !== "function") throw new Error("Boundary search needs a header fetch");
  const cache = new Map();
  let probes = 0;
  const get = async (n) => {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error("Block " + n + " out of range");
    if (cache.has(n)) return cache.get(n);
    if (probes >= MAX_PROBES) throw new Error("Boundary search exceeded " + MAX_PROBES + " header calls");
    probes += 1;
    const row = await fetchHeader(n);
    if (!row || !Number.isSafeInteger(row.timestamp)) throw new Error("Block " + n + " has a bad timestamp");
    if (row.number != null && row.number !== n) throw new Error("Block " + n + " header returned " + row.number);
    const stored = { number: n, timestamp: row.timestamp, hash: row.hash ? String(row.hash).toLowerCase() : "" };
    cache.set(n, stored);
    return stored;
  };

  const hiHeader = await get(hi);
  if (hiHeader.timestamp < ts) throw new Error("Window boundary " + hi + " is before " + ts);
  const sampleN = Math.max(lo, hi - 1000);
  const sampleHeader = sampleN === hi ? hiHeader : await get(sampleN);
  const blockTime = measuredBlockTime(hiHeader, sampleHeader, hi, sampleN);
  let estimate = hi - Math.round((hiHeader.timestamp - ts) / blockTime);
  if (!Number.isSafeInteger(estimate)) estimate = hi;
  if (estimate < lo) estimate = lo;
  if (estimate > hi) estimate = hi;

  if (sampleN === lo && sampleHeader.timestamp >= ts) {
    await assertPredecessor(lo, ts, get);
    return lo;
  }

  let low = null;
  let high = null;
  let radius = INITIAL_RADIUS;
  let center = estimate;
  for (let step = 0; step <= MAX_DOUBLINGS; step++) {
    const left = Math.max(lo, center - radius);
    const right = Math.min(hi, center + radius);
    const leftHeader = await get(left);
    const rightHeader = right === left ? leftHeader : await get(right);
    if (leftHeader.timestamp >= ts && left === lo) {
      await assertPredecessor(lo, ts, get);
      return lo;
    }
    if (leftHeader.timestamp < ts && rightHeader.timestamp >= ts) {
      low = left;
      high = right;
      break;
    }
    if (leftHeader.timestamp >= ts) {
      high = left;
      center = left;
    } else if (rightHeader.timestamp < ts) {
      low = right;
      center = right;
    }
    if (left === lo && right === hi) {
      if (rightHeader.timestamp < ts) throw new Error("Window boundary " + hi + " is before " + ts);
      low = leftHeader.timestamp < ts ? left : null;
      high = right;
      break;
    }
    radius *= 2;
  }
  if (high == null) throw new Error("Boundary bracket did not close");
  if (low == null) {
    const loHeader = await get(lo);
    if (loHeader.timestamp < ts) low = lo;
    else {
      await assertPredecessor(lo, ts, get);
      return lo;
    }
  }
  if (!(low < high)) throw new Error("Boundary bracket did not close");

  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    const midHeader = await get(mid);
    if (midHeader.timestamp >= ts) high = mid;
    else low = mid;
  }
  const chosen = await get(high);
  if (chosen.timestamp < ts) throw new Error("Window boundary " + high + " is before " + ts);
  await assertPredecessor(high, ts, get);
  return high;
}

export function rpcList(envValue = process.env.V3_STATS_RPCS) {
  const raw = envValue && envValue.trim() ? envValue.split(",") : BNB_STATS_RPCS;
  return [...new Set(raw.map((item) => String(item).trim()).filter(Boolean))];
}

export async function readHeaderFromRpc(originalFetch, url, blockNumber, hooks) {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_getBlockByNumber",
    params: ["0x" + blockNumber.toString(16), false]
  });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HEADER_TIMEOUT_MS);
  if (typeof timer.unref === "function") timer.unref();
  let res;
  try {
    res = await callWithRetry(originalFetch, url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "sonevibe-v3-stats" },
      body,
      signal: ctrl.signal
    }, hooks);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); }
  catch { throw new Error("HTTP " + res.status); }
  if (!res.ok || !json || json.error || !json.result || !json.result.hash) {
    const msg = json && json.error ? (json.error.message || "header unavailable") : ("HTTP " + res.status);
    throw new Error(typeof msg === "string" ? msg : "header unavailable");
  }
  if (!headerNumberMatches(BigInt(blockNumber), json.result)) {
    throw new Error("Block " + blockNumber + " header returned " + json.result.number);
  }
  const timestamp = Number(BigInt(json.result.timestamp));
  if (!Number.isSafeInteger(timestamp)) throw new Error("Block " + blockNumber + " has a bad timestamp");
  return { number: blockNumber, timestamp, hash: String(json.result.hash).toLowerCase() };
}

// One RPC per header. The next endpoint is used only after this one fails.
export function rotatingHeaderFetch(originalFetch, rpcs, hooks) {
  const endpoints = rpcs && rpcs.length ? rpcs : BNB_STATS_RPCS;
  let cursor = 0;
  return async (blockNumber) => {
    let last;
    for (let i = 0; i < endpoints.length; i++) {
      const index = (cursor + i) % endpoints.length;
      try {
        const header = await readHeaderFromRpc(originalFetch, endpoints[index], blockNumber, hooks);
        cursor = index;
        return header;
      } catch (err) {
        last = err;
      }
    }
    cursor = (cursor + 1) % endpoints.length;
    throw new Error("Block " + blockNumber + " header failed on every RPC: " + (last && last.message ? last.message : last));
  };
}

// Two endpoints must agree on hash, timestamp, and block number.
export async function confirmHeaderOnTwo(originalFetch, urlA, urlB, blockNumber, hooks) {
  const [a, b] = await Promise.all([
    readHeaderFromRpc(originalFetch, urlA, blockNumber, hooks),
    readHeaderFromRpc(originalFetch, urlB, blockNumber, hooks)
  ]);
  if (a.hash !== b.hash || a.timestamp !== b.timestamp || a.number !== b.number) {
    throw new Error("header mismatch " + endpointHost(urlA) + " vs " + endpointHost(urlB));
  }
  return a;
}

// index.mjs calls main() while the module is still evaluating, and main waits
// on eth_chainId. This runs as soon as that import returns, before eth_chainId
// resolves and before any firstBlockAfter. Installing any earlier would mean
// changing index.mjs so main does not start itself.
export function installBnbBoundaryResolver(indexMod, originalFetch, rpcs) {
  const fetchHeader = rotatingHeaderFetch(originalFetch, rpcs);
  indexMod.setBoundaryResolver(async (ts, lo, hi) => {
    const started = Date.now();
    let calls = 0;
    const block = await resolveBnbBoundary(ts, lo, hi, async (n) => {
      calls += 1;
      return fetchHeader(n);
    });
    console.log("bnb boundary", block, "target", ts, "range", lo + "-" + hi, "headers", calls, "ms", Date.now() - started);
    return block;
  });
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  if (process.env.V3_STATS_NETWORK && process.env.V3_STATS_NETWORK !== "bnb") {
    console.error("index-bnb.mjs indexes BNB Chain only");
    process.exit(1);
  }
  process.env.V3_STATS_NETWORK = "bnb";
  if (!process.env.V3_STATS_RPCS || !process.env.V3_STATS_RPCS.trim()) {
    process.env.V3_STATS_RPCS = BNB_STATS_RPCS.join(",");
  }
  if (!process.env.V3_STATS_STEP) process.env.V3_STATS_STEP = BNB_STATS_STEP;
  if (!process.env.V3_STATS_LOG_RANGE) process.env.V3_STATS_LOG_RANGE = BNB_STATS_LOG_RANGE;
  const rpcs = rpcList(process.env.V3_STATS_RPCS);
  const hosts = rpcs.map((item) => endpointHost(item));
  console.log("bnb stats endpoints: " + hosts.join(", ") + "; step " + process.env.V3_STATS_STEP + "; log range " + process.env.V3_STATS_LOG_RANGE);
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (url, options) => bnbFetch(originalFetch, url, options);
  process.argv[1] = fileURLToPath(new URL("./index.mjs", import.meta.url));
  const indexMod = await import("./index.mjs");
  installBnbBoundaryResolver(indexMod, originalFetch, rpcs);
}
