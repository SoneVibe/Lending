import test from "node:test";
import assert from "node:assert/strict";
import { quoteBuyThenSell, swapExactIn, usdtPerSone } from "../../../docs/js/token-curve.js";

const TOKEN0 = "0x55d398326f99059fF775485246999027B3197955";
const TOKEN1 = "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99";

// Pinned read at block 142106991. QuoterV2 for 10 USDT returned the amount and sqrt below, with 0 ticks crossed.
const SNAPSHOT = {
  sqrtPriceX96: 2495253660737669250263870476679n,
  tick: 68999,
  liquidity: 3207358517269101636968093n,
  ticks: [
    { tick: -23000, liquidityNet: 3207358517269101636968093n },
    { tick: 69000, liquidityNet: -3207358517269101636968093n },
  ],
};

test("local buy math matches the pinned QuoterV2 result", () => {
  const buy = swapExactIn(SNAPSHOT, true, 10n * 10n ** 18n);
  assert.equal(buy.amountOut, 9818908502137348259853n);
  assert.equal(buy.sqrtPriceX96After, 2495011114083052540962230878596n);
});

test("sell-back uses the post-buy state, not the pre-buy quote", () => {
  const result = quoteBuyThenSell(SNAPSHOT, TOKEN0, TOKEN1, TOKEN1, TOKEN0, 10n * 10n ** 18n);
  const postBuy = swapExactIn(
    { ...SNAPSHOT, sqrtPriceX96: result.sqrtPriceX96After, tick: 68997, liquidity: SNAPSHOT.liquidity },
    false,
    result.amountOut,
  );
  assert.equal(result.amountOut, 9818908502137348259853n);
  assert.equal(result.sellBackQuote, postBuy.amountOut);
  assert.equal(result.sellBackQuote < 10n * 10n ** 18n, true);
  assert.equal(result.sellBackQuote > 9n * 10n ** 18n, true);
  assert.throws(() => swapExactIn(SNAPSHOT, false, result.amountOut));
});

test("token order flips the swap direction", () => {
  const flipped = quoteBuyThenSell(
    SNAPSHOT,
    TOKEN1,
    TOKEN0,
    TOKEN1,
    TOKEN0,
    10n * 10n ** 18n,
  );
  assert.equal(flipped.amountOut > 0n, true);
  const price = usdtPerSone(SNAPSHOT.sqrtPriceX96, TOKEN0, TOKEN0);
  assert.equal(price > 0.001 && price < 0.0011, true);
});

test("a quote that leaves the initialized range is rejected", () => {
  assert.throws(() => swapExactIn(SNAPSHOT, true, 10n ** 30n));
});

test("a zero-liquidity gap crosses to the next initialized tick", () => {
  const gapped = {
    sqrtPriceX96: 79625275426524748796330556128n,
    tick: 100,
    liquidity: 0n,
    ticks: [
      { tick: -200, liquidityNet: 1000000n },
      { tick: 0, liquidityNet: -1000000n },
      { tick: 200, liquidityNet: 1000000n },
      { tick: 400, liquidityNet: -1000000n },
    ],
  };
  const moved = swapExactIn(gapped, true, 1000n);
  assert.equal(moved.amountOut > 0n, true);
  assert.equal(moved.liquidityAfter > 0n, true);
});
