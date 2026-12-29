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
