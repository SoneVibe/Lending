// Run: node --test scripts/v3-parity/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const docs = path.join(root, "docs");
const read = (file) => fs.readFileSync(path.join(docs, file), "utf8");

function loadProtocolFeeFormatters() {
  const source = fs.readFileSync(path.join(docs, "js/token-page.js"), "utf8");
  const start = source.indexOf("function decodeFeeProtocol");
  const end = source.indexOf("function setHidden");
  assert.equal(start >= 0 && end > start, true);
  return new Function(source.slice(start, end) + "\nreturn { decodeFeeProtocol, formatProtocolFee };")();
}

test("token page decodes both feeProtocol nibbles, including off, unequal values, and read failure", () => {
  const { decodeFeeProtocol, formatProtocolFee } = loadProtocolFeeFormatters();
  assert.deepEqual(decodeFeeProtocol(0), { packed: 0, token0: 0, token1: 0 });
  assert.deepEqual(decodeFeeProtocol(68), { packed: 68, token0: 4, token1: 4 });
  assert.deepEqual(decodeFeeProtocol(4), { packed: 4, token0: 4, token1: 0 });
  assert.equal(decodeFeeProtocol(Number.NaN), null);
  assert.equal(decodeFeeProtocol(-1), null);
  assert.equal(formatProtocolFee(0), "Protocol fee: off. In-range liquidity providers receive the swap fee.");
  assert.equal(
    formatProtocolFee(68),
    "Protocol fee: 1/4 of the swap fee. In-range liquidity providers receive 3/4 of the fee; the protocol receives 1/4.",
  );
  assert.equal(formatProtocolFee(4), "Protocol fee: token0 1/4, token1 off.");
  assert.equal(formatProtocolFee(undefined), "Protocol fee: unavailable.");
});

test("docs.html no longer claims every V3 pool sends 100% of the swap fee to LPs", () => {
  const html = read("docs.html");
  assert.equal(html.includes("100% of the swap fee goes to liquidity providers"), false);
  assert.equal(html.includes("The protocol share is switched off on every pool"), false);
  assert.equal(html.includes("100% to in-range liquidity providers (protocol share off)"), false);
  assert.equal(html.includes("feeProtocol = 68"), true);
  assert.equal(html.includes("BNB Chain block 142257026"), true);
  assert.equal(html.includes("75% of that fee goes to in-range LPs and 25% goes to the protocol"), true);
  assert.equal(html.includes("variable, not guaranteed"), true);
  assert.equal(html.includes("0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8"), true);
});
