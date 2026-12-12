// Polkadot Hub stats entrypoint.
//
// .github/workflows/v3-stats-polkadot-hub.yml runs this file. BNB Chain, Base,
// Soneium, and Astar keep running scripts/v3-stats/index.mjs, which this file
// does not modify. Blockscout (blockscout.polkadot.io/api/eth-rpc) rejects an
// eth_getLogs address array with "invalid address", including a one-element
// array. A single address string succeeds. eth-rpc.polkadot.io accepts both.
// A chunk is kept only when both endpoints return the same logs, so every
// address list is rewritten into one string-address request per pool before
// it is sent. Factory and WDOT filters are already one string and pass through.

import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

// null: send the body unchanged. An array: one JSON-RPC body per pool address.
export function polkadotHubLogRequests(body) {
  const filter = body && body.method === "eth_getLogs" && Array.isArray(body.params) ? body.params[0] : null;
  if (!filter || !Array.isArray(filter.address)) return null;
  return filter.address.map((address) => {
    if (typeof address !== "string" || !ADDRESS.test(address)) {
      throw new Error("Polkadot Hub eth_getLogs address must be one 20-byte hex string");
    }
    return { ...body, params: [{ ...filter, address }, ...body.params.slice(1)] };
  });
}

export async function polkadotHubFetch(originalFetch, url, options) {
  let parsed = null;
  if (options && typeof options.body === "string") {
    try { parsed = JSON.parse(options.body); }
    catch { parsed = null; }
  }
  const requests = parsed ? polkadotHubLogRequests(parsed) : null;
  if (!requests) return originalFetch(url, options);
  if (requests.length === 0) {
    return Response.json({ jsonrpc: "2.0", id: parsed.id ?? 1, result: [] });
  }
  const filter = parsed.params[0];
  console.log("polkadot-hub getLogs " + filter.fromBlock + "-" + filter.toBlock + " split " + requests.length + " address" + (requests.length === 1 ? "" : "es") + " into single-address calls");
  const parts = await Promise.all(requests.map(async (next) => {
    const res = await originalFetch(url, { ...options, body: JSON.stringify(next) });
    const text = await res.text();
    return { res, text };
  }));
  const logs = [];
  for (const part of parts) {
    let json;
    try { json = JSON.parse(part.text); }
    catch { return new Response(part.text, { status: part.res.status }); }
    if (!part.res.ok || !json || json.error || !Array.isArray(json.result)) {
      return new Response(part.text, { status: part.res.status, headers: { "content-type": "application/json" } });
    }
    logs.push(...json.result);
  }
  return Response.json({ jsonrpc: "2.0", id: parsed.id ?? 1, result: logs });
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  if (process.env.V3_STATS_NETWORK && process.env.V3_STATS_NETWORK !== "polkadot-hub") {
    console.error("index-polkadot-hub.mjs indexes Polkadot Hub only");
    process.exit(1);
  }
  process.env.V3_STATS_NETWORK = "polkadot-hub";
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (url, options) => polkadotHubFetch(originalFetch, url, options);
  // index.mjs runs main() only when it is the process entry. Point argv at it
  // after the fetch rewrite is installed, then load the shared indexer as-is.
  process.argv[1] = fileURLToPath(new URL("./index.mjs", import.meta.url));
  await import("./index.mjs");
}
