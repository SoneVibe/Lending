/* SoneVibe DEX V3: price, tick and liquidity math shared by every network.
   Pure functions: no DOM, no RPC, no chain settings.
   Generated from docs/js/v3.js by scripts/v3-parity/extract-math.py. No page loads this file yet. */

export const MIN_TICK = -887272;
export const MAX_TICK = 887272;
export const MIN_SQRT_RATIO = 4295128739n;
export const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;
export const Q96 = 1n << 96n;
export const MAX_UINT256 = (1n << 256n) - 1n;

// ---------------------------------------------------------------------------
// Tick math. Port of Uniswap v3-core 1.0.0 TickMath. Integer only, so the ticks we send match the contracts.
// ---------------------------------------------------------------------------
export function getSqrtRatioAtTick(tick) {
  const absTick = tick < 0 ? -tick : tick;
  if (absTick > MAX_TICK) throw new Error("Tick is outside the V3 range.");
  let ratio = (absTick & 0x1) !== 0
    ? 0xfffcb933bd6fad37aa2d162d1a594001n
    : 0x100000000000000000000000000000000n;
  if (absTick & 0x2) ratio = (ratio * 0xfff97272373d413259a46990580e213an) >> 128n;
  if (absTick & 0x4) ratio = (ratio * 0xfff2e50f5f656932ef12357cf3c7fdccn) >> 128n;
  if (absTick & 0x8) ratio = (ratio * 0xffe5caca7e10e4e61c3624eaa0941cd0n) >> 128n;
  if (absTick & 0x10) ratio = (ratio * 0xffcb9843d60f6159c9db58835c926644n) >> 128n;
  if (absTick & 0x20) ratio = (ratio * 0xff973b41fa98c081472e6896dfb254c0n) >> 128n;
  if (absTick & 0x40) ratio = (ratio * 0xff2ea16466c96a3843ec78b326b52861n) >> 128n;
  if (absTick & 0x80) ratio = (ratio * 0xfe5dee046a99a2a811c461f1969c3053n) >> 128n;
  if (absTick & 0x100) ratio = (ratio * 0xfcbe86c7900a88aedcffc83b479aa3a4n) >> 128n;
  if (absTick & 0x200) ratio = (ratio * 0xf987a7253ac413176f2b074cf7815e54n) >> 128n;
  if (absTick & 0x400) ratio = (ratio * 0xf3392b0822b70005940c7a398e4b70f3n) >> 128n;
  if (absTick & 0x800) ratio = (ratio * 0xe7159475a2c29b7443b29c7fa6e889d9n) >> 128n;
  if (absTick & 0x1000) ratio = (ratio * 0xd097f3bdfd2022b8845ad8f792aa5825n) >> 128n;
  if (absTick & 0x2000) ratio = (ratio * 0xa9f746462d870fdf8a65dc1f90e061e5n) >> 128n;
  if (absTick & 0x4000) ratio = (ratio * 0x70d869a156d2a1b890bb3df62baf32f7n) >> 128n;
  if (absTick & 0x8000) ratio = (ratio * 0x31be135f97d08fd981231505542fcfa6n) >> 128n;
  if (absTick & 0x10000) ratio = (ratio * 0x9aa508b5b7a84e1c677de54f3e99bc9n) >> 128n;
  if (absTick & 0x20000) ratio = (ratio * 0x5d6af8dedb81196699c329225ee604n) >> 128n;
  if (absTick & 0x40000) ratio = (ratio * 0x2216e584f5fa1ea926041bedfe98n) >> 128n;
  if (absTick & 0x80000) ratio = (ratio * 0x48a170391f7dc42444e8fa2n) >> 128n;
  if (tick > 0) ratio = MAX_UINT256 / ratio;
  const remainder = ratio % (1n << 32n);
  return (ratio >> 32n) + (remainder === 0n ? 0n : 1n);
}

export function floorLog2(value) {
  if (value <= 0n) throw new Error("Cannot take log of 0.");
  let n = value;
  let acc = 0n;
  for (const shift of [256n, 128n, 64n, 32n, 16n, 8n, 4n, 2n, 1n]) {
    if (n >= (1n << shift)) {
      n >>= shift;
      acc += shift;
    }
  }
  return acc;
}

export function getTickAtSqrtRatio(sqrtPriceX96) {
  if (sqrtPriceX96 < MIN_SQRT_RATIO || sqrtPriceX96 >= MAX_SQRT_RATIO) {
    throw new Error("Price is outside the V3 range.");
  }
  const ratio = sqrtPriceX96 << 32n;
  const msb = floorLog2(ratio);
  let r = msb >= 128n ? ratio >> (msb - 127n) : ratio << (127n - msb);
  let log2 = (msb - 128n) << 64n;
  for (let i = 0; i < 14; i++) {
    r = (r * r) >> 127n;
    const f = r >> 128n;
    log2 = log2 | (f << BigInt(63 - i));
    if (i < 13) r = r >> f;
  }
  const logSqrt = log2 * 255738958999603826347141n;
  const tickLow = Number((logSqrt - 3402992956809132418596140100660247210n) >> 128n);
  const tickHi = Number((logSqrt + 291339464771989622907027621153398088495n) >> 128n);
  if (tickLow === tickHi) return tickLow;
  return getSqrtRatioAtTick(tickHi) <= sqrtPriceX96 ? tickHi : tickLow;
}

// ---------------------------------------------------------------------------
// Prices typed by the user.
// ---------------------------------------------------------------------------
export function isqrt(value) {
  if (value < 0n) throw new Error("Square root of a negative number.");
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + value / x) / 2n;
  }
  return x;
}

export function parsePositiveDecimal(text) {
  const raw = String(text == null ? "" : text).trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(raw)) return null;
  const [whole, frac = ""] = raw.split(".");
  if (frac.length > 36) return null;
  const digits = (whole + frac).replace(/^0+/, "") || "0";
  const num = BigInt(digits);
  if (num === 0n) return null;
  const den = 10n ** BigInt(frac.length);
  return { num, den };
}

// `text` is token1 per token0, or token0 per token1 when `invert` is true.
export function sqrtPriceFromHuman(text, decimals0, decimals1, invert) {
  const parsed = parsePositiveDecimal(text);
  if (!parsed) throw new Error("Enter a price greater than 0.");
  const exp = decimals1 - decimals0;
  let num = invert ? parsed.den : parsed.num;
  let den = invert ? parsed.num : parsed.den;
  if (exp >= 0) num *= 10n ** BigInt(exp);
  else den *= 10n ** BigInt(-exp);
  const target = num << 192n;
  let root = isqrt(target / den);
  while ((root + 1n) * (root + 1n) * den <= target) root += 1n;
  while (root > 0n && root * root * den > target) root -= 1n;
  return root;
}

// Comparable price text: thousands separators removed, one decimal comma
// accepted, trailing zeros dropped. "1.000400" and "1.0004" are the same key.
export function priceKey(text) {
  let raw = String(text == null ? "" : text).trim();
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw)) raw = raw.replace(/,/g, "");
  else raw = raw.replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(raw)) return raw;
  if (raw.includes(".")) raw = raw.replace(/0+$/, "").replace(/\.$/, "");
  return raw.replace(/^0+(?=\d)/, "");
}

// formatSig keeps 6 significant digits. Near 1 that rounds 1.00040006 down to
// 1.0004, which is still inside the previous tick. When the typed text is that
// label, keep the tick the label belongs to. Callers use this only for
// tick spacing 1; wider spacing keeps flooring and ceiling as before.
export function preferLabeledTick(tick, text, decimals0, decimals1, invert) {
  if (tick >= MAX_TICK) return tick;
  const next = priceKey(formatPrice(getSqrtRatioAtTick(tick + 1), decimals0, decimals1, invert));
  return next === priceKey(text) ? tick + 1 : tick;
}

export function usableTicks(spacing) {
  const min = Math.ceil(MIN_TICK / spacing) * spacing;
  const max = Math.floor(MAX_TICK / spacing) * spacing;
  return { min, max };
}

export function roundTicks(minText, maxText, spacing, decimals0, decimals1) {
  if (!spacing || spacing <= 0) throw new Error("This fee tier has no tick spacing.");
  const sqrtMin = sqrtPriceFromHuman(minText, decimals0, decimals1);
  const sqrtMax = sqrtPriceFromHuman(maxText, decimals0, decimals1);
  let lower = getTickAtSqrtRatio(sqrtMin);
  let upper = getTickAtSqrtRatio(sqrtMax);
  // Spacing 1 cannot hide a 1-tick rounding error. Wider tiers still snap
  // onto their existing grid, so those ranges stay the same.
  if (spacing === 1) {
    lower = preferLabeledTick(lower, minText, decimals0, decimals1, false);
    upper = preferLabeledTick(upper, maxText, decimals0, decimals1, false);
  }
  lower = Math.floor(lower / spacing) * spacing;
  upper = Math.ceil(upper / spacing) * spacing;
  const bounds = usableTicks(spacing);
  if (lower < bounds.min) lower = bounds.min;
  if (upper > bounds.max) upper = bounds.max;
  if (upper <= lower) throw new Error("Price range is too narrow for this fee tier.");
  return { tickLower: lower, tickUpper: upper };
}

export function alignTick(tick, spacing, up) {
  const aligned = (up ? Math.ceil(tick / spacing) : Math.floor(tick / spacing)) * spacing;
  return aligned === 0 ? 0 : aligned;
}

export function clampRange(lower, upper, spacing) {
  const bounds = usableTicks(spacing);
  let lo = Math.max(bounds.min, Math.min(lower, bounds.max - spacing));
  let hi = Math.min(bounds.max, Math.max(upper, bounds.min + spacing));
  if (hi <= lo) hi = lo + spacing;
  return { lower: lo, upper: hi };
}

// ---------------------------------------------------------------------------
// Price display.
// ---------------------------------------------------------------------------
export function formatRatio(num, den, places) {
  if (den === 0n) return "—";
  if (num === 0n) return "0";
  let digits = places;
  while (digits <= 18) {
    const scale = 10n ** BigInt(digits);
    const scaled = (num * scale) / den;
    if (scaled !== 0n) {
      const whole = scaled / scale;
      const frac = (scaled % scale).toString().padStart(digits, "0").replace(/0+$/, "");
      return frac ? whole.toString() + "." + frac : whole.toString();
    }
    digits += 4;
  }
  return "< 0.000000000000000001";
}

// Human price as an exact ratio: token1 per token0, or token0 per token1 when inverted.
export function priceRatio(sqrtPrice, decimals0, decimals1, invert) {
  const exp = decimals0 - decimals1;
  let num = sqrtPrice * sqrtPrice;
  let den = 1n << 192n;
  if (exp >= 0) num *= 10n ** BigInt(exp);
  else den *= 10n ** BigInt(-exp);
  return invert ? { num: den, den: num } : { num, den };
}

// Rounds a positive ratio to `sig` significant digits for display.
export function formatSig(num, den, sig) {
  if (den === 0n || num === 0n) return "0";
  const digits = sig || 6;
  let shift = 0;
  let whole = num / den;
  if (whole > 0n) {
    shift = whole.toString().length - digits;
  } else {
    let probe = num * 10n;
    let zeros = 0;
    while (probe / den === 0n && zeros < 60) { probe *= 10n; zeros += 1; }
    shift = -(zeros + digits);
  }
  let scaled;
  if (shift >= 0) {
    scaled = (num + (den * (10n ** BigInt(shift))) / 2n) / (den * (10n ** BigInt(shift)));
    return (scaled * (10n ** BigInt(shift))).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  const scale = 10n ** BigInt(-shift);
  scaled = (num * scale + den / 2n) / den;
  let text = scaled.toString().padStart(-shift + 1, "0");
  const intPart = text.slice(0, text.length + shift) || "0";
  const frac = text.slice(text.length + shift).replace(/0+$/, "");
  const intText = intPart.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? intText + "." + frac : intText;
}

export function formatPrice(sqrtPrice, decimals0, decimals1, invert) {
  const r = priceRatio(sqrtPrice, decimals0, decimals1, invert);
  return formatSig(r.num, r.den, 6);
}

// Plain number text (no thousands separators) suitable for an input field.
export function formatPriceInput(sqrtPrice, decimals0, decimals1, invert) {
  return formatPrice(sqrtPrice, decimals0, decimals1, invert).replace(/,/g, "");
}

export function formatHumanPrice(tick, decimals0, decimals1, invert) {
  return formatPrice(getSqrtRatioAtTick(tick), decimals0, decimals1, invert);
}

export function priceFloat(sqrtPrice, decimals0, decimals1, invert) {
  const s = Number(sqrtPrice) / 2 ** 96;
  const p = s * s * 10 ** (decimals0 - decimals1);
  return invert ? 1 / p : p;
}

export function tickFloat(sqrtPrice) {
  return 2 * Math.log(Number(sqrtPrice) / 2 ** 96) / Math.log(1.0001);
}

// Display price: 2 decimals at or above 1 (e.g. 547.70), 4 significant digits below 1 (e.g. 0.001789).
export function fmtFloat(value) {
  if (value === Infinity) return "∞";
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1e9) return value.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
  if (value >= 1) return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (value < 1e-8) return "<0.00000001";
  const digits = Math.min(20, Math.max(4, 3 - Math.floor(Math.log10(value))));
  return value.toFixed(digits);
}

// Two decimals hide a 1-tick move when the price is within about 1% of 1
// (1.0004 and 1.0014 both become 1.00). Add decimals until the shown price is
// within half a tick. Prices outside that band, including 2.00 and 547.70, keep fmtFloat.
export function fmtPrice(value) {
  if (!(value >= 1 && value < 1.01)) return fmtFloat(value);
  const halfTick = value * 0.00005;
  let digits = 2;
  while (digits < 8 && Math.abs(value - Number(value.toFixed(digits))) > halfTick) digits += 1;
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: digits });
}

// ---------------------------------------------------------------------------
// Liquidity amounts. v3-periphery LiquidityAmounts, plus the rounded-up variants the pool charges on mint.
// ---------------------------------------------------------------------------
export function mulDiv(a, b, denominator) {
  return (a * b) / denominator;
}

export function divUp(a, b) {
  return (a + b - 1n) / b;
}

export function amount0ForLiquidityUp(sqrtA, sqrtB, liquidity) {
  if (sqrtA > sqrtB) { const swap = sqrtA; sqrtA = sqrtB; sqrtB = swap; }
  return divUp(divUp((liquidity << 96n) * (sqrtB - sqrtA), sqrtB), sqrtA);
}

export function amount1ForLiquidityUp(sqrtA, sqrtB, liquidity) {
  if (sqrtA > sqrtB) { const swap = sqrtA; sqrtA = sqrtB; sqrtB = swap; }
  return divUp(liquidity * (sqrtB - sqrtA), Q96);
}

// Rounds an integer amount up to `sig` significant digits (keeps linked inputs readable).
export function ceilSig(amount, sig) {
  const len = amount.toString().length;
  if (len <= sig) return amount;
  const factor = 10n ** BigInt(len - sig);
  return divUp(amount, factor) * factor;
}

export function getAmount0ForLiquidity(sqrtA, sqrtB, liquidity) {
  if (sqrtA > sqrtB) { const swap = sqrtA; sqrtA = sqrtB; sqrtB = swap; }
  return mulDiv(liquidity << 96n, sqrtB - sqrtA, sqrtB) / sqrtA;
}

export function getAmount1ForLiquidity(sqrtA, sqrtB, liquidity) {
  if (sqrtA > sqrtB) { const swap = sqrtA; sqrtA = sqrtB; sqrtB = swap; }
  return mulDiv(liquidity, sqrtB - sqrtA, Q96);
}

export function getLiquidityForAmount0(sqrtA, sqrtB, amount0) {
  if (sqrtA > sqrtB) { const swap = sqrtA; sqrtA = sqrtB; sqrtB = swap; }
  const intermediate = mulDiv(sqrtA, sqrtB, Q96);
  return mulDiv(amount0, intermediate, sqrtB - sqrtA);
}

export function getLiquidityForAmount1(sqrtA, sqrtB, amount1) {
  if (sqrtA > sqrtB) { const swap = sqrtA; sqrtA = sqrtB; sqrtB = swap; }
  return mulDiv(amount1, Q96, sqrtB - sqrtA);
}

export function liquidityForAmounts(sqrtPrice, sqrtA, sqrtB, amount0, amount1) {
  if (sqrtA > sqrtB) { const swap = sqrtA; sqrtA = sqrtB; sqrtB = swap; }
  if (sqrtPrice <= sqrtA) return getLiquidityForAmount0(sqrtA, sqrtB, amount0);
  if (sqrtPrice >= sqrtB) return getLiquidityForAmount1(sqrtA, sqrtB, amount1);
  const from0 = getLiquidityForAmount0(sqrtPrice, sqrtB, amount0);
  const from1 = getLiquidityForAmount1(sqrtA, sqrtPrice, amount1);
  return from0 < from1 ? from0 : from1;
}

export function amountsForLiquidity(sqrtPrice, sqrtA, sqrtB, liquidity) {
  if (sqrtA > sqrtB) { const swap = sqrtA; sqrtA = sqrtB; sqrtB = swap; }
  if (sqrtPrice <= sqrtA) return [getAmount0ForLiquidity(sqrtA, sqrtB, liquidity), 0n];
  if (sqrtPrice >= sqrtB) return [0n, getAmount1ForLiquidity(sqrtA, sqrtB, liquidity)];
  return [
    getAmount0ForLiquidity(sqrtPrice, sqrtB, liquidity),
    getAmount1ForLiquidity(sqrtA, sqrtPrice, liquidity)
  ];
}

export function applySlippage(amount, bps) {
  return amount * (10000n - bps) / 10000n;
}
