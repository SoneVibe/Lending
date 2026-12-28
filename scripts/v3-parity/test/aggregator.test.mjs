// Offline checks for the KyberSwap Aggregator fallback: fees, allowlists,
// exact approvals, quote binding, stale quotes, and transaction safety.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  CHAIN_SLUGS,
  FEE_RECIPIENT,
  KYBER_CLIENT_ID,
  KYBER_NATIVE,
  MAX_UINT256,
  META_AGGREGATION_ROUTER_V2,
  QUOTE_MAX_AGE_MS,
  ROUTER_ALLOWLIST,
  STABLE_FEE_BPS,
  SWAP_ABI,
  SWAP_SELECTOR,
  VOLATILE_FEE_BPS,
  ZERO_ADDRESS,
  aggregatorSupported,
  allowlistedRouter,
  applySlippage,
  assertExactApprovalAmount,
  assertExpectedFee,
  assertQuoteBinding,
  bindingsEqual,
  buildRoute,
  buildUrl,
  feeAmountFromInput,
  feeBpsForPair,
  feePercentLabel,
  fetchRoute,
  isStableFeeToken,
  kyberTokenAddress,
  quoteBinding,
  quoteIsStale,
  routesUrl,
  validateBuildPayload,
  validateRoutePayload
} from "../../../docs/js/v3/aggregator.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const docs = path.join(root, "docs");
const read = (file) => fs.readFileSync(path.join(docs, file), "utf8");
const low = (value) => String(value).toLowerCase();

async function loadEthers() {
  const candidates = [
    "ethers",
    pathToFileURL(path.join(root, "scripts/v3-stats/node_modules/ethers/lib.esm/index.js")).href,
    pathToFileURL("/tmp/ethers-check/node_modules/ethers/lib.esm/index.js").href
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

const ethers = await loadEthers();
if (!ethers) throw new Error("ethers is required to ABI-encode KyberSwap swap calldata");
const swapIface = new ethers.Interface([SWAP_ABI]);
function decodeKyberSwap(data) {
  const parsed = swapIface.decodeFunctionData("swap", data);
  return parsed.execution || parsed[0] || parsed;
}

const USDT = { symbol: "USDT", address: "0x55d398326f99059fF775485246999027B3197955" };
const USDC = { symbol: "USDC", address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d" };
const DAI = { symbol: "DAI", address: "0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3" };
const USD1 = { symbol: "USD1", address: "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d" };
const WBNB = { symbol: "WBNB", address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c" };
const BNB = { symbol: "BNB", native: true };
const ROUTER = META_AGGREGATION_ROUTER_V2;
const SENDER = "0x000000000000000000000000000000000000dEaD";

function extraFee(bps) {
  return {
    feeAmount: String(bps),
    chargeFeeBy: "currency_in",
    isInBps: true,
    feeReceiver: FEE_RECIPIENT.toLowerCase()
  };
}

function routePayload({ tokenIn, tokenOut, amountIn, amountOut, feeBps, router }) {
  return {
    code: 0,
    message: "successfully",
    data: {
      routerAddress: router || ROUTER,
      routeSummary: {
        tokenIn,
        tokenOut,
        amountIn: String(amountIn),
        amountOut: String(amountOut),
        extraFee: extraFee(feeBps),
        routerAddress: router || ROUTER,
        route: [[{ pool: "0x4d6d27e419181d384bb56d884e917eda1e5acd6e", tokenIn, tokenOut, exchange: "sonevibe" }]]
      }
    }
  };
}

function encodeSwap(overrides = {}) {
  const desc = {
    srcToken: overrides.srcToken || USDT.address,
    dstToken: overrides.dstToken || WBNB.address,
    srcReceivers: overrides.srcReceivers || [],
    srcAmounts: overrides.srcAmounts || [],
    feeReceivers: overrides.feeReceivers || [FEE_RECIPIENT],
    feeAmounts: overrides.feeAmounts || [10],
    dstReceiver: overrides.dstReceiver || SENDER,
    amount: overrides.amount == null ? 1000 : overrides.amount,
    minReturnAmount: overrides.minReturnAmount == null ? 1990 : overrides.minReturnAmount,
    flags: overrides.flags == null ? 0x280 : overrides.flags,
    permit: overrides.permit || "0x"
  };
  return swapIface.encodeFunctionData("swap", [{
    callTarget: "0x8F10B468b06c6FD214B65F87778827F7D113f996",
    approveTarget: ZERO_ADDRESS,
    targetData: "0x1234",
    desc,
    clientData: "0x"
  }]);
}

function buildExpected(overrides = {}) {
  return {
    chainId: 56,
    amountIn: 1000,
    nativeIn: false,
    feeBps: 10,
    minReturnAmount: 1990,
    tokenIn: USDT.address,
    tokenOut: WBNB.address,
    recipient: SENDER,
    ...overrides
  };
}

function buildPayload({ amountIn, amountOut, value, router, data, to, swap }) {
  return {
    code: 0,
    data: {
      amountIn: String(amountIn),
      amountOut: String(amountOut),
      routerAddress: router || ROUTER,
      to: to,
      transactionValue: String(value),
      data: data || encodeSwap(swap || { amount: amountIn, minReturnAmount: Math.min(Number(amountOut), 1990) })
    }
  };
}

test("aggregator is enabled on BNB Chain only", () => {
  assert.equal(aggregatorSupported(56), true);
  assert.equal(aggregatorSupported(1), false);
  assert.equal(aggregatorSupported(8453), false);
  assert.equal(CHAIN_SLUGS[56], "bsc");
  assert.equal(ROUTER_ALLOWLIST[56][0], ROUTER);
  assert.equal(allowlistedRouter(56, ROUTER), true);
  assert.equal(allowlistedRouter(56, "0x1111111111111111111111111111111111111111"), false);
});

test("native tokens use the KyberSwap native address", () => {
  assert.equal(kyberTokenAddress(BNB), KYBER_NATIVE);
  assert.equal(low(kyberTokenAddress(WBNB)), low(WBNB.address));
});

test("partner fee is 0.05% for stable pairs and 0.10% otherwise", () => {
  assert.equal(feeBpsForPair(56, USDT, USDC), STABLE_FEE_BPS);
  assert.equal(feeBpsForPair(56, DAI, USD1), STABLE_FEE_BPS);
  assert.equal(feeBpsForPair(56, { symbol: "USDC.e", address: "0x0000000000000000000000000000000000000001" }, USDT), STABLE_FEE_BPS);
  assert.equal(feeBpsForPair(56, BNB, USDT), VOLATILE_FEE_BPS);
  assert.equal(feeBpsForPair(56, USDT, WBNB), VOLATILE_FEE_BPS);
  assert.equal(isStableFeeToken(56, BNB), false);
  assert.equal(feePercentLabel(5), "0.05%");
  assert.equal(feePercentLabel(10), "0.10%");
  assert.equal(feeAmountFromInput(1000000000000000000n, 10), 1000000000000000n);
  assert.equal(feeAmountFromInput(1000000000000000000n, 5), 500000000000000n);
});

test("routes URL carries the client fee params and no API key", () => {
  const url = routesUrl(56, {
    tokenIn: USDT.address,
    tokenOut: WBNB.address,
    amountIn: "1000",
    feeAmount: 10,
    origin: SENDER
  });
  assert.match(url, /^https:\/\/aggregator-api\.kyberswap\.com\/bsc\/api\/v1\/routes\?/);
  assert.match(url, /feeAmount=10/);
  assert.match(url, /isInBps=true/);
  assert.match(url, /chargeFeeBy=currency_in/);
  assert.match(url, new RegExp("feeReceiver=" + FEE_RECIPIENT, "i"));
  assert.doesNotMatch(url, /api[_-]?key/i);
  assert.equal(buildUrl(56), "https://aggregator-api.kyberswap.com/bsc/api/v1/route/build");
  assert.equal(KYBER_CLIENT_ID, "sonevibe");
});

test("route payload must use the allowlisted router and expected fee", () => {
  const parsed = validateRoutePayload(routePayload({
    tokenIn: USDT.address,
    tokenOut: WBNB.address,
    amountIn: 1000,
    amountOut: 2000,
    feeBps: 10
  }), { chainId: 56, tokenIn: USDT.address, tokenOut: WBNB.address, amountIn: 1000, feeBps: 10 });
  assert.equal(low(parsed.routerAddress), low(ROUTER));
  assert.equal(parsed.amountOut, 2000n);

  assert.throws(() => validateRoutePayload(routePayload({
    tokenIn: USDT.address,
    tokenOut: WBNB.address,
    amountIn: 1000,
    amountOut: 2000,
    feeBps: 10,
    router: "0x1111111111111111111111111111111111111111"
  }), { chainId: 56, tokenIn: USDT.address, tokenOut: WBNB.address, amountIn: 1000, feeBps: 10 }), /allowlisted/);

  const badFee = routePayload({
    tokenIn: USDT.address,
    tokenOut: USDC.address,
    amountIn: 1000,
    amountOut: 999,
    feeBps: 10
  });
  assert.throws(() => validateRoutePayload(badFee, {
    chainId: 56, tokenIn: USDT.address, tokenOut: USDC.address, amountIn: 1000, feeBps: 5
  }), /partner fee/);
});

test("fee recipient and bps are re-checked", () => {
  assert.equal(assertExpectedFee(extraFee(5), 5), true);
  assert.throws(() => assertExpectedFee({ ...extraFee(5), feeReceiver: SENDER }, 5), /fee recipient/);
  assert.throws(() => assertExpectedFee({ ...extraFee(5), feeAmount: "10" }, 5), /fee amount/);
  assert.throws(() => assertExpectedFee({ ...extraFee(5), chargeFeeBy: "currency_out" }, 5), /input token/);
});

test("build payload enforces router, selector, decoded swap, and tx.value safety", () => {
  const erc20 = validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 2000, value: 0
  }), buildExpected(), decodeKyberSwap);
  assert.equal(erc20.value, 0n);
  assert.equal(low(erc20.desc.dstReceiver), low(SENDER));
  assert.equal(erc20.desc.feeAmounts[0], 10n);

  const native = validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 2000, value: 1000,
    swap: { srcToken: KYBER_NATIVE, dstToken: USDT.address, amount: 1000, minReturnAmount: 1990 }
  }), buildExpected({ nativeIn: true, tokenIn: KYBER_NATIVE, tokenOut: USDT.address }), decodeKyberSwap);
  assert.equal(native.value, 1000n);
  assert.equal(low(native.desc.srcToken), low(KYBER_NATIVE));

  assert.throws(() => validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 2000, value: 1
  }), buildExpected(), decodeKyberSwap), /unexpected native value/);

  assert.throws(() => validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 2000, value: 999,
    swap: { srcToken: KYBER_NATIVE, dstToken: USDT.address, amount: 1000 }
  }), buildExpected({ nativeIn: true, tokenIn: KYBER_NATIVE, tokenOut: USDT.address }), decodeKyberSwap), /does not equal/);

  assert.throws(() => validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 2000, value: 0, router: "0x1111111111111111111111111111111111111111"
  }), buildExpected(), decodeKyberSwap), /allowlisted/);

  assert.throws(() => validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 2000, value: 0, to: "0x1111111111111111111111111111111111111111"
  }), buildExpected(), decodeKyberSwap), /allowlisted/);

  assert.throws(() => validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 2000, value: 0, data: "0xdeadbeef" + "00".repeat(32)
  }), buildExpected(), decodeKyberSwap), /expected router function/);

  assert.throws(() => validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 2000, value: 0
  }), buildExpected()), /decoder is missing/);

  assert.throws(() => validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 2000, value: 0, data: SWAP_SELECTOR + "00".repeat(32)
  }), buildExpected(), decodeKyberSwap), /could not be decoded/);
});

test("decoded swap rejects tampered receiver, tokens, amount, fees, and minimums", () => {
  const attacker = "0x1111111111111111111111111111111111111111";
  const payload = (swap, extra = {}) => buildPayload({ amountIn: 1000, amountOut: 2000, value: 0, swap, ...extra });

  assert.throws(() => validateBuildPayload(payload({ dstReceiver: attacker }), buildExpected(), decodeKyberSwap), /recipient/);
  assert.throws(() => validateBuildPayload(payload({ dstReceiver: ZERO_ADDRESS }), buildExpected(), decodeKyberSwap), /recipient/);
  assert.throws(() => validateBuildPayload(payload({ minReturnAmount: 0 }), buildExpected(), decodeKyberSwap), /greater than zero/);
  assert.throws(() => validateBuildPayload(payload({ minReturnAmount: 1 }), buildExpected(), decodeKyberSwap), /below the quoted minimum/);
  assert.throws(() => validateBuildPayload(payload({ minReturnAmount: 1989 }), buildExpected(), decodeKyberSwap), /below the quoted minimum/);
  assert.throws(() => validateBuildPayload(payload({ srcToken: USDC.address }), buildExpected(), decodeKyberSwap), /input token/);
  assert.throws(() => validateBuildPayload(payload({ dstToken: USDC.address }), buildExpected(), decodeKyberSwap), /output token/);
  assert.throws(() => validateBuildPayload(payload({ amount: 999 }), buildExpected(), decodeKyberSwap), /input amount/);
  assert.throws(() => validateBuildPayload(payload({ feeReceivers: [attacker] }), buildExpected(), decodeKyberSwap), /fee receiver/);
  assert.throws(() => validateBuildPayload(payload({ feeReceivers: [] , feeAmounts: [] }), buildExpected(), decodeKyberSwap), /fee receiver/);
  assert.throws(() => validateBuildPayload(payload({ feeReceivers: [FEE_RECIPIENT, attacker], feeAmounts: [10, 10] }), buildExpected(), decodeKyberSwap), /fee receiver/);
  assert.throws(() => validateBuildPayload(payload({ feeAmounts: [5] }), buildExpected(), decodeKyberSwap), /fee amount/);
  assert.throws(() => validateBuildPayload(payload({ feeAmounts: [20] }), buildExpected(), decodeKyberSwap), /fee amount/);
  assert.throws(() => validateBuildPayload(payload({ feeAmounts: [1000] , flags: 0x200 }), buildExpected(), decodeKyberSwap), /fee amount/);
  assert.throws(() => validateBuildPayload(buildPayload({
    amountIn: 1000, amountOut: 1989, value: 0, swap: { minReturnAmount: 1990 }
  }), buildExpected(), decodeKyberSwap), /below the minimum received/);
});

test("exact approvals reject unlimited amounts", () => {
  assert.equal(assertExactApprovalAmount(123n), 123n);
  assert.throws(() => assertExactApprovalAmount(0n), /positive exact/);
  assert.throws(() => assertExactApprovalAmount(MAX_UINT256), /Infinite approvals/);
});

test("quotes bind to chain, wallet, tokens, amount, and slippage", () => {
  const binding = quoteBinding({
    chainId: 56,
    sender: SENDER,
    tokenIn: KYBER_NATIVE,
    tokenOut: USDT.address,
    amountIn: 1000n,
    slippageBps: 50n
  });
  assert.equal(bindingsEqual(binding, quoteBinding({
    chainId: 56,
    sender: SENDER.toLowerCase(),
    tokenIn: KYBER_NATIVE.toLowerCase(),
    tokenOut: USDT.address.toLowerCase(),
    amountIn: "1000",
    slippageBps: "50"
  })), true);
  assert.equal(assertQuoteBinding({ binding }, binding), true);
  assert.throws(() => assertQuoteBinding({ binding }, { ...binding, amountIn: "1001" }), /does not match/);
  assert.throws(() => assertQuoteBinding({ binding }, { ...binding, sender: "" }), /does not match/);
  assert.throws(() => assertQuoteBinding({ binding }, { ...binding, slippageBps: "100" }), /does not match/);
});

test("quotes older than 45 seconds are stale", () => {
  const now = 1_000_000;
  assert.equal(QUOTE_MAX_AGE_MS, 45000);
  assert.equal(quoteIsStale(now - 1000, now), false);
  assert.equal(quoteIsStale(now - 45000, now), false);
  assert.equal(quoteIsStale(now - 45001, now), true);
  assert.equal(quoteIsStale(0, now), true);
});

test("slippage minimum received matches the V3 floor", () => {
  assert.equal(applySlippage(10000n, 50n), 9950n);
  assert.equal(applySlippage(10000n, 501n), null);
});

test("fetchRoute and buildRoute validate live-shaped responses", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (String(url).includes("/routes")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(routePayload({
          tokenIn: KYBER_NATIVE.toLowerCase(),
          tokenOut: USDT.address,
          amountIn: 1000,
          amountOut: 5000,
          feeBps: 10
        }))
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(buildPayload({
        amountIn: 1000, amountOut: 5000, value: 1000,
        swap: { srcToken: KYBER_NATIVE, dstToken: USDT.address, amount: 1000, minReturnAmount: 4975, feeAmounts: [10] }
      }))
    };
  };
  const quote = await fetchRoute({
    chainId: 56,
    sender: SENDER,
    tokenIn: KYBER_NATIVE,
    tokenOut: USDT.address,
    tokenInMeta: BNB,
    tokenOutMeta: USDT,
    amountIn: 1000n,
    slippageBps: 50n
  }, { fetchImpl });
  assert.equal(quote.aggregator, true);
  assert.equal(quote.feeBps, 10);
  assert.equal(low(quote.routerAddress), low(ROUTER));
  assert.equal(calls[0].options.headers["x-client-id"], "sonevibe");
  assert.equal(calls[0].options.headers["X-Api-Key"], undefined);

  const built = await buildRoute({
    chainId: 56,
    sender: SENDER,
    recipient: SENDER,
    routeSummary: quote.routeSummary,
    amountIn: 1000n,
    nativeIn: true,
    slippageBps: 50,
    deadline: 1900000000,
    feeBps: 10,
    minReturnAmount: 4975n,
    tokenIn: KYBER_NATIVE,
    tokenOut: USDT.address
  }, { fetchImpl, decodeSwap: decodeKyberSwap });
  assert.equal(built.value, 1000n);
  assert.equal(built.minReturnAmount, 4975n);
  const body = JSON.parse(calls[1].options.body);
  assert.equal(body.sender, SENDER);
  assert.equal(body.slippageTolerance, 50);
  assert.equal(body.source, "sonevibe");
});

test("new aggregator files contain no HTML injection, secrets, or unlimited approvals", () => {
  const files = ["js/v3/aggregator.js", "js/v3/app.js", "v3.html"];
  for (const file of files) {
    const src = read(file);
    if (file !== "js/v3/app.js") {
      assert.equal(src.includes("innerHTML"), false, file);
      assert.equal(src.includes("outerHTML"), false, file);
      assert.equal(src.includes("insertAdjacentHTML"), false, file);
    }
    assert.equal(/api[_-]?key\s*[:=]/i.test(src), false, file);
  }
  const aggregator = read("js/v3/aggregator.js");
  assert.match(aggregator, /Infinite approvals are not allowed/);
  assert.equal(aggregator.includes("approve(.*MaxUint256"), false);
  const html = read("v3.html");
  assert.match(html, /id="routeSourceRow"/);
  assert.match(html, /Interface fee/);
  assert.match(html, /Fee recipient/);
  assert.match(html, /Router contract/);
  assert.match(html, /Route source/);
  const app = read("js/v3/app.js");
  assert.match(app, /External Aggregator \(KyberSwap\)/);
  assert.match(app, /KyberSwap Aggregator/);
  assert.match(app, /from "\.\/aggregator\.js"/);
  assert.match(app, /ensureAllowance\(state\.tokenIn, tradeSpend\(trade\), spender/);
  assert.match(app, /QUOTE_MAX_AGE_MS/);
  assert.match(app, /bindingsEqual\(latest\.binding, trade\.binding\)/);
  assert.match(app, /decodeKyberSwap/);
  assert.match(app, /minReturnAmount: minReturnAmount != null \? minReturnAmount : trade\.limit/);
  assert.match(app, /aggregatorBuildRequest\(latest, trade\.limit\)/);
  const others = ["v3-base.html", "v3-soneium.html", "v3-astar.html", "v3-polkadot.html", "v3-ethereum.html"];
  for (const page of others) {
    assert.equal(read(page).includes("routeSourceRow"), false, page);
  }
});
