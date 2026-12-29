// Live pool TVL must not value a token with the price taken from the same pool.
// Run: node --test scripts/v3-parity/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const app = fs.readFileSync(path.join(root, "docs/js/v3/app.js"), "utf8");
const { CHAINS } = await import("data:text/javascript;base64," + Buffer.from(fs.readFileSync(path.join(root, "docs/js/v3/chains.js"))).toString("base64"));

const LAUNCH_POOL = "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8";
const WBNB_POOL = "0x4d6D27e419181d384BB56D884E917eda1E5aCD6E";
const ETH_USDT_POOL = "0x60fD05b76425779c134EF7e2A9A8695D957a102e";
const SPCXB_USDT_POOL = "0xB84c12089AD2010Aad23C0eE8F4c51b53cBdd285";
const SPCXB_DAI_POOL = "0x2FB3E328293fa50b943CEB61Bd15Fb4BB67FBd13";
const BSC_ETH = "0x2170Ed0880ac9A755fd29B2688956BD959F933F8";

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

const tvlSidePrice = new Function(extractFn(app, "tvlSidePrice") + "\nreturn tvlSidePrice;")();
const poolTvlFromPrices = new Function(
  extractFn(app, "tvlSidePrice") + "\n" + extractFn(app, "poolTvlFromPrices") + "\nreturn poolTvlFromPrices;"
)();

test("a self-priced token counts as $0 in its own pool", () => {
  const amountUsdt = 1.405544696106822944;
  const amountToken = 99998619.75550176;
  const tokenPrice = 0.00100816;
  const valued = poolTvlFromPrices({
    amount0: amountUsdt,
    amount1: amountToken,
    price0: 1,
    price1: tokenPrice,
    source0: "stablecoin",
    source1: LAUNCH_POOL,
    known0: true,
    known1: false,
    poolAddress: LAUNCH_POOL
  });
  assert.equal(tvlSidePrice(tokenPrice, LAUNCH_POOL, LAUNCH_POOL, false).usd, 0);
  assert.equal(tvlSidePrice(tokenPrice, LAUNCH_POOL, LAUNCH_POOL, false).excluded, true);
  assert.ok(Math.abs(valued.usd - amountUsdt) < 1e-12);
  assert.ok(valued.usd > 1 && valued.usd < 2, "the stablecoin side still counts");
  assert.ok(valued.lockedUsd > 100000, "the excluded own-token value is kept for the hover text");
  assert.notEqual(valued.usd, amountUsdt + amountToken * tokenPrice);
});

test("a token priced from a different pool is counted", () => {
  const amountDai = 1.260974795233743165;
  const amountSpcxb = 0.009823390747568511;
  const spcxbPrice = 154.02648897;
  const valued = poolTvlFromPrices({
    amount0: amountDai,
    amount1: amountSpcxb,
    price0: 1,
    price1: spcxbPrice,
    source0: "stablecoin",
    source1: SPCXB_USDT_POOL,
    known0: true,
    known1: false,
    poolAddress: SPCXB_DAI_POOL
  });
  const previous = amountDai + amountSpcxb * spcxbPrice;
  assert.equal(tvlSidePrice(spcxbPrice, SPCXB_USDT_POOL, SPCXB_DAI_POOL, false).usd, spcxbPrice);
  assert.equal(tvlSidePrice(spcxbPrice, SPCXB_USDT_POOL, SPCXB_DAI_POOL, false).excluded, false);
  assert.equal(valued.lockedUsd, 0);
  assert.ok(Math.abs(valued.usd - previous) < 1e-12);
});

test("stablecoins and the wrapped native stay counted in the pool that quoted them", () => {
  const amountUsdt = 5.702952531780386914;
  const amountWbnb = 0.007080303959250248;
  const wbnbUsd = 462.89442422;
  const valued = poolTvlFromPrices({
    amount0: amountUsdt,
    amount1: amountWbnb,
    price0: 1,
    price1: wbnbUsd,
    source0: "stablecoin",
    source1: WBNB_POOL,
    known0: true,
    known1: true,
    poolAddress: WBNB_POOL
  });
  const previous = amountUsdt + amountWbnb * wbnbUsd;
  assert.equal(tvlSidePrice(1, "stablecoin", WBNB_POOL, true).usd, 1);
  assert.equal(tvlSidePrice(wbnbUsd, WBNB_POOL, WBNB_POOL, true).usd, wbnbUsd);
  assert.equal(valued.lockedUsd, 0);
  assert.ok(Math.abs(valued.usd - previous) < 1e-12);
});

test("the same self-priced token is excluded only from the pool that priced it", () => {
  const self = poolTvlFromPrices({
    amount0: 1.9096,
    amount1: 0.012708,
    price0: 1,
    price1: 154.02648897,
    source0: "stablecoin",
    source1: SPCXB_USDT_POOL,
    known0: true,
    known1: false,
    poolAddress: SPCXB_USDT_POOL
  });
  assert.ok(Math.abs(self.usd - 1.9096) < 1e-12);
  assert.ok(self.lockedUsd > 1);
});

test("an anchor token counts at its price even when priced from the pool being valued", () => {
  assert.deepEqual((CHAINS.bnb.tvlAnchors || []).map((a) => a.toLowerCase()), [BSC_ETH.toLowerCase()]);
  for (const [key, chain] of Object.entries(CHAINS)) {
    if (key === "bnb") continue;
    assert.equal(chain.tvlAnchors, undefined, key + " must not inherit the BNB TVL anchor");
  }
  assert.equal(app.includes(BSC_ETH), false, "app.js must not hardcode the BNB ETH address");
  assert.match(app, /isKnownTvlPrice\(pair\.meta0\)/);
  assert.match(app, /CHAIN\.tvlAnchors/);

  const amountEth = 0.2164;
  const amountUsdt = 521.3;
  const ethUsd = 1575.0;
  const valued = poolTvlFromPrices({
    amount0: amountEth,
    amount1: amountUsdt,
    price0: ethUsd,
    price1: 1,
    source0: ETH_USDT_POOL,
    source1: "stablecoin",
    known0: true,
    known1: true,
    poolAddress: ETH_USDT_POOL
  });
  const previous = amountEth * ethUsd + amountUsdt;
  assert.equal(tvlSidePrice(ethUsd, ETH_USDT_POOL, ETH_USDT_POOL, true).usd, ethUsd);
  assert.equal(tvlSidePrice(ethUsd, ETH_USDT_POOL, ETH_USDT_POOL, true).excluded, false);
  assert.equal(valued.lockedUsd, 0);
  assert.ok(Math.abs(valued.usd - previous) < 1e-12);

  const selfPriced = poolTvlFromPrices({
    amount0: 1.405544696106822944,
    amount1: 99998619.75550176,
    price0: 1,
    price1: 0.00100816,
    source0: "stablecoin",
    source1: LAUNCH_POOL,
    known0: true,
    known1: false,
    poolAddress: LAUNCH_POOL
  });
  assert.ok(Math.abs(selfPriced.usd - 1.405544696106822944) < 1e-12);
  assert.ok(selfPriced.lockedUsd > 100000);
});

test("hover text names the excluded own-token liquidity", () => {
  const fmtUsd = (value) => "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const lockedTvlNote = new Function("fmtUsd", extractFn(app, "lockedTvlNote") + "\nreturn lockedTvlNote;")(fmtUsd);
  assert.equal(
    lockedTvlNote(100814.63),
    "Locked own-token liquidity (priced from its own pool, not in TVL): ~$100,814.63"
  );
  assert.equal(lockedTvlNote(0), "");
});
