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

export async function bnbFetch(originalFetch, url, options, fallbacks = BNB_HEADER_FALLBACKS) {
  const res = await originalFetch(url, options);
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
  for (const fallback of headerFallbackOrder(url, fallbacks)) {
    let altText = "";
    try {
      const alt = await originalFetch(fallback, options);
      altText = await alt.text();
    } catch {
      continue;
    }
    let altJson;
    try { altJson = JSON.parse(altText); }
    catch { continue; }
    if (!altJson || altJson.error || !altJson.result || !altJson.result.hash) continue;
    reportHeader("bnb header missing at " + asked + "; used " + endpointHost(fallback));
    return Response.json({ jsonrpc: "2.0", id: json.id ?? altJson.id ?? 1, result: altJson.result });
  }
  reportHeader("bnb header unavailable at " + asked);
  return Response.json(replacement, { status: res.status || 200 });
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
  const hosts = process.env.V3_STATS_RPCS.split(",").map((item) => endpointHost(item.trim())).filter(Boolean);
  console.log("bnb stats endpoints: " + hosts.join(", ") + "; step " + process.env.V3_STATS_STEP + "; log range " + process.env.V3_STATS_LOG_RANGE);
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (url, options) => bnbFetch(originalFetch, url, options);
  process.argv[1] = fileURLToPath(new URL("./index.mjs", import.meta.url));
  await import("./index.mjs");
}
