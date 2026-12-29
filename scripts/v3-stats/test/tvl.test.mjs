import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { poolTvl, EXCLUDED_TVL_TOKENS, TVL_METHOD } from "../../../docs/js/v3/valuation.js";
import { feeAprFromBasis, chainlinkUsdFromRound, acceptFreshSpcxbQuote, usableCachedSpcxb, readSpcxbUsd } from "../index.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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

const NOW = 1_800_000_000;
const feed = { pair: "BNB / USD", heartbeat: 27 };

test("Chainlink wrong decimals returns null", () => {
  assert.equal(chainlinkUsdFromRound({
    decimals: 18, description: "BNB / USD", pair: feed.pair,
    answer: 46000000000n, updatedAt: NOW - 10, snapshotTs: NOW, heartbeat: feed.heartbeat
  }), null);
});

test("stale Chainlink returns null", () => {
  assert.equal(chainlinkUsdFromRound({
    decimals: 8, description: "BNB / USD", pair: feed.pair,
    answer: 46000000000n, updatedAt: NOW - (feed.heartbeat + 300 + 1), snapshotTs: NOW, heartbeat: feed.heartbeat
  }), null);
  assert.equal(chainlinkUsdFromRound({
    decimals: 8, description: "BNB / USD", pair: feed.pair,
    answer: 46000000000n, updatedAt: NOW - 10, snapshotTs: NOW, heartbeat: feed.heartbeat
  }), 460);
});

test("a fresh DefiLlama quote with low confidence is rejected", () => {
  assert.equal(acceptFreshSpcxbQuote({ price: 154.5, confidence: 0.89, timestamp: NOW - 10 }, NOW, 154), null);
  assert.equal(acceptFreshSpcxbQuote({ price: "154.5", confidence: 0.95, timestamp: NOW - 10 }, NOW, 154), null);
});

test("an expired or low-confidence SPCXB cache is not used", () => {
  const expired = { priceCache: { spcxb: { usd: 154.5, confidence: 0.95, timestamp: NOW - 24 * 3600 - 1 } } };
  const low = { priceCache: { spcxb: { usd: 154.5, confidence: 0.5, timestamp: NOW - 10 } } };
  assert.equal(usableCachedSpcxb(expired, NOW), null);
  assert.equal(usableCachedSpcxb(low, NOW), null);
});

test("a DefiLlama quote that jumps more than 50 percent is rejected and not cached", async () => {
  const prev = { priceCache: { spcxb: { usd: 100, confidence: 0.95, timestamp: NOW - 10, source: "defillama" } } };
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ coins: { ["bsc:" + SPCXB]: { price: 200, confidence: 0.99, timestamp: NOW - 5 } } })
  });
  const quote = await readSpcxbUsd(prev, NOW, 100, fetchImpl);
  assert.equal(quote.source, "defillama-cached");
  assert.equal(quote.usd, 100);
  assert.equal(quote.cached, true);
  const noCache = await readSpcxbUsd(null, NOW, 100, fetchImpl);
  assert.equal(noCache, null);
});

test("a DefiLlama fetch failure uses a valid recent cache", async () => {
  const prev = { priceCache: { spcxb: { usd: 154.2, confidence: 0.95, timestamp: NOW - 60, source: "defillama" } } };
  const fetchImpl = async () => { throw new Error("offline"); };
  const quote = await readSpcxbUsd(prev, NOW, 150, fetchImpl);
  assert.equal(quote.source, "defillama-cached");
  assert.equal(quote.usd, 154.2);
});

const publishedApr = (lpFees24hUsd, basisUsd) => {
  const value = feeAprFromBasis(lpFees24hUsd, basisUsd);
  return value == null || !Number.isFinite(value) ? null : Number(value.toFixed(4));
};

test("indexer feeApr for every BNB pool and the totals uses aprBasisUsd", () => {
  const dir = mkdtempSync(join(tmpdir(), "bnb-apr-"));
  try {
    const out = join(dir, "v3-stats.json");
    const run = spawnSync(process.execPath, ["--import", "./test/fixtures/bnb-apr-rpc.mjs", "index.mjs"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        ...process.env,
        V3_STATS_NETWORK: "bnb",
        V3_STATS_RPCS: "https://bnb-a.test,https://bnb-b.test",
        V3_STATS_OUT: out,
        V3_STATS_STATE: join(dir, "checkpoint.json"),
        V3_STATS_TO_BLOCK: String(137120115 + 30),
        V3_STATS_BLOCK_HASH: "",
        GITHUB_OUTPUT: ""
      },
      encoding: "utf8",
      timeout: 30000
    });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const snapshot = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(snapshot.chainId, 56);
    assert.ok(snapshot.pools.length > 0);
    let sawDivergentBasis = false;
    for (const pool of snapshot.pools) {
      const expected = publishedApr(pool.fees24h.lpUsd, pool.aprBasisUsd);
      assert.equal(pool.feeApr, expected, pool.address);
      if (pool.tvlUsd !== pool.aprBasisUsd && expected != null) {
        sawDivergentBasis = true;
        assert.notEqual(publishedApr(pool.fees24h.lpUsd, pool.tvlUsd), expected, pool.address);
      }
    }
    assert.equal(sawDivergentBasis, true);
    assert.equal(snapshot.totals.feeApr, publishedApr(snapshot.totals.lpFees24hUsd, snapshot.totals.aprBasisUsd));
    assert.notEqual(
      publishedApr(snapshot.totals.lpFees24hUsd, snapshot.totals.tvlUsd),
      snapshot.totals.feeApr
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

