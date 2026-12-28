// Single-sided initialized V3 pools can report liquidity() === 0n at the current tick
// while QuoterV2 still returns a positive quote after crossing into a funded range.
// Run: node --test scripts/v3-parity/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isInsufficientLiquidityError,
  isQuoteRevert,
  isTransientQuoteError,
  noQuoteError
} from "../../../docs/js/v3/quote-errors.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const app = fs.readFileSync(path.join(root, "docs/js/v3/app.js"), "utf8");

const USDT = "0x55d398326f99059fF775485246999027B3197955";
const SONE = "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99";
const POOL = "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8";
const BUY_OUT = 98105941112801843226597n;
const SQRT = 2520364554301612241575132066155n;

function extractFn(src, name) {
  const starts = ["async function " + name + "(", "function " + name + "("]
    .map((needle) => src.indexOf(needle))
    .filter((i) => i >= 0);
  assert.ok(starts.length, name + " is missing from app.js");
  const start = Math.min(starts[0], starts.length > 1 ? starts[1] : starts[0]);
  let i = src.indexOf("{", start);
  let depth = 0;
  let quote = "";
  for (; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") { i++; continue; }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error("unclosed " + name);
}

function poolKey(a, b, fee) {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return (x < y ? x + y : y + x) + ":" + fee;
}

function noRouteError(fee) {
  const error = new Error(fee != null
    ? "No liquidity in the 1% pool for this pair yet."
    : "No SoneVibe DEX V3 route with liquidity for this pair yet.");
  error.code = "NO_POOL";
  return error;
}

function loadFindRoute({ pool, quoteRoute }) {
  const src = extractFn(app, "findRoute");
  const factory = new Function(
    "state", "ROUTE_BASES", "poolKey", "withTimeout", "poolStates", "RPC_TIMEOUT_MS",
    "noRouteError", "quoteRoute", "isInsufficientLiquidityError", "isQuoteRevert",
    "isTransientQuoteError", "noQuoteError", "CHAIN",
    src + "\nreturn findRoute;"
  );
  return factory(
    { fees: [{ fee: 10000 }], feeReadFailed: false },
    [],
    poolKey,
    async (value) => value,
    async () => [pool],
    1000,
    noRouteError,
    quoteRoute,
    isInsufficientLiquidityError,
    isQuoteRevert,
    isTransientQuoteError,
    noQuoteError,
    { name: "Test Chain" }
  );
}

const singleSided = {
  address: POOL,
  sqrtPrice: SQRT,
  tick: 69200,
  liquidity: 0n
};

test("findRoute quotes an initialized pool with liquidity 0n when QuoterV2 returns a positive amount", async () => {
  const findRouteSrc = extractFn(app, "findRoute");
  assert.match(findRouteSrc, /h\.pool && h\.pool\.sqrtPrice > 0n/);
  assert.equal(findRouteSrc.includes("h.pool.liquidity > 0n"), false);

  let quoted = 0;
  const findRoute = loadFindRoute({
    pool: singleSided,
    quoteRoute: async (route, amount, exactOut) => {
      quoted += 1;
      assert.equal(route.hops[0].pool.liquidity, 0n);
      assert.equal(route.hops[0].pool.sqrtPrice > 0n, true);
      assert.equal(exactOut, false);
      return {
        hops: route.hops,
        exactOut: false,
        amountIn: amount,
        amountOut: BUY_OUT,
        gasEstimate: 139657n,
        fee: 10000
      };
    }
  });

  const best = await findRoute(USDT, SONE, 100n * 10n ** 18n, false, 10000);
  assert.equal(quoted, 1);
  assert.equal(best.amountOut, BUY_OUT);
  assert.equal(best.pool.address, POOL);
  assert.equal(best.pool.liquidity, 0n);
});

test("findRoute discards a single-sided pool when QuoterV2 reverts or returns 0n", async () => {
  const revert = Object.assign(new Error('execution reverted: "Unexpected error"'), {
    code: "CALL_EXCEPTION",
    reason: "Unexpected error"
  });
  const reverted = loadFindRoute({
    pool: singleSided,
    quoteRoute: async () => { throw revert; }
  });
  await assert.rejects(
    () => reverted(SONE, USDT, 10n ** 18n, false, 10000),
    /QuoterV2 could not quote this amount/
  );

  const zero = loadFindRoute({
    pool: singleSided,
    quoteRoute: async (route, amount) => ({
      hops: route.hops,
      exactOut: false,
      amountIn: amount,
      amountOut: 0n,
      gasEstimate: 1n,
      fee: 10000
    })
  });
  await assert.rejects(
    () => zero(SONE, USDT, 10n ** 18n, false, 10000),
    /QuoterV2 could not quote this amount/
  );
});

test("findRoute still skips an uninitialized pool with sqrtPrice 0n", async () => {
  let quoted = 0;
  const findRoute = loadFindRoute({
    pool: { address: POOL, sqrtPrice: 0n, tick: 0, liquidity: 0n },
    quoteRoute: async () => {
      quoted += 1;
      return { amountOut: BUY_OUT };
    }
  });
  await assert.rejects(
    () => findRoute(USDT, SONE, 100n * 10n ** 18n, false, 10000),
    /No liquidity in the 1% pool/
  );
  assert.equal(quoted, 0);
});

test("swap quote, impact, button, and execution paths do not require pool.liquidity > 0n", () => {
  for (const name of ["routeImpactPpm", "swapButtonState", "computeTrade", "buildSwapCalls", "onSwapClick", "runQuote"]) {
    const src = extractFn(app, name);
    assert.equal(src.includes("liquidity > 0n"), false, name);
    assert.equal(src.includes("liquidity === 0n"), false, name);
    assert.equal(src.includes("liquidity <= 0n"), false, name);
  }
  const impact = extractFn(app, "routeImpactPpm");
  assert.match(impact, /hop\.pool\.sqrtPrice/);
  assert.equal(impact.includes("liquidity"), false);
});
