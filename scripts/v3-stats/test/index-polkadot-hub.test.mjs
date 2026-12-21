import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NETWORKS } from "../network.mjs";
import { POLKADOT_HUB_STATS_RPCS, polkadotHubFetch, polkadotHubLogRequests } from "../index-polkadot-hub.mjs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const root = fileURLToPath(new URL("../../..", import.meta.url));
const hub = NETWORKS["polkadot-hub"];
const POOL = "0x6dce7a17db15200b8fb4687bd9705517a42e32f5";
const OTHER = "0x2222222222222222222222222222222222222222";
const TOPIC = "0x" + "ab".repeat(32);

function rpcBody(address) {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 7,
    method: "eth_getLogs",
    params: [{ address, topics: [TOPIC], fromBlock: "0x10", toBlock: "0x20" }]
  });
}

test("Blockscout address arrays become one string-address eth_getLogs call per pool", async () => {
  const one = polkadotHubLogRequests(JSON.parse(rpcBody([POOL])));
  assert.equal(one.length, 1);
  assert.equal(typeof one[0].params[0].address, "string");
  assert.equal(one[0].params[0].address, POOL);
  assert.deepEqual(one[0].params[0].topics, [TOPIC]);
  assert.equal(one[0].params[0].fromBlock, "0x10");

  const seen = [];
  const mock = async (_url, options) => {
    const body = JSON.parse(options.body);
    seen.push(body.params[0].address);
    assert.equal(typeof body.params[0].address, "string");
    assert.equal(body.method, "eth_getLogs");
    assert.equal(options.signal, "keep-me");
    return Response.json({
      jsonrpc: "2.0",
      id: body.id,
      result: [{ address: body.params[0].address, logIndex: body.params[0].address === POOL ? "0x1" : "0x2" }]
    });
  };
  const res = await polkadotHubFetch(mock, "https://blockscout.polkadot.io/api/eth-rpc", {
    method: "POST",
    body: rpcBody([POOL, OTHER]),
    signal: "keep-me"
  });
  const json = await res.json();
  assert.deepEqual(seen, [POOL, OTHER]);
  assert.deepEqual(json.result.map((log) => log.address), [POOL, OTHER]);
  assert.equal(json.id, 7);

  let passed = null;
  const call = rpcBody(POOL);
  await polkadotHubFetch(async (_url, options) => {
    passed = options.body;
    return Response.json({ jsonrpc: "2.0", id: 7, result: [] });
  }, "https://eth-rpc.polkadot.io", { body: call });
  assert.equal(passed, call);

  const ethCall = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: POOL }, "0x1"] });
  let forwarded = null;
  await polkadotHubFetch(async (_url, options) => {
    forwarded = options.body;
    return Response.json({ jsonrpc: "2.0", id: 1, result: "0x" });
  }, "https://eth-rpc.polkadot.io", { body: ethCall });
  assert.equal(forwarded, ethCall);
});

test("a failing pool is not merged into a successful log page", async () => {
  const mock = async (_url, options) => {
    const address = JSON.parse(options.body).params[0].address;
    if (address === OTHER) {
      return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "invalid address" } });
    }
    return Response.json({ jsonrpc: "2.0", id: 1, result: [{ address, logIndex: "0x1" }] });
  };
  const res = await polkadotHubFetch(mock, "https://blockscout.polkadot.io/api/eth-rpc", { body: rpcBody([POOL, OTHER]) });
  const json = await res.json();
  assert.equal(json.result, undefined);
  assert.equal(json.error.message, "invalid address");

  let calls = 0;
  const empty = await polkadotHubFetch(async () => { calls++; return Response.json({ jsonrpc: "2.0", id: 1, result: [] }); }, "https://eth-rpc.polkadot.io", {
    body: rpcBody([])
  });
  assert.equal(calls, 0);
  assert.deepEqual(await empty.json(), { jsonrpc: "2.0", id: 7, result: [] });
  assert.throws(() => polkadotHubLogRequests(JSON.parse(rpcBody(["pool"]))), /20-byte hex string/);
});

test("Polkadot Hub defaults confirm the official eth-rpc without Blockscout", () => {
  assert.deepEqual(POLKADOT_HUB_STATS_RPCS, [
    "https://eth-rpc.polkadot.io",
    "https://eth-rpc.polkadot.io/"
  ]);
  assert.equal(new Set(POLKADOT_HUB_STATS_RPCS).size, 2);
  assert.equal(POLKADOT_HUB_STATS_RPCS.some((url) => url.includes("blockscout")), false);
  const entry = readFileSync(new URL("../index-polkadot-hub.mjs", import.meta.url), "utf8");
  assert.match(entry, /process\.env\.V3_STATS_RPCS = POLKADOT_HUB_STATS_RPCS\.join\(","\)/);
  const workflow = readFileSync(join(root, ".github/workflows/v3-stats-polkadot-hub.yml"), "utf8");
  assert.match(workflow, /official eth-rpc pair in index-polkadot-hub\.mjs/);
  assert.equal(workflow.includes("blockscout.polkadot.io/api/eth-rpc"), false);
});

test("the shared indexer and the other four workflows still batch address arrays", () => {
  const indexer = readFileSync(new URL("../index.mjs", import.meta.url), "utf8");
  assert.match(indexer, /for \(let i = 0; i < state\.pools\.length; i \+= 25\)/);
  assert.match(indexer, /address: group\.map\(\(p\) => p\.address\)/);
  assert.equal(indexer.includes("index-polkadot-hub"), false);
  assert.equal(indexer.includes("polkadotHubFetch"), false);

  const workflow = readFileSync(join(root, ".github/workflows/v3-stats-polkadot-hub.yml"), "utf8");
  assert.match(workflow, /run: node index-polkadot-hub\.mjs/);
  assert.doesNotMatch(workflow, /run: node index\.mjs/);
  for (const name of ["v3-stats.yml", "v3-stats-base.yml", "v3-stats-soneium.yml", "v3-stats-astar.yml"]) {
    const text = readFileSync(join(root, ".github/workflows", name), "utf8");
    assert.equal(text.includes("index-polkadot-hub"), false);
    if (name === "v3-stats.yml") assert.match(text, /run: node index-bnb\.mjs/);
    else assert.match(text, /run: node index\.mjs/);
  }
});

test("the Polkadot Hub entrypoint refuses the other networks", () => {
  const run = spawnSync(process.execPath, ["index-polkadot-hub.mjs"], {
    cwd,
    env: { ...process.env, V3_STATS_NETWORK: "base" },
    encoding: "utf8",
    timeout: 15000
  });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /Polkadot Hub only/);
});

test("Polkadot Hub scan publishes the pool when the confirmer rejects address arrays", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "polkadot-hub-stats-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const trace = join(dir, "getlogs.jsonl");
  const out = join(dir, "stats.json");
  const fixture = join(dir, "rpc.mjs");
  const packageJson = fileURLToPath(new URL("../package.json", import.meta.url));
  const networkHref = pathToFileURL(fileURLToPath(new URL("../network.mjs", import.meta.url))).href;
  writeFileSync(fixture, fixtureSource({ packageJson, networkHref, trace, pool: POOL }));
  const run = spawnSync(process.execPath, ["--import", fixture, "index-polkadot-hub.mjs"], {
    cwd,
    env: {
      ...process.env,
      V3_STATS_NETWORK: "polkadot-hub",
      V3_STATS_RPCS: "https://hub-a.test,https://hub-b.test",
      V3_STATS_OUT: out,
      V3_STATS_STATE: join(dir, "checkpoint.json")
    },
    encoding: "utf8",
    timeout: 30000
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const calls = readFileSync(trace, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(calls.length >= 3);
  assert.ok(calls.every((call) => typeof call.address === "string"));
  assert.ok(calls.some((call) => call.address.toLowerCase() === POOL.toLowerCase()));
  assert.ok(calls.some((call) => call.address.toLowerCase() === hub.factory.toLowerCase()));
  assert.ok(calls.some((call) => call.address.toLowerCase() === hub.wrappedNative.toLowerCase()));
  const stats = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(stats.chainId, hub.chainId);
  assert.equal(stats.pools.length, 1);
  assert.equal(stats.pools[0].address.toLowerCase(), POOL.toLowerCase());
  assert.equal(stats.pools[0].fee, 500);
  assert.equal(stats.pools[0].token0.symbol, "USDt");
  assert.equal(stats.pools[0].token1.symbol, "WDOT");
  assert.equal(stats.pools[0].createdBlock, hub.deployBlock + 2);
  assert.equal(stats.totals.tvlUsd, 150);
  assert.equal(stats.totals.volume24hUsd, 2);
  assert.equal(stats.totals.fees24hUsd, 0.001);
  assert.equal(stats.totals.swaps24h, 1);
  assert.equal(stats.totals.swaps7d, 1);
  assert.equal(stats.history.swaps, 1);
  assert.match(run.stdout, /split 1 address into single-address calls/);
});

function fixtureSource({ packageJson, networkHref, trace, pool }) {
  return `
import { createRequire } from "node:module";
import { appendFileSync } from "node:fs";
const require = createRequire(${JSON.stringify(packageJson)});
const { Interface, zeroPadValue, toBeHex, getAddress } = require("ethers");
const { NETWORKS } = await import(${JSON.stringify(networkHref)});
const hub = NETWORKS["polkadot-hub"];
const FACTORY = getAddress(hub.factory);
const DEPLOY = hub.deployBlock;
const WDOT = getAddress(hub.wrappedNative);
const USDT = getAddress(hub.stables[0]);
const USDC = getAddress(hub.stables[1]);
const pool = getAddress(${JSON.stringify(pool)});
const zero = "0x0000000000000000000000000000000000000000";
const hash = (n) => zeroPadValue(toBeHex(n), 32);
const iface = new Interface([
  "event FeeAmountEnabled(uint24 indexed fee, int24 indexed tickSpacing)",
  "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "function getPool(address,address,uint24) view returns (address)",
  "function feeAmountTickSpacing(uint24) view returns (int24)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function balanceOf(address) view returns (uint256)",
  "function liquidity() view returns (uint128)",
  "function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function tickSpacing() view returns (int24)"
]);
const sqrtPrice = 10n ** 6n << 96n;
function event(address, block, logIndex, name, args) {
  return {
    address, blockNumber: toBeHex(block), blockHash: hash(block), transactionHash: hash(block + 1000 + logIndex),
    logIndex: toBeHex(logIndex), ...iface.encodeEventLog(iface.getEvent(name), args)
  };
}
const logs = [
  event(FACTORY, DEPLOY + 1, 0, "FeeAmountEnabled", [500, 10]),
  event(FACTORY, DEPLOY + 1, 1, "FeeAmountEnabled", [3000, 60]),
  event(FACTORY, DEPLOY + 1, 2, "FeeAmountEnabled", [10000, 200]),
  event(FACTORY, DEPLOY + 2, 0, "PoolCreated", [USDT, WDOT, 500, 10, pool]),
  event(pool, DEPLOY + 3, 1, "Swap", [pool, pool, 2_000_000n, -(2n * 10n ** 18n), sqrtPrice, 1, 0])
];
const urls = new Set(["https://hub-a.test", "https://hub-b.test"]);
const lc = (value) => String(value).toLowerCase();
function handle(method, params) {
  if (method === "eth_chainId") return toBeHex(hub.chainId);
  if (method === "eth_blockNumber") return toBeHex(DEPLOY + 30);
  if (method === "eth_getBlockByNumber") {
    const n = Number(BigInt(params[0]));
    return { hash: hash(n), timestamp: toBeHex(1760000000 + (n - (DEPLOY - 1))) };
  }
  if (method === "eth_getLogs") {
    const filter = params[0];
    appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ address: filter.address }) + "\\n");
    if (Array.isArray(filter.address)) {
      return { error: { code: -32602, message: "invalid address" } };
    }
    const from = Number(BigInt(filter.fromBlock));
    const to = Number(BigInt(filter.toBlock));
    const topic0 = filter.topics && filter.topics.length ? [filter.topics[0]].flat().map(lc) : null;
    return logs.filter((log) => lc(log.address) === lc(filter.address)
      && Number(BigInt(log.blockNumber)) >= from && Number(BigInt(log.blockNumber)) <= to
      && (!topic0 || topic0.includes(lc(log.topics[0]))));
  }
  if (method === "eth_call") {
    const [{ to, data }] = params;
    const parsed = iface.parseTransaction({ data });
    let result;
    if (lc(to) === lc(FACTORY) && parsed.name === "getPool") {
      const pair = [lc(parsed.args[0]), lc(parsed.args[1])].sort().join();
      const want = [lc(USDT), lc(WDOT)].sort().join();
      result = [pair === want && parsed.args[2] === 500n ? pool : zero];
    }
    if (lc(to) === lc(FACTORY) && parsed.name === "feeAmountTickSpacing") {
      const spacing = { 500: 10, 3000: 60, 10000: 200 };
      result = [spacing[Number(parsed.args[0])] || 0];
    }
    if (lc(to) === lc(pool) && parsed.name === "token0") result = [USDT];
    if (lc(to) === lc(pool) && parsed.name === "token1") result = [WDOT];
    if (lc(to) === lc(pool) && parsed.name === "fee") result = [500];
    if (lc(to) === lc(pool) && parsed.name === "tickSpacing") result = [10];
    if (lc(to) === lc(pool) && parsed.name === "liquidity") result = [1];
    if (lc(to) === lc(pool) && parsed.name === "slot0") result = [sqrtPrice, 0, 0, 1, 1, 0, true];
    if (lc(to) === lc(USDT) || lc(to) === lc(USDC) || lc(to) === lc(WDOT)) {
      const stable = lc(to) !== lc(WDOT);
      if (parsed.name === "decimals") result = [stable ? 6 : 18];
      if (parsed.name === "symbol") result = [lc(to) === lc(USDC) ? "USDC" : stable ? "USDt" : "WDOT"];
      if (parsed.name === "balanceOf") result = [lc(to) === lc(USDT) ? 100_000_000n : lc(to) === lc(WDOT) ? 50n * 10n ** 18n : 0n];
    }
    if (result) return iface.encodeFunctionResult(parsed.name, result);
  }
  throw new Error("Unexpected fixture call: " + method + " " + JSON.stringify(params).slice(0, 300));
}
globalThis.fetch = async (url, options) => {
  if (!urls.has(url)) throw new Error("Unexpected endpoint " + url);
  const { method, params, id } = JSON.parse(options.body);
  const result = handle(method, params);
  if (result && result.error) return Response.json({ jsonrpc: "2.0", id, error: result.error });
  return Response.json({ jsonrpc: "2.0", id, result });
};
`;
}
