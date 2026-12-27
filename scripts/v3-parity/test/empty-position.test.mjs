// Unburned empty V3 NFTs (liquidity === 0n) can take increaseLiquidity when the pool is initialized.
// Run: node --test scripts/v3-parity/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const app = read("docs/js/v3/app.js");
const math = await import("data:text/javascript;base64," + Buffer.from(read("docs/js/v3/math.js")).toString("base64"));
const { CHAINS } = await import("data:text/javascript;base64," + Buffer.from(read("docs/js/v3/chains.js")).toString("base64"));

// BNB Chain empty NFT #5: ETH/USDT 0.05%, ticks 68020–76970, liquidity 0. Pool stays initialized.
const EMPTY = {
  tokenId: 5n,
  tickLower: 68020,
  tickUpper: 76970,
  liquidity: 0n,
  poolAddress: "0x60fD05b76425779c134EF7e2A9A8695D957a102e",
  sqrtPrice: 3150696327467558990945417814394n,
  fees: [0n, 0n],
  meta0: { address: "0x2170Ed0880ac9A755fd29B2688956BD959F933F8", symbol: "ETH", decimals: 18 },
  meta1: { address: "0x55d398326f99059fF775485246999027B3197955", symbol: "USDT", decimals: 18 }
};

function extractFn(src, name) {
  const starts = ["async function " + name + "(", "function " + name + "("]
    .map((needle) => src.indexOf(needle))
    .filter((i) => i >= 0);
  assert.ok(starts.length, name + " is missing from app.js");
  const start = Math.min(...starts);
  let i = src.indexOf("{", start);
  let depth = 0;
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

function renderActions(position) {
  const closed = position.liquidity === 0n;
  const feesZero = !!(position.fees && position.fees[0] === 0n && position.fees[1] === 0n);
  const start = app.indexOf(`'<div class="v3-actions">'`);
  const end = app.indexOf(`+ "</div>"`, start);
  assert.ok(start > 0 && end > start, "position action buttons missing from app.js");
  const expr = app.slice(start, end) + `+ "</div>"`;
  return new Function("closed", "feesZero", "position", "return " + expr)(closed, feesZero, position);
}

async function loadEthers() {
  const candidates = [
    "ethers",
    pathToFileURL(path.join(root, "scripts/v3-stats/node_modules/ethers/lib.esm/index.js")).href
  ];
  for (const spec of candidates) {
    try {
      return await import(spec);
    } catch (error) {
      // Try the next location.
    }
  }
  return null;
}

function loadIncreaseHelpers() {
  const names = [
    "getSqrtRatioAtTick", "amount0ForLiquidityUp", "amount1ForLiquidityUp",
    "getLiquidityForAmount0", "getLiquidityForAmount1", "liquidityForAmounts", "amountsForLiquidity"
  ];
  const body = [
    extractFn(app, "incPulled"),
    extractFn(app, "incDesired"),
    "return { incPulled, incDesired };"
  ].join("\n");
  return new Function(...names, body)(...names.map((name) => math[name]));
}

test("unburned empty NFT with an initialized pool shows Add liquidity", () => {
  const html = renderActions(EMPTY);
  assert.match(html, /data-act="add"/);
  assert.match(html, />Add liquidity</);
  assert.equal(html.includes('data-act="remove"'), false);
  assert.match(html, /data-act="burn"/);
  assert.match(html, />Burn empty NFT</);
  assert.match(html, /data-act="collect"/);
});

test("empty NFT keeps Remove hidden and Burn only when fees are zero", () => {
  const withFees = renderActions({ ...EMPTY, fees: [1n, 0n] });
  assert.match(withFees, /data-act="add"/);
  assert.equal(withFees.includes('data-act="remove"'), false);
  assert.equal(withFees.includes('data-act="burn"'), false);

  const noPool = renderActions({ ...EMPTY, poolAddress: null });
  assert.match(noPool, /data-act="add"/);
  assert.equal(noPool.includes('data-act="remove"'), false);
  assert.match(noPool, /data-act="burn"/);
});

test("open positions still show Add and Remove and hide Burn", () => {
  const html = renderActions({ ...EMPTY, liquidity: 1n, fees: [0n, 0n] });
  assert.match(html, /data-act="add"/);
  assert.match(html, /data-act="remove"/);
  assert.equal(html.includes('data-act="burn"'), false);
});

test("increase preview from liquidity 0n stays defined and formats after amounts", () => {
  const { incPulled, incDesired } = loadIncreaseHelpers();
  const typed0 = 10n ** 15n; // 0.001 ETH
  const desired = incDesired(EMPTY, EMPTY.sqrtPrice, 0, typed0, null);
  assert.ok(desired);
  assert.equal(desired.need0 && desired.need1, true);
  assert.ok(desired.d0 > 0n && desired.d1 > 0n);

  const pulled = incPulled(EMPTY.sqrtPrice, desired.sqrtA, desired.sqrtB, desired.d0, desired.d1);
  assert.ok(pulled.liquidity > 0n);
  assert.ok(pulled.a0 > 0n && pulled.a1 > 0n);
  assert.ok(pulled.a0 <= desired.d0 && pulled.a1 <= desired.d1);

  const afterEmpty = math.amountsForLiquidity(
    EMPTY.sqrtPrice, desired.sqrtA, desired.sqrtB, EMPTY.liquidity + pulled.liquidity
  );
  const afterZeroBase = math.amountsForLiquidity(
    EMPTY.sqrtPrice, desired.sqrtA, desired.sqrtB, pulled.liquidity
  );
  assert.deepEqual(afterEmpty, afterZeroBase);
  assert.ok(afterEmpty[0] > 0n && afterEmpty[1] > 0n);
  assert.deepEqual(
    math.amountsForLiquidity(EMPTY.sqrtPrice, desired.sqrtA, desired.sqrtB, 0n),
    [0n, 0n]
  );

  const current = math.amountsForLiquidity(
    EMPTY.sqrtPrice, desired.sqrtA, desired.sqrtB, 228260919581961852376n
  );
  const afterOpen = math.amountsForLiquidity(
    EMPTY.sqrtPrice, desired.sqrtA, desired.sqrtB, 228260919581961852376n + pulled.liquidity
  );
  assert.ok(afterOpen[0] > current[0] && afterOpen[1] > current[1]);
});

test("sqrtPrice 0n is rejected before increase preview math runs", () => {
  assert.match(extractFn(app, "increasePosition"), /if \(!pool \|\| !pool\.sqrtPrice\) throw new Error\("The pool price could not be read\."\);/);
  assert.match(extractFn(app, "runIncrease"), /if \(!pool \|\| !pool\.sqrtPrice\) throw new Error\("The pool price could not be read\."\);/);
  assert.match(extractFn(app, "incButtonState"), /if \(!ctl\.sqrt\) return \{ ok: false, label: "Reading pool price…" \};/);
  assert.match(app, /if \(pool && pool\.sqrtPrice > 0n\) \{\s*amounts = liquidity === 0n/);
  assert.equal(extractFn(app, "increasePosition").includes("position.liquidity === 0n"), false);
  assert.match(extractFn(app, "decreasePosition"), /if \(position\.liquidity === 0n\) throw new Error\("This position has no liquidity\."\);/);
});

test("increaseLiquidity calldata from liquidity 0n encodes tokenId and amounts only", async () => {
  const ethers = await loadEthers();
  assert.ok(ethers, "ethers is required to encode increaseLiquidity");
  const { incPulled, incDesired } = loadIncreaseHelpers();
  const desired = incDesired(EMPTY, EMPTY.sqrtPrice, 0, 10n ** 15n, null);
  const pulled = incPulled(EMPTY.sqrtPrice, desired.sqrtA, desired.sqrtB, desired.d0, desired.d1);
  const bps = 50n;
  const min0 = math.applySlippage(pulled.a0, bps) || 1n;
  const min1 = math.applySlippage(pulled.a1, bps) || 1n;
  const deadline = 1900000000n;

  const npmAbi = app.match(/const NPM_ABI = \[([\s\S]*?)\];/)[1];
  const helpers = [
    extractFn(app, "requirePositiveValue"),
    extractFn(app, "assertNativeBundle"),
    extractFn(app, "nativeMsgValue"),
    extractFn(app, "incCalls"),
    "return incCalls;"
  ].join("\n");
  const NATIVE_VALUE_BUFFER = CHAINS.bnb.nativeBuffer;
  const V3_CONFIG = { deadlineSeconds: 1200 };
  const incCalls = new Function(
    "ethers", "NPM_ABI", "deadline", "NATIVE_VALUE_BUFFER", "CHAIN", "V3_CONFIG", helpers
  )(
    ethers,
    eval("[" + npmAbi + "]"),
    () => deadline,
    NATIVE_VALUE_BUFFER,
    { native: { symbol: "BNB" } },
    V3_CONFIG
  );

  const erc20Plan = {
    d0: desired.d0, d1: desired.d1, min0, min1, nativeValue: 0n
  };
  const erc20 = incCalls(EMPTY, erc20Plan);
  assert.equal(erc20.method, "increaseLiquidity");
  assert.equal(erc20.value, 0n);
  assert.deepEqual(erc20.args[0], [EMPTY.tokenId, desired.d0, desired.d1, min0, min1, deadline]);

  const iface = new ethers.Interface(eval("[" + npmAbi + "]"));
  const data = iface.encodeFunctionData("increaseLiquidity", erc20.args);
  assert.equal(data.slice(0, 10), "0x219f5d17");
  const decoded = iface.decodeFunctionData("increaseLiquidity", data);
  assert.equal(decoded[0].tokenId, EMPTY.tokenId);
  assert.equal(decoded[0].amount0Desired, desired.d0);
  assert.equal(decoded[0].amount1Desired, desired.d1);
  assert.equal(decoded[0].amount0Min, min0);
  assert.equal(decoded[0].amount1Min, min1);
  assert.equal(decoded[0].deadline, deadline);

  const nativePlan = { ...erc20Plan, nativeValue: desired.d0 };
  const native = incCalls(EMPTY, nativePlan);
  assert.equal(native.method, "multicall");
  assert.equal(native.value, desired.d0 + NATIVE_VALUE_BUFFER);
  assert.equal(native.args[0].length, 2);
  assert.equal(native.args[0][0], data);
  assert.equal(native.args[0][1], iface.encodeFunctionData("refundETH", []));
});

test("add-liquidity approvals stay exact-amount and reset USDT-style allowances from zero", () => {
  const plan = extractFn(app, "planIncrease");
  const run = extractFn(app, "runIncrease");
  const allow = extractFn(app, "ensureAllowance");
  assert.match(plan, /approvals\.push\(\{ meta: pay\[i\], amount: amounts\[i\] \}\)/);
  assert.equal(plan.includes("MaxUint256") || plan.includes("ethers.MaxUint256"), false);
  assert.match(run, /ensureAllowance\(approval\.meta, approval\.amount, spender/);
  assert.match(allow, /if \(current >= amount\) return true;/);
  assert.match(allow, /const needsReset = current > 0n && await approveNeedsReset/);
  assert.match(allow, /const resetTx = await erc20\.approve\(spender, 0\);/);
  assert.match(allow, /const tx = await erc20\.approve\(spender, amount\);/);
  assert.match(extractFn(app, "onPositionAction"), /if \(refresh\) await loadPositions\(\);/);
});
