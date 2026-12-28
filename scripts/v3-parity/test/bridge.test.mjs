// Offline checks for the Bridge page registry, exact approvals, quote/status
// normalization, transaction safety, and the shared Bridge nav link.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CHAINS,
  ETHEREUM_USDT,
  FEE_RECIPIENT,
  LIFI_FEE_ENABLED,
  LIFI_INTEGRATOR,
  NATIVE_ADDRESS,
  QUOTE_SENDER,
  STABLE_FEE_BPS,
  VOLATILE_FEE_BPS,
  ZERO_ADDRESS,
  amountFromPercent,
  appFeeBpsForRoute,
  chainById,
  flipRoute,
  formatFeeBps,
  isStableToken,
  mapTokenKeyForChain,
  providerTokenAddress,
  tokenByKey
} from "../../../docs/js/bridge/chains.js";
import {
  MAX_UINT256,
  assertExactAmount,
  assertQuoteMatchesExecution,
  assertWalletChain,
  decodeApprove,
  encodeApprove,
  encodeApproveReset,
  escapeHtml,
  isInfiniteAmount,
  parseUnits,
  planExactApproval,
  validateBridgeTx
} from "../../../docs/js/bridge/safety.js";
import {
  normalizeAcrossQuote,
  normalizeLifiQuote,
  normalizeRelayQuote,
  normalizeStatus,
  quoteAcross,
  quoteLifi,
  quoteRelay,
  rankQuotes,
  tagRouteQuotes
} from "../../../docs/js/bridge/providers.js";

const docs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../docs");
const read = (file) => fs.readFileSync(path.join(docs, file), "utf8");
const low = (value) => String(value).toLowerCase();

const EXPECTED = {
  56: {
    BNB: { address: NATIVE_ADDRESS, decimals: 18, native: true },
    USDT: { address: "0x55d398326f99059fF775485246999027B3197955", decimals: 18 },
    USDC: { address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", decimals: 18 },
    DAI: { address: "0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3", decimals: 18 },
    ETH: { address: "0x2170Ed0880ac9A755fd29B2688956BD959F933F8", decimals: 18 }
  },
  1: {
    ETH: { address: NATIVE_ADDRESS, decimals: 18, native: true },
    USDC: { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
    USDT: { address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
    DAI: { address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", decimals: 18 }
  },
  8453: {
    ETH: { address: NATIVE_ADDRESS, decimals: 18, native: true },
    USDC: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
    USDT: { address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", decimals: 6 },
    DAI: { address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", decimals: 18 }
  },
  42161: {
    ETH: { address: NATIVE_ADDRESS, decimals: 18, native: true },
    USDC: { address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
    USDT: { address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6 },
    DAI: { address: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", decimals: 18 }
  },
  1868: {
    ETH: { address: NATIVE_ADDRESS, decimals: 18, native: true },
    "USDC.e": { address: "0xbA9986D2381edf1DA03B0B9c1f8b00dc4AacC369", decimals: 6 },
    USDT: { address: "0x3A337a6adA9d885b6Ad95ec48F9b75f197b5AE35", decimals: 6 }
  }
};

test("bridge registry lists the five required networks and canonical tokens", () => {
  assert.deepEqual(CHAINS.map((chain) => chain.chainId), [56, 1, 8453, 42161, 1868]);
  for (const [chainId, tokens] of Object.entries(EXPECTED)) {
    const chain = chainById(Number(chainId));
    assert.ok(chain, chainId);
    for (const [key, expected] of Object.entries(tokens)) {
      const token = tokenByKey(Number(chainId), key);
      assert.ok(token, chainId + " " + key);
      assert.equal(token.decimals, expected.decimals, key);
      if (expected.native) {
        assert.equal(token.address, NATIVE_ADDRESS);
        assert.equal(providerTokenAddress(token), ZERO_ADDRESS);
      } else {
        assert.equal(low(token.address), low(expected.address), key);
      }
    }
  }
});

test("registry tokens that already exist in deployments or token-list keep the same address and decimals", () => {
  const files = ["deployments/bsc.json", "deployments/ethereum.json", "deployments/base.json", "deployments/soneium.json", "token-list.json"];
  const listed = [];
  for (const file of files) {
    const json = JSON.parse(read(file));
    listed.push(...(json.tokens || []));
    for (const pool of json.pools || []) {
      if (pool.token0) listed.push(pool.token0);
      if (pool.token1) listed.push(pool.token1);
    }
  }
  const byAddr = new Map(listed.filter((token) => token.address).map((token) => [low(token.address), token]));
  for (const chain of CHAINS) {
    for (const token of chain.tokens) {
      if (token.native) continue;
      const known = byAddr.get(low(token.address));
      if (!known) continue;
      if (known.decimals != null) assert.equal(known.decimals, token.decimals, token.address);
    }
  }
  const bsc = JSON.parse(read("deployments/bsc.json"));
  assert.equal(low(bsc.pools[0].token0.address), low(tokenByKey(56, "USDT").address));
});

test("exact-amount approval rejects infinite allowances and plans a USDT zero reset", () => {
  const usdc = tokenByKey(1, "USDC");
  const usdt = tokenByKey(1, "USDT");
  const spender = "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE";
  assert.throws(() => assertExactAmount(MAX_UINT256), /Infinite/);
  assert.equal(isInfiniteAmount(MAX_UINT256), true);
  assert.throws(() => encodeApprove(spender, MAX_UINT256), /Infinite/);
  assert.throws(() => planExactApproval({
    chainId: 1, token: usdc, spender, exactAmount: MAX_UINT256, currentAllowance: 0n
  }), /Infinite/);

  const exact = planExactApproval({
    chainId: 1, token: usdc, spender, exactAmount: 100000000n, currentAllowance: 0n
  });
  assert.equal(exact.length, 1);
  assert.equal(exact[0].amount, 100000000n);
  const data = encodeApprove(spender, 100000000n);
  const decoded = decodeApprove(data);
  assert.equal(decoded.amount, 100000000n);
  assert.equal(decoded.spender, low(spender));
  assert.equal(isInfiniteAmount(decoded.amount), false);

  const reset = planExactApproval({
    chainId: 1, token: usdt, spender, exactAmount: 2000000n, currentAllowance: 5n
  });
  assert.equal(reset.length, 2);
  assert.equal(reset[0].reset, true);
  assert.equal(reset[0].amount, 0n);
  assert.equal(reset[1].amount, 2000000n);
  assert.equal(encodeApproveReset(spender).endsWith("0".repeat(64)), true);

  const skip = planExactApproval({
    chainId: 56, token: tokenByKey(56, "USDT"), spender, exactAmount: 10n, currentAllowance: 10n
  });
  assert.deepEqual(skip, []);
  assert.equal(low(ETHEREUM_USDT), low(usdt.address));
});

test("transaction safety requires matching chainId and a non-zero target", () => {
  const good = validateBridgeTx({
    to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE",
    data: "0xabcdef",
    value: "0",
    chainId: 1
  }, 1);
  assert.equal(good.ok, true);
  const zero = validateBridgeTx({
    to: ZERO_ADDRESS,
    data: "0x",
    value: "0",
    chainId: 1
  }, 1);
  assert.equal(zero.ok, false);
  const mismatch = validateBridgeTx({
    to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE",
    data: "0x",
    value: "0",
    chainId: 56
  }, 1);
  assert.equal(mismatch.ok, false);
  assert.throws(() => assertWalletChain(56, 1), /does not match/);
  assert.equal(assertWalletChain("0x38", 56), 56);
  assert.equal(validateBridgeTx({ to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", data: "0xzz", chainId: 1 }, 1).ok, false);
});

test("quote normalization covers LI.FI, Relay and Across payloads", () => {
  const request = { fromChainId: 1, toChainId: 56 };
  const lifi = normalizeLifiQuote({
    tool: "near",
    toolDetails: { name: "NearIntents" },
    estimate: {
      toAmount: "99777790258665339992",
      toAmountMin: "99278901307372013292",
      executionDuration: 48,
      approvalAddress: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE",
      feeCosts: [{ amount: "250000", token: { decimals: 6, symbol: "USDC" } }],
      gasCosts: [{ amount: "11528394890526", amountUSD: "0.0182", token: { decimals: 18, symbol: "ETH" } }]
    },
    transactionRequest: {
      to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE",
      data: "0xabcdef",
      value: "0x0",
      chainId: 1
    }
  }, request);
  assert.equal(lifi.available, true);
  assert.equal(lifi.toAmount, "99777790258665339992");
  assert.equal(lifi.tool, "NearIntents");

  const relay = normalizeRelayQuote({
    requestId: "0xabc",
    details: {
      currencyOut: { amount: "99956384041939205807", minimumAmount: "97957256361100421691" },
      timeEstimate: 1
    },
    fees: {
      gas: { amount: "5110683092055", currency: { decimals: 18, symbol: "ETH" } },
      relayer: { amount: "101721", currency: { decimals: 6, symbol: "USDC" } }
    },
    steps: [
      {
        id: "approve",
        items: [{ data: { to: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", data: encodeApprove("0x4cD00E387622C35bDDb9b4c962C136462338BC31", 100000000n), chainId: 1, value: "0" } }]
      },
      {
        id: "deposit",
        items: [{ data: { to: "0x4cD00E387622C35bDDb9b4c962C136462338BC31", data: "0xe8017952", chainId: 1, value: "0" } }]
      }
    ]
  }, request);
  assert.equal(relay.available, true);
  assert.equal(relay.spender, "0x4cd00e387622c35bddb9b4c962c136462338bc31");
  assert.equal(relay.tx.to, "0x4cD00E387622C35bDDb9b4c962C136462338BC31");

  const across = normalizeAcrossQuote({
    expectedOutputAmount: "100053560607000000000",
    minOutputAmount: "99953607000000000000",
    expectedFillTime: 2,
    checks: { allowance: { spender: "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4" } },
    approvalTxns: [{ data: "0x095ea7b300000000000000000000000097ccdbea4632140639ad5ea9b944aa034eb15fd4ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" }],
    fees: { total: { amount: "14385", amountUsd: "0.014", token: { decimals: 6, symbol: "USDT" } } },
    steps: { originSwap: { swapProvider: { name: "uniswap/universal-router-02" } } },
    swapTx: { to: "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4", data: "0x1234", chainId: 1, value: "0", gas: "0" }
  }, request);
  assert.equal(across.available, true);
  assert.equal(across.apiApprovalInfinite, true);
  assert.equal(across.tool.includes("uniswap"), true);

  const ranked = rankQuotes([lifi, relay, across, { provider: "x", available: false }]);
  assert.equal(ranked.find((quote) => quote.best).provider, "across");
  assert.equal(normalizeLifiQuote({ message: "No route" }, request).available, false);
});

test("status normalization maps provider states to the Bridge labels", () => {
  assert.equal(normalizeStatus("lifi", { status: "PENDING", substatus: "WAIT_SOURCE_CONFIRMATIONS" }).state, "pending");
  assert.equal(normalizeStatus("lifi", { status: "PENDING", substatus: "WAIT_DESTINATION_TRANSACTION" }).state, "in-flight");
  assert.equal(normalizeStatus("lifi", { status: "DONE", substatus: "COMPLETED" }).state, "completed");
  assert.equal(normalizeStatus("lifi", { status: "DONE", substatus: "REFUNDED" }).state, "failed/refunded");
  assert.equal(normalizeStatus("relay", { status: "success" }).state, "completed");
  assert.equal(normalizeStatus("relay", { status: "refund" }).state, "failed/refunded");
  assert.equal(normalizeStatus("across", { status: "filled", fillTxnRef: "0x1" }).state, "completed");
  assert.equal(normalizeStatus("across", { status: "pending" }).state, "in-flight");
  assert.equal(normalizeStatus("across", { status: "refunded" }).state, "failed/refunded");
});

test("assertQuoteMatchesExecution binds a quote to the connected wallet and route", () => {
  const user = "0x2222222222222222222222222222222222222222";
  const other = "0x3333333333333333333333333333333333333333";
  const expected = {
    user,
    fromChainId: 1,
    toChainId: 56,
    fromTokenKey: "USDC",
    toTokenKey: "USDT",
    fromAmount: "100000000"
  };
  const quote = {
    quotedFor: user,
    fromChainId: 1,
    toChainId: 56,
    fromTokenKey: "USDC",
    toTokenKey: "USDT",
    fromAmount: "100000000"
  };
  assert.equal(assertQuoteMatchesExecution(quote, expected), true);
  assert.throws(() => assertQuoteMatchesExecution({ ...quote, quotedFor: "" }, expected), /not bound/);
  assert.throws(() => assertQuoteMatchesExecution({ ...quote, quotedFor: QUOTE_SENDER }, expected), /placeholder/);
  assert.throws(() => assertQuoteMatchesExecution({ ...quote, quotedFor: other }, expected), /does not match the connected account/);
  assert.throws(() => assertQuoteMatchesExecution({ ...quote, fromChainId: 8453 }, expected), /source chain/);
  assert.throws(() => assertQuoteMatchesExecution({ ...quote, toChainId: 42161 }, expected), /destination chain/);
  assert.throws(() => assertQuoteMatchesExecution({ ...quote, fromTokenKey: "USDT" }, expected), /source token/);
  assert.throws(() => assertQuoteMatchesExecution({ ...quote, toTokenKey: "USDC" }, expected), /destination token/);
  assert.throws(() => assertQuoteMatchesExecution({ ...quote, fromAmount: "1" }, expected), /amount/);
});

test("normalized quotes record the wallet and route they were built for", () => {
  const request = {
    fromChainId: 1,
    toChainId: 56,
    fromToken: { key: "USDC" },
    toToken: { key: "USDT" },
    fromAmount: "100000000",
    fromAddress: "0x2222222222222222222222222222222222222222"
  };
  const lifi = normalizeLifiQuote({
    estimate: { toAmount: "1", toAmountMin: "1", approvalAddress: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE" },
    transactionRequest: { to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", data: "0x", value: "0", chainId: 1 }
  }, request);
  assert.equal(lifi.quotedFor, request.fromAddress);
  assert.equal(lifi.fromTokenKey, "USDC");
  assert.equal(lifi.fromAmount, "100000000");
  const unbound = normalizeLifiQuote({ message: "No route" }, { ...request, fromAddress: "" });
  assert.equal(unbound.quotedFor, "");
  const placeholder = normalizeLifiQuote({ message: "No route" }, { ...request, fromAddress: QUOTE_SENDER });
  assert.equal(placeholder.quotedFor, "");
});

test("appFeeBpsForRoute charges 5 bps on stable pairs and 10 bps when either side is volatile", () => {
  const usdc = tokenByKey(1, "USDC");
  const usdt = tokenByKey(56, "USDT");
  const dai = tokenByKey(1, "DAI");
  const usdce = tokenByKey(1868, "USDC.e");
  const eth = tokenByKey(1, "ETH");
  const bnb = tokenByKey(56, "BNB");
  assert.equal(STABLE_FEE_BPS, 5);
  assert.equal(VOLATILE_FEE_BPS, 10);
  assert.equal(isStableToken(usdc), true);
  assert.equal(isStableToken(usdce), true);
  assert.equal(isStableToken(eth), false);
  assert.equal(appFeeBpsForRoute(usdc, usdt), 5);
  assert.equal(appFeeBpsForRoute(dai, usdce), 5);
  assert.equal(appFeeBpsForRoute(eth, usdt), 10);
  assert.equal(appFeeBpsForRoute(bnb, usdc), 10);
  assert.equal(appFeeBpsForRoute(eth, eth), 10);
  assert.equal(formatFeeBps(5), "0.05%");
  assert.equal(formatFeeBps(10), "0.10%");
  assert.equal(formatFeeBps(0), "0%");
  assert.equal(FEE_RECIPIENT, "0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE");
  assert.equal(LIFI_INTEGRATOR, "sonevibe");
  assert.equal(LIFI_FEE_ENABLED, true);
});

test("Relay normalization records the app fee and extra native value on ERC-20 routes", () => {
  const request = {
    fromChainId: 1,
    toChainId: 56,
    fromToken: tokenByKey(1, "USDC"),
    toToken: tokenByKey(56, "USDT"),
    fromAmount: "100000000"
  };
  const relay = normalizeRelayQuote({
    requestId: "0xabc",
    details: {
      currencyOut: { amount: "99956384041939205807", minimumAmount: "97957256361100421691" },
      timeEstimate: 1
    },
    fees: {
      gas: { amount: "5110683092055", currency: { decimals: 18, symbol: "ETH" } },
      relayer: { amount: "101721", currency: { decimals: 6, symbol: "USDC" } },
      app: { amount: "50000", amountFormatted: "0.05", currency: { decimals: 6, symbol: "USDC" } }
    },
    steps: [
      {
        id: "approve",
        items: [{ data: { to: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", data: encodeApprove("0x4cD00E387622C35bDDb9b4c962C136462338BC31", 100000000n), chainId: 1, value: "0" } }]
      },
      {
        id: "deposit",
        items: [{ data: { to: "0x4cD00E387622C35bDDb9b4c962C136462338BC31", data: "0xe8017952", chainId: 1, value: "12345" } }]
      }
    ]
  }, request);
  assert.equal(relay.available, true);
  assert.equal(relay.interfaceFeeBps, 5);
  assert.equal(relay.interfaceFeeRecipient, FEE_RECIPIENT);
  assert.equal(relay.interfaceFeeText, "0.05% (0.05 USDC)");
  assert.equal(relay.extraNativeFee, "12345");

  const fallback = normalizeRelayQuote({
    details: { currencyOut: { amount: "1", minimumAmount: "1" } },
    fees: { app: { amount: "1" } },
    steps: [{ id: "deposit", items: [{ data: { to: "0x4cD00E387622C35bDDb9b4c962C136462338BC31", data: "0xe8017952", chainId: 1, value: "0" } }] }]
  }, { ...request, fromToken: tokenByKey(1, "ETH"), toToken: tokenByKey(56, "USDT") });
  assert.equal(fallback.interfaceFeeBps, 10);
  assert.equal(fallback.interfaceFeeText, "0.10% (SoneVibe)");
  assert.equal(fallback.extraNativeFee, "0");
});

test("LI.FI fee toggle, Across interface fee, and extraNativeFee on ERC-20 routes", () => {
  const request = {
    fromChainId: 1,
    toChainId: 56,
    fromToken: tokenByKey(1, "USDC"),
    toToken: tokenByKey(56, "USDT"),
    fromAmount: "100000000"
  };
  const payload = {
    estimate: { toAmount: "1", toAmountMin: "1", approvalAddress: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE" },
    transactionRequest: { to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", data: "0x", value: "777", chainId: 1 }
  };
  const on = normalizeLifiQuote(payload, request);
  assert.equal(on.interfaceFeeBps, 5);
  assert.equal(on.interfaceFeeRecipient, FEE_RECIPIENT);
  assert.equal(on.interfaceFeeText, "0.05% (SoneVibe)");
  assert.equal(on.extraNativeFee, "777");

  const override = normalizeLifiQuote(payload, { ...request, lifiFeeEnabled: true });
  assert.equal(override.interfaceFeeBps, 5);
  assert.equal(override.interfaceFeeRecipient, FEE_RECIPIENT);
  assert.equal(override.interfaceFeeText, "0.05% (SoneVibe)");

  const volatile = normalizeLifiQuote(payload, {
    ...request,
    fromToken: tokenByKey(1, "ETH"),
    lifiFeeEnabled: true
  });
  assert.equal(volatile.interfaceFeeBps, 10);
  assert.equal(volatile.interfaceFeeText, "0.10% (SoneVibe)");
  assert.equal(volatile.extraNativeFee, "0");

  const across = normalizeAcrossQuote({
    expectedOutputAmount: "1",
    minOutputAmount: "1",
    swapTx: { to: "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4", data: "0x1234", chainId: 1, value: "42" }
  }, request);
  assert.equal(across.interfaceFeeBps, 5);
  assert.equal(across.interfaceFeeRecipient, FEE_RECIPIENT);
  assert.equal(across.interfaceFeeText, "0.05% (SoneVibe)");
  assert.equal(across.extraNativeFee, "42");
});

test("Across normalization records the app fee for stable and volatile routes", () => {
  const request = {
    fromChainId: 1,
    toChainId: 56,
    fromToken: tokenByKey(1, "USDC"),
    toToken: tokenByKey(56, "USDT"),
    fromAmount: "100000000"
  };
  const swapTx = { to: "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4", data: "0x1234", chainId: 1, value: "0" };
  const withApp = normalizeAcrossQuote({
    expectedOutputAmount: "1",
    minOutputAmount: "1",
    fees: {
      total: {
        details: {
          app: { amount: "49970", amountUsd: "0.04997", token: { decimals: 6, symbol: "USDT", address: "0x55d398326f99059fF775485246999027B3197955", chainId: 56 }, pct: "0.0005" }
        }
      }
    },
    swapTx
  }, request);
  assert.equal(withApp.interfaceFeeBps, 5);
  assert.equal(withApp.interfaceFeeRecipient, FEE_RECIPIENT);
  assert.equal(withApp.interfaceFeeText, "0.05% (0.04997 USDT)");

  const withoutApp = normalizeAcrossQuote({
    expectedOutputAmount: "1",
    minOutputAmount: "1",
    swapTx
  }, request);
  assert.equal(withoutApp.interfaceFeeBps, 5);
  assert.equal(withoutApp.interfaceFeeRecipient, FEE_RECIPIENT);
  assert.equal(withoutApp.interfaceFeeText, "0.05% (SoneVibe)");

  const volatileRequest = { ...request, fromToken: tokenByKey(1, "ETH"), toToken: tokenByKey(56, "USDT") };
  const volatileWithApp = normalizeAcrossQuote({
    expectedOutputAmount: "1",
    minOutputAmount: "1",
    fees: {
      total: {
        details: {
          app: { amount: "99940", amountUsd: "0.09994", token: { decimals: 6, symbol: "USDT" }, pct: "0.001" }
        }
      }
    },
    swapTx
  }, volatileRequest);
  assert.equal(volatileWithApp.interfaceFeeBps, 10);
  assert.equal(volatileWithApp.interfaceFeeRecipient, FEE_RECIPIENT);
  assert.equal(volatileWithApp.interfaceFeeText, "0.10% (0.09994 USDT)");

  const volatileWithoutApp = normalizeAcrossQuote({
    expectedOutputAmount: "1",
    minOutputAmount: "1",
    fees: { total: { details: { app: { amount: "0", token: { decimals: 6, symbol: "USDT" } } } } },
    swapTx
  }, volatileRequest);
  assert.equal(volatileWithoutApp.interfaceFeeBps, 10);
  assert.equal(volatileWithoutApp.interfaceFeeRecipient, FEE_RECIPIENT);
  assert.equal(volatileWithoutApp.interfaceFeeText, "0.10% (SoneVibe)");
});

test("quoteRelay sends appFees and quoteLifi sends integrator and fee", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const href = String(url);
    if (href.includes("relay.link")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          details: { currencyOut: { amount: "1", minimumAmount: "1" } },
          fees: { app: { amountFormatted: "0.05", currency: { symbol: "USDC" } } },
          steps: [{ id: "deposit", items: [{ data: { to: "0x4cD00E387622C35bDDb9b4c962C136462338BC31", data: "0xe8017952", chainId: 1, value: "0" } }] }]
        })
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        estimate: { toAmount: "1", toAmountMin: "1", approvalAddress: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE" },
        transactionRequest: { to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", data: "0x", value: "0", chainId: 1 }
      })
    };
  };
  try {
    const request = {
      fromChainId: 1,
      toChainId: 56,
      fromToken: tokenByKey(1, "USDC"),
      toToken: tokenByKey(56, "USDT"),
      fromAmount: "100000000",
      fromAddress: "0x2222222222222222222222222222222222222222"
    };
    const relay = await quoteRelay(request);
    const relayBody = JSON.parse(calls[0].options.body);
    assert.equal(calls[0].url, "https://api.relay.link/quote");
    assert.deepEqual(relayBody.appFees, [{ recipient: FEE_RECIPIENT, fee: "5" }]);
    assert.equal(relay.interfaceFeeText, "0.05% (0.05 USDC)");

    const lifiStable = await quoteLifi(request);
    const stableUrl = new URL(calls[1].url);
    assert.equal(stableUrl.searchParams.get("integrator"), "sonevibe");
    assert.equal(stableUrl.searchParams.get("fee"), "0.0005");
    assert.equal(lifiStable.interfaceFeeBps, 5);
    assert.equal(lifiStable.interfaceFeeRecipient, FEE_RECIPIENT);
    assert.equal(lifiStable.interfaceFeeText, "0.05% (SoneVibe)");

    const lifiVolatile = await quoteLifi({ ...request, fromToken: tokenByKey(1, "ETH") });
    const volatileUrl = new URL(calls[2].url);
    assert.equal(volatileUrl.searchParams.get("integrator"), "sonevibe");
    assert.equal(volatileUrl.searchParams.get("fee"), "0.0010");
    assert.equal(lifiVolatile.interfaceFeeBps, 10);
    assert.equal(lifiVolatile.interfaceFeeRecipient, FEE_RECIPIENT);
    assert.equal(lifiVolatile.interfaceFeeText, "0.10% (SoneVibe)");

    const lifiOverride = await quoteLifi({ ...request, lifiFeeEnabled: true });
    assert.equal(new URL(calls[3].url).searchParams.get("fee"), "0.0005");
    assert.equal(lifiOverride.interfaceFeeBps, 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("quoteAcross sends appFee and appFeeRecipient for stable and volatile routes", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        expectedOutputAmount: "1",
        minOutputAmount: "1",
        fees: {
          total: {
            details: {
              app: { amount: "49970", token: { decimals: 6, symbol: "USDT" } }
            }
          }
        },
        swapTx: { to: "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4", data: "0x1234", chainId: 1, value: "0" }
      })
    };
  };
  try {
    const request = {
      fromChainId: 1,
      toChainId: 56,
      fromToken: tokenByKey(1, "USDC"),
      toToken: tokenByKey(56, "USDT"),
      fromAmount: "100000000",
      fromAddress: "0x2222222222222222222222222222222222222222"
    };
    const stable = await quoteAcross(request);
    const stableUrl = new URL(calls[0].url);
    assert.equal(stableUrl.origin + stableUrl.pathname, "https://app.across.to/api/swap/approval");
    assert.equal(stableUrl.searchParams.get("appFee"), "0.0005");
    assert.equal(stableUrl.searchParams.get("appFeeRecipient"), FEE_RECIPIENT);
    assert.equal(stable.interfaceFeeBps, 5);
    assert.equal(stable.interfaceFeeRecipient, FEE_RECIPIENT);
    assert.equal(stable.interfaceFeeText, "0.05% (0.04997 USDT)");

    const volatile = await quoteAcross({ ...request, fromToken: tokenByKey(1, "ETH") });
    const volatileUrl = new URL(calls[1].url);
    assert.equal(volatileUrl.searchParams.get("appFee"), "0.0010");
    assert.equal(volatileUrl.searchParams.get("appFeeRecipient"), FEE_RECIPIENT);
    assert.equal(volatile.interfaceFeeBps, 10);
    assert.equal(volatile.interfaceFeeRecipient, FEE_RECIPIENT);
    assert.equal(volatile.interfaceFeeText, "0.10% (0.04997 USDT)");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bridge UI shows the interface fee and pauses after an automatic quote refresh", () => {
  const app = read("js/bridge/app.js");
  assert.equal(app.includes("innerHTML"), false);
  assert.equal(app.includes('quote.interfaceFeeText || "0% (none)"'), true);
  assert.equal(app.includes("Quote refreshed. Review the updated minimum received and click Confirm and bridge again."), true);
  assert.equal(app.includes("Extra native fee"), true);
  assert.equal(app.includes("Fee recipient"), true);
  assert.match(app, /setStatus\("Quote refreshed[\s\S]*return;/);
});

test("nav.js and bridge.html expose the Bridge link, and API strings are escaped", () => {
  const nav = read("nav.js");
  assert.equal(nav.includes("['bridge.html', 'Bridge']"), true);
  assert.equal(nav.includes('href="bridge.html"') || nav.includes("bridge.html"), true);
  const html = read("bridge.html");
  assert.match(html, /js\/bridge\/app\.js/);
  assert.match(html, /Connect Wallet/);
  assert.equal(html.includes("SoneVibe Bridge"), true);
  assert.equal(escapeHtml('<img src=x onerror=alert(1)>'), "&lt;img src=x onerror=alert(1)&gt;");
  assert.equal(parseUnits("100", 6), 100000000n);
  assert.equal(parseUnits("1.5", 18), 1500000000000000000n);
});

test("USD normalization reads Relay, LI.FI and Across quote fields only when present", () => {
  const request = {
    fromChainId: 1,
    toChainId: 56,
    fromToken: tokenByKey(1, "USDC"),
    toToken: tokenByKey(56, "USDT"),
    fromAmount: "100000000"
  };
  const lifi = normalizeLifiQuote({
    estimate: {
      toAmount: "1",
      toAmountMin: "1",
      fromAmountUSD: "99.9707",
      toAmountUSD: "99.7049",
      approvalAddress: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE"
    },
    transactionRequest: { to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", data: "0x", value: "0", chainId: 1 }
  }, request);
  assert.equal(lifi.fromAmountUsd, 99.9707);
  assert.equal(lifi.toAmountUsd, 99.7049);

  const relay = normalizeRelayQuote({
    details: {
      currencyIn: { amount: "100000000", amountUsd: "99.975000" },
      currencyOut: { amount: "99905733989887746221", minimumAmount: "1", amountUsd: "99.815819" }
    },
    steps: [{ id: "deposit", items: [{ data: { to: "0x4cD00E387622C35bDDb9b4c962C136462338BC31", data: "0xe8017952", chainId: 1, value: "0" } }] }]
  }, request);
  assert.equal(relay.fromAmountUsd, 99.975);
  assert.equal(relay.toAmountUsd, 99.815819);

  const acrossMissing = normalizeAcrossQuote({
    expectedOutputAmount: "1",
    minOutputAmount: "1",
    swapTx: { to: "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4", data: "0x1234", chainId: 1, value: "0" }
  }, request);
  assert.equal(acrossMissing.fromAmountUsd, null);
  assert.equal(acrossMissing.toAmountUsd, null);

  const acrossPresent = normalizeAcrossQuote({
    expectedOutputAmount: "1",
    minOutputAmount: "1",
    inputAmountUsd: "99.97",
    outputAmountUsd: "100.05",
    swapTx: { to: "0x97CCDBea4632140639aD5eA9b944aa034eb15fD4", data: "0x1234", chainId: 1, value: "0" }
  }, request);
  assert.equal(acrossPresent.fromAmountUsd, 99.97);
  assert.equal(acrossPresent.toAmountUsd, 100.05);

  const lifiMissing = normalizeLifiQuote({
    estimate: { toAmount: "1", toAmountMin: "1", approvalAddress: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE" },
    transactionRequest: { to: "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", data: "0x", value: "0", chainId: 1 }
  }, request);
  assert.equal(lifiMissing.fromAmountUsd, null);
  assert.equal(lifiMissing.toAmountUsd, null);
});

test("route badges tag Best return, Fastest, and delta vs next or best", () => {
  const tagged = tagRouteQuotes([
    { provider: "across", available: true, toAmount: "200", toAmountUsd: 100.12, etaSeconds: 8 },
    { provider: "relay", available: true, toAmount: "150", toAmountUsd: 100.00, etaSeconds: 2 },
    { provider: "lifi", available: true, toAmount: "120", toAmountUsd: 99.70, etaSeconds: 40 },
    { provider: "x", available: false, toAmount: null, etaSeconds: 1 }
  ], tokenByKey(56, "USDT"));
  const across = tagged.find((quote) => quote.provider === "across");
  const relay = tagged.find((quote) => quote.provider === "relay");
  const lifi = tagged.find((quote) => quote.provider === "lifi");
  const missing = tagged.find((quote) => quote.provider === "x");
  assert.equal(across.bestReturn, true);
  assert.equal(across.best, true);
  assert.equal(across.fastest, false);
  assert.equal(across.deltaText, "+$0.12 vs next");
  assert.equal(relay.bestReturn, false);
  assert.equal(relay.fastest, true);
  assert.equal(relay.deltaText, "-$0.12 vs best");
  assert.equal(lifi.fastest, false);
  assert.equal(lifi.deltaText, "-$0.42 vs best");
  assert.equal(missing.bestReturn, false);
  assert.equal(missing.fastest, false);
  assert.equal(missing.deltaText, "");
});

test("flip route maps USDC and USDC.e when Soneium is involved", () => {
  assert.equal(mapTokenKeyForChain("USDC", 1868), "USDC.e");
  assert.equal(mapTokenKeyForChain("USDC.e", 1), "USDC");
  assert.equal(mapTokenKeyForChain("USDC.e", 56), "USDC");
  const toSoneium = flipRoute({
    fromChainId: 1,
    toChainId: 1868,
    fromTokenKey: "USDC",
    toTokenKey: "ETH"
  });
  assert.deepEqual(toSoneium, {
    fromChainId: 1868,
    toChainId: 1,
    fromTokenKey: "ETH",
    toTokenKey: "USDC"
  });
  const fromSoneium = flipRoute({
    fromChainId: 1868,
    toChainId: 56,
    fromTokenKey: "USDC.e",
    toTokenKey: "USDT"
  });
  assert.deepEqual(fromSoneium, {
    fromChainId: 56,
    toChainId: 1868,
    fromTokenKey: "USDT",
    toTokenKey: "USDC.e"
  });
  const stables = flipRoute({
    fromChainId: 1,
    toChainId: 56,
    fromTokenKey: "USDC",
    toTokenKey: "USDT"
  });
  assert.deepEqual(stables, {
    fromChainId: 56,
    toChainId: 1,
    fromTokenKey: "USDT",
    toTokenKey: "USDC"
  });
});

test("25/50/MAX chips use live balance and keep a native gas reserve floored at 0", () => {
  const usdc = tokenByKey(1, "USDC");
  const eth = tokenByKey(1, "ETH");
  const bnb = tokenByKey(56, "BNB");
  assert.equal(amountFromPercent(1_000_000n, 25, usdc), 250_000n);
  assert.equal(amountFromPercent(1_000_000n, 50, usdc), 500_000n);
  assert.equal(amountFromPercent(1_000_000n, 100, usdc), 1_000_000n);
  const oneEth = 10n ** 18n;
  assert.equal(amountFromPercent(oneEth, 25, eth), oneEth / 4n);
  assert.equal(amountFromPercent(oneEth, 50, eth), oneEth / 2n);
  assert.equal(amountFromPercent(oneEth, 100, eth), oneEth - 2n * 10n ** 15n);
  const oneBnb = 10n ** 18n;
  assert.equal(amountFromPercent(oneBnb, 100, bnb), oneBnb - 5n * 10n ** 15n);
  assert.equal(amountFromPercent(10n ** 15n, 100, eth), 0n);
  assert.equal(amountFromPercent(2n * 10n ** 15n, 100, bnb), 0n);
});

test("bridge scripts never use innerHTML, outerHTML, or insertAdjacentHTML", () => {
  const files = [
    "js/bridge/app.js",
    "js/bridge/chains.js",
    "js/bridge/providers.js",
    "js/bridge/safety.js",
    "js/bridge/badges.js"
  ];
  for (const file of files) {
    const source = read(file);
    assert.equal(source.includes("innerHTML"), false, file);
    assert.equal(source.includes("outerHTML"), false, file);
    assert.equal(source.includes("insertAdjacentHTML"), false, file);
  }
  const badges = read("js/bridge/badges.js");
  assert.equal(badges.includes('document.createElementNS("http://www.w3.org/2000/svg"'), true);
  assert.equal(badges.includes('document.createElement("img")'), true);
});

test("bridge badges use local PNG icons and never hotlink external logo CDNs", () => {
  const badges = read("js/bridge/badges.js");
  const referenced = [...badges.matchAll(/icons\/bridge\/(?:chains|tokens|providers)\/[A-Za-z0-9._-]+\.png/g)].map((match) => match[0]);
  assert.ok(referenced.length >= 13, "badges.js should reference the local PNG icons");
  assert.equal(badges.includes("icons/bridge/chains/1868.png"), true);
  assert.equal(badges.includes("icons/bridge/providers/relay.png"), true);
  assert.equal(badges.includes("icons/bridge/providers/lifi.png"), true);
  assert.equal(badges.includes("icons/bridge/providers/across.png"), true);
  for (const rel of new Set(referenced)) {
    const file = path.join(docs, rel);
    assert.equal(fs.existsSync(file), true, rel);
    const bytes = fs.readFileSync(file);
    assert.ok(bytes.length > 0, rel + " is empty");
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const webp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    assert.equal(png || webp, true, rel);
  }
  const app = read("js/bridge/app.js");
  assert.equal(app.includes("createProviderBadge(quote.provider"), true);
  assert.equal(app.includes("trackerProvider"), true);
  const bridgeDir = path.join(docs, "js/bridge");
  for (const name of fs.readdirSync(bridgeDir)) {
    if (!name.endsWith(".js")) continue;
    const source = fs.readFileSync(path.join(bridgeDir, name), "utf8");
    const lowSource = source.toLowerCase();
    assert.equal(source.includes("innerHTML"), false, name);
    assert.equal(source.includes("outerHTML"), false, name);
    assert.equal(source.includes("insertAdjacentHTML"), false, name);
    assert.equal(lowSource.includes("pancakeswap.finance"), false, name);
    assert.equal(lowSource.includes("icons.llamao.fi"), false, name);
    assert.equal(lowSource.includes("relay.link/apple-touch-icon"), false, name);
    assert.equal(lowSource.includes("assets.relay.link/icons"), false, name);
  }
});
