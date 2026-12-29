// V3 TVL display uses the shared valuation module from PR #146.
// Run: node --test scripts/v3-parity/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const app = read("docs/js/v3/app.js");
const landing = read("docs/landing.js");
const poolsV3 = read("docs/js/pools-v3.js");
const { CHAINS } = await import("data:text/javascript;base64," + Buffer.from(read("docs/js/v3/chains.js")).toString("base64"));

const valuationPath = path.join(root, "docs/js/v3/valuation.js");
const valuation = fs.existsSync(valuationPath)
  ? await import("data:text/javascript;base64," + Buffer.from(fs.readFileSync(valuationPath)).toString("base64"))
  : null;

const USDT = "0x55d398326f99059fF775485246999027B3197955";
const WBNB = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
const ETH = "0x2170Ed0880ac9A755fd29B2688956BD959F933F8";
const SONEVIBE = "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99";
const LAUNCH_POOL = "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8";
const WBNB_POOL = "0x4d6D27e419181d384BB56D884E917eda1E5aCD6E";
const ETH_POOL = "0x60fD05b76425779c134EF7e2A9A8695D957a102e";
const OTHER_POOL = "0xB84c12089AD2010Aad23C0eE8F4c51b53cBdd285";

function extractFn(src, name) {
  const starts = ["async function " + name + "(", "function " + name + "("]
    .map((needle) => src.indexOf(needle))
    .filter((i) => i >= 0);
  assert.ok(starts.length, name + " is missing from app.js");
  const start = Math.min(...starts);
  let i = src.indexOf("(", start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")") {
      depth--;
      if (depth === 0) { i++; break; }
    }
  }
  i = src.indexOf("{", i);
  depth = 0;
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

test("the page imports the shared poolTvl rule and does not keep a second copy", () => {
  assert.match(app, /import \{ poolTvl, TVL_METHOD \} from "\.\/valuation\.js"/);
  assert.match(app, /tvlMethod !== TVL_METHOD/);
  assert.equal(app.includes("function tvlSidePrice"), false);
  assert.equal(app.includes("function poolTvlFromPrices"), false);
  assert.equal(app.includes("Locked"), false);
  assert.equal(app.includes(SONEVIBE), false);
  assert.deepEqual((CHAINS.bnb.tvlExclude || []).map((a) => a.toLowerCase()), [SONEVIBE.toLowerCase()]);
  assert.deepEqual((CHAINS.bnb.tvlAnchors || []).map((a) => a.toLowerCase()), [ETH.toLowerCase()]);
});

test("own-token amount is truncated, never rounded up, and the label has no USD value", () => {
  const formatOwnAmount = new Function(extractFn(app, "formatOwnAmount") + "\nreturn formatOwnAmount;")();
  const ownTokenLabel = new Function("formatOwnAmount", extractFn(app, "ownTokenLabel") + "\nreturn ownTokenLabel;")(formatOwnAmount);
  assert.equal(formatOwnAmount(99998619.75550176), "99.99M");
  assert.equal(formatOwnAmount(99999999), "99.99M");
  assert.equal(ownTokenLabel(99998619.75550176, "SONEVIBE"), "99.99M SONEVIBE in pool · our own token, not in TVL");
  assert.equal(ownTokenLabel(99998619.75550176, "SONEVIBE").includes("$"), false);
});

test("shared poolTvl excludes SONEVIBE, counts anchors and stables", () => {
  assert.ok(valuation, "docs/js/v3/valuation.js is required");
  const { poolTvl, EXCLUDED_TVL_TOKENS } = valuation;
  assert.equal(typeof poolTvl, "function");
  const excluded = (EXCLUDED_TVL_TOKENS[56] || EXCLUDED_TVL_TOKENS["56"] || []).map((a) => String(a).toLowerCase());
  assert.ok(excluded.includes(SONEVIBE.toLowerCase()));

  const anchors = [USDT, WBNB, ETH];
  const launch = poolTvl({
    chainId: 56,
    token0: USDT, token1: SONEVIBE,
    amount0: 1.405544696106822944, amount1: 99998619.75550176,
    price0: 1, price1: 0.00100816,
    source0: "anchor", source1: "pool-spot",
    poolAddress: LAUNCH_POOL, anchors
  });
  assert.ok(Math.abs(launch.usd - 1.405544696106822944) < 1e-9);
  assert.ok((launch.excludedOwnToken || []).some((row) => String(row.address).toLowerCase() === SONEVIBE.toLowerCase()));

  const elsewhere = poolTvl({
    chainId: 56,
    token0: USDT, token1: SONEVIBE,
    amount0: 1, amount1: 1000,
    price0: 1, price1: 2,
    source0: "anchor", source1: "defillama",
    poolAddress: OTHER_POOL, anchors
  });
  assert.ok(Math.abs(elsewhere.usd - 1) < 1e-9, "SONEVIBE stays out of TVL even with an independent price");

  const wbnb = poolTvl({
    chainId: 56,
    token0: USDT, token1: WBNB,
    amount0: 5.7, amount1: 0.007,
    price0: 1, price1: 460,
    source0: "anchor", source1: "anchor",
    poolAddress: WBNB_POOL, anchors
  });
  assert.ok(Math.abs(wbnb.usd - (5.7 + 0.007 * 460)) < 1e-9);

  const eth = poolTvl({
    chainId: 56,
    token0: ETH, token1: USDT,
    amount0: 0.2, amount1: 500,
    price0: 1500, price1: 1,
    source0: "anchor", source1: "anchor",
    poolAddress: ETH_POOL, anchors
  });
  assert.ok(Math.abs(eth.usd - (0.2 * 1500 + 500)) < 1e-9);

  const selfPriced = poolTvl({
    chainId: 56,
    token0: USDT, token1: "0xbe9D156892E55e7154BcD3cB0FEA677F9D3103E1",
    amount0: 1.91, amount1: 0.01,
    price0: 1, price1: 154,
    source0: "anchor", source1: "pool-spot",
    poolAddress: OTHER_POOL, anchors
  });
  assert.ok(Math.abs(selfPriced.usd - 1.91) < 1e-9);
});

test("stats arrival recomputes pool row TVL from statsPoolTvl", () => {
  assert.match(extractFn(app, "loadStats"), /refreshDisplayedTvl\(\)/);
  assert.match(extractFn(app, "loadPools"), /applyPublishedRowTvl/);
  assert.match(extractFn(app, "refreshDisplayedTvl"), /applyPublishedRowTvl/);
  assert.match(extractFn(app, "refreshDisplayedTvl"), /refreshMintFeeTvl/);
  const applyPublishedRowTvl = new Function(
    "statsPoolTvl",
    "ownTokensFromStats",
    extractFn(app, "applyPublishedRowTvl") + "\nreturn applyPublishedRowTvl;"
  )(
    (address) => String(address).toLowerCase() === LAUNCH_POOL.toLowerCase()
      ? { tvlUsd: 1.405544696106822944, ownToken: [{ address: SONEVIBE, amount: 99998619.75550176, symbol: "SONEVIBE" }] }
      : null,
    (published) => published.ownToken
  );
  const row = { pool: { address: LAUNCH_POOL }, pair: {}, usd: 100816.08, ownTokens: [] };
  applyPublishedRowTvl(row);
  assert.equal(row.usd, 1.405544696106822944);
  assert.equal(row.ownTokens[0].symbol, "SONEVIBE");
  const other = { pool: { address: WBNB_POOL }, pair: {}, usd: 8.98, ownTokens: [] };
  applyPublishedRowTvl(other);
  assert.equal(other.usd, 8.98);
});

test("pools page uses published TVL only when tvlMethod matches independent-price-v1", () => {
  assert.match(poolsV3, /valuation\.TVL_METHOD/);
  assert.match(poolsV3, /published\.tvlMethod === method/);
  const usePublishedPool = new Function(extractFn(poolsV3, "usePublishedPool") + "\nreturn usePublishedPool;")();
  assert.equal(usePublishedPool({ tvlMethod: "independent-price-v1", tvlUsd: 1.41 }, "independent-price-v1"), true);
  assert.equal(usePublishedPool({ tvlMethod: "legacy-both-sides", tvlUsd: 100816.08 }, "independent-price-v1"), false);
  assert.equal(usePublishedPool({ tvlMethod: true, tvlUsd: 100816.08 }, "independent-price-v1"), false);
  assert.equal(usePublishedPool({ tvlUsd: 100816.08 }, "independent-price-v1"), false);
  assert.equal(usePublishedPool({ tvlMethod: "independent-price-v1" }, ""), false);
});

test("home totals use the recalculated sum, or null when nothing can be valued", () => {
  assert.match(landing, /tvlUsd: snapshotTvlUsd\(result\.pools\)/);
  assert.equal(landing.includes("snapshot.totals.tvlUsd"), false);
  const metric = (n) => Number.isFinite(n) && n >= 0;
  const snapshotTvlUsd = new Function("metric", extractFn(landing, "snapshotTvlUsd") + "\nreturn snapshotTvlUsd;")(metric);
  assert.equal(snapshotTvlUsd([{ tvlUsd: 1.41 }, { tvlUsd: 8.98 }]), 10.39);
  assert.equal(snapshotTvlUsd([{ tvlUsd: null }, { tvlUsd: undefined }, {}]), null);
  assert.equal(snapshotTvlUsd([]), null);
});

test("malformed ownToken entries are skipped without throwing", () => {
  const esc = (s) => String(s ?? "");
  const ownTokenHtml = new Function("esc", extractFn(poolsV3, "ownTokenHtml") + "\nreturn ownTokenHtml;")(esc);
  const ownTokenHome = new Function("esc", extractFn(landing, "ownTokenHome") + "\nreturn ownTokenHome;")(esc);
  const ownTokensFromStats = new Function(
    "ownTokensFromBalances",
    "routeAddress",
    "displaySymbol",
    extractFn(app, "ownTokensFromStats") + "\nreturn ownTokensFromStats;"
  )(() => [], (meta) => meta.address, (meta) => meta.symbol);
  const pool = {
    ownToken: [null, { amount: 1 }, { address: SONEVIBE }, { address: SONEVIBE, amount: 99998619.75550176 }],
    tokens: [{ address: SONEVIBE.toLowerCase(), symbol: "SONEVIBE" }],
    token0: { address: USDT, symbol: "USDT" },
    token1: { address: SONEVIBE, symbol: "SONEVIBE" }
  };
  assert.doesNotThrow(() => ownTokenHtml(pool));
  assert.match(ownTokenHtml(pool), /99\.99M SONEVIBE in pool · our own token, not in TVL/);
  assert.equal(ownTokenHtml({ ownToken: [null], tokens: pool.tokens }), "");
  assert.doesNotThrow(() => ownTokenHome(pool));
  assert.match(ownTokenHome(pool), /99\.99M SONEVIBE in pool · our own token, not in TVL/);
  assert.equal(ownTokenHome({ ownToken: [null], token0: pool.token0, token1: pool.token1 }), "");
  const pair = { meta0: { address: USDT, symbol: "USDT" }, meta1: { address: SONEVIBE, symbol: "SONEVIBE" } };
  assert.deepEqual(ownTokensFromStats({ ownToken: [null] }, pair, 1n, 2n), []);
  assert.deepEqual(
    ownTokensFromStats({ ownToken: [null, { address: SONEVIBE, amount: 12.5 }] }, pair, 1n, 2n),
    [{ address: SONEVIBE.toLowerCase(), amount: 12.5, symbol: "SONEVIBE" }]
  );
});
