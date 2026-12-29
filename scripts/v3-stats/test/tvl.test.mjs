import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { poolTvl, EXCLUDED_TVL_TOKENS, TVL_METHOD } from "../../../docs/js/v3/valuation.js";
import { feeAprFromBasis } from "../index.mjs";

const SONEVIBE = "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99";
const USDT = "0x55d398326f99059fF775485246999027B3197955";
const WBNB = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
const SPCXB = "0xbe9D156892E55e7154BcD3cB0FEA677F9D3103E1";
const LAUNCH_POOL = "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8";
const WBNB_POOL = "0x4d6D27e419181d384BB56D884E917eda1E5aCD6E";

test("SONEVIBE is excluded from TVL by address and the USDT side still counts", () => {
  assert.deepEqual(EXCLUDED_TVL_TOKENS[56].map((a) => a.toLowerCase()), [SONEVIBE.toLowerCase()]);
  const valued = poolTvl({
    chainId: 56,
    token0: USDT,
    token1: SONEVIBE,
    amount0: 1.405544696106822944,
    amount1: 99998619.75550176,
    price0: 1,
    price1: 0.00100816,
    source0: "anchor",
    source1: "pool-spot",
    poolAddress: LAUNCH_POOL,
    anchors: [USDT]
  });
  assert.equal(valued.complete, false);
  assert.ok(Math.abs(valued.usd - 1.405544696106822944) < 1e-12);
  assert.equal(valued.excludedOwnToken.length, 1);
  assert.equal(valued.excludedOwnToken[0].address, SONEVIBE);
  assert.equal(valued.unpricedTokens.length, 0);
});

test("two SONEVIBE pools cannot price each other into TVL", () => {
  const valued = poolTvl({
    chainId: 56,
    token0: USDT,
    token1: SONEVIBE,
    amount0: 10,
    amount1: 1000,
    price0: 1,
    price1: 2,
    source0: "anchor",
    source1: "chainlink",
    poolAddress: LAUNCH_POOL,
    anchors: [USDT]
  });
  assert.equal(valued.usd, 10);
  assert.equal(valued.excludedOwnToken[0].notionalUsd, 2000);
});

test("WBNB counts only with a Chainlink source, not a pool spot", () => {
  const chainlink = poolTvl({
    chainId: 56,
    token0: USDT,
    token1: WBNB,
    amount0: 5.702952531780387,
    amount1: 0.007080303959250248,
    price0: 1,
    price1: 460,
    source0: "anchor",
    source1: "chainlink",
    poolAddress: WBNB_POOL,
    anchors: [USDT]
  });
  assert.equal(chainlink.complete, true);
  assert.ok(Math.abs(chainlink.usd - (5.702952531780387 + 0.007080303959250248 * 460)) < 1e-12);

  const spot = poolTvl({
    chainId: 56,
    token0: USDT,
    token1: WBNB,
    amount0: 5.702952531780387,
    amount1: 0.007080303959250248,
    price0: 1,
    price1: 462.89442422,
    source0: "anchor",
    source1: "pool-spot",
    poolAddress: WBNB_POOL,
    anchors: [USDT]
  });
  assert.equal(spot.usd, 5.702952531780387);
  assert.equal(spot.complete, false);
  assert.deepEqual(spot.unpricedTokens.map((a) => a.toLowerCase()), [WBNB.toLowerCase()]);
});

test("SPCXB counts when DefiLlama or a cached DefiLlama price is present", () => {
  for (const source of ["defillama", "defillama-cached"]) {
    const valued = poolTvl({
      chainId: 56,
      token0: USDT,
      token1: SPCXB,
      amount0: 1.9095827552825503,
      amount1: 0.012708466189442692,
      price0: 1,
      price1: 154.57,
      source0: "anchor",
      source1: source,
      poolAddress: "0xB84c12089AD2010Aad23C0eE8F4c51b53cBdd285",
      anchors: [USDT]
    });
    assert.equal(valued.complete, true);
    assert.ok(valued.usd > 1.9);
  }
});

test("a pool-spot or missing price contributes zero and is listed as unpriced", () => {
  const valued = poolTvl({
    chainId: 56,
    token0: "0x02Fca66C1D1aFB4E2A7884261eB00F63598a7436",
    token1: USDT,
    amount0: 3,
    amount1: 4,
    price0: 148.52,
    price1: 1,
    source0: "pool-spot",
    source1: "anchor",
    poolAddress: "0x15D80A4B0c808C9B96cB157cb85372Ac8aE953cC",
    anchors: [USDT]
  });
  assert.equal(valued.usd, 4);
  assert.equal(valued.complete, false);
  assert.equal(valued.unpricedTokens.length, 1);
});

test("feeApr uses the pre-change basis and ignores the new TVL", () => {
  const indexer = readFileSync(new URL("../index.mjs", import.meta.url), "utf8");
  assert.match(indexer, /const feeApr = feeAprFromBasis\(lpFees24hUsd, aprBasisUsd\);/);
  assert.match(indexer, /totals\.aprBasisUsd > 0/);
  assert.doesNotMatch(indexer, /feeAprFromBasis\(lpFees24hUsd, tvlUsd\)/);
  // Main's formula: LP fees * 365 / basis * 100. The new TVL is not an input.
  assert.equal(feeAprFromBasis(0.5, 400), 45.625);
  assert.equal(feeAprFromBasis(0.0141, 0), null);
  assert.equal(feeAprFromBasis(0.0141, 100816.08) > 0, true);
  assert.notEqual(feeAprFromBasis(0.0141, 100816.08), feeAprFromBasis(0.0141, 1.41));
  assert.equal(TVL_METHOD, "independent-price-v1");
});
