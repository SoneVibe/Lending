/* Read-only SONEVIBE launch-curve math. No DOM and no RPC.
   Swap steps follow Uniswap V3 exact-input math. Tests: scripts/v3-parity/test/token-curve.test.mjs. */

import {
  Q96,
  getSqrtRatioAtTick,
  getTickAtSqrtRatio,
  mulDiv,
} from "./v3/math.js";

export const FEE_PIPS = 10000n;
export const FEE_DENOM = 1000000n;

function mulDivRoundingUp(a, b, denominator) {
  const product = a * b;
  const result = product / denominator;
  return product % denominator === 0n ? result : result + 1n;
}

function divRoundingUp(a, b) {
  return a % b === 0n ? a / b : a / b + 1n;
}

export function getAmount0Delta(sqrtA, sqrtB, liquidity, roundUp) {
  if (sqrtA > sqrtB) {
    const swap = sqrtA;
    sqrtA = sqrtB;
    sqrtB = swap;
  }
  if (sqrtA <= 0n) throw new Error("sqrt price is zero");
  const numerator1 = liquidity << 96n;
  const numerator2 = sqrtB - sqrtA;
  if (roundUp) return divRoundingUp(mulDivRoundingUp(numerator1, numerator2, sqrtB), sqrtA);
  return mulDiv(numerator1, numerator2, sqrtB) / sqrtA;
}

export function getAmount1Delta(sqrtA, sqrtB, liquidity, roundUp) {
  if (sqrtA > sqrtB) {
    const swap = sqrtA;
    sqrtA = sqrtB;
    sqrtB = swap;
  }
  if (roundUp) return mulDivRoundingUp(liquidity, sqrtB - sqrtA, Q96);
  return mulDiv(liquidity, sqrtB - sqrtA, Q96);
}

function getNextSqrtPriceFromAmount0RoundingUp(sqrtPX96, liquidity, amount, add) {
  if (amount === 0n) return sqrtPX96;
  const numerator1 = liquidity << 96n;
  if (add) {
    const product = amount * sqrtPX96;
    if (product / amount === sqrtPX96) {
      const denominator = numerator1 + product;
      if (denominator >= numerator1) return mulDivRoundingUp(numerator1, sqrtPX96, denominator);
    }
    return divRoundingUp(numerator1, numerator1 / sqrtPX96 + amount);
  }
  const product = amount * sqrtPX96;
  if (product / amount !== sqrtPX96 || numerator1 <= product) throw new Error("price underflow");
  return mulDivRoundingUp(numerator1, sqrtPX96, numerator1 - product);
}

function getNextSqrtPriceFromAmount1RoundingDown(sqrtPX96, liquidity, amount, add) {
  if (add) {
    const quotient = amount <= (1n << 160n) - 1n
      ? (amount << 96n) / liquidity
      : mulDiv(amount, Q96, liquidity);
    return sqrtPX96 + quotient;
  }
  const quotient = amount <= (1n << 160n) - 1n
    ? divRoundingUp(amount << 96n, liquidity)
    : mulDivRoundingUp(amount, Q96, liquidity);
  if (sqrtPX96 <= quotient) throw new Error("price overflow");
  return sqrtPX96 - quotient;
}

function getNextSqrtPriceFromInput(sqrtPX96, liquidity, amountIn, zeroForOne) {
  if (sqrtPX96 <= 0n || liquidity <= 0n) throw new Error("empty pool state");
  return zeroForOne
    ? getNextSqrtPriceFromAmount0RoundingUp(sqrtPX96, liquidity, amountIn, true)
    : getNextSqrtPriceFromAmount1RoundingDown(sqrtPX96, liquidity, amountIn, true);
}

function nextInitializedTick(ticks, tick, zeroForOne) {
  if (zeroForOne) {
    let found = null;
    for (let i = 0; i < ticks.length; i++) {
      if (ticks[i].tick <= tick && (found === null || ticks[i].tick > found.tick)) found = ticks[i];
    }
    return found;
  }
  let found = null;
  for (let i = 0; i < ticks.length; i++) {
    if (ticks[i].tick > tick && (found === null || ticks[i].tick < found.tick)) found = ticks[i];
  }
  return found;
}

export function swapExactIn(state, zeroForOne, amountIn) {
  if (amountIn <= 0n) throw new Error("amount must be positive");
  let sqrtPriceX96 = state.sqrtPriceX96;
  let tick = state.tick;
  let liquidity = state.liquidity;
  let remaining = amountIn;
  let amountOut = 0n;
  let steps = 0;
  const ticks = state.ticks || [];
  while (remaining > 0n) {
    steps += 1;
    if (steps > 256) throw new Error("swap did not finish");
    const next = nextInitializedTick(ticks, tick, zeroForOne);
    if (liquidity === 0n) {
      if (!next) throw new Error("quote left the initialized range");
      const gapTarget = getSqrtRatioAtTick(next.tick);
      if (zeroForOne ? gapTarget < sqrtPriceX96 : gapTarget > sqrtPriceX96) sqrtPriceX96 = gapTarget;
      liquidity = zeroForOne ? liquidity - next.liquidityNet : liquidity + next.liquidityNet;
      if (liquidity < 0n) throw new Error("liquidity underflow");
      tick = zeroForOne ? next.tick - 1 : next.tick;
      continue;
    }
    const targetTick = next ? next.tick : (zeroForOne ? -887272 : 887272);
    const targetSqrt = getSqrtRatioAtTick(targetTick);
    const amountRemainingLessFee = mulDiv(remaining, FEE_DENOM - FEE_PIPS, FEE_DENOM);
    const sqrtNext = getNextSqrtPriceFromInput(sqrtPriceX96, liquidity, amountRemainingLessFee, zeroForOne);
    const reachedTarget = zeroForOne ? sqrtNext <= targetSqrt : sqrtNext >= targetSqrt;
    const sqrtAfter = reachedTarget ? targetSqrt : sqrtNext;
    const amountInStep = zeroForOne
      ? getAmount0Delta(sqrtAfter, sqrtPriceX96, liquidity, true)
      : getAmount1Delta(sqrtPriceX96, sqrtAfter, liquidity, true);
    const amountOutStep = zeroForOne
      ? getAmount1Delta(sqrtAfter, sqrtPriceX96, liquidity, false)
      : getAmount0Delta(sqrtPriceX96, sqrtAfter, liquidity, false);
    let feeAmount;
    if (!reachedTarget) {
      feeAmount = remaining - amountInStep;
      remaining = 0n;
    } else {
      feeAmount = mulDivRoundingUp(amountInStep, FEE_PIPS, FEE_DENOM - FEE_PIPS);
      remaining -= amountInStep + feeAmount;
    }
    amountOut += amountOutStep;
    sqrtPriceX96 = sqrtAfter;
    if (reachedTarget) {
      if (!next) throw new Error("quote left the initialized range");
      liquidity = zeroForOne ? liquidity - next.liquidityNet : liquidity + next.liquidityNet;
      if (liquidity < 0n) throw new Error("liquidity underflow");
      tick = zeroForOne ? next.tick - 1 : next.tick;
    } else {
      tick = getTickAtSqrtRatio(sqrtPriceX96);
    }
  }
  if (ticks.length) {
    let minTick = ticks[0].tick;
    let maxTick = ticks[0].tick;
    for (let i = 1; i < ticks.length; i++) {
      if (ticks[i].tick < minTick) minTick = ticks[i].tick;
      if (ticks[i].tick > maxTick) maxTick = ticks[i].tick;
    }
    if (tick < minTick || tick >= maxTick) throw new Error("quote left the initialized range");
  }
  return { amountOut, sqrtPriceX96After: sqrtPriceX96, liquidityAfter: liquidity, tickAfter: tick };
}

export function quoteBuyThenSell(state, token0, token1, token, quote, amountQuoteIn) {
  const tokenIs1 = token.toLowerCase() === token1.toLowerCase() && quote.toLowerCase() === token0.toLowerCase();
  const tokenIs0 = token.toLowerCase() === token0.toLowerCase() && quote.toLowerCase() === token1.toLowerCase();
  if (!tokenIs1 && !tokenIs0) throw new Error("pool tokens do not match");
  const buyZeroForOne = tokenIs1;
  const buy = swapExactIn(state, buyZeroForOne, amountQuoteIn);
  const afterBuy = {
    sqrtPriceX96: buy.sqrtPriceX96After,
    tick: buy.tickAfter,
    liquidity: buy.liquidityAfter,
    ticks: state.ticks,
  };
  const sell = swapExactIn(afterBuy, !buyZeroForOne, buy.amountOut);
  return {
    amountOut: buy.amountOut,
    sqrtPriceX96After: buy.sqrtPriceX96After,
    sellBackQuote: sell.amountOut,
    sellSqrtPriceX96After: sell.sqrtPriceX96After,
  };
}

export function usdtPerSone(sqrtPriceX96, token0, quote) {
  const sqrt = Number(sqrtPriceX96) / 2 ** 96;
  const token1PerToken0 = sqrt * sqrt;
  if (!(token1PerToken0 > 0)) return NaN;
  return quote.toLowerCase() === token0.toLowerCase() ? 1 / token1PerToken0 : token1PerToken0;
}
