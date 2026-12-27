/* Exact-amount approvals, transaction checks, and HTML escaping for the Bridge page. */

import {
  ETHEREUM_USDT,
  MAX_UINT256,
  QUOTE_SENDER,
  ZERO_ADDRESS,
  chainById,
  isNativeToken
} from "./chains.js";

export { MAX_UINT256 };

export const APPROVE_SELECTOR = "0x095ea7b3";

export function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function normalizeAddress(value) {
  if (typeof value !== "string") return "";
  const hex = value.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(hex) ? hex.toLowerCase() : "";
}

export function isNonZeroAddress(value) {
  const address = normalizeAddress(value);
  return !!address && address !== ZERO_ADDRESS;
}

export function parseChainId(value) {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "bigint" && value > 0n) return Number(value);
  if (typeof value !== "string") return 0;
  const text = value.trim();
  if (/^0x[0-9a-fA-F]+$/.test(text)) return parseInt(text, 16);
  if (/^[0-9]+$/.test(text)) return parseInt(text, 10);
  return 0;
}

export function isHexData(value) {
  return typeof value === "string" && /^0x([0-9a-fA-F]{2})*$/.test(value);
}

export function toBigInt(value) {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  try {
    if (/^0x[0-9a-fA-F]+$/.test(text)) return BigInt(text);
    if (/^[0-9]+$/.test(text)) return BigInt(text);
  } catch (error) {
    return null;
  }
  return null;
}

export function isInfiniteAmount(value) {
  const amount = toBigInt(value);
  return amount != null && amount === MAX_UINT256;
}

export function assertExactAmount(value) {
  const amount = toBigInt(value);
  if (amount == null || amount <= 0n) throw new Error("Approval amount must be a positive exact integer.");
  if (amount === MAX_UINT256) throw new Error("Infinite approvals are not allowed.");
  return amount;
}

export function padAddress(address) {
  const normalized = normalizeAddress(address);
  if (!normalized) throw new Error("Invalid address.");
  return normalized.slice(2).padStart(64, "0");
}

export function encodeApprove(spender, amount) {
  const exact = assertExactAmount(amount);
  return APPROVE_SELECTOR + padAddress(spender) + exact.toString(16).padStart(64, "0");
}

export function encodeApproveReset(spender) {
  return APPROVE_SELECTOR + padAddress(spender) + "0".repeat(64);
}

export function decodeApprove(data) {
  if (!isHexData(data) || data.length < 138) return null;
  if (data.slice(0, 10).toLowerCase() !== APPROVE_SELECTOR) return null;
  const spender = "0x" + data.slice(34, 74);
  const amount = BigInt("0x" + data.slice(74, 138));
  if (!isNonZeroAddress(spender)) return null;
  return { spender: normalizeAddress(spender), amount };
}

export function needsUsdtZeroReset(chainId, tokenAddress, currentAllowance, exactAmount) {
  const allowance = toBigInt(currentAllowance);
  const exact = toBigInt(exactAmount);
  if (Number(chainId) !== 1) return false;
  if (normalizeAddress(tokenAddress) !== ETHEREUM_USDT.toLowerCase()) return false;
  if (allowance == null || exact == null) return false;
  return allowance > 0n && allowance < exact;
}

// Plans wallet approval steps. Never returns MaxUint256. Ethereum USDT needs a 0 reset
// when the current allowance is non-zero and still below the exact spend.
export function planExactApproval({ chainId, token, spender, exactAmount, currentAllowance }) {
  if (!token || isNativeToken(token)) return [];
  if (!isNonZeroAddress(spender)) throw new Error("Approval spender is missing or invalid.");
  const exact = assertExactAmount(exactAmount);
  const allowance = toBigInt(currentAllowance) ?? 0n;
  if (allowance >= exact) return [];
  const steps = [];
  if (needsUsdtZeroReset(chainId, token.address, allowance, exact)) {
    steps.push({ kind: "approve", amount: 0n, spender: normalizeAddress(spender), reset: true });
  }
  steps.push({ kind: "approve", amount: exact, spender: normalizeAddress(spender), reset: false });
  return steps;
}

export function validateBridgeTx(tx, expectedChainId) {
  const errors = [];
  if (!tx || typeof tx !== "object") return { ok: false, errors: ["Transaction payload is missing."] };
  const chainId = parseChainId(tx.chainId);
  const expected = parseChainId(expectedChainId);
  if (!expected) errors.push("Source chain is missing.");
  if (!chainId) errors.push("Transaction chainId is missing.");
  if (expected && chainId && chainId !== expected) errors.push("Transaction chainId does not match the source network.");
  if (!chainById(expected || chainId)) errors.push("Source network is not supported.");
  if (!isNonZeroAddress(tx.to)) errors.push("Transaction target must be a non-zero EVM address.");
  if (!isHexData(tx.data || "0x")) errors.push("Transaction data must be valid hex.");
  const value = tx.value == null || tx.value === "" ? 0n : toBigInt(tx.value);
  if (value == null || value < 0n) errors.push("Transaction value is invalid.");
  return { ok: errors.length === 0, errors, chainId, value: value ?? 0n };
}

export function assertWalletChain(walletChainId, expectedChainId) {
  const current = parseChainId(walletChainId);
  const expected = parseChainId(expectedChainId);
  if (!expected) throw new Error("Source chain is missing.");
  if (current !== expected) {
    throw new Error("Wallet network does not match the source chain. Switch networks and try again.");
  }
  return current;
}

export function formatUnits(value, decimals, maxFrac) {
  const amount = toBigInt(value);
  if (amount == null) return "";
  const places = Number(decimals) || 0;
  const neg = amount < 0n;
  const raw = (neg ? -amount : amount).toString().padStart(places + 1, "0");
  const whole = raw.slice(0, raw.length - places) || "0";
  let frac = places ? raw.slice(raw.length - places) : "";
  const limit = maxFrac == null ? Math.min(places, 8) : maxFrac;
  if (frac) frac = frac.slice(0, limit).replace(/0+$/, "");
  return (neg ? "-" : "") + whole + (frac ? "." + frac : "");
}

export function parseUnits(text, decimals) {
  const places = Number(decimals) || 0;
  const cleaned = String(text || "").trim();
  if (!cleaned || cleaned === ".") return null;
  if (!/^[0-9]*\.?[0-9]*$/.test(cleaned)) return null;
  const [wholeRaw, fracRaw = ""] = cleaned.split(".");
  if (fracRaw.length > places) return null;
  const whole = wholeRaw === "" ? "0" : wholeRaw;
  const frac = fracRaw.padEnd(places, "0");
  try {
    return BigInt(whole + frac);
  } catch (error) {
    return null;
  }
}

export function shortAddress(value) {
  const address = normalizeAddress(value);
  if (!address) return "";
  return address.slice(0, 6) + "…" + address.slice(-4);
}

export function assertQuoteMatchesExecution(quote, expected) {
  if (!quote || typeof quote !== "object") throw new Error("Quote is missing.");
  const quotedFor = normalizeAddress(quote.quotedFor);
  const user = normalizeAddress(expected && expected.user);
  if (!quotedFor) throw new Error("Quote is not bound to a connected wallet.");
  if (quotedFor === QUOTE_SENDER) throw new Error("Quote was built for a placeholder address and cannot be executed.");
  if (!user || quotedFor !== user) throw new Error("Quote wallet does not match the connected account.");
  if (Number(quote.fromChainId) !== Number(expected.fromChainId)) throw new Error("Quote source chain does not match the current route.");
  if (Number(quote.toChainId) !== Number(expected.toChainId)) throw new Error("Quote destination chain does not match the current route.");
  if (String(quote.fromTokenKey || "") !== String(expected.fromTokenKey || "")) throw new Error("Quote source token does not match the current route.");
  if (String(quote.toTokenKey || "") !== String(expected.toTokenKey || "")) throw new Error("Quote destination token does not match the current route.");
  if (String(quote.fromAmount || "") !== String(expected.fromAmount || "")) throw new Error("Quote amount does not match the current amount.");
  return true;
}
