// Run: node --test scripts/v3-parity/test/*.test.mjs   (Node 20, no dependencies, no network)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
// docs/package.json is not type:module, so the browser module is imported from its text.
const m = await import("data:text/javascript;base64," + Buffer.from(read("docs/js/v3/math.js")).toString("base64"));

// floor(sqrt(1.0001^tick) * 2^96), computed with 90-digit decimals outside this code base.
const SQRT_RATIOS = [
  [-500000, 1101692437043807370n],
  [-50, 79030349367926598376800521321n],
  [50, 79426470787362580746886972460n],
  [100, 79625275426524748796330556127n],
  [250, 80224679980005306637834519094n],
  [500, 81233731461783161732293370114n],
  [1000, 83290069058676223003182343269n],
  [2500, 89776708723587163891445672584n],
  [3000, 92049301871182272007977902844n],
  [50000, 965075977353221155028623082915n],
  [250000, 21246587762933397357449903968194328n],
  [500000, 5697689776495288729098254599936056708424n],
  [738203, 847134979253254120489374995221978814820071391n]
];

// BNB Chain block 141146606, SoneVibe V3 position manager. Amounts are what decreaseLiquidity
// returned (eth_call from the owner, full liquidity), so the contracts are the reference.
const POSITIONS = [
  { id: 3, tickLower: 72440, tickUpper: 74390, liquidity: 228260919581961852376n, sqrtPrice: 3096476103682055564643011048969n, tick: 73317, amounts: [304947439080396284n, 382903058303074601578n] },
  { id: 6, tickLower: -887270, tickUpper: 887270, liquidity: 21255346463300902n, sqrtPrice: 3722720731863430896310494422n, tick: -61161, amounts: [452363248598680120n, 998732223880921n] },
  { id: 7, tickLower: -62150, tickUpper: -59910, liquidity: 3426754627918091836n, sqrtPrice: 3722720731863430896310494422n, tick: -61161, amounts: [4420400394481766328n, 7771183945748902n] },
  // DAI/USDT, tick spacing 1, blocks 141150691 to 141150705. #11 to #15 are 0.005%, #16 is 0.001%.
  { id: 11, tickLower: 4, tickUpper: 14, liquidity: 2348091236619703842077056n, sqrtPrice: 79266984787986523566629867273n, tick: 9, amounts: [492991355036319745040n, 680937028355505327769n] },
  { id: 12, tickLower: -51, tickUpper: 74, liquidity: 1094381871412864177217n, sqrtPrice: 79266984787986523566629867273n, tick: 9, amounts: [3505538384424849107n, 3323233182066730961n] },
  { id: 13, tickLower: 4, tickUpper: 14, liquidity: 26442812457030286852530n, sqrtPrice: 79266984787986523566629867273n, tick: 9, amounts: [5551776583830399049n, 7668309414489915134n] },
  { id: 14, tickLower: 14, tickUpper: 17, liquidity: 182625925772572391809705n, sqrtPrice: 79266984787986523566629867273n, tick: 9, amounts: [27371299370736422876n, 0n] },
  { id: 15, tickLower: 16, tickUpper: 17, liquidity: 71710975061387192777874n, sqrtPrice: 79266984787986523566629867273n, tick: 9, amounts: [3582412925703776052n, 0n] },
  { id: 16, tickLower: 10, tickUpper: 17, liquidity: 346379525257615783683995n, sqrtPrice: 79267880839104301324835888319n, tick: 10, amounts: [120724294600196581799n, 421103631560499973n] }
];

// Out of range, the position holds one token and the price that counts is the nearest edge.
const within = (price, a, b) => (price < a ? a : price > b ? b : price);

test("tick to sqrt price matches high-precision values", () => {
  assert.equal(m.getSqrtRatioAtTick(0), 1n << 96n);
  assert.equal(m.getSqrtRatioAtTick(m.MIN_TICK), m.MIN_SQRT_RATIO);
  assert.equal(m.getSqrtRatioAtTick(m.MAX_TICK), m.MAX_SQRT_RATIO);
  for (const [tick, exact] of SQRT_RATIOS) {
    const got = m.getSqrtRatioAtTick(tick);
    const off = got > exact ? got - exact : exact - got;
    assert.ok(off * 10n ** 9n <= exact, "tick " + tick + ": " + got + " vs " + exact);
  }
});

test("sqrt price to tick is the greatest tick at or below the price", () => {
  const ticks = [m.MIN_TICK, -500000, -61161, -60, -1, 0, 1, 60, 6931, 73317, 500000, m.MAX_TICK - 1];
  for (const tick of ticks) {
    const at = m.getSqrtRatioAtTick(tick);
    assert.equal(m.getTickAtSqrtRatio(at), tick, "at " + tick);
    assert.equal(m.getTickAtSqrtRatio(m.getSqrtRatioAtTick(tick + 1) - 1n), tick, "just below " + (tick + 1));
  }
  assert.throws(() => m.getTickAtSqrtRatio(m.MIN_SQRT_RATIO - 1n));
  assert.throws(() => m.getTickAtSqrtRatio(m.MAX_SQRT_RATIO));
  assert.throws(() => m.getSqrtRatioAtTick(m.MAX_TICK + 1));
});

test("live pool prices give the tick the pool reports", () => {
  for (const p of POSITIONS) assert.equal(m.getTickAtSqrtRatio(p.sqrtPrice), p.tick, "#" + p.id);
});

test("amounts for liquidity equal what the position manager pays out", () => {
  for (const p of POSITIONS) {
    const got = m.amountsForLiquidity(p.sqrtPrice, m.getSqrtRatioAtTick(p.tickLower), m.getSqrtRatioAtTick(p.tickUpper), p.liquidity);
    assert.deepEqual(got, p.amounts, "#" + p.id);
  }
});

test("a position out of range holds one token only", () => {
  const a = m.getSqrtRatioAtTick(-600);
  const b = m.getSqrtRatioAtTick(600);
  const L = 10n ** 18n;
  const below = m.amountsForLiquidity(m.getSqrtRatioAtTick(-1200), a, b, L);
  const above = m.amountsForLiquidity(m.getSqrtRatioAtTick(1200), a, b, L);
  assert.ok(below[0] > 0n && below[1] === 0n);
  assert.ok(above[0] === 0n && above[1] > 0n);
  assert.deepEqual(m.amountsForLiquidity(m.getSqrtRatioAtTick(0), b, a, L), m.amountsForLiquidity(m.getSqrtRatioAtTick(0), a, b, L));
});

test("liquidity from amounts never needs more than the amounts given", () => {
  for (const p of POSITIONS) {
    const a = m.getSqrtRatioAtTick(p.tickLower);
    const b = m.getSqrtRatioAtTick(p.tickUpper);
    const L = m.liquidityForAmounts(p.sqrtPrice, a, b, p.amounts[0], p.amounts[1]);
    const at = within(p.sqrtPrice, a, b);
    assert.ok(L <= p.liquidity && L > 0n, "#" + p.id);
    // The pool rounds what it charges up.
    assert.ok(m.amount0ForLiquidityUp(at, b, L) <= p.amounts[0], "#" + p.id + " token0");
    assert.ok(m.amount1ForLiquidityUp(a, at, L) <= p.amounts[1], "#" + p.id + " token1");
  }
});

test("rounded-up amounts are at most a few wei above the rounded-down ones", () => {
  for (const p of POSITIONS) {
    const a = m.getSqrtRatioAtTick(p.tickLower);
    const b = m.getSqrtRatioAtTick(p.tickUpper);
    const at = within(p.sqrtPrice, a, b);
    const d0 = m.amount0ForLiquidityUp(at, b, p.liquidity) - p.amounts[0];
    const d1 = m.amount1ForLiquidityUp(a, at, p.liquidity) - p.amounts[1];
    assert.ok(d0 >= 0n && d0 <= 2n && d1 >= 0n && d1 <= 1n, "#" + p.id);
  }
});

test("ranges snap outwards to the tick grid and stay inside the V3 bounds", () => {
  assert.deepEqual(m.roundTicks("1", "2", 60, 18, 18), { tickLower: 0, tickUpper: 6960 });
  assert.deepEqual(m.roundTicks("1", "2", 10, 18, 18), { tickLower: 0, tickUpper: 6940 });
  assert.deepEqual(m.usableTicks(200), { min: -887200, max: 887200 });
  assert.deepEqual(m.usableTicks(1), { min: m.MIN_TICK, max: m.MAX_TICK });
  assert.equal(m.alignTick(-61161, 10, false), -61170);
  assert.equal(m.alignTick(-61161, 10, true), -61160);
  assert.ok(Object.is(m.alignTick(-5, 10, true), 0), "no negative zero");
  assert.deepEqual(m.clampRange(-900000, 900000, 60), { lower: -887220, upper: 887220 });
  assert.deepEqual(m.clampRange(120, 120, 60), { lower: 120, upper: 180 });
  assert.throws(() => m.roundTicks("2", "1", 60, 18, 18), /too narrow/);
  assert.throws(() => m.roundTicks("1", "2", 0, 18, 18), /no tick spacing/);
});

test("at spacing 1 a displayed price maps back to its own tick", () => {
  assert.deepEqual(m.roundTicks("1.0004", "1.0014", 1, 18, 18), { tickLower: 4, tickUpper: 14 });
  for (let tick = -200; tick <= 200; tick++) {
    for (const invert of [false, true]) {
      const text = m.formatPriceInput(m.getSqrtRatioAtTick(tick), 18, 18, invert);
      const raw = m.getTickAtSqrtRatio(m.sqrtPriceFromHuman(text, 18, 18, invert));
      assert.equal(m.preferLabeledTick(raw, text, 18, 18, invert), tick, text + (invert ? " inverted" : ""));
    }
  }
});

test("typed prices respect token decimals and direction", () => {
  // 1500 USDC (6) per WETH (18): token1 per token0, and the inverted view of the same price.
  const direct = m.sqrtPriceFromHuman("1500", 18, 6, false);
  assert.ok(Math.abs(m.priceFloat(direct, 18, 6, false) - 1500) < 1e-6);
  const inverted = m.sqrtPriceFromHuman("1500", 6, 18, true);
  assert.ok(Math.abs(m.priceFloat(inverted, 6, 18, true) - 1500) < 1e-6);
  assert.equal(m.sqrtPriceFromHuman("1,5", 18, 18), m.sqrtPriceFromHuman("1.5", 18, 18));
  for (const bad of ["", "0", "-1", "abc", "1e5", null]) assert.throws(() => m.sqrtPriceFromHuman(bad, 18, 18), /greater than 0/);
});

test("slippage rounds the minimum down", () => {
  assert.equal(m.applySlippage(1000000n, 50n), 995000n);
  assert.equal(m.applySlippage(999n, 50n), 994n);
  assert.equal(m.applySlippage(10n ** 18n, 0n), 10n ** 18n);
});

test("prices near 1 keep the decimals that tell ticks apart", () => {
  assert.equal(m.fmtPrice(m.priceFloat(m.getSqrtRatioAtTick(4), 18, 18, false)), "1.0004");
  assert.equal(m.fmtPrice(m.priceFloat(m.getSqrtRatioAtTick(14), 18, 18, false)), "1.0014");
  assert.equal(m.fmtPrice(1.5), "1.50");
  assert.equal(m.fmtPrice(0.001789), "0.001789");
  assert.equal(m.fmtPrice(Infinity), "∞");
});
