import test from "node:test";
import assert from "node:assert/strict";
import { positionId, ledger, splitFees, rangeShare, gasPaid, returns } from "../../../docs/js/v3/performance-math.js";

const owner = "0x1111111111111111111111111111111111111111";
const zero = "0x0000000000000000000000000000000000000000";

test("position ids stay positive and bounded", () => {
  assert.equal(positionId("12"), 12n);
  assert.equal(positionId("0"), null);
  assert.equal(positionId("1.5"), null);
});

test("a minted position reconciles deposits, withdrawals and collections", () => {
  const events = [
    { name: "Transfer", transactionHash: "0xa", args: { from: zero, to: owner } },
    { name: "IncreaseLiquidity", transactionHash: "0xa", args: { liquidity: 10n, amount0: 100n, amount1: 50n } },
    { name: "DecreaseLiquidity", transactionHash: "0xb", args: { liquidity: 4n, amount0: 40n, amount1: 20n } },
    { name: "Collect", transactionHash: "0xc", args: { amount0: 43n, amount1: 21n } }
  ];
  const book = ledger(events, owner, 6n);
  assert.deepEqual(book.invested, [100n, 50n]);
  assert.deepEqual(book.collected, [3n, 1n]);
  assert.deepEqual(splitFees(book, [0n, 0n], [2n, 1n]), { collected: [3n, 1n], unclaimed: [2n, 1n] });
});

test("transferred positions and incomplete history are rejected", () => {
  const minted = { name: "Transfer", transactionHash: "0xa", args: { from: zero, to: owner } };
  assert.equal(ledger([minted, { name: "Transfer", args: { from: owner, to: owner } }], owner, 0n).reason, "Ownership changed");
  assert.equal(ledger([minted], owner, 1n).reason, "Incomplete liquidity history");
});

test("range share, gas and hold comparison stay null when inputs are unknown", () => {
  assert.equal(rangeShare(10n, 40n, 100), 30);
  assert.equal(rangeShare(10n, 400n, 100), null);
  assert.equal(gasPaid([{ from: owner, gasUsed: 2n, effectiveGasPrice: 3n }], owner), 6n);
  assert.equal(gasPaid([{ from: zero, gasUsed: 2n, effectiveGasPrice: 3n }], owner), null);
  assert.deepEqual(returns(120, 10, 100, 5, 110), { net: 25, percent: 25, vsHold: 15 });
  assert.equal(returns(120, 10, 100, null, 110).net, null);
});
