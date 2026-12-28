/* KyberSwap Aggregator fallback for SoneVibe DEX V3 same-chain swaps.
   Pure helpers plus fetch wrappers. No DOM. No API keys.
   SoneVibe DEX V3 remains the primary route; this module is used only when
   the V3 app asks for an aggregator quote or the user selects that route. */

export const KYBER_CLIENT_ID = "sonevibe";
export const KYBER_API_BASE = "https://aggregator-api.kyberswap.com";
export const KYBER_NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
export const FEE_RECIPIENT = "0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE";
export const STABLE_FEE_BPS = 5;
export const VOLATILE_FEE_BPS = 10;
export const QUOTE_MAX_AGE_MS = 45000;
export const QUOTE_TIMEOUT_MS = 15000;
export const SWAP_SELECTOR = "0xe21fd0e9";
export const SWAP_ABI = "function swap((address callTarget,address approveTarget,bytes targetData,(address srcToken,address dstToken,address[] srcReceivers,uint256[] srcAmounts,address[] feeReceivers,uint256[] feeAmounts,address dstReceiver,uint256 amount,uint256 minReturnAmount,uint256 flags,bytes permit) desc,bytes clientData) execution) payable returns (uint256 returnAmount, uint256 gasUsed)";
export const FEE_IN_BPS_FLAG = 0x80n;
export const FEE_ON_DST_FLAG = 0x40n;
export const MAX_UINT256 = (1n << 256n) - 1n;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// Official MetaAggregationRouterV2. Live GET /bsc/api/v1/routes returned this
// address on 28 Dec 2026; KyberSwap documents the same address on every EVM chain.
export const META_AGGREGATION_ROUTER_V2 = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5";

export const ROUTER_ALLOWLIST = Object.freeze({
  56: Object.freeze([META_AGGREGATION_ROUTER_V2])
});

export const CHAIN_SLUGS = Object.freeze({
  56: "bsc"
});

// Partner-fee stables on BNB Chain, matched by address. Symbols are a fallback
// only for the names listed in the product fee schedule.
export const STABLE_ADDRESSES = Object.freeze({
  56: Object.freeze([
    "0x55d398326f99059fF775485246999027B3197955", // USDT
    "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", // USDC
    "0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3", // DAI
    "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d"  // USD1
  ])
});

export const STABLE_SYMBOLS = Object.freeze(["USDT", "USDC", "USDC.E", "DAI", "USD1"]);

export function normalizeAddress(value) {
  if (typeof value !== "string") return "";
  const hex = value.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(hex) ? hex.toLowerCase() : "";
}

export function checksumlessEqual(a, b) {
  const left = normalizeAddress(a);
  const right = normalizeAddress(b);
  return !!left && left === right;
}

export function isNativeKyberAddress(value) {
  return checksumlessEqual(value, KYBER_NATIVE);
}

export function isNativeSwapToken(value) {
  return isNativeKyberAddress(value) || checksumlessEqual(value, ZERO_ADDRESS);
}

export function sameSwapToken(actual, expected) {
  if (isNativeSwapToken(actual) || isNativeSwapToken(expected)) {
    return isNativeSwapToken(actual) && isNativeSwapToken(expected);
  }
  return checksumlessEqual(actual, expected);
}

export function aggregatorSupported(chainId) {
  return Number(chainId) === 56 && !!CHAIN_SLUGS[56];
}

export function chainSlug(chainId) {
  return CHAIN_SLUGS[Number(chainId)] || "";
}

export function allowlistedRouter(chainId, address) {
  const allowed = ROUTER_ALLOWLIST[Number(chainId)] || [];
  const needle = normalizeAddress(address);
  return !!needle && allowed.some((item) => normalizeAddress(item) === needle);
}

export function kyberTokenAddress(token) {
  if (!token) return "";
  if (token.native) return KYBER_NATIVE;
  return normalizeAddress(token.address) ? token.address : "";
}

export function isStableFeeToken(chainId, token) {
  if (!token || token.native) return false;
  const address = normalizeAddress(token.address);
  const known = STABLE_ADDRESSES[Number(chainId)] || [];
  if (address && known.some((item) => normalizeAddress(item) === address)) return true;
  const symbol = String(token.symbol || "").trim().toUpperCase();
  return STABLE_SYMBOLS.includes(symbol);
}

export function feeBpsForPair(chainId, tokenIn, tokenOut) {
  return isStableFeeToken(chainId, tokenIn) && isStableFeeToken(chainId, tokenOut)
    ? STABLE_FEE_BPS
    : VOLATILE_FEE_BPS;
}

export function feePercentLabel(bps) {
  return (Number(bps) / 100).toFixed(2) + "%";
}

export function feeAmountFromInput(amountIn, bps) {
  const amount = toBigInt(amountIn);
  const fee = Number(bps);
  if (amount == null || amount <= 0n || !Number.isInteger(fee) || fee <= 0) return 0n;
  return amount * BigInt(fee) / 10000n;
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

export function isHexData(value) {
  return typeof value === "string" && /^0x([0-9a-fA-F]{2})+$/.test(value);
}

export function applySlippage(amount, bps) {
  const value = toBigInt(amount);
  const slip = toBigInt(bps);
  if (value == null || slip == null || slip < 0n || slip > 500n) return null;
  return value * (10000n - slip) / 10000n;
}

export function quoteBinding({ chainId, sender, tokenIn, tokenOut, amountIn, slippageBps }) {
  return {
    chainId: Number(chainId) || 0,
    sender: normalizeAddress(sender),
    tokenIn: isNativeKyberAddress(tokenIn) ? KYBER_NATIVE.toLowerCase() : normalizeAddress(tokenIn),
    tokenOut: isNativeKyberAddress(tokenOut) ? KYBER_NATIVE.toLowerCase() : normalizeAddress(tokenOut),
    amountIn: amountIn == null ? "" : String(amountIn),
    slippageBps: slippageBps == null ? "" : String(slippageBps)
  };
}

export function bindingsEqual(a, b) {
  if (!a || !b) return false;
  return Number(a.chainId) === Number(b.chainId)
    && String(a.sender || "") === String(b.sender || "")
    && String(a.tokenIn || "") === String(b.tokenIn || "")
    && String(a.tokenOut || "") === String(b.tokenOut || "")
    && String(a.amountIn || "") === String(b.amountIn || "")
    && String(a.slippageBps || "") === String(b.slippageBps || "");
}

export function quoteIsStale(quotedAt, now) {
  const at = Number(quotedAt) || 0;
  const ts = now == null ? Date.now() : Number(now);
  return !at || ts - at > QUOTE_MAX_AGE_MS;
}

export function assertQuoteBinding(quote, expected) {
  if (!quote || typeof quote !== "object") throw new Error("Aggregator quote is missing.");
  const bound = quote.binding || quote;
  if (!bindingsEqual(bound, expected)) {
    throw new Error("Aggregator quote does not match the current chain, wallet, tokens, amount, or slippage.");
  }
  return true;
}

export function routesUrl(chainId, params) {
  const slug = chainSlug(chainId);
  if (!slug) throw new Error("KyberSwap Aggregator is not enabled on this network.");
  const query = new URLSearchParams();
  query.set("tokenIn", params.tokenIn);
  query.set("tokenOut", params.tokenOut);
  query.set("amountIn", String(params.amountIn));
  query.set("feeAmount", String(params.feeAmount));
  query.set("isInBps", "true");
  query.set("chargeFeeBy", "currency_in");
  query.set("feeReceiver", FEE_RECIPIENT);
  if (params.origin && normalizeAddress(params.origin)) query.set("origin", params.origin);
  return KYBER_API_BASE + "/" + slug + "/api/v1/routes?" + query.toString();
}

export function buildUrl(chainId) {
  const slug = chainSlug(chainId);
  if (!slug) throw new Error("KyberSwap Aggregator is not enabled on this network.");
  return KYBER_API_BASE + "/" + slug + "/api/v1/route/build";
}

export function kyberHeaders(extra) {
  return Object.assign({
    Accept: "application/json",
    "x-client-id": KYBER_CLIENT_ID
  }, extra || {});
}

function extraFeeOf(summary) {
  return summary && summary.extraFee && typeof summary.extraFee === "object" ? summary.extraFee : null;
}

export function assertExpectedFee(extraFee, expectedBps) {
  if (!extraFee || typeof extraFee !== "object") {
    throw new Error("Aggregator quote is missing the SoneVibe partner fee.");
  }
  if (!checksumlessEqual(extraFee.feeReceiver, FEE_RECIPIENT)) {
    throw new Error("Aggregator fee recipient is not the SoneVibe fee wallet.");
  }
  if (String(extraFee.feeAmount) !== String(expectedBps)) {
    throw new Error("Aggregator fee amount does not match the expected SoneVibe partner fee.");
  }
  if (extraFee.isInBps !== true && extraFee.isInBps !== "true") {
    throw new Error("Aggregator fee is not denominated in basis points.");
  }
  if (String(extraFee.chargeFeeBy || "") !== "currency_in") {
    throw new Error("Aggregator fee is not charged on the input token.");
  }
  return true;
}

export function assertAllowlistedRouter(chainId, address, label) {
  if (!allowlistedRouter(chainId, address)) {
    throw new Error((label || "Router") + " is not an allowlisted KyberSwap MetaAggregationRouterV2.");
  }
  return normalizeAddress(address);
}

export function readRouterAddress(payload) {
  if (!payload || typeof payload !== "object") return "";
  return payload.routerAddress || (payload.routeSummary && payload.routeSummary.routerAddress) || payload.to || "";
}

export function validateRoutePayload(payload, expected) {
  if (!payload || typeof payload !== "object") throw new Error("Aggregator route response is missing.");
  if (payload.code != null && Number(payload.code) !== 0) {
    throw new Error(payload.message || "KyberSwap Aggregator did not return a route.");
  }
  const data = payload.data && typeof payload.data === "object" ? payload.data : payload;
  const summary = data.routeSummary;
  if (!summary || typeof summary !== "object") throw new Error("Aggregator route summary is missing.");
  const router = assertAllowlistedRouter(expected.chainId, data.routerAddress || summary.routerAddress, "Route router");
  if (summary.routerAddress) assertAllowlistedRouter(expected.chainId, summary.routerAddress, "Route summary router");
  const amountIn = toBigInt(summary.amountIn);
  const amountOut = toBigInt(summary.amountOut);
  if (amountIn == null || amountIn <= 0n) throw new Error("Aggregator quote input amount is invalid.");
  if (amountOut == null || amountOut <= 0n) throw new Error("Aggregator quote output amount is invalid.");
  if (String(amountIn) !== String(expected.amountIn)) {
    throw new Error("Aggregator quote input amount does not match the requested amount.");
  }
  const tokenIn = isNativeKyberAddress(summary.tokenIn) ? KYBER_NATIVE : summary.tokenIn;
  const tokenOut = isNativeKyberAddress(summary.tokenOut) ? KYBER_NATIVE : summary.tokenOut;
  const wantIn = isNativeKyberAddress(expected.tokenIn) ? KYBER_NATIVE : expected.tokenIn;
  const wantOut = isNativeKyberAddress(expected.tokenOut) ? KYBER_NATIVE : expected.tokenOut;
  if (!checksumlessEqual(tokenIn, wantIn) && !(isNativeKyberAddress(tokenIn) && isNativeKyberAddress(wantIn))) {
    throw new Error("Aggregator quote input token does not match.");
  }
  if (!checksumlessEqual(tokenOut, wantOut) && !(isNativeKyberAddress(tokenOut) && isNativeKyberAddress(wantOut))) {
    throw new Error("Aggregator quote output token does not match.");
  }
  assertExpectedFee(extraFeeOf(summary), expected.feeBps);
  return {
    routerAddress: router,
    routeSummary: summary,
    amountIn,
    amountOut,
    extraFee: extraFeeOf(summary),
    gas: toBigInt(summary.gas)
  };
}

function asAddressList(value) {
  if (!value) return [];
  return Array.from(value);
}

function asAmountList(value) {
  if (!value) return [];
  return Array.from(value).map((item) => toBigInt(item));
}

export function readSwapDescription(decoded) {
  if (!decoded || typeof decoded !== "object") return null;
  const execution = decoded.execution
    || (decoded[0] && typeof decoded[0] === "object" ? decoded[0] : null)
    || decoded;
  const desc = execution.desc || (execution.srcToken ? execution : null);
  if (!desc || typeof desc !== "object") return null;
  return {
    srcToken: desc.srcToken,
    dstToken: desc.dstToken,
    dstReceiver: desc.dstReceiver,
    amount: toBigInt(desc.amount),
    minReturnAmount: toBigInt(desc.minReturnAmount),
    feeReceivers: asAddressList(desc.feeReceivers),
    feeAmounts: asAmountList(desc.feeAmounts),
    flags: toBigInt(desc.flags)
  };
}

export function assertDecodedSwap(desc, expected) {
  if (!desc) throw new Error("Aggregator swap calldata could not be decoded.");
  const recipient = normalizeAddress(expected.recipient);
  if (!recipient || recipient === ZERO_ADDRESS) {
    throw new Error("Aggregator swap recipient is missing or invalid.");
  }
  if (!sameSwapToken(desc.srcToken, expected.tokenIn)) {
    throw new Error("Decoded swap input token does not match the quote.");
  }
  if (!sameSwapToken(desc.dstToken, expected.tokenOut)) {
    throw new Error("Decoded swap output token does not match the quote.");
  }
  if (!checksumlessEqual(desc.dstReceiver, recipient)) {
    throw new Error("Decoded swap recipient does not match the connected wallet.");
  }
  if (desc.amount == null || String(desc.amount) !== String(expected.amountIn)) {
    throw new Error("Decoded swap input amount does not match the quote.");
  }
  const minReturn = toBigInt(expected.minReturnAmount);
  if (minReturn == null || minReturn <= 0n) {
    throw new Error("Aggregator minimum received is missing or invalid.");
  }
  if (desc.minReturnAmount == null || desc.minReturnAmount <= 0n) {
    throw new Error("Decoded swap minimum received must be greater than zero.");
  }
  if (desc.minReturnAmount < minReturn) {
    throw new Error("Decoded swap minimum received is below the quoted minimum.");
  }
  if (desc.feeReceivers.length !== 1 || !checksumlessEqual(desc.feeReceivers[0], FEE_RECIPIENT)) {
    throw new Error("Decoded swap fee receiver is not the SoneVibe fee wallet.");
  }
  if (desc.feeAmounts.length !== 1 || desc.feeAmounts[0] == null) {
    throw new Error("Decoded swap fee amount is missing.");
  }
  if (desc.flags == null) throw new Error("Decoded swap flags are missing.");
  if ((desc.flags & FEE_ON_DST_FLAG) !== 0n) {
    throw new Error("Decoded swap charges the partner fee on the output token.");
  }
  const feeInBps = (desc.flags & FEE_IN_BPS_FLAG) !== 0n;
  const expectedFee = feeInBps
    ? BigInt(expected.feeBps)
    : feeAmountFromInput(expected.amountIn, expected.feeBps);
  if (desc.feeAmounts[0] !== expectedFee) {
    throw new Error("Decoded swap fee amount does not match the expected SoneVibe partner fee.");
  }
  return desc;
}

export function validateBuildPayload(payload, expected, decodeSwap) {
  if (!payload || typeof payload !== "object") throw new Error("Aggregator build response is missing.");
  if (payload.code != null && Number(payload.code) !== 0) {
    throw new Error(payload.message || "KyberSwap Aggregator could not build the swap.");
  }
  const decoder = decodeSwap || (expected && expected.decodeSwap);
  if (typeof decoder !== "function") {
    throw new Error("Aggregator swap decoder is missing.");
  }
  const data = payload.data && typeof payload.data === "object" ? payload.data : payload;
  const router = assertAllowlistedRouter(expected.chainId, data.routerAddress || data.to, "Build router");
  if (data.to) assertAllowlistedRouter(expected.chainId, data.to, "Transaction target");
  if (data.routerAddress && data.to && !checksumlessEqual(data.routerAddress, data.to)) {
    throw new Error("Build router and transaction target do not match.");
  }
  if (!isHexData(data.data) || data.data.length < 10) {
    throw new Error("Aggregator swap calldata is missing or invalid.");
  }
  if (data.data.slice(0, 10).toLowerCase() !== SWAP_SELECTOR) {
    throw new Error("Aggregator swap calldata does not target the expected router function.");
  }
  let desc;
  try {
    desc = readSwapDescription(decoder(data.data));
  } catch (error) {
    throw new Error("Aggregator swap calldata could not be decoded.");
  }
  assertDecodedSwap(desc, expected);
  const amountIn = toBigInt(data.amountIn);
  const amountOut = toBigInt(data.amountOut);
  if (amountIn == null || String(amountIn) !== String(expected.amountIn)) {
    throw new Error("Built swap input amount does not match the quote.");
  }
  if (amountOut == null || amountOut <= 0n) throw new Error("Built swap output amount is invalid.");
  const minReturn = toBigInt(expected.minReturnAmount);
  if (minReturn == null || minReturn <= 0n) {
    throw new Error("Aggregator minimum received is missing or invalid.");
  }
  if (amountOut < minReturn) {
    throw new Error("Built swap output is below the minimum received.");
  }
  const value = data.transactionValue == null || data.transactionValue === "" ? 0n : toBigInt(data.transactionValue);
  if (value == null || value < 0n) throw new Error("Built swap native value is invalid.");
  if (expected.nativeIn) {
    if (value !== amountIn) throw new Error("Native swap value does not equal the input amount.");
  } else if (value !== 0n) {
    throw new Error("ERC-20 swap returned an unexpected native value.");
  }
  if (data.extraFee) assertExpectedFee(data.extraFee, expected.feeBps);
  return {
    routerAddress: router,
    data: data.data,
    value,
    amountIn,
    amountOut,
    minReturnAmount: desc.minReturnAmount,
    desc,
    gas: toBigInt(data.gas)
  };
}

export function assertExactApprovalAmount(amount) {
  const value = toBigInt(amount);
  if (value == null || value <= 0n) throw new Error("Approval amount must be a positive exact integer.");
  if (value === MAX_UINT256) throw new Error("Infinite approvals are not allowed.");
  return value;
}

export async function fetchJson(url, options = {}) {
  const timeoutMs = options.timeoutMs || QUOTE_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl || fetch;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => { if (controller) controller.abort(); }, timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: options.method || "GET",
      headers: options.headers || kyberHeaders(),
      body: options.body,
      signal: controller ? controller.signal : undefined
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (error) { data = { message: String(text || "").slice(0, 240) }; }
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    const aborted = error && (error.name === "AbortError" || /abort/i.test(String(error.message || "")));
    return { ok: false, status: 0, data: { message: aborted ? "Request timed out." : "Network request failed." } };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRoute(request, options = {}) {
  if (!aggregatorSupported(request.chainId)) throw new Error("KyberSwap Aggregator is not enabled on this network.");
  const feeBps = request.feeBps != null ? Number(request.feeBps) : feeBpsForPair(request.chainId, request.tokenInMeta, request.tokenOutMeta);
  const tokenIn = request.tokenIn;
  const tokenOut = request.tokenOut;
  const amountIn = String(request.amountIn);
  const url = routesUrl(request.chainId, {
    tokenIn,
    tokenOut,
    amountIn,
    feeAmount: feeBps,
    origin: request.sender
  });
  const result = await fetchJson(url, { fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs });
  if (!result.ok) {
    throw new Error((result.data && result.data.message) || "KyberSwap Aggregator quote failed.");
  }
  const parsed = validateRoutePayload(result.data, {
    chainId: request.chainId,
    tokenIn,
    tokenOut,
    amountIn,
    feeBps
  });
  const binding = quoteBinding({
    chainId: request.chainId,
    sender: request.sender || "",
    tokenIn,
    tokenOut,
    amountIn,
    slippageBps: request.slippageBps
  });
  return {
    aggregator: true,
    source: "KyberSwap Aggregator",
    quotedAt: Date.now(),
    feeBps,
    feeRecipient: FEE_RECIPIENT,
    feeAmount: feeAmountFromInput(amountIn, feeBps),
    binding,
    ...parsed
  };
}

export async function buildRoute(request, options = {}) {
  if (!aggregatorSupported(request.chainId)) throw new Error("KyberSwap Aggregator is not enabled on this network.");
  if (!request.routeSummary) throw new Error("Aggregator route summary is missing.");
  if (!normalizeAddress(request.sender)) throw new Error("Connect a wallet before building the aggregator swap.");
  const recipient = request.recipient || request.sender;
  if (!normalizeAddress(recipient) || checksumlessEqual(recipient, ZERO_ADDRESS)) {
    throw new Error("Aggregator swap recipient is missing or invalid.");
  }
  const decodeSwap = options.decodeSwap || request.decodeSwap;
  if (typeof decodeSwap !== "function") throw new Error("Aggregator swap decoder is missing.");
  const feeBps = Number(request.feeBps);
  assertExpectedFee(extraFeeOf(request.routeSummary), feeBps);
  const body = {
    routeSummary: request.routeSummary,
    sender: request.sender,
    recipient,
    origin: request.sender,
    slippageTolerance: Number(request.slippageBps),
    deadline: Number(request.deadline),
    source: KYBER_CLIENT_ID
  };
  const result = await fetchJson(buildUrl(request.chainId), {
    method: "POST",
    headers: kyberHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs
  });
  if (!result.ok) {
    throw new Error((result.data && result.data.message) || "KyberSwap Aggregator could not build the swap.");
  }
  return validateBuildPayload(result.data, {
    chainId: request.chainId,
    amountIn: request.amountIn,
    nativeIn: !!request.nativeIn,
    feeBps,
    minReturnAmount: request.minReturnAmount,
    tokenIn: request.tokenIn,
    tokenOut: request.tokenOut,
    recipient
  }, decodeSwap);
}

export function routeHopSymbols(summary, symbolFor) {
  const hops = [];
  const paths = summary && Array.isArray(summary.route) ? summary.route : [];
  paths.forEach((path) => {
    (Array.isArray(path) ? path : []).forEach((step) => {
      if (!step) return;
      hops.push({
        tokenIn: step.tokenIn,
        tokenOut: step.tokenOut,
        exchange: step.exchange || "",
        symbolIn: symbolFor ? symbolFor(step.tokenIn) : "",
        symbolOut: symbolFor ? symbolFor(step.tokenOut) : ""
      });
    });
  });
  return hops;
}
