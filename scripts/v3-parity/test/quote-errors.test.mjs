// Offline classification of V3 route quotes: exact-in, exact-out, no route vs timeout.
import test from "node:test";
import assert from "node:assert/strict";
import {
  INSUFFICIENT_LIQUIDITY,
  quoteErrorMessage,
  isTransientQuoteError,
  isInsufficientLiquidityError,
  isQuoteRevert,
  noQuoteError
} from "../../../docs/js/v3/quote-errors.js";

const timeout = new Error("Quote timed out.");
const rpc = Object.assign(new Error("failed to fetch"), { code: "NETWORK_ERROR" });
const server = Object.assign(new Error("server error"), { code: "SERVER_ERROR" });
const exactInShort = new Error(INSUFFICIENT_LIQUIDITY);
const exactOutRevert = Object.assign(new Error('execution reverted: "Unexpected error"'), {
  code: "CALL_EXCEPTION",
  reason: "Unexpected error",
  shortMessage: 'execution reverted: "Unexpected error"'
});
const missingPool = Object.assign(new Error("execution reverted (no data present; likely require(false) occurred"), {
  code: "CALL_EXCEPTION",
  reason: "require(false)",
  shortMessage: "execution reverted (no data present; likely require(false) occurred"
});
const generic = "QuoterV2 could not quote this amount on the available BNB Chain routes.";

test("exact-in price-boundary errors stay insufficient liquidity", () => {
  assert.equal(isInsufficientLiquidityError(exactInShort), true);
  assert.equal(isQuoteRevert(exactInShort), false);
  const error = noQuoteError({
    exactOut: false,
    errors: [exactInShort],
    probeOk: false,
    chainName: "BNB Chain"
  });
  assert.equal(error.message, INSUFFICIENT_LIQUIDITY);
});

test("exact-out usable-route revert plus a successful 1-wei probe is insufficient liquidity", () => {
  assert.equal(isQuoteRevert(exactOutRevert), true);
  assert.equal(isTransientQuoteError(exactOutRevert), false);
  const error = noQuoteError({
    exactOut: true,
    errors: [exactOutRevert],
    probeOk: true,
    chainName: "BNB Chain"
  });
  assert.equal(error.message, INSUFFICIENT_LIQUIDITY);
});

test("exact-out revert without a successful probe stays a generic quote failure", () => {
  const error = noQuoteError({
    exactOut: true,
    errors: [exactOutRevert, missingPool],
    probeOk: false,
    chainName: "BNB Chain"
  });
  assert.equal(error.message, generic);
});

test("RPC timeout and network failures are not classified as insufficient liquidity", () => {
  for (const failure of [timeout, rpc, server, Object.assign(new Error("header not found"), { code: "SERVER_ERROR" })]) {
    assert.equal(isTransientQuoteError(failure), true, quoteErrorMessage(failure));
    assert.equal(isQuoteRevert(failure), false, quoteErrorMessage(failure));
    const error = noQuoteError({
      exactOut: true,
      errors: [failure],
      probeOk: false,
      chainName: "BNB Chain"
    });
    assert.equal(error.message, failure.message);
    assert.notEqual(error.message, INSUFFICIENT_LIQUIDITY);
  }
});

test("a timeout mixed with an unconfirmed revert is not rewritten as insufficient liquidity", () => {
  const error = noQuoteError({
    exactOut: true,
    errors: [timeout, exactOutRevert],
    probeOk: false,
    chainName: "BNB Chain"
  });
  assert.equal(error.message, generic);
});

test("no usable pool is outside quote classification", () => {
  const noPool = new Error("No SoneVibe DEX V3 route with liquidity for this pair yet.");
  noPool.code = "NO_POOL";
  assert.equal(isInsufficientLiquidityError(noPool), false);
  assert.equal(isQuoteRevert(noPool), false);
  assert.equal(isTransientQuoteError(noPool), false);
  const error = noQuoteError({
    exactOut: true,
    errors: [noPool],
    probeOk: false,
    chainName: "BNB Chain"
  });
  assert.equal(error.message, generic);
  assert.notEqual(error.message, INSUFFICIENT_LIQUIDITY);
});
