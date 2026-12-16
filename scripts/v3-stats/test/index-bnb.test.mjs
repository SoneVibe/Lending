import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { BNB_HEADER_FALLBACKS, BNB_STATS_LOG_RANGE, BNB_STATS_RPCS, BNB_STATS_STEP, bnbFetch, bnbHeaderBody, headerFallbackOrder } from "../index-bnb.mjs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const root = fileURLToPath(new URL("../../..", import.meta.url));

test("a missing block header is read from the next endpoint", async () => {
  assert.equal(bnbHeaderBody("eth_getLogs", { result: null }), null);
  assert.equal(bnbHeaderBody("eth_getBlockByNumber", { result: { hash: "0xabc" } }), null);
  const replaced = bnbHeaderBody("eth_getBlockByNumber", { jsonrpc: "2.0", id: 4, result: null });
  assert.equal(replaced.id, 4);
  assert.equal(replaced.error.code, -32000);
  assert.ok(BNB_HEADER_FALLBACKS.includes("https://bsc-dataseed.binance.org"));
  assert.equal(BNB_HEADER_FALLBACKS.includes("https://bsc.rpc.sentio.xyz"), false);
  assert.equal(headerFallbackOrder("https://bsc.api.pocket.network")[0], "https://bsc-dataseed.binance.org");
  assert.equal(headerFallbackOrder("https://bsc.mytokenpocket.vip")[0], "https://bsc-dataseed1.defibit.io");
  assert.equal(headerFallbackOrder("https://bsc-dataseed.binance.org").includes("https://bsc-dataseed.binance.org"), false);

  const headerCall = JSON.stringify({ jsonrpc: "2.0", id: 4, method: "eth_getBlockByNumber", params: ["0x1", false] });
  const calls = [];
  const filled = await bnbFetch(async (url, options) => {
    calls.push(url);
    assert.equal(options.signal, "keep-me");
    if (String(url).includes("pocket.network")) return Response.json({ jsonrpc: "2.0", id: 4, result: null });
    return Response.json({ jsonrpc: "2.0", id: 9, result: { hash: "0xabc", number: "0x1" } });
  }, "https://bsc.api.pocket.network", { body: headerCall, signal: "keep-me" }, ["https://bsc-dataseed.binance.org"]);
  const filledJson = await filled.json();
  assert.equal(filledJson.id, 4);
  assert.equal(filledJson.result.hash, "0xabc");
  assert.deepEqual(calls, ["https://bsc.api.pocket.network", "https://bsc-dataseed.binance.org"]);

  const missing = await bnbFetch(
    async () => Response.json({ jsonrpc: "2.0", id: 4, result: null }),
    "https://bsc.api.pocket.network",
    { body: headerCall },
    ["https://bsc-dataseed.binance.org"]
  );
  const missingJson = await missing.json();
  assert.equal(missingJson.result, undefined);
  assert.match(missingJson.error.message, /unavailable/);

  let forwarded = null;
  const kept = await bnbFetch(async (_url, options) => {
    forwarded = options.body;
    return Response.json({ jsonrpc: "2.0", id: 4, result: { hash: "0xabc" } });
  }, "https://bsc-dataseed.binance.org", { body: headerCall, signal: "keep-me" }, ["https://bsc-dataseed1.defibit.io"]);
  assert.equal(forwarded, headerCall);
  assert.equal((await kept.json()).result.hash, "0xabc");

  const logsCall = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [{ address: "0x60fD05b76425779c134EF7e2A9A8695D957a102e" }] });
  const logs = await bnbFetch(
    async () => Response.json({ jsonrpc: "2.0", id: 1, result: [{ logIndex: "0x1" }] }),
    "https://bsc.mytokenpocket.vip",
    { body: logsCall },
    []
  );
  assert.equal((await logs.json()).result.length, 1);
});

test("the BNB fallback list is the pair that served historical logs, plus header endpoints", () => {
  assert.equal(BNB_STATS_STEP, "100000");
  assert.equal(BNB_STATS_LOG_RANGE, "5000");
  assert.ok(BNB_STATS_RPCS.includes("https://bsc.api.pocket.network"));
  assert.ok(BNB_STATS_RPCS.includes("https://bsc.mytokenpocket.vip"));
  assert.ok(BNB_STATS_RPCS.includes("https://bsc-rpc.publicnode.com"));
  assert.ok(BNB_STATS_RPCS.includes("https://bsc-dataseed.binance.org"));
  assert.equal(BNB_STATS_RPCS.includes("https://bsc.rpc.sentio.xyz"), false);
  assert.equal(new Set(BNB_STATS_RPCS).size, BNB_STATS_RPCS.length);
});

test("the BNB workflow is the only stats workflow that runs the BNB entrypoint", () => {
  const indexer = readFileSync(new URL("../index.mjs", import.meta.url), "utf8");
  assert.equal(indexer.includes("index-bnb"), false);
  assert.equal(indexer.includes("bnbFetch"), false);
  const bnb = readFileSync(join(root, ".github/workflows/v3-stats.yml"), "utf8");
  assert.match(bnb, /run: node index-bnb\.mjs/);
  assert.match(bnb, /V3_STATS_STEP: "100000"/);
  assert.equal(bnb.includes("index-polkadot-hub"), false);
  for (const name of ["v3-stats-base.yml", "v3-stats-soneium.yml", "v3-stats-astar.yml", "v3-stats-polkadot-hub.yml"]) {
    const text = readFileSync(join(root, ".github/workflows", name), "utf8");
    assert.equal(text.includes("index-bnb"), false);
  }
});

test("the BNB entrypoint refuses the other networks", () => {
  const run = spawnSync(process.execPath, ["index-bnb.mjs"], {
    cwd,
    env: { ...process.env, V3_STATS_NETWORK: "base" },
    encoding: "utf8",
    timeout: 15000
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /BNB Chain only/);
});
