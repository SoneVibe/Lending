/* SoneVibe DEX V3: the app behind v3.html, v3-base.html, v3-soneium.html, v3-astar.html and v3-polkadot.html.
   <body data-chain="..."> picks the entry in chains.js. Nothing below may name a network.

   Contract addresses come from the network's deployments/*.json. Missing or rejected addresses keep
   every action off and make no RPC call and no stats fetch.
   Every ERC-20 approval is an exact amount. Native value always travels with refundETH() in the same
   multicall. No private keys. */
import { CHAINS } from "./chains.js";
import { poolTvl, TVL_METHOD } from "./valuation.js";
import {
  RPC_BATCH_MAX, POSITION_CONCURRENCY, mapLimit, readWithRetry, settlePositionReads
} from "./positions-load.js";
import {
  MIN_TICK, MAX_TICK, MIN_SQRT_RATIO, MAX_SQRT_RATIO,
  getSqrtRatioAtTick, getTickAtSqrtRatio, sqrtPriceFromHuman, preferLabeledTick, usableTicks, roundTicks,
  alignTick, clampRange, formatSig, formatPriceInput, priceFloat, tickFloat, isqrt,
  fmtFloat, fmtPrice, amount0ForLiquidityUp, amount1ForLiquidityUp, ceilSig,
  getLiquidityForAmount0, getLiquidityForAmount1, liquidityForAmounts, amountsForLiquidity, applySlippage
} from "./math.js";
import { exposureOf } from "./markets.js";
import {
  isTransientQuoteError, isQuoteRevert, isInsufficientLiquidityError, noQuoteError
} from "./quote-errors.js";
import { recheckWalletSession } from "./wallet-session.js";
import {
  FEE_RECIPIENT,
  META_AGGREGATION_ROUTER_V2,
  QUOTE_MAX_AGE_MS,
  SWAP_ABI,
  aggregatorSupported,
  applySlippage as aggregatorApplySlippage,
  assertAllowlistedRouter,
  assertExactApprovalAmount,
  assertQuoteBinding,
  bindingsEqual,
  buildRoute,
  feeAmountFromInput,
  feeBpsForPair,
  feePercentLabel,
  fetchRoute,
  kyberTokenAddress,
  quoteBinding,
  quoteIsStale
} from "./aggregator.js";

(function () {
  "use strict";

  const CHAIN = CHAINS[document.body.dataset.chain];
  if (!CHAIN) throw new Error("Unknown network: set data-chain on <body>.");

  // Addresses are filled from the deployment manifest. Do not write them here.
  const V3_CONFIG = {
    chainId: CHAIN.chainId,
    chainName: CHAIN.walletName || CHAIN.name,
    nativeSymbol: CHAIN.native.symbol,
    explorer: CHAIN.explorer,
    rpcUrls: CHAIN.rpcUrls,
    deadlineSeconds: CHAIN.deadlineSeconds || 20 * 60,
    defaultSlippagePercent: 0.5,
    UniswapV3Factory: "",
    NonfungiblePositionManager: "",
    SwapRouter: "",
    QuoterV2: "",
    WETH9: ""
  };

  const RPC_TIMEOUT_MS = 20000;
  const TX_WAIT_TIMEOUT_MS = 180000;

  const ADDRESS_KEYS = [
    "UniswapV3Factory",
    "NonfungiblePositionManager",
    "SwapRouter",
    "QuoterV2",
    "WETH9"
  ];

  // Probe these tiers plus any in the deployment manifest. Only the factory
  // can enable a tier; manifest tick spacings are never used to build a mint.
  const FEE_CANDIDATES = CHAIN.feeCandidates;
  // Quote-currency preference for the human price direction.
  const STABLE_SYMBOLS = ["USDT", "USDC", "USDC.E", "BUSD", "SVUSD", "USD1", "FDUSD", "DAI", "TUSD", "USDD", "USD₮0"];
  const MAJOR_SYMBOLS = CHAIN.majorSymbols;
  const RESERVED_SYMBOLS = CHAIN.reservedSymbols || [];
  // Native amount kept back by Max so the transaction can still pay gas.
  const GAS_RESERVE_WEI = CHAIN.gasReserve;
  // Added to msg.value where the network needs it. refundETH() returns the unused part in the same multicall.
  const NATIVE_VALUE_BUFFER = CHAIN.nativeBuffer;
  const IMPACT_WARN_PPM = 30000n; // 3%
  const IMPACT_DANGER_PPM = 100000n; // 10%
  const TVL_CACHE_MS = 30000;
  const USD_CACHE_MS = 60000;
  // Stablecoins counted as about $1. Matched by address and decimals, never by symbol.
  let STABLE_ADDRESSES = [];

  // Multicall3 (same bytecode on every chain). Used only for read batching, and only after its
  // runtime bytecode hash matches; otherwise every read falls back to individual calls.
  const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
  const MULTICALL3_CODEHASH = "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891";
  const MC3_ABI = ["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)"];
  // Intermediate tokens tried for two-hop routes, matched by address.
  let ROUTE_BASES = [];
  const QUOTE_REFRESH_MS = 12000;
  // One prefix per network, so settings, imported tokens and history are never shared.
  const SETTINGS_KEY = CHAIN.storage + "_SETTINGS";
  const IMPORTED_KEY = CHAIN.storage + "_IMPORTED_TOKENS";
  const RECENT_KEY = CHAIN.storage + "_RECENT_TX";
  const KIND_KEY = CHAIN.storage + "_WALLET_KIND";
  const MAX_UINT128 = (1n << 128n) - 1n;

  const FACTORY_ABI = [
    "function owner() view returns (address)",
    "function feeAmountTickSpacing(uint24 fee) view returns (int24)",
    "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)"
  ];
  // Immutables shared by SwapRouter, NonfungiblePositionManager, and QuoterV2.
  const PERIPHERY_BIND_ABI = [
    "function factory() view returns (address)",
    "function WETH9() view returns (address)"
  ];
  const PERIPHERY_BIND_KEYS = ["SwapRouter", "NonfungiblePositionManager", "QuoterV2"];
  const POOL_ABI = [
    "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
    "function liquidity() view returns (uint128)"
  ];
  const QUOTER_ABI = [
    "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
    "function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
    "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
    "function quoteExactOutput(bytes path, uint256 amountOut) returns (uint256 amountIn, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)"
  ];
  const ROUTER_ABI = [
    "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
    "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
    "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
    "function exactOutput((bytes path, address recipient, uint256 deadline, uint256 amountOut, uint256 amountInMaximum) params) payable returns (uint256 amountIn)",
    "function multicall(bytes[] data) payable returns (bytes[] results)",
    "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
    "function refundETH() payable"
  ];
  const NPM_ABI = [
    "function balanceOf(address owner) view returns (uint256)",
    "function tokenOfOwnerByIndex(address owner, uint256 index) view returns (uint256)",
    "function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)",
    "function createAndInitializePoolIfNecessary(address token0, address token1, uint24 fee, uint160 sqrtPriceX96) payable returns (address pool)",
    "function mint((address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, address recipient, uint256 deadline) params) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
    "function increaseLiquidity((uint256 tokenId, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params) payable returns (uint128 liquidity, uint256 amount0, uint256 amount1)",
    "function decreaseLiquidity((uint256 tokenId, uint128 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline) params) payable returns (uint256 amount0, uint256 amount1)",
    "function collect((uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max) params) payable returns (uint256 amount0, uint256 amount1)",
    "function multicall(bytes[] data) payable returns (bytes[] results)",
    "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
    "function refundETH() payable",
    "function sweepToken(address token, uint256 amountMinimum, address recipient) payable",
    "function burn(uint256 tokenId) payable"
  ];
  const ERC20_ABI = [
    "function allowance(address owner, address spender) view returns (uint256)",
    "function approve(address spender, uint256 amount)",
    "function balanceOf(address owner) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
    "function name() view returns (string)"
  ];
  const WETH_ABI = [
    "function deposit() payable",
    "function withdraw(uint256 amount)"
  ];

  function requirePositiveValue(value, label) {
    if (typeof value !== "bigint" || value <= 0n) {
      throw new Error(label + " requires a value greater than zero.");
    }
    return value;
  }

  // Wrapped tokens are only called through deposit() and withdraw(uint256), never by a plain transfer.
  async function wrapNative(contract, value) {
    return contract.deposit({ value: requirePositiveValue(value, CHAIN.wrapped.symbol + " deposit") });
  }

  async function unwrapNative(contract, amount) {
    return contract.withdraw(requirePositiveValue(amount, CHAIN.wrapped.symbol + " withdraw"));
  }

  function assertNativeBundle(calls, value, iface) {
    if (value === 0n) return;
    requirePositiveValue(value, "Native " + CHAIN.native.symbol);
    const refund = iface.encodeFunctionData("refundETH", []);
    if (!Array.isArray(calls) || calls.indexOf(refund) === -1) {
      throw new Error("Native " + CHAIN.native.symbol + " must be bundled with refundETH in the same multicall.");
    }
  }

  const NATIVE = {
    native: true,
    symbol: CHAIN.native.symbol,
    name: CHAIN.native.name,
    decimals: 18,
    logoURI: CHAIN.native.logoURI
  };

  const announced = [];
  const state = {
    rpc: null,
    eth: null,
    provider: null,
    signer: null,
    user: null,
    kind: null,
    chainId: null,
    tokens: [],
    tokenIn: null,
    tokenOut: null,
    mintA: null,
    mintB: null,
    picking: null,
    fees: [],
    spacing: {},
    fee: null,
    feeAuto: true,
    routeSource: "auto",
    mintFee: null,
    quotedOut: null,
    quotedIn: null,
    swapPool: null,
    impactPpm: null,
    rateFlip: false,
    needsApproval: false,
    quoteSeq: 0,
    mintSeq: 0,
    mintInvert: false,
    mintInvertPair: null,
    mintPrice: null,
    range: null,
    mintIndependent: "A",
    mintNeeds: { A: true, B: true },
    watch: null,
    posInvert: {},
    overviewPool: null,
    overviewTask: null,
    wbnbUsd: null,
    balances: {},
    positions: [],
    tab: "swap",
    busy: false,
    mathOk: true,
    contractsVerified: false,
    closedReason: "",
    verifyingContracts: true,
    verifyError: null,
    fullRange: false,
    rangePreset: null,
    mintPool: null,
    mintIsNewPool: false,
    approveWait: null,
    reviewWait: null,
    slipAuto: true,
    quoting: false,
    quoteError: null,
    swapMode: "in",
    mc3: false,
    quotedAt: 0,
    txTitle: "",
    poolsLoaded: false
  };

  const $ = (id) => document.getElementById(id);

  function withTimeout(promise, ms, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message || "Request timed out. Please try again.")), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  function isSet(addr) {
    return typeof addr === "string"
      && typeof ethers !== "undefined"
      && ethers.isAddress(addr)
      && ethers.getAddress(addr) !== ethers.ZeroAddress;
  }

  function allAddressesConfigured() {
    return ADDRESS_KEYS.every((key) => isSet(V3_CONFIG[key]));
  }

  // status "pre-deploy" is a hard stop even when the file also contains addresses.
  function preDeployment() {
    return state.closedReason === "pre-deploy";
  }

  function nativeMsgValue(exact) {
    return exact > 0n ? exact + NATIVE_VALUE_BUFFER : 0n;
  }

  // With a buffer, the wallet must also cover the buffer and the gas reserve. Without one, the exact amount.
  function nativeWalletNeed(exact) {
    if (exact <= 0n) return 0n;
    return NATIVE_VALUE_BUFFER > 0n ? exact + NATIVE_VALUE_BUFFER + GAS_RESERVE_WEI : exact;
  }

  function nativeBalanceShort(balance, exact) {
    return balance != null && exact > 0n && balance < nativeWalletNeed(exact);
  }

  function mintSideShort(token, amount, balance) {
    if (!token || balance == null || amount == null) return false;
    if (token.native) return nativeBalanceShort(balance, amount);
    return amount > balance;
  }

  function closedMessage() {
    if (state.closedReason === "pre-deploy") {
      return CHAIN.name + " V3 contracts are not published. Actions are disabled. No on-chain data is loaded.";
    }
    if (state.closedReason === "weth") {
      return CHAIN.name + " deployment was rejected. Wrapped native must be canonical " + CHAIN.wrapped.symbol + ". Actions are disabled. No on-chain data is loaded.";
    }
    return CHAIN.name + " deployment configuration unavailable. Actions are disabled.";
  }

  function contractsReady() {
    return state.mathOk && state.contractsVerified && allAddressesConfigured();
  }

  function canSign() {
    return contractsReady() && !!state.user && state.chainId === V3_CONFIG.chainId && !!state.rpc;
  }

  function esc(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
  }

  const toastSeen = new Set();
  function toast(kind, title, hash) {
    const stack = $("toastStack");
    if (!stack) return;
    const key = kind + "|" + title + "|" + (hash || "");
    if (toastSeen.has(key)) return;
    toastSeen.add(key);
    setTimeout(() => toastSeen.delete(key), 15000);
    const item = document.createElement("div");
    item.className = "v3-toast " + kind;
    item.setAttribute("role", kind === "error" ? "alert" : "status");
    const icon = document.createElement("span");
    icon.className = "v3-toast-icon";
    icon.textContent = kind === "success" ? "✓" : (kind === "error" ? "!" : "↗");
    const body = document.createElement("div");
    body.className = "v3-toast-body";
    const strong = document.createElement("strong");
    strong.textContent = title;
    body.appendChild(strong);
    if (hash) {
      const link = document.createElement("a");
      link.href = V3_CONFIG.explorer + "/tx/" + hash;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "View on " + CHAIN.explorerName + " ↗";
      body.appendChild(link);
    }
    const close = document.createElement("button");
    close.type = "button";
    close.className = "v3-toast-x";
    close.setAttribute("aria-label", "Dismiss");
    close.textContent = "×";
    close.onclick = () => item.remove();
    item.appendChild(icon);
    item.appendChild(body);
    item.appendChild(close);
    stack.appendChild(item);
    while (stack.children.length > 4) stack.firstChild.remove();
    setTimeout(() => item.remove(), kind === "error" ? 9000 : 7000);
  }

  function statusToast(text, hash) {
    const msg = String(text || "");
    if (/^Failed/i.test(msg)) {
      if (!/cancelled in the wallet/i.test(msg)) toast("error", msg.replace(/^Failed:\s*/i, "Transaction failed: ").slice(0, 160));
      return;
    }
    if (!hash) return;
    if (/pending/i.test(msg)) toast("info", "Transaction submitted", hash);
    else if (/confirmed/i.test(msg)) toast("success", msg.replace(/\.$/, "") === "Confirmed" ? "Transaction confirmed" : msg, hash);
  }

  function setStatus(id, text, hash) {
    const el = $(id);
    if (!el) return;
    statusToast(text, hash);
    if (hash && /pending/i.test(String(text || ""))) {
      const msg = String(text);
      const fallback = { swapStatus: "Swap", mintStatus: "Add liquidity", positionStatus: "Position update" }[id] || "Transaction";
      trackTx(hash, /^Approv/i.test(msg) ? msg.replace(/\s*—\s*pending…?/i, "") : (state.txTitle || fallback));
    }
    el.textContent = text || "";
    if (hash) {
      el.appendChild(document.createTextNode(" "));
      const link = document.createElement("a");
      link.href = V3_CONFIG.explorer + "/tx/" + hash;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "View transaction";
      el.appendChild(link);
    }
  }

  function explain(error) {
    if (!error) return "Something went wrong.";
    if (error.code === 4001 || error.code === "ACTION_REJECTED") return "Request cancelled in the wallet.";
    const msg = error.shortMessage || error.reason || error.message || "Something went wrong.";
    if (/user rejected|user denied|cancelled|canceled/i.test(String(msg))) return "Request cancelled in the wallet.";
    return String(msg).replace(/^execution reverted:?\s*/i, "").slice(0, 280);
  }

  function hasTokenHint(token) {
    return !!(CHAIN.tokenHint && token && !token.native
      && normalizeAddress(token.address) === normalizeAddress(CHAIN.tokenHint.address));
  }

  function includesHintedToken(tokens) {
    return (tokens || []).some(hasTokenHint);
  }

  // explain(), plus the token's own rule when a revert is opaque or points at a minimum balance.
  function explainFor(error, tokens, base) {
    const text = base == null ? explain(error) : base;
    if (!includesHintedToken(tokens)) return text;
    const raw = [error && error.shortMessage, error && error.reason, error && error.message, error && error.data].filter(Boolean).join(" ");
    const specific = /existential|below\s*minimum|minimum balance|min(?:imum)? balance|TokenBelowMinimum|BelowMinimum|FundsUnavailable/i.test(raw);
    const opaque = /execution reverted|unknown custom error|call exception|transaction reverted/i.test(raw)
      && !/slippage|deadline|STF|allowance|price moved|cancelled|canceled|rejected/i.test(raw);
    if ((!specific && !opaque) || String(text).includes(CHAIN.tokenHint.text)) return text;
    return text + " " + CHAIN.tokenHint.text;
  }

  function syncTokenHints() {
    const swap = $("tokenHintSwap");
    const mint = $("tokenHintMint");
    if (swap) swap.hidden = !includesHintedToken([state.tokenIn, state.tokenOut]);
    if (mint) mint.hidden = !includesHintedToken([state.mintA, state.mintB]);
    paintExposure("exposureSwap", $("swapStatus"), [state.tokenIn, state.tokenOut]);
    paintExposure("exposureMint", $("mintPoolInfo"), [state.mintA, state.mintB]);
  }

  function exposureFor(token) {
    if (!token || token.native || !token.address) return null;
    return exposureOf(V3_CONFIG.chainId, token.address);
  }

  function exposureParagraph(token, exposure) {
    const note = document.createElement("p");
    note.className = "v3-note v3-exposure";
    note.append("Issued by " + exposure.issuer + ". Contractual exposure to " + exposure.underlying
      + ", not shares or voting rights. Eligibility and transfer restrictions apply. ");
    const terms = document.createElement("a");
    terms.href = exposure.terms;
    terms.target = "_blank";
    terms.rel = "noopener noreferrer";
    terms.textContent = "Terms";
    const prospectus = document.createElement("a");
    prospectus.href = exposure.prospectus;
    prospectus.target = "_blank";
    prospectus.rel = "noopener noreferrer";
    prospectus.textContent = "Prospectus";
    const contract = document.createElement("a");
    contract.href = CHAIN.explorer + "/token/" + token.address;
    contract.target = "_blank";
    contract.rel = "noopener noreferrer";
    contract.textContent = token.symbol + " contract";
    note.append(terms, " · ", prospectus, " · ", contract);
    return note;
  }

  function paintExposure(id, anchor, tokens) {
    if (!anchor || !anchor.parentNode) return;
    let host = $(id);
    if (!host) {
      host = document.createElement("div");
      host.id = id;
      anchor.parentNode.insertBefore(host, anchor.nextSibling);
    }
    host.replaceChildren();
    const seen = new Set();
    (tokens || []).forEach((token) => {
      const exposure = exposureFor(token);
      const key = token && token.address ? token.address.toLowerCase() : "";
      if (!exposure || seen.has(key)) return;
      seen.add(key);
      host.appendChild(exposureParagraph(token, exposure));
    });
    host.hidden = !host.childNodes.length;
  }

  function quotePriority(token) {
    if (!token) return 0;
    if (CHAIN.quoteByAddress) {
      if (token.native) return 1;
      const addr = normalizeAddress(token.address);
      if (!addr) return 0;
      if (addr === normalizeAddress(CHAIN.wrapped.address)) return 1;
      return CHAIN.stables.some((spec) => normalizeAddress(spec.address) === addr) ? 2 : 0;
    }
    const symbol = String(token.symbol || "").toUpperCase();
    if (STABLE_SYMBOLS.includes(symbol)) return 2;
    return MAJOR_SYMBOLS.includes(symbol) ? 1 : 0;
  }

  // True when the intuitive display is token0 per token1 (e.g. USDT is token0 of USDT/WETH).
  function defaultInvert(meta0, meta1) {
    return quotePriority(meta0) > quotePriority(meta1);
  }

  // Display units for a price: "QUOTE per BASE".
  function priceUnit(meta0, meta1, invert) {
    return invert ? meta0.symbol + " per " + meta1.symbol : meta1.symbol + " per " + meta0.symbol;
  }

  // Plain decimal string truncated (never rounded up) to about 8 significant digits.
  function shortUnits(amount, decimals) {
    const full = trimUnits(amount, decimals);
    const dot = full.indexOf(".");
    if (dot < 0) return full;
    const whole = full.slice(0, dot);
    const frac = full.slice(dot + 1);
    const lead = whole === "0" ? (frac.match(/^0*/)[0].length) : 0;
    const keep = whole === "0" ? lead + 8 : Math.max(2, 8 - whole.length);
    const cut = frac.slice(0, keep).replace(/0+$/, "");
    return cut ? whole + "." + cut : whole;
  }

  const TINY_AMOUNT = "<0.00001";

  // Display only: rounds to `sig` significant digits; dust below 0.00001 shows as "<0.00001".
  function fmtAmount(amount, decimals, sig) {
    if (amount == null) return "—";
    if (amount === 0n) return "0";
    const scale = 10n ** BigInt(decimals);
    if (amount * 100000n < scale) return TINY_AMOUNT;
    return formatSig(amount, scale, sig || 6);
  }

  function shortAddr(address) {
    return address ? address.slice(0, 6) + "…" + address.slice(-4) : "";
  }

  // Exact amount for tooltips.
  function exactAmount(amount, decimals) {
    return amount == null ? "" : "Exact: " + trimUnits(amount, decimals);
  }

  // The gas token by its own symbol. Networks with wrappedReadsAsNative show the wrapped token the same way.
  function displaySymbol(meta) {
    if (!meta) return "";
    return meta.native || (CHAIN.wrappedReadsAsNative && isWethAddress(meta.address)) ? CHAIN.native.symbol : meta.symbol;
  }

  function checkTickMath() {
    const errors = [];
    const expect = (name, ok) => { if (!ok) errors.push(name); };
    try {
      expect("tick 0", getSqrtRatioAtTick(0) === (1n << 96n));
      expect("min tick", getSqrtRatioAtTick(MIN_TICK) === MIN_SQRT_RATIO);
      expect("max tick", getSqrtRatioAtTick(MAX_TICK) === MAX_SQRT_RATIO);
      [MIN_TICK, -200000, -60, -1, 0, 1, 60, 6931, 200000, MAX_TICK - 1].forEach((tick) => {
        expect("roundtrip " + tick, getTickAtSqrtRatio(getSqrtRatioAtTick(tick)) === tick);
      });
      expect("price 1", getTickAtSqrtRatio(sqrtPriceFromHuman("1", 18, 18)) === 0);
      ["1.0001", "2", "0.5"].forEach((price) => {
        const sqrt = sqrtPriceFromHuman(price, 18, 18);
        const tick = getTickAtSqrtRatio(sqrt);
        const inside = getSqrtRatioAtTick(tick) <= sqrt && sqrt < getSqrtRatioAtTick(tick + 1);
        expect("price " + price, inside);
      });
      const price2 = getTickAtSqrtRatio(sqrtPriceFromHuman("2", 18, 18));
      expect("price 2", price2 === 6931);
      const range = roundTicks("1", "2", 60, 18, 18);
      expect("range lower", range.tickLower === 0 && range.tickLower % 60 === 0);
      expect("range upper", range.tickUpper === 6960 && range.tickUpper % 60 === 0);
      expect("range order", range.tickLower < range.tickUpper);
      const narrow = roundTicks("1.0004", "1.0014", 1, 18, 18);
      expect("narrow lower", narrow.tickLower === 4);
      expect("narrow upper", narrow.tickUpper === 14);
      expect("narrow order", narrow.tickLower < narrow.tickUpper && narrow.tickLower % 1 === 0 && narrow.tickUpper % 1 === 0);
      [0, 1, 4, 10, 14, 60, 6931, -4].forEach((tick) => {
        [false, true].forEach((invert) => {
          const text = formatPriceInput(getSqrtRatioAtTick(tick), 18, 18, invert);
          const sqrt = sqrtPriceFromHuman(text, 18, 18, invert);
          const parsed = preferLabeledTick(getTickAtSqrtRatio(sqrt), text, 18, 18, invert);
          expect("label " + tick + (invert ? " inv" : ""), parsed === tick);
        });
      });
      expect("typed 2", preferLabeledTick(getTickAtSqrtRatio(sqrtPriceFromHuman("2", 18, 18, false)), "2", 18, 18, false) === 6931);
      expect("show 1.0004", fmtPrice(priceFloat(getSqrtRatioAtTick(4), 18, 18, false)) === "1.0004");
      expect("show 1.0014", fmtPrice(priceFloat(getSqrtRatioAtTick(14), 18, 18, false)) === "1.0014");
      expect("show 2.00", fmtPrice(priceFloat(getSqrtRatioAtTick(6931), 18, 18, false)) === "2.00");
      expect("show 600", fmtPrice(600) === (600).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
      expect("show 1.50", fmtPrice(1.5) === "1.50");
      expect("fee 10 label", feeLabel(10) === "0.001%");
      expect("fee 50 label", feeLabel(50) === "0.005%");
      expect("fee 500 label", feeLabel(500) === "0.05%");
    } catch (error) {
      errors.push(error.message || "tick math threw");
    }
    return errors;
  }

  // ---------------------------------------------------------------------------
  // Chain, tokens, wallets
  // ---------------------------------------------------------------------------
  function isWethAddress(address) {
    if (!isSet(V3_CONFIG.WETH9) || !address) return false;
    return address.toLowerCase() === V3_CONFIG.WETH9.toLowerCase();
  }

  function routeAddress(token) {
    if (!token) return null;
    if (token.native) return isSet(V3_CONFIG.WETH9) ? ethers.getAddress(V3_CONFIG.WETH9) : null;
    if (!isSet(token.address)) return null;
    return ethers.getAddress(token.address);
  }

  function sameToken(a, b) {
    if (!a || !b) return false;
    if (a.native && b.native) return true;
    const left = routeAddress(a);
    const right = routeAddress(b);
    if (left && right) return left.toLowerCase() === right.toLowerCase();
    if (a.native || b.native) return false;
    return (a.address || "").toLowerCase() === (b.address || "").toLowerCase();
  }

  function trimUnits(amount, decimals) {
    const text = ethers.formatUnits(amount, decimals);
    if (!text.includes(".")) return text;
    return text.replace(/\.?0+$/, "");
  }

  function parseAmount(text, decimals) {
    const raw = String(text == null ? "" : text).trim().replace(",", ".");
    if (raw === "" || raw === "0" || raw === "0.") return 0n;
    if (!/^\d+(\.\d+)?$/.test(raw)) return null;
    const frac = raw.split(".")[1] || "";
    if (frac.length > decimals) return null;
    return ethers.parseUnits(raw.endsWith(".") ? raw.slice(0, -1) : raw, decimals);
  }

  function readSlippageBps() {
    const raw = String($("slippageInput").value).trim().replace(",", ".") || String(V3_CONFIG.defaultSlippagePercent);
    if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error("Enter a slippage from 0 to 5.");
    const percent = Number(raw);
    if (percent < 0 || percent > 5) throw new Error("Slippage cannot be higher than 5%.");
    const bps = BigInt(Math.round(percent * 100));
    if (bps > 500n) throw new Error("Slippage cannot be higher than 5%.");
    return bps;
  }

  function decimalsFromChain(value) {
    if (typeof value === "bigint") {
      if (value < 0n || value > 36n) return null;
      return Number(value);
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 36) return null;
    return value;
  }

  function deadline() {
    return BigInt(Math.floor(Date.now() / 1000) + V3_CONFIG.deadlineSeconds);
  }

  function deadlineLabel() {
    const seconds = V3_CONFIG.deadlineSeconds;
    if (seconds % 60 === 0) {
      const minutes = seconds / 60;
      return minutes + (minutes === 1 ? " minute" : " minutes");
    }
    return seconds + " seconds";
  }

  function deadlineAdjective() {
    const seconds = V3_CONFIG.deadlineSeconds;
    if (seconds % 60 === 0) return (seconds / 60) + "-minute";
    return seconds + "-second";
  }

  function aggregatorOn() {
    return aggregatorSupported(V3_CONFIG.chainId);
  }

  function decodeKyberSwap(data) {
    const parsed = new ethers.Interface([SWAP_ABI]).decodeFunctionData("swap", data);
    return parsed.execution || parsed[0] || parsed;
  }

  function aggregatorBuildRequest(trade, minReturnAmount) {
    return {
      chainId: V3_CONFIG.chainId,
      sender: state.user,
      recipient: state.user,
      routeSummary: trade.routeSummary,
      amountIn: trade.amountIn,
      nativeIn: !!state.tokenIn.native,
      slippageBps: trade.bps,
      deadline: aggregatorDeadline(),
      feeBps: trade.feeBps,
      minReturnAmount: minReturnAmount != null ? minReturnAmount : trade.limit,
      tokenIn: kyberTokenAddress(state.tokenIn),
      tokenOut: kyberTokenAddress(state.tokenOut),
      decodeSwap: decodeKyberSwap
    };
  }

  function isAggregatorMinReturnError(error) {
    return /below the minimum received|minimum received/i.test(String(error && error.message || error || ""));
  }

  function allowedSpender(spender) {
    const ok = [V3_CONFIG.SwapRouter, V3_CONFIG.NonfungiblePositionManager]
      .filter(isSet)
      .map((addr) => ethers.getAddress(addr).toLowerCase());
    if (aggregatorOn()) ok.push(META_AGGREGATION_ROUTER_V2.toLowerCase());
    return ok.includes(ethers.getAddress(spender).toLowerCase());
  }

  async function connectRpc() {
    if (!allAddressesConfigured()) {
      state.rpc = null;
      return;
    }
    let lastError = null;
    for (const url of V3_CONFIG.rpcUrls) {
      try {
        const provider = new ethers.JsonRpcProvider(url, V3_CONFIG.chainId, { staticNetwork: true, batchMaxCount: RPC_BATCH_MAX });
        const hex = await withTimeout(provider.send("eth_chainId", []), RPC_TIMEOUT_MS, "RPC timed out.");
        if (parseInt(hex, 16) !== V3_CONFIG.chainId) throw new Error("RPC is not " + CHAIN.name + ".");
        await withTimeout(provider.getBlockNumber(), RPC_TIMEOUT_MS, "RPC timed out.");
        state.rpc = provider;
        return;
      } catch (error) {
        lastError = error;
      }
    }
    state.rpc = null;
    throw lastError || new Error("No public RPC responded.");
  }

  async function verifyContracts() {
    state.verifyingContracts = true;
    state.contractsVerified = false;
    state.verifyError = null;
    if (!allAddressesConfigured()) {
      state.verifyingContracts = false;
      state.verifyError = "One or more V3 contract addresses are missing.";
      return false;
    }
    if (!state.rpc) {
      state.verifyingContracts = false;
      state.verifyError = "Could not reach an RPC for " + CHAIN.name + " to verify the deployed contracts.";
      return false;
    }
    try {
      const codes = await withTimeout(
        Promise.all(ADDRESS_KEYS.map((key) => state.rpc.getCode(V3_CONFIG[key]))),
        RPC_TIMEOUT_MS,
        "Timed out while verifying contract bytecode on " + CHAIN.name + "."
      );
      for (let i = 0; i < ADDRESS_KEYS.length; i++) {
        const code = codes[i];
        if (!code || code === "0x" || code.length <= 2) {
          state.verifyError = ADDRESS_KEYS[i] + " has no contract code at " + V3_CONFIG[ADDRESS_KEYS[i]] + " on " + CHAIN.name + ".";
          return false;
        }
      }
      const owner = await withTimeout(
        factory().owner(),
        RPC_TIMEOUT_MS,
        "Timed out while reading factory.owner() on " + CHAIN.name + "."
      );
      if (!isSet(owner)) {
        state.verifyError = "UniswapV3Factory.owner() returned an invalid address.";
        return false;
      }
      if (!(await verifyPeripheryBindings())) return false;
      state.contractsVerified = true;
      state.verifyError = null;
      return true;
    } catch (error) {
      state.contractsVerified = false;
      state.verifyError = "Contract verification failed: " + explain(error);
      return false;
    } finally {
      state.verifyingContracts = false;
    }
  }

  // factory() must match this deployment, and WETH9() must be CHAIN.wrapped, on all three contracts.
  async function verifyPeripheryBindings() {
    const expectedFactory = ethers.getAddress(V3_CONFIG.UniswapV3Factory);
    const expectedWeth = ethers.getAddress(CHAIN.wrapped.address);
    if (!isSet(V3_CONFIG.WETH9) || ethers.getAddress(V3_CONFIG.WETH9) !== expectedWeth) {
      state.verifyError = "Deployment WETH9 is not canonical " + CHAIN.wrapped.symbol + ".";
      return false;
    }
    const jobs = [];
    PERIPHERY_BIND_KEYS.forEach((key) => {
      const contract = new ethers.Contract(V3_CONFIG[key], PERIPHERY_BIND_ABI, state.rpc);
      jobs.push({ key: key, fn: "factory", expected: expectedFactory, call: contract.factory() });
      jobs.push({ key: key, fn: "WETH9", expected: expectedWeth, call: contract.WETH9() });
    });
    const results = await withTimeout(
      Promise.all(jobs.map((job) => job.call)),
      RPC_TIMEOUT_MS,
      "Timed out while reading factory() and WETH9() on " + CHAIN.name + "."
    );
    for (let i = 0; i < jobs.length; i++) {
      const got = results[i];
      if (!isSet(got) || ethers.getAddress(got) !== jobs[i].expected) {
        state.verifyError = jobs[i].key + "." + jobs[i].fn + "() does not match "
          + (jobs[i].fn === "WETH9" ? "canonical " + CHAIN.wrapped.symbol + "." : "the deployment factory.");
        return false;
      }
    }
    return true;
  }

  function factory() {
    return new ethers.Contract(V3_CONFIG.UniswapV3Factory, FACTORY_ABI, state.rpc);
  }

  function listener6963(event) {
    const detail = event.detail;
    if (!detail || !detail.info || !detail.provider) return;
    if (!announced.some((item) => item.info.uuid === detail.info.uuid)) announced.push(detail);
  }

  function walletConnectProvider() {
    const list = [];
    if (window.ethereum && window.ethereum.providers) list.push.apply(list, window.ethereum.providers);
    if (window.ethereum) list.push(window.ethereum);
    for (let i = 0; i < list.length; i++) {
      const provider = list[i];
      if (provider && (provider.isWalletConnect || provider.isWalletConnectProvider)) return provider;
    }
    for (let i = 0; i < announced.length; i++) {
      const info = announced[i].info || {};
      const blob = (info.name + " " + (info.rdns || "")).toLowerCase();
      if (blob.indexOf("walletconnect") !== -1) return announced[i].provider;
    }
    return null;
  }

  // Every injected EIP-1193 provider we can see: EIP-6963 announcements first, then legacy globals.
  function injectedList() {
    const list = announced.map((item) => item.provider);
    if (window.ethereum && Array.isArray(window.ethereum.providers)) list.push.apply(list, window.ethereum.providers);
    if (window.ethereum) list.push(window.ethereum);
    if (window.trustwallet) list.push(window.trustwallet);
    return list.filter((p, i) => p && typeof p.request === "function" && list.indexOf(p) === i);
  }

  function isTrustProvider(p) {
    return !!(p && (p.isTrust || p.isTrustWallet));
  }

  // Many wallets set isMetaMask for compatibility, so exclude the ones that identify as something else.
  function isRealMetaMask(p) {
    return !!(p && p.isMetaMask && !isTrustProvider(p) && !p.isBraveWallet && !p.isRabby && !p.isOkxWallet
      && !p.isCoinbaseWallet && !p.isBinance && !p.isTokenPocket && !p.isPhantom);
  }

  function announcedBy(rdnsList) {
    const hit = announced.find((item) => rdnsList.indexOf(String(item.info.rdns || "").toLowerCase()) !== -1);
    return hit ? hit.provider : null;
  }

  function metamaskProvider() {
    return announcedBy(["io.metamask", "io.metamask.mobile", "io.metamask.flask"]) || injectedList().find(isRealMetaMask) || null;
  }

  function trustProvider() {
    return announcedBy(["com.trustwallet.app"]) || window.trustwallet || injectedList().find(isTrustProvider) || null;
  }

  const KNOWN_RDNS = ["io.metamask", "io.metamask.mobile", "io.metamask.flask", "com.trustwallet.app"];

  // Other wallets that announce themselves with EIP-6963 (Rabby, OKX, Binance, …). Icons must be inline data URIs.
  function otherAnnounced() {
    return announced.filter((item) => {
      const rdns = String(item.info.rdns || "").toLowerCase();
      return rdns && KNOWN_RDNS.indexOf(rdns) === -1 && rdns.indexOf("walletconnect") === -1 && item.info.name;
    });
  }

  function isMobile() {
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "")
      || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent || ""));
  }

  // Official deep links that open this page inside the wallet's in-app browser.
  function deepLinks() {
    const here = window.location.href.split("#")[0];
    return {
      metamask: "https://metamask.app.link/dapp/" + here.replace(/^https?:\/\//, ""),
      trust: "https://link.trustwallet.com/open_url?coin_id=" + (CHAIN.trustCoinId || CHAIN.chainId) + "&url=" + encodeURIComponent(here)
    };
  }

  function walletChoices() {
    const links = deepLinks();
    const list = [
      {
        id: "metamask",
        name: "MetaMask",
        icon: "icons/metamask.svg",
        installUrl: "https://metamask.io/download/",
        mobileUrl: links.metamask,
        check: () => !!metamaskProvider(),
        getProvider: () => metamaskProvider()
      },
      {
        id: "trust",
        name: "Trust Wallet",
        icon: "icons/trust.svg",
        installUrl: "https://trustwallet.com/download",
        mobileUrl: links.trust,
        check: () => !!trustProvider(),
        getProvider: () => trustProvider()
      }
    ];
    otherAnnounced().forEach((item) => {
      const icon = String(item.info.icon || "");
      list.push({
        id: "eip6963:" + String(item.info.rdns).toLowerCase(),
        name: String(item.info.name).slice(0, 40),
        icon: /^data:image\/(svg\+xml|png|webp|jpeg|gif)[;,]/i.test(icon) ? icon : "icons/vibe.svg",
        check: () => true,
        getProvider: () => item.provider
      });
    });
    list.push(
      {
        id: "walletconnect",
        name: "WalletConnect",
        icon: "icons/walletconnect.svg",
        installUrl: "https://walletconnect.com/",
        check: () => !!walletConnectProvider(),
        getProvider: () => walletConnectProvider()
      }
    );
    return list;
  }

  function providerForKind(kind) {
    const choice = walletChoices().find((wallet) => wallet.id === kind);
    if (choice && choice.check()) return choice.getProvider();
    // Sessions saved before Trust Wallet had its own entry.
    if (kind === "metamask" && window.ethereum) return window.ethereum;
    return null;
  }

  // Bumped on connect/clear so an in-flight recheck cannot revive a closed session.
  let walletCheckId = 0;

  function clearWallet() {
    walletCheckId += 1;
    detachWalletEvents(state.eth);
    sessionStorage.removeItem(KIND_KEY);
    if (window.SessionManager) window.SessionManager.clear();
    state.kind = null;
    state.eth = null;
    state.user = null;
    state.provider = null;
    state.signer = null;
    state.chainId = null;
    $("accountDropdown").classList.remove("show");
    renderWallet();
    renderBanners();
    refreshBalances().catch(() => {});
    syncButtons();
    if (state.tab === "positions") loadPositions();
  }

  async function onChainChanged(hex) {
    const id = typeof hex === "number" ? hex : parseInt(hex, 16);
    if (!state.eth || !Number.isFinite(id)) return;
    state.chainId = id;
    state.routeSource = "auto";
    // ethers BrowserProvider is bound to one network, so rebuild it after a switch.
    state.provider = new ethers.BrowserProvider(state.eth);
    try {
      state.signer = await state.provider.getSigner();
    } catch (error) {
      state.signer = null;
    }
    renderBanners();
    syncButtons();
    refreshBalances().catch(() => {});
    scheduleQuote();
    if (state.tab === "positions" && !state.busy) loadPositions();
  }

  function onAccountsChanged(accounts) {
    runWalletRecheck(accounts).catch(() => {});
  }

  // MetaMask can emit disconnect or accountsChanged([]) on a brief RPC drop or
  // service-worker restart. Re-read eth_accounts before treating that as a logout.
  async function refreshWalletSession(eth, user, checkId) {
    const stillCurrent = () => checkId === walletCheckId && state.eth === eth && state.user === user;
    if (!stillCurrent()) return;
    const provider = new ethers.BrowserProvider(eth);
    let signer = null;
    try {
      signer = await provider.getSigner();
    } catch (error) {
      signer = null;
    }
    if (!stillCurrent()) return;
    state.provider = provider;
    state.signer = signer;
    try {
      const chainId = await walletChainId();
      if (!stillCurrent()) return;
      state.chainId = chainId;
    } catch (error) {}
    if (!stillCurrent()) return;
    renderWallet();
    renderBanners();
    syncButtons();
  }

  async function runWalletRecheck(hintedAccounts) {
    const checkId = ++walletCheckId;
    const eth = state.eth;
    const user = state.user;
    await recheckWalletSession({
      eth,
      user,
      requestAccounts: (provider) => provider.request({ method: "eth_accounts" }),
      isCurrent: () => checkId === walletCheckId && state.eth === eth && state.user === user,
      isBusy: () => state.busy,
      refresh: () => refreshWalletSession(eth, user, checkId),
      reload: () => window.location.reload(),
      clear: () => {
        if (checkId === walletCheckId && state.eth === eth) clearWallet();
      }
    }, hintedAccounts);
  }

  function onDisconnect() {
    runWalletRecheck().catch(() => {});
  }

  function detachWalletEvents(eth) {
    if (!eth || !eth.removeListener) return;
    eth.removeListener("chainChanged", onChainChanged);
    eth.removeListener("accountsChanged", onAccountsChanged);
    eth.removeListener("disconnect", onDisconnect);
  }

  async function walletChainId() {
    const hex = await state.eth.request({ method: "eth_chainId" });
    return parseInt(hex, 16);
  }

  async function connect(kind, eth, interactive) {
    const accounts = await eth.request({ method: interactive ? "eth_requestAccounts" : "eth_accounts" });
    if (!accounts || !accounts.length) {
      if (!interactive) {
        sessionStorage.removeItem(KIND_KEY);
        return;
      }
      throw new Error("The wallet did not return an account.");
    }
    walletCheckId += 1;
    state.kind = kind;
    state.eth = eth;
    state.user = ethers.getAddress(accounts[0]);
    state.provider = new ethers.BrowserProvider(eth);
    state.signer = await state.provider.getSigner();
    sessionStorage.setItem(KIND_KEY, kind);
    if (window.SessionManager) window.SessionManager.save();
    detachWalletEvents(eth);
    if (eth.on) {
      eth.on("chainChanged", onChainChanged);
      eth.on("accountsChanged", onAccountsChanged);
      eth.on("disconnect", onDisconnect);
    }
    state.chainId = await walletChainId();
    renderWallet();
    renderBanners();
    await refreshBalances();
    syncButtons();
    scheduleQuote();
    if (state.tab === "positions") loadPositions();
  }

  async function restoreWallet() {
    const kind = sessionStorage.getItem(KIND_KEY);
    if (!kind) return;
    try {
      const eth = providerForKind(kind);
      if (eth) await connect(kind, eth, false);
      else sessionStorage.removeItem(KIND_KEY);
    } catch (error) {
      sessionStorage.removeItem(KIND_KEY);
    }
  }

  async function switchChain() {
    if (!state.eth) {
      openWallet();
      return;
    }
    const hex = "0x" + V3_CONFIG.chainId.toString(16);
    try {
      await state.eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
    } catch (error) {
      const code = error && (error.code || (error.error && error.error.code)
        || (error.data && error.data.originalError && error.data.originalError.code));
      // 4902 = chain not added. Some mobile wallets report it as -32603 with an "unrecognized chain" message.
      const unknownChain = code === 4902 || /unrecognized chain|chain .*not (been )?added|unknown chain/i.test(String(error && error.message || ""));
      if (unknownChain) {
        await state.eth.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: hex,
            chainName: V3_CONFIG.chainName,
            nativeCurrency: { name: CHAIN.native.name, symbol: CHAIN.native.symbol, decimals: 18 },
            rpcUrls: V3_CONFIG.rpcUrls,
            blockExplorerUrls: [V3_CONFIG.explorer]
          }]
        });
        if ((await walletChainId()) !== V3_CONFIG.chainId) {
          await state.eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
        }
      } else {
        throw error;
      }
    }
    state.chainId = await walletChainId();
    renderBanners();
    syncButtons();
  }

  async function ensureChain() {
    if (!state.user || !state.eth) throw new Error("Not connected. Connect a wallet first.");
    state.chainId = await walletChainId();
    renderBanners();
    if (state.chainId === V3_CONFIG.chainId) return;
    await switchChain();
    state.chainId = await walletChainId();
    renderBanners();
    if (state.chainId !== V3_CONFIG.chainId) {
      throw new Error("Wrong network. Switch to " + CHAIN.name + " (chain id " + CHAIN.chainId + ").");
    }
  }

  function openWallet() {
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const list = $("walletList");
    list.textContent = "";
    const mobile = isMobile();
    const noInjected = !injectedList().length;
    walletChoices().forEach((wallet) => {
      const ready = !!wallet.check();
      // On a phone browser without a wallet, MetaMask / Trust Wallet open this page in their in-app browser.
      const viaApp = !ready && mobile && !!wallet.mobileUrl;
      const href = ready ? null : viaApp ? wallet.mobileUrl : wallet.installUrl;
      const el = document.createElement(ready ? "button" : "a");
      if (ready) el.type = "button";
      else {
        el.href = href;
        el.rel = "noopener noreferrer";
        if (!viaApp) el.target = "_blank";
      }
      el.className = "wallet-btn";
      el.innerHTML = '<div class="wallet-info"><img alt="" src="' + esc(wallet.icon) + '" width="32" height="32"><span>'
        + esc(wallet.name) + '</span></div><span class="' + (ready ? "" : "wallet-badge") + '">'
        + (ready ? "›" : viaApp ? "Open in app" : "Install") + "</span>";
      el.setAttribute("aria-label", ready ? "Connect " + wallet.name : viaApp ? "Open this page in " + wallet.name : "Install " + wallet.name + " (opens in a new tab)");
      if (ready) {
        el.onclick = async () => {
          $("walletModal").classList.remove("open");
          try {
            const provider = wallet.getProvider();
            if (!provider) throw new Error(wallet.name + " is not available in this browser.");
            setStatus("swapStatus", "Confirm the connection in " + wallet.name + ".");
            await connect(wallet.id, provider, true);
            setStatus("swapStatus", "Wallet connected.");
          } catch (error) {
            setStatus("swapStatus", explain(error));
          }
        };
      } else {
        el.onclick = () => $("walletModal").classList.remove("open");
      }
      list.appendChild(el);
    });
    const hint = $("walletHint");
    if (hint) {
      hint.hidden = !(mobile && noInjected);
      hint.textContent = "No wallet found in this browser. Tap “Open in app” to load this page inside MetaMask or Trust Wallet, then connect there.";
    }
    $("walletModal").classList.add("open");
  }

  function renderWallet() {
    const button = $("btnConnect");
    if (!state.user) {
      button.textContent = "Connect Wallet";
      button.className = "btn-primary";
      return;
    }
    button.className = "btn-connected";
    button.textContent = state.user.slice(0, 6) + "..." + state.user.slice(38);
    $("dropdownAddress").textContent = state.user.slice(0, 8) + "..." + state.user.slice(38);
  }

  function renderBanners() {
    const banner = $("deployBanner");
    banner.hidden = contractsReady();
    if (!contractsReady()) {
      banner.textContent = "";
      const strong = document.createElement("strong");
      const span = document.createElement("span");
      if (!state.mathOk) {
        strong.textContent = "Contracts not ready. ";
        span.textContent = "Price math failed a local check. Actions stay off.";
      } else if (state.verifyingContracts) {
        strong.textContent = "Verifying contracts on " + CHAIN.name + "… ";
        span.textContent = "Checking the SoneVibe DEX V3 contracts before enabling actions.";
      } else if (!allAddressesConfigured()) {
        if (state.closedReason === "pre-deploy") {
          strong.textContent = CHAIN.name + " V3 contracts are not published. ";
          span.textContent = "Swap, liquidity, and position actions stay off. No on-chain data is loaded.";
        } else if (state.closedReason === "weth") {
          strong.textContent = CHAIN.name + " deployment was rejected. ";
          span.textContent = "Wrapped native must be canonical " + CHAIN.wrapped.symbol + ". Actions stay off. No on-chain data is loaded.";
        } else {
          strong.textContent = CHAIN.name + " deployment configuration unavailable. ";
          span.textContent = "Required " + CHAIN.name + " contract addresses could not be loaded. Actions stay off.";
        }
      } else if (state.verifyError) {
        strong.textContent = "Contracts not ready. ";
        span.textContent = state.verifyError;
      } else {
        strong.textContent = "Deployment unavailable. ";
        span.textContent = "Swap, mint, and position actions stay off until the factory, position manager, router, quoter, and " + CHAIN.wrapped.symbol + " addresses are verified.";
      }
      banner.appendChild(strong);
      banner.appendChild(span);
      if (allAddressesConfigured() && state.mathOk && !state.verifyingContracts && (state.verifyError || !state.rpc)) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "btn-ghost v3-retry";
        retry.textContent = "Retry";
        retry.onclick = () => startData();
        banner.appendChild(retry);
      }
    }
    const wrong = !!(state.user && state.chainId !== V3_CONFIG.chainId);
    $("chainBanner").hidden = !wrong;
    const dot = $("statusDot");
    const text = $("connStatus");
    if (!state.rpc && !allAddressesConfigured()) {
      dot.style.color = state.user && !wrong ? "var(--success)" : "var(--warning)";
      text.textContent = !state.user ? "Not connected · " + CHAIN.name : (wrong ? "Wrong network" : "Connected · " + CHAIN.name);
    } else if (!state.rpc) {
      dot.style.color = "var(--danger)";
      text.textContent = "Public RPC unavailable";
    } else if (state.verifyingContracts) {
      dot.style.color = "var(--warning)";
      text.textContent = "Verifying contracts…";
    } else if (!contractsReady()) {
      dot.style.color = "var(--danger)";
      text.textContent = "Contracts not ready";
    } else if (wrong) {
      dot.style.color = "var(--warning)";
      text.textContent = "Wrong network";
    } else {
      dot.style.color = "var(--success)";
      text.textContent = state.user ? "Connected · " + CHAIN.name : "Not connected · " + CHAIN.name;
    }
    const named = (id, name, address) => {
      $(id).textContent = contractsReady() ? name + " · " + shortAddr(address) : "—";
      $(id).title = contractsReady() ? address : "";
    };
    if (state.trade && state.trade.aggregator) {
      named("spenderDisplay", "KyberSwap Aggregator Router", META_AGGREGATION_ROUTER_V2);
    } else {
      named("spenderDisplay", "SoneVibe DEX V3 Router", V3_CONFIG.SwapRouter);
    }
    named("mintSpender", "SoneVibe DEX V3 Positions", V3_CONFIG.NonfungiblePositionManager);
  }

  function showPriceChip() {
    const chip = $("bnbChip");
    const value = $("statPrice");
    if (!chip || !value) return;
    const shown = value.textContent || "";
    chip.hidden = !(shown && shown !== "—");
  }

  // Only this network's stats file. Never another network's.
  function safeStatsPath(value) {
    return value === CHAIN.stats ? value : "";
  }

  function configuredAddress(value) {
    return isSet(value) ? ethers.getAddress(value) : "";
  }

  function validDecimals(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 36;
  }

  function normalizeAddress(value) {
    if (typeof value !== "string" || typeof ethers === "undefined" || !ethers.isAddress(value)) return "";
    try {
      return ethers.getAddress(value).toLowerCase();
    } catch (error) {
      return "";
    }
  }

  // Manifest tokens are matched by checksum-normalized address, never by symbol.
  function deploymentTokenByAddress(address) {
    const want = normalizeAddress(address);
    if (!want || !state.deployment || !Array.isArray(state.deployment.tokens)) return null;
    for (let i = 0; i < state.deployment.tokens.length; i++) {
      const token = state.deployment.tokens[i];
      if (!token || Number(token.chainId || V3_CONFIG.chainId) !== V3_CONFIG.chainId) continue;
      if (normalizeAddress(token.address) === want) return token;
    }
    return null;
  }

  // Manifest rpcUrls and explorer must be https. The chain id never comes from the manifest.
  function httpsUrl(value) {
    if (typeof value !== "string") return "";
    const text = value.trim();
    if (!text.startsWith("https://") || text.length > 200 || /[\s\\]/.test(text)) return "";
    try {
      const url = new URL(text);
      if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return "";
      if (url.pathname === "/" && !url.search && !url.hash) return url.origin;
      return url.href;
    } catch (error) {
      return "";
    }
  }

  // Copies RPC and explorer from the manifest.
  function applyManifestEndpoints(deployment) {
    const urls = [];
    (Array.isArray(deployment.rpcUrls) ? deployment.rpcUrls : []).forEach((value) => {
      const url = httpsUrl(value);
      if (url && urls.indexOf(url) === -1) urls.push(url);
    });
    if (urls.length) V3_CONFIG.rpcUrls = urls;
    const explorer = httpsUrl(deployment.explorer);
    if (explorer) V3_CONFIG.explorer = explorer.replace(/\/$/, "");
  }

  function knownSpec(address) {
    const want = normalizeAddress(address);
    return (want && (CHAIN.seedTokens || []).find((spec) => normalizeAddress(spec.address) === want)) || null;
  }

  function closeDeployment(reason) {
    ADDRESS_KEYS.forEach((key) => { V3_CONFIG[key] = ""; });
    state.closedReason = reason;
    STABLE_ADDRESSES = [];
    ROUTE_BASES = [];
    STATS_URL = "";
  }

  // Reads the network's manifest. A missing file, another chainId, status "pre-deploy", an empty address,
  // or a WETH9 other than CHAIN.wrapped fails closed: no RPC, no stats, and no TVL, volume, or APR.
  async function loadDeployment() {
    let response;
    try {
      response = await fetch(CHAIN.manifest, { cache: "no-cache" });
    } catch (error) {
      state.deployment = null;
      closeDeployment("missing");
      throw new Error(CHAIN.name + " deployment file did not load.");
    }
    if (!response.ok) {
      state.deployment = null;
      closeDeployment("missing");
      throw new Error(CHAIN.name + " deployment file did not load.");
    }
    let body;
    try {
      body = await response.json();
    } catch (error) {
      state.deployment = null;
      closeDeployment("missing");
      throw new Error(CHAIN.name + " deployment file did not load.");
    }
    state.deployment = body && typeof body === "object" ? body : null;
    if (!state.deployment || Number(state.deployment.chainId) !== CHAIN.chainId) {
      state.deployment = null;
      closeDeployment("missing");
      throw new Error("Expected a deployment for " + CHAIN.name + " (chain ID " + CHAIN.chainId + ").");
    }
    applyManifestEndpoints(state.deployment);
    const contracts = state.deployment.contracts || {};
    ADDRESS_KEYS.forEach((key) => {
      V3_CONFIG[key] = configuredAddress(contracts[key]);
    });
    const weth = normalizeAddress(V3_CONFIG.WETH9);
    const canonical = normalizeAddress(CHAIN.wrapped.address);
    if (state.deployment.status === "pre-deploy") {
      closeDeployment("pre-deploy");
      return;
    }
    if (isSet(V3_CONFIG.WETH9) && weth !== canonical) {
      closeDeployment("weth");
      return;
    }
    if (!allAddressesConfigured()) {
      state.closedReason = "incomplete";
      STABLE_ADDRESSES = [];
      ROUTE_BASES = [];
      STATS_URL = "";
      return;
    }
    state.closedReason = "";
    // A manifest row that contradicts the expected decimals removes that stablecoin.
    const stables = CHAIN.stables
      .filter((spec) => {
        const listed = deploymentTokenByAddress(spec.address);
        return !listed || Number(listed.decimals) === spec.decimals;
      })
      .map((spec) => normalizeAddress(spec.address));
    const wrapped = normalizeAddress(CHAIN.wrapped.address);
    const routes = CHAIN.routes
      .filter((address) => {
        const normalized = normalizeAddress(address);
        if (normalized === wrapped || stables.includes(normalized)) return true;
        // Listed non-USD route tokens (for example a JPY stable) stay hops, never $1 stables.
        const listed = deploymentTokenByAddress(address);
        return !!(listed && Number(listed.decimals) >= 0 && Number(listed.decimals) <= 36);
      })
      .map((address) => ethers.getAddress(address));
    STABLE_ADDRESSES = stables;
    ROUTE_BASES = routes;
    STATS_URL = safeStatsPath(state.deployment.stats);
  }

  function addDeploymentTokens() {
    const tokens = state.deployment && Array.isArray(state.deployment.tokens) ? state.deployment.tokens : [];
    tokens.forEach((token) => {
      if (!token || Number(token.chainId || V3_CONFIG.chainId) !== V3_CONFIG.chainId) return;
      if (knownSpec(token.address)) return;
      if (RESERVED_SYMBOLS.indexOf(String(token.symbol || "").toUpperCase()) !== -1) return;
      if (!isSet(token.address) || !validDecimals(Number(token.decimals))) return;
      const address = ethers.getAddress(token.address);
      if (state.tokens.some((t) => t.address && t.address.toLowerCase() === address.toLowerCase())) return;
      const logo = typeof token.logoURI === "string" && token.logoURI.indexOf("icons/") === 0 && token.logoURI.indexOf("..") === -1
        ? token.logoURI
        : "icons/token.svg";
      state.tokens.push({
        native: false,
        address: address,
        symbol: token.symbol || "TOKEN",
        name: token.name || token.symbol || "Token",
        decimals: Number(token.decimals),
        logoURI: logo
      });
    });
  }

  function listedToken(address) {
    const want = normalizeAddress(address);
    return state.tokens.find((token) => !token.native && normalizeAddress(token.address) === want) || null;
  }

  function seedTokens(specs) {
    (specs || []).forEach((spec) => {
      const address = ethers.getAddress(spec.address);
      if (listedToken(address)) return;
      state.tokens.push({
        native: false,
        address: address,
        symbol: spec.symbol,
        name: spec.name,
        decimals: spec.decimals,
        logoURI: spec.logoURI
      });
    });
  }

  async function loadTokenList() {
    state.tokens = [NATIVE];
    seedTokens(CHAIN.seedTokens);
    addDeploymentTokens();
    seedTokens(CHAIN.fallbackTokens);
    // A closed deployment makes no extra fetches.
    if (allAddressesConfigured()) {
      try {
        const response = await fetch("token-list.json");
        if (!response.ok) throw new Error("Token list failed");
        const body = await response.json();
        (body.tokens || []).forEach((token) => {
          if (token.chainId !== V3_CONFIG.chainId || !isSet(token.address)) return;
          if (knownSpec(token.address)) return;
          if (RESERVED_SYMBOLS.indexOf(String(token.symbol || "").toUpperCase()) !== -1) return;
          if (state.tokens.some(t => !t.native && t.address.toLowerCase() === token.address.toLowerCase())) return;
          state.tokens.push({
            native: false,
            address: ethers.getAddress(token.address),
            symbol: token.symbol || "TOKEN",
            name: token.name || token.symbol || "Token",
            decimals: Number(token.decimals),
            logoURI: token.logoURI || "icons/token.svg"
          });
        });
      } catch (error) {
        setStatus("swapStatus", "Token list did not load. Paste a token address.");
      }
    }
    restoreImported();
    if (!state.tokenIn) state.tokenIn = NATIVE;
    if (!state.mintA) state.mintA = NATIVE;
    if (!state.tokenOut) state.tokenOut = CHAIN.defaultQuote.map(listedToken).find(Boolean) || null;
    if (!state.mintB) state.mintB = state.tokenOut;
    renderTokenButtons();
  }

  function renderTokenButtons() {
    paintToken("symIn", "imgIn", state.tokenIn);
    paintToken("symOut", "imgOut", state.tokenOut);
    paintToken("symMintA", "imgMintA", state.mintA);
    paintToken("symMintB", "imgMintB", state.mintB);
    updatePriceLabels();
    syncTokenHints();
  }

  function paintToken(symbolId, imageId, token) {
    const symbol = $(symbolId);
    const image = $(imageId);
    if (!token) {
      symbol.textContent = "Select";
      image.src = "icons/token.svg";
      return;
    }
    symbol.textContent = token.symbol;
    image.src = token.logoURI || "icons/token.svg";
    image.onerror = () => { image.src = "icons/token.svg"; };
  }

  // Quick-pick text. Where two tokens share a symbol, the label says which one it is.
  const CHIP_LABELS = new Map(Object.entries(CHAIN.chipLabels || {}).map(([address, label]) => [address.toLowerCase(), label]));

  function chipLabel(token) {
    return (!token.native && CHIP_LABELS.get(token.address.toLowerCase())) || token.symbol;
  }

  function tokenKey(token) {
    return token.native ? "native" : token.address.toLowerCase();
  }

  function pickedElsewhere(token) {
    const other = { in: state.tokenOut, out: state.tokenIn, mintA: state.mintB, mintB: state.mintA }[state.picking];
    return !!(other && tokenKey(other) === tokenKey(token));
  }

  function currentPick() {
    return { in: state.tokenIn, out: state.tokenOut, mintA: state.mintA, mintB: state.mintB }[state.picking];
  }

  function tokenImage(token, size) {
    const img = document.createElement("img");
    img.alt = "";
    img.width = size;
    img.height = size;
    img.src = token.logoURI || "icons/token.svg";
    img.onerror = () => { img.src = "icons/token.svg"; };
    return img;
  }

  function openTokenModal(target) {
    state.picking = target;
    state.modalBalances = {};
    $("tokenSearch").value = "";
    renderCommonTokens();
    renderTokenChoices("");
    $("tokenModal").classList.add("open");
    setTimeout(() => $("tokenSearch").focus(), 30);
    loadModalBalances();
  }

  function renderCommonTokens() {
    const wrap = $("tokenCommon");
    wrap.textContent = "";
    CHAIN.common.forEach((address) => {
      const token = address ? state.tokens.find(t => !t.native && t.address.toLowerCase() === address.toLowerCase()) : NATIVE;
      if (!token) return;
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "v3-common-chip";
      const picked = currentPick();
      if (picked && tokenKey(picked) === tokenKey(token)) chip.setAttribute("aria-pressed", "true");
      chip.appendChild(tokenImage(token, 20));
      chip.appendChild(document.createTextNode(chipLabel(token)));
      if (hasTokenHint(token)) chip.title = CHAIN.tokenHint.text;
      else if (!token.native && token.name) chip.title = token.name;
      chip.onclick = () => chooseToken(token);
      wrap.appendChild(chip);
    });
  }

  async function loadModalBalances() {
    if (!state.user || !state.rpc) return;
    const picking = state.picking;
    const tokens = state.tokens.slice(0, 40);
    await Promise.all(tokens.map(async (token) => {
      const bal = await balanceOf(token);
      if (bal == null || state.picking !== picking) return;
      state.modalBalances[tokenKey(token)] = bal;
      if (bal > 0n) await tokenUsd(token).catch(() => null);
    }));
    if (state.picking === picking && $("tokenModal").classList.contains("open")) {
      renderTokenChoices($("tokenSearch").value);
    }
  }

  function renderTokenChoices(query) {
    const list = $("tokenList");
    const importBox = $("tokenImport");
    list.textContent = "";
    importBox.hidden = true;
    importBox.textContent = "";
    const q = query.trim().toLowerCase();
    const matches = state.tokens.filter((token) => {
      if (!q) return true;
      return token.symbol.toLowerCase().indexOf(q) !== -1
        || (token.name || "").toLowerCase().indexOf(q) !== -1
        || (token.address || "").toLowerCase() === q;
    });
    const balances = state.modalBalances || {};
    matches.sort((x, y) => {
      const ux = valueUsd(x, balances[tokenKey(x)]) || 0;
      const uy = valueUsd(y, balances[tokenKey(y)]) || 0;
      return uy - ux;
    });
    matches.forEach((token) => list.appendChild(tokenRow(token)));
    if (typeof ethers !== "undefined" && ethers.isAddress(q) && !matches.length) {
      previewImport(ethers.getAddress(q));
      return;
    }
    if (!list.children.length) {
      const empty = document.createElement("p");
      empty.className = "v3-note v3-empty-note";
      empty.textContent = "No token found. Paste a token address on " + CHAIN.name + " to import it.";
      list.appendChild(empty);
    }
  }

  function tokenRow(token) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "v3-token-row";
    button.setAttribute("role", "option");
    const picked = currentPick();
    const selected = !!(picked && tokenKey(picked) === tokenKey(token));
    button.setAttribute("aria-selected", String(selected));
    button.appendChild(tokenImage(token, 36));
    const info = document.createElement("span");
    info.className = "v3-token-meta";
    const sym = document.createElement("strong");
    sym.textContent = token.symbol;
    if (token.imported) {
      const tag = document.createElement("span");
      tag.className = "v3-badge bad v3-tag";
      tag.textContent = "Imported";
      sym.appendChild(tag);
    }
    const name = document.createElement("span");
    name.textContent = token.native ? "Native " + CHAIN.native.symbol : (token.name || token.symbol);
    if (hasTokenHint(token)) button.title = CHAIN.tokenHint.text;
    info.appendChild(sym);
    info.appendChild(name);
    button.appendChild(info);
    const bal = (state.modalBalances || {})[tokenKey(token)];
    if (bal != null) {
      const right = document.createElement("span");
      right.className = "v3-token-bal";
      const amt = document.createElement("strong");
      amt.textContent = fmtAmount(bal, token.decimals, 6);
      amt.title = exactAmount(bal, token.decimals);
      right.appendChild(amt);
      const usd = valueUsd(token, bal);
      if (usd != null && bal > 0n) {
        const u = document.createElement("span");
        u.textContent = approxUsd(usd);
        u.title = "On-chain price";
        right.appendChild(u);
      }
      button.appendChild(right);
    }
    button.onclick = () => chooseToken(token);
    return button;
  }

  async function previewImport(address) {
    const box = $("tokenImport");
    box.hidden = false;
    box.textContent = "Reading token details from " + CHAIN.name + "…";
    if (!state.rpc) {
      box.textContent = "Public RPC unavailable.";
      return;
    }
    try {
      const contract = new ethers.Contract(address, ERC20_ABI, state.rpc);
      const [code, symbol, rawDecimals, name] = await withTimeout(Promise.all([
        state.rpc.getCode(address),
        contract.symbol(),
        contract.decimals().catch(() => null),
        contract.name().catch(() => "Token")
      ]), RPC_TIMEOUT_MS, "Token lookup timed out.");
      if ($("tokenSearch").value.trim().toLowerCase() !== address.toLowerCase()) return;
      if (!code || code === "0x") throw new Error("No contract at this address.");
      const decimals = decimalsFromChain(rawDecimals);
      if (decimals == null) {
        box.textContent = "This token was refused. Decimals must be a whole number from 0 to 36.";
        return;
      }
      const token = {
        native: false,
        imported: true,
        address: ethers.getAddress(address),
        symbol: String(symbol).slice(0, 16),
        name: String(name).slice(0, 48),
        decimals: decimals,
        logoURI: "icons/token.svg"
      };
      box.textContent = "";
      box.innerHTML = '<div class="v3-import-head"><img src="icons/token.svg" alt="" width="36" height="36">'
        + '<div><strong>' + esc(token.symbol) + '</strong><span>' + esc(token.name) + '</span></div></div>'
        + '<a class="mono v3-small" href="' + esc(V3_CONFIG.explorer + "/token/" + token.address) + '" target="_blank" rel="noopener noreferrer">'
        + esc(token.address) + ' ↗</a>'
        + '<div class="v3-alert bad"><strong>Unknown token.</strong> This token is not on the SoneVibe token list. '
        + 'Anyone can create a token with any name, including fake copies of real tokens. Check the address on ' + CHAIN.explorerName + ' before you trade.</div>'
        + '<label class="v3-check"><input type="checkbox" data-ack> I understand the risk</label>'
        + '<button type="button" class="btn-primary-pro" data-import disabled>Import ' + esc(token.symbol) + '</button>';
      const ack = box.querySelector("[data-ack]");
      const button = box.querySelector("[data-import]");
      ack.onchange = () => { button.disabled = !ack.checked; };
      button.onclick = () => {
        if (!state.tokens.some((item) => !item.native && item.address.toLowerCase() === token.address.toLowerCase())) {
          state.tokens.push(token);
          saveImported();
        }
        chooseToken(token);
      };
    } catch (error) {
      if ($("tokenSearch").value.trim().toLowerCase() !== address.toLowerCase()) return;
      box.textContent = "That address did not return token details.";
    }
  }

  function chooseToken(token) {
    // Picking the token already on the other side flips the pair, like other DEXes.
    const flip = pickedElsewhere(token);
    if (state.picking === "in") {
      if (flip) state.tokenOut = state.tokenIn;
      state.tokenIn = token;
    }
    if (state.picking === "out") {
      if (flip) state.tokenIn = state.tokenOut;
      state.tokenOut = token;
    }
    if (state.picking === "mintA" || state.picking === "mintB") {
      if (state.picking === "mintA") {
        if (flip) state.mintB = state.mintA;
        state.mintA = token;
      } else {
        if (flip) state.mintA = state.mintB;
        state.mintB = token;
      }
      $("mintAmountA").value = "";
      $("mintAmountB").value = "";
    }
    $("tokenModal").classList.remove("open");
    renderTokenButtons();
    refreshBalances();
    scheduleQuote();
    scheduleMintPreview();
    syncDeepLink();
  }

  function updatePriceLabels() {
    const pair = alignedPair(state.mintA, state.mintB);
    paintToken("symDepA", "imgDepA", state.mintA);
    paintToken("symDepB", "imgDepB", state.mintB);
    if (!pair) {
      $("mintDirLabel").textContent = "Select a pair";
      $("priceMinUnit").textContent = "—";
      $("priceMaxUnit").textContent = "—";
      $("initPriceLabel").textContent = "Starting price";
      return;
    }
    const key = pair.token0 + pair.token1;
    if (state.mintInvertPair !== key) {
      state.mintInvertPair = key;
      state.mintInvert = defaultInvert(pair.meta0, pair.meta1);
    }
    const unit = priceUnit(pair.meta0, pair.meta1, state.mintInvert);
    $("mintDirLabel").textContent = unit;
    $("priceMinUnit").textContent = unit;
    $("priceMaxUnit").textContent = unit;
    const base = state.mintInvert ? pair.meta1 : pair.meta0;
    const quote = state.mintInvert ? pair.meta0 : pair.meta1;
    $("initPriceLabel").textContent = "Starting price (" + quote.symbol + " per 1 " + base.symbol + ")";
  }

  function alignedPair(tokenA, tokenB) {
    const left = routeAddress(tokenA);
    const right = routeAddress(tokenB);
    if (!tokenA || !tokenB || !left || !right || left.toLowerCase() === right.toLowerCase()) return null;
    const token0 = left.toLowerCase() < right.toLowerCase() ? left : right;
    const meta0 = token0.toLowerCase() === left.toLowerCase() ? tokenA : tokenB;
    const meta1 = meta0 === tokenA ? tokenB : tokenA;
    const amountSide = (amountA, amountB) => (
      meta0 === tokenA
        ? { amount0: amountA, amount1: amountB }
        : { amount0: amountB, amount1: amountA }
    );
    return { token0, token1: token0 === left ? right : left, meta0, meta1, amountSide };
  }

  async function balanceOf(token) {
    if (!state.rpc || !state.user || !token) return null;
    try {
      if (token.native) return await state.rpc.getBalance(state.user);
      if (!isSet(token.address)) return null;
      const contract = new ethers.Contract(token.address, ERC20_ABI, state.rpc);
      return await contract.balanceOf(state.user);
    } catch (error) {
      return null;
    }
  }

  function showBalance(id, amount, token) {
    const el = $(id);
    if (amount == null || !token) {
      el.textContent = "—";
      return;
    }
    el.textContent = fmtAmount(amount, token.decimals, 6);
    el.title = exactAmount(amount, token.decimals);
    el.title = trimUnits(amount, token.decimals) + " " + token.symbol;
  }

  async function refreshBalances() {
    const [bin, bout, ba, bb] = await Promise.all([
      balanceOf(state.tokenIn),
      balanceOf(state.tokenOut),
      balanceOf(state.mintA),
      balanceOf(state.mintB)
    ]);
    state.balances = { in: bin, out: bout, mintA: ba, mintB: bb };
    showBalance("balIn", bin, state.tokenIn);
    showBalance("balOut", bout, state.tokenOut);
    showBalance("balMintA", ba, state.mintA);
    showBalance("balMintB", bb, state.mintB);
  }

  // ---------------------------------------------------------------------------
  // Quotes, swap, mint, positions
  // ---------------------------------------------------------------------------
  // First enabled tier of the network's preference list, otherwise the lowest one.
  function preferredFee(list) {
    const pick = (list || []).find((fee) => state.fees.some((tier) => tier.fee === fee));
    return pick || (state.fees[0] ? state.fees[0].fee : null);
  }

  async function loadFees() {
    if (!contractsReady() || !state.rpc) {
      state.fees = [];
      state.spacing = {};
      state.feeReadFailed = false;
      renderFees();
      return;
    }
    const advertised = state.deployment && state.deployment.feeTiers;
    const extra = Array.isArray(advertised) ? advertised.map((t) => t && t.fee) : [];
    const candidates = [...new Set(FEE_CANDIDATES.concat(extra))]
      .filter((fee) => Number.isInteger(fee) && fee > 0 && fee < 1000000).sort((a, b) => a - b);
    const reads = await batchRead(candidates.map((fee) => ({
      target: V3_CONFIG.UniswapV3Factory, iface: ifaces().factory, fn: "feeAmountTickSpacing", args: [fee]
    })));
    state.fees = [];
    state.spacing = {};
    state.feeReadFailed = false;
    candidates.forEach((fee, i) => {
      if (!reads[i]) { state.feeReadFailed = true; return; }
      const spacing = Number(reads[i][0]);
      if (spacing > 0) {
        state.fees.push({ fee, label: feeLabel(fee) });
        state.spacing[fee] = spacing;
      }
    });
    if (!state.fees.some((tier) => tier.fee === state.fee)) state.fee = preferredFee(CHAIN.defaultSwapFee);
    if (!state.fees.some((tier) => tier.fee === state.mintFee)) state.mintFee = preferredFee(CHAIN.defaultMintFee);
    renderFees();
    $("feeHint").textContent = state.fees.length
      ? "Only fee tiers enabled on the SoneVibe DEX V3 factory are shown. Auto checks every tier and two-hop routes through " + CHAIN.routeText + ", and picks the best quote."
      : "The factory did not report an enabled fee tier.";
    if (state.feeReadFailed) $("feeHint").textContent = "Some factory reads failed. Only confirmed fee tiers are shown.";
    $("statTiers").textContent = state.fees.length ? state.fees.map((tier) => tier.label).join(" · ") : (state.feeReadFailed ? "Unavailable" : "None");
  }

  function renderFees() {
    paintSwapFees();
    paintMintFees();
  }

  function feeButton(label, pressed, onClick, tag) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn-ghost";
    button.textContent = label;
    if (tag) {
      const span = document.createElement("span");
      span.className = "v3-best";
      span.textContent = tag;
      button.appendChild(span);
    }
    button.setAttribute("aria-pressed", pressed ? "true" : "false");
    button.onclick = onClick;
    return button;
  }

  function paintSwapFees() {
    const row = $("feeRow");
    row.textContent = "";
    $("feeChosen").textContent = "";
    paintRouteSource();
    if (!state.fees.length) return;
    row.appendChild(feeButton("Auto", state.feeAuto, () => {
      state.feeAuto = true;
      renderFees();
      scheduleQuote();
      syncDeepLink();
    }));
    state.fees.forEach((tier) => {
      const best = state.feeAuto && state.fee === tier.fee && state.quotedOut != null && !isWrap() ? "best" : "";
      row.appendChild(feeButton(tier.label, !state.feeAuto && state.fee === tier.fee, () => {
        state.feeAuto = false;
        state.fee = tier.fee;
        renderFees();
        scheduleQuote();
        syncDeepLink();
      }, best));
    });
    if (state.fee != null && !isWrap()) {
      $("feeChosen").textContent = (state.feeAuto ? "Auto · " : "Manual · ") + feeLabel(state.fee);
    }
    paintRouteSource();
  }

  function paintRouteSource() {
    const row = $("routeSourceRow");
    const label = $("routeSourceLabel");
    const hint = $("routeSourceHint");
    const chosen = $("routeSourceChosen");
    if (!row || !label) return;
    const on = aggregatorOn();
    if (!on) state.routeSource = "auto";
    label.hidden = !on;
    row.hidden = !on;
    if (hint) hint.hidden = !on;
    if (chosen) chosen.textContent = "";
    row.textContent = "";
    if (!on) return;
    row.appendChild(feeButton("SoneVibe DEX V3", state.routeSource !== "kyber", () => {
      if (state.routeSource === "auto") return;
      state.routeSource = "auto";
      paintRouteSource();
      scheduleQuote();
    }));
    row.appendChild(feeButton("External Aggregator (KyberSwap)", state.routeSource === "kyber", () => {
      if (state.routeSource === "kyber") return;
      state.routeSource = "kyber";
      paintRouteSource();
      scheduleQuote();
    }));
    if (chosen) {
      chosen.textContent = state.trade && state.trade.aggregator
        ? (state.trade.fallback ? "Fallback · KyberSwap Aggregator" : "KyberSwap Aggregator")
        : "SoneVibe DEX V3 first";
    }
  }

  function setHidden(id, hidden) {
    const el = $(id);
    if (el) el.hidden = hidden;
  }

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value == null ? "" : String(value);
  }

  function fillRouterLink(el, address) {
    if (!el) return;
    el.textContent = "";
    if (!address) {
      el.textContent = "—";
      return;
    }
    const link = document.createElement("a");
    link.href = V3_CONFIG.explorer + "/address/" + address;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = shortAddr(address) + " ↗";
    link.title = address + " on " + CHAIN.explorerName;
    el.appendChild(link);
  }

  function aggregatorFeeText(trade) {
    const pct = feePercentLabel(trade.feeBps) + " (SoneVibe)";
    if (trade.feeAmount == null || !state.tokenIn) return pct;
    return pct + " · " + fmtAmount(trade.feeAmount, state.tokenIn.decimals, 8) + " " + displaySymbol(state.tokenIn);
  }

  function renderAggregatorDetails(trade) {
    const active = !!(trade && trade.aggregator);
    ["aggSourceRow", "aggFeeRow", "aggRecipientRow", "aggRouterRow"].forEach((id) => setHidden(id, !active));
    if (!active) {
      setText("aggSourceDisplay", "—");
      setText("aggFeeDisplay", "—");
      setText("aggRecipientDisplay", "—");
      fillRouterLink($("aggRouterDisplay"), "");
      return;
    }
    setText("aggSourceDisplay", "KyberSwap Aggregator");
    setText("aggFeeDisplay", aggregatorFeeText(trade));
    setText("aggRecipientDisplay", FEE_RECIPIENT);
    fillRouterLink($("aggRouterDisplay"), trade.routerAddress || META_AGGREGATION_ROUTER_V2);
  }

  function renderAggregatorRoute(trade) {
    const el = $("routeDisplay");
    if (!el) return;
    el.textContent = "";
    if (!trade || !state.tokenIn || !state.tokenOut) {
      el.textContent = "—";
      return;
    }
    el.appendChild(document.createTextNode(state.tokenIn.symbol + " → " + state.tokenOut.symbol + " · KyberSwap Aggregator"));
  }

  function paintMintFees() {
    const row = $("mintFeeRow");
    row.textContent = "";
    state.fees.forEach((tier) => {
      const info = state.mintFeeInfo && state.mintFeeInfo[tier.fee];
      let tag = "";
      if (info) {
        if (!info.exists) tag = "Not initialized";
        else if (info.liquidity === 0n) tag = "No liquidity";
        else tag = info.tvlUsd != null ? "TVL " + approxUsd(info.tvlUsd) : "Active";
      }
      const button = feeButton(tier.label, state.mintFee === tier.fee, () => {
        if (state.mintFee === tier.fee) return;
        state.mintFee = tier.fee;
        state.rangeStale = true;
        renderFees();
        scheduleMintPreview();
      }, tag);
      row.appendChild(button);
    });
  }

  function isWrap() {
    if (!state.tokenIn || !state.tokenOut || !isSet(V3_CONFIG.WETH9)) return false;
    const weth = ethers.getAddress(V3_CONFIG.WETH9).toLowerCase();
    const inAddr = routeAddress(state.tokenIn);
    const outAddr = routeAddress(state.tokenOut);
    if (!inAddr || !outAddr) return false;
    const nativeIn = !!state.tokenIn.native;
    const nativeOut = !!state.tokenOut.native;
    return (nativeIn && outAddr.toLowerCase() === weth) || (nativeOut && inAddr.toLowerCase() === weth);
  }

  // ---------------------------------------------------------------------------
  // Batched reads. Multicall3 only after its bytecode hash is verified; any
  // failure falls back to individual eth_calls. A failed read returns null,
  // never a made-up value.
  // ---------------------------------------------------------------------------
  async function verifyMulticall() {
    state.mc3 = false;
    if (!state.rpc) return;
    try {
      const code = await withTimeout(state.rpc.getCode(MULTICALL3), RPC_TIMEOUT_MS, "Multicall3 check timed out.");
      state.mc3 = !!code && code !== "0x" && ethers.keccak256(code) === MULTICALL3_CODEHASH;
    } catch (error) {
      state.mc3 = false;
    }
  }

  // calls: [{ target, iface, fn, args }] -> decoded results (or null per failed call).
  async function batchRead(calls) {
    if (!calls.length) return [];
    if (state.mc3) {
      try {
        const mc = new ethers.Contract(MULTICALL3, MC3_ABI, state.rpc);
        const out = [];
        for (let i = 0; i < calls.length; i += 120) {
          const chunk = calls.slice(i, i + 120);
          const res = await withTimeout(mc.aggregate3.staticCall(chunk.map((c) => ({
            target: c.target, allowFailure: true, callData: c.iface.encodeFunctionData(c.fn, c.args)
          }))), RPC_TIMEOUT_MS, "Batch read timed out.");
          chunk.forEach((c, j) => {
            const item = res[j];
            if (!item || !item.success || item.returnData === "0x") { out.push(null); return; }
            try { out.push(c.iface.decodeFunctionResult(c.fn, item.returnData)); } catch (error) { out.push(null); }
          });
        }
        return out;
      } catch (error) {
        // Fall through to individual calls.
      }
    }
    const out = new Array(calls.length).fill(null);
    for (let i = 0; i < calls.length; i += 8) {
      await Promise.all(calls.slice(i, i + 8).map(async (c, j) => {
        try {
          const data = await withTimeout(state.rpc.call({ to: c.target, data: c.iface.encodeFunctionData(c.fn, c.args) }), RPC_TIMEOUT_MS, "Read timed out.");
          out[i + j] = c.iface.decodeFunctionResult(c.fn, data);
        } catch (error) {
          out[i + j] = null;
        }
      }));
    }
    return out;
  }

  let ifaceCache = null;
  function ifaces() {
    if (!ifaceCache) {
      ifaceCache = {
        factory: new ethers.Interface(FACTORY_ABI),
        pool: new ethers.Interface(POOL_ABI),
        erc20: new ethers.Interface(ERC20_ABI)
      };
    }
    return ifaceCache;
  }
  // A pool address never changes once created, so found addresses are cached for the session.
  const poolAddrCache = new Map();

  function poolKey(a, b, fee) {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return (x < y ? x + y : y + x) + ":" + fee;
  }

  // reqs: [{ a, b, fee }] -> [{ address, sqrtPrice, tick, liquidity } | null]. Pool state is always read live.
  async function poolStates(reqs) {
    const result = new Array(reqs.length).fill(null);
    const lookups = [];
    reqs.forEach((r, i) => {
      if (!state.spacing[r.fee] || state.spacing[r.fee] <= 0) return;
      const hit = poolAddrCache.get(poolKey(r.a, r.b, r.fee));
      if (hit && (hit.address || Date.now() - hit.at < 60000)) return;
      lookups.push(i);
    });
    if (lookups.length) {
      const found = await batchRead(lookups.map((i) => ({
        target: V3_CONFIG.UniswapV3Factory, iface: ifaces().factory, fn: "getPool", args: [reqs[i].a, reqs[i].b, reqs[i].fee]
      })));
      lookups.forEach((i, j) => {
        if (!found[j]) throw new Error("Could not read the " + CHAIN.name + " factory pool address.");
        const addr = found[j][0];
        poolAddrCache.set(poolKey(reqs[i].a, reqs[i].b, reqs[i].fee), { address: isSet(addr) ? ethers.getAddress(addr) : null, at: Date.now() });
      });
    }
    const live = [];
    reqs.forEach((r, i) => {
      const hit = poolAddrCache.get(poolKey(r.a, r.b, r.fee));
      if (hit && hit.address) live.push({ i, address: hit.address });
    });
    if (!live.length) return result;
    const reads = await batchRead(live.flatMap((item) => [
      { target: item.address, iface: ifaces().pool, fn: "slot0", args: [] },
      { target: item.address, iface: ifaces().pool, fn: "liquidity", args: [] }
    ]));
    live.forEach((item, j) => {
      const slot0 = reads[2 * j];
      const liq = reads[2 * j + 1];
      if (!slot0 || !liq) throw new Error("Could not read " + CHAIN.name + " pool price or liquidity.");
      result[item.i] = { address: item.address, sqrtPrice: BigInt(slot0[0]), tick: Number(slot0[1]), liquidity: BigInt(liq[0]) };
    });
    return result;
  }

  async function poolAt(tokenA, tokenB, fee) {
    if (!state.spacing[fee] || state.spacing[fee] <= 0) return null;
    const addr = await withTimeout(factory().getPool(tokenA, tokenB, fee), RPC_TIMEOUT_MS, "Pool lookup timed out.");
    if (!isSet(addr)) return null;
    const pool = new ethers.Contract(addr, POOL_ABI, state.rpc);
    const [slot0, liq] = await withTimeout(
      Promise.all([pool.slot0(), pool.liquidity()]),
      RPC_TIMEOUT_MS,
      "Pool state lookup timed out."
    );
    return { address: ethers.getAddress(addr), sqrtPrice: slot0[0], tick: Number(slot0[1]), liquidity: BigInt(liq) };
  }

  // ---------------------------------------------------------------------------
  // Routing. Direct pools on every enabled tier, plus two-hop routes through
  // CHAIN.routes when the fee tier is on Auto. Every candidate is quoted by
  // QuoterV2; the best output (exact input) or smallest input (exact output) wins.
  // ---------------------------------------------------------------------------
  function encodePath(tokens, fees) {
    const types = [];
    const values = [];
    tokens.forEach((token, i) => {
      types.push("address");
      values.push(token);
      if (i < fees.length) {
        types.push("uint24");
        values.push(fees[i]);
      }
    });
    return ethers.solidityPacked(types, values);
  }

  function routeTokens(route) {
    return [route.hops[0].tokenIn].concat(route.hops.map((hop) => hop.tokenOut));
  }

  function routeFees(route) {
    return route.hops.map((hop) => hop.fee);
  }

  function noRouteError(fee) {
    const error = new Error(fee != null
      ? "No liquidity in the " + feeLabel(fee) + " pool for this pair yet."
      : "No SoneVibe DEX V3 route with liquidity for this pair yet.");
    error.code = "NO_POOL";
    return error;
  }

  async function quoteRoute(route, amount, exactOut) {
    const quoter = new ethers.Contract(V3_CONFIG.QuoterV2, QUOTER_ABI, state.rpc);
    const hops = route.hops;
    let res;
    if (hops.length === 1) {
      const h = hops[0];
      res = exactOut
        ? await quoter.quoteExactOutputSingle.staticCall([h.tokenIn, h.tokenOut, amount, h.fee, 0])
        : await quoter.quoteExactInputSingle.staticCall([h.tokenIn, h.tokenOut, amount, h.fee, 0]);
    } else {
      const tokens = routeTokens(route);
      const fees = routeFees(route);
      res = exactOut
        ? await quoter.quoteExactOutput.staticCall(encodePath(tokens.slice().reverse(), fees.slice().reverse()), amount)
        : await quoter.quoteExactInput.staticCall(encodePath(tokens, fees), amount);
    }
    // At the default price boundary an exact-input pool may have consumed
    // only part of the input. Don't present that output as a full-size quote.
    if (!exactOut) {
      const prices = hops.length === 1 ? [res[1]] : res[1];
      if (prices.some((price) => price <= MIN_SQRT_RATIO + 1n || price >= MAX_SQRT_RATIO - 1n)) {
        throw new Error("Insufficient liquidity for the full amount.");
      }
    }
    const other = BigInt(res[0]);
    return {
      hops,
      exactOut,
      amountIn: exactOut ? other : amount,
      amountOut: exactOut ? amount : other,
      gasEstimate: BigInt(res[3]),
      fee: hops[0].fee
    };
  }

  // tokenIn/tokenOut are route addresses (the wrapped token for the native one). feeOnly limits to one direct tier.
  async function findRoute(tokenIn, tokenOut, amount, exactOut, feeOnly) {
    const tiers = feeOnly != null ? [feeOnly] : state.fees.map((t) => t.fee);
    const candidates = tiers.map((fee) => [{ tokenIn, tokenOut, fee }]);
    if (feeOnly == null) {
      ROUTE_BASES.forEach((mid) => {
        if (mid.toLowerCase() === tokenIn.toLowerCase() || mid.toLowerCase() === tokenOut.toLowerCase()) return;
        tiers.forEach((f1) => tiers.forEach((f2) => {
          candidates.push([{ tokenIn, tokenOut: mid, fee: f1 }, { tokenIn: mid, tokenOut, fee: f2 }]);
        }));
      });
    }
    const legs = [];
    const legIndex = new Map();
    candidates.forEach((hops) => hops.forEach((h) => {
      const key = poolKey(h.tokenIn, h.tokenOut, h.fee);
      if (!legIndex.has(key)) {
        legIndex.set(key, legs.length);
        legs.push({ a: h.tokenIn, b: h.tokenOut, fee: h.fee });
      }
    }));
    const pools = await withTimeout(poolStates(legs), RPC_TIMEOUT_MS * 2, "Pool lookup timed out.");
    const usable = [];
    candidates.forEach((hops) => {
      const filled = hops.map((h) => Object.assign({}, h, { pool: pools[legIndex.get(poolKey(h.tokenIn, h.tokenOut, h.fee))] }));
      // Initialized pools can report liquidity() === 0n when the current tick sits outside every range.
      // QuoterV2 still prices a swap that crosses into funded ticks. Reverts and zero amounts are dropped below.
      if (filled.every((h) => h.pool && h.pool.sqrtPrice > 0n)) usable.push({ hops: filled });
    });
    if (!usable.length) {
      if (state.feeReadFailed && feeOnly == null) throw new Error("Could not check all " + CHAIN.name + " fee tiers for this route.");
      throw noRouteError(feeOnly);
    }
    const quotes = await Promise.all(usable.map((route) => (
      withTimeout(quoteRoute(route, amount, exactOut), RPC_TIMEOUT_MS, "Quote timed out.")
        .then((quote) => ({ quote }))
        .catch((error) => ({ error }))
    )));
    let best = null;
    quotes.forEach((item) => {
      if (item.error) return;
      const q = item.quote;
      if (!q) return;
      if (exactOut ? q.amountIn === 0n : q.amountOut === 0n) return;
      if (!best) { best = q; return; }
      const better = exactOut ? q.amountIn < best.amountIn : q.amountOut > best.amountOut;
      const tie = exactOut ? q.amountIn === best.amountIn : q.amountOut === best.amountOut;
      if (better || (tie && q.hops.length < best.hops.length)) best = q;
    });
    if (!best) {
      const errors = quotes.filter((item) => item.error).map((item) => item.error);
      // Exact-output QuoterV2 reverts when a usable pool cannot fill the size
      // (callback require → "Unexpected error"). A 1-wei probe tells that apart
      // from a dead route. Exact-input already flags a price-boundary partial fill.
      let probeOk = false;
      if (exactOut && amount > 1n && !errors.some(isInsufficientLiquidityError)) {
        for (let i = 0; i < usable.length; i++) {
          if (!quotes[i].error || !isQuoteRevert(quotes[i].error)) continue;
          try {
            const probe = await withTimeout(quoteRoute(usable[i], 1n, true), RPC_TIMEOUT_MS, "Quote timed out.");
            if (probe && probe.amountIn > 0n) { probeOk = true; break; }
          } catch (error) {
            if (isTransientQuoteError(error)) errors.push(error);
          }
        }
      }
      throw noQuoteError({ exactOut, errors, probeOk, chainName: CHAIN.name });
    }
    best.pool = best.hops[0].pool;
    best.candidates = usable.length;
    return best;
  }

  // Price impact in parts per million: the quoted input pushed through every hop at the pool's
  // slot0 mid price (after each LP fee), versus the QuoterV2 output. Same rule for exact output.
  function routeImpactPpm(route) {
    if (!route || !route.hops || !route.amountIn) return null;
    let amount = route.amountIn;
    for (const hop of route.hops) {
      const sqrt = hop.pool ? hop.pool.sqrtPrice : 0n;
      if (!sqrt) return null;
      amount = amount * (1000000n - BigInt(hop.fee)) / 1000000n;
      const zeroForOne = hop.tokenIn.toLowerCase() < hop.tokenOut.toLowerCase();
      amount = zeroForOne ? (amount * sqrt * sqrt) >> 192n : (amount << 192n) / (sqrt * sqrt);
    }
    if (amount === 0n) return null;
    if (route.amountOut >= amount) return 0n;
    return (amount - route.amountOut) * 1000000n / amount;
  }

  async function quoteExact(tokenIn, tokenOut, amountIn, fee) {
    return (await findRoute(tokenIn, tokenOut, amountIn, false, fee)).amountOut;
  }

  function formatPpm(ppm) {
    if (ppm == null) return "—";
    if (ppm < 100n) return "< 0.01%";
    return (Number(ppm) / 10000).toFixed(2) + "%";
  }

  function rateText(q, flipUser) {
    if (!q || !q.amountOut || !q.amountIn) return "";
    let flip = quotePriority(q.tokenIn) > quotePriority(q.tokenOut);
    if (flipUser) flip = !flip;
    const base = flip ? { token: q.tokenOut, amount: q.amountOut } : { token: q.tokenIn, amount: q.amountIn };
    const other = flip ? { token: q.tokenIn, amount: q.amountIn } : { token: q.tokenOut, amount: q.amountOut };
    const rate = fmtFloat(toFloat(other.amount, other.token.decimals) / toFloat(base.amount, base.token.decimals));
    return "1 " + base.token.symbol + " = " + rate + " " + other.token.symbol;
  }

  function renderRate() {
    const text = rateText(state.lastQuote, state.rateFlip);
    $("rateDisplay").textContent = text ? text + " ⇄" : "—";
  }

  function renderImpact() {
    const el = $("impactDisplay");
    const warn = $("impactWarn");
    const button = $("btnSwapAction");
    const ppm = state.impactPpm;
    const danger = ppm != null && ppm >= IMPACT_DANGER_PPM;
    const high = ppm != null && ppm >= IMPACT_WARN_PPM;
    el.textContent = formatPpm(ppm);
    el.className = ppm == null ? "" : (danger ? "v3-impact-bad" : (high ? "v3-impact-warn" : "v3-impact-ok"));
    button.classList.toggle("is-warning", high && !danger);
    button.classList.toggle("is-danger", danger);
    if (!high) {
      warn.hidden = true;
      warn.textContent = "";
      return;
    }
    warn.hidden = false;
    warn.className = "v3-alert " + (danger ? "bad" : "warn");
    warn.textContent = danger
      ? "Very high price impact (" + formatPpm(ppm) + "). This trade is large for the pool's liquidity and you would receive much less than the pool price. You will be asked to confirm."
      : "High price impact (" + formatPpm(ppm) + "). Consider a smaller amount.";
  }

  function symbolForAddress(address) {
    if (!address) return "?";
    if (isWethAddress(address)) return CHAIN.wrapped.symbol;
    const hit = state.tokens.find((t) => !t.native && t.address && t.address.toLowerCase() === address.toLowerCase());
    return hit ? hit.symbol : shortAddr(address);
  }

  // Route as DOM nodes: "ETH → USDT · 0.05% · pool link", or two hops "A → WETH → B · 0.05% + 0.3%".
  function routeNodes(route) {
    const frag = document.createDocumentFragment();
    if (!route || !route.hops || !route.hops.length) return frag;
    const symbols = routeTokens(route).map(symbolForAddress);
    symbols[0] = state.tokenIn ? state.tokenIn.symbol : symbols[0];
    symbols[symbols.length - 1] = state.tokenOut ? state.tokenOut.symbol : symbols[symbols.length - 1];
    frag.appendChild(document.createTextNode(
      symbols.join(" → ") + " · " + routeFees(route).map(feeLabel).join(" + ") + " · "
    ));
    route.hops.forEach((hop, i) => {
      if (!hop.pool) return;
      if (i > 0) frag.appendChild(document.createTextNode(" "));
      const link = document.createElement("a");
      link.href = V3_CONFIG.explorer + "/address/" + hop.pool.address;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = route.hops.length > 1 ? "Pool " + (i + 1) + " ↗" : "Pool ↗";
      link.title = "Pool " + hop.pool.address + " on " + CHAIN.explorerName;
      frag.appendChild(link);
    });
    return frag;
  }

  function renderRoute(quote) {
    const el = $("routeDisplay");
    el.textContent = "";
    if (!quote || !state.tokenIn || !state.tokenOut) {
      el.textContent = "—";
      return;
    }
    if (isWrap()) {
      el.textContent = state.tokenIn.native ? "Wrap " + CHAIN.native.symbol + " → " + CHAIN.wrapped.symbol + " (1:1, no fee)" : "Unwrap " + CHAIN.wrapped.symbol + " → " + CHAIN.native.symbol + " (1:1, no fee)";
      return;
    }
    el.appendChild(routeNodes(quote));
  }

  // Pool TVL prefers the fresh stats file (tvlUsd and ownToken). A live fallback calls poolTvl.
  // CHAIN.tvlExclude tokens never count. Other tokens count only with an independent price source.
  const tvlCache = new Map();

  function tvlSymbol(meta) {
    return meta.native ? CHAIN.wrapped.symbol : meta.symbol;
  }

  // ---------------------------------------------------------------------------
  // USD prices: read from the chain only. Stablecoins (by known address and decimals) are about $1.
  // The wrapped token is priced from a SoneVibe DEX V3 stablecoin pool, or CHAIN.priceFallback if set.
  // Other tokens go through the most liquid enabled V3 pool against the wrapped token or a stablecoin.
  // The pool used for that price is kept so pool TVL can ignore a token priced only by itself.
  // ---------------------------------------------------------------------------
  const priceCache = new Map();

  function isStableToken(meta) {
    const addr = meta && routeAddress(meta);
    return !!addr && STABLE_ADDRESSES.includes(addr.toLowerCase());
  }

  function isWbnbToken(meta) {
    const addr = meta && routeAddress(meta);
    return !!addr && isSet(V3_CONFIG.WETH9) && addr.toLowerCase() === V3_CONFIG.WETH9.toLowerCase();
  }

  function isTvlAnchor(meta) {
    const addr = meta && routeAddress(meta);
    if (!addr || !CHAIN.tvlAnchors) return false;
    return CHAIN.tvlAnchors.some((anchor) => anchor.toLowerCase() === addr.toLowerCase());
  }

  function isTvlExcluded(meta) {
    const addr = meta && routeAddress(meta);
    if (!addr || !CHAIN.tvlExclude) return false;
    return CHAIN.tvlExclude.some((token) => token.toLowerCase() === addr.toLowerCase());
  }

  function tvlAnchorList() {
    const list = (CHAIN.stables || []).map((spec) => spec.address);
    if (isSet(V3_CONFIG.WETH9)) list.push(V3_CONFIG.WETH9);
    (CHAIN.tvlAnchors || []).forEach((addr) => list.push(addr));
    return list;
  }

  // Live fallback: anchors are independent; every other price is treated as this pool's spot.
  function liveTvlSource(meta) {
    return isStableToken(meta) || isWbnbToken(meta) || isTvlAnchor(meta) ? "anchor" : "pool-spot";
  }

  // Synchronous lookup: only what has already been read from the chain.
  function usdPerToken(meta) {
    if (!meta) return null;
    if (isStableToken(meta)) return 1;
    if (isWbnbToken(meta)) return state.wbnbUsd;
    const addr = routeAddress(meta);
    const hit = addr && priceCache.get(addr.toLowerCase());
    return hit && Date.now() - hit.at < USD_CACHE_MS ? hit.price : null;
  }

  async function fallbackNativeUsd() {
    if (!CHAIN.priceFallback) return null;
    const stable = CHAIN.reference.stable;
    const v2 = new ethers.Contract(CHAIN.priceFallback.factory, ["function getPair(address tokenA, address tokenB) view returns (address)"], state.rpc);
    const pairAddr = await withTimeout(v2.getPair(stable, V3_CONFIG.WETH9), RPC_TIMEOUT_MS, "Price lookup timed out.");
    if (!isSet(pairAddr)) return null;
    const pair = new ethers.Contract(pairAddr, [
      "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
      "function token0() view returns (address)"
    ], state.rpc);
    const [reserves, token0] = await withTimeout(Promise.all([pair.getReserves(), pair.token0()]), RPC_TIMEOUT_MS, "Price lookup timed out.");
    const r0 = BigInt(reserves[0]);
    const r1 = BigInt(reserves[1]);
    if (r0 === 0n || r1 === 0n) return null;
    // Both sides use 18 decimals on the only network with a fallback.
    const stableIs0 = token0.toLowerCase() === stable.toLowerCase();
    const value = stableIs0 ? Number(r0) / Number(r1) : Number(r1) / Number(r0);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  async function wbnbUsdPrice() {
    if (state.overviewTask) await state.overviewTask.catch(() => {});
    return state.wbnbUsd;
  }

  async function tokenPriceInfo(meta) {
    if (!meta) return { price: null, source: null };
    if (isStableToken(meta)) return { price: 1, source: "stablecoin" };
    if (isWbnbToken(meta)) return { price: await wbnbUsdPrice(), source: "wrapped" };
    const addr = routeAddress(meta);
    if (!addr || !state.rpc || !contractsReady()) return { price: null, source: null };
    const key = addr.toLowerCase();
    const hit = priceCache.get(key);
    if (hit && Date.now() - hit.at < USD_CACHE_MS) return { price: hit.price, source: hit.source || null };
    if (hit && hit.task) return hit.task;
    const task = (async () => {
      const wbnbUsd = await wbnbUsdPrice();
      const bases = CHAIN.stables
        .filter((spec) => STABLE_ADDRESSES.includes(spec.address.toLowerCase()))
        .filter((spec) => !CHAIN.priceStables || CHAIN.priceStables.includes(spec.address))
        .map((spec) => ({ address: spec.address, usd: 1, decimals: spec.decimals }));
      if (wbnbUsd) bases.push({ address: V3_CONFIG.WETH9, usd: wbnbUsd, decimals: 18 });
      let best = null;
      for (const base of bases) {
        if (addr.toLowerCase() === base.address.toLowerCase()) continue;
        for (const tier of state.fees) {
          const pool = await poolAt(addr, base.address, tier.fee).catch(() => null);
          if (!pool || pool.sqrtPrice === 0n || pool.liquidity === 0n) continue;
          if (best && pool.liquidity <= best.pool.liquidity) continue;
          best = { pool, base };
        }
      }
      if (!best) return { price: null, source: null };
      const tokenIs0 = addr.toLowerCase() < best.base.address.toLowerCase();
      const d0 = tokenIs0 ? meta.decimals : best.base.decimals;
      const d1 = tokenIs0 ? best.base.decimals : meta.decimals;
      // priceFloat(..., false) = token1 per token0.
      const raw = priceFloat(best.pool.sqrtPrice, d0, d1, false);
      const basePerToken = tokenIs0 ? raw : 1 / raw;
      const value = basePerToken * best.base.usd;
      const price = Number.isFinite(value) && value > 0 ? value : null;
      return { price, source: price == null ? null : best.pool.address };
    })();
    priceCache.set(key, { at: 0, price: null, source: null, task });
    try {
      const info = await task;
      priceCache.set(key, { at: Date.now(), price: info.price, source: info.source });
      return info;
    } catch (error) {
      priceCache.delete(key);
      return { price: null, source: null };
    }
  }

  async function tokenUsd(meta) {
    const info = await tokenPriceInfo(meta);
    return info.price;
  }

  const OWN_TOKEN_DETAIL = "Priced only by this pool. The launch LP position is held by 0x…dEaD and can't be withdrawn. Anyone can still trade against it. Not cash or an independent valuation.";

  // Compact amount, truncated toward zero to 2 decimals. Never rounds up.
  function formatOwnAmount(amount) {
    if (!Number.isFinite(amount) || amount < 0) return "";
    const units = [[1e9, "B"], [1e6, "M"], [1e3, "K"]];
    for (const [div, suffix] of units) {
      if (amount >= div) return (Math.floor(amount / div * 100) / 100).toFixed(2) + suffix;
    }
    return (Math.floor(amount * 100) / 100).toFixed(2);
  }

  function ownTokenLabel(amount, symbol) {
    return formatOwnAmount(amount) + " " + symbol + " in pool · our own token, not in TVL";
  }

  function ownTokenNote(entries) {
    if (!entries || !entries.length) return null;
    const wrap = document.createElement("div");
    wrap.className = "v3-own-token";
    entries.forEach((entry) => {
      if (!entry || typeof entry !== "object" || !entry.symbol || !Number.isFinite(Number(entry.amount))) return;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "v3-own-token-btn";
      button.setAttribute("aria-expanded", "false");
      button.textContent = ownTokenLabel(entry.amount, entry.symbol);
      const detail = document.createElement("p");
      detail.className = "v3-note v3-own-token-detail";
      detail.hidden = true;
      detail.textContent = OWN_TOKEN_DETAIL;
      button.onclick = () => {
        const open = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", open ? "true" : "false");
        detail.hidden = !open;
      };
      wrap.appendChild(button);
      wrap.appendChild(detail);
    });
    return wrap.childNodes.length ? wrap : null;
  }

  function ownTokensFromBalances(pair, amount0, amount1) {
    const out = [];
    [[pair.meta0, amount0], [pair.meta1, amount1]].forEach(([meta, amount]) => {
      if (!isTvlExcluded(meta) || amount == null) return;
      out.push({ address: routeAddress(meta), amount: toFloat(amount, meta.decimals), symbol: displaySymbol(meta) });
    });
    return out;
  }

  function statsPoolTvl(address) {
    if (!address || !statsFresh()) return null;
    const entry = poolStatsEntry(address);
    if (!entry || entry.tvlMethod !== TVL_METHOD) return null;
    if (entry.tvlUsd != null && !(typeof entry.tvlUsd === "number" && Number.isFinite(entry.tvlUsd))) return null;
    return entry;
  }

  function toFloat(amount, decimals) {
    return Number(ethers.formatUnits(amount, decimals));
  }

  function fmtUsd(value) {
    if (value == null || !Number.isFinite(value)) return "";
    if (value === 0) return "$0.00";
    if (value < 0.01) return "< $0.01";
    if (value >= 1e6) return "$" + value.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
    return "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  // Sync USD value from cached on-chain prices; null when unknown.
  function valueUsd(meta, amount) {
    if (!meta || amount == null) return null;
    if (amount === 0n) return 0;
    const price = usdPerToken(meta);
    if (price == null) return null;
    const value = toFloat(amount, meta.decimals) * price;
    return Number.isFinite(value) ? value : null;
  }

  function pairUsd(m0, a0, m1, a1) {
    const v0 = valueUsd(m0, a0);
    const v1 = valueUsd(m1, a1);
    return v0 == null || v1 == null ? null : v0 + v1;
  }

  // "≈ $1.23", or "< $0.01" for dust (never "≈ <").
  function approxUsd(value) {
    if (value == null || !Number.isFinite(value)) return "";
    return value > 0 && value < 0.01 ? fmtUsd(value) : "≈ " + fmtUsd(value);
  }

  function usdSuffix(value) {
    return value == null ? "" : " (" + approxUsd(value) + ")";
  }

  // Writes "≈ $X" into `el`, or clears it when no on-chain price exists.
  async function setUsd(el, meta, amount) {
    if (!el) return null;
    const token = String(Date.now() + Math.random());
    el.dataset.usdSeq = token;
    if (!meta || amount == null || amount === 0n) {
      el.textContent = "";
      return null;
    }
    let price = usdPerToken(meta);
    if (price == null) price = await tokenUsd(meta).catch(() => null);
    if (el.dataset.usdSeq !== token) return null;
    if (price == null) {
      el.textContent = "";
      return null;
    }
    const value = toFloat(amount, meta.decimals) * price;
    el.textContent = approxUsd(value);
    el.title = "On-chain price: 1 " + displaySymbol(meta) + " ≈ " + fmtUsd(price);
    return value;
  }

  async function primePrices(metas) {
    const seen = new Set();
    const unique = [];
    metas.filter(Boolean).forEach((meta) => {
      const addr = routeAddress(meta);
      if (!addr || seen.has(addr.toLowerCase())) return;
      seen.add(addr.toLowerCase());
      unique.push(meta);
    });
    await mapLimit(unique, POSITION_CONCURRENCY, (meta) => tokenUsd(meta).catch(() => null));
  }

  async function tvlUsd(pair, amount0, amount1, sqrtPrice, poolAddress) {
    const published = statsPoolTvl(poolAddress);
    if (published) {
      return { usd: published.tvlUsd, ownTokens: ownTokensFromStats(published, pair, amount0, amount1) };
    }
    let [i0, i1] = await Promise.all([
      tokenPriceInfo(pair.meta0).catch(() => ({ price: null, source: null })),
      tokenPriceInfo(pair.meta1).catch(() => ({ price: null, source: null }))
    ]);
    const valued = poolTvl({
      chainId: CHAIN.chainId,
      token0: routeAddress(pair.meta0),
      token1: routeAddress(pair.meta1),
      amount0: toFloat(amount0, pair.meta0.decimals),
      amount1: toFloat(amount1, pair.meta1.decimals),
      price0: i0.price,
      price1: i1.price,
      source0: liveTvlSource(pair.meta0),
      source1: liveTvlSource(pair.meta1),
      poolAddress,
      anchors: tvlAnchorList()
    });
    const usd = valued && typeof valued.usd === "number" && Number.isFinite(valued.usd) ? valued.usd : null;
    return { usd, ownTokens: ownTokensFromBalances(pair, amount0, amount1) };
  }

  function ownTokensFromStats(entry, pair, amount0, amount1) {
    const live = ownTokensFromBalances(pair, amount0, amount1);
    if (live.length) return live;
    const rows = Array.isArray(entry && entry.ownToken) ? entry.ownToken : entry && entry.ownToken ? [entry.ownToken] : [];
    return rows.filter((row) => row && typeof row === "object").map((row) => {
      const address = String(row.address || "").toLowerCase();
      const meta = [pair.meta0, pair.meta1].find((token) => (routeAddress(token) || "").toLowerCase() === address);
      return { address, amount: Number(row.amount), symbol: meta ? displaySymbol(meta) : (row.symbol || "") };
    }).filter((row) => row.symbol && Number.isFinite(row.amount));
  }

  // When fresh stats publish independent-price-v1 TVL, overwrite a row that was valued live.
  function applyPublishedRowTvl(row) {
    if (!row || !row.pool || !row.pair) return;
    const published = statsPoolTvl(row.pool.address);
    if (!published) return;
    row.usd = typeof published.tvlUsd === "number" && Number.isFinite(published.tvlUsd) ? published.tvlUsd : null;
    row.ownTokens = ownTokensFromStats(published, row.pair, row.b0, row.b1);
  }

  function refreshMintFeeTvl() {
    const map = state.mintFeeInfo;
    const pair = mintPair();
    if (!map || !pair) return;
    const seq = state.mintSeq;
    Object.keys(map).forEach((fee) => {
      const info = map[fee];
      if (!info || !info.exists || !info.pool) return;
      readPoolTvl(info.pool, pair.meta0, pair.meta1).then((tvl) => {
        if (seq !== state.mintSeq || state.mintFeeInfo !== map) return;
        info.tvlUsd = tvl ? tvl.usd : null;
        paintMintFees();
      }).catch(() => {});
    });
  }

  function refreshDisplayedTvl() {
    if (state.poolRows && state.poolRows.length) {
      state.poolRows.forEach(applyPublishedRowTvl);
      renderPoolRows();
    }
    if (state.tokenIn && state.tokenOut && !isWrap() && !sameToken(state.tokenIn, state.tokenOut)) {
      refreshSwapTvl(state.swapPool);
    }
    if (state.mintA && state.mintB) {
      renderPoolInfo();
      refreshMintFeeTvl();
    }
  }

  async function readPoolTvl(pool, tokenA, tokenB) {
    const pair = alignedPair(tokenA, tokenB);
    if (!pair || !pool || !state.rpc) return null;
    const key = pool.address.toLowerCase();
    const hit = tvlCache.get(key);
    let bal = hit && Date.now() - hit.at < TVL_CACHE_MS ? hit.bal : null;
    if (!bal) {
      const c0 = new ethers.Contract(pair.token0, ERC20_ABI, state.rpc);
      const c1 = new ethers.Contract(pair.token1, ERC20_ABI, state.rpc);
      const [b0, b1] = await withTimeout(
        Promise.all([c0.balanceOf(pool.address), c1.balanceOf(pool.address)]),
        RPC_TIMEOUT_MS,
        "Pool TVL lookup timed out."
      );
      bal = { b0: BigInt(b0), b1: BigInt(b1) };
      tvlCache.set(key, { at: Date.now(), bal });
    }
    const valued = await tvlUsd(pair, bal.b0, bal.b1, pool.sqrtPrice, pool.address);
    return { pair, amount0: bal.b0, amount1: bal.b1, usd: valued.usd, ownTokens: valued.ownTokens };
  }

  function tvlText(tvl) {
    let text = fmtAmount(tvl.amount0, tvl.pair.meta0.decimals, 5) + " " + tvlSymbol(tvl.pair.meta0)
      + " + " + fmtAmount(tvl.amount1, tvl.pair.meta1.decimals, 5) + " " + tvlSymbol(tvl.pair.meta1);
    if (tvl.usd != null) {
      text += " (" + approxUsd(tvl.usd) + ", on-chain balances)";
    }
    return text;
  }

  // ---- 24h stats: same-origin file named by the manifest and allowed by CHAIN.stats. Empty means none. ----
  let STATS_URL = "";
  const STATS_MAX_AGE_S = 2 * 3600;
  // Fee APR is always shown when it can be computed; small or quiet pools get a "low liquidity" hint instead.
  const STATS_LOW_LIQ_TVL = 1000;
  const STATS_LOW_LIQ_SWAPS = 10;
  const LOW_LIQ_TEXT = "Variable, not guaranteed";

  function finiteOrNull(x) {
    return x == null || (typeof x === "number" && Number.isFinite(x));
  }

  function parseStats(json) {
    if (!json || json.schemaVersion !== 1 || json.chainId !== V3_CONFIG.chainId) return null;
    if (String(json.factory || "").toLowerCase() !== V3_CONFIG.UniswapV3Factory.toLowerCase()) return null;
    // updatedAt is unix seconds from the file itself. It must be a finite number > 0
    // and at most 10 minutes ahead of now. Anything else is unusable: no 24h figures.
    const at = Number(json.updatedAt);
    if (!Number.isFinite(at) || at <= 0 || at * 1000 > Date.now() + 10 * 60 * 1000) return null;
    const t = json.totals;
    if (!t || !["tvlUsd", "volume24hUsd", "fees24hUsd", "lpFees24hUsd", "feeApr"].every((k) => finiteOrNull(t[k]))) return null;
    if (!Array.isArray(json.pools)) return null;
    const pools = {};
    for (const p of json.pools) {
      if (!p || typeof p.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(p.address)) return null;
      if (!finiteOrNull(p.tvlUsd) || !finiteOrNull(p.feeApr) || !p.volume24h || !finiteOrNull(p.volume24h.usd)
        || !p.fees24h || !finiteOrNull(p.fees24h.usd) || !finiteOrNull(p.fees24h.lpUsd) || !Number.isInteger(p.swaps24h)) return null;
      pools[p.address.toLowerCase()] = p;
    }
    return { data: json, pools, updatedAt: at * 1000 };
  }

  function statsFresh() {
    const st = state.stats;
    return !!(st && st.status === "ok" && Date.now() - st.updatedAt <= STATS_MAX_AGE_S * 1000);
  }

  // Valid updatedAt, older than 2 hours (any age). Not used when the timestamp is missing or invalid.
  function statsDelayed() {
    const st = state.stats;
    return !!(st && st.status === "ok" && Date.now() - st.updatedAt > STATS_MAX_AGE_S * 1000);
  }

  function poolStatsEntry(address) {
    if (!address || !state.stats || state.stats.status !== "ok") return null;
    return state.stats.pools[String(address).toLowerCase()] || null;
  }

  // Fresh 24h stats for one pool, or null (missing, stale or unknown pool).
  function poolStats(address) {
    if (!statsFresh()) return null;
    return poolStatsEntry(address);
  }

  // Local date/time of the file's updatedAt. Never the fetch time or Date.now() as the data time.
  function statsAsOfWhen() {
    return new Date(state.stats.updatedAt).toLocaleString("en-US", {
      year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
    });
  }

  function statsDelayedLabel() {
    return "Last 24h as of " + statsAsOfWhen() + " · delayed, updating";
  }

  // Real fee APR (LP fees 24h × 365 ÷ TVL). "—" only when it cannot be computed (no TVL or no fresh stats).
  function aprOk(entry) {
    return !!entry && typeof entry.feeApr === "number" && Number.isFinite(entry.feeApr) && typeof entry.tvlUsd === "number" && entry.tvlUsd > 0;
  }

  function aprText(entry) {
    if (!aprOk(entry)) return "—";
    if (entry.feeApr > 9999) return ">9,999%";
    return entry.feeApr.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%";
  }

  function aprLowLiq(entry) {
    return aprOk(entry) && (entry.tvlUsd < STATS_LOW_LIQ_TVL || !(entry.swaps24h >= STATS_LOW_LIQ_SWAPS));
  }

  const APR_TITLE = "Variable, not guaranteed. Based on the last 24h of fees earned by liquidity providers and the current TVL (fees × 365 ÷ TVL). "
    + "It is an average over all pool liquidity: a position's own return depends on its price range and time in range.";

  function statsUsd(value) {
    return value == null ? "Not priced" : value === 0 ? "$0.00" : approxUsd(value);
  }

  function statsAgeText() {
    return state.stats && state.stats.updatedAt ? "Updated " + timeAgo(state.stats.updatedAt) : "";
  }

  function hasUsdField(obj) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, "usd");
  }

  // 7d volume and fees from the same stats file. Missing fields stay "—"; a real zero stays $0.00.
  // Hidden when the file is missing, invalid, or older than 2 hours. 24h volume and fees stay visible when delayed.
  function renderWeekHero(fresh) {
    if (!fresh) {
      setMetric("heroVol7d", "—", "Unavailable");
      setMetric("heroFees7d", "—", "Unavailable");
      return;
    }
    const t = state.stats && state.stats.data && state.stats.data.totals;
    const volOk = t && Object.prototype.hasOwnProperty.call(t, "volume7dUsd");
    const feeOk = t && Object.prototype.hasOwnProperty.call(t, "fees7dUsd");
    const lpOk = t && Object.prototype.hasOwnProperty.call(t, "lpFees7dUsd");
    const swapsOk = t && Number.isInteger(t.swaps7d);
    setMetric(
      "heroVol7d",
      volOk ? statsUsd(t.volume7dUsd) : "—",
      swapsOk ? (t.swaps7d + " swap" + (t.swaps7d === 1 ? "" : "s")) : "Unavailable",
      "Sum of SoneVibe DEX V3 swap inputs over the last 7 days, " + CHAIN.valueText + "."
    );
    setMetric(
      "heroFees7d",
      feeOk ? statsUsd(t.fees7dUsd) : "—",
      feeOk && lpOk ? ("LP share " + statsUsd(t.lpFees7dUsd)) : "Unavailable",
      "Fees paid over the last 7 days: each swap's input amount × that pool's fee tier."
    );
  }

  // One-line 24h summary for a pool ("24h vol ≈ $10.92 · Fees < $0.01 · APR —"), or "" when unavailable.
  function poolStatsLine(address) {
    const e = poolStats(address);
    if (!e) return "";
    return "24h vol " + statsUsd(e.volume24h.usd) + " · Fees " + statsUsd(e.fees24h.usd) + " · APR " + aprText(e) + (aprLowLiq(e) ? " (low liquidity)" : "");
  }

  // Last good 24h volume and fees only. Fee APR stays off while the file is delayed.
  function poolStatsDelayedLine(address) {
    if (!statsDelayed()) return "";
    const e = poolStatsEntry(address);
    if (!e) return "";
    return "24h vol " + statsUsd(e.volume24h.usd) + " · Fees " + statsUsd(e.fees24h.usd) + " · " + statsDelayedLabel();
  }

  async function loadStats() {
    if (!allAddressesConfigured()) {
      state.stats = { status: "missing" };
      return;
    }
    if (!STATS_URL) {
      state.stats = { status: "missing" };
      renderHero();
      renderPairStats();
      return;
    }
    let next;
    try {
      // New deployments can have a manifest before the first complete index.
      // A missing catalog must not stop us reading an existing snapshot.
      const catalog = await fetch("api/v1/networks.json", { cache: "no-cache", signal: AbortSignal.timeout(4000) })
        .then(res => res.ok ? res.json() : null).catch(() => null);
      const sources = catalog?.sources;
      if (Array.isArray(sources) && sources.length) {
        const row = sources.find(entry => entry.chainId === CHAIN.chainId);
        if (!row || row.status === "missing") throw new Error("First index pending.");
      }
      const res = await fetch(STATS_URL, { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const parsed = parseStats(await res.json());
      next = parsed ? Object.assign({ status: "ok" }, parsed) : { status: "invalid" };
    } catch (error) {
      next = { status: "missing" };
    }
    state.stats = next;
    renderHero();
    renderPairStats();
    refreshDisplayedTvl();
  }

  function setMetric(id, text, sub, title) {
    const value = $(id);
    const subEl = $(id + "Sub");
    if (!value) return;
    value.textContent = text;
    value.title = title || "";
    if (subEl && sub != null) subEl.textContent = sub;
  }

  // Live TVL fallback: sum of the priced pools found on-chain by loadPools (no 24h data needed).
  function liveTvl() {
    if (!state.poolRows) return null;
    const priced = state.poolRows.filter((row) => row.usd != null);
    return {
      usd: priced.reduce((sum, row) => sum + row.usd, 0),
      priced: priced.length,
      total: state.poolRows.length
    };
  }

  function renderHero() {
    if (!allAddressesConfigured()) return;
    const section = $("heroSection");
    if (section) section.hidden = false;
    const grid = $("heroGrid");
    if (grid) grid.hidden = false;
    const st = state.stats;
    const age = $("heroAge");
    const note = $("heroNote");
    if (!$("heroTvl") || !st) return;
    const aprInfo = $("heroAprInfo");
    if (aprInfo) aprInfo.title = APR_TITLE;
    if ($("heroCalc")) $("heroCalc").hidden = !statsFresh() || !st.data.pools.some((p) => p.tvlUsd > 0);
    ["heroVol", "heroFees"].forEach((id) => {
      const el = $(id);
      if (el) el.classList.remove("v3-muted");
    });
    if (statsFresh()) {
      const t = st.data.totals;
      const publishedTvl = st.data.pools.every((p) => p.tvlMethod === TVL_METHOD);
      age.textContent = statsAgeText();
      age.title = "Built from " + CHAIN.name + " swap logs about every 15 minutes.";
      note.hidden = t.pools !== 0;
      if (!note.hidden) note.textContent = "No " + CHAIN.name + " pools in this snapshot. Swaps require active liquidity; fee APR requires priced liquidity.";
      if (publishedTvl) {
        setMetric("heroTvl", statsUsd(t.tvlUsd), t.pricedPools + " of " + t.pools + " pool" + (t.pools === 1 ? "" : "s") + " priced",
          "Tokens held by the pool contracts, valued with on-chain prices.");
      }
      setMetric("heroVol", statsUsd(t.volume24hUsd), t.swaps24h + " swap" + (t.swaps24h === 1 ? "" : "s"),
        "V" + CHAIN.valueText.slice(1) + ".");
      setMetric("heroFees", statsUsd(t.fees24hUsd), "LP share " + statsUsd(t.lpFees24hUsd), "Swap volume × fee tier.");
      setMetric("heroApr", aprText(t), aprLowLiq(t) ? LOW_LIQ_TEXT : "Variable, not guaranteed", APR_TITLE);
      renderWeekHero(true);
      if (publishedTvl) return;
    } else {
      // Not fresh. A valid but old updatedAt still shows last 24h volume and fees, marked delayed.
      // A missing or invalid updatedAt shows no figures. Fee APR stays hidden either way.
      // TVL falls back to a live on-chain scan.
      age.textContent = "";
      age.removeAttribute("title");
      note.hidden = false;
      if (statsDelayed()) {
        const t = st.data.totals;
        const label = statsDelayedLabel();
        note.textContent = label + ". Fee APR is hidden while this data is delayed. Variable, not guaranteed. TVL is read live from " + CHAIN.name + ".";
        setMetric("heroVol", statsUsd(t.volume24hUsd), label,
          "Last good 24h volume from the stats file. " + t.swaps24h + " swaps. " + label + ".");
        setMetric("heroFees", statsUsd(t.fees24hUsd), label,
          "Last good 24h fees from the stats file. LP share " + statsUsd(t.lpFees24hUsd) + ". " + label + ".");
        ["heroVol", "heroFees"].forEach((id) => {
          const el = $(id);
          if (el) el.classList.add("v3-muted");
        });
      } else {
        note.textContent = "Data unavailable. 24h volume, fees and APR are hidden. TVL is read live from " + CHAIN.name + ".";
        setMetric("heroVol", "—", "Data unavailable");
        setMetric("heroFees", "—", "Data unavailable");
      }
      setMetric("heroApr", "—", "Variable, not guaranteed", APR_TITLE);
      renderWeekHero(false);
    }
    const live = liveTvl();
    if (live) {
      setMetric("heroTvl", live.priced ? statsUsd(live.usd) : "—", "Live on-chain · " + live.priced + " of " + live.total + " pools priced",
        "Sum of the priced SoneVibe DEX V3 pools found on-chain for the listed tokens.");
    } else if (contractsReady() && state.rpc && state.fees.length) {
      if (!state.heroScan) {
        state.heroScan = true;
        loadPools(false);
      }
    } else if (!state.verifyingContracts && !state.starting) {
      setMetric("heroTvl", "—", "Unavailable");
    }
  }

  function setPairStats(row, el, address) {
    if (!row || !el) return;
    const text = poolStatsLine(address);
    if (text) {
      el.textContent = text;
      el.title = APR_TITLE + " " + statsAgeText() + ".";
      el.classList.remove("v3-muted");
      row.hidden = false;
      return;
    }
    const delayed = poolStatsDelayedLine(address);
    el.textContent = delayed;
    el.title = delayed ? statsDelayedLabel() + ". Fee APR is hidden while this data is delayed. Variable, not guaranteed." : "";
    el.classList.toggle("v3-muted", !!delayed);
    row.hidden = !delayed;
  }

  function renderPairStats() {
    setPairStats($("pairStatsRow"), $("pairStatsDisplay"), state.swapStatsPool);
    setPairStats($("mintStatsRow"), $("mintStatsDisplay"), state.mintPool && state.mintPool.address);
  }

  function renderPoolRows() {
    const box = $("poolList");
    if (!box || !state.poolRows || !state.poolRows.length) return;
    box.textContent = "";
    sortPoolRows(state.poolRows);
    state.poolRows.forEach((row) => box.appendChild(poolCard(row)));
  }

  // Fills `el` with the pool TVL; hides it when the value cannot be read.
  async function fillTvl(el, row, pool, tokenA, tokenB) {
    const token = String(Date.now() + Math.random());
    el.dataset.tvlSeq = token;
    if (!pool) {
      row.hidden = true;
      return;
    }
    try {
      const tvl = await readPoolTvl(pool, tokenA, tokenB);
      if (el.dataset.tvlSeq !== token) return;
      if (!tvl) {
        row.hidden = true;
        return;
      }
      el.textContent = tvlText(tvl);
      el.title = "Token balances held by pool " + pool.address + ". USD value is approximate.";
      const oldNote = row.querySelector(".v3-own-token");
      if (oldNote) oldNote.remove();
      const note = ownTokenNote(tvl.ownTokens);
      if (note) row.appendChild(note);
      row.hidden = false;
    } catch (error) {
      if (el.dataset.tvlSeq === token) row.hidden = true;
    }
  }

  async function refreshSwapTvl(pool) {
    const el = $("tvlDisplay");
    const row = $("tvlRow");
    if (!state.tokenIn || !state.tokenOut || isWrap() || sameToken(state.tokenIn, state.tokenOut)) {
      fillTvl(el, row, null);
      state.swapStatsPool = null;
      renderPairStats();
      return;
    }
    let target = pool;
    if (!target && contractsReady() && state.rpc && state.fee != null) {
      try {
        target = await poolAt(routeAddress(state.tokenIn), routeAddress(state.tokenOut), state.fee);
      } catch (error) {
        target = null;
      }
      if (target && target.sqrtPrice === 0n) target = null;
    }
    state.swapStatsPool = target ? target.address : null;
    renderPairStats();
    fillTvl(el, row, target, state.tokenIn, state.tokenOut);
  }

  async function renderSwapUsd(amountIn, amountOut) {
    const [vin, vout] = await Promise.all([
      setUsd($("usdIn"), state.tokenIn, amountIn),
      setUsd($("usdOut"), state.tokenOut, amountOut)
    ]);
    const el = $("usdImpact");
    el.textContent = "";
    el.className = "";
    if (vin && vout != null && amountOut > 0n) {
      const delta = (vout - vin) / vin * 100;
      if (Number.isFinite(delta) && Math.abs(delta) >= 0.01) {
        el.textContent = "(" + (delta > 0 ? "+" : "") + delta.toFixed(2) + "%)";
        el.className = delta <= -10 ? "v3-impact-bad" : (delta <= -3 ? "v3-impact-warn" : "v3-muted");
        el.title = "USD value received vs paid, from on-chain prices";
      }
    }
  }

  let quoteTimer = 0;
  function scheduleQuote() {
    clearTimeout(quoteTimer);
    quoteTimer = setTimeout(runQuote, 300);
  }

  function exactOutMode() {
    return state.swapMode === "out";
  }

  function syncExactTags() {
    const out = exactOutMode();
    $("exactInTag").hidden = out;
    $("exactOutTag").hidden = !out;
    $("limitLabel").textContent = out ? "Maximum sent" : "Minimum received";
  }

  // Clears the computed side only; the field the user typed in is kept.
  function resetQuoteView() {
    state.quotedOut = null;
    state.quotedIn = null;
    state.lastQuote = null;
    state.trade = null;
    state.swapPool = null;
    state.impactPpm = null;
    state.needsApproval = false;
    state.quoteError = null;
    if (exactOutMode()) {
      $("amountIn").value = "";
      setUsd($("usdIn"), null, null);
    } else {
      $("amountOut").value = "";
      setUsd($("usdOut"), null, null);
    }
    $("minReceivedDisplay").textContent = "—";
    $("usdImpact").textContent = "";
    syncExactTags();
    renderRate();
    renderImpact();
    renderRoute(null);
    renderAggregatorDetails(null);
  }

  function setAmountField(id, token, amount) {
    const el = $(id);
    const full = amount === 0n ? "0" : trimUnits(amount, token.decimals);
    el.value = amount === 0n ? "0" : shortUnits(amount, token.decimals);
    el.dataset.full = full;
    el.title = full + " " + token.symbol;
  }

  function setAmountOut(amount) {
    setAmountField("amountOut", state.tokenOut, amount);
  }

  // The amount the user typed, in the typed token's units.
  function typedAmount() {
    if (!state.tokenIn || !state.tokenOut) return null;
    if (exactOutMode()) return parseAmount($("amountOut").value, state.tokenOut.decimals);
    return parseAmount($("amountIn").value, state.tokenIn.decimals);
  }

  function maxInWithSlippage(amountIn, bps) {
    return (amountIn * (10000n + bps) + 9999n) / 10000n;
  }

  function currentAggregatorBinding(amountIn, bps) {
    return quoteBinding({
      chainId: V3_CONFIG.chainId,
      sender: state.user || "",
      tokenIn: kyberTokenAddress(state.tokenIn),
      tokenOut: kyberTokenAddress(state.tokenOut),
      amountIn: amountIn,
      slippageBps: bps
    });
  }

  async function computeAggregatorTrade(amountIn, bps, fallback) {
    if (!aggregatorOn()) throw new Error("KyberSwap Aggregator is not enabled on this network.");
    if (exactOutMode()) throw new Error("External Aggregator (KyberSwap) supports exact input only.");
    const quote = await fetchRoute({
      chainId: V3_CONFIG.chainId,
      sender: state.user || "",
      tokenIn: kyberTokenAddress(state.tokenIn),
      tokenOut: kyberTokenAddress(state.tokenOut),
      tokenInMeta: state.tokenIn,
      tokenOutMeta: state.tokenOut,
      amountIn: amountIn,
      slippageBps: bps,
      feeBps: feeBpsForPair(V3_CONFIG.chainId, state.tokenIn, state.tokenOut)
    });
    const limit = aggregatorApplySlippage(quote.amountOut, bps);
    if (limit == null || limit <= 0n) throw new Error("Aggregator minimum received is invalid.");
    return {
      wrap: false,
      aggregator: true,
      fallback: !!fallback,
      exactOut: false,
      amountIn: quote.amountIn,
      amountOut: quote.amountOut,
      limit,
      impactPpm: null,
      route: null,
      bps,
      feeBps: quote.feeBps,
      feeAmount: quote.feeAmount != null ? quote.feeAmount : feeAmountFromInput(quote.amountIn, quote.feeBps),
      feeRecipient: FEE_RECIPIENT,
      routerAddress: quote.routerAddress,
      routeSummary: quote.routeSummary,
      quotedAt: quote.quotedAt,
      binding: quote.binding
    };
  }

  // Quotes the current form. Returns a trade with the slippage limit, or throws.
  async function computeTrade() {
    const exactOut = exactOutMode();
    const amount = typedAmount();
    if (amount == null || amount === 0n) throw new Error("Enter an amount.");
    const bps = readSlippageBps();
    if (isWrap()) {
      return { wrap: true, exactOut, amountIn: amount, amountOut: amount, limit: amount, impactPpm: 0n, route: null, bps };
    }
    if (aggregatorOn() && state.routeSource === "kyber") {
      return computeAggregatorTrade(amount, bps, false);
    }
    const inAddr = routeAddress(state.tokenIn);
    const outAddr = routeAddress(state.tokenOut);
    try {
      const route = await findRoute(inAddr, outAddr, amount, exactOut, state.feeAuto ? null : state.fee);
      return {
        wrap: false,
        exactOut,
        amountIn: route.amountIn,
        amountOut: route.amountOut,
        limit: exactOut ? maxInWithSlippage(route.amountIn, bps) : applySlippage(route.amountOut, bps),
        impactPpm: routeImpactPpm(route),
        route,
        bps
      };
    } catch (error) {
      const canFallback = aggregatorOn() && !exactOut && state.feeAuto && state.routeSource !== "kyber";
      if (!canFallback) throw error;
      try {
        return await computeAggregatorTrade(amount, bps, true);
      } catch (fallbackError) {
        throw error;
      }
    }
  }

  // Amount the wallet must hold / approve for this trade.
  function tradeSpend(trade) {
    return trade.exactOut && !trade.wrap ? trade.limit : trade.amountIn;
  }

  function limitText(trade) {
    const token = trade.exactOut ? state.tokenIn : state.tokenOut;
    return fmtAmount(trade.limit, token.decimals, 6) + " " + displaySymbol(token);
  }

  function applyTradeView(trade) {
    state.trade = trade;
    state.quotedIn = trade.amountIn;
    state.quotedOut = trade.amountOut;
    state.impactPpm = trade.impactPpm;
    state.quotedAt = Date.now();
    if (trade.route) {
      state.fee = trade.route.fee;
      state.swapPool = trade.route.hops.length === 1 ? trade.route.pool : null;
    }
    state.lastQuote = { amountIn: trade.amountIn, amountOut: trade.amountOut, tokenIn: state.tokenIn, tokenOut: state.tokenOut, quote: trade.route };
    if (trade.exactOut) setAmountField("amountIn", state.tokenIn, trade.amountIn);
    else setAmountOut(trade.amountOut);
    renderSwapUsd(trade.amountIn, trade.amountOut);
    syncExactTags();
    $("minReceivedDisplay").textContent = limitText(trade);
    renderRate();
    renderImpact();
    if (trade.aggregator) {
      state.swapPool = null;
      renderAggregatorRoute(trade);
      renderAggregatorDetails(trade);
      fillTvl($("tvlDisplay"), $("tvlRow"), null);
      state.swapStatsPool = null;
      renderPairStats();
    } else {
      renderRoute(trade.wrap ? {} : trade.route);
      renderAggregatorDetails(null);
      refreshSwapTvl(state.swapPool);
    }
    renderFees();
    if (trade.route && trade.route.hops.length > 1) {
      $("feeChosen").textContent = "Auto · " + routeFees(trade.route).map(feeLabel).join(" + ");
    }
    if (trade.aggregator) $("feeChosen").textContent = "External aggregator";
    paintRouteSource();
    renderBanners();
  }



  async function runQuote(opts) {
    const silent = !!(opts && opts.silent);
    const seq = ++state.quoteSeq;
    if (!silent) resetQuoteView();
    state.quoting = false;
    if (!contractsReady() || !state.rpc || !state.tokenIn || !state.tokenOut || (state.fee == null && !(aggregatorOn() && state.routeSource === "kyber"))) {
      renderFees();
      syncButtons();
      return;
    }
    if (sameToken(state.tokenIn, state.tokenOut)) {
      setStatus("swapStatus", "Choose two different tokens.");
      renderFees();
      syncButtons();
      return;
    }
    const amount = typedAmount();
    if (exactOutMode()) setUsd($("usdOut"), state.tokenOut, amount);
    else setUsd($("usdIn"), state.tokenIn, amount);
    if (amount == null) {
      setStatus("swapStatus", "Enter a valid amount.");
      syncButtons();
      return;
    }
    if (amount === 0n) {
      setStatus("swapStatus", "");
      refreshSwapTvl(null);
      renderFees();
      syncButtons();
      return;
    }
    if (!silent) {
      state.quoting = true;
      syncButtons();
    }
    $("quoteClock").classList.add("is-loading");
    try {
      const trade = await computeTrade();
      if (seq !== state.quoteSeq) return;
      state.quoting = false;
      applyTradeView(trade);
      state.needsApproval = false;
      const spend = tradeSpend(trade);
      if (state.user && !trade.wrap && !state.tokenIn.native && trade.amountOut > 0n) {
        try {
          const erc20 = new ethers.Contract(state.tokenIn.address, ERC20_ABI, state.rpc);
          const spender = trade.aggregator ? META_AGGREGATION_ROUTER_V2 : V3_CONFIG.SwapRouter;
          const current = await erc20.allowance(state.user, spender);
          if (seq !== state.quoteSeq) return;
          state.needsApproval = current < spend;
        } catch (error) {
          state.needsApproval = false;
        }
      }
      setStatus("swapStatus", trade.amountOut === 0n ? "The quote is zero." : "");
    } catch (error) {
      if (seq !== state.quoteSeq) return;
      if (silent) resetQuoteView();
      state.quoting = false;
      state.quoteError = explain(error);
      fillTvl($("tvlDisplay"), $("tvlRow"), null);
      state.swapStatsPool = null;
      renderPairStats();
      renderFees();
      setStatus("swapStatus", explain(error));
    } finally {
      if (seq === state.quoteSeq) $("quoteClock").classList.remove("is-loading");
    }
    syncButtons();
  }

  // Quotes refresh every QUOTE_REFRESH_MS while the swap tab is visible and nothing else is going on.
  function quoteTicker() {
    const clock = $("quoteClock");
    const active = !!state.trade && !state.trade.wrap && !$("panelSwap").hidden;
    clock.hidden = !active;
    if (!active) return;
    const left = Math.max(0, QUOTE_REFRESH_MS - (Date.now() - state.quotedAt));
    clock.style.setProperty("--p", String(Math.round((1 - left / QUOTE_REFRESH_MS) * 100)));
    const blocked = state.busy || state.quoting || document.hidden || document.querySelector(".modal-overlay.open");
    if (left === 0 && !blocked) runQuote({ silent: true });
  }

  // Updates every slippage display and returns the active value, e.g. "0.5%".
  function slippageLabel() {
    const msg = $("slippageMsg");
    let text = String(V3_CONFIG.defaultSlippagePercent) + "%";
    try {
      const bps = readSlippageBps();
      text = (Number(bps) / 100) + "%";
      const pill = (state.slipAuto ? "Auto · " : "") + text + " slippage";
      $("slippageDisplay").textContent = state.slipAuto ? "Auto (" + text + ")" : text;
      $("slippageSmall").textContent = pill;
      $("mintSlipPill").textContent = pill;
      $("slipDetail").textContent = text;
      msg.className = "v3-note";
      if (bps < 5n) {
        msg.className = "v3-note v3-warn";
        msg.textContent = "Very low slippage. Your transaction may fail.";
      } else if (bps > 100n) {
        msg.className = "v3-note v3-warn";
        msg.textContent = "High slippage. Your trade may be front-run and filled at a worse price.";
      } else {
        msg.textContent = "";
      }
    } catch (error) {
      msg.className = "v3-note v3-bad";
      msg.textContent = error.message;
    }
    document.querySelectorAll("[data-slip]").forEach((button) => {
      const v = button.getAttribute("data-slip");
      const on = v === "auto" ? !!state.slipAuto : (!state.slipAuto && Number(v) === Number($("slippageInput").value));
      button.setAttribute("aria-pressed", String(on));
    });
    return text;
  }

  function openSettings() {
    $("settingsModal").classList.add("open");
  }

  function closeSettings() {
    $("settingsModal").classList.remove("open");
    try {
      readSlippageBps();
    } catch (error) {
      state.slipAuto = true;
      $("slippageInput").value = String(V3_CONFIG.defaultSlippagePercent);
    }
    saveSettings();
    slippageLabel();
    scheduleQuote();
    scheduleMintPreview();
  }

  function swapButtonState() {
    if (!state.tokenIn || !state.tokenOut) return { label: "Select a token", enabled: false };
    if (sameToken(state.tokenIn, state.tokenOut)) return { label: "Select two different tokens", enabled: false };
    const amount = typedAmount();
    if (amount == null) return { label: "Enter a valid amount", enabled: false };
    if (amount === 0n) return { label: "Enter an amount", enabled: false };
    const quotedSpend = exactOutMode() ? state.quotedIn : amount;
    // Exact output must cover the slippage maximum, not only the quoted input.
    const spendNow = state.tokenIn.native && !isWrap() && exactOutMode() && state.trade && state.trade.exactOut && !state.trade.wrap
      ? tradeSpend(state.trade)
      : quotedSpend;
    if (state.tokenIn.native && !isWrap()) {
      if (spendNow != null && nativeBalanceShort(state.balances.in, spendNow)) {
        return { label: "Insufficient " + state.tokenIn.symbol + " balance", enabled: false };
      }
    } else if (state.balances.in != null && spendNow != null && spendNow > state.balances.in) {
      return { label: "Insufficient " + state.tokenIn.symbol + " balance", enabled: false };
    }
    if (state.fee == null && !isWrap() && !(aggregatorOn() && state.routeSource === "kyber")) {
      return { label: "No enabled fee tier", enabled: false };
    }
    if (state.quoting) return { label: "Fetching best price…", enabled: false };
    if (state.quoteError) {
      return {
        label: /Insufficient liquidity/i.test(state.quoteError) ? "Insufficient liquidity" : "No route for this pair",
        enabled: false
      };
    }
    if (state.quotedOut == null) return { label: "Fetching best price…", enabled: false };
    if (state.quotedOut === 0n) return { label: "Insufficient liquidity", enabled: false };
    if (isWrap()) return { label: state.tokenIn.native ? "Wrap " + CHAIN.native.symbol : "Unwrap " + CHAIN.wrapped.symbol, enabled: true };
    if (state.needsApproval) return { label: "Approve " + state.tokenIn.symbol + " (exact) & swap", enabled: true };
    if (state.impactPpm != null && state.impactPpm >= IMPACT_DANGER_PPM) return { label: "Swap anyway", enabled: true };
    return { label: "Review swap", enabled: true };
  }

  function syncButtons() {
    const swapBtn = $("btnSwapAction");
    const mintBtn = $("btnMint");
    if (!allAddressesConfigured()) {
      swapBtn.disabled = true;
      mintBtn.disabled = true;
      swapBtn.textContent = "Unavailable";
      mintBtn.textContent = "Unavailable";
      return;
    }
    if (!contractsReady()) {
      swapBtn.disabled = true;
      mintBtn.disabled = true;
      const label = state.verifyingContracts ? "Verifying contracts…" : "Contracts not ready";
      swapBtn.textContent = label;
      mintBtn.textContent = label;
      return;
    }
    if (!state.user) {
      swapBtn.disabled = false;
      mintBtn.disabled = false;
      swapBtn.textContent = "Connect wallet";
      mintBtn.textContent = "Connect wallet";
      return;
    }
    if (state.chainId !== V3_CONFIG.chainId) {
      swapBtn.disabled = false;
      mintBtn.disabled = false;
      swapBtn.textContent = "Switch to " + CHAIN.name;
      mintBtn.textContent = "Switch to " + CHAIN.name;
      return;
    }
    const swap = swapButtonState();
    swapBtn.disabled = state.busy || !swap.enabled;
    swapBtn.textContent = state.busy ? "Waiting for wallet…" : swap.label;
    mintBtn.disabled = state.busy || state.mintFee == null;
    mintBtn.textContent = state.mintIsNewPool ? "Create pool & add liquidity" : "Add liquidity";
  }

  function closeReview(accepted) {
    $("reviewModal").classList.remove("open");
    clearInterval(state.reviewTimer);
    state.reviewTimer = 0;
    if (state.reviewWait) {
      const resolve = state.reviewWait;
      state.reviewWait = null;
      resolve(accepted ? state.reviewTrade : null);
    }
  }

  function paintReview(trade, needsApproval) {
    const tIn = state.tokenIn;
    const tOut = state.tokenOut;
    const danger = trade.impactPpm != null && trade.impactPpm >= IMPACT_DANGER_PPM;
    $("revInAmt").textContent = fmtAmount(trade.amountIn, tIn.decimals, 8);
    $("revInSym").textContent = " " + tIn.symbol;
    $("revOutAmt").textContent = fmtAmount(trade.amountOut, tOut.decimals, 8);
    $("revOutSym").textContent = " " + tOut.symbol;
    setUsd($("revInUsd"), tIn, trade.amountIn);
    setUsd($("revOutUsd"), tOut, trade.amountOut);
    $("revRate").textContent = rateText({ amountIn: trade.amountIn, amountOut: trade.amountOut, tokenIn: tIn, tokenOut: tOut }, state.rateFlip) || "—";
    const impact = $("revImpact");
    impact.textContent = formatPpm(trade.impactPpm);
    impact.className = trade.impactPpm == null ? "" : (danger ? "v3-impact-bad" : (trade.impactPpm >= IMPACT_WARN_PPM ? "v3-impact-warn" : "v3-impact-ok"));
    const limitToken = trade.exactOut ? tIn : tOut;
    $("revMinLabel").textContent = trade.exactOut ? "Maximum sent" : "Minimum received";
    $("revMin").textContent = limitText(trade) + usdSuffix(valueUsd(limitToken, trade.limit));
    if (trade.aggregator) {
      $("revFee").textContent = "Included in the KyberSwap Aggregator quote";
      $("revRoute").textContent = tIn.symbol + " → " + tOut.symbol + " · KyberSwap Aggregator";
      setHidden("revAggSourceRow", false);
      setHidden("revAggFeeRow", false);
      setHidden("revAggRecipientRow", false);
      setHidden("revAggRouterRow", false);
      setText("revAggSource", "KyberSwap Aggregator");
      setText("revAggFee", aggregatorFeeText(trade));
      setText("revAggRecipient", FEE_RECIPIENT);
      fillRouterLink($("revAggRouter"), trade.routerAddress || META_AGGREGATION_ROUTER_V2);
    } else {
      $("revFee").textContent = routeFees(trade.route).map(feeLabel).join(" + ") + " pool fee" + (trade.route.hops.length > 1 ? "s" : "") + " (included in the quote)";
      $("revRoute").textContent = "";
      $("revRoute").appendChild(routeNodes(trade.route));
      setHidden("revAggSourceRow", true);
      setHidden("revAggFeeRow", true);
      setHidden("revAggRecipientRow", true);
      setHidden("revAggRouterRow", true);
    }
    $("revSlip").textContent = slippageLabel() + " · " + deadlineLabel();
    const warn = $("revWarn");
    warn.hidden = !danger;
    warn.textContent = danger
      ? "Price impact is " + formatPpm(trade.impactPpm) + ". This pool has little liquidity for this size. You will receive much less than the pool price."
      : "";
    $("revAckRow").hidden = !danger;
    const note = $("revApproveNote");
    note.hidden = !needsApproval;
    note.textContent = needsApproval
      ? (trade.aggregator
        ? "Step 1: approve exactly " + trimUnits(tradeSpend(trade), tIn.decimals) + " " + tIn.symbol + " for the KyberSwap Aggregator router (not unlimited). Step 2: swap."
        : "Step 1: approve exactly " + trimUnits(tradeSpend(trade), tIn.decimals) + " " + tIn.symbol + " for the SoneVibe DEX V3 router (not unlimited). Step 2: swap.")
      : "";
    return danger;
  }

  function syncReviewConfirm() {
    const confirm = $("reviewConfirm");
    const danger = state.reviewDanger;
    confirm.textContent = state.reviewNeedsApproval ? "Approve & swap" : (danger ? "Swap anyway" : "Confirm swap");
    confirm.classList.toggle("is-danger", danger);
    confirm.disabled = !!state.reviewPending || (danger && !$("revAck").checked);
  }

  // Shows every number the swap will use and keeps re-quoting while open. If the quote changes,
  // Confirm stays disabled until the user accepts the new price. Resolves the accepted trade or null.
  function askReview(info) {
    state.reviewTrade = info.trade;
    state.reviewPending = null;
    state.reviewNeedsApproval = info.needsApproval;
    state.reviewDanger = paintReview(info.trade, info.needsApproval);
    $("revAck").checked = false;
    $("revUpdated").hidden = true;
    $("revAck").onchange = syncReviewConfirm;
    $("revAccept").onclick = () => {
      if (!state.reviewPending) return;
      state.reviewTrade = state.reviewPending;
      state.reviewPending = null;
      $("revUpdated").hidden = true;
      state.reviewDanger = paintReview(state.reviewTrade, state.reviewNeedsApproval);
      if (state.reviewDanger) $("revAck").checked = false;
      applyTradeView(state.reviewTrade);
      syncReviewConfirm();
      $("reviewConfirm").focus();
    };
    syncReviewConfirm();
    $("revGas").textContent = info.needsApproval ? "Shown in your wallet (approval first)" : "Estimating…";
    $("reviewModal").classList.add("open");
    if (!info.needsApproval && info.estimate) {
      const seq = String(Date.now());
      $("revGas").dataset.seq = seq;
      info.estimate(info.trade).then((text) => {
        if ($("revGas").dataset.seq === seq) $("revGas").textContent = text;
      });
    }
    let checking = false;
    clearInterval(state.reviewTimer);
    state.reviewTimer = setInterval(async () => {
      if (checking || !state.reviewWait || document.hidden) return;
      checking = true;
      try {
        const next = await computeTrade();
        const base = state.reviewPending || state.reviewTrade;
        const routeChanged = !!(next.aggregator || base.aggregator)
          ? (!!next.aggregator !== !!base.aggregator || String(next.routerAddress || "") !== String(base.routerAddress || ""))
          : (routeFees(next.route).join() !== routeFees(base.route).join() || next.route.hops.length !== base.route.hops.length);
        const changed = next.amountIn !== base.amountIn || next.amountOut !== base.amountOut || routeChanged;
        if (state.reviewWait && changed) {
          state.reviewPending = next;
          const token = next.exactOut ? state.tokenIn : state.tokenOut;
          const amount = next.exactOut ? next.amountIn : next.amountOut;
          $("revUpdatedText").textContent = "Price updated: " + (next.exactOut ? "you pay " : "you receive ") + fmtAmount(amount, token.decimals, 6) + " " + displaySymbol(token) + ".";
          $("revUpdated").hidden = false;
          syncReviewConfirm();
        }
      } catch (error) {
        // Keep the shown quote; the router still enforces the limit on-chain.
      } finally {
        checking = false;
      }
    }, QUOTE_REFRESH_MS);
    return new Promise((resolve) => { state.reviewWait = resolve; });
  }

  async function estimateNetworkFee(send) {
    try {
      const [gas, feeData] = await withTimeout(
        Promise.all([send(), state.rpc.getFeeData()]),
        RPC_TIMEOUT_MS,
        "Gas estimate timed out."
      );
      const price = feeData.gasPrice || feeData.maxFeePerGas;
      if (!price) return "Shown in your wallet";
      const wei = BigInt(gas) * BigInt(price);
      const usd = valueUsd(NATIVE, wei);
      return "≈ " + fmtAmount(wei, 18, 4) + " " + CHAIN.native.symbol + usdSuffix(usd);
    } catch (error) {
      return "Shown in your wallet";
    }
  }

  async function askApproval(symbol, amountText, spender, extra) {
    $("approveToken").textContent = symbol;
    $("approveAmount").textContent = amountText;
    $("approveSpender").textContent = spender;
    $("approveExtra").textContent = extra || "";
    $("approveModal").classList.add("open");
    return new Promise((resolve) => { state.approveWait = resolve; });
  }

  function closeApproval(accepted) {
    $("approveModal").classList.remove("open");
    if (state.approveWait) {
      const resolve = state.approveWait;
      state.approveWait = null;
      resolve(accepted);
    }
  }

  // True when approve(spender, amount) would fail from the current allowance, so it must be
  // set to 0 first (USDT-style tokens). Most tokens accept a direct change: one prompt, not two.
  // Empty return data is success: some tokens, including mainnet USDT, return nothing.
  async function approveNeedsReset(token, spender, amount) {
    try {
      const iface = new ethers.Interface(ERC20_ABI);
      const out = await withTimeout(
        state.rpc.call({ from: state.user, to: token.address, data: iface.encodeFunctionData("approve", [spender, amount]) }),
        RPC_TIMEOUT_MS,
        "Approval check timed out."
      );
      if (!out || out === "0x") return false;
      try {
        const decoded = iface.decodeFunctionResult("approve", out);
        if (decoded.length) return !decoded[0];
      } catch (error) {
        // A 32-byte word is still treated as a bool when present.
      }
      if (/^0x0{64}$/i.test(out)) return true;
      return false;
    } catch (error) {
      return true;
    }
  }

  // opts.preconfirmed: the caller already showed the exact amount and spender (skip the modal).
  // opts.onPending: called once the approval is broadcast.
  // Every ERC-20 is checked here.
  // transferFrom of the caller's own balance is never assumed to work without an exact allowance.
  async function ensureAllowance(token, amount, spender, statusId, opts) {
    const options = opts || {};
    const status = statusId || "swapStatus";
    if (!token || token.native || amount === 0n) return true;
    if (!token.address || !allowedSpender(spender)) throw new Error("Unexpected spender.");
    await ensureChain();
    const reader = new ethers.Contract(token.address, ERC20_ABI, state.rpc);
    const current = await withTimeout(reader.allowance(state.user, spender), RPC_TIMEOUT_MS, "Allowance check timed out.");
    if (current >= amount) return true;
    const needsReset = current > 0n && await approveNeedsReset(token, spender, amount);
    if (!options.preconfirmed) {
      const accepted = await askApproval(
        token.symbol,
        trimUnits(amount, token.decimals) + " " + token.symbol,
        ethers.getAddress(spender),
        needsReset
          ? "This token only accepts a new allowance from 0. It will be set to 0, then to this exact amount (two wallet prompts)."
          : "The wallet will ask you to approve this exact amount. It is not an unlimited approval."
      );
      if (!accepted) return false;
    }
    await ensureChain();
    if (!state.signer) throw new Error("Wallet disconnected. Reconnect and submit again.");
    const erc20 = new ethers.Contract(token.address, ERC20_ABI, state.signer);
    if (needsReset) {
      setStatus(status, "Approving " + token.symbol + " (reset to 0) — waiting for signature…");
      const resetTx = await erc20.approve(spender, 0);
      setStatus(status, "Approving " + token.symbol + " (reset to 0) — pending…", resetTx.hash);
      await withTimeout(resetTx.wait(), TX_WAIT_TIMEOUT_MS, "Approval reset confirmation timed out. Check " + CHAIN.explorerName + ".");
    }
    setStatus(status, "Approving " + token.symbol + " — waiting for signature…");
    const tx = await erc20.approve(spender, amount);
    if (options.onPending) options.onPending(tx.hash);
    setStatus(status, "Approving " + token.symbol + " — pending…", tx.hash);
    await withTimeout(tx.wait(), TX_WAIT_TIMEOUT_MS, "Approval confirmation timed out. Check " + CHAIN.explorerName + ".");
    setStatus(status, token.symbol + " approval confirmed.", tx.hash);
    return true;
  }

  // Router calls for a trade. Native output goes to the router, then unwrapWETH9 to the user.
  // Native input is sent as msg.value (plus the network's buffer); refundETH returns what the swap does not spend.
  function buildSwapCalls(trade, user, dl) {
    if (trade && trade.aggregator) throw new Error("Aggregator swaps are built by KyberSwap, not the V3 router.");
    const iface = new ethers.Interface(ROUTER_ABI);
    const nativeIn = !!state.tokenIn.native;
    const nativeOut = !!state.tokenOut.native;
    const recipient = nativeOut ? V3_CONFIG.SwapRouter : user;
    const route = trade.route;
    const hops = route.hops;
    const calls = [];
    if (hops.length === 1) {
      const h = hops[0];
      calls.push(trade.exactOut
        ? iface.encodeFunctionData("exactOutputSingle", [[h.tokenIn, h.tokenOut, h.fee, recipient, dl, trade.amountOut, trade.limit, 0]])
        : iface.encodeFunctionData("exactInputSingle", [[h.tokenIn, h.tokenOut, h.fee, recipient, dl, trade.amountIn, trade.limit, 0]]));
    } else {
      const tokens = routeTokens(route);
      const fees = routeFees(route);
      calls.push(trade.exactOut
        ? iface.encodeFunctionData("exactOutput", [[encodePath(tokens.slice().reverse(), fees.slice().reverse()), recipient, dl, trade.amountOut, trade.limit]])
        : iface.encodeFunctionData("exactInput", [[encodePath(tokens, fees), recipient, dl, trade.amountIn, trade.limit]]));
    }
    if (nativeOut) calls.push(iface.encodeFunctionData("unwrapWETH9", [trade.exactOut ? trade.amountOut : trade.limit, user]));
    const value = nativeIn ? nativeMsgValue(tradeSpend(trade)) : 0n;
    if (value > 0n) calls.push(iface.encodeFunctionData("refundETH", []));
    assertNativeBundle(calls, value, iface);
    return { calls, value };
  }

  function tradeTitle(trade) {
    return (trade.wrap ? (state.tokenIn.native ? "Wrap " : "Unwrap ") : "Swap ")
      + shortUnits(trade.amountIn, state.tokenIn.decimals) + " " + state.tokenIn.symbol
      + " → " + shortUnits(trade.amountOut, state.tokenOut.decimals) + " " + state.tokenOut.symbol;
  }

  function aggregatorDeadline() {
    return Math.floor(Date.now() / 1000) + V3_CONFIG.deadlineSeconds;
  }

  async function executeAggregatorSwap(fresh) {
    if (!fresh || !fresh.aggregator) throw new Error("Aggregator quote is missing.");
    await ensureChain();
    if (Number(state.chainId) !== Number(V3_CONFIG.chainId)) {
      throw new Error("Wallet network does not match this page. Switch networks and try again.");
    }
    const spender = assertAllowlistedRouter(V3_CONFIG.chainId, fresh.routerAddress || META_AGGREGATION_ROUTER_V2, "Approval spender");
    let needsApproval = false;
    if (!state.tokenIn.native) {
      const reader = new ethers.Contract(state.tokenIn.address, ERC20_ABI, state.rpc);
      const current = await withTimeout(reader.allowance(state.user, spender), RPC_TIMEOUT_MS, "Allowance check timed out.");
      needsApproval = current < tradeSpend(fresh);
    }
    const trade = await askReview({
      trade: fresh,
      needsApproval,
      estimate: (t) => estimateNetworkFee(async () => {
        const built = await buildRoute(aggregatorBuildRequest(t));
        return state.rpc.estimateGas({ from: state.user, to: built.routerAddress, data: built.data, value: built.value });
      })
    });
    if (!trade) {
      setStatus("swapStatus", "Swap cancelled.");
      return;
    }
    if (quoteIsStale(trade.quotedAt)) {
      const refreshed = await computeTrade();
      applyTradeView(refreshed);
      setStatus("swapStatus", "The aggregator quote expired after 45 seconds and was refreshed. Review the new quote, then submit again.");
      return;
    }
    assertQuoteBinding(trade, currentAggregatorBinding(trade.amountIn, trade.bps));
    if (!state.tokenIn.native) {
      assertExactApprovalAmount(tradeSpend(trade));
      const allowed = await ensureAllowance(state.tokenIn, tradeSpend(trade), spender, "swapStatus");
      if (!allowed) {
        setStatus("swapStatus", "Approval cancelled.");
        return;
      }
    }
    await ensureChain();
    const latest = await computeTrade();
    if (!latest.aggregator || !bindingsEqual(latest.binding, trade.binding)) {
      applyTradeView(latest);
      setStatus("swapStatus", "The quote changed. Review the new quote, then submit again.");
      return;
    }
    if (latest.amountOut < trade.limit) {
      applyTradeView(latest);
      setStatus("swapStatus", "The price moved beyond your slippage. Review the new quote, then submit again.");
      return;
    }
    if (quoteIsStale(latest.quotedAt)) {
      applyTradeView(latest);
      setStatus("swapStatus", "The aggregator quote expired after 45 seconds and was refreshed. Review the new quote, then submit again.");
      return;
    }
    let built;
    try {
      built = await buildRoute(aggregatorBuildRequest(latest, trade.limit));
    } catch (error) {
      if (isAggregatorMinReturnError(error)) {
        const refreshed = await computeTrade();
        applyTradeView(refreshed);
        setStatus("swapStatus", "The aggregator output fell below your minimum received. Review the new quote, then submit again.");
        return;
      }
      throw error;
    }
    assertAllowlistedRouter(V3_CONFIG.chainId, built.routerAddress, "Transaction target");
    if (!state.signer) throw new Error("Wallet disconnected. Reconnect and submit again.");
    state.txTitle = tradeTitle(trade);
    setStatus("swapStatus", "Waiting for signature…");
    const tx = await state.signer.sendTransaction({
      to: built.routerAddress,
      data: built.data,
      value: built.value
    });
    setStatus("swapStatus", "Pending…", tx.hash);
    const receipt = await withTimeout(tx.wait(), TX_WAIT_TIMEOUT_MS, "Swap confirmation timed out. Check " + CHAIN.explorerName + ".");
    if (receipt && receipt.status === 0) throw new Error("The swap reverted on-chain.");
    setStatus("swapStatus", "Confirmed.", tx.hash);
    $("amountIn").value = "";
    $("amountOut").value = "";
    await refreshBalances();
    scheduleQuote();
  }

  async function onSwapClick() {
    if (state.busy) return;
    if (!contractsReady()) return;
    if (!state.user) { openWallet(); return; }
    if (state.chainId !== V3_CONFIG.chainId) {
      try { await switchChain(); } catch (error) { setStatus("swapStatus", "Failed: " + explain(error)); }
      return;
    }
    state.busy = true;
    syncButtons();
    try {
      await ensureChain();
      if (sameToken(state.tokenIn, state.tokenOut)) throw new Error("Choose two different tokens.");
      // Fresh quote right before the review.
      const fresh = await computeTrade();
      if (fresh.amountOut === 0n || fresh.amountIn === 0n) throw new Error("The quote is zero.");
      applyTradeView(fresh);
      if (state.balances.in != null && fresh.amountIn > state.balances.in) throw new Error("Amount is larger than your balance.");
      if (fresh.wrap) {
        const weth = new ethers.Contract(V3_CONFIG.WETH9, WETH_ABI, state.signer);
        state.txTitle = tradeTitle(fresh);
        setStatus("swapStatus", "Waiting for signature…");
        const tx = state.tokenIn.native
          ? await wrapNative(weth, fresh.amountIn)
          : await unwrapNative(weth, fresh.amountIn);
        setStatus("swapStatus", "Pending…", tx.hash);
        await withTimeout(tx.wait(), TX_WAIT_TIMEOUT_MS, "Transaction confirmation timed out. Check " + CHAIN.explorerName + ".");
        setStatus("swapStatus", "Confirmed.", tx.hash);
        $("amountIn").value = "";
        $("amountOut").value = "";
        await refreshBalances();
        scheduleQuote();
        return;
      }
      if (state.tokenIn.native && nativeBalanceShort(state.balances.in, tradeSpend(fresh))) {
        throw new Error("Your " + CHAIN.native.symbol + " balance does not cover "
          + (NATIVE_VALUE_BUFFER > 0n ? "this amount, the 1 gwei refund buffer, and gas." : "the maximum input with slippage.")
          + " Lower the amount or the slippage.");
      }
      if (fresh.aggregator) {
        await executeAggregatorSwap(fresh);
        return;
      }
      const router = new ethers.Contract(V3_CONFIG.SwapRouter, ROUTER_ABI, state.signer);
      let needsApproval = false;
      if (!state.tokenIn.native) {
        const reader = new ethers.Contract(state.tokenIn.address, ERC20_ABI, state.rpc);
        const current = await withTimeout(reader.allowance(state.user, V3_CONFIG.SwapRouter), RPC_TIMEOUT_MS, "Allowance check timed out.");
        needsApproval = current < tradeSpend(fresh);
      }
      const trade = await askReview({
        trade: fresh,
        needsApproval,
        estimate: (t) => estimateNetworkFee(() => {
          const built = buildSwapCalls(t, state.user, deadline());
          return router.multicall.estimateGas(built.calls, { value: built.value });
        })
      });
      if (!trade) {
        setStatus("swapStatus", "Swap cancelled.");
        return;
      }
      const allowed = await ensureAllowance(state.tokenIn, tradeSpend(trade), V3_CONFIG.SwapRouter, "swapStatus");
      if (!allowed) {
        setStatus("swapStatus", "Approval cancelled.");
        return;
      }
      await ensureChain();
      // Last check against the accepted limit; the router enforces it again on-chain.
      const latest = await computeTrade();
      const moved = trade.exactOut ? latest.amountIn > trade.limit : latest.amountOut < trade.limit;
      if (moved) {
        applyTradeView(latest);
        setStatus("swapStatus", "The price moved beyond your slippage. Review the new quote, then submit again.");
        return;
      }
      const built = buildSwapCalls(trade, state.user, deadline());
      state.txTitle = tradeTitle(trade);
      setStatus("swapStatus", "Waiting for signature…");
      const tx = await router.multicall(built.calls, { value: built.value });
      setStatus("swapStatus", "Pending…", tx.hash);
      const receipt = await withTimeout(tx.wait(), TX_WAIT_TIMEOUT_MS, "Swap confirmation timed out. Check " + CHAIN.explorerName + ".");
      if (receipt && receipt.status === 0) throw new Error("The swap reverted on-chain.");
      setStatus("swapStatus", "Confirmed.", tx.hash);
      $("amountIn").value = "";
      $("amountOut").value = "";
      await refreshBalances();
      scheduleQuote();
    } catch (error) {
      setStatus("swapStatus", "Failed: " + explainFor(error, [state.tokenIn, state.tokenOut]));
    } finally {
      state.busy = false;
      state.txTitle = "";
      syncButtons();
    }
  }

  let mintTimer = 0;
  function scheduleMintPreview() {
    clearTimeout(mintTimer);
    mintTimer = setTimeout(runMintPreview, 300);
  }

  function syncRangePresets() {
    document.querySelectorAll("#rangePresetRow [data-range]").forEach((btn) => {
      const mode = btn.getAttribute("data-range");
      btn.setAttribute("aria-pressed", state.rangePreset === mode ? "true" : "false");
    });
  }

  function mintPair() {
    return alignedPair(state.mintA, state.mintB);
  }

  function mintSpacing() {
    return state.mintFee != null ? state.spacing[state.mintFee] || null : null;
  }

  // Price used for the new-position math: live slot0, or the starting price for a new pool.
  function mintSqrtPrice(pair) {
    if (!pair) return null;
    if (state.mintPool && state.mintPool.sqrtPrice > 0n) return state.mintPool.sqrtPrice;
    if (!state.mintIsNewPool) return null;
    try {
      const sqrt = sqrtPriceFromHuman($("initPrice").value, pair.meta0.decimals, pair.meta1.decimals, state.mintInvert);
      if (sqrt < MIN_SQRT_RATIO || sqrt >= MAX_SQRT_RATIO) return null;
      return sqrt;
    } catch (error) {
      return null;
    }
  }

  function setFullRange() {
    const spacing = mintSpacing();
    if (!spacing) {
      state.range = null;
      return;
    }
    const bounds = usableTicks(spacing);
    state.range = { lower: bounds.min, upper: bounds.max };
  }

  function isFullRange() {
    const spacing = mintSpacing();
    if (!spacing || !state.range) return false;
    const bounds = usableTicks(spacing);
    return state.range.lower <= bounds.min && state.range.upper >= bounds.max;
  }

  // Presets are relative to the displayed price, so the inverted view mirrors them in tick space.
  function applyPresetTicks(mode) {
    const spacing = mintSpacing();
    if (!spacing) return false;
    if (mode === "full") {
      setFullRange();
      return true;
    }
    const sqrt = mintSqrtPrice(mintPair());
    if (!sqrt) return false;
    const center = tickFloat(sqrt);
    const pct = Number(mode) / 100;
    const down = Math.log(1 - pct) / Math.log(1.0001);
    const up = Math.log(1 + pct) / Math.log(1.0001);
    const lo = state.mintInvert ? center - up : center + down;
    const hi = state.mintInvert ? center - down : center + up;
    state.range = clampRange(alignTick(lo, spacing, false), alignTick(hi, spacing, true), spacing);
    return true;
  }

  function realignRange() {
    const spacing = mintSpacing();
    state.rangeStale = false;
    if (!spacing) {
      state.range = null;
      return;
    }
    if (state.rangePreset && state.rangePreset !== "full") {
      if (applyPresetTicks(state.rangePreset)) return;
      state.rangePreset = "full";
    }
    if (!state.range || state.rangePreset === "full") {
      state.rangePreset = "full";
      setFullRange();
      return;
    }
    state.range = clampRange(alignTick(state.range.lower, spacing, false), alignTick(state.range.upper, spacing, true), spacing);
  }

  function applyRangePreset(mode) {
    state.rangePreset = mode;
    syncRangePresets();
    if (!applyPresetTicks(mode)) {
      setStatus("mintStatus", mintPair()
        ? "Enter a starting price first to calculate a ±" + mode + "% range."
        : "Choose two different tokens first.");
      return;
    }
    setStatus("mintStatus", "");
    renderRange();
    relinkAmounts();
    scheduleMintPreview();
  }

  function displayPrice(sqrtPrice, decimals0, decimals1, invert) {
    return fmtPrice(priceFloat(sqrtPrice, decimals0, decimals1, invert));
  }

  function setPct(id, value) {
    const el = $(id);
    el.className = "v3-pct";
    if (value == null || Number.isNaN(value)) {
      el.textContent = "";
      return;
    }
    if (value === Infinity) {
      el.textContent = "+∞";
      el.classList.add("pos");
      return;
    }
    const rounded = Math.abs(value) < 0.005 ? 0 : value;
    el.textContent = (rounded > 0 ? "+" : "") + (Math.abs(rounded) >= 1000 ? Math.round(rounded).toLocaleString("en-US") : rounded.toFixed(2)) + "%";
    if (rounded < 0) el.classList.add("neg");
    if (rounded > 0) el.classList.add("pos");
  }

  // Shared range bar: values are display prices, positioned on a log scale.
  function renderRangeBar(el, view) {
    el.textContent = "";
    const make = (cls, text) => {
      const node = document.createElement("div");
      node.className = cls;
      if (text != null) node.textContent = text;
      el.appendChild(node);
      return node;
    };
    if (!view) {
      make("v3-rangebar-empty", "Select a pair and fee tier to see the range.");
      return;
    }
    make("v3-rangebar-track");
    const hasMin = Number.isFinite(view.min) && view.min > 0;
    const hasMax = Number.isFinite(view.max);
    const points = [view.cur, hasMin ? view.min : null, hasMax ? view.max : null]
      .filter((v) => v != null && Number.isFinite(v) && v > 0);
    if (!points.length) {
      make("v3-rangebar-fill full").style.cssText = "left:0;width:100%";
      return;
    }
    let lo = Math.log(Math.min.apply(null, points));
    let hi = Math.log(Math.max.apply(null, points));
    if (hi - lo < 1e-6) { lo -= 0.05; hi += 0.05; }
    const pad = (hi - lo) * 0.2;
    lo -= pad;
    hi += pad;
    const pos = (v) => Math.max(0, Math.min(100, (Math.log(v) - lo) / (hi - lo) * 100));
    const left = hasMin ? pos(view.min) : 0;
    const right = hasMax ? pos(view.max) : 100;
    const inRange = view.cur == null || ((!hasMin || view.cur >= view.min) && (!hasMax || view.cur <= view.max));
    const fill = make("v3-rangebar-fill" + (view.full ? " full" : (inRange ? "" : " out")));
    fill.style.left = left + "%";
    fill.style.width = Math.max(0.6, right - left) + "%";
    const slim = el.classList.contains("slim");
    const label = (cls, text, at) => {
      if (slim) return;
      const node = make(cls, text);
      node.style.left = at + "%";
      node.style.transform = at < 25 ? "translateX(0)" : (at > 75 ? "translateX(-100%)" : "translateX(-50%)");
    };
    if (hasMin) make("v3-rangebar-edge").style.left = left + "%";
    if (hasMax) make("v3-rangebar-edge").style.left = right + "%";
    label("v3-rangebar-label", "Min " + (hasMin ? fmtPrice(view.min) : "0"), hasMin ? left : 0);
    label("v3-rangebar-label", "Max " + (hasMax ? fmtPrice(view.max) : "∞"), hasMax ? right : 100);
    if (view.cur != null && Number.isFinite(view.cur) && view.cur > 0) {
      const at = pos(view.cur);
      make("v3-rangebar-dot").style.left = at + "%";
      label("v3-rangebar-label cur", "Current " + fmtPrice(view.cur), at);
    }
  }

  function rangeView(pair, ticks, spacing, invert, sqrtPrice) {
    const bounds = usableTicks(spacing);
    const d0 = pair.meta0.decimals;
    const d1 = pair.meta1.decimals;
    const lowAtMin = ticks.lower <= bounds.min;
    const upAtMax = ticks.upper >= bounds.max;
    // Display min comes from tickLower, or from tickUpper when the view is inverted.
    const minTick = invert ? ticks.upper : ticks.lower;
    const maxTick = invert ? ticks.lower : ticks.upper;
    const minIsZero = invert ? upAtMax : lowAtMin;
    const maxIsInf = invert ? lowAtMin : upAtMax;
    return {
      full: lowAtMin && upAtMax,
      minIsZero,
      maxIsInf,
      minText: minIsZero ? "0" : formatPriceInput(getSqrtRatioAtTick(minTick), d0, d1, invert),
      maxText: maxIsInf ? "∞" : formatPriceInput(getSqrtRatioAtTick(maxTick), d0, d1, invert),
      min: minIsZero ? 0 : priceFloat(getSqrtRatioAtTick(minTick), d0, d1, invert),
      max: maxIsInf ? Infinity : priceFloat(getSqrtRatioAtTick(maxTick), d0, d1, invert),
      cur: sqrtPrice ? priceFloat(sqrtPrice, d0, d1, invert) : null
    };
  }

  function renderRange(skipInputs) {
    const pair = mintPair();
    const spacing = mintSpacing();
    const bar = $("mintRangeBar");
    syncRangePresets();
    if (!pair || !spacing || !state.range) {
      if (!skipInputs) {
        $("priceMin").value = "";
        $("priceMax").value = "";
      }
      setPct("priceMinPct", null);
      setPct("priceMaxPct", null);
      renderRangeBar(bar, null);
      const help = $("priceHelp");
      if (help) help.textContent = "Prices snap to the nearest allowed step for this fee tier. Full range covers every price (0 to ∞).";
      return;
    }
    const view = rangeView(pair, state.range, spacing, state.mintInvert, mintSqrtPrice(pair));
    if (!skipInputs) {
      $("priceMin").value = view.minText;
      $("priceMax").value = view.maxText;
    }
    const help = $("priceHelp");
    if (help) {
      const sqrt = mintSqrtPrice(pair);
      const cur = sqrt ? getTickAtSqrtRatio(sqrt) : null;
      help.textContent = spacing === 1 && !view.full
        ? "Prices snap to tick spacing 1. Range ticks " + state.range.lower + " to " + state.range.upper
          + (cur == null ? "." : ". Current tick " + cur + ".")
        : "Prices snap to the nearest allowed step for this fee tier. Full range covers every price (0 to ∞).";
    }
    setPct("priceMinPct", view.minIsZero ? -100 : (view.cur ? (view.min / view.cur - 1) * 100 : null));
    setPct("priceMaxPct", view.maxIsInf ? Infinity : (view.cur ? (view.max / view.cur - 1) * 100 : null));
    renderRangeBar(bar, view);
  }

  function commitPriceInput(which, final) {
    const pair = mintPair();
    const spacing = mintSpacing();
    if (!pair || !spacing) return;
    if (!state.range) setFullRange();
    const bounds = usableTicks(spacing);
    const input = $(which === "min" ? "priceMin" : "priceMax");
    const text = String(input.value).trim().replace(",", ".");
    if (!text) {
      if (final) renderRange();
      return;
    }
    const inv = state.mintInvert;
    const rawSide = (which === "min") !== inv ? "lower" : "upper";
    const next = { lower: state.range.lower, upper: state.range.upper };
    const extreme = (which === "min" && /^0+(\.0*)?$/.test(text)) || (which === "max" && /^(∞|inf(inity)?)$/i.test(text));
    if (extreme) {
      next[rawSide] = rawSide === "lower" ? bounds.min : bounds.max;
    } else {
      let sqrt;
      try {
        sqrt = sqrtPriceFromHuman(text, pair.meta0.decimals, pair.meta1.decimals, inv);
      } catch (error) {
        if (final) {
          setStatus("mintStatus", explain(error));
          renderRange();
        }
        return;
      }
      if (sqrt < MIN_SQRT_RATIO) sqrt = MIN_SQRT_RATIO;
      if (sqrt >= MAX_SQRT_RATIO) sqrt = MAX_SQRT_RATIO - 1n;
      let tick = getTickAtSqrtRatio(sqrt);
      if (spacing === 1) tick = preferLabeledTick(tick, text, pair.meta0.decimals, pair.meta1.decimals, inv);
      next[rawSide] = rawSide === "lower"
        ? Math.max(bounds.min, alignTick(tick, spacing, false))
        : Math.min(bounds.max, alignTick(tick, spacing, true));
    }
    if (next.upper <= next.lower) {
      if (final) {
        setStatus("mintStatus", "Min price must be lower than max price.");
        renderRange();
      }
      return;
    }
    setStatus("mintStatus", "");
    state.range = next;
    state.rangePreset = isFullRange() ? "full" : null;
    renderRange(!final);
    relinkAmounts();
    scheduleMintPreview();
  }

  function stepPrice(which, dir) {
    const spacing = mintSpacing();
    if (!spacing || !mintPair()) return;
    if (!state.range) setFullRange();
    const inv = state.mintInvert;
    const rawSide = (which === "min") !== inv ? "lower" : "upper";
    const next = { lower: state.range.lower, upper: state.range.upper };
    next[rawSide] += (inv ? -dir : dir) * spacing;
    const bounds = usableTicks(spacing);
    if (next.lower < bounds.min || next.upper > bounds.max || next.upper <= next.lower) return;
    state.range = next;
    state.rangePreset = isFullRange() ? "full" : null;
    renderRange();
    relinkAmounts();
    scheduleMintPreview();
  }

  function setDepositNeeds(needA, needB) {
    state.mintNeeds = { A: needA, B: needB };
    [["A", needA], ["B", needB]].forEach(([side, need]) => {
      const box = $("depBox" + side);
      const input = $("mintAmount" + side);
      box.classList.toggle("v3-disabled", !need);
      input.disabled = !need;
      if (!need) input.value = "";
      box.querySelectorAll("[data-fill]").forEach((chip) => { chip.disabled = !need; });
    });
  }

  // Keeps the two deposit inputs linked to the price and range. The edited side stays fixed;
  // the other side is rounded up so the edited side limits the liquidity.
  function relinkAmounts() {
    relinkAmountsInner();
    renderMintUsd();
  }

  async function renderMintUsd() {
    const read = (side, token) => (token ? parseAmount($("mintAmount" + side).value, token.decimals) : null);
    const amountA = read("A", state.mintA);
    const amountB = read("B", state.mintB);
    const seq = state.mintUsdSeq = (state.mintUsdSeq || 0) + 1;
    const [va, vb] = await Promise.all([
      setUsd($("usdMintA"), state.mintA, amountA),
      setUsd($("usdMintB"), state.mintB, amountB)
    ]);
    if (seq !== state.mintUsdSeq) return;
    const total = $("mintUsdTotal");
    const hasA = amountA != null && amountA > 0n;
    const hasB = amountB != null && amountB > 0n;
    if (!hasA && !hasB) {
      total.textContent = "—";
      return;
    }
    if ((hasA && va == null) || (hasB && vb == null)) {
      total.textContent = "No on-chain USD price";
      return;
    }
    total.textContent = approxUsd((va || 0) + (vb || 0));
  }

  function relinkAmountsInner() {
    const pair = mintPair();
    const note = $("mintSideNote");
    const sqrt = pair ? mintSqrtPrice(pair) : null;
    if (!pair || !state.range || !sqrt) {
      setDepositNeeds(true, true);
      note.textContent = pair && state.mintIsNewPool && !sqrt
        ? "Enter a starting price to link the two deposit amounts."
        : "";
      return;
    }
    const sqrtA = getSqrtRatioAtTick(state.range.lower);
    const sqrtB = getSqrtRatioAtTick(state.range.upper);
    const need0 = sqrt < sqrtB;
    const need1 = sqrt > sqrtA;
    const aIs0 = pair.meta0 === state.mintA;
    const needA = aIs0 ? need0 : need1;
    const needB = aIs0 ? need1 : need0;
    setDepositNeeds(needA, needB);
    if (!needA || !needB) {
      const only = needA ? state.mintA : state.mintB;
      const skip = needA ? state.mintB : state.mintA;
      state.mintIndependent = needA ? "A" : "B";
      note.textContent = "Single-sided deposit: the current price is outside your range, so only "
        + only.symbol + " is needed. The position starts converting to " + skip.symbol
        + " only if the price moves into your range. It earns no fees while out of range.";
      return;
    }
    note.textContent = "";
    const indep = state.mintIndependent === "B" ? "B" : "A";
    const dep = indep === "A" ? "B" : "A";
    const indepToken = indep === "A" ? state.mintA : state.mintB;
    const depToken = indep === "A" ? state.mintB : state.mintA;
    const depInput = $("mintAmount" + dep);
    const amount = parseAmount($("mintAmount" + indep).value, indepToken.decimals);
    if (amount == null) return;
    if (amount === 0n) {
      depInput.value = "";
      return;
    }
    const indepIs0 = (indep === "A") === aIs0;
    let other;
    if (indepIs0) {
      const liquidity = getLiquidityForAmount0(sqrt, sqrtB, amount);
      other = amount1ForLiquidityUp(sqrtA, sqrt, liquidity);
    } else {
      const liquidity = getLiquidityForAmount1(sqrtA, sqrt, amount);
      other = amount0ForLiquidityUp(sqrt, sqrtB, liquidity);
    }
    other = ceilSig(other, 6);
    depInput.value = other === 0n ? "0" : trimUnits(other, depToken.decimals);
  }

  function fillMint(side, pct) {
    const token = side === "A" ? state.mintA : state.mintB;
    const balance = side === "A" ? state.balances.mintA : state.balances.mintB;
    if (!token || balance == null) {
      setStatus("mintStatus", state.user ? "Balance not loaded yet." : "Connect a wallet to use your balance.");
      return;
    }
    let amount = balance * BigInt(pct) / 100n;
    if (token.native && pct === 100) {
      const reserve = GAS_RESERVE_WEI + NATIVE_VALUE_BUFFER;
      amount = balance > reserve ? balance - reserve : 0n;
    }
    $("mintAmount" + side).value = amount === 0n ? "0" : trimUnits(amount, token.decimals);
    state.mintIndependent = side;
    relinkAmounts();
    scheduleMintPreview();
  }

  function toggleMintDirection() {
    const pair = mintPair();
    if (!pair) return;
    let initSqrt = null;
    if (state.mintIsNewPool) {
      try {
        initSqrt = sqrtPriceFromHuman($("initPrice").value, pair.meta0.decimals, pair.meta1.decimals, state.mintInvert);
      } catch (error) {
        initSqrt = null;
      }
    }
    state.mintInvert = !state.mintInvert;
    if (initSqrt) $("initPrice").value = formatPriceInput(initSqrt, pair.meta0.decimals, pair.meta1.decimals, state.mintInvert);
    if (state.rangePreset && state.rangePreset !== "full") applyPresetTicks(state.rangePreset);
    updatePriceLabels();
    renderPoolInfo();
    renderRange();
    relinkAmounts();
    scheduleMintPreview();
  }

  function renderPoolInfo() {
    const el = $("mintPoolInfo");
    const pair = mintPair();
    el.textContent = "";
    if (!pair) {
      el.textContent = "Select two different tokens to check the pool price.";
      return;
    }
    if (state.mintFee == null) {
      el.textContent = "No enabled fee tier.";
      return;
    }
    const inv = state.mintInvert;
    const base = inv ? pair.meta1 : pair.meta0;
    const quote = inv ? pair.meta0 : pair.meta1;
    if (state.mintPool) {
      const tickNote = mintSpacing() === 1 ? " · tick " + state.mintPool.tick : "";
      el.appendChild(document.createTextNode(
        "Current price: 1 " + base.symbol + " = "
        + displayPrice(state.mintPool.sqrtPrice, pair.meta0.decimals, pair.meta1.decimals, inv) + " " + quote.symbol
        + tickNote
        + (state.mintPool.liquidity === 0n ? " · no active liquidity" : "") + " · "
      ));
      const link = document.createElement("a");
      link.href = V3_CONFIG.explorer + "/address/" + state.mintPool.address;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = feeLabel(state.mintFee) + " pool on " + CHAIN.explorerName;
      el.appendChild(link);
      const row = document.createElement("div");
      row.className = "v3-tvl";
      row.hidden = true;
      row.appendChild(document.createTextNode("Pool TVL: "));
      const value = document.createElement("span");
      row.appendChild(value);
      el.appendChild(row);
      fillTvl(value, row, state.mintPool, state.mintA, state.mintB);
      const statsRow = document.createElement("div");
      statsRow.className = "v3-tvl";
      statsRow.id = "mintStatsRow";
      statsRow.hidden = true;
      const statsValue = document.createElement("span");
      statsValue.id = "mintStatsDisplay";
      statsRow.appendChild(statsValue);
      el.appendChild(statsRow);
      setPairStats(statsRow, statsValue, state.mintPool.address);
      return;
    }
    el.textContent = "No initialized " + feeLabel(state.mintFee) + " pool yet for " + pair.meta0.symbol + " / " + pair.meta1.symbol
      + ". Set a starting price to initialize and fund the pool in one transaction.";
  }

  async function scanMintTiers(pair, seq) {
    const infos = await Promise.all(state.fees.map((tier) => (
      poolAt(pair.token0, pair.token1, tier.fee)
        .then((pool) => ({ fee: tier.fee, pool }))
        .catch(() => ({ fee: tier.fee, unavailable: true }))
    )));
    if (seq !== state.mintSeq) return false;
    const map = {};
    let best = null;
    infos.forEach((info) => {
      if (info.unavailable) return;
      const exists = !!(info.pool && info.pool.sqrtPrice > 0n);
      map[info.fee] = { exists, liquidity: info.pool ? info.pool.liquidity : 0n, pool: exists ? info.pool : null };
      if (exists && (best == null || map[info.fee].liquidity > map[best].liquidity)) best = info.fee;
    });
    state.mintFeeInfo = map;
    const pref = state.mintFeePref;
    state.mintFeePref = null;
    if (pref != null && map[pref]) state.mintFee = pref;
    else if (best != null) state.mintFee = best;
    // TVL per existing tier, filled in when it arrives.
    infos.forEach((info) => {
      if (!map[info.fee] || !map[info.fee].exists) return;
      readPoolTvl(info.pool, pair.meta0, pair.meta1).then((tvl) => {
        if (seq !== state.mintSeq || state.mintFeeInfo !== map) return;
        map[info.fee].tvlUsd = tvl ? tvl.usd : null;
        paintMintFees();
      }).catch(() => {});
    });
    return true;
  }

  async function refreshMintPool() {
    const pair = mintPair();
    if (!pair || state.mintFee == null) throw new Error("Choose two different tokens.");
    const existing = await poolAt(pair.token0, pair.token1, state.mintFee);
    const hasInit = !!(existing && existing.sqrtPrice > 0n);
    state.mintPool = hasInit ? existing : null;
    state.mintIsNewPool = !hasInit;
    return existing;
  }

  function describeMint() {
    if (!contractsReady() || !state.rpc || state.mintFee == null) return null;
    const pair = mintPair();
    if (!pair) throw new Error("Choose two different tokens.");
    const spacing = mintSpacing();
    if (!spacing) throw new Error("This fee tier is not enabled on the factory.");
    if (!state.range) throw new Error("Set a price range.");
    const sqrtPrice = mintSqrtPrice(pair);
    if (!sqrtPrice) {
      throw new Error(state.mintIsNewPool ? "Enter a starting price for the new pool." : "The pool price could not be read.");
    }
    const ticks = { tickLower: state.range.lower, tickUpper: state.range.upper };
    if (ticks.tickLower % spacing !== 0 || ticks.tickUpper % spacing !== 0 || ticks.tickUpper <= ticks.tickLower) {
      throw new Error("The price range does not match the fee tier tick spacing.");
    }
    const amountA = state.mintNeeds.A ? parseAmount($("mintAmountA").value, state.mintA.decimals) : 0n;
    const amountB = state.mintNeeds.B ? parseAmount($("mintAmountB").value, state.mintB.decimals) : 0n;
    if (amountA == null || amountB == null) throw new Error("Enter valid amounts.");
    const amounts = pair.amountSide(amountA, amountB);
    const sqrtA = getSqrtRatioAtTick(ticks.tickLower);
    const sqrtB = getSqrtRatioAtTick(ticks.tickUpper);
    const liquidity = liquidityForAmounts(sqrtPrice, sqrtA, sqrtB, amounts.amount0, amounts.amount1);
    const [used0, used1] = liquidity === 0n
      ? [0n, 0n]
      : amountsForLiquidity(sqrtPrice, sqrtA, sqrtB, liquidity);
    const bps = readSlippageBps();
    return {
      pair, ticks,
      pool: { sqrtPrice, tick: getTickAtSqrtRatio(sqrtPrice) },
      isNewPool: state.mintIsNewPool,
      amounts, amountA, amountB, liquidity,
      min0: applySlippage(used0, bps),
      min1: applySlippage(used1, bps),
      used0, used1
    };
  }

  function clearMintDetails() {
    $("rangePreview").textContent = "—";
    $("tickPreview").textContent = "—";
    $("mintMinPreview").textContent = "—";
  }

  async function runMintPreview() {
    const seq = ++state.mintSeq;
    updatePriceLabels();
    if (!contractsReady()) {
      clearMintDetails();
      return;
    }
    const pair = mintPair();
    const initBox = $("initPriceBox");
    if (!pair || !state.rpc || state.mintFee == null) {
      state.mintPool = null;
      state.mintIsNewPool = false;
      state.mintFeeInfo = null;
      state.mintPairKey = null;
      initBox.hidden = true;
      renderPoolInfo();
      renderRange();
      relinkAmounts();
      paintMintFees();
      clearMintDetails();
      syncButtons();
      return;
    }
    const key = pair.token0 + pair.token1;
    if (state.mintPairKey !== key) {
      if (!(await scanMintTiers(pair, seq))) return;
      state.mintPairKey = key;
      state.range = null;
      if (!state.rangePreset) state.rangePreset = "full";
      paintMintFees();
    }
    try {
      await refreshMintPool();
    } catch (error) {
      if (seq !== state.mintSeq) return;
      state.mintPool = null;
      state.mintIsNewPool = false;
      initBox.hidden = true;
      clearMintDetails();
      syncButtons();
      $("mintPoolInfo").textContent = "Could not check pool status: " + explain(error);
      return;
    }
    if (seq !== state.mintSeq) return;
    initBox.hidden = !state.mintIsNewPool;
    if (!state.range || state.rangeStale) realignRange();
    renderPoolInfo();
    const active = document.activeElement;
    renderRange(active === $("priceMin") || active === $("priceMax"));
    relinkAmounts();
    syncButtons();

    try {
      const plan = describeMint();
      if (!plan) return;
      const view = rangeView(pair, state.range, mintSpacing(), state.mintInvert, plan.pool.sqrtPrice);
      const unit = priceUnit(pair.meta0, pair.meta1, state.mintInvert);
      const spacingNow = mintSpacing();
      $("rangePreview").textContent = view.full
        ? "Full range (0 – ∞)"
        : fmtPrice(view.min) + " – " + fmtPrice(view.max) + " " + unit
          + (spacingNow === 1 ? " · ticks " + plan.ticks.tickLower + " to " + plan.ticks.tickUpper : "");
      $("tickPreview").textContent = plan.ticks.tickLower + " to " + plan.ticks.tickUpper
        + (spacingNow === 1 ? " · current " + plan.pool.tick + " · spacing 1" : "");
      $("mintMinPreview").textContent = fmtAmount(plan.min0, pair.meta0.decimals, 6) + " " + pair.meta0.symbol
        + " + " + fmtAmount(plan.min1, pair.meta1.decimals, 6) + " " + pair.meta1.symbol;
      const short = [];
      if (state.user) {
        if (mintSideShort(state.mintA, plan.amountA, state.balances.mintA)) short.push(state.mintA.symbol);
        if (mintSideShort(state.mintB, plan.amountB, state.balances.mintB)) short.push(state.mintB.symbol);
      }
      if (short.length) setStatus("mintStatus", "Insufficient " + short.join(" and ") + " balance.");
      else if (plan.liquidity === 0n && (plan.amounts.amount0 > 0n || plan.amounts.amount1 > 0n)) {
        setStatus("mintStatus", "Those amounts do not add liquidity at this price.");
      } else setStatus("mintStatus", "");
    } catch (error) {
      clearMintDetails();
      if ($("mintAmountA").value || $("mintAmountB").value || $("initPrice").value) {
        setStatus("mintStatus", explain(error));
      }
    }
  }

  async function onMintClick() {
    if (state.busy) return;
    if (!contractsReady()) return;
    if (!state.user) { openWallet(); return; }
    if (state.chainId !== V3_CONFIG.chainId) {
      try { await switchChain(); } catch (error) { setStatus("mintStatus", explain(error)); }
      return;
    }
    state.busy = true;
    syncButtons();
    let minted = false;
    try {
      await ensureChain();
      const startUser = state.user;
      const assertMintSession = () => {
        if (!state.user || !state.signer) {
          throw new Error("Wallet disconnected. Reconnect and submit again. An approval already confirmed stays at the exact amount.");
        }
        if (!sameAddress(state.user, startUser)) {
          throw new Error("The connected account changed. Submit again with the original wallet. An approval already confirmed stays at the exact amount.");
        }
        if (state.chainId !== V3_CONFIG.chainId) {
          throw new Error("The network changed. Switch back to " + CHAIN.name + " and submit again.");
        }
      };
      assertMintSession();
      await refreshMintPool();
      const plan = describeMint();
      if (!plan || plan.liquidity === 0n) throw new Error("Those amounts do not add liquidity at the current price.");
      if (mintSideShort(state.mintA, plan.amountA, state.balances.mintA)) throw new Error("Amount is larger than your " + state.mintA.symbol + " balance.");
      if (mintSideShort(state.mintB, plan.amountB, state.balances.mintB)) throw new Error("Amount is larger than your " + state.mintB.symbol + " balance.");
      const fee = state.mintFee;
      const amountFor = (token) => (token === plan.pair.meta0 ? plan.amounts.amount0 : plan.amounts.amount1);
      const exactNative = (state.mintA.native ? amountFor(state.mintA) : 0n) + (state.mintB.native ? amountFor(state.mintB) : 0n);
      const nativeValue = nativeMsgValue(exactNative);
      const first = state.mintA.native ? null : state.mintA;
      const second = state.mintB.native ? null : state.mintB;
      if (first) {
        const ok = await ensureAllowance(first, amountFor(first), V3_CONFIG.NonfungiblePositionManager, "mintStatus");
        if (!ok) { setStatus("mintStatus", "Approval cancelled."); return; }
      }
      if (second) {
        const ok = await ensureAllowance(second, amountFor(second), V3_CONFIG.NonfungiblePositionManager, "mintStatus");
        if (!ok) { setStatus("mintStatus", "Approval cancelled."); return; }
      }
      assertMintSession();
      await refreshMintPool();
      const again = describeMint();
      if (!again || state.mintFee !== fee || again.used0 < plan.min0 || again.used1 < plan.min1) {
        setStatus("mintStatus", "The price moved. Review the new minimum, then submit again.");
        await runMintPreview();
        return;
      }
      // Native value always travels with refundETH() in the same multicall, never as a bare mint.
      await ensureChain();
      assertMintSession();
      const npm = new ethers.Contract(V3_CONFIG.NonfungiblePositionManager, NPM_ABI, state.signer);
      const mintArgs = [
        plan.pair.token0,
        plan.pair.token1,
        fee,
        plan.ticks.tickLower,
        plan.ticks.tickUpper,
        plan.amounts.amount0,
        plan.amounts.amount1,
        plan.min0,
        plan.min1,
        state.user,
        deadline()
      ];
      const calls = [];
      if (again.isNewPool) {
        calls.push(npm.interface.encodeFunctionData("createAndInitializePoolIfNecessary", [
          plan.pair.token0,
          plan.pair.token1,
          fee,
          again.pool.sqrtPrice
        ]));
      }
      calls.push(npm.interface.encodeFunctionData("mint", [mintArgs]));
      if (nativeValue > 0n) calls.push(npm.interface.encodeFunctionData("refundETH", []));
      assertNativeBundle(calls, nativeValue, npm.interface);
      setStatus("mintStatus", "Waiting for signature…");
      const tx = nativeValue > 0n
        ? await npm.multicall(calls, { value: nativeValue })
        : (calls.length > 1 ? await npm.multicall(calls) : await npm.mint(mintArgs));
      setStatus("mintStatus", "Pending…", tx.hash);
      await withTimeout(tx.wait(), TX_WAIT_TIMEOUT_MS, "Mint confirmation timed out. Check " + CHAIN.explorerName + ".");
      if (!state.user || !sameAddress(state.user, startUser) || state.chainId !== V3_CONFIG.chainId) {
        setStatus("mintStatus", "Mint confirmed, but the connected account or network changed. Check the transaction on " + CHAIN.explorerName + ".", tx.hash);
        minted = true;
        return;
      }
      setStatus("mintStatus", "Confirmed.", tx.hash);
      await refreshBalances();
      state.mintPairKey = null;
      await runMintPreview();
      minted = true;
    } catch (error) {
      setStatus("mintStatus", "Failed: " + explainFor(error, [state.mintA, state.mintB]));
    } finally {
      state.busy = false;
      syncButtons();
      if (minted && state.tab === "positions") loadPositions();
    }
  }

  async function tokenMeta(address) {
    const key = address.toLowerCase();
    const known = state.tokens.find((token) => !token.native && token.address && token.address.toLowerCase() === key);
    if (known) return known;
    if (!state.metaCache) state.metaCache = {};
    if (state.metaCache[key]) return state.metaCache[key];
    const contract = new ethers.Contract(address, ERC20_ABI, state.rpc);
    let symbol = "TOKEN";
    try { symbol = await contract.symbol(); } catch (error) { symbol = "TOKEN"; }
    let rawDecimals = null;
    try { rawDecimals = await contract.decimals(); } catch (error) { rawDecimals = null; }
    const decimals = decimalsFromChain(rawDecimals);
    if (decimals == null) {
      throw new Error("Token " + ethers.getAddress(address) + " was refused. Decimals must be a whole number from 0 to 36.");
    }
    const meta = {
      native: false,
      address: ethers.getAddress(address),
      symbol: String(symbol),
      decimals: decimals,
      logoURI: "icons/token.svg"
    };
    state.metaCache[key] = meta;
    return meta;
  }

  function emptyPositions(title, text, cta) {
    const list = $("positionList");
    list.textContent = "";
    const box = document.createElement("div");
    box.className = "glass-panel v3-empty";
    box.innerHTML = '<div class="v3-empty-icon" aria-hidden="true">◎</div><h3></h3><p class="v3-note"></p>';
    box.querySelector("h3").textContent = title;
    box.querySelector("p").textContent = text;
    if (cta) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn-primary";
      button.textContent = cta.label;
      button.onclick = cta.run;
      box.appendChild(button);
    }
    list.appendChild(box);
  }

  function skeletonPositions() {
    const list = $("positionList");
    list.textContent = "";
    for (let i = 0; i < 2; i++) {
      const card = document.createElement("div");
      card.className = "glass-panel v3-pcard";
      card.setAttribute("aria-hidden", "true");
      card.innerHTML = '<span class="v3-skel" style="width:40%;height:20px"></span>'
        + '<span class="v3-skel" style="width:100%;height:10px"></span>'
        + '<span class="v3-skel" style="width:100%;height:56px"></span>'
        + '<span class="v3-skel" style="width:70%;height:14px"></span>';
      list.appendChild(card);
    }
  }

  async function loadPositions() {
    const list = $("positionList");
    const seq = state.posSeq = (state.posSeq || 0) + 1;
    setStatus("positionStatus", "");
    if (!allAddressesConfigured()) {
      list.textContent = closedMessage();
      return;
    }
    if (!contractsReady()) {
      list.textContent = state.verifyingContracts ? "Verifying contracts on " + CHAIN.name + "…" : "Contracts not ready.";
      return;
    }
    const owner = state.watch || state.user;
    if (!owner) {
      emptyPositions("Your positions will appear here", "Connect a wallet to see your SoneVibe DEX V3 liquidity, or paste any address above for a read-only view.",
        { label: "Connect wallet", run: openWallet });
      return;
    }
    if (!state.rpc) {
      list.textContent = "Public RPC unavailable.";
      return;
    }
    skeletonPositions();
    try {
      const npm = new ethers.Contract(V3_CONFIG.NonfungiblePositionManager, NPM_ABI, state.rpc);
      const total = BigInt(await withTimeout(npm.balanceOf(owner), RPC_TIMEOUT_MS, "Timed out reading positions."));
      if (seq !== state.posSeq) return;
      if (total === 0n) {
        state.positions = [];
        const watching = state.watch && !sameAddress(state.watch, state.user);
        emptyPositions(
          watching ? "No positions for this address" : "No liquidity positions yet",
          watching ? "This address holds no SoneVibe DEX V3 position NFTs." : "Add liquidity to a SoneVibe DEX V3 pool to earn a share of trading fees (variable, not guaranteed).",
          { label: "+ New position", run: () => showTab("mint") }
        );
        return;
      }
      const cap = total > 50n ? 50n : total;
      const indexes = [];
      for (let i = 0n; i < cap; i++) indexes.push(i);
      const idRows = await mapLimit(indexes, POSITION_CONCURRENCY, async (i) => {
        try {
          const id = await readWithRetry(() => withTimeout(
            npm.tokenOfOwnerByIndex(owner, i), RPC_TIMEOUT_MS, "Timed out reading position list."
          ));
          return { id };
        } catch (error) {
          return { tokenId: "index " + i.toString(), refused: explain(error) };
        }
      });
      const loaded = await settlePositionReads(
        idRows.filter((item) => !item.refused).map((item) => item.id),
        (id) => readPosition(npm, id, owner),
        { formatError: explain }
      );
      const rows = idRows.map((item) => {
        if (item.refused) return item;
        return loaded.find((row) => String(row.tokenId) === String(item.id)) || {
          tokenId: item.id, refused: "Position unavailable"
        };
      });
      if (seq !== state.posSeq) return;
      try {
        await primePrices(rows.filter((r) => !r.refused).flatMap((r) => [r.meta0, r.meta1]));
      } catch (error) {
        // A price lookup failure must not hide positions that already loaded.
      }
      if (seq !== state.posSeq) return;
      state.positions = rows;
      state.positionsOwner = owner;
      renderPositions(total > cap);
    } catch (error) {
      if (seq !== state.posSeq) return;
      state.positions = [];
      list.textContent = "";
      setStatus("positionStatus", "Failed: " + explain(error));
    }
  }

  function sameAddress(a, b) {
    return !!(a && b && a.toLowerCase() === b.toLowerCase());
  }

  async function readPosition(npm, tokenId, owner) {
    const pos = await npm.positions(tokenId);
    const [meta0, meta1] = await Promise.all([tokenMeta(pos.token0), tokenMeta(pos.token1)]);
    const fee = Number(pos.fee);
    const [pool, fees] = await Promise.all([
      poolAt(pos.token0, pos.token1, fee).catch(() => null),
      npm.collect.staticCall([tokenId, owner, MAX_UINT128, MAX_UINT128], { from: owner })
        .then((r) => [r[0], r[1]])
        .catch(() => null)
    ]);
    const tickLower = Number(pos.tickLower);
    const tickUpper = Number(pos.tickUpper);
    const liquidity = BigInt(pos.liquidity);
    const current = pool ? pool.tick : null;
    let amounts = null;
    if (pool && pool.sqrtPrice > 0n) {
      amounts = liquidity === 0n
        ? [0n, 0n]
        : amountsForLiquidity(pool.sqrtPrice, getSqrtRatioAtTick(tickLower), getSqrtRatioAtTick(tickUpper), liquidity);
    }
    return {
      tokenId: BigInt(tokenId),
      meta0, meta1, fee,
      tickLower, tickUpper,
      liquidity,
      poolAddress: pool ? pool.address : null,
      sqrtPrice: pool ? pool.sqrtPrice : null,
      currentTick: current,
      inRange: current == null ? null : current >= tickLower && current < tickUpper,
      amounts,
      fees
    };
  }

  function renderPositions(truncated) {
    const list = $("positionList");
    list.textContent = "";
    if (state.watch && !sameAddress(state.watch, state.user)) {
      const note = document.createElement("div");
      note.className = "v3-readonly";
      note.setAttribute("role", "status");
      note.title = state.watch;
      note.textContent = "👁 Viewing " + shortAddr(state.watch) + " · read-only";
      list.appendChild(note);
    }
    if (truncated) {
      const note = document.createElement("p");
      note.className = "v3-note";
      note.textContent = "Showing the first 50 positions for this address.";
      list.appendChild(note);
    }
    let liq = 0;
    let fees = 0;
    let liqOk = true;
    let feesOk = true;
    const live = state.positions.filter((p) => !p.refused);
    live.forEach((p) => {
      const v = p.amounts ? pairUsd(p.meta0, p.amounts[0], p.meta1, p.amounts[1]) : null;
      const f = p.fees ? pairUsd(p.meta0, p.fees[0], p.meta1, p.fees[1]) : null;
      if (v == null) liqOk = false; else liq += v;
      if (f == null) feesOk = false; else fees += f;
    });
    if (live.length) {
      const summary = document.createElement("div");
      summary.className = "v3-pos-summary";
      const cell = (label, text, tip) => '<div class="v3-pstat"><span>' + esc(label) + '</span><strong title="' + esc(tip) + '">' + esc(text) + "</strong></div>";
      summary.innerHTML = cell("Positions", String(live.length), "")
        + cell("Liquidity value", liqOk ? approxUsd(liq) : "Price unavailable", "From on-chain prices")
        + cell("Unclaimed fees", feesOk ? approxUsd(fees) : "Price unavailable", "From on-chain prices. Fees are variable, not guaranteed.");
      summary.className = "v3-pstats v3-pos-summary";
      list.appendChild(summary);
    }
    state.positions.forEach((position) => {
      try {
        list.appendChild(positionCard(position));
      } catch (error) {
        const card = document.createElement("article");
        card.className = "glass-panel v3-pcard";
        const id = position && position.tokenId != null ? position.tokenId.toString() : "?";
        card.textContent = "#" + id + ": Price unavailable";
        list.appendChild(card);
      }
    });
  }

  function feeLabel(fee) {
    return (fee / 10000) + "%";
  }

  // One readable token line per token, each with its exact value as a tooltip.
  function amountsHtml(position, a0, a1) {
    const line = (amount, meta) => '<span title="' + esc(exactAmount(amount, meta.decimals) + " " + meta.symbol) + '">'
      + esc(fmtAmount(amount, meta.decimals, 4)) + " " + esc(displaySymbol(meta)) + "</span>";
    const usd = pairUsd(position.meta0, a0, position.meta1, a1);
    return '<span class="v3-amt-lines">' + line(a0, position.meta0) + '<span class="v3-plus">+</span>' + line(a1, position.meta1) + "</span>"
      + (usd == null
        ? '<span class="v3-amt-usd">Price unavailable</span>'
        : '<span class="v3-amt-usd" title="From on-chain prices">' + esc(approxUsd(usd)) + "</span>");
  }

  function compactInt(value) {
    const text = value.toString();
    if (text.length <= 7) return text.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return text[0] + "." + text.slice(1, 3) + "e" + (text.length - 1);
  }

  function positionInvert(position) {
    if (!state.posInvert) state.posInvert = {};
    const key = position.tokenId.toString();
    if (state.posInvert[key] == null) state.posInvert[key] = defaultInvert(position.meta0, position.meta1);
    return state.posInvert[key];
  }

  function removeAmounts(position, pct) {
    if (!position.amounts || position.liquidity === 0n) return null;
    const liquidity = pct === 100 ? position.liquidity : position.liquidity * BigInt(pct) / 100n;
    if (liquidity === 0n) return null;
    const [out0, out1] = amountsForLiquidity(
      position.sqrtPrice, getSqrtRatioAtTick(position.tickLower), getSqrtRatioAtTick(position.tickUpper), liquidity
    );
    return { liquidity, out0, out1 };
  }

  function positionCard(position) {
    const card = document.createElement("article");
    card.className = "glass-panel v3-pcard";
    if (position.refused) {
      card.textContent = "#" + position.tokenId.toString() + ": " + position.refused;
      return card;
    }
    const m0 = position.meta0;
    const m1 = position.meta1;
    const spacing = state.spacing[position.fee];
    if (!spacing) {
      card.textContent = "#" + position.tokenId + " · " + feeLabel(position.fee) + " · Could not verify this position’s tick spacing.";
      return card;
    }
    const bounds = usableTicks(spacing);
    const isFull = position.tickLower <= bounds.min && position.tickUpper >= bounds.max;
    const closed = position.liquidity === 0n;
    const invert = positionInvert(position);
    const view = rangeView(
      { meta0: m0, meta1: m1 },
      { lower: position.tickLower, upper: position.tickUpper },
      spacing, invert, position.sqrtPrice
    );
    const d0 = { symbol: displaySymbol(m0) };
    const d1 = { symbol: displaySymbol(m1) };
    const unit = priceUnit(d0, d1, invert);
    const hasWeth = isWethAddress(m0.address) || isWethAddress(m1.address);
    const tickNote = spacing === 1
      ? " · ticks " + position.tickLower + " to " + position.tickUpper
        + (position.currentTick == null ? "" : " · now " + position.currentTick)
      : "";
    const tickDetail = position.tickLower + " to " + position.tickUpper
      + (spacing === 1
        ? " · current " + (position.currentTick == null ? "—" : position.currentTick) + " · spacing 1"
        : "");
    const own = sameAddress(state.positionsOwner, state.user);
    const feesZero = !!(position.fees && position.fees[0] === 0n && position.fees[1] === 0n);
    const badges = [];
    if (closed) badges.push('<span class="v3-badge muted">Closed</span>');
    else if (position.inRange != null) {
      badges.push(position.inRange
        ? '<span class="v3-badge ok">● In range</span>'
        : '<span class="v3-badge bad">● Out of range</span>');
    }
    if (isFull) badges.push('<span class="v3-badge full">Full range</span>');
    const feeHtml = position.fees ? amountsHtml(position, position.fees[0], position.fees[1]) : "—";
    const amountHtml = position.amounts ? amountsHtml(position, position.amounts[0], position.amounts[1]) : "—";
    const tokenUrl = (meta) => V3_CONFIG.explorer + "/token/" + meta.address;
    const nftUrl = V3_CONFIG.explorer + CHAIN.nftPath
      .replace("{npm}", V3_CONFIG.NonfungiblePositionManager).replace("{id}", position.tokenId.toString());
    card.innerHTML = ""
      + '<div class="v3-pos-head"><div class="v3-pcard-title">' + esc(d0.symbol) + " / " + esc(d1.symbol)
      + ' <span class="v3-badge">' + esc(feeLabel(position.fee)) + '</span>'
      + ' <span class="v3-badge muted">#' + esc(position.tokenId.toString()) + "</span></div>"
      + '<div class="v3-badges">' + badges.join("") + "</div></div>"
      + '<div class="v3-split"><span class="v3-note" style="margin:0">Price range · ' + esc(unit + tickNote) + '</span>'
      + '<button type="button" class="v3-mini" data-invert aria-label="Invert price direction">⇄ Invert</button></div>'
      + '<div class="v3-rangebar slim" data-bar aria-hidden="true"></div>'
      + '<div class="v3-pstats">'
      + '<div class="v3-pstat"><span>Min</span><strong>' + esc(view.minIsZero ? "0" : fmtPrice(view.min)) + "</strong></div>"
      + '<div class="v3-pstat cur"><span>Current</span><strong>' + esc(view.cur != null ? fmtPrice(view.cur) : "Price unavailable") + "</strong></div>"
      + '<div class="v3-pstat"><span>Max</span><strong>' + esc(view.maxIsInf ? "∞" : fmtPrice(view.max)) + "</strong></div>"
      + "</div>"
      + '<div class="detail-row"><span>Your liquidity</span><span class="v3-amt">' + amountHtml + "</span></div>"
      + '<div class="detail-row"><span>Unclaimed fees</span><span class="v3-amt">' + feeHtml + "</span></div>"
      + '<details class="v3-more"><summary>Details</summary>'
      + '<div class="detail-row"><span>Position ID</span><span>NFT #' + esc(position.tokenId.toString()) + "</span></div>"
      + '<div class="detail-row"><span>Pool</span><span>' + esc(m0.symbol) + " / " + esc(m1.symbol) + " · " + esc(feeLabel(position.fee)) + " fee</span></div>"
      + '<div class="detail-row"><span title="Internal liquidity amount used by the pool contract. It is not a token amount.">Liquidity (contract units) ⓘ</span>'
      + '<span title="' + esc(position.liquidity.toString()) + '">' + esc(compactInt(position.liquidity)) + "</span></div>"
      + '<div class="detail-row"><span title="Price range limits in the pool contract format.">Range ticks ⓘ</span><span>'
      + esc(tickDetail) + "</span></div>"
      + '<div class="v3-links">'
      + (position.poolAddress
        ? '<a href="' + esc(V3_CONFIG.explorer + "/address/" + position.poolAddress) + '" target="_blank" rel="noopener noreferrer">Pool ↗</a>'
        : "")
      + '<a href="' + esc(nftUrl) + '" target="_blank" rel="noopener noreferrer">NFT #' + esc(position.tokenId.toString()) + " ↗</a>"
      + '<a href="' + esc(tokenUrl(m0)) + '" target="_blank" rel="noopener noreferrer">' + esc(m0.symbol) + " ↗</a>"
      + '<a href="' + esc(tokenUrl(m1)) + '" target="_blank" rel="noopener noreferrer">' + esc(m1.symbol) + " ↗</a></div>"
      + "</details>"
      + '<div class="v3-actions">'
      + '<button type="button" class="btn-ghost" data-act="add">Add liquidity</button>'
      + (closed ? "" : '<button type="button" class="btn-ghost" data-act="remove">Remove liquidity</button>')
      + '<button type="button" class="btn-primary" data-act="collect" data-sign>Collect fees</button>'
      + (closed && feesZero ? '<button type="button" class="btn-ghost" data-act="burn" data-sign>Burn empty NFT</button>' : "")
      + "</div>"
      + (hasWeth
        ? '<label class="v3-check v3-receive-bnb" title="Unwraps ' + CHAIN.wrapped.symbol + ' in the same transaction when you collect fees or remove liquidity.">'
          + '<input type="checkbox" data-field="asBnb" checked> Receive as ' + CHAIN.native.symbol + ' (instead of ' + CHAIN.wrapped.symbol + ')</label>'
        : "")
      + '<div class="v3-subform v3-inc" data-form="add">'
      + (hasWeth
        ? '<div class="v3-seg v3-inc-pay" role="group" aria-label="Pay with">'
          + '<button type="button" data-pay="bnb" aria-pressed="true">Use ' + CHAIN.native.symbol + '</button>'
          + '<button type="button" data-pay="wbnb" aria-pressed="false">Use ' + CHAIN.wrapped.symbol + '</button></div>'
        : "")
      + [m0, m1].map((meta, i) => '<div class="token-input-box-pro v3-inc-box" data-box="' + i + '">'
        + '<div class="token-flex-main">'
        + '<input type="text" data-field="add' + i + '" class="swap-input-pro" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="0" aria-label="Amount of ' + esc(displaySymbol(meta)) + ' to add">'
        + '<span class="v3-dep-token"><img alt="" src="' + esc(meta.logoURI || "icons/token.svg") + '" width="24" height="24"> <span data-sym="' + i + '">' + esc(meta.symbol) + "</span></span></div>"
        + '<div class="v3-box-foot"><span class="v3-usd" data-usd="add' + i + '" title="Approximate value from an on-chain price"></span>'
        + '<span class="v3-bal"><span class="balance-label">Balance: <span data-bal="' + i + '">—</span></span>'
        + [25, 50, 75, 100].map((p) => '<button type="button" class="sp-chip" data-fill="' + i + '" data-fill-pct="' + p + '">' + (p === 100 ? "MAX" : p + "%") + "</button>").join("")
        + "</span></div></div>").join("")
      + '<p class="v3-note" data-add-note role="status"></p>'
      + '<div class="swap-details v3-inc-details">'
      + '<div class="detail-row"><span>Current price</span><span data-inc="price">—</span></div>'
      + '<div class="detail-row"><span>Deposit value</span><span data-inc="value">—</span></div>'
      + '<div class="detail-row"><span>Position after</span><span data-inc="after" class="v3-amt">—</span></div>'
      + "</div>"
      + '<button type="button" class="btn-primary-pro" data-act="confirm-add" data-sign>Enter an amount</button>'
      + "</div>"
      + '<div class="v3-subform" data-form="remove">'
      + "<label>Percent to remove</label>"
      + '<div class="v3-fees">'
      + [25, 50, 75, 100].map((p) => '<button type="button" class="btn-ghost" data-pct="' + p + '" aria-pressed="' + (p === 100) + '">' + p + "%</button>").join("")
      + '<input class="v3-pct-input" data-field="pct" inputmode="numeric" autocomplete="off" value="100" aria-label="Percent to remove"></div>'
      + '<label class="v3-check"><input type="checkbox" data-field="collectOut" checked> Collect tokens and fees to my wallet in the same transaction</label>'
      + '<label class="v3-check"><input type="checkbox" data-field="burn"> Burn the empty NFT (only at 100% with collect)</label>'
      + '<div class="v3-preview" data-preview>—</div>'
      + '<button type="button" class="btn-primary-pro" data-act="confirm-remove" data-sign>Remove</button>'
      + '<p class="v3-note">Minimum amounts use your slippage setting (' + esc(slippageLabel()) + "). Deadline: " + deadlineLabel() + ".</p>"
      + "</div>";
    renderRangeBar(card.querySelector("[data-bar]"), view);
    card.querySelector("[data-invert]").onclick = () => {
      state.posInvert[position.tokenId.toString()] = !invert;
      card.replaceWith(positionCard(position));
    };
    const signOk = canSign() && own && !state.busy;
    card.querySelectorAll("[data-act]").forEach((button) => {
      if (button.hasAttribute("data-sign")) {
        button.disabled = !signOk;
        if (!signOk) button.title = own ? "Connect a wallet on " + CHAIN.name + " to sign." : "Read-only view.";
      }
      button.onclick = () => onPositionAction(position, button.getAttribute("data-act"), card);
    });
    const pctInput = card.querySelector("[data-field=pct]");
    const collectBox = card.querySelector("[data-field=collectOut]");
    const burnBox = card.querySelector("[data-field=burn]");
    const bnbBox = card.querySelector("[data-field=asBnb]");
    const updatePreview = () => {
      const raw = String(pctInput.value).trim();
      const pct = /^\d+$/.test(raw) ? Number(raw) : NaN;
      card.querySelectorAll("[data-pct]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.getAttribute("data-pct")) === pct)));
      const burnAllowed = pct === 100 && collectBox.checked;
      burnBox.disabled = !burnAllowed;
      if (!burnAllowed) burnBox.checked = false;
      const preview = card.querySelector("[data-preview]");
      if (!(pct >= 1 && pct <= 100)) {
        preview.textContent = "Enter a whole percent from 1 to 100.";
        return;
      }
      const out = removeAmounts(position, pct);
      if (!out) {
        preview.textContent = "Nothing to remove at this percent.";
        return;
      }
      const bps = readSlippageBps();
      const sym = (meta) => (bnbBox && bnbBox.checked && collectBox.checked && isWethAddress(meta.address) ? CHAIN.native.symbol : meta.symbol);
      const fmt = (a0, a1) => fmtAmount(a0, m0.decimals, 4) + " " + sym(m0) + " + " + fmtAmount(a1, m1.decimals, 4) + " " + sym(m1);
      preview.textContent = "You receive ≈ " + fmt(out.out0, out.out1) + usdSuffix(pairUsd(m0, out.out0, m1, out.out1))
        + (collectOut(collectBox) && position.fees ? " plus fees " + fmt(position.fees[0], position.fees[1]) + usdSuffix(pairUsd(m0, position.fees[0], m1, position.fees[1])) : "")
        + ". Minimum: " + fmt(applySlippage(out.out0, bps), applySlippage(out.out1, bps)) + "."
        + (collectBox.checked ? "" : " Tokens stay on the position until you collect.");
    };
    const collectOut = (box) => box.checked;
    card.querySelectorAll("[data-pct]").forEach((button) => {
      button.onclick = () => {
        pctInput.value = button.getAttribute("data-pct");
        updatePreview();
      };
    });
    pctInput.oninput = updatePreview;
    collectBox.onchange = updatePreview;
    burnBox.onchange = updatePreview;
    if (bnbBox) bnbBox.onchange = updatePreview;
    updatePreview();
    bindIncreaseForm(position, card, invert);
    return card;
  }

  // ---------------------------------------------------------------------------
  // Add liquidity to an existing position.
  // The typed side is kept; the other side is the exact amount the position manager
  // pulls at the latest pool price. Minimums are what the contract would pull at the
  // edges of the slippage band (liquidity based, like the Uniswap interface).
  // ---------------------------------------------------------------------------
  const INC_PRICE_MOVE_PPM = 1000n;

  function incPulled(sqrt, sqrtA, sqrtB, desired0, desired1) {
    const liquidity = liquidityForAmounts(sqrt, sqrtA, sqrtB, desired0, desired1);
    if (liquidity === 0n) return { liquidity, a0: 0n, a1: 0n };
    if (sqrt <= sqrtA) return { liquidity, a0: amount0ForLiquidityUp(sqrtA, sqrtB, liquidity), a1: 0n };
    if (sqrt >= sqrtB) return { liquidity, a0: 0n, a1: amount1ForLiquidityUp(sqrtA, sqrtB, liquidity) };
    return { liquidity, a0: amount0ForLiquidityUp(sqrt, sqrtB, liquidity), a1: amount1ForLiquidityUp(sqrtA, sqrt, liquidity) };
  }

  function incShiftSqrt(sqrt, bps, up) {
    const factor = up ? 10000n + bps : 10000n - bps;
    let next = isqrt(sqrt * sqrt * factor / 10000n);
    if (next <= MIN_SQRT_RATIO) next = MIN_SQRT_RATIO + 1n;
    if (next >= MAX_SQRT_RATIO) next = MAX_SQRT_RATIO - 1n;
    return next;
  }

  function incMovePpm(fromSqrt, toSqrt) {
    const a = fromSqrt * fromSqrt;
    const b = toSqrt * toSqrt;
    if (a === 0n) return 10n ** 6n;
    return (a > b ? a - b : b - a) * 1000000n / a;
  }

  // Side metadata as paid: the wrapped side becomes the native token when that option is on.
  function incPayMeta(meta, payBnb) {
    return payBnb && isWethAddress(meta.address) ? NATIVE : meta;
  }

  // Desired amounts from the typed side at `sqrt`. Returns null when the typed text is invalid.
  function incDesired(position, sqrt, from, typed0, typed1) {
    const sqrtA = getSqrtRatioAtTick(position.tickLower);
    const sqrtB = getSqrtRatioAtTick(position.tickUpper);
    const need0 = sqrt < sqrtB;
    const need1 = sqrt > sqrtA;
    let d0 = need0 ? typed0 : 0n;
    let d1 = need1 ? typed1 : 0n;
    if (need0 && need1) {
      if (from === 0) {
        if (d0 == null) return null;
        d1 = d0 === 0n ? 0n : amount1ForLiquidityUp(sqrtA, sqrt, getLiquidityForAmount0(sqrt, sqrtB, d0));
      } else {
        if (d1 == null) return null;
        d0 = d1 === 0n ? 0n : amount0ForLiquidityUp(sqrt, sqrtB, getLiquidityForAmount1(sqrtA, sqrt, d1));
      }
    } else if ((need0 && d0 == null) || (need1 && d1 == null)) {
      return null;
    }
    return { d0, d1, need0, need1, sqrtA, sqrtB };
  }

  // Everything the add needs, computed at `sqrt`: amounts, minimums, approvals, balance checks.
  async function planIncrease(position, input, sqrt) {
    const desired = incDesired(position, sqrt, input.from, input.typed0, input.typed1);
    if (!desired) return { error: "Invalid amount" };
    const { d0, d1, need0, need1, sqrtA, sqrtB } = desired;
    const bps = readSlippageBps();
    const pulled = incPulled(sqrt, sqrtA, sqrtB, d0, d1);
    const atUp = incPulled(incShiftSqrt(sqrt, bps, true), sqrtA, sqrtB, d0, d1);
    const atDown = incPulled(incShiftSqrt(sqrt, bps, false), sqrtA, sqrtB, d0, d1);
    let min0 = need0 ? atUp.a0 : 0n;
    let min1 = need1 ? atDown.a1 : 0n;
    // Never send a zero minimum for a side the contract has to take.
    if (need0 && pulled.a0 > 0n && min0 === 0n) min0 = applySlippage(pulled.a0, bps) || 1n;
    if (need1 && pulled.a1 > 0n && min1 === 0n) min1 = applySlippage(pulled.a1, bps) || 1n;
    const metas = [position.meta0, position.meta1];
    const pay = metas.map((meta) => incPayMeta(meta, input.payBnb));
    const amounts = [d0, d1];
    const nativeValue = pay.reduce((sum, meta, i) => sum + (meta.native ? amounts[i] : 0n), 0n);
    const spender = V3_CONFIG.NonfungiblePositionManager;
    const [bal0, bal1, alw0, alw1] = await Promise.all([
      balanceOf(pay[0]),
      balanceOf(pay[1]),
      pay[0].native || d0 === 0n ? null : incAllowance(pay[0], spender),
      pay[1].native || d1 === 0n ? null : incAllowance(pay[1], spender)
    ]);
    const balances = [bal0, bal1];
    const allowances = [alw0, alw1];
    const approvals = [];
    let short = null;
    [0, 1].forEach((i) => {
      if (amounts[i] === 0n) return;
      const need = pay[i].native ? nativeWalletNeed(amounts[i]) : amounts[i];
      if (balances[i] != null && need > balances[i] && !short) short = pay[i];
      if (!pay[i].native && (allowances[i] == null || allowances[i] < amounts[i])) {
        approvals.push({ meta: pay[i], amount: amounts[i] });
      }
    });
    const after = amountsForLiquidity(sqrt, sqrtA, sqrtB, position.liquidity + pulled.liquidity);
    return {
      sqrt, inRange: need0 && need1, need0, need1,
      from: input.from, payBnb: input.payBnb,
      d0, d1, min0, min1, used0: pulled.a0, used1: pulled.a1,
      liquidity: pulled.liquidity, nativeValue, pay, balances, approvals, short, after, bps
    };
  }

  async function incAllowance(meta, spender) {
    try {
      const reader = new ethers.Contract(meta.address, ERC20_ABI, state.rpc);
      return await withTimeout(reader.allowance(state.user, spender), RPC_TIMEOUT_MS, "Allowance check timed out.");
    } catch (error) {
      return null;
    }
  }

  function incPriceText(position, sqrt, invert) {
    if (!sqrt) return { cur: "—", view: null, unit: "" };
    const spacing = state.spacing[position.fee] || 1;
    const view = rangeView({ meta0: position.meta0, meta1: position.meta1 },
      { lower: position.tickLower, upper: position.tickUpper }, spacing, invert, sqrt);
    const unit = priceUnit({ symbol: displaySymbol(position.meta0) }, { symbol: displaySymbol(position.meta1) }, invert);
    return { cur: view.cur != null ? fmtPrice(view.cur) + " " + unit : "—", view, unit };
  }

  function incAmountsText(position, a0, a1, pay) {
    const p = pay || [position.meta0, position.meta1];
    return fmtAmount(a0, p[0].decimals, 6) + " " + displaySymbol(p[0]) + " + " + fmtAmount(a1, p[1].decimals, 6) + " " + displaySymbol(p[1]);
  }

  // Wires the "Add liquidity" subform of a position card.
  function bindIncreaseForm(position, card, invert) {
    const form = card.querySelector('[data-form="add"]');
    const inputs = [card.querySelector("[data-field=add0]"), card.querySelector("[data-field=add1]")];
    if (!form || !inputs[0] || !inputs[1]) return;
    const note = card.querySelector("[data-add-note]");
    const button = card.querySelector('[data-act="confirm-add"]');
    const metas = [position.meta0, position.meta1];
    const ctl = {
      position, invert, sqrt: position.sqrtPrice, balances: [null, null], from: 0,
      payBnb: !!form.querySelector("[data-pay]"), timer: 0, seq: 0, plan: null
    };
    card.incCtl = ctl;
    const pay = () => metas.map((meta) => incPayMeta(meta, ctl.payBnb));
    const typed = (i) => parseAmount(inputs[i].value, metas[i].decimals);
    const maxFor = (i) => {
      const bal = ctl.balances[i];
      if (bal == null) return null;
      if (pay()[i].native) {
        const reserve = GAS_RESERVE_WEI + NATIVE_VALUE_BUFFER;
        return bal > reserve ? bal - reserve : 0n;
      }
      return bal;
    };
    const relink = () => {
      if (!ctl.sqrt) return;
      const desired = incDesired(position, ctl.sqrt, ctl.from, typed(0), typed(1));
      [0, 1].forEach((i) => {
        const needed = i === 0 ? ctl.sqrt < getSqrtRatioAtTick(position.tickUpper) : ctl.sqrt > getSqrtRatioAtTick(position.tickLower);
        inputs[i].disabled = !needed;
        inputs[i].placeholder = needed ? "0" : "Not needed";
        if (!needed) inputs[i].value = "";
        card.querySelectorAll('[data-fill="' + i + '"]').forEach((chip) => { chip.disabled = !needed; });
      });
      if (!desired || !desired.need0 || !desired.need1) return;
      const other = ctl.from === 0 ? 1 : 0;
      if (String(inputs[ctl.from].value).trim() === "") inputs[other].value = "";
      else {
        const amount = other === 0 ? desired.d0 : desired.d1;
        inputs[other].value = trimUnits(amount, metas[other].decimals);
      }
    };
    const paint = () => {
      const p = pay();
      [0, 1].forEach((i) => {
        card.querySelector('[data-sym="' + i + '"]').textContent = p[i].symbol;
        const img = card.querySelector('[data-box="' + i + '"] img');
        if (img) img.src = p[i].logoURI || "icons/token.svg";
        const balEl = card.querySelector('[data-bal="' + i + '"]');
        const bal = ctl.balances[i];
        balEl.textContent = bal == null ? "—" : fmtAmount(bal, p[i].decimals, 6);
        balEl.title = bal == null ? "" : trimUnits(bal, p[i].decimals) + " " + p[i].symbol;
        setUsd(card.querySelector('[data-usd="add' + i + '"]'), metas[i], typed(i));
      });
      form.querySelectorAll("[data-pay]").forEach((b) => b.setAttribute("aria-pressed", String((b.getAttribute("data-pay") === "bnb") === ctl.payBnb)));
      const sqrtA = getSqrtRatioAtTick(position.tickLower);
      const sqrtB = getSqrtRatioAtTick(position.tickUpper);
      const price = incPriceText(position, ctl.sqrt, ctl.invert);
      card.querySelector('[data-inc="price"]').textContent = price.cur || "—";
      if (ctl.sqrt && ctl.sqrt >= sqrtB) {
        note.textContent = "Out of range: only " + displaySymbol(metas[1]) + " can be added right now. It earns no fees until the price moves back into the range.";
      } else if (ctl.sqrt && ctl.sqrt <= sqrtA) {
        note.textContent = "Out of range: only " + displaySymbol(metas[0]) + " can be added right now. It earns no fees until the price moves back into the range.";
      } else {
        note.textContent = ctl.sqrt ? "Amounts are linked to the live pool price and this position's range." : "Reading the pool price…";
      }
      const check = incButtonState(ctl, typed(0), typed(1));
      const own = sameAddress(state.positionsOwner, state.user);
      const signOk = canSign() && own && !state.busy;
      button.textContent = signOk ? check.label : (own ? "Connect a wallet on " + CHAIN.name : "Read-only view");
      button.disabled = !signOk || !check.ok;
      const desired = ctl.sqrt ? incDesired(position, ctl.sqrt, ctl.from, typed(0), typed(1)) : null;
      if (desired && (desired.d0 > 0n || desired.d1 > 0n)) {
        const used = incPulled(ctl.sqrt, sqrtA, sqrtB, desired.d0, desired.d1);
        const after = amountsForLiquidity(ctl.sqrt, sqrtA, sqrtB, position.liquidity + used.liquidity);
        const usd = pairUsd(metas[0], desired.d0, metas[1], desired.d1);
        card.querySelector('[data-inc="value"]').textContent = usd == null ? "—" : approxUsd(usd);
        card.querySelector('[data-inc="after"]').innerHTML = amountsHtml(position, after[0], after[1]);
      } else {
        card.querySelector('[data-inc="value"]').textContent = "—";
        card.querySelector('[data-inc="after"]').textContent = "—";
      }
    };
    ctl.paint = paint;
    const refresh = async () => {
      const seq = ++ctl.seq;
      const [pool, b0, b1] = await Promise.all([
        poolAt(metas[0].address, metas[1].address, position.fee).catch(() => null),
        balanceOf(pay()[0]),
        balanceOf(pay()[1])
      ]);
      if (seq !== ctl.seq || !card.isConnected) return;
      if (pool && pool.sqrtPrice) ctl.sqrt = pool.sqrtPrice;
      ctl.balances = [b0, b1];
      relink();
      paint();
    };
    ctl.refresh = refresh;
    ctl.open = () => {
      refresh();
      clearInterval(ctl.timer);
      ctl.timer = setInterval(() => {
        if (!card.isConnected) { clearInterval(ctl.timer); return; }
        if (!form.classList.contains("open") || document.hidden || state.incWait || state.busy) return;
        refresh();
      }, QUOTE_REFRESH_MS);
    };
    ctl.close = () => clearInterval(ctl.timer);
    ctl.input = () => ({ from: ctl.from, typed0: typed(0), typed1: typed(1), payBnb: ctl.payBnb });
    ctl.apply = (plan) => {
      ctl.sqrt = plan.sqrt;
      inputs[0].value = plan.need0 ? trimUnits(plan.d0, metas[0].decimals) : "";
      inputs[1].value = plan.need1 ? trimUnits(plan.d1, metas[1].decimals) : "";
      relink();
      paint();
    };
    inputs.forEach((input, i) => {
      input.addEventListener("input", () => {
        ctl.from = i;
        relink();
        paint();
      });
    });
    card.querySelectorAll("[data-fill]").forEach((chip) => {
      chip.onclick = () => {
        const i = Number(chip.getAttribute("data-fill"));
        const pct = BigInt(chip.getAttribute("data-fill-pct"));
        const max = maxFor(i);
        if (max == null) return;
        ctl.from = i;
        inputs[i].value = trimUnits(max * pct / 100n, metas[i].decimals);
        relink();
        // MAX: if the linked side is more than the wallet holds, fill from that side instead.
        const other = i === 0 ? 1 : 0;
        const otherMax = maxFor(other);
        if (pct === 100n && otherMax != null && !inputs[other].disabled) {
          const linked = typed(other);
          if (linked != null && linked > otherMax) {
            ctl.from = other;
            inputs[other].value = trimUnits(otherMax, metas[other].decimals);
            relink();
          }
        }
        paint();
      };
    });
    form.querySelectorAll("[data-pay]").forEach((b) => {
      b.onclick = () => {
        const next = b.getAttribute("data-pay") === "bnb";
        if (next === ctl.payBnb) return;
        ctl.payBnb = next;
        ctl.balances = [null, null];
        paint();
        refresh();
      };
    });
    relink();
    paint();
  }

  function incButtonState(ctl, typed0, typed1) {
    const position = ctl.position;
    if (!ctl.sqrt) return { ok: false, label: "Reading pool price…" };
    const desired = incDesired(position, ctl.sqrt, ctl.from, typed0, typed1);
    if (!desired) return { ok: false, label: "Invalid amount" };
    if (desired.d0 === 0n && desired.d1 === 0n) return { ok: false, label: "Enter an amount" };
    const sqrtA = getSqrtRatioAtTick(position.tickLower);
    const sqrtB = getSqrtRatioAtTick(position.tickUpper);
    if (incPulled(ctl.sqrt, sqrtA, sqrtB, desired.d0, desired.d1).liquidity === 0n) return { ok: false, label: "Amount too small" };
    const pay = [incPayMeta(position.meta0, ctl.payBnb), incPayMeta(position.meta1, ctl.payBnb)];
    const amounts = [desired.d0, desired.d1];
    for (const i of [0, 1]) {
      const bal = ctl.balances[i];
      const need = pay[i].native ? nativeWalletNeed(amounts[i]) : amounts[i];
      if (amounts[i] > 0n && bal != null && need > bal) return { ok: false, label: "Insufficient " + pay[i].symbol + " balance" };
    }
    return { ok: true, label: "Review add liquidity" };
  }

  function explainIncrease(error) {
    const parts = [error && error.shortMessage, error && error.reason, error && error.message,
      error && error.info && error.info.error && error.info.error.message];
    const raw = parts.filter(Boolean).join(" ");
    if (/Price slippage check/i.test(raw)) return "The price moved more than your slippage (" + slippageLabel() + ") before the transaction ran. Nothing was deposited. Review the new amounts and try again.";
    if (/Transaction too old/i.test(raw)) return "The " + deadlineAdjective() + " deadline passed. Nothing was deposited. Try again.";
    if (/\bSTF\b/.test(raw)) return "The position manager could not pull a token. Check your balance and the exact approval, then try again.";
    if (/Not approved/i.test(raw)) return "This wallet does not own this position.";
    if (/insufficient funds/i.test(raw)) return "Not enough " + CHAIN.native.symbol + " for this amount" + (NATIVE_VALUE_BUFFER > 0n ? ", the 1 gwei refund buffer, and" : " plus") + " the network fee.";
    return explain(error);
  }

  function incCalls(position, plan) {
    const iface = new ethers.Interface(NPM_ABI);
    const args = [position.tokenId, plan.d0, plan.d1, plan.min0, plan.min1, deadline()];
    if (plan.nativeValue > 0n) {
      const calls = [
        iface.encodeFunctionData("increaseLiquidity", [args]),
        iface.encodeFunctionData("refundETH", [])
      ];
      const value = nativeMsgValue(plan.nativeValue);
      assertNativeBundle(calls, value, iface);
      return { method: "multicall", args: [calls], value: value };
    }
    return { method: "increaseLiquidity", args: [args], value: 0n };
  }

  function incSteps(plan) {
    const steps = plan.approvals.map((a) => ({
      kind: "approve", meta: a.meta, amount: a.amount,
      label: "Approve " + a.meta.symbol + " (exact amount)",
      detail: "Exactly " + trimUnits(a.amount, a.meta.decimals) + " " + a.meta.symbol + " for the position manager " + shortAddr(V3_CONFIG.NonfungiblePositionManager) + ". Not unlimited."
    }));
    steps.push({
      kind: "add",
      label: "Add liquidity",
      detail: plan.nativeValue > 0n
        ? "One transaction that sends " + trimUnits(nativeMsgValue(plan.nativeValue), 18) + " " + CHAIN.native.symbol + (NATIVE_VALUE_BUFFER > 0n
          ? ". The 1 gwei above the deposit is refunded in the same transaction."
          : ". Any " + CHAIN.native.symbol + " it does not use is refunded in the same transaction.")
        : "One transaction. The contract takes at most the amounts shown."
    });
    return steps;
  }

  function paintIncrease(position, plan) {
    const metas = [position.meta0, position.meta1];
    $("incPool").textContent = displaySymbol(metas[0]) + " / " + displaySymbol(metas[1]) + " · " + feeLabel(position.fee) + " · #" + position.tokenId.toString();
    const legs = $("incLegs");
    legs.textContent = "";
    [0, 1].forEach((i) => {
      const amount = i === 0 ? plan.d0 : plan.d1;
      if (amount === 0n) return;
      const leg = document.createElement("div");
      leg.className = "v3-review-leg";
      const k = document.createElement("span");
      k.className = "v3-review-k";
      k.textContent = "You deposit (at most)";
      const amt = document.createElement("div");
      amt.className = "v3-review-amt";
      const strong = document.createElement("strong");
      strong.textContent = fmtAmount(amount, plan.pay[i].decimals, 8);
      strong.title = trimUnits(amount, plan.pay[i].decimals);
      const sym = document.createElement("span");
      sym.textContent = " " + plan.pay[i].symbol;
      amt.append(strong, sym);
      const usd = document.createElement("span");
      usd.className = "v3-usd";
      leg.append(k, amt, usd);
      legs.appendChild(leg);
      setUsd(usd, metas[i], amount);
    });
    const price = incPriceText(position, plan.sqrt, state.posInvert[position.tokenId.toString()] != null
      ? state.posInvert[position.tokenId.toString()] : positionInvert(position));
    $("incPrice").textContent = price.cur || "—";
    const view = price.view;
    $("incRange").textContent = (view ? (view.minIsZero ? "0" : fmtPrice(view.min)) + " – " + (view.maxIsInf ? "∞" : fmtPrice(view.max)) + " " + price.unit : "—")
      + (plan.inRange ? " · In range" : " · Out of range");
    $("incRange").className = plan.inRange ? "v3-impact-ok" : "v3-impact-warn";
    $("incAfter").innerHTML = amountsHtml(position, plan.after[0], plan.after[1]);
    $("incMin").textContent = incAmountsText(position, plan.min0, plan.min1, plan.pay);
    $("incSlip").textContent = slippageLabel() + " · " + deadlineLabel();
    const ol = $("incSteps");
    ol.textContent = "";
    state.incSteps = incSteps(plan);
    state.incSteps.forEach((step, i) => {
      const li = document.createElement("li");
      li.dataset.state = "todo";
      const title = document.createElement("strong");
      title.textContent = "Step " + (i + 1) + " of " + state.incSteps.length + ": " + step.label;
      const detail = document.createElement("span");
      detail.textContent = step.detail;
      li.append(title, detail);
      ol.appendChild(li);
    });
    $("incGas").textContent = plan.approvals.length ? "Shown in your wallet (approval first)" : "Estimating…";
    if (!plan.approvals.length) {
      const seq = String(Date.now());
      $("incGas").dataset.seq = seq;
      const call = incCalls(position, plan);
      const npm = new ethers.Contract(V3_CONFIG.NonfungiblePositionManager, NPM_ABI, state.rpc);
      estimateNetworkFee(() => npm[call.method].estimateGas(...call.args, { from: state.user, value: call.value }))
        .then((text) => { if ($("incGas").dataset.seq === seq) $("incGas").textContent = text; });
    }
  }

  function markIncStep(index, status) {
    const li = $("incSteps").children[index];
    if (li) li.dataset.state = status;
    const step = state.incSteps && state.incSteps[index];
    $("incNow").hidden = !step || status === "done";
    if (step) {
      $("incNow").textContent = "Step " + (index + 1) + " of " + state.incSteps.length + ": " + step.label
        + (status === "active" ? " — confirm in your wallet" : (status === "pending" ? " — waiting for " + CHAIN.name : ""));
    }
  }

  function syncIncConfirm() {
    const confirm = $("incConfirm");
    const plan = state.incPlan;
    const running = !!state.incRunning;
    let label = state.incRetry ? "Try again" : (plan && plan.approvals.length ? "Approve & add liquidity" : "Add liquidity");
    if (plan && plan.short) label = "Insufficient " + plan.short.symbol + " balance";
    if (running) label = "Waiting for wallet…";
    confirm.textContent = label;
    confirm.disabled = running || !!state.incPending || !plan || !!plan.short || plan.liquidity === 0n;
    $("incCancel").disabled = running;
    $("closeInc").disabled = running;
  }

  function closeIncrease(accepted) {
    if (state.incRunning && !accepted) return;
    if (!state.incWait) return;
    const resolve = state.incWait;
    state.incWait = null;
    resolve(accepted);
  }

  function incSetPending(next) {
    state.incPending = next;
    $("incUpdatedText").textContent = "Price updated — review amounts: "
      + incAmountsText(state.incPosition, next.d0, next.d1, next.pay)
      + (next.inRange === state.incPlan.inRange ? "." : (next.inRange ? ". The position is back in range." : ". The position is now out of range."));
    $("incUpdated").hidden = false;
    syncIncConfirm();
  }

  // Review and run "Add liquidity". Resolves true when the deposit is confirmed.
  async function increasePosition(position, card) {
    const ctl = card.incCtl;
    if (!ctl) throw new Error("Open the Add liquidity form first.");
    const pool = await poolAt(position.meta0.address, position.meta1.address, position.fee);
    if (!pool || !pool.sqrtPrice) throw new Error("The pool price could not be read.");
    let plan = await planIncrease(position, ctl.input(), pool.sqrtPrice);
    if (plan.error) throw new Error(plan.error);
    if (plan.liquidity === 0n) throw new Error("Those amounts do not add liquidity at the current price.");
    state.incPosition = position;
    state.incPlan = plan;
    state.incPending = null;
    state.incRetry = false;
    state.incRunning = false;
    ctl.apply(plan);
    paintIncrease(position, plan);
    $("incUpdated").hidden = true;
    $("incWarn").hidden = true;
    $("incNow").hidden = true;
    $("incAccept").onclick = () => {
      if (!state.incPending) return;
      state.incPlan = state.incPending;
      state.incPending = null;
      $("incUpdated").hidden = true;
      ctl.apply(state.incPlan);
      paintIncrease(position, state.incPlan);
      syncIncConfirm();
      $("incConfirm").focus();
    };
    syncIncConfirm();
    $("incModal").classList.add("open");
    let checking = false;
    clearInterval(state.incTimer);
    state.incTimer = setInterval(async () => {
      if (checking || state.incRunning || document.hidden || !state.incWait) return;
      checking = true;
      try {
        const latest = await poolAt(position.meta0.address, position.meta1.address, position.fee);
        const base = state.incPending || state.incPlan;
        if (latest && latest.sqrtPrice && state.incWait && !state.incRunning) {
          const moved = incMovePpm(base.sqrt, latest.sqrtPrice) > INC_PRICE_MOVE_PPM;
          const next = await planIncrease(position, { from: base.from, typed0: base.d0, typed1: base.d1, payBnb: base.payBnb }, moved ? latest.sqrtPrice : base.sqrt);
          if (!next.error && state.incWait && !state.incRunning) {
            if (moved || next.inRange !== base.inRange) incSetPending(next);
            else if (!state.incPending) {
              // Same price: refresh balances, allowances and steps quietly.
              state.incPlan = next;
              paintIncrease(position, next);
              syncIncConfirm();
            }
          }
        }
      } catch (error) {
        // Keep the shown amounts; the minimums still protect the deposit on-chain.
      } finally {
        checking = false;
      }
    }, QUOTE_REFRESH_MS);
    try {
      for (;;) {
        const go = await new Promise((resolve) => { state.incWait = resolve; });
        if (!go) throw new Error("Cancelled.");
        state.incRunning = true;
        $("incWarn").hidden = true;
        syncIncConfirm();
        try {
          const done = await runIncrease(position);
          if (done) return true;
        } catch (error) {
          state.incRetry = true;
          const text = explainFor(error, [position.meta0, position.meta1], explainIncrease(error));
          $("incWarn").textContent = text;
          $("incWarn").hidden = false;
          setStatus("positionStatus", "Failed: " + text);
          const active = $("incSteps").querySelector('[data-state="active"],[data-state="pending"]');
          if (active) active.dataset.state = "failed";
          $("incNow").hidden = true;
        } finally {
          state.incRunning = false;
          syncIncConfirm();
        }
      }
    } finally {
      clearInterval(state.incTimer);
      state.incTimer = 0;
      state.incWait = null;
      state.incRunning = false;
      $("incModal").classList.remove("open");
    }
  }

  // One attempt: exact approvals, fresh price check, simulation, then the deposit.
  // Returns false when the price moved and the user has to accept new amounts first.
  async function runIncrease(position) {
    const spender = V3_CONFIG.NonfungiblePositionManager;
    let plan = state.incPlan;
    await ensureChain();
    // Re-read allowances: an earlier attempt may already have approved.
    plan = await planIncrease(position, { from: plan.from, typed0: plan.d0, typed1: plan.d1, payBnb: plan.payBnb }, plan.sqrt);
    if (plan.error) throw new Error(plan.error);
    if (plan.short) throw new Error("Insufficient " + plan.short.symbol + " balance.");
    state.incPlan = plan;
    paintIncrease(position, plan);
    for (let i = 0; i < plan.approvals.length; i++) {
      const approval = plan.approvals[i];
      markIncStep(i, "active");
      const ok = await ensureAllowance(approval.meta, approval.amount, spender, "positionStatus", {
        preconfirmed: true,
        onPending: () => markIncStep(i, "pending")
      });
      if (!ok) throw new Error("Approval cancelled.");
      markIncStep(i, "done");
    }
    const addIndex = plan.approvals.length;
    await ensureChain();
    const pool = await poolAt(position.meta0.address, position.meta1.address, position.fee);
    if (!pool || !pool.sqrtPrice) throw new Error("The pool price could not be read.");
    if (incMovePpm(plan.sqrt, pool.sqrtPrice) > INC_PRICE_MOVE_PPM) {
      const next = await planIncrease(position, { from: plan.from, typed0: plan.d0, typed1: plan.d1, payBnb: plan.payBnb }, pool.sqrtPrice);
      if (!next.error && (next.inRange !== plan.inRange || next.d0 !== plan.d0 || next.d1 !== plan.d1 || next.approvals.length)) {
        incSetPending(next);
        $("incNow").hidden = true;
        return false;
      }
    }
    const call = incCalls(position, plan);
    const reader = new ethers.Contract(spender, NPM_ABI, state.rpc);
    await withTimeout(reader[call.method].staticCall(...call.args, { from: state.user, value: call.value }), RPC_TIMEOUT_MS, "Simulation timed out. Try again.");
    markIncStep(addIndex, "active");
    const npm = new ethers.Contract(spender, NPM_ABI, state.signer);
    setStatus("positionStatus", "Waiting for signature…");
    const tx = await npm[call.method](...call.args, { value: call.value });
    markIncStep(addIndex, "pending");
    setStatus("positionStatus", "Pending…", tx.hash);
    await withTimeout(tx.wait(), TX_WAIT_TIMEOUT_MS, "Add liquidity confirmation timed out. Check " + CHAIN.explorerName + ".");
    markIncStep(addIndex, "done");
    setStatus("positionStatus", "Confirmed. Liquidity added.", tx.hash);
    await refreshBalances();
    return true;
  }

  async function onPositionAction(position, action, card) {
    if (action === "add" || action === "remove") {
      const form = card.querySelector('[data-form="' + action + '"]');
      const other = card.querySelector('[data-form="' + (action === "add" ? "remove" : "add") + '"]');
      other.classList.remove("open");
      form.classList.toggle("open");
      if (card.incCtl) {
        if (action === "add" && form.classList.contains("open")) card.incCtl.open();
        else card.incCtl.close();
      }
      return;
    }
    if (!canSign() || !sameAddress(state.positionsOwner, state.user)) {
      setStatus("positionStatus", "Connect the owner wallet on " + CHAIN.name + " to manage this position.");
      return;
    }
    if (state.busy) return;
    state.busy = true;
    syncPositionButtons();
    let refresh = false;
    try {
      await ensureChain();
      state.txTitle = {
        collect: "Collect fees", burn: "Burn NFT", "confirm-add": "Add liquidity", "confirm-remove": "Remove liquidity"
      }[action] + " · " + displaySymbol(position.meta0) + " / " + displaySymbol(position.meta1) + " #" + position.tokenId.toString();
      const bnbBox = card.querySelector("[data-field=asBnb]");
      if (action === "collect") await collectPosition(position, !!(bnbBox && bnbBox.checked));
      if (action === "burn") await burnPosition(position);
      if (action === "confirm-add") await increasePosition(position, card);
      if (action === "confirm-remove") await decreasePosition(position, card);
      refresh = true;
    } catch (error) {
      if (action === "confirm-add" && error && error.message === "Cancelled.") setStatus("positionStatus", "Add liquidity closed.");
      else if (action !== "confirm-add" || !$("incModal").classList.contains("open")) {
        setStatus("positionStatus", "Failed: " + explainFor(error, [position.meta0, position.meta1], action === "confirm-add" ? explainIncrease(error) : explain(error)));
      }
    } finally {
      state.txTitle = "";
      state.busy = false;
      syncButtons();
      // Cards drawn while busy keep their sign buttons disabled. Reload after busy is cleared.
      if (refresh) await loadPositions();
      else syncPositionButtons();
    }
  }

  function syncPositionButtons() {
    const own = sameAddress(state.positionsOwner, state.user);
    const signOk = canSign() && own && !state.busy;
    document.querySelectorAll("#positionList [data-sign]").forEach((button) => {
      if (button.getAttribute("data-act") === "confirm-add") return;
      button.disabled = !signOk;
      button.title = signOk ? "" : (state.busy ? "Transaction in progress." : (own ? "Connect a wallet on " + CHAIN.name + " to sign." : "Read-only view."));
    });
  }

  async function decreasePosition(position, card) {
    const raw = String(card.querySelector("[data-field=pct]").value).trim();
    if (!/^\d+$/.test(raw)) throw new Error("Enter a whole percent from 1 to 100.");
    const pct = Number(raw);
    if (pct < 1 || pct > 100) throw new Error("Enter a whole percent from 1 to 100.");
    if (position.liquidity === 0n) throw new Error("This position has no liquidity.");
    const collectOut = card.querySelector("[data-field=collectOut]").checked;
    const bnbBox = card.querySelector("[data-field=asBnb]");
    const asBnb = collectOut && !!(bnbBox && bnbBox.checked);
    const burn = collectOut && pct === 100 && card.querySelector("[data-field=burn]").checked;
    if (burn && !window.confirm("Burn NFT #" + position.tokenId.toString() + " after removing all liquidity and collecting? This cannot be undone.")) {
      throw new Error("Cancelled.");
    }
    const liquidity = pct === 100 ? position.liquidity : position.liquidity * BigInt(pct) / 100n;
    if (liquidity === 0n) throw new Error("That percent is too small to remove.");
    await ensureChain();
    const sqrtPrice = await freshSqrtPrice(position);
    const sqrtA = getSqrtRatioAtTick(position.tickLower);
    const sqrtB = getSqrtRatioAtTick(position.tickUpper);
    const [out0, out1] = amountsForLiquidity(sqrtPrice, sqrtA, sqrtB, liquidity);
    const bps = readSlippageBps();
    const min0 = applySlippage(out0, bps);
    const min1 = applySlippage(out1, bps);
    const npm = new ethers.Contract(V3_CONFIG.NonfungiblePositionManager, NPM_ABI, state.signer);
    const decreaseCall = npm.interface.encodeFunctionData("decreaseLiquidity", [[
      position.tokenId, liquidity, min0, min1, deadline()
    ]]);
    setStatus("positionStatus", "Waiting for signature…");
    let tx;
    if (!collectOut) {
      tx = await npm.decreaseLiquidity([position.tokenId, liquidity, min0, min1, deadline()]);
    } else {
      const calls = [decreaseCall];
      const weth0 = isWethAddress(position.meta0.address);
      const weth1 = isWethAddress(position.meta1.address);
      if (asBnb && (weth0 || weth1)) {
        // Collect to the manager (address 0), then unwrap WETH and sweep the other token with minimums.
        calls.push(npm.interface.encodeFunctionData("collect", [[position.tokenId, ethers.ZeroAddress, MAX_UINT128, MAX_UINT128]]));
        calls.push(npm.interface.encodeFunctionData("unwrapWETH9", [weth0 ? min0 : min1, state.user]));
        calls.push(npm.interface.encodeFunctionData("sweepToken", [weth0 ? position.meta1.address : position.meta0.address, weth0 ? min1 : min0, state.user]));
      } else {
        calls.push(npm.interface.encodeFunctionData("collect", [[position.tokenId, state.user, MAX_UINT128, MAX_UINT128]]));
      }
      if (burn) calls.push(npm.interface.encodeFunctionData("burn", [position.tokenId]));
      tx = await npm.multicall(calls);
    }
    setStatus("positionStatus", "Pending…", tx.hash);
    await withTimeout(tx.wait(), TX_WAIT_TIMEOUT_MS, "Remove liquidity confirmation timed out. Check " + CHAIN.explorerName + ".");
    setStatus("positionStatus", collectOut
      ? (burn ? "Confirmed. Tokens sent to your wallet and the NFT was burned." : "Confirmed. Tokens sent to your wallet.")
      : "Confirmed. Collect to receive the tokens.", tx.hash);
    await refreshBalances();
  }

  async function burnPosition(position) {
    if (position.liquidity !== 0n) throw new Error("Remove all liquidity before burning.");
    if (position.fees && (position.fees[0] > 0n || position.fees[1] > 0n)) throw new Error("Collect the remaining tokens before burning.");
    if (!window.confirm("Burn empty NFT #" + position.tokenId.toString() + "? This cannot be undone.")) throw new Error("Cancelled.");
    await ensureChain();
    const npm = new ethers.Contract(V3_CONFIG.NonfungiblePositionManager, NPM_ABI, state.signer);
    setStatus("positionStatus", "Waiting for signature…");
    const tx = await npm.burn(position.tokenId);
    setStatus("positionStatus", "Pending…", tx.hash);
    await withTimeout(tx.wait(), TX_WAIT_TIMEOUT_MS, "Burn confirmation timed out. Check " + CHAIN.explorerName + ".");
    setStatus("positionStatus", "Confirmed. The NFT was burned.", tx.hash);
  }

  async function freshSqrtPrice(position) {
    const pool = await poolAt(position.meta0.address, position.meta1.address, position.fee);
    if (!pool) throw new Error("The pool price could not be read.");
    return pool.sqrtPrice;
  }

  async function collectPosition(position, asBnb) {
    if (position.fees && position.fees[0] === 0n && position.fees[1] === 0n) {
      throw new Error("There are no fees to collect.");
    }
    await ensureChain();
    const npm = new ethers.Contract(V3_CONFIG.NonfungiblePositionManager, NPM_ABI, state.signer);
    const weth0 = isWethAddress(position.meta0.address);
    const weth1 = isWethAddress(position.meta1.address);
    let tx;
    setStatus("positionStatus", "Waiting for signature…");
    const unwrap = asBnb && (weth0 || weth1);
    if (unwrap) {
      // Minimums are the fees read by the static collect call just before.
      const wethMin = position.fees ? (weth0 ? position.fees[0] : position.fees[1]) : 0n;
      const otherMin = position.fees ? (weth0 ? position.fees[1] : position.fees[0]) : 0n;
      const other = weth0 ? position.meta1.address : position.meta0.address;
      // address(0) tells the manager to keep the tokens, so unwrap and sweep can pay the user.
      tx = await npm.multicall([
        npm.interface.encodeFunctionData("collect", [[position.tokenId, ethers.ZeroAddress, MAX_UINT128, MAX_UINT128]]),
        npm.interface.encodeFunctionData("unwrapWETH9", [wethMin, state.user]),
        npm.interface.encodeFunctionData("sweepToken", [other, otherMin, state.user])
      ]);
    } else {
      tx = await npm.collect([position.tokenId, state.user, MAX_UINT128, MAX_UINT128]);
    }
    setStatus("positionStatus", "Pending…", tx.hash);
    await withTimeout(tx.wait(), TX_WAIT_TIMEOUT_MS, "Collect confirmation timed out. Check " + CHAIN.explorerName + ".");
    setStatus("positionStatus", unwrap ? "Confirmed. " + CHAIN.wrapped.symbol + " was paid out as " + CHAIN.native.symbol + "." : "Confirmed.", tx.hash);
    await refreshBalances();
  }

  // ---------------------------------------------------------------------------
  // Local storage: settings, imported tokens and recent transactions. Nothing
  // secret is stored; every value is validated when read back.
  // ---------------------------------------------------------------------------
  function readStore(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function writeStore(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* storage full or blocked */ }
  }

  function saveSettings() {
    writeStore(SETTINGS_KEY, { slipAuto: !!state.slipAuto, slippage: String($("slippageInput").value).slice(0, 8) });
  }

  function restoreSettings() {
    const saved = readStore(SETTINGS_KEY, null);
    if (!saved || typeof saved !== "object") return;
    const input = $("slippageInput");
    const before = input.value;
    state.slipAuto = saved.slipAuto !== false;
    input.value = state.slipAuto ? String(V3_CONFIG.defaultSlippagePercent) : String(saved.slippage || "");
    try {
      readSlippageBps();
    } catch (error) {
      state.slipAuto = true;
      input.value = before;
    }
  }

  function saveImported() {
    writeStore(IMPORTED_KEY, state.tokens.filter((t) => t.imported).slice(0, 30).map((t) => ({
      address: t.address, symbol: t.symbol, name: t.name, decimals: t.decimals
    })));
  }

  function restoreImported() {
    const list = readStore(IMPORTED_KEY, []);
    if (!Array.isArray(list)) return;
    list.slice(0, 30).forEach((item) => {
      if (!item || typeof item.address !== "string" || !ethers.isAddress(item.address)) return;
      const decimals = Number(item.decimals);
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) return;
      const address = ethers.getAddress(item.address);
      if (state.tokens.some((t) => !t.native && t.address.toLowerCase() === address.toLowerCase())) return;
      state.tokens.push({
        native: false,
        imported: true,
        address,
        symbol: String(item.symbol || "TOKEN").slice(0, 16),
        name: String(item.name || "Token").slice(0, 48),
        decimals,
        logoURI: "icons/token.svg"
      });
    });
  }

  function loadRecent() {
    const list = readStore(RECENT_KEY, []);
    if (!Array.isArray(list)) return [];
    return list.filter((x) => x && typeof x.hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(x.hash)).slice(0, 25);
  }

  function saveRecent(list) {
    writeStore(RECENT_KEY, list.slice(0, 25));
  }

  function setRecentStatus(hash, status) {
    const list = loadRecent();
    const item = list.find((x) => x.hash.toLowerCase() === hash.toLowerCase());
    if (!item || item.status === status) return;
    item.status = status;
    saveRecent(list);
    renderRecent();
  }

  const watching = new Set();
  async function watchTx(hash) {
    if (!state.rpc || watching.has(hash)) return;
    watching.add(hash);
    try {
      const receipt = await state.rpc.waitForTransaction(hash, 1, 180000);
      if (receipt) setRecentStatus(hash, receipt.status === 1 ? "confirmed" : "failed");
    } catch (error) {
      // Still pending or RPC hiccup; checked again on next page load.
    } finally {
      watching.delete(hash);
    }
  }

  function trackTx(hash, title) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(hash))) return;
    const list = loadRecent();
    if (list.some((x) => x.hash.toLowerCase() === hash.toLowerCase())) return;
    list.unshift({ hash, title: String(title || "Transaction").slice(0, 120), status: "pending", at: Date.now() });
    saveRecent(list);
    renderRecent();
    watchTx(hash);
  }

  function timeAgo(at) {
    const s = Math.max(0, Math.round((Date.now() - Number(at || 0)) / 1000));
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + " min ago";
    if (s < 86400) return Math.floor(s / 3600) + " h ago";
    return Math.floor(s / 86400) + " d ago";
  }

  function renderRecent() {
    const list = loadRecent();
    $("recentBadge").hidden = !list.some((x) => x.status === "pending");
    const box = $("recentList");
    if (!box) return;
    box.textContent = "";
    if (!list.length) {
      const empty = document.createElement("p");
      empty.className = "v3-note v3-empty-note";
      empty.textContent = "No transactions yet. Swaps, approvals and liquidity changes you make here will show up in this list.";
      box.appendChild(empty);
      $("recentClear").hidden = true;
      return;
    }
    $("recentClear").hidden = false;
    const labels = { pending: "Pending", confirmed: "Confirmed", failed: "Failed" };
    list.forEach((item) => {
      const row = document.createElement("a");
      row.className = "v3-recent-row";
      row.href = V3_CONFIG.explorer + "/tx/" + item.hash;
      row.target = "_blank";
      row.rel = "noopener noreferrer";
      const left = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent = item.title;
      const sub = document.createElement("span");
      sub.className = "v3-small";
      sub.textContent = timeAgo(item.at) + " · " + item.hash.slice(0, 10) + "… ↗";
      left.appendChild(title);
      left.appendChild(sub);
      const badge = document.createElement("span");
      const status = labels[item.status] ? item.status : "pending";
      badge.className = "v3-badge v3-tx-" + status;
      badge.textContent = labels[status];
      row.appendChild(left);
      row.appendChild(badge);
      box.appendChild(row);
    });
  }

  async function recheckRecent() {
    if (!state.rpc) return;
    const pending = loadRecent().filter((x) => x.status === "pending");
    for (const item of pending.slice(0, 10)) {
      try {
        const receipt = await withTimeout(state.rpc.getTransactionReceipt(item.hash), RPC_TIMEOUT_MS, "Receipt timed out.");
        if (receipt) setRecentStatus(item.hash, receipt.status === 1 ? "confirmed" : "failed");
        else watchTx(item.hash);
      } catch (error) {
        // Leave it pending.
      }
    }
  }

  function openRecent() {
    renderRecent();
    $("recentModal").classList.add("open");
  }

  // ---------------------------------------------------------------------------
  // Network selector: opens the same tab on the other network, with the same pair when both tokens exist there.
  // ---------------------------------------------------------------------------
  function twinParam(target, token) {
    if (!token) return null;
    if (token.native) return target.native.symbol;
    if (isWethAddress(token.address)) return target.wrapped.address;
    const key = Object.keys(CHAIN.twins).find((name) => normalizeAddress(CHAIN.twins[name]) === normalizeAddress(token.address));
    return (key && target.twins[key]) || null;
  }

  function networkUrl(target) {
    const params = new URLSearchParams();
    if (TAB_TO_URL[state.tab] && state.tab !== "swap") params.set("tab", TAB_TO_URL[state.tab]);
    const mint = state.tab === "mint";
    const tokenIn = twinParam(target, mint ? state.mintA : state.tokenIn);
    const tokenOut = twinParam(target, mint ? state.mintB : state.tokenOut);
    if (tokenIn && tokenOut) {
      params.set("in", tokenIn);
      params.set("out", tokenOut);
    }
    const query = params.toString();
    return target.page + (query ? "?" + query : "");
  }

  function setupNetworkSelect() {
    const select = $("networkSelect");
    select.textContent = "";
    Object.values(CHAINS).forEach((chain) => {
      if (chain.listed === false && chain !== CHAIN) return;
      const option = document.createElement("option");
      option.value = String(chain.chainId);
      option.textContent = chain.name;
      select.appendChild(option);
    });
    select.value = String(CHAIN.chainId);
    select.onchange = () => {
      const target = Object.values(CHAINS).find((chain) => String(chain.chainId) === select.value);
      if (target && target !== CHAIN) window.location.assign(networkUrl(target));
    };
    // Back/forward can restore the page with the other network still selected.
    window.addEventListener("pageshow", () => { select.value = String(CHAIN.chainId); });
  }

  // ---------------------------------------------------------------------------
  // Deep links: ?tab=swap|positions|new|pools&in=<gas token symbol>&out=0x…&fee=3000
  // Tokens are matched against the loaded list by address, and by symbol where CHAIN.linkBySymbol is set.
  // ---------------------------------------------------------------------------
  const TAB_TO_URL = { swap: "swap", positions: "positions", mint: "new", pools: "pools" };
  const URL_TO_TAB = { swap: "swap", positions: "positions", new: "mint", pools: "pools" };

  function findListedToken(text) {
    const q = String(text || "").trim();
    if (!q) return null;
    if (q.toUpperCase() === CHAIN.native.symbol) return NATIVE;
    if (normalizeAddress(q)) return listedToken(q);
    if (!CHAIN.linkBySymbol) return null;
    return state.tokens.find((token) => !token.native && !token.imported && token.symbol.toUpperCase() === q.toUpperCase()) || null;
  }

  function tokenParam(token) {
    if (!token) return null;
    if (token.native) return CHAIN.native.symbol;
    return CHAIN.linkBySymbol && !token.imported ? token.symbol : token.address;
  }

  function applyDeepLink() {
    let params;
    try { params = new URLSearchParams(window.location.search); } catch (error) { return; }
    const inText = params.get("in");
    const outText = params.get("out");
    const tokenIn = findListedToken(inText);
    const tokenOut = findListedToken(outText);
    const missing = [];
    if (inText && !tokenIn) missing.push(inText);
    if (outText && !tokenOut) missing.push(outText);
    const tab = URL_TO_TAB[String(params.get("tab") || "").toLowerCase()];
    const fee = Number(params.get("fee"));
    const feeOk = fee && state.fees.some((t) => t.fee === fee);
    if (tab === "mint") {
      // ?tab=new&in=A&out=B&fee=500 preselects the pair and fee tier of the New position form.
      if (tokenIn) state.mintA = tokenIn;
      if (tokenOut) state.mintB = tokenOut;
      if (state.mintA && state.mintB && sameToken(state.mintA, state.mintB)) state.mintB = null;
      if (feeOk) {
        state.mintFeePref = fee;
        state.mintFee = fee;
      }
      state.mintPairKey = null;
    } else {
      if (tokenIn) state.tokenIn = tokenIn;
      if (tokenOut) state.tokenOut = tokenOut;
      if (state.tokenIn && state.tokenOut && sameToken(state.tokenIn, state.tokenOut)) state.tokenOut = null;
      if (feeOk) {
        state.feeAuto = false;
        state.fee = fee;
      }
      // A Home preview supplies only an input amount. startData always obtains
      // a new quote. Never import a rate, approval, recipient or slippage.
      const amount = params.get("amount");
      if (tab === "swap" && tokenIn && tokenOut && state.tokenOut &&
          amount && /^\d{1,30}(\.\d{1,36})?$/.test(amount) &&
          tokenIn.decimals <= 36 && parseAmount(amount, tokenIn.decimals) > 0n) {
        state.swapMode = "in";
        $("amountIn").value = amount;
      }
    }
    renderTokenButtons();
    renderFees();
    if (tab && tab !== "swap") showTab(tab);
    if (missing.length) {
      setStatus("swapStatus", "A token in the link is not on the token list. Paste its address in the token selector to review and import it.");
    }
  }

  function syncDeepLink() {
    try {
      const params = new URLSearchParams(window.location.search);
      ["tab", "in", "out", "fee", "amount"].forEach((k) => params.delete(k));
      if (state.tab && state.tab !== "swap") params.set("tab", TAB_TO_URL[state.tab] || "swap");
      if (state.tab === "swap" || !state.tab) {
        const a = tokenParam(state.tokenIn);
        const b = tokenParam(state.tokenOut);
        if (a) params.set("in", a);
        if (b) params.set("out", b);
        if (!state.feeAuto && state.fee != null) params.set("fee", String(state.fee));
      }
      const query = params.toString();
      window.history.replaceState(null, "", window.location.pathname + (query ? "?" + query : "") + window.location.hash);
    } catch (error) {
      // file:// or sandboxed frames may refuse replaceState.
    }
  }

  // ---------------------------------------------------------------------------
  // Pools tab: every listed pair on every enabled tier via factory.getPool.
  // ---------------------------------------------------------------------------
  function poolSkeleton(box) {
    box.textContent = "";
    for (let i = 0; i < 3; i++) {
      const s = document.createElement("div");
      s.className = "v3-pool-card v3-skel-card";
      s.innerHTML = '<span class="v3-skel v3-skel-lg"></span><span class="v3-skel"></span>';
      box.appendChild(s);
    }
  }

  function poolErrorState(box, text) {
    box.textContent = "";
    const div = document.createElement("div");
    div.className = "v3-empty";
    const p = document.createElement("p");
    p.textContent = text;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn-ghost";
    retry.textContent = "Retry";
    retry.onclick = () => loadPools(true);
    div.appendChild(p);
    div.appendChild(retry);
    box.appendChild(div);
  }

  async function loadPools(force) {
    const box = $("poolList");
    if (!allAddressesConfigured()) {
      box.textContent = "";
      const pending = document.createElement("p");
      pending.className = "v3-note";
      pending.textContent = closedMessage();
      box.appendChild(pending);
      return;
    }
    if (!contractsReady() || !state.rpc) {
      poolErrorState(box, "Pools load after the contracts are verified on " + CHAIN.name + ".");
      return;
    }
    if (state.poolsLoaded && !force) return;
    const seq = (state.poolsSeq || 0) + 1;
    state.poolsSeq = seq;
    poolSkeleton(box);
    try {
      if (force || state.feeReadFailed) {
        await loadFees();
        if (state.feeReadFailed) throw new Error("Could not confirm all fee tiers.");
        for (const [key, hit] of poolAddrCache) if (!hit.address) poolAddrCache.delete(key);
      }
      const tokens = state.tokens.filter((t) => !t.native);
      if (tokens.length < 2 || !state.fees.length) throw new Error("Waiting for listed tokens and verified fee tiers.");
      const reqs = [];
      for (let i = 0; i < tokens.length; i++) {
        for (let j = i + 1; j < tokens.length; j++) {
          state.fees.forEach((tier) => reqs.push({ a: tokens[i].address, b: tokens[j].address, fee: tier.fee, tA: tokens[i], tB: tokens[j] }));
        }
      }
      const states = await poolStates(reqs);
      if (seq !== state.poolsSeq) return;
      const found = [];
      states.forEach((pool, i) => {
        if (pool && pool.sqrtPrice > 0n) found.push({ pool, req: reqs[i], pair: alignedPair(reqs[i].tA, reqs[i].tB) });
      });
      const balances = await batchRead(found.flatMap((f) => [
        { target: f.pair.token0, iface: ifaces().erc20, fn: "balanceOf", args: [f.pool.address] },
        { target: f.pair.token1, iface: ifaces().erc20, fn: "balanceOf", args: [f.pool.address] }
      ]));
      await primePrices(found.flatMap((f) => [f.req.tA, f.req.tB]));
      const rows = await Promise.all(found.map(async (f, i) => {
        const b0 = balances[2 * i] ? BigInt(balances[2 * i][0]) : null;
        const b1 = balances[2 * i + 1] ? BigInt(balances[2 * i + 1][0]) : null;
        const valued = b0 != null && b1 != null ? await tvlUsd(f.pair, b0, b1, f.pool.sqrtPrice, f.pool.address) : { usd: null, ownTokens: [] };
        return Object.assign({}, f, { b0, b1, usd: valued.usd, ownTokens: valued.ownTokens || [] });
      }));
      if (seq !== state.poolsSeq) return;
      rows.forEach(applyPublishedRowTvl);
      sortPoolRows(rows);
      state.poolRows = rows;
      renderHero();
      box.textContent = "";
      if (!rows.length) {
        const empty = document.createElement("div");
        empty.className = "v3-empty";
        empty.innerHTML = "<p>No initialized " + CHAIN.name + " V3 pools for the listed tokens yet. Swaps need active liquidity; the first position can initialize and fund a pool.</p>";
        const add = document.createElement("button");
        add.type = "button";
        add.className = "btn-primary";
        add.textContent = "Create a pool";
        add.onclick = () => showTab("mint");
        empty.appendChild(add);
        box.appendChild(empty);
      } else {
        rows.forEach((row) => box.appendChild(poolCard(row)));
      }
      state.poolsLoaded = true;
    } catch (error) {
      if (seq === state.poolsSeq) poolErrorState(box, "Could not read pools from " + CHAIN.name + ": " + explain(error));
      if (state.heroScan && !state.poolRows && !statsFresh()) {
        state.heroScan = false;
        setMetric("heroTvl", "—", "Could not read pools");
      }
    }
  }

  // TVL is live; volumes come from the stats file. A pool without the figure goes last, then TVL decides.
  function sortPoolRows(rows) {
    const by = $("poolSort").value;
    const figure = (row) => {
      if (by === "tvl") return row.usd || 0;
      const daily = poolStats(row.pool.address);
      const volume = daily && (by === "volume7d" ? daily.volume7d : daily.volume24h);
      return volume && Number.isFinite(volume.usd) ? volume.usd : -1;
    };
    rows.sort((x, y) => figure(y) - figure(x) || (y.usd || 0) - (x.usd || 0) || (y.pool.liquidity > x.pool.liquidity ? 1 : -1));
  }

  function poolCard(row) {
    const { pool, pair, req } = row;
    const invert = defaultInvert(pair.meta0, pair.meta1);
    const base = invert ? pair.meta1 : pair.meta0;
    const quote = invert ? pair.meta0 : pair.meta1;
    const card = document.createElement("div");
    card.className = "v3-pool-card";
    const head = document.createElement("div");
    head.className = "v3-pool-head";
    const icons = document.createElement("span");
    icons.className = "v3-pair-icons";
    icons.appendChild(tokenImage(displayToken(base), 28));
    icons.appendChild(tokenImage(displayToken(quote), 28));
    const name = document.createElement("strong");
    name.textContent = displaySymbol(base) + " / " + displaySymbol(quote);
    const fee = document.createElement("span");
    fee.className = "v3-badge";
    fee.textContent = feeLabel(req.fee);
    head.appendChild(icons);
    head.appendChild(name);
    head.appendChild(fee);
    if (pool.liquidity === 0n) {
      const empty = document.createElement("span");
      empty.className = "v3-badge warn";
      empty.textContent = "No active liquidity";
      head.appendChild(empty);
    }
    card.appendChild(head);
    const stats = document.createElement("div");
    stats.className = "v3-pool-stats";
    const stat = (k, v, title, muted) => {
      const d = document.createElement("div");
      const ks = document.createElement("span");
      ks.textContent = k;
      const vs = document.createElement("strong");
      vs.textContent = v;
      if (muted) vs.className = "v3-muted";
      if (title) vs.title = title;
      d.appendChild(ks);
      d.appendChild(vs);
      stats.appendChild(d);
    };
    stat("Price", displayPrice(pool.sqrtPrice, pair.meta0.decimals, pair.meta1.decimals, invert) + " " + displaySymbol(quote) + " per " + displaySymbol(base), "On-chain pool price (slot0)");
    if (row.usd != null) {
      stat("TVL", approxUsd(row.usd), "Tokens held by the pool, valued with on-chain prices");
    }
    else if (row.b0 != null && row.b1 != null) stat("TVL", "Not priced", "No on-chain USD price for these tokens");
    if (row.b0 != null && row.b1 != null) {
      stat("Pool balances", fmtAmount(row.b0, pair.meta0.decimals, 5) + " " + displaySymbol(pair.meta0) + " + " + fmtAmount(row.b1, pair.meta1.decimals, 5) + " " + displaySymbol(pair.meta1));
    }
    const daily = poolStats(pool.address);
    if (daily) {
      stat("24h volume", statsUsd(daily.volume24h.usd), daily.swaps24h + " swaps in the last 24h, " + CHAIN.valueText + ". " + statsAgeText() + ".");
      stat("24h fees", statsUsd(daily.fees24h.usd), "24h volume × " + feeLabel(req.fee) + " fee tier. " + statsAgeText() + ".");
      stat("Volume (7d)", hasUsdField(daily.volume7d) ? statsUsd(daily.volume7d.usd) : "—",
        (Number.isInteger(daily.swaps7d) ? daily.swaps7d + " swaps in the last 7 days, " + CHAIN.valueText + ". " : "7d volume is not in the stats file. ") + statsAgeText() + ".");
      stat("Fees (7d)", hasUsdField(daily.fees7d) ? statsUsd(daily.fees7d.usd) : "—",
        "Each swap's input × " + feeLabel(req.fee) + " fee tier over the last 7 days. " + statsAgeText() + ".");
      stat("Fee APR", aprText(daily) + (aprLowLiq(daily) ? " · low liquidity" : ""), APR_TITLE + (aprLowLiq(daily) ? " " + LOW_LIQ_TEXT + "." : ""));
    } else if (statsDelayed()) {
      const last = poolStatsEntry(pool.address);
      if (last) {
        const label = statsDelayedLabel();
        stat("24h volume", statsUsd(last.volume24h.usd), label + ".", true);
        stat("24h fees", statsUsd(last.fees24h.usd), label + ".", true);
        const delayNote = document.createElement("p");
        delayNote.className = "v3-note";
        delayNote.textContent = label + ". Fee APR is hidden while this data is delayed. Variable, not guaranteed.";
        stats.appendChild(delayNote);
      }
    }
    card.appendChild(stats);
    const ownNote = ownTokenNote(row.ownTokens);
    if (ownNote) card.appendChild(ownNote);
    [pair.meta0, pair.meta1].forEach((token) => {
      const exposure = exposureFor(token);
      if (exposure) card.appendChild(exposureParagraph(token, exposure));
    });
    const actions = document.createElement("div");
    actions.className = "v3-pool-actions";
    const link = document.createElement("a");
    link.href = V3_CONFIG.explorer + "/address/" + pool.address;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Pool on " + CHAIN.explorerName + " ↗";
    const swap = document.createElement("button");
    swap.type = "button";
    swap.className = "btn-ghost";
    swap.textContent = "Swap";
    swap.onclick = () => {
      state.tokenIn = displayToken(base);
      state.tokenOut = displayToken(quote);
      state.swapMode = "in";
      state.feeAuto = true;
      $("amountIn").value = "";
      $("amountOut").value = "";
      renderTokenButtons();
      refreshBalances();
      showTab("swap");
      scheduleQuote();
    };
    const add = document.createElement("button");
    add.type = "button";
    add.className = "btn-primary";
    add.textContent = "Add liquidity";
    add.onclick = () => {
      state.mintA = isWethAddress(base.address) ? NATIVE : displayToken(base);
      state.mintB = isWethAddress(quote.address) ? NATIVE : displayToken(quote);
      state.mintFeePref = req.fee;
      state.mintFee = req.fee;
      state.mintPairKey = null;
      $("mintAmountA").value = "";
      $("mintAmountB").value = "";
      renderTokenButtons();
      refreshBalances();
      showTab("mint");
    };
    actions.appendChild(link);
    if (daily) {
      const calc = document.createElement("button");
      calc.type = "button";
      calc.className = "btn-ghost";
      calc.textContent = "Fee calculator";
      calc.setAttribute("data-v3-calc", pool.address);
      calc.setAttribute("aria-label", "Estimate fees for " + displaySymbol(base) + " / " + displaySymbol(quote) + " " + feeLabel(req.fee));
      actions.appendChild(calc);
    }
    actions.appendChild(swap);
    actions.appendChild(add);
    card.appendChild(actions);
    return card;
  }

  // Shortcuts keep the token shown on the pool card; the wrapped one trades as native where it is shown that way.
  function displayToken(meta) {
    if (CHAIN.wrappedReadsAsNative && meta && meta.address && isWethAddress(meta.address)) return NATIVE;
    return (meta && meta.address && listedToken(meta.address)) || meta;
  }

  // ---------------------------------------------------------------------------
  // Modal accessibility: focus moves into an opened dialog, Tab stays inside,
  // and focus returns to the opener on close.
  // ---------------------------------------------------------------------------
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';

  function visibleFocusables(root) {
    return Array.from(root.querySelectorAll(FOCUSABLE)).filter((el) => el.offsetParent !== null && !el.closest("[hidden]"));
  }

  function setupModalA11y() {
    const openers = new Map();
    document.querySelectorAll(".modal-overlay").forEach((modal) => {
      let wasOpen = modal.classList.contains("open");
      new MutationObserver(() => {
        const open = modal.classList.contains("open");
        if (open === wasOpen) return;
        wasOpen = open;
        if (open) {
          openers.set(modal, document.activeElement);
          setTimeout(() => {
            if (modal.contains(document.activeElement)) return;
            const list = visibleFocusables(modal);
            const target = list.find((el) => el.tagName === "INPUT") || list.find((el) => !el.classList.contains("btn-close")) || list[0];
            if (target) target.focus();
          }, 40);
        } else {
          const back = openers.get(modal);
          openers.delete(modal);
          if (back && typeof back.focus === "function" && document.contains(back)) back.focus();
        }
      }).observe(modal, { attributes: true, attributeFilter: ["class"] });
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Tab") return;
      const modal = Array.from(document.querySelectorAll(".modal-overlay.open")).pop();
      if (!modal) return;
      const list = visibleFocusables(modal);
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (!modal.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  function setupTabKeys() {
    const order = ["tabSwap", "tabPositions", "tabNew", "tabPools"];
    order.forEach((id, i) => {
      $(id).addEventListener("keydown", (event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const next = $(order[(i + (event.key === "ArrowRight" ? 1 : order.length - 1)) % order.length]);
        next.focus();
        next.click();
      });
    });
  }

  function showTab(name) {
    state.tab = name;
    const panels = { swap: "panelSwap", positions: "panelPositions", mint: "panelNew", pools: "panelPools" };
    const tabs = { swap: "tabSwap", positions: "tabPositions", mint: "tabNew", pools: "tabPools" };
    Object.keys(panels).forEach((key) => {
      $(panels[key]).hidden = key !== name;
      $(tabs[key]).setAttribute("aria-selected", key === name ? "true" : "false");
      $(tabs[key]).tabIndex = key === name ? 0 : -1;
    });
    $("panelPositions").classList.toggle("wide", name === "positions");
    if (name === "positions") loadPositions();
    if (name === "mint") scheduleMintPreview();
    if (name === "pools") loadPools(false);
    syncDeepLink();
  }

  function fillFraction(numer, denom) {
    if (state.balances.in == null || !state.tokenIn) {
      setStatus("swapStatus", state.user ? "Balance not loaded yet." : "Connect a wallet to use your balance.");
      return;
    }
    let amount = state.balances.in * BigInt(numer) / BigInt(denom);
    if (state.tokenIn.native && numer === denom) {
      const reserve = isWrap() ? GAS_RESERVE_WEI : GAS_RESERVE_WEI + NATIVE_VALUE_BUFFER;
      amount = state.balances.in > reserve ? state.balances.in - reserve : 0n;
    }
    state.swapMode = "in";
    $("amountIn").value = amount === 0n ? "0" : trimUnits(amount, state.tokenIn.decimals);
    scheduleQuote();
  }

  function setWatch() {
    const text = String($("watchAddress").value).trim();
    const note = $("watchNote");
    if (!text) {
      state.watch = null;
      note.textContent = "";
      loadPositions();
      return;
    }
    if (!ethers.isAddress(text)) {
      note.textContent = "That is not a valid address.";
      return;
    }
    state.watch = ethers.getAddress(text);
    note.textContent = "";
    loadPositions();
  }

  const CONTRACT_NAMES = {
    UniswapV3Factory: "Factory",
    NonfungiblePositionManager: "Position manager (NFT)",
    SwapRouter: "Swap router",
    QuoterV2: "Quoter V2",
    WETH9: CHAIN.wrapped.symbol
  };

  function renderContractLinks() {
    const list = $("contractLinks");
    if (!list || list.childElementCount) return;
    if (!allAddressesConfigured()) {
      if (!state.deployment) {
        const item = document.createElement("li");
        item.textContent = CHAIN.name + " deployment configuration unavailable.";
        list.appendChild(item);
        return;
      }
      ADDRESS_KEYS.forEach((key) => {
        const item = document.createElement("li");
        const name = document.createElement("span");
        name.textContent = (CONTRACT_NAMES[key] || key) + ": ";
        item.appendChild(name);
        if (isSet(V3_CONFIG[key])) {
          const link = document.createElement("a");
          link.href = V3_CONFIG.explorer + "/address/" + V3_CONFIG[key];
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.className = "mono";
          link.textContent = shortAddr(V3_CONFIG[key]) + " ↗";
          link.title = V3_CONFIG[key];
          item.appendChild(link);
        } else {
          const missing = document.createElement("span");
          missing.textContent = "Not published";
          item.appendChild(missing);
        }
        list.appendChild(item);
      });
      return;
    }
    ADDRESS_KEYS.forEach((key) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = CONTRACT_NAMES[key] || key;
      const link = document.createElement("a");
      link.href = V3_CONFIG.explorer + "/address/" + V3_CONFIG[key];
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.className = "mono";
      link.textContent = shortAddr(V3_CONFIG[key]) + " ↗";
      link.title = V3_CONFIG[key];
      link.setAttribute("aria-label", (CONTRACT_NAMES[key] || key) + " " + V3_CONFIG[key] + " on " + CHAIN.explorerName);
      item.appendChild(name);
      item.appendChild(link);
      list.appendChild(item);
    });
  }

  function renderVerifiedStat() {
    renderContractLinks();
    const value = $("statVerified");
    const sub = $("statVerifiedSub");
    $("verifiedChip").hidden = !state.contractsVerified;
    if (state.contractsVerified) {
      value.textContent = ADDRESS_KEYS.length + " / " + ADDRESS_KEYS.length + " verified";
      sub.textContent = "Contract code present at all five addresses. Factory owner was read, and factory() and WETH9() on the router, position manager, and quoter match the deployment factory and canonical " + CHAIN.wrapped.symbol + ".";
    } else if (!allAddressesConfigured()) {
      if (state.closedReason === "pre-deploy") {
        value.textContent = "Not published";
        sub.textContent = CHAIN.name + " V3 contracts are not published. No on-chain calls are made.";
      } else if (state.closedReason === "weth") {
        value.textContent = "Rejected";
        sub.textContent = "Wrapped native must be canonical " + CHAIN.wrapped.symbol + ". No on-chain calls are made.";
      } else {
        value.textContent = "Unavailable";
        sub.textContent = "Required " + CHAIN.name + " contract addresses could not be loaded.";
      }
    } else if (state.verifyingContracts) {
      value.textContent = "Checking…";
      sub.textContent = "Reading " + CHAIN.name;
    } else {
      value.textContent = "Not verified";
      sub.textContent = state.verifyError || "Contracts not ready";
    }
  }

  // Live price of the gas token: slot0 of a SoneVibe DEX V3 pool, then CHAIN.priceFallback if the network has one.
  async function loadOverview() {
    const value = $("statPrice");
    const sub = $("statPriceSub");
    if (!contractsReady() || !state.rpc) {
      value.textContent = "—";
      return;
    }
    const addLink = (href, text) => {
      const link = document.createElement("a");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = text;
      sub.appendChild(link);
    };
    let pool = null;
    let pair = null;
    let referenceFee = null;
    try {
      const wbnb = await tokenMeta(V3_CONFIG.WETH9);
      const candidates = [];
      const stables = CHAIN.reference ? [CHAIN.reference.stable.toLowerCase()] : STABLE_ADDRESSES;
      const tiers = CHAIN.reference ? state.fees.filter((tier) => tier.fee === CHAIN.reference.fee) : state.fees;
      for (const address of stables) {
        const stable = state.tokens.find(t => t.address && t.address.toLowerCase() === address) || await tokenMeta(address);
        const route = alignedPair(stable, wbnb);
        for (const { fee } of tiers) candidates.push({ route, a: route.token0, b: route.token1, fee });
      }
      const pools = await poolStates(candidates);
      pools.forEach((p, i) => {
        if (p && p.sqrtPrice > 0n && p.liquidity > 0n && (!pool || p.liquidity > pool.liquidity)) {
          pool = p;
          pair = candidates[i].route;
          referenceFee = candidates[i].fee;
        }
      });
    } catch (error) {
      pool = null;
    }
    if (pool && pool.sqrtPrice > 0n && pool.liquidity > 0n) {
      state.overviewPool = pool;
      const wbnbIs0 = pair.token0.toLowerCase() === V3_CONFIG.WETH9.toLowerCase();
      const wbnbUsd = priceFloat(pool.sqrtPrice, pair.meta0.decimals, pair.meta1.decimals, !wbnbIs0);
      state.wbnbUsd = Number.isFinite(wbnbUsd) && wbnbUsd > 0 ? wbnbUsd : null;
      const invert = defaultInvert(pair.meta0, pair.meta1);
      value.textContent = state.wbnbUsd ? fmtUsd(state.wbnbUsd) : displayPrice(pool.sqrtPrice, pair.meta0.decimals, pair.meta1.decimals, invert);
      value.title = "On-chain price";
      showPriceChip();
      sub.textContent = "";
      sub.appendChild(document.createTextNode(priceUnit({ symbol: displaySymbol(pair.meta0) }, { symbol: displaySymbol(pair.meta1) }, invert) + " · SoneVibe DEX V3 " + feeLabel(referenceFee) + " pool · "));
      addLink(V3_CONFIG.explorer + "/address/" + pool.address, CHAIN.explorerName + " ↗");
      return;
    }
    state.overviewPool = null;
    state.wbnbUsd = await fallbackNativeUsd().catch(() => null);
    if (state.wbnbUsd) {
      value.textContent = fmtUsd(state.wbnbUsd);
      value.title = "On-chain price";
      showPriceChip();
      sub.textContent = CHAIN.priceFallback.text;
      return;
    }
    value.textContent = "—";
    showPriceChip();
    sub.textContent = CHAIN.noPriceText;
  }

  function bind() {
    $("btnConnect").onclick = (event) => {
      event.stopPropagation();
      if (state.user) $("accountDropdown").classList.toggle("show");
      else openWallet();
    };
    $("btnCopyAddress").onclick = async () => {
      if (!state.user) return;
      try {
        await navigator.clipboard.writeText(state.user);
        $("btnCopyAddress").textContent = "Copied";
      } catch (error) {
        setStatus("swapStatus", "Could not copy the address.");
      }
    };
    $("btnViewExplorer").onclick = () => {
      if (!state.user) return;
      window.open(V3_CONFIG.explorer + "/address/" + state.user, "_blank", "noopener,noreferrer");
    };
    $("btnDisconnect").onclick = async () => {
      const eth = state.eth;
      clearWallet();
      try { if (eth && eth.disconnect) await eth.disconnect(); } catch (error) {}
      window.location.reload();
    };
    $("closeWallet").onclick = () => $("walletModal").classList.remove("open");
    $("closeToken").onclick = () => $("tokenModal").classList.remove("open");
    $("closeApprove").onclick = () => closeApproval(false);
    $("approveCancel").onclick = () => closeApproval(false);
    $("approveConfirm").onclick = () => closeApproval(true);
    $("closeReview").onclick = () => closeReview(false);
    $("reviewCancel").onclick = () => closeReview(false);
    $("reviewConfirm").onclick = () => closeReview(true);
    $("closeInc").onclick = () => closeIncrease(false);
    $("incCancel").onclick = () => closeIncrease(false);
    $("incConfirm").onclick = () => closeIncrease(true);
    $("btnSwitchChain").onclick = async () => {
      try { await switchChain(); } catch (error) { setStatus("swapStatus", explain(error)); }
    };
    $("tabSwap").onclick = () => showTab("swap");
    $("tabPositions").onclick = () => showTab("positions");
    $("tabNew").onclick = () => showTab("mint");
    $("tabPools").onclick = () => showTab("pools");
    $("poolSort").onchange = renderPoolRows;
    $("btnRefreshPools").onclick = () => loadPools(true);
    $("btnRecent").onclick = openRecent;
    $("closeRecent").onclick = () => $("recentModal").classList.remove("open");
    $("recentClear").onclick = () => {
      saveRecent(loadRecent().filter((x) => x.status === "pending"));
      renderRecent();
    };
    $("tokenInBtn").onclick = () => openTokenModal("in");
    $("tokenOutBtn").onclick = () => openTokenModal("out");
    $("mintTokenABtn").onclick = () => openTokenModal("mintA");
    $("mintTokenBBtn").onclick = () => openTokenModal("mintB");
    $("btnSwitchTokens").onclick = () => {
      const next = state.tokenIn;
      state.tokenIn = state.tokenOut || NATIVE;
      state.tokenOut = next;
      // Keep the typed number on the side it moves to, like other DEXes: an exact input becomes an exact output.
      const typedIn = $("amountIn").dataset.full && state.swapMode === "out" ? $("amountIn").dataset.full : $("amountIn").value;
      const typedOut = $("amountOut").dataset.full && state.swapMode === "in" ? $("amountOut").dataset.full : $("amountOut").value;
      $("amountIn").value = typedOut || "";
      $("amountOut").value = typedIn || "";
      delete $("amountIn").dataset.full;
      delete $("amountOut").dataset.full;
      state.swapMode = state.swapMode === "out" ? "in" : "out";
      renderTokenButtons();
      refreshBalances();
      scheduleQuote();
      syncDeepLink();
    };
    $("amountIn").addEventListener("input", () => {
      state.swapMode = "in";
      delete $("amountIn").dataset.full;
      scheduleQuote();
    });
    $("amountOut").addEventListener("input", () => {
      state.swapMode = "out";
      delete $("amountOut").dataset.full;
      scheduleQuote();
    });
    $("quoteClock").onclick = () => runQuote({ silent: true });
    $("btnHalf").onclick = () => fillFraction(1, 2);
    $("btnMax").onclick = () => fillFraction(1, 1);
    $("btnSwapAction").onclick = onSwapClick;
    $("btnMint").onclick = onMintClick;
    $("btnRefreshPositions").onclick = () => loadPositions();
    ["priceMin", "priceMax"].forEach((id) => {
      const which = id === "priceMin" ? "min" : "max";
      $(id).addEventListener("input", () => commitPriceInput(which, false));
      $(id).addEventListener("change", () => commitPriceInput(which, true));
    });
    document.querySelectorAll(".v3-step").forEach((button) => {
      button.onclick = () => stepPrice(button.getAttribute("data-step"), Number(button.getAttribute("data-dir")));
    });
    document.querySelectorAll("[data-fill]").forEach((chip) => {
      chip.onclick = () => fillMint(chip.getAttribute("data-fill"), Number(chip.getAttribute("data-pct")));
    });
    ["A", "B"].forEach((side) => {
      $("mintAmount" + side).addEventListener("input", () => {
        state.mintIndependent = side;
        relinkAmounts();
        scheduleMintPreview();
      });
    });
    $("initPrice").addEventListener("input", () => {
      if (state.rangePreset && state.rangePreset !== "full") applyPresetTicks(state.rangePreset);
      renderRange();
      relinkAmounts();
      scheduleMintPreview();
    });
    $("mintInvertBtn").onclick = toggleMintDirection;
    $("rateDisplay").onclick = () => {
      state.rateFlip = !state.rateFlip;
      renderRate();
    };
    $("btnWatch").onclick = setWatch;
    $("watchAddress").addEventListener("keydown", (event) => {
      if (event.key === "Enter") setWatch();
    });
    document.querySelectorAll("#rangePresetRow [data-range]").forEach((button) => {
      button.onclick = () => applyRangePreset(button.getAttribute("data-range"));
    });
    $("slippageInput").addEventListener("input", () => {
      state.slipAuto = false;
      slippageLabel();
      scheduleQuote();
      scheduleMintPreview();
    });
    document.querySelectorAll("[data-slip]").forEach((button) => {
      button.onclick = () => {
        const v = button.getAttribute("data-slip");
        state.slipAuto = v === "auto";
        $("slippageInput").value = state.slipAuto ? String(V3_CONFIG.defaultSlippagePercent) : v;
        slippageLabel();
        scheduleQuote();
        scheduleMintPreview();
      };
    });
    document.querySelectorAll("[data-open-settings]").forEach((button) => { button.onclick = openSettings; });
    $("closeSettings").onclick = closeSettings;
    $("settingsDone").onclick = closeSettings;
    $("tokenSearch").addEventListener("input", () => renderTokenChoices($("tokenSearch").value));
    document.addEventListener("click", (event) => {
      if (!event.target.closest("#btnConnect") && !event.target.closest("#accountDropdown")) {
        $("accountDropdown").classList.remove("show");
      }
      if (event.target.classList && event.target.classList.contains("modal-overlay")) {
        if (event.target.id === "approveModal") closeApproval(false);
        else if (event.target.id === "reviewModal") closeReview(false);
        else if (event.target.id === "incModal") closeIncrease(false);
        else if (event.target.id === "settingsModal") closeSettings();
        else event.target.classList.remove("open");
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      closeApproval(false);
      closeReview(false);
      closeIncrease(false);
      if ($("settingsModal").classList.contains("open")) closeSettings();
      $("walletModal").classList.remove("open");
      $("tokenModal").classList.remove("open");
      $("recentModal").classList.remove("open");
    });
    setupModalA11y();
    setupTabKeys();
    window.addEventListener("eip6963:announceProvider", listener6963);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
  }

  async function boot() {
    if (typeof ethers === "undefined") {
      $("deployBanner").hidden = false;
      $("deployBanner").textContent = "Wallet library unavailable. Reload to retry; actions are disabled.";
      $("connStatus").textContent = "Ethers library did not load";
      return;
    }
    const mathErrors = checkTickMath();
    state.mathOk = mathErrors.length === 0;
    if (!state.mathOk) {
      $("deployBanner").hidden = false;
      $("deployBanner").textContent = "Price math failed a local check. Actions are off.";
      console.error(mathErrors);
    }
    try {
      await loadDeployment();
    } catch (error) {
      state.deployment = null;
    }
    bind();
    setupNetworkSelect();
    restoreSettings();
    slippageLabel();
    renderWallet();
    renderRecent();
    if (!allAddressesConfigured()) {
      state.verifyingContracts = false;
      state.verifyError = null;
      state.starting = false;
      state.stats = { status: "missing" };
      await loadTokenList();
      state.tokensLoaded = true;
      const hero = $("heroSection");
      if (hero) hero.hidden = true;
      const tiers = $("statTiers");
      if (tiers) tiers.textContent = "—";
      const price = $("statPrice");
      if (price) price.textContent = "";
      showPriceChip();
      renderBanners();
      renderVerifiedStat();
      syncButtons();
      return;
    }
    await startData();
    await restoreWallet();
    renderBanners();
    syncButtons();
    setInterval(quoteTicker, 1000);
    loadStats();
    setInterval(loadStats, 5 * 60 * 1000);
  }

  // Everything that reads the chain on load; safe to run again from "Retry".
  async function startData() {
    if (state.starting) return;
    state.starting = true;
    // 24h volume, fees and APR come only from the same-origin stats file (built from chain logs); TVL is read live.
    state.verifyingContracts = true;
    state.verifyError = null;
    renderBanners();
    renderVerifiedStat();
    try {
      try {
        await connectRpc();
        setStatus("swapStatus", "");
      } catch (error) {
        setStatus("swapStatus", "Public RPC unavailable. Use Retry in the banner above.");
      }
      await verifyMulticall();
      await verifyContracts();
      renderVerifiedStat();
      renderBanners();
      if (!state.tokensLoaded) {
        await loadTokenList();
        state.tokensLoaded = true;
      }
      await loadFees();
      if (!state.linkApplied) {
        state.linkApplied = true;
        applyDeepLink();
      }
      syncButtons();
      state.overviewTask = loadOverview();
      scheduleQuote();
      scheduleMintPreview();
      recheckRecent();
      if (state.tab === "pools") loadPools(true);
    } finally {
      state.starting = false;
      state.verifyingContracts = false;
      renderBanners();
      renderVerifiedStat();
    }
  }

  const api = {
    checkTickMath: checkTickMath,
    getSqrtRatioAtTick: getSqrtRatioAtTick,
    getTickAtSqrtRatio: getTickAtSqrtRatio,
    sqrtPriceFromHuman: sqrtPriceFromHuman,
    roundTicks: roundTicks,
    // Read-only builders, exposed so calldata can be checked with eth_call. They never sign.
    computeTrade: computeTrade,
    buildSwapCalls: buildSwapCalls,
    encodePath: encodePath,
    quoteRoute: quoteRoute,
    findRoute: findRoute,
    nativeMsgValue: nativeMsgValue,
    NATIVE_VALUE_BUFFER: NATIVE_VALUE_BUFFER,
    assertNativeBundle: assertNativeBundle,
    V3_CONFIG: V3_CONFIG
  };
  if (typeof window !== "undefined") window.V3_PAGE = api;
  else globalThis.V3_PAGE = api;

  if (typeof document !== "undefined" && document.getElementById) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }
})();
