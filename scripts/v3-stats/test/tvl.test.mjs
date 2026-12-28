import test from "node:test";
import assert from "node:assert/strict";
import { poolTvlUsd, tvlPriceUsd } from "../volume.mjs";

const LAUNCH_POOL = "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8";
const WBNB_POOL = "0x4d6D27e419181d384BB56D884E917eda1E5aCD6E";
const SPCXB_USDT_POOL = "0xB84c12089AD2010Aad23C0eE8F4c51b53cBdd285";
const SPCXB_DAI_POOL = "0x2FB3E328293fa50b943CEB61Bd15Fb4BB67FBd13";

test("a single-sided self-priced pool counts only the anchor side", () => {
  const amount0 = 1405544696106822944n; // 1.405544696106822944 USDT
  const amount1 = 99998619755501759990669754n; // ~100M SONEVIBE
  const valued = poolTvlUsd({
    poolAddress: LAUNCH_POOL,
    amount0, amount1,
    decimals0: 18, decimals1: 18,
    price0: 1, price1: 0.00100816,
    source0: "stablecoin",
    source1: "SoneVibe V3 pool " + LAUNCH_POOL,
    known0: true, known1: false
  });
  assert.equal(valued.excluded, true);
  assert.ok(Math.abs(valued.tvlUsd - 1.405544696106822944) < 1e-12);
  assert.ok(valued.tvlUsd > 1, "the USDT anchor side still counts");
  assert.ok(valued.tvlUsd < 2);
  // Displayed SONEVIBE price is unused here; TVL must not multiply it by the launch balance.
  assert.notEqual(valued.tvlUsd, 1.405544696106822944 + 99998619.75550176 * 0.00100816);
});

test("a normal two-sided pool with externally priced tokens is unchanged", () => {
  const amount0 = 5702952531780386914n; // 5.702952531780386914 USDT
  const amount1 = 7080303959250248n; // 0.007080303959250248 WBNB
  const wbnbUsd = 462.89442422;
  const valued = poolTvlUsd({
    poolAddress: WBNB_POOL,
    amount0, amount1,
    decimals0: 18, decimals1: 18,
    price0: 1, price1: wbnbUsd,
    source0: "stablecoin",
    source1: "SoneVibe V3 pool " + WBNB_POOL,
    known0: true, known1: true
  });
  const previous = 5.702952531780386914 + 0.007080303959250248 * wbnbUsd;
  assert.equal(valued.excluded, false);
  assert.ok(Math.abs(valued.tvlUsd - previous) < 1e-12);
});

test("WBNB priced by the WBNB/USDT pool is unchanged when that pool is valued", () => {
  const side = tvlPriceUsd({
    price: 462.89442422,
    source: "SoneVibe V3 pool " + WBNB_POOL,
    poolAddress: WBNB_POOL,
    knownPrice: true
  });
  assert.equal(side.usd, 462.89442422);
  assert.equal(side.excluded, false);
});

test("a token priced by a different pool still counts in TVL", () => {
  const valued = poolTvlUsd({
    poolAddress: SPCXB_DAI_POOL,
    amount0: 1260974795233743165n,
    amount1: 9823390747568511n,
    decimals0: 18, decimals1: 18,
    price0: 1, price1: 154.02648897,
    source0: "stablecoin",
    source1: "SoneVibe V3 pool " + SPCXB_USDT_POOL,
    known0: true, known1: false
  });
  const previous = 1.260974795233743165 + 0.009823390747568511 * 154.02648897;
  assert.equal(valued.excluded, false);
  assert.ok(Math.abs(valued.tvlUsd - previous) < 1e-12);
});

test("a pool whose only price for a token is itself excludes that side", () => {
  const side = tvlPriceUsd({
    price: 154.02648897,
    source: "SoneVibe V3 pool " + SPCXB_USDT_POOL,
    poolAddress: SPCXB_USDT_POOL,
    knownPrice: false
  });
  assert.equal(side.usd, 0);
  assert.equal(side.excluded, true);
  const kept = tvlPriceUsd({
    price: 154.02648897,
    source: "SoneVibe V3 pool " + SPCXB_USDT_POOL,
    poolAddress: SPCXB_DAI_POOL,
    knownPrice: false
  });
  assert.equal(kept.usd, 154.02648897);
  assert.equal(kept.excluded, false);
});

test("a spot fallback with no independent source is excluded from TVL", () => {
  const side = tvlPriceUsd({
    price: 148.52,
    source: null,
    poolAddress: "0x15D80A4B0c808C9B96cB157cb85372Ac8aE953cC",
    knownPrice: false
  });
  assert.equal(side.usd, 0);
  assert.equal(side.excluded, true);
});

test("unpriced pools stay unpriced", () => {
  const valued = poolTvlUsd({
    poolAddress: LAUNCH_POOL,
    amount0: 10n ** 18n, amount1: 10n ** 18n,
    decimals0: 18, decimals1: 18,
    price0: 1, price1: null,
    source0: "stablecoin", source1: null,
    known0: true, known1: false
  });
  assert.equal(valued.tvlUsd, null);
  assert.equal(valued.excluded, false);
});

