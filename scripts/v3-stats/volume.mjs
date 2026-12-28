// Stable-side volume and input-side fees for SoneVibe V3 swaps.
//
// Volume uses the stablecoin leg of each swap, counted once, at $1 per stablecoin
// token (the token's own decimals). It does not use a snapshot or spot price.
// A missing stablecoin leg, or a stable leg of zero, is unpriced: callers count
// it once in unpricedSwaps and must not record the volume or the fee as zero.
// The ETH/USDT pool spot is for TVL only.
//
// The fee token amount is the input times the pool's PoolCreated fee tier / 1_000_000.
// Volume and fee USD share one rule. A usable stablecoin leg sets volume to that
// amount and fee USD to volume × tier / 1_000_000. If that leg cannot be valued,
// neither USD figure is set: the fee stays in the input token and the swap is unpriced
// exactly once. The ETH/USDT spot is not used for either figure.

import { formatUnits, getAddress } from "ethers";
import { STABLE_ANCHOR, NETWORK_STABLES } from "./network.mjs";

export const USDT = "0x55d398326f99059fF775485246999027B3197955";
export const ETH = "0x2170Ed0880ac9A755fd29B2688956BD959F933F8";
// ETH/USDT 0.05% pool. Used for TVL when its spot is usable, not for swap volume or fees.
export const ETH_USDT_POOL = "0x60fD05b76425779c134EF7e2A9A8695D957a102e";

// Same addresses as docs/js/v3/chains.js. Matched by address only.
export const STABLES = STABLE_ANCHOR ? NETWORK_STABLES.map(a => a.toLowerCase()) : [
  "0x55d398326f99059ff775485246999027b3197955", // USDT
  "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", // USDC
  "0xe9e7cea3dedca5984780bafc599bd69add087d56", // BUSD
  "0xc5f0f7b66764f6ec8c8dff7ba683102295e16409", // FDUSD
  "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d", // USD1
  "0x1af3f329e8be154074d8769d1ffa4ee058b1dbc3"  // DAI (Binance-Peg)
];

const lc = (a) => String(a).toLowerCase();

export function isStable(address) {
  return STABLES.includes(lc(address));
}

export function isEth(address) {
  return lc(address) === lc(ETH);
}

// token1 per token0, adjusted for decimals.
export function spotPrice(sqrtPriceX96, decimals0, decimals1) {
  const s = Number(sqrtPriceX96) / 2 ** 96;
  return s * s * 10 ** (decimals0 - decimals1);
}

const POOL_PRICE_SOURCE = /^SoneVibe V3 pool (0x[0-9a-fA-F]{40})$/i;

export function priceSourcePool(source) {
  const match = POOL_PRICE_SOURCE.exec(String(source || ""));
  return match ? match[1] : null;
}

// TVL counts a token only when its USD price is an anchor / known price source,
// or comes from a pool other than the one being valued. A missing source means
// the price was taken from this pool's own spot.
export function tvlPriceUsd({ price, source, poolAddress, knownPrice }) {
  if (price == null || !Number.isFinite(price)) return { usd: null, excluded: false };
  if (knownPrice || source === "stablecoin") return { usd: price, excluded: false };
  const sourcePool = priceSourcePool(source);
  if (sourcePool && lc(sourcePool) !== lc(poolAddress)) return { usd: price, excluded: false };
  if (!sourcePool && source) return { usd: price, excluded: false };
  return { usd: 0, excluded: true };
}

export function poolTvlUsd({
  poolAddress, amount0, amount1, decimals0, decimals1,
  price0, price1, source0, source1, known0, known1
}) {
  if (price0 == null || price1 == null || !Number.isFinite(price0) || !Number.isFinite(price1)) {
    return { tvlUsd: null, excluded: false };
  }
  const side0 = tvlPriceUsd({ price: price0, source: source0, poolAddress, knownPrice: known0 });
  const side1 = tvlPriceUsd({ price: price1, source: source1, poolAddress, knownPrice: known1 });
  const tvlUsd = Number(formatUnits(amount0, decimals0)) * side0.usd
    + Number(formatUnits(amount1, decimals1)) * side1.usd;
  return { tvlUsd, excluded: side0.excluded || side1.excluded };
}

// USDT per 1 ETH, or null when the price must not be used.
//
// Usable for volume and for TVL only when all of the following hold:
//   - the pool address is ETH_USDT_POOL
//   - the tokens are ETH and USDT, either order
//   - liquidity and sqrtPriceX96 are both non-zero
//   - the implied USDT-per-ETH figure is finite and greater than 0
//
// This is that pool's spot at the snapshot block. A trade can move it, so it is
// not manipulation-proof. Null means "unpriced": do not substitute zero, and do
// not fall back to another pool or to a WBNB route for the ETH leg.
export function ethUsdtPrice(pool) {
  if (!pool || lc(pool.address) !== lc(ETH_USDT_POOL)) return null;
  const t0 = lc(pool.token0);
  const t1 = lc(pool.token1);
  const paired = (t0 === lc(ETH) && t1 === lc(USDT)) || (t0 === lc(USDT) && t1 === lc(ETH));
  if (!paired) return null;
  if (typeof pool.liquidity !== "bigint" || typeof pool.sqrtPriceX96 !== "bigint") return null;
  if (pool.liquidity <= 0n || pool.sqrtPriceX96 <= 0n) return null;
  const raw = spotPrice(pool.sqrtPriceX96, pool.decimals0, pool.decimals1);
  const usd = t0 === lc(ETH) ? raw : 1 / raw;
  if (!Number.isFinite(usd) || usd <= 0) return null;
  return usd;
}

function assertSwapShape(amount0, amount1) {
  if (typeof amount0 !== "bigint" || typeof amount1 !== "bigint") throw new Error("Swap amounts must be bigints");
  if (amount0 === 0n && amount1 === 0n) throw new Error("Swap amounts are both zero");
  if (amount0 !== 0n && amount1 !== 0n && (amount0 > 0n) === (amount1 > 0n)) {
    throw new Error("Swap sides have the same sign");
  }
}

// Absolute stablecoin amount counted once.
// One stable side: that side, whether it is the input or the output.
// Two stable sides: the input only, so the two legs are not added together.
// No stable side: both zero. The caller then tries the ETH leg.
export function stableLegs(amount0, amount1, token0, token1) {
  assertSwapShape(amount0, amount1);
  const s0 = isStable(token0);
  const s1 = isStable(token1);
  if (s0 && s1) {
    if (amount0 > 0n) return { stable0: amount0, stable1: 0n };
    if (amount1 > 0n) return { stable0: 0n, stable1: amount1 };
    if (amount0 < 0n) return { stable0: -amount0, stable1: 0n };
    return { stable0: 0n, stable1: amount1 < 0n ? -amount1 : amount1 };
  }
  if (s0) return { stable0: amount0 < 0n ? -amount0 : amount0, stable1: 0n };
  if (s1) return { stable0: 0n, stable1: amount1 < 0n ? -amount1 : amount1 };
  return { stable0: 0n, stable1: 0n };
}

function usd1e18(amount, decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error("Bad decimals");
  if (decimals === 18) return amount;
  if (decimals < 18) return amount * 10n ** BigInt(18 - decimals);
  return amount / 10n ** BigInt(decimals - 18);
}

function feeTier(fee) {
  if (!Number.isInteger(fee) || fee <= 0 || fee >= 1_000_000) throw new Error("Bad fee tier");
  return BigInt(fee);
}

export function recordUnpricedFee(map, quote) {
  if (!quote.unpriced || quote.feeTokenAmount <= 0n) return;
  const addr = getAddress(quote.feeToken);
  const row = map.get(addr) || { amount: 0n, decimals: quote.feeDecimals };
  if (row.decimals !== quote.feeDecimals) throw new Error("Fee token decimals changed for " + addr);
  row.amount += quote.feeTokenAmount;
  map.set(addr, row);
}

export function unpricedFeesByToken(map) {
  const out = {};
  for (const addr of [...map.keys()].sort((a, b) => a.localeCompare(b))) {
    out[addr] = formatUnits(map.get(addr).amount, map.get(addr).decimals);
  }
  return out;
}

// ethPrice is the usable ETH/USDT figure, or null / non-positive when it is not usable.
export function quoteSwap({ amount0, amount1, token0, token1, decimals0, decimals1, fee, ethPrice }) {
  assertSwapShape(amount0, amount1);
  const tier = feeTier(fee);
  const in0 = amount0 > 0n ? amount0 : 0n;
  const in1 = amount1 > 0n ? amount1 : 0n;
  const fee0 = in0 * tier / 1000000n;
  const fee1 = in1 * tier / 1000000n;
  const legs = stableLegs(amount0, amount1, token0, token1);
  const inputSide = in0 > 0n ? 0 : 1;
  const base = {
    in0, in1, fee0, fee1,
    stable0: legs.stable0,
    stable1: legs.stable1,
    inputSide,
    feeToken: inputSide === 0 ? token0 : token1,
    feeTokenAmount: inputSide === 0 ? fee0 : fee1,
    feeDecimals: inputSide === 0 ? decimals0 : decimals1
  };
  // ethPrice is accepted so a snapshot move can be shown to leave the swap unchanged.
  void ethPrice;
  if (isStable(token0) || isStable(token1)) {
    const use0 = legs.stable0 > 0n;
    const stableAmount = use0 ? legs.stable0 : legs.stable1;
    if (stableAmount > 0n) {
      const volume1e18 = usd1e18(stableAmount, use0 ? decimals0 : decimals1);
      const feeValue = volume1e18 * tier / 1000000n;
      const volumeUsd = Number(formatUnits(volume1e18, 18));
      const feeUsd = Number(formatUnits(feeValue, 18));
      if (!Number.isFinite(volumeUsd) || volumeUsd < 0 || !Number.isFinite(feeUsd) || feeUsd < 0) throw new Error("Bad stable value");
      return { ...base, volumeUsd, volume1e18, feeUsd, feeUsd1e18: feeValue, ethUsd: null, unpriced: false };
    }
  }
  return { ...base, volumeUsd: null, volume1e18: null, feeUsd: null, feeUsd1e18: null, ethUsd: null, unpriced: true };
}
