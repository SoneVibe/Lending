import test from "node:test";
import assert from "node:assert/strict";
import { formatUnits } from "ethers";
import { quoteSwap, ethUsdtPrice, recordUnpricedFee, unpricedFeesByToken, ETH, USDT, ETH_USDT_POOL } from "../volume.mjs";
import { getAddress } from "ethers";

const ONE = 10n ** 18n;
const TOKEN = "0x1111111111111111111111111111111111111111";
const SQRT_2100_RANGE = 2925492121425180345142843008255n;

function ethInUsdtOut() {
  return quoteSwap({
    amount0: ONE,              // 1 ETH into the pool
    amount1: -1900n * ONE,     // 1900 USDT out of the pool
    token0: ETH,
    token1: USDT,
    decimals0: 18,
    decimals1: 18,
    fee: 500,
    ethPrice: 2100
  });
}

test("1 ETH in, 1900 USDT out, ETH spot 2100, fee 500: volume is 1900, fee is 0.0005 ETH, fee USD is 0.95", () => {
  const quote = ethInUsdtOut();
  assert.equal(quote.volumeUsd, 1900);
  assert.equal(quote.unpriced, false);
  assert.equal(formatUnits(quote.fee0, 18), "0.0005");
  assert.equal(quote.feeUsd, 0.95);
  assert.equal(quote.fee1, 0n);
  assert.equal(quote.in0, ONE);
  assert.equal(quote.in1, 0n);
  // The stable output is what gets stored. The input-only checkpoint cannot represent it.
  assert.equal(quote.stable0, 0n);
  assert.equal(quote.stable1, 1900n * ONE);
  // The fee token is the ETH input, not 0.95 USDT of token units. 0.95 is the USD value of that 0.0005 ETH
  // at this swap's own rate, 1900 USDT out / 1 ETH in.
  assert.notEqual(quote.volumeUsd, 2100);
  assert.notEqual(quote.fee0, 1900n * ONE * 500n / 1000000n);
});

test("changing the snapshot ETH price from 1900 to 2100 does not change the historical fee", () => {
  const at = (ethPrice) => quoteSwap({
    amount0: ONE,
    amount1: -1900n * ONE,
    token0: ETH,
    token1: USDT,
    decimals0: 18,
    decimals1: 18,
    fee: 500,
    ethPrice
  });
  const low = at(1900);
  const high = at(2100);
  assert.equal(low.volumeUsd, 1900);
  assert.equal(high.volumeUsd, 1900);
  assert.equal(formatUnits(low.fee0, 18), "0.0005");
  assert.equal(formatUnits(high.fee0, 18), "0.0005");
  assert.equal(low.feeUsd, 0.95);
  assert.equal(high.feeUsd, 0.95);
  // TVL of the same 1 ETH balance follows the snapshot price. The fee does not.
  const tvl = (ethPrice) => 1 * ethPrice;
  assert.equal(tvl(1900), 1900);
  assert.equal(tvl(2100), 2100);
  assert.notEqual(tvl(1900), tvl(2100));
});

test("a non-stablecoin input is not priced from the closing spot when a stablecoin output exists", () => {
  const quote = ethInUsdtOut();
  assert.equal(quote.volumeUsd, 1900);
  assert.equal(Number(formatUnits(quote.in0, 18)) * 2100, 2100);
});

test("an unpriced swap increments unpricedSwaps once and is left out of both USD figures", () => {
  const base = {
    amount0: 2n * ONE,
    amount1: -ONE,
    token0: TOKEN,
    token1: ETH,
    decimals0: 18,
    decimals1: 18,
    fee: 3000
  };
  const bucket = () => ({ swaps: 0, unpricedSwaps: 0, volumeUsd: 0, feesUsd: 0, fees: new Map() });
  const add = (row, quote) => {
    row.swaps += 1;
    if (quote.unpriced) {
      row.unpricedSwaps += 1;
      recordUnpricedFee(row.fees, quote);
      return;
    }
    row.volumeUsd += quote.volumeUsd;
    row.feesUsd += quote.feeUsd;
  };
  const day = bucket();
  for (const ethPrice of [1900, 2100]) {
    const quote = quoteSwap({ ...base, ethPrice });
    assert.equal(quote.volumeUsd, null);
    assert.equal(quote.feeUsd, null);
    assert.equal(quote.unpriced, true);
    assert.equal(formatUnits(quote.feeTokenAmount, 18), "0.006");
    assert.notEqual(quote.feeUsd, 0);
    assert.notEqual(quote.volumeUsd, 0);
  }
  add(day, quoteSwap({ ...base, ethPrice: 2100 }));
  add(day, ethInUsdtOut());
  assert.equal(day.swaps, 2);
  assert.equal(day.unpricedSwaps, 1);
  assert.equal(day.volumeUsd, 1900);
  assert.equal(day.feesUsd, 0.95);
  assert.deepEqual(unpricedFeesByToken(day.fees), { [getAddress(TOKEN)]: "0.006" });

  const unpriced = quoteSwap({ ...base, ethPrice: null });
  assert.equal(unpriced.volumeUsd, null);
  assert.equal(unpriced.unpriced, true);
  assert.notEqual(unpriced.volumeUsd, 0);

  const zeroPrice = quoteSwap({ ...base, ethPrice: 0 });
  assert.equal(zeroPrice.unpriced, true);
  assert.equal(zeroPrice.volumeUsd, null);
});

test("a stable leg of zero is unpriced, not priced at zero", () => {
  const zeroStable = quoteSwap({
    amount0: ONE,
    amount1: 0n,
    token0: ETH,
    token1: USDT,
    decimals0: 18,
    decimals1: 18,
    fee: 500,
    ethPrice: 2100
  });
  assert.equal(zeroStable.unpriced, true);
  assert.equal(zeroStable.volumeUsd, null);
  assert.equal(zeroStable.feeUsd, null);
  assert.notEqual(zeroStable.volumeUsd, 0);
  assert.notEqual(zeroStable.feeUsd, 0);
  assert.equal(formatUnits(zeroStable.feeTokenAmount, 18), "0.0005");
  const row = { swaps: 0, unpricedSwaps: 0, volumeUsd: 0, feesUsd: 0 };
  row.swaps += 1;
  if (zeroStable.unpriced) row.unpricedSwaps += 1;
  else { row.volumeUsd += zeroStable.volumeUsd; row.feesUsd += zeroStable.feeUsd; }
  assert.equal(row.unpricedSwaps, 1);
  assert.equal(row.volumeUsd, 0);
  assert.equal(row.feesUsd, 0);
});

test("stablecoin decimals are respected and a stablecoin input is counted once", () => {
  const six = quoteSwap({
    amount0: ONE,
    amount1: -1900n * 10n ** 6n,
    token0: ETH,
    token1: USDT,
    decimals0: 18,
    decimals1: 6,
    fee: 500,
    ethPrice: 2100
  });
  assert.equal(six.volumeUsd, 1900);

  const stableIn = quoteSwap({
    amount0: -ONE,
    amount1: 1900n * ONE,
    token0: ETH,
    token1: USDT,
    decimals0: 18,
    decimals1: 18,
    fee: 500,
    ethPrice: 2100
  });
  assert.equal(stableIn.volumeUsd, 1900);
  assert.equal(formatUnits(stableIn.fee1, 18), "0.95");
  assert.equal(stableIn.fee0, 0n);
});

test("ETH/USDT spot is usable only for that pool with liquidity and a positive price", () => {
  const usable = ethUsdtPrice({
    address: ETH_USDT_POOL,
    token0: ETH,
    token1: USDT,
    liquidity: 1n,
    sqrtPriceX96: SQRT_2100_RANGE,
    decimals0: 18,
    decimals1: 18
  });
  assert.ok(usable > 1000 && usable < 10000);

  assert.equal(ethUsdtPrice({
    address: ETH_USDT_POOL,
    token0: ETH,
    token1: USDT,
    liquidity: 0n,
    sqrtPriceX96: SQRT_2100_RANGE,
    decimals0: 18,
    decimals1: 18
  }), null);
  assert.equal(ethUsdtPrice({
    address: ETH_USDT_POOL,
    token0: ETH,
    token1: USDT,
    liquidity: 1n,
    sqrtPriceX96: 0n,
    decimals0: 18,
    decimals1: 18
  }), null);
  assert.equal(ethUsdtPrice({
    address: TOKEN,
    token0: ETH,
    token1: USDT,
    liquidity: 1n,
    sqrtPriceX96: SQRT_2100_RANGE,
    decimals0: 18,
    decimals1: 18
  }), null);
  assert.equal(ethUsdtPrice(null), null);
});
