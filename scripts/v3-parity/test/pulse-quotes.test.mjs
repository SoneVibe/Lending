// Offline: use the repository's ethers v6 bundle for real ABI encoding/decoding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ethers from "../../../tools/v3-deployer/ethers-6.17.0.umd.min.js";

const read = file => readFileSync(new URL("../../../docs/" + file, import.meta.url), "utf8");
const moduleUrl = source => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const math = moduleUrl(read("js/v3/math.js"));
const { Q96, MIN_SQRT_RATIO, MAX_SQRT_RATIO } = await import(math);
const { CHAINS } = await import(moduleUrl(read("js/v3/chains.js")));
const { quote, radar } = await import(moduleUrl(read("js/v3/pulse-quotes.js").replace("./math.js", math)));
globalThis.window = { ethers };

const chain = CHAINS.bnb;
const deployment = JSON.parse(read(chain.manifest));
const { WETH9, QuoterV2, UniswapV3Factory } = deployment.contracts;
const abi = new ethers.Interface([
  ...JSON.parse(read("abi/v3/quoterV2.json")),
  "function factory() view returns (address)",
  "function WETH9() view returns (address)",
  "function getPool(address,address,uint24) view returns (address)",
  "function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)",
  "function liquidity() view returns (uint128)"
]);
const addr = n => ethers.toBeHex(n, 20);
const A = { symbol: "A", address: addr(1), decimals: 6 };
const B = { symbol: "B", address: addr(2), decimals: 6 };
const C = { symbol: "C", address: addr(3), decimals: 8 };
const pool = (n, token0, token1, fee) => ({ address: addr(n), token0, token1, fee, liquidity: "1" });
const direct = pool(11, A, C, 500), first = pool(12, A, B, 50), second = pool(13, B, C, 3000);
const options = { chain, deployment, pools: [direct], tokenIn: A, tokenOut: C, amount: "100" };
const filled = (out, ...prices) => [out, prices, prices.map(() => 0), 100000];

function mockRpc(t, config = {}) {
  const batches = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.ok(chain.rpcUrls.includes(url));
    const batch = JSON.parse(request.body);
    batches.push(batch.length);
    const replies = batch.map(({ id, method, params }) => {
      if (method === "eth_chainId") return { id, result: config.network ?? "0x38" };
      if (method === "eth_getBlockByNumber") {
        return { id, result: { number: "0x7b", timestamp: config.time ?? Math.floor(Date.now() / 1000) } };
      }
      assert.equal(method, "eth_call");
      const [{ to, data }, block] = params;
      assert.ok(block === "0x7b" || block === "latest");
      const { name, args } = abi.parseTransaction({ data });
      let values;
      switch (name) {
        case "factory": values = [config.factory ?? UniswapV3Factory]; break;
        case "WETH9": values = [WETH9]; break;
        case "getPool": {
          assert.equal(to, UniswapV3Factory.toLowerCase());
          const match = [direct, first, second].find(p => p.token0.address === args[0] &&
            p.token1.address === args[1] && BigInt(p.fee) === args[2]);
          values = [config.registered ?? match.address];
          break;
        }
        case "slot0": values = [Q96, 0, 0, 0, 0, 0, true]; break;
        case "liquidity": values = [config.liquidity ?? 999500000n]; break;
        case "quoteExactInput":
          assert.equal(to, QuoterV2.toLowerCase());
          if (config.error) return { id, error: config.error };
          values = config.trade(...args);
          break;
        default: assert.fail(name);
      }
      return { id, result: abi.encodeFunctionResult(name, values) };
    });
    return { ok: true, json: async () => replies.reverse() };
  });
  return batches;
}

test("ranks complete routes at one block, with fee-adjusted impact and no duplicate pools", async t => {
  const batches = mockRpc(t, { trade(path, input) {
    assert.equal(input, 100000000n);
    if (path === A.address + "0001f4" + C.address.slice(2)) return filled(97500000n, Q96 - 1n);
    assert.equal(path, A.address + "000032" + B.address.slice(2) + "000bb8" + C.address.slice(2));
    return filled(99500000n, Q96 - 1n, Q96 - 1n);
  } });
  const result = await quote({ ...options, pools: [second, direct, first, direct] });
  assert.deepEqual(batches, [2, 8, 3, 2]);
  assert.deepEqual(result.path, ["A", "B", "C"]);
  assert.deepEqual(result.fees, [50, 3000]);
  assert.equal(result.amountOut, "0.995");
  assert.equal(result.block, 123);
  assert.ok(Math.abs(result.impactPct - 100 * (1 - 0.995 / (0.99995 * 0.997))) < 1e-8);
  assert.deepEqual(result.alternatives, [{
    amountOut: "0.975", fees: [500], path: ["A", "C"], block: 123, impactPct: 2.45122561
  }]);
});

test("rejects a higher-output partial fill on either leg and never quotes a reverse limit hit", async t => {
  let leg = 0;
  mockRpc(t, { trade(path) {
    if (path.startsWith(C.address)) return filled(1n, MAX_SQRT_RATIO - 1n);
    if (path.length === 88) return filled(97000000n, Q96 - 1n);
    const after = [Q96 - 1n, Q96 - 1n];
    after[leg] = MIN_SQRT_RATIO + 1n;
    return filled(99000000n, ...after);
  } });
  for (leg = 0; leg < 2; leg++) {
    const result = await quote({ ...options, pools: [first, second, direct] });
    assert.equal(result.amountOut, "0.97");
    assert.deepEqual(result.alternatives, []);
  }
  await assert.rejects(quote({ ...options, tokenIn: C, tokenOut: A }), /complete quote/);
});

test("radar returns only tested, complete sizes per side, never interpolations", async t => {
  const batches = mockRpc(t, { trade(path, input) {
    const reverse = path.startsWith(C.address);
    const partial = reverse && input >= 5000000n;
    const after = partial ? MAX_SQRT_RATIO - 1n : reverse ? Q96 + 1n : Q96 - 1n;
    const impactBps = reverse ? 30n : input / 100000n;
    return filled(input * 9995n * (10000n - impactBps) / 100000000n, after);
  } });
  const rows = await radar({ ...options, amount: undefined });
  assert.ok(batches.length > 4 && batches.every(size => size >= 1 && size <= 8));
  assert.deepEqual(rows.map(row => [row.symbolIn, row.symbolOut]), [["A", "C"], ["C", "A"]]);
  assert.deepEqual(rows[0].levels.map(l => l.pct), [0.1, 0.5, 1, 2]);
  const forward = rows[0].levels.map(l => Number(l.amount));
  assert.ok(forward.every((amount, i) => amount > 0 && (i === 0 || amount >= forward[i - 1])));
  assert.ok(forward[0] >= 0.5 && forward[3] >= 20);
  // Reverse partial fills at 5 token units stay excluded. A dash is not a zero.
  assert.equal(rows[1].levels[0].amount, null);
  assert.ok(rows[1].levels.slice(1).every(level => level.amount == null || Number(level.amount) < 5));
});

test("invalid amounts, inactive snapshots, pre-deploy and cancellation make no requests", async t => {
  const batches = mockRpc(t);
  for (const amount of ["0", "1e6", "-1", "0.0000001", ""]) await assert.rejects(quote({ ...options, amount }));
  await assert.rejects(quote({ ...options, pools: [{ ...direct, liquidity: "0" }] }), /active indexed/);
  for (const changes of [{ status: "pre-deploy" }, { chainId: 1 }, { contracts: { WETH9: addr(8) } }]) {
    await assert.rejects(quote({ ...options, deployment: { ...deployment, ...changes } }), /deployment/);
  }
  await assert.rejects(radar({ ...options, signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.deepEqual(batches, []);
});

for (const [label, config, reason] of [
  ["wrong network", { network: "0x1" }, /network/],
  ["stale head", { time: 1 }, /Stale/],
  ["wrong QuoterV2 binding", { factory: addr(8) }, /deployment/],
  ["wrong indexed pool", { registered: addr(8) }, /factory/],
  ["no live liquidity", { liquidity: 0n }, /liquidity/],
  ["trade revert", { error: { message: "execution reverted" } }, /complete quote/],
  ["RPC failure", { error: { message: "header not found" } }, /RPC failed/]
]) {
  test("rejects " + label, async t => {
    mockRpc(t, config);
    await assert.rejects(quote(options), reason);
  });
}
