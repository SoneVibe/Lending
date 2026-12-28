/* Live quotes and status from LI.FI, Relay and Across. Browser CORS is ACAO: *.
   Quotes are never invented: a failed or unsupported route is marked unavailable. */

import {
  DEFAULT_SLIPPAGE_BPS,
  FEE_RECIPIENT,
  LIFI_FEE_ENABLED,
  LIFI_INTEGRATOR,
  QUOTE_SENDER,
  appFeeBpsForRoute,
  chainById,
  formatFeeBps,
  formatUsdDelta,
  isNativeToken,
  parseUsdAmount,
  providerTokenAddress
} from "./chains.js";
import {
  decodeApprove,
  formatUnits,
  isHexData,
  isNonZeroAddress,
  normalizeAddress,
  parseChainId,
  toBigInt
} from "./safety.js";

export const QUOTE_TIMEOUT_MS = 15000;
export const STATUS_TIMEOUT_MS = 12000;

export const PROVIDERS = [
  { id: "lifi", name: "LI.FI" },
  { id: "relay", name: "Relay" },
  { id: "across", name: "Across" }
];

export function quoteBinding(request) {
  const fromAddress = normalizeAddress(request && request.fromAddress);
  return {
    quotedFor: !fromAddress || fromAddress === QUOTE_SENDER ? "" : fromAddress,
    fromChainId: request && request.fromChainId,
    toChainId: request && request.toChainId,
    fromTokenKey: request && request.fromToken && request.fromToken.key,
    toTokenKey: request && request.toToken && request.toToken.key,
    fromAmount: request && request.fromAmount != null ? String(request.fromAmount) : ""
  };
}

export function unavailableQuote(providerId, reason, request) {
  const meta = PROVIDERS.find((item) => item.id === providerId) || { id: providerId, name: providerId };
  return {
    provider: meta.id,
    providerName: meta.name,
    available: false,
    unavailableReason: reason || "Unavailable for this route",
    tool: "",
    toAmount: null,
    toAmountMin: null,
    etaSeconds: null,
    feeText: "",
    gasText: "",
    spender: "",
    tx: null,
    requestId: "",
    quotedAt: Date.now(),
    interfaceFeeBps: 0,
    interfaceFeeRecipient: "",
    interfaceFeeText: "0% (none)",
    extraNativeFee: "0",
    fromAmountUsd: null,
    toAmountUsd: null,
    ...quoteBinding(request)
  };
}

function lifiFeeEnabled(request) {
  return LIFI_FEE_ENABLED || !!(request && request.lifiFeeEnabled === true);
}

function extraNativeFeeFor(request, tx) {
  if (!request || isNativeToken(request.fromToken)) return "0";
  const value = toBigInt(tx && tx.value);
  if (value != null && value > 0n) return String(tx.value);
  return "0";
}

function relayInterfaceFeeText(bps, payload) {
  const pct = formatFeeBps(bps);
  const app = payload && payload.fees && payload.fees.app;
  const formatted = app && app.amountFormatted;
  const symbol = app && app.currency && app.currency.symbol;
  if (formatted && symbol) return pct + " (" + formatted + " " + symbol + ")";
  return pct + " (SoneVibe)";
}

function acrossInterfaceFeeText(bps, payload) {
  const pct = formatFeeBps(bps);
  const app = payload && payload.fees && payload.fees.total && payload.fees.total.details && payload.fees.total.details.app;
  const token = (app && app.token) || {};
  const amount = app && app.amount;
  const formatted = amount != null && String(amount) !== "0" ? tokenAmountText(amount, token.decimals, token.symbol) : "";
  if (formatted && token.symbol) return pct + " (" + formatted + ")";
  return pct + " (SoneVibe)";
}

export async function fetchJson(url, options = {}) {
  const timeoutMs = options.timeoutMs || QUOTE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: options.method || "GET",
      headers: options.headers || { Accept: "application/json" },
      body: options.body,
      signal: controller.signal
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (error) { data = { message: text.slice(0, 240) }; }
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    const aborted = error && (error.name === "AbortError" || /abort/i.test(String(error.message || "")));
    return { ok: false, status: 0, data: { message: aborted ? "Request timed out." : "Network request failed." } };
  } finally {
    clearTimeout(timer);
  }
}

function feeLine(parts) {
  return parts.filter(Boolean).join(" · ");
}

function tokenAmountText(amount, decimals, symbol) {
  if (amount == null || amount === "") return "";
  let value;
  try { value = BigInt(String(amount).trim()); } catch (error) { return ""; }
  const negative = value < 0n;
  if (negative) value = -value;
  const places = Number(decimals) || 0;
  const raw = value.toString().padStart(places + 1, "0");
  const whole = raw.slice(0, raw.length - places) || "0";
  let frac = places ? raw.slice(raw.length - places).replace(/0+$/, "") : "";
  if (frac.length > 6) frac = frac.slice(0, 6);
  return (negative ? "-" : "") + whole + (frac ? "." + frac : "") + (symbol ? " " + symbol : "");
}

export function normalizeLifiQuote(payload, request) {
  if (!payload || typeof payload !== "object") return unavailableQuote("lifi", "Unavailable for this route", request);
  if (payload.message && !payload.estimate) {
    return unavailableQuote("lifi", String(payload.message), request);
  }
  const estimate = payload.estimate || {};
  const tx = payload.transactionRequest || {};
  const toAmount = toBigInt(estimate.toAmount);
  const toAmountMin = toBigInt(estimate.toAmountMin);
  if (toAmount == null || toAmount <= 0n) return unavailableQuote("lifi", "Unavailable for this route", request);
  const chainId = parseChainId(tx.chainId) || request.fromChainId;
  const tool = (payload.toolDetails && payload.toolDetails.name) || payload.tool || "LI.FI";
  const fees = Array.isArray(estimate.feeCosts) ? estimate.feeCosts : [];
  const gas = Array.isArray(estimate.gasCosts) ? estimate.gasCosts : [];
  const feeText = feeLine(fees.map((fee) => {
    const token = fee.token || {};
    return tokenAmountText(fee.amount, token.decimals, token.symbol);
  }));
  const gasText = feeLine(gas.map((item) => {
    const token = item.token || {};
    const usd = item.amountUSD ? " (~$" + item.amountUSD + ")" : "";
    return tokenAmountText(item.amount, token.decimals, token.symbol) + usd;
  }));
  return {
    provider: "lifi",
    providerName: "LI.FI",
    available: true,
    unavailableReason: "",
    tool: String(tool),
    toAmount: toAmount.toString(),
    toAmountMin: toAmountMin == null ? null : toAmountMin.toString(),
    etaSeconds: Number(estimate.executionDuration) || null,
    feeText: feeText || "Included in the quoted output",
    gasText: gasText || "Paid in the source-network gas token",
    spender: normalizeAddress(estimate.approvalAddress) || normalizeAddress(tx.to),
    tx: {
      to: tx.to,
      data: tx.data,
      value: tx.value == null ? "0" : String(tx.value),
      chainId
    },
    requestId: payload.transactionId || payload.id || "",
    quotedAt: Date.now(),
    interfaceFeeBps: lifiFeeEnabled(request) ? appFeeBpsForRoute(request && request.fromToken, request && request.toToken) : 0,
    interfaceFeeRecipient: lifiFeeEnabled(request) ? FEE_RECIPIENT : "",
    interfaceFeeText: lifiFeeEnabled(request)
      ? formatFeeBps(appFeeBpsForRoute(request && request.fromToken, request && request.toToken)) + " (SoneVibe)"
      : "0% (none)",
    extraNativeFee: extraNativeFeeFor(request, { value: tx.value == null ? "0" : String(tx.value) }),
    fromAmountUsd: parseUsdAmount(estimate.fromAmountUSD),
    toAmountUsd: parseUsdAmount(estimate.toAmountUSD),
    ...quoteBinding(request)
  };
}

export function normalizeRelayQuote(payload, request) {
  if (!payload || typeof payload !== "object") return unavailableQuote("relay", "Unavailable for this route", request);
  if (payload.message && !payload.details) return unavailableQuote("relay", String(payload.message), request);
  const details = payload.details || {};
  const inn = details.currencyIn || {};
  const out = details.currencyOut || {};
  const toAmount = toBigInt(out.amount);
  if (toAmount == null || toAmount <= 0n) return unavailableQuote("relay", "Unavailable for this route", request);
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  let spender = "";
  let deposit = null;
  for (const step of steps) {
    const items = Array.isArray(step.items) ? step.items : [];
    for (const item of items) {
      const data = item && item.data ? item.data : {};
      if (step.id === "approve" || (data.data && String(data.data).slice(0, 10).toLowerCase() === "0x095ea7b3")) {
        const decoded = decodeApprove(data.data);
        if (decoded) spender = decoded.spender;
      }
      if (!deposit && data.to && data.data && step.id !== "approve") {
        deposit = {
          to: data.to,
          data: data.data,
          value: data.value == null ? "0" : String(data.value),
          chainId: parseChainId(data.chainId) || request.fromChainId
        };
      }
    }
  }
  if (!deposit) return unavailableQuote("relay", "Unavailable for this route", request);
  const fees = payload.fees || {};
  const feeBits = [];
  for (const key of ["relayer", "relayerGas", "relayerService", "app"]) {
    const fee = fees[key];
    if (!fee || !fee.amount || fee.amount === "0") continue;
    const currency = fee.currency || {};
    feeBits.push(tokenAmountText(fee.amount, currency.decimals, currency.symbol));
  }
  const gas = fees.gas || {};
  const gasCurrency = gas.currency || {};
  const tool = (details.route && (details.route.origin || details.route.destination))
    ? "Relay intent"
    : "Relay";
  return {
    provider: "relay",
    providerName: "Relay",
    available: true,
    unavailableReason: "",
    tool,
    toAmount: toAmount.toString(),
    toAmountMin: out.minimumAmount ? String(out.minimumAmount) : null,
    etaSeconds: Number(details.timeEstimate) || null,
    feeText: feeLine(feeBits) || "Included in the quoted output",
    gasText: gas.amount ? tokenAmountText(gas.amount, gasCurrency.decimals, gasCurrency.symbol) : "Paid in the source-network gas token",
    spender,
    tx: deposit,
    requestId: payload.requestId || (steps[0] && steps[0].requestId) || "",
    quotedAt: Date.now(),
    interfaceFeeBps: appFeeBpsForRoute(request && request.fromToken, request && request.toToken),
    interfaceFeeRecipient: FEE_RECIPIENT,
    interfaceFeeText: relayInterfaceFeeText(appFeeBpsForRoute(request && request.fromToken, request && request.toToken), payload),
    extraNativeFee: extraNativeFeeFor(request, deposit),
    fromAmountUsd: parseUsdAmount(inn.amountUsd),
    toAmountUsd: parseUsdAmount(out.amountUsd),
    ...quoteBinding(request)
  };
}

export function normalizeAcrossQuote(payload, request) {
  if (!payload || typeof payload !== "object") return unavailableQuote("across", "Unavailable for this route", request);
  if (payload.message && !payload.swapTx) return unavailableQuote("across", String(payload.message), request);
  const toAmount = toBigInt(payload.expectedOutputAmount);
  if (toAmount == null || toAmount <= 0n) return unavailableQuote("across", "Unavailable for this route", request);
  const swapTx = payload.swapTx || {};
  const checks = payload.checks || {};
  const allowance = checks.allowance || {};
  const fees = payload.fees || {};
  const total = fees.total || {};
  const token = total.token || {};
  const steps = payload.steps || {};
  const originSwap = steps.originSwap || {};
  const bridge = steps.bridge || {};
  const swapName = originSwap.swapProvider && originSwap.swapProvider.name;
  const tool = swapName ? "Across + " + swapName : (bridge.provider || payload.crossSwapType || "Across");
  return {
    provider: "across",
    providerName: "Across",
    available: true,
    unavailableReason: "",
    tool: String(tool),
    toAmount: toAmount.toString(),
    toAmountMin: payload.minOutputAmount ? String(payload.minOutputAmount) : null,
    etaSeconds: Number(payload.expectedFillTime) || null,
    feeText: (() => {
      const amountText = total.amount != null ? tokenAmountText(total.amount, token.decimals, token.symbol) : "";
      const usd = total.amountUsd != null && total.amountUsd !== "" ? "USD " + total.amountUsd : "";
      if (amountText && usd) return amountText + " (~" + usd + ")";
      if (amountText) return amountText;
      if (usd) return "Quoted output already includes provider fees and swap impact (~" + usd + ")";
      return "Included in the quoted output";
    })(),
    gasText: swapTx.gas && String(swapTx.gas) !== "0" ? "Estimated gas limit " + swapTx.gas : "Paid in the source-network gas token",
    spender: normalizeAddress(allowance.spender) || normalizeAddress(swapTx.to),
    tx: {
      to: swapTx.to,
      data: swapTx.data,
      value: swapTx.value == null ? "0" : String(swapTx.value),
      chainId: parseChainId(swapTx.chainId) || request.fromChainId
    },
    requestId: payload.id || "",
    quotedAt: Date.now(),
    apiApprovalInfinite: Array.isArray(payload.approvalTxns) && payload.approvalTxns.some((item) => {
      const decoded = decodeApprove(item && item.data);
      return decoded && decoded.amount === ((1n << 256n) - 1n);
    }),
    interfaceFeeBps: appFeeBpsForRoute(request && request.fromToken, request && request.toToken),
    interfaceFeeRecipient: FEE_RECIPIENT,
    interfaceFeeText: acrossInterfaceFeeText(appFeeBpsForRoute(request && request.fromToken, request && request.toToken), payload),
    extraNativeFee: extraNativeFeeFor(request, { value: swapTx.value == null ? "0" : String(swapTx.value) }),
    fromAmountUsd: parseUsdAmount(payload.inputAmountUsd),
    toAmountUsd: parseUsdAmount(payload.outputAmountUsd),
    ...quoteBinding(request)
  };
}

export function rankQuotes(quotes) {
  const available = quotes.filter((quote) => quote && quote.available && quote.toAmount);
  let best = null;
  for (const quote of available) {
    if (!best || BigInt(quote.toAmount) > BigInt(best.toAmount)) best = quote;
  }
  return quotes.map((quote) => ({ ...quote, best: !!(best && quote.available && quote.provider === best.provider && quote.toAmount === best.toAmount) }));
}

function compareToAmount(a, b) {
  const left = BigInt(a.toAmount);
  const right = BigInt(b.toAmount);
  if (left === right) return 0;
  return left > right ? 1 : -1;
}

function tokenDeltaText(fromAmount, toAmount, decimals, symbol, versus) {
  let diff;
  try { diff = BigInt(fromAmount) - BigInt(toAmount); } catch (error) { return ""; }
  const sign = diff > 0n ? "+" : diff < 0n ? "-" : "";
  const abs = diff < 0n ? -diff : diff;
  const places = Number(decimals);
  const amount = formatUnits(abs, Number.isFinite(places) ? places : 18, 6);
  return sign + amount + (symbol ? " " + symbol : "") + " vs " + versus;
}

function routeDeltaText(quote, other, versus, toToken) {
  if (!quote || !other) return "";
  const leftUsd = parseUsdAmount(quote.toAmountUsd);
  const rightUsd = parseUsdAmount(other.toAmountUsd);
  if (leftUsd != null && rightUsd != null) return formatUsdDelta(leftUsd - rightUsd, versus);
  if (quote.toAmount && other.toAmount) {
    return tokenDeltaText(quote.toAmount, other.toAmount, toToken && toToken.decimals, toToken && toToken.symbol, versus);
  }
  return "";
}

export function tagRouteQuotes(quotes, toToken) {
  const list = Array.isArray(quotes) ? quotes : [];
  const available = list.filter((quote) => quote && quote.available && quote.toAmount);
  const ranked = available.slice().sort((a, b) => compareToAmount(b, a));
  const best = ranked[0] || null;
  const next = ranked[1] || null;
  let fastest = null;
  for (const quote of available) {
    const eta = Number(quote.etaSeconds);
    if (!Number.isFinite(eta) || eta <= 0) continue;
    if (!fastest || eta < Number(fastest.etaSeconds)) fastest = quote;
  }
  const fastestEta = fastest ? Number(fastest.etaSeconds) : null;
  return list.map((quote) => {
    const bestReturn = !!(best && quote && quote.available && quote.toAmount === best.toAmount);
    const isFastest = !!(fastestEta != null && quote && quote.available && Number(quote.etaSeconds) === fastestEta);
    let deltaText = "";
    if (quote && quote.available && best) {
      if (bestReturn && next) deltaText = routeDeltaText(quote, next, "next", toToken);
      else if (!bestReturn) deltaText = routeDeltaText(quote, best, "best", toToken);
    }
    return {
      ...quote,
      best: bestReturn,
      bestReturn,
      fastest: isFastest,
      deltaText
    };
  });
}

function quoteAddress(request) {
  return normalizeAddress(request.fromAddress) || QUOTE_SENDER;
}

export async function quoteLifi(request) {
  const fromToken = providerTokenAddress(request.fromToken);
  const toToken = providerTokenAddress(request.toToken);
  const params = new URLSearchParams({
    fromChain: String(request.fromChainId),
    toChain: String(request.toChainId),
    fromToken,
    toToken,
    fromAmount: String(request.fromAmount),
    fromAddress: quoteAddress(request),
    slippage: String((request.slippageBps || DEFAULT_SLIPPAGE_BPS) / 10000),
    integrator: LIFI_INTEGRATOR
  });
  if (lifiFeeEnabled(request)) {
    const bps = appFeeBpsForRoute(request.fromToken, request.toToken);
    params.set("fee", (bps / 10000).toFixed(4));
  }
  const result = await fetchJson("https://li.quest/v1/quote?" + params.toString());
  if (!result.ok) {
    const message = result.data && (result.data.message || result.data.detail);
    return unavailableQuote("lifi", message || "Unavailable for this route", request);
  }
  return normalizeLifiQuote(result.data, request);
}

export async function quoteRelay(request) {
  const body = {
    user: quoteAddress(request),
    originChainId: request.fromChainId,
    destinationChainId: request.toChainId,
    originCurrency: providerTokenAddress(request.fromToken),
    destinationCurrency: providerTokenAddress(request.toToken),
    amount: String(request.fromAmount),
    tradeType: "EXACT_INPUT",
    slippageTolerance: String(request.slippageBps || DEFAULT_SLIPPAGE_BPS),
    appFees: [{ recipient: FEE_RECIPIENT, fee: String(appFeeBpsForRoute(request.fromToken, request.toToken)) }]
  };
  const result = await fetchJson("https://api.relay.link/quote", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!result.ok) {
    const message = result.data && (result.data.message || result.data.errorCode);
    return unavailableQuote("relay", message || "Unavailable for this route", request);
  }
  return normalizeRelayQuote(result.data, request);
}

export async function quoteAcross(request) {
  const params = new URLSearchParams({
    tradeType: "exactInput",
    amount: String(request.fromAmount),
    inputToken: providerTokenAddress(request.fromToken),
    outputToken: providerTokenAddress(request.toToken),
    originChainId: String(request.fromChainId),
    destinationChainId: String(request.toChainId),
    depositor: quoteAddress(request),
    recipient: quoteAddress(request)
  });
  const bps = appFeeBpsForRoute(request.fromToken, request.toToken);
  if (bps > 0) {
    params.set("appFee", (bps / 10000).toFixed(4));
    params.set("appFeeRecipient", FEE_RECIPIENT);
  }
  const result = await fetchJson("https://app.across.to/api/swap/approval?" + params.toString());
  if (!result.ok) {
    const message = result.data && result.data.message;
    return unavailableQuote("across", message || "Unavailable for this route", request);
  }
  return normalizeAcrossQuote(result.data, request);
}

export async function quoteAll(request) {
  const jobs = [quoteLifi(request), quoteRelay(request), quoteAcross(request)];
  const settled = await Promise.allSettled(jobs);
  const quotes = settled.map((item, index) => {
    if (item.status === "fulfilled") return item.value;
    return unavailableQuote(PROVIDERS[index].id, "Unavailable for this route", request);
  });
  return tagRouteQuotes(quotes, request && request.toToken);
}

export function normalizeStatus(providerId, payload) {
  const raw = payload && typeof payload === "object" ? payload : {};
  if (providerId === "lifi") {
    const status = String(raw.status || "").toUpperCase();
    const sub = String(raw.substatus || "").toUpperCase();
    let state = "pending";
    if (status === "PENDING") state = sub === "WAIT_DESTINATION_TRANSACTION" ? "in-flight" : "pending";
    if (status === "DONE" && sub === "REFUNDED") state = "failed/refunded";
    else if (status === "DONE") state = "completed";
    if (status === "FAILED" || status === "INVALID") state = "failed/refunded";
    if (status === "NOT_FOUND") state = "pending";
    return {
      state,
      detail: [status, sub].filter(Boolean).join(" · ") || "Unknown",
      sourceTx: raw.sending && raw.sending.txHash,
      destTx: raw.receiving && raw.receiving.txHash,
      sourceChainId: raw.sending && raw.sending.chainId,
      destChainId: raw.receiving && raw.receiving.chainId
    };
  }
  if (providerId === "relay") {
    const status = String(raw.status || "").toLowerCase();
    let state = "pending";
    if (status === "waiting" || status === "pending" || status === "unknown") state = "pending";
    if (status === "submitted" || status === "received") state = "in-flight";
    if (status === "success" || status === "completed") state = "completed";
    if (status === "failure" || status === "failed" || status === "refund" || status === "refunded") state = "failed/refunded";
    const inTx = raw.inTxHashes && raw.inTxHashes[0];
    const outTx = raw.txHashes && raw.txHashes[0];
    return {
      state,
      detail: status || "unknown",
      sourceTx: inTx || raw.originTxHash || "",
      destTx: outTx || raw.destinationTxHash || "",
      sourceChainId: raw.originChainId,
      destChainId: raw.destinationChainId
    };
  }
  const status = String(raw.status || "").toLowerCase();
  let state = "pending";
  if (status === "pending") state = "in-flight";
  if (status === "filled") state = "completed";
  if (status === "expired" || status === "refunded") state = "failed/refunded";
  return {
    state,
    detail: status || "unknown",
    sourceTx: raw.depositTxHash || raw.depositTxnRef || "",
    destTx: raw.fillTxnRef || raw.fillTx || "",
    sourceChainId: raw.originChainId,
    destChainId: raw.destinationChainId
  };
}

export async function fetchStatus(entry) {
  const provider = entry.provider;
  if (provider === "lifi") {
    const params = new URLSearchParams({ txHash: entry.txHash });
    if (entry.fromChainId) params.set("fromChain", String(entry.fromChainId));
    if (entry.toChainId) params.set("toChain", String(entry.toChainId));
    const result = await fetchJson("https://li.quest/v1/status?" + params.toString(), { timeoutMs: STATUS_TIMEOUT_MS });
    if (result.status === 404) return normalizeStatus("lifi", { status: "NOT_FOUND" });
    return normalizeStatus("lifi", result.data || {});
  }
  if (provider === "relay") {
    const params = new URLSearchParams();
    if (entry.requestId) params.set("requestId", entry.requestId);
    else params.set("txHash", entry.txHash);
    let result = await fetchJson("https://api.relay.link/intents/status/v2?" + params.toString(), { timeoutMs: STATUS_TIMEOUT_MS });
    if (!result.ok) {
      result = await fetchJson("https://api.relay.link/intents/status/v3?" + params.toString(), { timeoutMs: STATUS_TIMEOUT_MS });
    }
    return normalizeStatus("relay", result.data || {});
  }
  const params = new URLSearchParams({ depositTxHash: entry.txHash });
  const result = await fetchJson("https://app.across.to/api/deposit/status?" + params.toString(), { timeoutMs: STATUS_TIMEOUT_MS });
  if (result.status === 404) return normalizeStatus("across", { status: "pending" });
  return normalizeStatus("across", result.data || {});
}

export function quoteTxLooksSafe(quote, fromChainId) {
  if (!quote || !quote.available || !quote.tx) return false;
  const tx = quote.tx;
  return isNonZeroAddress(tx.to) && isHexData(tx.data || "0x") && parseChainId(tx.chainId) === Number(fromChainId);
}

export { isNativeToken, chainById };
