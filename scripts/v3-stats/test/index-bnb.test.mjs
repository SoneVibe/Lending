import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { NETWORKS } from "../network.mjs";
import {
  BNB_DEPLOY_BLOCK, BNB_HEADER_FALLBACKS, BNB_STATS_LOG_RANGE, BNB_STATS_RPCS, BNB_STATS_STEP, FALLBACK_BLOCK_TIME_SEC,
  HEADER_TIMEOUT_MS, MAX_FALSE_RANGE_ATTEMPTS, MAX_POCKET_LOG_ATTEMPTS, MAX_TOTAL_BACKOFF_MS, POCKET_FALSE_RANGE_LIMIT,
  MAX_STATE_ATTEMPTS, POCKET_LOG_ADDRESSES, POCKET_LOG_CONCURRENCY, POCKET_LOG_RANGE, POCKET_LOG_UNAVAILABLE, POCKET_MAX_SPAN, REQUEST_PACE_MS,
  bnbFetch, bnbHeaderBody, confirmHeaderOnTwo, getLogsBlockSpan, headerFallbackOrder, headerNumberMatches,
  isFalsePocketRangeError, isMissingHistoricalState, isPocketLogEndpoint, isRetryablePocketLogError, isRetryableStatus, isRetryableThrown,
  measuredBlockTime, parseRetryAfter, readHeaderFromRpc, requestedBlock, resetBnbRequestPace, resetBnbRetryBudget,
  resolveBnbBoundary, retryDelayMs, rotatingHeaderFetch, splitPocketLogFilter
} from "../index-bnb.mjs";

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
  assert.equal(BNB_STATS_STEP, "50000");
  assert.equal(BNB_STATS_LOG_RANGE, "1000");
  assert.equal(POCKET_LOG_RANGE, 500);
  assert.equal(POCKET_MAX_SPAN, 5000);
  assert.equal(MAX_STATE_ATTEMPTS, 6);
  assert.equal(isMissingHistoricalState(JSON.stringify({ error: { message: "missing trie node" } })), true);
  assert.equal(isMissingHistoricalState(JSON.stringify({ error: { message: "historical state abc is not available" } })), true);
  assert.equal(isMissingHistoricalState(JSON.stringify({ result: "0x1" })), false);
  assert.equal(POCKET_LOG_ADDRESSES, 10);
  assert.equal(POCKET_LOG_CONCURRENCY, 4);
  assert.equal(MAX_POCKET_LOG_ATTEMPTS, 5);
  assert.equal(isPocketLogEndpoint("https://bsc.api.pocket.network"), true);
  assert.equal(isPocketLogEndpoint("https://bsc.mytokenpocket.vip"), false);
  assert.ok(BNB_STATS_RPCS.includes("https://bsc.api.pocket.network"));
  assert.ok(BNB_STATS_RPCS.includes("https://bsc.mytokenpocket.vip"));
  assert.ok(BNB_STATS_RPCS.includes("https://bsc-rpc.publicnode.com"));
  assert.ok(BNB_STATS_RPCS.includes("https://bsc-dataseed.binance.org"));
  assert.equal(BNB_STATS_RPCS.includes("https://bsc.rpc.sentio.xyz"), false);
  assert.equal(BNB_STATS_RPCS.includes("https://public-bsc.nownodes.io"), false);
  assert.equal(new Set(BNB_STATS_RPCS).size, BNB_STATS_RPCS.length);
});

test("the BNB workflow is the only stats workflow that runs the BNB entrypoint", () => {
  const indexer = readFileSync(new URL("../index.mjs", import.meta.url), "utf8");
  assert.equal(indexer.includes("index-bnb"), false);
  assert.equal(indexer.includes("bnbFetch"), false);
  assert.match(indexer, /export function setBoundaryResolver/);
  assert.match(indexer, /while \(lo < hi\)/);
  const bnb = readFileSync(join(root, ".github/workflows/v3-stats.yml"), "utf8");
  assert.match(bnb, /run: node index-bnb\.mjs/);
  assert.match(bnb, /V3_STATS_STEP: "50000"/);
  assert.match(bnb, /timeout-minutes: 30/);
  const entry = readFileSync(new URL("../index-bnb.mjs", import.meta.url), "utf8");
  assert.match(entry, /BNB_STATS_STEP_ONCE/);
  assert.match(entry, /BACKFILL/);
  assert.equal(bnb.includes("index-polkadot-hub"), false);
  for (const name of ["v3-stats-base.yml", "v3-stats-soneium.yml", "v3-stats-astar.yml", "v3-stats-polkadot-hub.yml"]) {
    const text = readFileSync(join(root, ".github/workflows", name), "utf8");
    assert.equal(text.includes("index-bnb"), false);
  }
});

test("the BNB entrypoint refuses the other networks", () => {
  const run = spawnSync(process.execPath, ["index-bnb.mjs"], {
    cwd,
    env: { ...process.env, V3_STATS_NETWORK: "base", BNB_STATS_STEP_ONCE: "1" },
    encoding: "utf8",
    timeout: 15000
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /BNB Chain only/);
});

test("block time uses the tip sample and 0.45s only as a fallback", () => {
  assert.equal(BNB_DEPLOY_BLOCK, NETWORKS.bnb.deployBlock);
  assert.equal(FALLBACK_BLOCK_TIME_SEC, 0.45);
  assert.equal(measuredBlockTime({ timestamp: 1450 }, { timestamp: 1000 }, 5000, 4000), 0.45);
  assert.equal(measuredBlockTime({ timestamp: 1000 }, { timestamp: 1000 }, 5000, 4000), 0.45);
  assert.equal(measuredBlockTime({ timestamp: 900 }, { timestamp: 1000 }, 5000, 4000), 0.45);
  assert.equal(measuredBlockTime({ timestamp: 20000 }, { timestamp: 1000 }, 5000, 4000), 0.45);
  assert.equal(measuredBlockTime({ timestamp: 4000 }, { timestamp: 1000 }, 5000, 4000), 3);
});

function bruteForceBoundary(ts, lo, hi, timeAt) {
  for (let n = lo; n <= hi; n++) {
    if (timeAt(n) >= ts) return n;
  }
  return null;
}

function headerFor(timeAt) {
  return async (n) => ({ number: n, timestamp: timeAt(n), hash: "0x" + n.toString(16).padStart(64, "0") });
}

test("boundary search matches a full scan, including equal timestamps and the deploy block", async () => {
  const lo = BNB_DEPLOY_BLOCK;
  const hi = lo + 2500;
  const gaps = [1, 0, 2, 5, 1, 3, 0, 4];
  const times = new Map();
  let clock = 8_000_000;
  for (let n = lo; n <= hi; n++) {
    times.set(n, clock);
    clock += gaps[(n - lo) % gaps.length];
  }
  const timeAt = (n) => {
    if (n < lo) throw new Error("fetched " + n);
    return times.get(n);
  };
  const targets = [times.get(lo) - 25, times.get(lo), times.get(lo + 400), times.get(lo + 401), times.get(hi)];
  for (const ts of targets) {
    let calls = 0;
    const block = await resolveBnbBoundary(ts, lo, hi, async (n) => {
      calls += 1;
      return headerFor(timeAt)(n);
    });
    assert.equal(block, bruteForceBoundary(ts, lo, hi, timeAt), "ts " + ts);
    assert.equal(timeAt(block) >= ts, true);
    if (block > BNB_DEPLOY_BLOCK) assert.equal(timeAt(block - 1) < ts, true);
    else assert.equal(block, BNB_DEPLOY_BLOCK);
    assert.ok(calls <= 64, calls);
  }
  let sawDeployPredecessor = false;
  await resolveBnbBoundary(times.get(lo) - 1, lo, hi, async (n) => {
    if (n < lo) sawDeployPredecessor = true;
    return headerFor(timeAt)(n);
  });
  assert.equal(sawDeployPredecessor, false);
});

test("both windows stay under 40 header calls when block time varies", async () => {
  const hi = BNB_DEPLOY_BLOCK + 5_000_000;
  const gaps = [1, 0, 2];
  const timeAt = (n) => {
    const steps = n - BNB_DEPLOY_BLOCK;
    return 1_700_000_000 + Math.floor(steps / 3) * 3 + [0, 1, 1][steps % 3];
  };
  let calls = 0;
  const fetchHeader = async (n) => {
    calls += 1;
    return headerFor(timeAt)(n);
  };
  for (const seconds of [86400, 7 * 86400]) {
    const span = seconds === 86400 ? 400_000 : 4_000_000;
    const lo = Math.max(BNB_DEPLOY_BLOCK, hi - span);
    const ts = timeAt(hi) - seconds;
    const block = await resolveBnbBoundary(ts, lo, hi, fetchHeader);
    const expected = bruteForceBoundary(ts, Math.max(lo, block - 5), Math.min(hi, block + 5), timeAt);
    assert.equal(block, expected);
    assert.equal(timeAt(block) >= ts, true);
    assert.equal(timeAt(block - 1) < ts, true);
  }
  assert.ok(calls < 40, "header calls " + calls);
});

test("a distorted block time still resolves to the scanned block", async () => {
  const lo = BNB_DEPLOY_BLOCK + 20_000;
  const hi = lo + 60_000;
  const bend = hi - 1500;
  const timeAt = (n) => {
    if (n <= bend) return 1_600_000_000 + (n - lo);
    return 1_600_000_000 + (bend - lo) + Math.floor((n - bend) * 0.45);
  };
  const ts = timeAt(hi) - 30_000;
  let calls = 0;
  const block = await resolveBnbBoundary(ts, lo, hi, async (n) => {
    calls += 1;
    return headerFor(timeAt)(n);
  });
  assert.equal(block, bruteForceBoundary(ts, lo, hi, timeAt));
  assert.ok(calls <= 64, calls);
});

test("429 and timeouts are retried with backoff, then fail closed", async () => {
  resetBnbRetryBudget();
  assert.equal(isRetryableStatus(429, ""), true);
  assert.equal(isRetryableStatus(503, ""), true);
  assert.equal(isRetryableStatus(200, JSON.stringify({ error: { message: "Too many requests" } })), true);
  assert.equal(isRetryableStatus(200, JSON.stringify({ result: "too many requests in a log" })), false);
  assert.equal(isRetryableThrown(Object.assign(new Error("The operation was aborted"), { name: "AbortError" })), true);
  assert.equal(parseRetryAfter("2"), 2000);
  assert.equal(retryDelayMs(1, "0", () => 0), 0);
  assert.equal(retryDelayMs(1, null, () => 0), 250);
  assert.equal(retryDelayMs(3, null, () => 0), 1000);
  assert.equal(retryDelayMs(1, "30", () => 0), 10000);

  const headerCall = JSON.stringify({ jsonrpc: "2.0", id: 4, method: "eth_getBlockByNumber", params: ["0x10", false] });
  const delays = [];
  let attempts = 0;
  const recovered = await bnbFetch(async () => {
    attempts += 1;
    if (attempts < 3) {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 4, error: { code: -32005, message: "too many requests" } }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "0" }
      });
    }
    return Response.json({ jsonrpc: "2.0", id: 4, result: { hash: "0xabc", number: "0x10", timestamp: "0x20" } });
  }, "https://bsc.api.pocket.network", { body: headerCall }, [], {
    sleep: async (ms) => { delays.push(ms); },
    random: () => 0,
    budget: { remainingMs: 90_000 }
  });
  assert.equal((await recovered.json()).result.hash, "0xabc");
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [0, 0]);

  let timeouts = 0;
  const afterTimeout = await bnbFetch(async () => {
    timeouts += 1;
    if (timeouts < 3) throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    return Response.json({ jsonrpc: "2.0", id: 1, result: [] });
  }, "https://bsc.api.pocket.network", {
    body: JSON.stringify({ method: "eth_getLogs", params: [{}] })
  }, [], {
    sleep: async () => {},
    random: () => 0,
    budget: { remainingMs: 90_000 },
    maxAttempts: 3
  });
  assert.equal((await afterTimeout.json()).result.length, 0);
  assert.equal(timeouts, 3);

  let denied = 0;
  await assert.rejects(() => bnbFetch(async () => {
    denied += 1;
    return new Response("busy", { status: 503, headers: { "content-type": "text/plain" } });
  }, "https://bsc.api.pocket.network", {
    body: JSON.stringify({ method: "eth_blockNumber", params: [] })
  }, [], {
    sleep: async () => {},
    random: () => 0,
    budget: { remainingMs: 0 },
    maxAttempts: 4
  }), /budget exhausted/);
  assert.equal(denied, 1);
});

test("a fallback header is kept only when its block number matches", async () => {
  const headerCall = JSON.stringify({ jsonrpc: "2.0", id: 4, method: "eth_getBlockByNumber", params: ["0x1", false] });
  assert.equal(requestedBlock({ body: headerCall }), 1n);
  assert.equal(headerNumberMatches(1n, { number: "0x1" }), true);
  assert.equal(headerNumberMatches(1n, { number: "0x2" }), false);
  const calls = [];
  const filled = await bnbFetch(async (url) => {
    calls.push(String(url));
    if (String(url).includes("pocket")) return Response.json({ jsonrpc: "2.0", id: 4, result: null });
    if (String(url).includes("defibit")) return Response.json({ jsonrpc: "2.0", id: 4, result: { hash: "0xbad", number: "0x2" } });
    return Response.json({ jsonrpc: "2.0", id: 4, result: { hash: "0xabc", number: "0x1" } });
  }, "https://bsc.api.pocket.network", { body: headerCall }, [
    "https://bsc-dataseed1.defibit.io",
    "https://bsc-dataseed.binance.org"
  ], { sleep: async () => {}, random: () => 0, budget: { remainingMs: 90_000 } });
  assert.equal((await filled.json()).result.hash, "0xabc");
  assert.deepEqual(calls, [
    "https://bsc.api.pocket.network",
    "https://bsc-dataseed1.defibit.io",
    "https://bsc-dataseed.binance.org"
  ]);

  const missed = await bnbFetch(async (url) => {
    if (String(url).includes("pocket")) return Response.json({ jsonrpc: "2.0", id: 4, result: null });
    return Response.json({ jsonrpc: "2.0", id: 4, result: { hash: "0xbad", number: "0x9" } });
  }, "https://bsc.api.pocket.network", { body: headerCall }, ["https://bsc-dataseed.binance.org"], {
    sleep: async () => {}, random: () => 0, budget: { remainingMs: 90_000 }
  });
  const missedJson = await missed.json();
  assert.equal(missedJson.result, undefined);
  assert.match(missedJson.error.message, /unavailable/);
});

test("one RPC serves search headers, and two RPCs that disagree fail closed", async () => {
  const hooks = { sleep: async () => {}, random: () => 0, budget: { remainingMs: 90_000 }, maxAttempts: 2 };
  const seen = [];
  const fetchHeader = rotatingHeaderFetch(async (url) => {
    seen.push(String(url));
    if (String(url).includes("rate-limited")) {
      return new Response(JSON.stringify({ error: { message: "too many requests" } }), {
        status: 429,
        headers: { "retry-after": "0", "content-type": "application/json" }
      });
    }
    if (String(url).includes("wrong-number")) {
      return Response.json({ result: { hash: "0x" + "11".repeat(32), number: "0x99", timestamp: "0x5" } });
    }
    return Response.json({ result: { hash: "0x" + "ab".repeat(32), number: "0x5", timestamp: "0x10" } });
  }, ["https://rate-limited.example", "https://wrong-number.example", "https://ok.example"], hooks);
  const header = await fetchHeader(5);
  assert.equal(header.number, 5);
  assert.equal(header.timestamp, 16);
  assert.equal(seen.includes("https://ok.example"), true);
  const again = [];
  const sticky = rotatingHeaderFetch(async (url) => {
    again.push(String(url));
    return Response.json({ result: { hash: "0x" + "cd".repeat(32), number: "0x6", timestamp: "0x11" } });
  }, ["https://first.example", "https://second.example"], hooks);
  await sticky(6);
  await sticky(6);
  assert.deepEqual(again, ["https://first.example", "https://first.example"]);

  await assert.rejects(() => confirmHeaderOnTwo(async (url) => {
    const hash = String(url).includes("rpc-b") ? "0x" + "b".repeat(64) : "0x" + "a".repeat(64);
    return Response.json({ result: { hash, number: "0x10", timestamp: "0x64" } });
  }, "https://rpc-a.test", "https://rpc-b.test", 16, hooks), /mismatch/);
  await assert.rejects(() => confirmHeaderOnTwo(async (url) => {
    const timestamp = String(url).includes("rpc-b") ? "0x65" : "0x64";
    return Response.json({ result: { hash: "0x" + "a".repeat(64), number: "0x10", timestamp } });
  }, "https://rpc-a.test", "https://rpc-b.test", 16, hooks), /mismatch/);
});

test("without a resolver index.mjs keeps its binary search and rejects disagreeing headers", () => {
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `
    const lo = 137120115 + 1000;
    const hi = lo + 8000;
    const target = 2_000_000 + 3000;
    const timeAt = (n) => 2_000_000 + (n - lo);
    const seen = [];
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      if (body.method === "eth_blockNumber") {
        return Response.json({ jsonrpc: "2.0", id: 1, result: "0x" + hi.toString(16) });
      }
      if (body.method !== "eth_getBlockByNumber") throw new Error(body.method);
      const n = Number(BigInt(body.params[0]));
      seen.push(n);
      return Response.json({ jsonrpc: "2.0", id: 1, result: {
        number: body.params[0],
        timestamp: "0x" + timeAt(n).toString(16),
        hash: "0x" + n.toString(16).padStart(64, "0")
      }});
    };
    const { firstBlockAfter, setBoundaryResolver, confirmedHeader } = await import("./index.mjs");
    setBoundaryResolver(null);
    let low = lo;
    let high = hi;
    const expected = [];
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      expected.push(mid);
      if (timeAt(mid) >= target) high = mid;
      else low = mid + 1;
    }
    const block = await firstBlockAfter(target, lo, hi);
    if (block !== high) throw new Error("block " + block + " != " + high);
    const prefix = seen.slice(0, expected.length);
    if (prefix.join(",") !== expected.join(",")) {
      throw new Error("probes " + prefix.join(",") + " != " + expected.join(","));
    }
    setBoundaryResolver(async () => lo - 5);
    let rejected = false;
    try { await firstBlockAfter(target, lo, hi); }
    catch (err) { rejected = /out of range/.test(String(err && err.message)); }
    if (!rejected) throw new Error("out of range was accepted");
    setBoundaryResolver(null);
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      if (body.method === "eth_blockNumber") {
        return Response.json({ jsonrpc: "2.0", id: 1, result: "0xffffff" });
      }
      if (body.method !== "eth_getBlockByNumber") throw new Error(body.method);
      const hash = String(url).includes("rpc-b") ? "0x" + "b".repeat(64) : "0x" + "a".repeat(64);
      return Response.json({ jsonrpc: "2.0", id: 1, result: {
        number: body.params[0], timestamp: "0x10", hash
      }});
    };
    let mismatch = false;
    try { await confirmedHeader(lo + 10); }
    catch (err) { mismatch = /header not confirmed/.test(String(err && err.message)); }
    if (!mismatch) throw new Error("disagreement was accepted");
    console.log("ok");
  `], {
    cwd,
    env: { ...process.env, V3_STATS_NETWORK: "bnb", V3_STATS_RPCS: "https://rpc-a.test,https://rpc-b.test" },
    encoding: "utf8",
    timeout: 20000
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /ok/);
});

test("a header read carries a 25s abort signal", async () => {
  assert.equal(HEADER_TIMEOUT_MS, 25000);
  let signal = null;
  const header = await readHeaderFromRpc(async (_url, options) => {
    signal = options.signal;
    return Response.json({ result: { hash: "0x" + "ab".repeat(32), number: "0x5", timestamp: "0x10" } });
  }, "https://ok.example", 5, { sleep: async () => {}, random: () => 0, budget: { remainingMs: 90_000 } });
  assert.equal(signal instanceof AbortSignal, true);
  assert.equal(signal.aborted, false);
  assert.equal(header.timestamp, 16);
});

test("one lying endpoint cannot publish an early boundary", () => {
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `
    const deploy = 137120115;
    const hi = deploy + 500_000;
    const lo = hi - 400_000;
    const lieSeconds = 7200;
    const timeAt = (n) => 1_700_000_000 + Math.floor((n - deploy) * 45 / 100);
    const target = timeAt(hi) - 86400;
    const brute = (ts) => {
      let low = lo;
      let high = hi;
      if (timeAt(lo) >= ts) return lo;
      while (low + 1 < high) {
        const mid = Math.floor((low + high) / 2);
        if (timeAt(mid) >= ts) high = mid;
        else low = mid;
      }
      return high;
    };
    const right = brute(target);
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      if (body.method === "eth_blockNumber") {
        return Response.json({ jsonrpc: "2.0", id: 1, result: "0x" + hi.toString(16) });
      }
      if (body.method !== "eth_getBlockByNumber") throw new Error(body.method);
      const n = Number(BigInt(body.params[0]));
      const ts = timeAt(n) + (String(url).includes("liar") ? lieSeconds : 0);
      return Response.json({ jsonrpc: "2.0", id: 1, result: {
        number: body.params[0],
        timestamp: "0x" + ts.toString(16),
        hash: "0x" + n.toString(16).padStart(64, "0")
      }});
    };
    const { firstBlockAfter, setBoundaryResolver } = await import("./index.mjs");
    const { resolveBnbBoundary, rotatingHeaderFetch } = await import("./index-bnb.mjs");
    const lied = await resolveBnbBoundary(target, lo, hi, async (n) => ({
      number: n, timestamp: timeAt(n) + lieSeconds, hash: "0x" + n.toString(16).padStart(64, "0")
    }));
    if (!(right - lied >= 15990 && right - lied <= 16010)) {
      throw new Error("lie moved the search by " + (right - lied) + " blocks, not ~16000");
    }
    setBoundaryResolver((ts, a, b) => resolveBnbBoundary(ts, a, b, rotatingHeaderFetch(globalThis.fetch, [
      "https://liar.test", "https://honest.test"
    ])));
    let rejected = false;
    try { await firstBlockAfter(target, lo, hi); }
    catch (err) { rejected = /header not confirmed/.test(String(err && err.message)); }
    if (!rejected) throw new Error("lying endpoint was accepted");
    console.log("ok", right, lied);
  `], {
    cwd,
    env: {
      ...process.env,
      V3_STATS_NETWORK: "bnb",
      V3_STATS_RPCS: "https://liar.test,https://honest.test"
    },
    encoding: "utf8",
    timeout: 20000
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /ok/);
});

function logsCall(from, to) {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_getLogs",
    params: [{ address: "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0", fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16) }]
  });
}

const FALSE_RANGE = { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "invalid argument 0: block range exceeds maximum 500" } };
const REAL_RANGE = { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "exceed maximum block range 5000" } };

test("the shared BNB retry budget is large enough for a catch-up after 429 backoff", () => {
  assert.equal(POCKET_FALSE_RANGE_LIMIT, 500);
  assert.equal(MAX_FALSE_RANGE_ATTEMPTS, 5);
  assert.equal(REQUEST_PACE_MS, 100);
  assert.equal(MAX_TOTAL_BACKOFF_MS, 480_000);
  assert.ok(MAX_TOTAL_BACKOFF_MS > 90_000);
});

test("a false Pocket 500-block error is recognized only when the span exceeds 500", () => {
  assert.equal(getLogsBlockSpan({ body: logsCall(1, 5000) }), 5000);
  assert.equal(getLogsBlockSpan({ body: logsCall(10, 10) }), 1);
  assert.equal(getLogsBlockSpan({ body: logsCall(20, 10) }), null);
  assert.equal(getLogsBlockSpan({ body: JSON.stringify({ method: "eth_getBlockByNumber", params: ["0x1", false] }) }), null);
  assert.equal(getLogsBlockSpan({ body: JSON.stringify({ method: "eth_getLogs", params: [{ fromBlock: "latest", toBlock: "0x10" }] }) }), null);
  assert.equal(getLogsBlockSpan({}), null);

  const message = JSON.stringify(FALSE_RANGE);
  assert.equal(isFalsePocketRangeError(message, 5000), true);
  assert.equal(isFalsePocketRangeError(message, 2500), true);
  assert.equal(isFalsePocketRangeError(message, 625), true);
  assert.equal(isFalsePocketRangeError(message, 501), true);
  assert.equal(isFalsePocketRangeError(message, 500), false);
  assert.equal(isFalsePocketRangeError(message, 312), false);
  assert.equal(isFalsePocketRangeError(message, 50), false);
  assert.equal(isFalsePocketRangeError(JSON.stringify(REAL_RANGE), 20000), false);
  assert.equal(isFalsePocketRangeError(JSON.stringify(REAL_RANGE), 10000), false);
  assert.equal(isFalsePocketRangeError(JSON.stringify({ error: { message: "block range exceeds maximum 5000" } }), 5000), false);
  assert.equal(isFalsePocketRangeError("not json but block range exceeds maximum 500", 5000), true);
  assert.equal(isFalsePocketRangeError(JSON.stringify({ result: [] }), 5000), false);
});

test("bnbFetch retries a false 500-block error on a wide span and then returns the logs", async () => {
  resetBnbRetryBudget();
  const delays = [];
  let attempts = 0;
  const recovered = await bnbFetch(async () => {
    attempts += 1;
    if (attempts < 3) return Response.json(FALSE_RANGE);
    return Response.json({ jsonrpc: "2.0", id: 1, result: [{ logIndex: "0x1" }] });
  }, "https://bsc.mytokenpocket.vip", { body: logsCall(141261871, 141266870) }, [], {
    sleep: async (ms) => { delays.push(ms); },
    random: () => 0,
    budget: { remainingMs: 480_000 }
  });
  assert.equal((await recovered.json()).result.length, 1);
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [120, 120]);
});

test("bnbFetch does not retry a 500-block error when the span is 500 or less", async () => {
  let attempts = 0;
  const kept = await bnbFetch(async () => {
    attempts += 1;
    return Response.json(FALSE_RANGE);
  }, "https://bsc.mytokenpocket.vip", { body: logsCall(1, 500) }, [], {
    sleep: async () => { throw new Error("span of 500 must not retry"); },
    budget: { remainingMs: 480_000 }
  });
  assert.equal(attempts, 1);
  assert.match((await kept.json()).error.message, /maximum 500/);

  attempts = 0;
  const small = await bnbFetch(async () => {
    attempts += 1;
    return Response.json(FALSE_RANGE);
  }, "https://bsc.mytokenpocket.vip", { body: logsCall(1, 312) }, [], {
    sleep: async () => { throw new Error("span of 312 must not retry"); },
    budget: { remainingMs: 480_000 }
  });
  assert.equal(attempts, 1);
  assert.match((await small.json()).error.message, /maximum 500/);
});

test("a real 5000-block range error is returned without retrying", async () => {
  let attempts = 0;
  const kept = await bnbFetch(async () => {
    attempts += 1;
    return Response.json(REAL_RANGE);
  }, "https://bsc.mytokenpocket.vip", { body: logsCall(1, 20000) }, [], {
    sleep: async () => { throw new Error("real range error must not retry"); },
    budget: { remainingMs: 480_000 }
  });
  assert.equal(attempts, 1);
  assert.match((await kept.json()).error.message, /maximum block range 5000/);
});

test("a permanent false 500-block error stops after the attempt cap", async () => {
  let attempts = 0;
  const kept = await bnbFetch(async () => {
    attempts += 1;
    return Response.json(FALSE_RANGE);
  }, "https://bsc.mytokenpocket.vip", { body: logsCall(1, 5000) }, [], {
    sleep: async () => {},
    budget: { remainingMs: 480_000 },
    falseRangeAttempts: 4
  });
  assert.equal(attempts, 4);
  assert.match((await kept.json()).error.message, /maximum 500/);
});

test("false-range retries fail closed when the shared budget cannot pay the delay", async () => {
  let attempts = 0;
  await assert.rejects(() => bnbFetch(async () => {
    attempts += 1;
    return Response.json(FALSE_RANGE);
  }, "https://bsc.mytokenpocket.vip", { body: logsCall(1, 2500) }, [], {
    sleep: async () => {},
    budget: { remainingMs: 0 }
  }), /budget exhausted/);
  assert.equal(attempts, 1);
});

const POCKET_NARROW = { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "invalid argument 0: add 'address' or 'topics' to the log filter, or narrow the block range" } };
const SWAP_TOPIC = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";

function swapLogsCall(addresses, from, to) {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 7,
    method: "eth_getLogs",
    params: [{ address: addresses, topics: [SWAP_TOPIC], fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16) }]
  });
}

test("Pocket log filters split into 500-block pages and 10-address groups", () => {
  assert.equal(isRetryablePocketLogError(JSON.stringify(FALSE_RANGE)), true);
  assert.equal(isRetryablePocketLogError(JSON.stringify(POCKET_NARROW)), true);
  assert.equal(isRetryablePocketLogError(JSON.stringify({ error: { message: "invalid argument 0: 'address' filter exceeds the maximum of 10 addresses per request" } })), true);
  assert.equal(isRetryablePocketLogError(JSON.stringify(REAL_RANGE)), false);
  assert.equal(isRetryablePocketLogError(JSON.stringify({ error: { message: "header not found" } })), true);
  assert.equal(isRetryablePocketLogError(""), true);

  const wide = splitPocketLogFilter({
    address: "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0",
    fromBlock: "0x1",
    toBlock: "0x7d0"
  });
  assert.equal(wide.length, 4);
  assert.equal(wide[0].fromBlock, "0x1");
  assert.equal(wide[0].toBlock, "0x1f4");
  assert.equal(wide[3].fromBlock, "0x5dd");
  assert.equal(wide[3].toBlock, "0x7d0");

  const addresses = Array.from({ length: 25 }, (_, i) => "0x" + (i + 1).toString(16).padStart(40, "0"));
  const grouped = splitPocketLogFilter({
    address: addresses,
    topics: [SWAP_TOPIC],
    fromBlock: "0x10",
    toBlock: "0x20"
  });
  assert.equal(grouped.length, 3);
  assert.deepEqual(grouped.map((part) => part.address.length), [10, 10, 5]);
  assert.equal(grouped[0].fromBlock, "0x10");
  assert.equal(grouped[2].toBlock, "0x20");

  const both = splitPocketLogFilter({
    address: addresses,
    topics: [SWAP_TOPIC],
    fromBlock: "0x1",
    toBlock: "0x3e8"
  });
  assert.equal(both.length, 6);
  assert.equal(splitPocketLogFilter({ address: addresses[0], fromBlock: "latest", toBlock: "0x20" }).length, 1);
});

test("bnbFetch splits a Pocket 5000-block Swap query and merges the pages", async () => {
  const addresses = Array.from({ length: 25 }, (_, i) => "0x" + (i + 1).toString(16).padStart(40, "0"));
  const seen = [];
  const merged = await bnbFetch(async (_url, options) => {
    const filter = JSON.parse(options.body).params[0];
    seen.push({
      addresses: filter.address.length,
      from: Number(BigInt(filter.fromBlock)),
      to: Number(BigInt(filter.toBlock))
    });
    return Response.json({
      jsonrpc: "2.0",
      id: 7,
      result: [{ logIndex: "0x" + seen.length.toString(16), blockNumber: filter.fromBlock }]
    });
  }, "https://bsc.api.pocket.network", { body: swapLogsCall(addresses, 1000, 5999) }, [], {
    sleep: async () => {},
    budget: { remainingMs: 480_000 }
  });
  const json = await merged.json();
  assert.equal(json.id, 7);
  assert.equal(json.result.length, 30);
  assert.equal(seen.length, 30);
  assert.equal(seen.every((row) => row.addresses <= 10 && (row.to - row.from + 1) <= 500), true);
  assert.equal(Math.min(...seen.map((row) => row.from)), 1000);
  assert.equal(Math.max(...seen.map((row) => row.to)), 5999);
});

test("bnbFetch does not split TokenPocket log queries", async () => {
  const addresses = Array.from({ length: 25 }, (_, i) => "0x" + (i + 1).toString(16).padStart(40, "0"));
  let calls = 0;
  const kept = await bnbFetch(async (_url, options) => {
    calls += 1;
    const filter = JSON.parse(options.body).params[0];
    assert.equal(filter.address.length, 25);
    assert.equal(getLogsBlockSpan(options), 5000);
    return Response.json({ jsonrpc: "2.0", id: 7, result: [{ logIndex: "0x1" }] });
  }, "https://bsc.mytokenpocket.vip", { body: swapLogsCall(addresses, 1000, 5999) }, [], {
    sleep: async () => { throw new Error("TokenPocket must not retry a successful page"); },
    budget: { remainingMs: 480_000 }
  });
  assert.equal(calls, 1);
  assert.equal((await kept.json()).result.length, 1);
});

test("bnbFetch retries a transient Pocket refusal and then returns the logs", async () => {
  const delays = [];
  let attempts = 0;
  const recovered = await bnbFetch(async () => {
    attempts += 1;
    if (attempts < 3) return Response.json(POCKET_NARROW);
    return Response.json({ jsonrpc: "2.0", id: 1, result: [{ logIndex: "0x2" }] });
  }, "https://bsc.api.pocket.network", { body: logsCall(10, 59) }, [], {
    sleep: async (ms) => { delays.push(ms); },
    budget: { remainingMs: 480_000 }
  });
  assert.equal((await recovered.json()).result[0].logIndex, "0x2");
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [120, 120]);
});

test("a permanent Pocket refusal stops after the attempt cap", async () => {
  let attempts = 0;
  const kept = await bnbFetch(async () => {
    attempts += 1;
    return Response.json(POCKET_NARROW);
  }, "https://bsc.api.pocket.network", { body: logsCall(10, 59) }, [], {
    sleep: async () => {},
    budget: { remainingMs: 480_000 },
    pocketLogAttempts: 4
  });
  assert.equal(attempts, 4);
  assert.equal((await kept.json()).error.message, POCKET_LOG_UNAVAILABLE);
});

test("a failed Pocket page is not merged into a successful log list", async () => {
  const addresses = Array.from({ length: 11 }, (_, i) => "0x" + (i + 1).toString(16).padStart(40, "0"));
  let calls = 0;
  const failed = await bnbFetch(async (_url, options) => {
    calls += 1;
    const filter = JSON.parse(options.body).params[0];
    if (filter.address.length === 1) return Response.json(POCKET_NARROW);
    return Response.json({ jsonrpc: "2.0", id: 7, result: [{ logIndex: "0x1" }] });
  }, "https://bsc.api.pocket.network", { body: swapLogsCall(addresses, 1, 10) }, [], {
    sleep: async () => {},
    budget: { remainingMs: 480_000 },
    pocketLogAttempts: 2
  });
  const json = await failed.json();
  assert.equal(json.result, undefined);
  assert.equal(json.error.message, POCKET_LOG_UNAVAILABLE);
  assert.equal(calls >= 3, true);
});

test("a Pocket span over 5000 is refused without fetching 40 pages", async () => {
  let calls = 0;
  const refused = await bnbFetch(async () => {
    calls += 1;
    throw new Error("20000-block Pocket fetch must not start");
  }, "https://bsc.api.pocket.network", { body: logsCall(1, 20000) }, [], {
    sleep: async () => { throw new Error("range refusal must not retry"); },
    budget: { remainingMs: 480_000 }
  });
  assert.equal(calls, 0);
  assert.match((await refused.json()).error.message, /maximum block range 5000/);

  const kept = await bnbFetch(async () => {
    calls += 1;
    return Response.json({ jsonrpc: "2.0", id: 1, result: [] });
  }, "https://bsc.api.pocket.network", { body: logsCall(1, 5000) }, [], {
    sleep: async () => {},
    budget: { remainingMs: 480_000 }
  });
  assert.equal(calls, 10);
  assert.equal((await kept.json()).result.length, 0);
});

test("bnbFetch retries a missing historical eth_call and then returns the state", async () => {
  const call = JSON.stringify({
    jsonrpc: "2.0",
    id: 3,
    method: "eth_call",
    params: [{ to: "0x4d6D27e419181d384BB56D884E917eda1E5aCD6E", data: "0x3850c7bd" }, "0x10"]
  });
  let attempts = 0;
  const recovered = await bnbFetch(async () => {
    attempts += 1;
    if (attempts < 3) return Response.json({ jsonrpc: "2.0", id: 3, error: { code: -32000, message: "missing trie node" } });
    return Response.json({ jsonrpc: "2.0", id: 3, result: "0xabc" });
  }, "https://bsc.mytokenpocket.vip", { body: call }, [], {
    sleep: async () => {},
    budget: { remainingMs: 480_000 }
  });
  assert.equal((await recovered.json()).result, "0xabc");
  assert.equal(attempts, 3);
});

test("an exhausted Pocket refusal is not a range error", async () => {
  const failed = await bnbFetch(async () => Response.json(FALSE_RANGE), "https://bsc.api.pocket.network", {
    body: logsCall(1, 500)
  }, [], {
    sleep: async () => {},
    budget: { remainingMs: 480_000 },
    pocketLogAttempts: 2
  });
  const message = (await failed.json()).error.message;
  assert.equal(message, POCKET_LOG_UNAVAILABLE);
  assert.equal(/block range|range exceed|exceeds? (the )?(max|limit)/i.test(message), false);
});

test("BNB RPC calls are paced, and pacing does not spend the retry budget", async () => {
  resetBnbRequestPace();
  const delays = [];
  let now = 1_000;
  const hooks = {
    paceMs: 100,
    now: () => now,
    sleep: async (ms) => { delays.push(ms); now += ms; },
    budget: { remainingMs: 50 }
  };
  const fetchOk = async () => {
    now += 10;
    return Response.json({ jsonrpc: "2.0", id: 1, result: [] });
  };
  await bnbFetch(fetchOk, "https://bsc.api.pocket.network", { body: logsCall(1, 10) }, [], hooks);
  await bnbFetch(fetchOk, "https://bsc.api.pocket.network", { body: logsCall(11, 20) }, [], hooks);
  await bnbFetch(fetchOk, "https://bsc.mytokenpocket.vip", { body: logsCall(21, 30) }, [], hooks);
  assert.deepEqual(delays, [90, 90]);
  assert.equal(hooks.budget.remainingMs, 50);
});

test("the resolver is installed before any boundary search", () => {
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { installBnbBoundaryResolver } from "./index-bnb.mjs";
    import { fileURLToPath } from "node:url";
    const events = [];
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    globalThis.fetch = async (_url, options) => {
      const method = JSON.parse(options.body).method;
      if (method === "eth_chainId") {
        events.push("chainId-wait");
        await hold;
        events.push("chainId-done");
        return Response.json({ jsonrpc: "2.0", id: 1, result: "0x38" });
      }
      events.push(method);
      throw new Error("trace:" + events.join(","));
    };
    process.argv[1] = fileURLToPath(new URL("./index.mjs", import.meta.url));
    const indexMod = await import("./index.mjs");
    installBnbBoundaryResolver(indexMod, globalThis.fetch, ["https://rpc-a.test", "https://rpc-b.test"]);
    release();
    await new Promise((resolve) => setTimeout(resolve, 300));
    console.log("events", events.join(","));
  `], {
    cwd,
    env: { ...process.env, V3_STATS_NETWORK: "bnb", V3_STATS_RPCS: "https://rpc-a.test,https://rpc-b.test" },
    encoding: "utf8",
    timeout: 15000
  });
  const output = run.stdout + run.stderr;
  assert.match(output, /trace:chainId-wait,chainId-done,eth_blockNumber/);
  assert.equal(output.includes("bnb boundary"), false);
  assert.equal(output.includes("boundary-search"), false);
});
