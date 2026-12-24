/* SoneVibe DEX V3: classify QuoterV2 / RPC failures for swap routing.
   Pure helpers: no DOM, no RPC. Tests: scripts/v3-parity/test/quote-errors.test.mjs. */

export const INSUFFICIENT_LIQUIDITY = "Insufficient liquidity for the full amount.";

export function quoteErrorMessage(error) {
  if (!error) return "";
  if (typeof error === "string") return error;
  return String(error.shortMessage || error.reason || error.message || error.code || "");
}

// Timeouts, dropped RPCs and rate limits must stay distinct from a pool that cannot fill.
export function isTransientQuoteError(error) {
  if (!error) return false;
  const code = error.code;
  if (code === "TIMEOUT" || code === "NETWORK_ERROR" || code === "SERVER_ERROR") return true;
  const text = [
    error.shortMessage, error.reason, error.message, error.code,
    error.info && error.info.error && error.info.error.message
  ].filter(Boolean).join(" ");
  return /timed out|timeout|failed to fetch|network error|server error|missing response|ECONNRESET|ENOTFOUND|EAI_AGAIN|429|rate limit|too many requests|could not detect network|header not found|bad gateway|service unavailable/i.test(text);
}

export function isInsufficientLiquidityError(error) {
  return /Insufficient liquidity/i.test(quoteErrorMessage(error));
}

// A usable pool's QuoterV2 call reverted. Not an RPC or timeout failure.
export function isQuoteRevert(error) {
  if (!error || isTransientQuoteError(error) || isInsufficientLiquidityError(error)) return false;
  if (error.code === "CALL_EXCEPTION") return true;
  return /execution reverted|call exception|unexpected error|missing revert data|require\(false\)/i.test(quoteErrorMessage(error));
}

// After every usable route failed to quote the requested size.
export function noQuoteError({ exactOut, errors, probeOk, chainName }) {
  const list = errors || [];
  if (list.some(isInsufficientLiquidityError) || (exactOut && probeOk)) {
    return new Error(INSUFFICIENT_LIQUIDITY);
  }
  if (list.length && list.every(isTransientQuoteError)) {
    const first = list[0];
    return first instanceof Error ? first : new Error(quoteErrorMessage(first) || "Quote timed out.");
  }
  return new Error("QuoterV2 could not quote this amount on the available " + chainName + " routes.");
}
