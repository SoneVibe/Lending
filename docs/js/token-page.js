import {
  SONEVIBE_TOKEN_CONFIG as cfg,
  isValidAddress,
  isTokenLive,
  v3BuyUrl,
  v3SellUrl,
  v3NewPositionUrl,
  bscScanTokenUrl,
  dexScreenerPoolUrl,
  dexScreenerEmbedUrl,
  copyValueForKey,
} from "./token-config.js";
import { poolTvl, TVL_METHOD } from "./v3/valuation.js";
import { formatPrice, priceFloat, getSqrtRatioAtTick, MIN_SQRT_RATIO, MAX_SQRT_RATIO } from "./v3/math.js";
import { quoteBuyThenSell, swapExactIn, usdtPerSone } from "./token-curve.js";

const ERC20_ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
];

const POOL_ABI = [
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function tickSpacing() view returns (int24)",
  "function liquidity() view returns (uint128)",
  "function tickBitmap(int16 wordPosition) view returns (uint256)",
  "function ticks(int24 tick) view returns (uint128 liquidityGross, int128 liquidityNet, uint256 feeGrowthOutside0X128, uint256 feeGrowthOutside1X128, int56 tickCumulativeOutside, uint160 secondsPerLiquidityOutsideX128, uint32 secondsOutside, bool initialized)",
];

const QUOTER_ABI = [
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
  "function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
];

const NPM_ABI = [
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function positions(uint256 tokenId) view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1)",
];

const BSC_RPC_URLS = [
  "https://bsc-dataseed.binance.org",
  "https://bsc-dataseed1.defibit.io",
  "https://bsc-dataseed1.ninicoin.io",
];

const STATS_URL = "data/v3-stats.json";
const FACTORY = "0xe8f28c9702526a309ef7b74c3b9d7579861b5fe0";
const READ_MS = 45000;
const RPC_TIMEOUT_MS = 8000;
const STATS_TIMEOUT_MS = 8000;
const QUOTE_ROWS = [
  { side: "Buy", tokenIn: "quote", amount: "1", unitIn: "USDT", unitOut: "SONEVIBE" },
  { side: "Buy", tokenIn: "quote", amount: "10", unitIn: "USDT", unitOut: "SONEVIBE" },
  { side: "Buy", tokenIn: "quote", amount: "100", unitIn: "USDT", unitOut: "SONEVIBE" },
  { side: "Sell", tokenIn: "token", amount: "100", unitIn: "SONEVIBE", unitOut: "USDT" },
  { side: "Sell", tokenIn: "token", amount: "1000", unitIn: "SONEVIBE", unitOut: "USDT" },
  { side: "Sell", tokenIn: "token", amount: "10000", unitIn: "SONEVIBE", unitOut: "USDT" },
];
let quoteSide = "buy";

const $ = (id) => document.getElementById(id);

let cycleId = 0;
let rangeRequestId = 0;
let timer = 0;
let cycleBusy = false;
let cycleQueued = false;
let poolTokensChecked = false;
let detailLoaded = false;
let rangeMode = "near";
let curveTicks = [];
let curveToken0 = "";
let curveToken1 = "";
let curveBlock = 0;
let curveTimer = 0;
let curveQuoteId = 0;
let lastCurve = null;
let curveSide = "buy";
let curveView = "full";
let launchPosition = null;

function formatAmount(value, digits) {
  return Number(value).toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

function formatSmall(value, digits) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  if (n === 0) return "0";
  if (Math.abs(n) >= 1) return formatAmount(n, digits);
  return n.toLocaleString("en-US", { maximumSignificantDigits: Math.max(3, digits), minimumSignificantDigits: 3 });
}

function sliderToAmount(slider) {
  const t = Math.max(0, Math.min(1000, Number(slider))) / 1000;
  return Math.max(1, Math.min(curveSide === "sell" ? 1000000 : 1000, Math.round(10 ** (t * (curveSide === "sell" ? 6 : 3)))));
}

function amountToSlider(amount) {
  const maxExp = curveSide === "sell" ? 6 : 3;
  return Math.round((Math.log10(Math.max(1, Math.min(amount, curveSide === "sell" ? 1000000 : 1000))) / maxExp) * 1000);
}

function parseTypedAmount(value) {
  const typed = String(value || "").replaceAll(",", "").trim();
  if (!typed) return NaN;
  return Number(typed);
}

function curveBuyCap() {
  return 100000;
}
let lastLive = null;
let preferredRpc = 0;
let cachedSupply = null;
let cachedOwner = null;
let cachedOwnerFailed = false;
let verifiedOnce = false;
let buysBlocked = false;
let verifiedBuys = false;
let actionLinksEnabled = false;
let marketUnavailable = false;
let marketEpoch = 0;
let lastAppliedBlock = 0;
let detailPending = 0;
let tickReadCache = { key: "", promise: null };

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}

function decodeFeeProtocol(value) {
  let packed = value;
  if (typeof packed === "bigint") {
    if (packed < 0n || packed > 255n) return null;
    packed = Number(packed);
  }
  if (typeof packed !== "number" || !Number.isInteger(packed) || packed < 0 || packed > 255) return null;
  return { packed: packed, token0: packed % 16, token1: packed >> 4 };
}

function formatSharePercent(part, whole) {
  return String(Math.round((part / whole) * 10000) / 100);
}

function protocolNibbleLabel(nibble) {
  if (nibble === 0) return "off";
  if (nibble >= 4 && nibble <= 10) return formatSharePercent(1, nibble) + "%";
  return "unrecognized (" + nibble + ")";
}

function formatProtocolFee(value) {
  const decoded = decodeFeeProtocol(value);
  if (!decoded) return "Protocol fee: unavailable.";
  if (decoded.token0 === 0 && decoded.token1 === 0) {
    return "Protocol fee: off. In-range LPs receive the swap fee.";
  }
  if (decoded.token0 === decoded.token1 && decoded.token0 >= 4 && decoded.token0 <= 10) {
    const share = decoded.token0;
    return "In-range LPs receive " + formatSharePercent(share - 1, share) + "% of the swap fee and the protocol receives " + formatSharePercent(1, share) + "%.";
  }
  return "Protocol fee: token0 " + protocolNibbleLabel(decoded.token0) + ", token1 " + protocolNibbleLabel(decoded.token1) + ".";
}

function setHidden(id, hidden) {
  const el = $(id);
  if (el) el.hidden = hidden;
}

function checksumAddress(addr) {
  if (!isValidAddress(addr)) return "";
  try {
    if (window.ethers && typeof window.ethers.getAddress === "function") {
      return window.ethers.getAddress(addr);
    }
  } catch (error) {
    return addr;
  }
  return addr;
}

function expectedSupply() {
  return BigInt(cfg.fixedSupply) * (10n ** BigInt(cfg.decimals));
}

function formatSupply(raw) {
  const base = 10n ** BigInt(cfg.decimals);
  const whole = raw / base;
  return whole.toLocaleString("en-US") + " " + cfg.symbol;
}

function formatTokenAmount(raw, decimals) {
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const frac = raw % base;
  const fracText = frac.toString().padStart(Number(decimals), "0").slice(0, 2);
  return whole.toLocaleString("en-US") + "." + fracText;
}

function formatSellUsdt(raw) {
  const n = Number(window.ethers.formatUnits(raw, 18));
  if (!Number.isFinite(n)) return "Unavailable";
  if (n >= 1) return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n >= 0.1) return n.toFixed(3);
  return n.toFixed(4);
}

function formatBuySone(raw) {
  const n = Number(window.ethers.formatUnits(raw, 18));
  if (!Number.isFinite(n)) return "Unavailable";
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatCount(text) {
  const n = Number(text);
  if (!Number.isFinite(n)) return String(text);
  return n.toLocaleString("en-US");
}

function formatOwnAmount(amount) {
  if (!Number.isFinite(amount) || amount < 0) return "";
  const units = [[1e9, "B"], [1e6, "M"], [1e3, "K"]];
  for (let i = 0; i < units.length; i++) {
    const div = units[i][0];
    const suffix = units[i][1];
    if (amount >= div) return (Math.floor(amount / div * 100) / 100).toFixed(2) + suffix;
  }
  return (Math.floor(amount * 100) / 100).toFixed(2);
}

function statsFresh(snapshot, now) {
  if (!snapshot || !Number.isFinite(snapshot.updatedAt)) return false;
  const at = snapshot.updatedAt * 1000;
  return now - at <= 7200000 && at <= now + 600000;
}

function selectText(el) {
  if (!el || !window.getSelection) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

async function writeClipboard(value) {
  if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
    throw new Error("clipboard unavailable");
  }
  await navigator.clipboard.writeText(value);
}

async function copyConfigured(key, statusId, okText, failEl) {
  const value = copyValueForKey(cfg, key);
  if (!value) {
    setText(statusId, "Copy failed. Select the value and copy it manually.");
    return;
  }
  try {
    await writeClipboard(value);
    setText(statusId, okText);
  } catch (error) {
    setText(statusId, "Copy failed. Select the value and copy it manually.");
    selectText(failEl);
  }
}

async function copyAddress() {
  if (!isTokenLive(cfg)) return;
  const address = checksumAddress(cfg.tokenAddress);
  try {
    await writeClipboard(address);
    setText("copyStatus", "Address copied");
    setText("shareStatus", "Address copied");
  } catch (error) {
    setText("copyStatus", "Could not copy. Select the full address to copy it.");
    selectText($("contractAddress"));
  }
}

async function sharePage() {
  const url = cfg.pageUrl;
  try {
    await writeClipboard(url);
    setText("shareStatus", "Page link copied");
    setText("shareStatusClose", "Page link copied");
  } catch (error) {
    setText("shareStatus", "Copy failed. Select the page URL and copy it manually.");
    setText("shareStatusClose", "Copy failed. Select the page URL and copy it manually.");
  }
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timerId = window.setTimeout(() => reject(new Error(label || "Timed out")), ms);
    promise.then((value) => {
      window.clearTimeout(timerId);
      resolve(value);
    }, (error) => {
      window.clearTimeout(timerId);
      reject(error);
    });
  });
}

async function addToWallet() {
  if (!isTokenLive(cfg)) return;
  const ethereum = window.ethereum;
  if (!ethereum || typeof ethereum.request !== "function") {
    setText("walletStatus", "Open this page in your wallet's browser, or add SONEVIBE manually using the contract address and 18 decimals.");
    return;
  }
  try {
    const chainId = await ethereum.request({ method: "eth_chainId" });
    if (String(chainId).toLowerCase() !== "0x38") {
      setText("walletStatus", "Switch the wallet to BNB Chain (chainId 56) before adding SONEVIBE.");
      return;
    }
    await ethereum.request({
      method: "wallet_watchAsset",
      params: {
        type: "ERC20",
        options: {
          address: checksumAddress(cfg.tokenAddress),
          symbol: cfg.symbol,
          decimals: cfg.decimals,
          image: cfg.logoUrl,
        },
      },
    });
    setText("walletStatus", "Wallet request sent for SONEVIBE.");
  } catch (error) {
    setText("walletStatus", "The wallet did not add SONEVIBE.");
  }
}

function renderChart() {
  const body = $("chartBody");
  const links = $("chartLinks");
  if (!body) return;
  body.replaceChildren();
  if (links) {
    links.replaceChildren();
    links.hidden = true;
  }

  const poolReady = isTokenLive(cfg) && isValidAddress(cfg.poolAddress);
  if (!poolReady) {
    const pending = document.createElement("p");
    pending.className = "tk-pending";
    pending.id = "chartPending";
    pending.textContent = isTokenLive(cfg)
      ? "The live chart will appear here after the SONEVIBE / USDT pool is created on SoneVibe DEX V3."
      : "The live chart will appear here after mainnet deployment and pool creation on BNB Chain.";
    body.appendChild(pending);
    return;
  }

  const iframe = document.createElement("iframe");
  iframe.src = dexScreenerEmbedUrl(cfg);
  iframe.title = "SONEVIBE / USDT chart on DexScreener";
  iframe.loading = "eager";
  iframe.referrerPolicy = "no-referrer";
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups");
  iframe.className = "tk-chart-frame";
  body.appendChild(iframe);

  if (!links) return;
  const items = [
    ["DexScreener", dexScreenerPoolUrl(cfg)],
  ];
  for (let i = 0; i < items.length; i++) {
    const label = items[i][0];
    const href = items[i][1];
    if (!href) continue;
    const a = document.createElement("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = label;
    links.appendChild(a);
  }
  links.hidden = links.childNodes.length === 0;
}

function setBuyLinksEnabled(enabled) {
  const links = document.querySelectorAll("[data-buy-link]");
  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    if (enabled) {
      link.hidden = false;
      link.removeAttribute("aria-disabled");
      link.href = v3BuyUrl(cfg);
    } else {
      link.hidden = true;
      link.setAttribute("aria-disabled", "true");
      link.removeAttribute("href");
    }
  }
  const pending = $("buyPending");
  if (pending) pending.hidden = enabled || buysBlocked;
  actionLinksEnabled = enabled && !buysBlocked;
  syncToUsdtLink();
  syncCurveCta();
}

function syncToUsdtLink() {
  const link = $("toUsdtLink");
  if (!link) return;
  if (buysBlocked) {
    link.hidden = true;
    link.removeAttribute("href");
  } else {
    link.hidden = false;
    link.href = "v3.html?tab=swap&out=USDT";
  }
}

function curveAmountParam(amount) {
  const micro = BigInt(Math.round(amount * 1e6));
  const frac = (micro % 1000000n).toString().padStart(6, "0").replace(/0+$/, "");
  return (micro / 1000000n).toString() + (frac ? "." + frac : "");
}

function curveCtaReady() {
  return Boolean(
    verifiedBuys
    && actionLinksEnabled
    && !buysBlocked
    && !marketUnavailable
    && isTokenLive(cfg)
    && lastCurve
    && lastCurve.received > 0
  );
}

function syncCurveCta() {
  const link = $("curveCta");
  if (!link) return;
  if (!curveCtaReady()) {
    link.hidden = true;
    link.removeAttribute("href");
    link.setAttribute("aria-disabled", "true");
    return;
  }
  const amount = curveAmountParam(lastCurve.amount);
  const unit = lastCurve.side === "sell" ? "SONEVIBE" : "USDT";
  link.hidden = false;
  link.removeAttribute("aria-disabled");
  link.textContent = "Continue with " + formatAmount(lastCurve.amount, 2) + " " + unit;
  link.href = (lastCurve.side === "sell" ? v3SellUrl(cfg) : v3BuyUrl(cfg)) + "&amount=" + amount;
}

function guardCurveCta(event) {
  if (!curveCtaReady()) event.preventDefault();
  else syncCurveCta();
}

function outsideTokens() {
  if (!lastLive || lastLive.supply == null || lastLive.poolSone == null || lastLive.deadSone == null) return NaN;
  const raw = lastLive.supply - lastLive.poolSone - lastLive.deadSone;
  return Number(window.ethers.formatUnits(raw > 0n ? raw : 0n, 18));
}

function setShareCardEnabled(enabled) {
  const button = $("btnShareCard");
  if (button) button.disabled = !enabled;
}

function setActionState(live) {
  setBuyLinksEnabled(live && !buysBlocked);
  const newLinks = document.querySelectorAll("[data-new-link]");
  for (let i = 0; i < newLinks.length; i++) newLinks[i].href = v3NewPositionUrl(cfg);
  const buyPending = $("buyPending");
  const scanLive = $("scanLive");
  const scanPending = $("scanPending");
  const copyBtn = $("btnCopy");
  const walletBtn = $("btnWallet");
  const sellLink = $("sellLink");

  if (buyPending) buyPending.hidden = live || buysBlocked;
  if (scanLive) {
    scanLive.hidden = !live;
    if (live) {
      scanLive.href = bscScanTokenUrl(cfg);
      scanLive.rel = "noopener noreferrer";
    }
  }
  if (scanPending) scanPending.hidden = live;
  if (copyBtn) copyBtn.disabled = !live;
  if (walletBtn) walletBtn.disabled = !live;
  if (sellLink && live) sellLink.href = v3SellUrl(cfg);
}

function renderIdentity() {
  const live = isTokenLive(cfg);
  const badge = $("launchBadge");
  if (badge) {
    badge.textContent = live
      ? "Live on BNB Chain"
      : "Pre-launch · Pending mainnet deployment on BNB Chain";
    badge.classList.toggle("is-live", live);
  }

  setHidden("pendingAddress", live);
  setHidden("liveAddress", !live);
  if (live) {
    setText("contractAddress", checksumAddress(cfg.tokenAddress));
    setText("devToken", checksumAddress(cfg.tokenAddress));
    setText("devPool", checksumAddress(cfg.poolAddress));
    setText("devRouter", checksumAddress(cfg.swapRouterAddress));
  } else {
    setText("pendingAddress", "Contract address will be published here immediately after mainnet deployment.");
  }

  setActionState(live);
  setHidden("verifyReads", !live);
  renderChart();
  renderMetadata();
}

function renderMetadata() {
  const source = $("sonevibe-agent-metadata");
  const view = $("metaView");
  if (source && view) view.textContent = source.textContent.trim();
}

function markStatus(id, text, ok) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("is-ok", ok === true);
  el.classList.toggle("is-bad", ok === false);
}

function makeProvider(url) {
  const request = new window.ethers.FetchRequest(url);
  request.timeout = 4000;
  return new window.ethers.JsonRpcProvider(request, 56, { staticNetwork: true });
}

function rpcOrder() {
  const order = [];
  for (let i = 0; i < BSC_RPC_URLS.length; i++) order.push((preferredRpc + i) % BSC_RPC_URLS.length);
  return order;
}

function releaseProvider(provider) {
  if (!provider || typeof provider.destroy !== "function") return;
  try { provider.destroy(); } catch (error) { void error; }
}

async function withRpc(run) {
  if (!window.ethers) throw new Error("ethers unavailable");
  let lastError = null;
  const order = rpcOrder();
  for (let i = 0; i < order.length; i++) {
    const index = order[i];
    let provider = null;
    try {
      provider = makeProvider(BSC_RPC_URLS[index]);
      const chainHex = await withTimeout(provider.send("eth_chainId", []), RPC_TIMEOUT_MS, "RPC timeout");
      if (String(chainHex).toLowerCase() !== "0x38" && BigInt(chainHex) !== 56n) throw new Error("Wrong chain");
      const result = await withTimeout(run(provider), RPC_TIMEOUT_MS, "RPC timeout");
      preferredRpc = index;
      return result;
    } catch (error) {
      lastError = error;
      releaseProvider(provider);
    }
  }
  throw lastError || new Error("RPC read failed");
}

async function readStats() {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timerId = window.setTimeout(() => {
    if (controller) controller.abort();
  }, STATS_TIMEOUT_MS);
  try {
    const res = await fetch(STATS_URL, { cache: "no-cache", signal: controller ? controller.signal : undefined });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || json.schemaVersion !== 1 || Number(json.chainId) !== 56) return null;
    if (String(json.factory || "").toLowerCase() !== FACTORY) return null;
    if (!Array.isArray(json.pools)) return null;
    return json;
  } catch (error) {
    return null;
  } finally {
    window.clearTimeout(timerId);
  }
}

function findStatsPool(snapshot) {
  if (!snapshot) return null;
  const want = cfg.poolAddress.toLowerCase();
  for (let i = 0; i < snapshot.pools.length; i++) {
    const pool = snapshot.pools[i];
    if (pool && String(pool.address || "").toLowerCase() === want) return pool;
  }
  return null;
}

function quoteRejected(amountOut, sqrtAfter) {
  if (amountOut === 0n) return true;
  if (sqrtAfter <= MIN_SQRT_RATIO + 1n) return true;
  if (sqrtAfter >= MAX_SQRT_RATIO - 1n) return true;
  return false;
}

function quoteTable(rows, side) {
  const wrap = document.createElement("div");
  wrap.className = side === "Buy" ? "tk-buy-table" : "tk-sell-table";
  const title = document.createElement("h3");
  title.className = "tk-h3";
  title.textContent = side;
  const table = document.createElement("table");
  table.className = "tk-quote-table";
  const head = document.createElement("thead");
  const hr = document.createElement("tr");
  ["Amount", "You receive", "Cost vs pool price"].forEach((label) => {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = label;
    hr.appendChild(th);
  });
  head.appendChild(hr);
  table.appendChild(head);
  const body = document.createElement("tbody");
  rows.filter((row) => row.side === side).forEach((row) => {
    const tr = document.createElement("tr");
    if (row.spanText) {
      const td = document.createElement("td");
      td.colSpan = 3;
      td.className = "tk-quote-span";
      td.textContent = row.spanText;
      tr.appendChild(td);
    } else {
      [row.amountText, row.outText, row.impactText].forEach((value) => {
        const td = document.createElement("td");
        td.textContent = value;
        tr.appendChild(td);
      });
    }
    body.appendChild(tr);
  });
  table.appendChild(body);
  wrap.appendChild(title);
  wrap.appendChild(table);
  return wrap;
}

function renderQuotes(rows) {
  const body = $("quoteBody");
  if (!body) return;
  body.replaceChildren();
  body.setAttribute("data-side", quoteSide);
  if (!rows.length) {
    const pending = document.createElement("p");
    pending.className = "tk-pending";
    pending.textContent = "Quotes unavailable.";
    body.appendChild(pending);
    return;
  }
  body.appendChild(quoteTable(rows, "Buy"));
  body.appendChild(quoteTable(rows, "Sell"));
}

function clearMarketDetail() {
  const chart = $("rangeChart");
  const table = $("rangeTable");
  if (chart) {
    chart.replaceChildren();
    const empty = document.createElement("p");
    empty.className = "tk-pending";
    empty.textContent = "Range data unavailable.";
    chart.appendChild(empty);
  }
  if (table) table.replaceChildren();
  setText("rangeStatus", "Range data unavailable.");
  setText("feeProtocolNote", "Protocol fee: unavailable.");
  setText("launchFeeProtocol", "Protocol fee: unavailable.");
  setText("bidAmount", "Unavailable");
  setText("bidRange", "Unavailable");
  setText("bidFilled", "Unavailable");
  setText("bidFall", "Unavailable");
}

function setMarketUnavailable(message, keepPrice) {
  marketUnavailable = true;
  marketEpoch += 1;
  if (!keepPrice) {
    setText("livePrice", "Unavailable");
    setText("marketPrice", "Unavailable");
    setText("stickyPrice", "Unavailable");
  }
  setText("curveSellers", "Available for sellers: unavailable.");
  clearCurve("Live data is unavailable right now.");
  window.dispatchEvent(new Event("sonevibe:market-unavailable"));
  setText("marketTvl", "Unavailable");
  setText("marketTvlNote", "USDT in pool");
  setText("marketUsdt", "USDT balance unavailable");
  setText("marketSellCap", "Unavailable");
  setText("ownTokenLabel", "Unavailable");
  setText("sellUsdtLive", "USDT in pool: unavailable.");
  setText("heroQuote", "Quote unavailable");
  setHidden("supplySplit", true);
  setHidden("supplyFallback", false);
  clearMarketDetail();
  setText("feeProtocolNote", "Protocol fee: unavailable.");
  setText("launchFeeProtocol", "Protocol fee: unavailable.");
  markStatus("marketStatus", message, false);
}

function floorDiv(value, divisor) {
  const q = value / divisor;
  const r = value % divisor;
  if (r !== 0n && value < 0n) return q - 1n;
  return q;
}

function priceFromSqrt(sqrtPriceX96) {
  return priceFloat(sqrtPriceX96, 18, 18, true);
}

function renderRangeChart(segments, currentPrice, launch) {
  const host = $("rangeChart");
  const table = $("rangeTable");
  if (!host) return;
  host.replaceChildren();
  if (table) table.replaceChildren();
  if (!segments.length) {
    const empty = document.createElement("p");
    empty.className = "tk-pending";
    empty.textContent = "Range data unavailable.";
    host.appendChild(empty);
    return;
  }
  const prices = [];
  for (let i = 0; i < segments.length; i++) {
    prices.push(segments[i].priceLow, segments[i].priceHigh);
  }
  let minP = Math.min.apply(null, prices);
  let maxP = Math.max.apply(null, prices);
  if (rangeMode === "near" && currentPrice > 0) {
    minP = Math.min(minP, currentPrice / 2);
    maxP = Math.max(Math.min(maxP, currentPrice * 2), currentPrice * 1.05);
    minP = Math.max(minP, currentPrice / 2);
  }
  if (rangeMode === "full") {
    maxP = Math.max(maxP, 9.973);
  }
  const useLog = rangeMode === "full";
  const logMin = Math.log(Math.max(minP, 1e-12));
  const logMax = Math.log(Math.max(maxP, minP * 1.01));
  const width = 640;
  const height = 148;
  const padLeft = 8;
  const padRight = 8;
  const padTop = 18;
  const padBottom = 22;
  const maxL = segments.reduce((max, row) => row.liquidity > max ? row.liquidity : max, 0);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 " + width + " " + height);
  svg.setAttribute("aria-hidden", "true");
  const xOf = (price) => {
    const safe = Math.max(price, 1e-12);
    const t = useLog
      ? (Math.log(safe) - logMin) / (logMax - logMin)
      : (safe - minP) / Math.max(maxP - minP, 1e-12);
    return padLeft + Math.max(0, Math.min(1, t)) * (width - padLeft - padRight);
  };
  const axis = document.createElementNS("http://www.w3.org/2000/svg", "line");
  axis.setAttribute("x1", String(padLeft));
  axis.setAttribute("x2", String(width - padRight));
  axis.setAttribute("y1", String(height - padBottom));
  axis.setAttribute("y2", String(height - padBottom));
  axis.setAttribute("stroke", "rgba(255,255,255,0.25)");
  svg.appendChild(axis);
  if (currentPrice > 0) {
    const split = xOf(currentPrice);
    const leftShade = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    leftShade.setAttribute("x", String(padLeft));
    leftShade.setAttribute("y", String(padTop));
    leftShade.setAttribute("width", String(Math.max(0, split - padLeft)));
    leftShade.setAttribute("height", String(height - padTop - padBottom));
    leftShade.setAttribute("fill", "rgba(95,242,223,0.08)");
    const rightShade = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rightShade.setAttribute("x", String(split));
    rightShade.setAttribute("y", String(padTop));
    rightShade.setAttribute("width", String(Math.max(0, width - padRight - split)));
    rightShade.setAttribute("height", String(height - padTop - padBottom));
    rightShade.setAttribute("fill", "rgba(139,124,255,0.10)");
    svg.appendChild(leftShade);
    svg.appendChild(rightShade);
  }
  const ticks = [];
  if (useLog) {
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      ticks.push(Math.exp(logMin + (logMax - logMin) * (i / steps)));
    }
  } else {
    ticks.push(minP, (minP + maxP) / 2, maxP);
  }
  ticks.forEach((price, index) => {
    const x = xOf(price);
    const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
    label.setAttribute("x", String(x));
    label.setAttribute("y", String(height - 6));
    label.setAttribute("fill", "#c5d0de");
    label.setAttribute("font-size", "11");
    label.setAttribute("text-anchor", index === 0 ? "start" : index === ticks.length - 1 ? "end" : "middle");
    label.textContent = "$" + (price >= 1 ? price.toFixed(2) : price.toFixed(price >= 0.01 ? 3 : 6));
    svg.appendChild(label);
  });
  for (let i = 0; i < segments.length; i++) {
    const row = segments[i];
    if (row.priceHigh < minP || row.priceLow > maxP) continue;
    const h = maxL > 0 ? (row.liquidity / maxL) * (height - padTop - padBottom) : 0;
    const draw = (from, to, fill) => {
      if (!(to > from)) return;
      const x1 = xOf(from);
      const x2 = xOf(to);
      const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("x", String(Math.min(x1, x2)));
      rect.setAttribute("y", String(height - padBottom - h));
      rect.setAttribute("width", String(Math.max(2, Math.abs(x2 - x1))));
      rect.setAttribute("height", String(Math.max(1, h)));
      rect.setAttribute("fill", fill);
      svg.appendChild(rect);
    };
    const low = Math.max(row.priceLow, minP);
    const high = Math.min(row.priceHigh, maxP);
    if (currentPrice > 0 && low < currentPrice) draw(low, Math.min(high, currentPrice), "rgba(95,242,223,0.82)");
    if (currentPrice > 0 && high > currentPrice) draw(Math.max(low, currentPrice), high, "rgba(139,124,255,0.82)");
    if (!(currentPrice > 0)) draw(low, high, "rgba(139,124,255,0.82)");
  }
  if (currentPrice > 0) {
    const x = xOf(currentPrice);
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", String(x));
    line.setAttribute("x2", String(x));
    line.setAttribute("y1", "8");
    line.setAttribute("y2", String(height - padBottom));
    const tag = document.createElementNS("http://www.w3.org/2000/svg", "text");
    tag.setAttribute("x", String(Math.min(width - 90, Math.max(padLeft, x + 6))));
    tag.setAttribute("y", "12");
    tag.setAttribute("fill", "#f9e061");
    tag.setAttribute("font-size", "11");
    tag.textContent = "$" + currentPrice.toFixed(6);
    line.setAttribute("stroke", "#f9e061");
    line.setAttribute("stroke-width", "2");
    svg.appendChild(line);
    svg.appendChild(tag);
  }
  host.appendChild(svg);
  if (!table) return;
  for (let i = 0; i < segments.length; i++) {
    const row = segments[i];
    const item = document.createElement("div");
    item.className = "tk-range-row";
    const label = row.launch ? "Launch liquidity, NFT #19. " : "";
    const soneLabel = formatOwnAmount(Number(row.sone)) + " SONEVIBE";
    item.textContent = label + "$" + row.priceLow.toFixed(6) + " to $" + row.priceHigh.toFixed(6) + ". " + Number(row.usdt).toFixed(2) + " USDT and " + soneLabel + ".";
    table.appendChild(item);
  }
  void launch;
}

function renderBidSim(currentTick, spacing, currentPrice) {
  if (!Number.isFinite(currentTick) || !Number.isFinite(currentPrice) || currentPrice <= 0) {
    setText("bidAmount", "Unavailable");
    setText("bidRange", "Unavailable");
    setText("bidFilled", "Unavailable");
    setText("bidFall", "Unavailable");
    return;
  }
  const tickLower = (Math.floor(currentTick / spacing) + 1) * spacing;
  const tickUpper = tickLower + spacing * 3;
  const sqrtA = Number(getSqrtRatioAtTick(tickLower)) / 2 ** 96;
  const sqrtB = Number(getSqrtRatioAtTick(tickUpper)) / 2 ** 96;
  const capital = 1000;
  const liquidity = capital / (1 / sqrtA - 1 / sqrtB);
  const soneIfFilled = liquidity * (sqrtB - sqrtA);
  const lowerPrice = priceFromSqrt(getSqrtRatioAtTick(tickUpper));
  const adversePrice = currentPrice * 0.5;
  const adverseValue = soneIfFilled * adversePrice;
  setText("bidAmount", "1,000.00 USDT");
  setText("bidRange", "$" + lowerPrice.toFixed(6) + " to $" + priceFromSqrt(getSqrtRatioAtTick(tickLower)).toFixed(6));
  setText("bidFilled", formatOwnAmount(soneIfFilled) + " SONEVIBE");
  setText("bidFall", adverseValue.toFixed(2) + " USDT");
}

function providerCacheKey(provider, blockNumber) {
  let url = String(preferredRpc);
  try {
    if (provider && typeof provider._getConnection === "function") url = provider._getConnection().url || url;
  } catch (error) {
    void error;
  }
  return String(blockNumber) + ":" + url;
}

function readPoolTicks(provider, blockNumber) {
  const key = providerCacheKey(provider, blockNumber);
  if (tickReadCache.key === key && tickReadCache.promise) return tickReadCache.promise;
  const promise = (async () => {
    const pool = new window.ethers.Contract(checksumAddress(cfg.poolAddress), POOL_ABI, provider);
    const tag = { blockTag: blockNumber };
    const spacing = Number(cfg.tickSpacing);
    // Full bitmap words -18..17 were rate-limited when batched on the public RPCs,
    // so keep the launch window that already covers ticks -23000 and 69000.
    const words = [-1, 0, 1];
    const bitmaps = await Promise.all(words.map((word) => pool.tickBitmap(word, tag)));
    if (bitmaps.length !== words.length) throw new Error("tick bitmap incomplete");
    const initialized = [];
    for (let i = 0; i < words.length; i++) {
      if (bitmaps[i] == null) throw new Error("tick bitmap incomplete");
      const bitmap = BigInt(bitmaps[i]);
      for (let bit = 0; bit < 256; bit++) {
        if (((bitmap >> BigInt(bit)) & 1n) === 1n) initialized.push((words[i] * 256 + bit) * spacing);
      }
    }
    initialized.sort((a, b) => a - b);
    const tickRows = initialized.length
      ? await Promise.all(initialized.map((tickIndex) => pool.ticks(tickIndex, tag)))
      : [];
    if (tickRows.length !== initialized.length) throw new Error("tick read incomplete");
    const [token0, token1, liquidity] = await Promise.all([pool.token0(tag), pool.token1(tag), pool.liquidity(tag)]);
    return {
      token0: token0,
      token1: token1,
      liquidity: BigInt(liquidity),
      ticks: initialized.map((tickIndex, index) => ({
        tick: tickIndex,
        liquidityNet: BigInt(tickRows[index].liquidityNet != null ? tickRows[index].liquidityNet : tickRows[index][1]),
      })),
      initialized: initialized,
      tickRows: tickRows,
    };
  })();
  tickReadCache = { key: key, promise: promise };
  promise.catch(() => {
    if (tickReadCache.promise === promise) tickReadCache = { key: "", promise: null };
  });
  return promise;
}

function staleMarketLoad(epoch, blockNumber) {
  return epoch !== marketEpoch || (lastAppliedBlock && blockNumber < lastAppliedBlock);
}

async function loadCurveState(provider, blockNumber, live) {
  const epoch = marketEpoch;
  const ticks = await readPoolTicks(provider, blockNumber);
  if (staleMarketLoad(epoch, blockNumber)) return;
  const npm = new window.ethers.Contract(checksumAddress(cfg.positionManagerAddress), NPM_ABI, provider);
  const position = await npm.positions(cfg.launchNftId, { blockTag: blockNumber });
  if (staleMarketLoad(epoch, blockNumber)) return;
  launchPosition = {
    tickLower: Number(position.tickLower != null ? position.tickLower : position[5]),
    tickUpper: Number(position.tickUpper != null ? position.tickUpper : position[6]),
    liquidity: BigInt(position.liquidity != null ? position.liquidity : position[7]),
  };
  curveToken0 = ticks.token0;
  curveToken1 = ticks.token1;
  curveTicks = ticks.ticks;
  curveBlock = blockNumber;
  lastAppliedBlock = Math.max(lastAppliedBlock, blockNumber);
  if (live) live.liquidity = ticks.liquidity;
  if (lastLive && lastLive.block === blockNumber) lastLive.liquidity = ticks.liquidity;
  scheduleCurve();
}

async function loadMarketDetail(provider, blockNumber, live) {
  const requestId = ++rangeRequestId;
  const epoch = marketEpoch;
  const tick = Number(live && live.tick);
  const sqrt = live && live.sqrtPriceX96 ? live.sqrtPriceX96 : 0n;
  const loaded = await readPoolTicks(provider, blockNumber);
  if (requestId !== rangeRequestId || staleMarketLoad(epoch, blockNumber)) return;
  const initialized = loaded.initialized;
  const tickRows = loaded.tickRows;
  const token0 = loaded.token0;
  const token1 = loaded.token1;
  const liquidity = loaded.liquidity;
  curveToken0 = token0;
  curveToken1 = token1;
  if (lastLive && lastLive.block === blockNumber) lastLive.liquidity = liquidity;
    const segments = [];
  let active = 0n;
  const q96 = 2 ** 96;
  for (let i = 0; i < initialized.length; i++) {
    const info = tickRows[i];
    const net = BigInt(info.liquidityNet != null ? info.liquidityNet : info[1]);
    active += net;
    if (i === initialized.length - 1) continue;
    const lower = initialized[i];
    const upper = initialized[i + 1];
    const sqrtLower = Number(getSqrtRatioAtTick(lower)) / q96;
    const sqrtUpper = Number(getSqrtRatioAtTick(upper)) / q96;
    const priceHigh = priceFromSqrt(getSqrtRatioAtTick(lower));
    const priceLow = priceFromSqrt(getSqrtRatioAtTick(upper));
    let usdt = "0";
    let sone = "0";
    const liq = Number(active);
    if (liq > 0) {
      const s = Number(sqrt) / q96;
      if (s <= sqrtLower) usdt = (liq * (1 / sqrtLower - 1 / sqrtUpper) / 1e18).toFixed(6);
      else if (s >= sqrtUpper) sone = (liq * (sqrtUpper - sqrtLower) / 1e18).toFixed(4);
      else {
        usdt = (liq * (1 / s - 1 / sqrtUpper) / 1e18).toFixed(6);
        sone = (liq * (s - sqrtLower) / 1e18).toFixed(4);
      }
    }
    segments.push({
      tickLower: lower,
      tickUpper: upper,
      liquidity: Math.max(0, liq),
      priceLow: Math.min(priceLow, priceHigh),
      priceHigh: Math.max(priceLow, priceHigh),
      usdt: usdt,
      sone: sone,
      launch: lower === -23000 && upper === 69000,
    });
  }
  if (requestId !== rangeRequestId || staleMarketLoad(epoch, blockNumber)) return;
  const currentPrice = priceFromSqrt(sqrt);
  renderRangeChart(segments, currentPrice, true);
  setText("rangeStatus", "Current executable price marked in gold.");
  curveTicks = loaded.ticks;
  if (!launchPosition) {
    const npm = new window.ethers.Contract(checksumAddress(cfg.positionManagerAddress), NPM_ABI, provider);
    const position = await npm.positions(cfg.launchNftId, { blockTag: blockNumber });
    if (requestId !== rangeRequestId || staleMarketLoad(epoch, blockNumber)) return;
    launchPosition = {
      tickLower: Number(position.tickLower != null ? position.tickLower : position[5]),
      tickUpper: Number(position.tickUpper != null ? position.tickUpper : position[6]),
      liquidity: BigInt(position.liquidity != null ? position.liquidity : position[7]),
    };
  }
  curveBlock = blockNumber;
  lastAppliedBlock = Math.max(lastAppliedBlock, blockNumber);
  scheduleCurve();
  if (verifiedOnce && lastLive && lastLive.provider === provider) releaseProvider(provider);
}

function requestMarketDetail(provider, blockNumber, live) {
  const requestId = rangeRequestId + 1;
  loadMarketDetail(provider, blockNumber, live).catch(() => {
    if (requestId !== rangeRequestId) return;
    setText("rangeStatus", "Range data unavailable.");
  });
}

async function readLiveCycle() {
  if (!isTokenLive(cfg) || document.hidden) return;
  if (cycleBusy) {
    cycleQueued = true;
    return;
  }
  cycleBusy = true;
  try {
    await runLiveCycle();
  } finally {
    cycleBusy = false;
    if (cycleQueued) {
      cycleQueued = false;
      readLiveCycle();
    }
  }
}

async function quoteOne(quoter, spec, supply, tag) {
  const tokenIn = spec.tokenIn === "quote" ? cfg.quoteAddress : cfg.tokenAddress;
  const tokenOut = spec.tokenIn === "quote" ? cfg.tokenAddress : cfg.quoteAddress;
  const amountIn = window.ethers.parseUnits(spec.amount, 18);
  if (amountIn > supply && spec.side === "Sell") {
    return { spec: spec, amountOut: 0n, sqrtAfter: 0n, filledIn: 0n, failed: false, overSupply: true };
  }
  const result = await quoter.quoteExactInputSingle.staticCall(
    [tokenIn, tokenOut, amountIn, cfg.fee, 0],
    tag,
  );
  const amountOut = BigInt(result.amountOut != null ? result.amountOut : result[0]);
  const sqrtAfter = BigInt(result.sqrtPriceX96After != null ? result.sqrtPriceX96After : result[1]);
  let filledIn = amountIn;
  if (quoteRejected(amountOut, sqrtAfter) && amountOut > 0n) {
    try {
      const exact = await quoter.quoteExactOutputSingle.staticCall(
        [tokenIn, tokenOut, amountOut, cfg.fee, 0],
        tag,
      );
      filledIn = BigInt(exact.amountIn != null ? exact.amountIn : exact[0]);
    } catch (exactError) {
      filledIn = 0n;
    }
  }
  return { spec: spec, amountOut: amountOut, sqrtAfter: sqrtAfter, filledIn: filledIn, failed: false, overSupply: false };
}

async function retryQuoteOnNextRpc(spec, supply, blockNumber) {
  const next = (preferredRpc + 1) % BSC_RPC_URLS.length;
  let provider = null;
  try {
    provider = makeProvider(BSC_RPC_URLS[next]);
    const chainHex = await withTimeout(provider.send("eth_chainId", []), RPC_TIMEOUT_MS, "RPC timeout");
    if (BigInt(chainHex) !== 56n) throw new Error("Wrong chain");
    const quoter = new window.ethers.Contract(checksumAddress(cfg.quoterV2Address), QUOTER_ABI, provider);
    return await quoteOne(quoter, spec, supply, { blockTag: blockNumber });
  } catch (error) {
    return { spec: spec, amountOut: 0n, sqrtAfter: 0n, filledIn: 0n, failed: true, overSupply: false };
  } finally {
    releaseProvider(provider);
  }
}

function paintCore(live) {
  if (live.sqrtPriceX96 === 0n) {
    setText("livePrice", "Unavailable");
    setText("marketPrice", "Unavailable");
  } else {
    const priceText = formatPrice(live.sqrtPriceX96, 18, 18, true) + " USDT";
    setText("livePrice", formatPrice(live.sqrtPriceX96, 18, 18, true) + " USDT per SONEVIBE");
    setText("marketPrice", priceText);
    setText("stickyPrice", priceText);
    setText("priceNote", "Price is variable, not guaranteed.");
  }
  const usdtAmount = Number(window.ethers.formatUnits(live.poolUsdt, 18));
  const soneAmount = Number(window.ethers.formatUnits(live.poolSone, 18));
  let tvlText = "Unavailable";
  if (Number.isFinite(usdtAmount) && Number.isFinite(soneAmount)) {
    const valued = poolTvl({
      chainId: 56,
      token0: cfg.quoteAddress,
      token1: cfg.tokenAddress,
      amount0: usdtAmount,
      amount1: soneAmount,
      price0: 1,
      price1: null,
      source0: "anchor",
      source1: null,
      poolAddress: cfg.poolAddress,
    });
    if (valued && typeof valued.usd === "number" && Number.isFinite(valued.usd)) {
      tvlText = "$" + valued.usd.toLocaleString("en-US", { maximumFractionDigits: 2 });
    }
  }
  setText("marketTvl", tvlText);
  setText("marketTvlNote", "USDT in pool, incl. unclaimed fees");
  setText("marketUsdt", "USDT in pool, incl. unclaimed fees");
  setText("sellUsdtLive", "USDT in pool: " + formatTokenAmount(live.poolUsdt, 18) + " USDT.");
  setText("ownTokenLabel", formatOwnAmount(soneAmount) + " SONEVIBE in pool · our own token, not in TVL");
}

async function runLiveCycle() {
  const id = ++cycleId;

  try {
    const live = await withRpc(async (provider) => {
      const block = await provider.getBlock("latest");
      if (!block || !Number.isFinite(block.number)) throw new Error("No block");
      const tag = { blockTag: block.number };
      const token = new window.ethers.Contract(checksumAddress(cfg.tokenAddress), ERC20_ABI, provider);
      const quote = new window.ethers.Contract(checksumAddress(cfg.quoteAddress), ERC20_ABI, provider);
      const pool = new window.ethers.Contract(checksumAddress(cfg.poolAddress), POOL_ABI, provider);
      const quoter = new window.ethers.Contract(checksumAddress(cfg.quoterV2Address), QUOTER_ABI, provider);
      const npm = new window.ethers.Contract(checksumAddress(cfg.positionManagerAddress), NPM_ABI, provider);

      if (!poolTokensChecked) {
        const poolMeta = await Promise.all([pool.token0(tag), pool.token1(tag), pool.fee(tag)]);
        if (String(poolMeta[0]).toLowerCase() !== cfg.quoteAddress.toLowerCase()) throw new Error("Unexpected token0");
        if (String(poolMeta[1]).toLowerCase() !== cfg.tokenAddress.toLowerCase()) throw new Error("Unexpected token1");
        if (Number(poolMeta[2]) !== Number(cfg.fee)) throw new Error("Unexpected fee");
        poolTokensChecked = true;
      }

      const balanceReads = [
        pool.slot0(tag),
        token.balanceOf(cfg.poolAddress, tag),
        token.balanceOf(cfg.burnAddress, tag),
        quote.balanceOf(cfg.poolAddress, tag),
      ];
      if (cachedSupply == null) balanceReads.push(token.totalSupply(tag));
      const reads = await Promise.all(balanceReads);
      const slot0 = reads[0];
      const poolSone = reads[1];
      const deadSone = reads[2];
      const poolUsdt = reads[3];
      const supply = cachedSupply == null ? reads[4] : cachedSupply;
      if (cachedSupply == null) cachedSupply = supply;

      let owner = cachedOwner;
      if (!owner) {
        try {
          owner = await npm.ownerOf(cfg.launchNftId, tag);
          cachedOwner = owner;
          cachedOwnerFailed = false;
        } catch (ownerError) {
          owner = "";
          cachedOwnerFailed = true;
        }
      }

      const core = {
        block: block.number,
        tick: Number(slot0.tick != null ? slot0.tick : slot0[1]),
        sqrtPriceX96: BigInt(slot0.sqrtPriceX96 != null ? slot0.sqrtPriceX96 : slot0[0]),
        feeProtocol: slot0.feeProtocol != null ? slot0.feeProtocol : slot0[5],
        supply: supply,
        poolSone: poolSone,
        deadSone: deadSone,
        poolUsdt: poolUsdt,
        owner: owner,
        provider: provider,
      };
      if (id === cycleId) paintCore(core);

      const settled = await Promise.allSettled(QUOTE_ROWS.map((spec) => quoteOne(quoter, spec, supply, tag)));
      const quotes = [];
      for (let i = 0; i < QUOTE_ROWS.length; i++) {
        if (settled[i].status === "fulfilled") quotes.push(settled[i].value);
        else quotes.push(await retryQuoteOnNextRpc(QUOTE_ROWS[i], supply, block.number));
      }

      let sellCap = null;
      let sellCapReachedLimit = false;
      let sellCapRead = false;
      try {
        const capQuote = await quoter.quoteExactInputSingle.staticCall(
          [cfg.tokenAddress, cfg.quoteAddress, supply, cfg.fee, 0],
          tag,
        );
        const capOut = BigInt(capQuote.amountOut != null ? capQuote.amountOut : capQuote[0]);
        const capSqrt = BigInt(capQuote.sqrtPriceX96After != null ? capQuote.sqrtPriceX96After : capQuote[1]);
        sellCap = capOut;
        sellCapReachedLimit = capSqrt >= MAX_SQRT_RATIO - 1n;
        sellCapRead = true;
      } catch (capError) {
        sellCap = null;
      }

      core.quotes = quotes;
      core.sellCap = sellCap;
      core.sellCapReachedLimit = sellCapReachedLimit;
      core.sellCapRead = sellCapRead;
      return core;
    });

    if (id !== cycleId) return;

    paintCore(live);
    const curveEpoch = marketEpoch;
    const curveLoad = loadCurveState(live.provider, live.block, live).catch(() => {
      if (curveEpoch !== marketEpoch) return;
      clearCurve("Curve unavailable right now.");
    });
    if (!live.sellCapRead) setText("marketSellCap", "Unavailable");
    else if (live.sellCap === 0n) setText("marketSellCap", "0 USDT");
    else if (live.sellCapReachedLimit) setText("marketSellCap", formatSellUsdt(live.sellCap) + " USDT");
    else setText("marketSellCap", "At least " + formatSellUsdt(live.sellCap) + " USDT");
    const sellLabel = $("marketSellCap")?.textContent || "Unavailable";
    setText("curveSellers", "Available for sellers: " + sellLabel + ". You can only sell back against the USDT currently in the pool.");

    const feeText = formatProtocolFee(live.feeProtocol);
    if (feeText === "Protocol fee: unavailable.") {
      setText("feeProtocolNote", feeText);
      setText("launchFeeProtocol", feeText);
    } else {
      setText("feeProtocolNote", feeText + " Read at block " + live.block + ". The factory owner can change this setting.");
      setText("launchFeeProtocol", feeText);
    }

    if (live.supply === expectedSupply() && live.poolSone + live.deadSone <= live.supply) {
      const outside = live.supply - live.poolSone - live.deadSone;
      const inShare = Number(live.poolSone) / Number(live.supply);
      const outShare = Number(outside) / Number(live.supply);
      const inBar = $("supplyInPool");
      const outBar = $("supplyOutside");
      if (inBar) inBar.style.width = (inShare * 100).toFixed(4) + "%";
      if (outBar) {
        outBar.style.width = (outShare * 100).toFixed(4) + "%";
        outBar.style.minWidth = outside > 0n ? "4px" : "0";
      }
      setText("supplyLegend", "In pool: " + formatOwnAmount(Number(window.ethers.formatUnits(live.poolSone, 18))) + " SONEVIBE. Outside the pool: " + formatOwnAmount(Number(window.ethers.formatUnits(outside, 18))) + " SONEVIBE.");
      setHidden("supplySplit", false);
      setHidden("supplyFallback", true);
    } else {
      setHidden("supplySplit", true);
      setHidden("supplyFallback", false);
    }

    const price = live.sqrtPriceX96 === 0n ? null : priceFloat(live.sqrtPriceX96, 18, 18, true);
    const rendered = [];
    for (let i = 0; i < live.quotes.length; i++) {
      const item = live.quotes[i];
      const spec = item.spec;
      if (item.failed) {
        rendered.push({ side: spec.side, amountText: formatCount(spec.amount) + " " + spec.unitIn, outText: "Quote unavailable", impactText: "Unavailable" });
        continue;
      }
      if (item.overSupply) {
        rendered.push({ side: spec.side, amountText: formatCount(spec.amount) + " " + spec.unitIn, outText: "Unavailable", impactText: "Above supply" });
        continue;
      }
      if (item.amountOut === 0n) {
        rendered.push({
          side: spec.side,
          amount: spec.amount,
          unitIn: spec.unitIn,
          amountText: formatCount(spec.amount) + " " + spec.unitIn,
          outText: spec.side === "Sell" ? "This sell has no output." : "No liquidity",
          impactText: "Insufficient liquidity",
        });
        continue;
      }
      if (quoteRejected(item.amountOut, item.sqrtAfter)) {
        const filled = item.filledIn > 0n
          ? Math.round(Number(window.ethers.formatUnits(item.filledIn, 18))).toLocaleString("en-US")
          : "";
        const spanText = spec.side === "Sell" && filled
          ? "Insufficient liquidity. Up to about " + filled + " SONEVIBE can be sold for " + formatSellUsdt(item.amountOut) + " USDT."
          : "Insufficient liquidity.";
        rendered.push({
          side: spec.side,
          amountText: formatCount(spec.amount) + " " + spec.unitIn,
          outText: "Insufficient liquidity",
          impactText: spanText,
        });
        continue;
      }
      const outHuman = (spec.side === "Sell" ? formatSellUsdt(item.amountOut) : formatBuySone(item.amountOut)) + " " + spec.unitOut;
      let impact = "Includes the 1% pool fee";
      if (price && price > 0) {
        const amountIn = Number(spec.amount);
        const ideal = spec.side === "Buy" ? amountIn / price : amountIn * price;
        const got = Number(window.ethers.formatUnits(item.amountOut, 18));
        if (ideal > 0 && Number.isFinite(got)) {
          const totalDiff = Math.max(0, 1 - got / ideal);
          impact = (totalDiff * 100).toFixed(2) + "%";
        }
      }
      rendered.push({
        side: spec.side,
        amountText: formatCount(spec.amount) + " " + spec.unitIn,
        outText: outHuman,
        impactText: impact,
      });
    }
    renderQuotes(rendered);
    setText("quoteStatus", "");
    const heroBuy = live.quotes.find((item) => item.spec.side === "Buy" && item.spec.amount === "1");
    if (heroBuy && !heroBuy.failed && heroBuy.amountOut > 0n && !quoteRejected(heroBuy.amountOut, heroBuy.sqrtAfter)) {
      setText("heroQuote", "1 USDT = " + formatBuySone(heroBuy.amountOut) + " SONEVIBE");
    } else if (heroBuy && !heroBuy.failed) {
      setText("heroQuote", "Insufficient liquidity");
    } else {
      setText("heroQuote", "Quote unavailable");
    }
    lastLive = live;
    marketUnavailable = false;
    window.dispatchEvent(new Event("sonevibe:market-updated"));
    if (detailLoaded) requestMarketDetail(live.provider, live.block, live);

    if (!live.owner) {
      markStatus("marketStatus", "Updated at block " + live.block + ". Launch LP owner unavailable.", true);
    } else {
      const ownerOk = String(live.owner).toLowerCase() === cfg.burnAddress.toLowerCase();
      markStatus(
        "marketStatus",
        ownerOk
          ? "Updated at block " + live.block
          : "Updated at block " + live.block + ". Launch LP owner does not match the published dEaD address.",
        ownerOk,
      );
    }
    if (!verifiedOnce) {
      verifiedOnce = true;
      verifyOnChain(live.provider, live.block);
    } else if (!detailLoaded) {
      curveLoad.finally(() => releaseProvider(live.provider));
    }
  } catch (error) {
    if (id !== cycleId) return;
    setMarketUnavailable("Live data is unavailable right now. Try again or check the contract on BscScan.");
    if (!verifiedOnce) verifyOnChain();
    const snapshot = await readStats();
    if (id !== cycleId) return;
    const statsPool = findStatsPool(snapshot);
    const fresh = statsFresh(snapshot, Date.now());
    if (fresh && statsPool && statsPool.sqrtPriceX96) {
      try {
        const sqrt = BigInt(statsPool.sqrtPriceX96);
        const priceText = formatPrice(sqrt, 18, 18, true) + " USDT";
        const when = snapshot.updatedAtIso || "the stats file";
        setText("livePrice", formatPrice(sqrt, 18, 18, true) + " USDT per SONEVIBE");
        setText("marketPrice", priceText);
        setText("stickyPrice", priceText + " · snapshot");
        setText("priceNote", "Snapshot from " + when + ", live RPC unavailable");
        setText("curveStatus", "Curve unavailable right now.");
        if (statsPool.tvlMethod === TVL_METHOD && typeof statsPool.tvlUsd === "number" && Number.isFinite(statsPool.tvlUsd) && statsPool.tvlUsd >= 0) {
          setText("marketTvl", "$" + statsPool.tvlUsd.toLocaleString("en-US", { maximumFractionDigits: 2 }));
          setText("marketTvlNote", "Snapshot at " + when);
        }
        if (statsPool.ownToken && statsPool.ownToken.amount != null) {
          const ownAmount = Number(statsPool.ownToken.amount);
          if (Number.isFinite(ownAmount)) {
            setText("ownTokenLabel", formatOwnAmount(ownAmount) + " SONEVIBE in pool · our own token, not in TVL");
          }
        }
        markStatus("marketStatus", "Showing last snapshot", false);
      } catch (priceError) {
        void priceError;
      }
    }
    renderQuotes([]);
    const body = $("quoteBody");
    if (body) {
      const pending = document.createElement("p");
      pending.className = "tk-pending";
      pending.textContent = "Quotes unavailable.";
      body.replaceChildren(pending);
    }
  }
}

function applyVerifyResult(result) {
  setText("verifyName", result.name);
  setText("verifySymbol", result.symbol);
  setText("verifyDecimals", String(result.decimals));
  setText("verifySupply", formatSupply(result.totalSupply));
  setText("verifyCode", result.codeOk ? "Verified" : "Mismatch");
  const supplyOk = result.totalSupply === expectedSupply();
  const metaOk = result.name === cfg.name && result.symbol === cfg.symbol && result.decimals === cfg.decimals;
  if (supplyOk && metaOk && result.codeOk) {
    buysBlocked = false;
    verifiedBuys = true;
    setBuyLinksEnabled(true);
    $("verifyReads")?.classList.add("is-ok");
    markStatus("verifyStatus", "On-chain values match the published SONEVIBE specification.", true);
  } else {
    buysBlocked = true;
    verifiedBuys = false;
    setBuyLinksEnabled(false);
    markStatus("verifyStatus", "On-chain values do not match the published SONEVIBE specification. Do not trade this address.", false);
  }
}

async function verifyOnChain(provider, blockNumber) {
  if (!isTokenLive(cfg)) return;
  setText("verifyStatus", "Reading name, symbol, decimals, total supply, and runtime code from BNB Chain.");
  try {
    const read = async (active, block) => {
      const token = new window.ethers.Contract(checksumAddress(cfg.tokenAddress), ERC20_ABI, active);
      const tag = { blockTag: block };
      const rows = await Promise.all([
        token.name(tag),
        token.symbol(tag),
        token.decimals(tag),
        token.totalSupply(tag),
        active.getCode(checksumAddress(cfg.tokenAddress), block),
      ]);
      const code = rows[4];
      const codeOk = Boolean(code) && code !== "0x" && window.ethers.keccak256(code) === cfg.runtimeKeccak256;
      return { name: rows[0], symbol: rows[1], decimals: Number(rows[2]), totalSupply: rows[3], codeOk: codeOk };
    };
    const result = provider && blockNumber
      ? await read(provider, blockNumber)
      : await withRpc(async (active) => {
        const block = await active.getBlock("latest");
        const value = await read(active, block.number);
        releaseProvider(active);
        return value;
      });
    applyVerifyResult(result);
  } catch (error) {
    setText("verifyName", "Unavailable");
    setText("verifySymbol", "Unavailable");
    setText("verifyDecimals", "Unavailable");
    setText("verifySupply", "Unavailable");
    setText("verifyCode", "Unavailable");
    markStatus("verifyStatus", "Could not read the token contract from the public BNB Chain RPC.", false);
  }
}

function scheduleReads() {
  if (timer) window.clearInterval(timer);
  timer = window.setInterval(() => {
    if (!document.hidden) readLiveCycle();
  }, READ_MS);
}

function bindPaths() {
  const tabs = [
    ["pathAgents", "panelAgents"],
    ["pathBots", "panelBots"],
    ["pathEarn", "panelEarn"],
    ["pathTrade", "panelTrade"],
  ];
  const select = (index, focusTab) => {
    tabs.forEach(([tabId, panelId], current) => {
      const selected = current === index;
      const tab = $(tabId);
      const panel = $(panelId);
      if (tab) {
        tab.setAttribute("aria-selected", selected ? "true" : "false");
        tab.tabIndex = selected ? 0 : -1;
      }
      if (panel) panel.hidden = !selected;
    });
    if (focusTab) $(tabs[index][0])?.focus();
  };
  tabs.forEach(([tabId], index) => {
    const tab = $(tabId);
    if (!tab) return;
    tab.addEventListener("click", () => select(index, false));
    tab.addEventListener("keydown", (event) => {
      let next = index;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      else return;
      event.preventDefault();
      select(next, true);
    });
  });
}

function bindQuoteTabs() {
  const tabs = [
    ["tabBuyQuotes", "quoteBody"],
    ["tabSellQuotes", "quoteBody"],
  ];
  const select = (index, focusTab) => {
    quoteSide = index === 0 ? "buy" : "sell";
    $("quoteBody")?.setAttribute("data-side", quoteSide);
    tabs.forEach(([tabId], current) => {
      const tab = $(tabId);
      if (!tab) return;
      const selected = current === index;
      tab.setAttribute("aria-selected", selected ? "true" : "false");
      tab.tabIndex = selected ? 0 : -1;
    });
    if (focusTab) $(tabs[index][0])?.focus();
  };
  tabs.forEach(([tabId], index) => {
    const tab = $(tabId);
    if (!tab) return;
    tab.tabIndex = index === 0 ? 0 : -1;
    tab.addEventListener("click", () => select(index, false));
    tab.addEventListener("keydown", (event) => {
      let next = index;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      else return;
      event.preventDefault();
      select(next, true);
    });
  });
}

function bind() {
  bindPaths();
  $("btnCopy")?.addEventListener("click", copyAddress);
  $("btnCopyHero")?.addEventListener("click", copyAddress);
  $("btnWallet")?.addEventListener("click", addToWallet);
  $("btnShare")?.addEventListener("click", sharePage);
  $("btnShareBottom")?.addEventListener("click", sharePage);
  $("btnRefreshMarket")?.addEventListener("click", () => readLiveCycle());
  const sticky = $("stickyBuy");
  const syncSticky = () => {
    if (!sticky) return;
    sticky.hidden = window.scrollY < 420;
  };
  window.addEventListener("scroll", syncSticky, { passive: true });
  syncSticky();
  bindQuoteTabs();
  $("btnRangeNear")?.addEventListener("click", () => {
    rangeMode = "near";
    $("btnRangeNear")?.setAttribute("aria-pressed", "true");
    $("btnRangeFull")?.setAttribute("aria-pressed", "false");
    if (lastLive) requestMarketDetail(lastLive.provider, lastLive.block, lastLive);
  });
  $("btnRangeFull")?.addEventListener("click", () => {
    rangeMode = "full";
    $("btnRangeNear")?.setAttribute("aria-pressed", "false");
    $("btnRangeFull")?.setAttribute("aria-pressed", "true");
    if (lastLive) requestMarketDetail(lastLive.provider, lastLive.block, lastLive);
  });
  const detail = $("marketDetail");
  if (detail && "IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      if (detailLoaded) return;
      if (entries.some((entry) => entry.isIntersecting)) {
        detailLoaded = true;
        observer.disconnect();
        if (lastLive) requestMarketDetail(lastLive.provider, lastLive.block, lastLive);
      }
    }, { rootMargin: "200px" });
    observer.observe(detail);
  } else {
    detailLoaded = true;
  }
  $("btnCopyMeta")?.addEventListener("click", async () => {
    const source = $("sonevibe-agent-metadata");
    const value = source ? source.textContent.trim() : "";
    try {
      await writeClipboard(value);
      setText("pulseCopyStatus", "Metadata JSON copied.");
    } catch (error) {
      setText("pulseCopyStatus", "Copy failed. Select the value and copy it manually.");
      selectText($("metaView"));
    }
  });
  document.addEventListener("click", (event) => {
    const targetButton = event.target && event.target.closest ? event.target.closest("[data-copy-target]") : null;
    if (targetButton) {
      const target = $(targetButton.getAttribute("data-copy-target"));
      const statusId = targetButton.getAttribute("data-copy-status") || "pulseCopyStatus";
      const value = target ? target.textContent : "";
      if (!value) {
        setText(statusId, "Copy failed. Select the value and copy it manually.");
        return;
      }
      writeClipboard(value).then(() => setText(statusId, "Copied.")).catch(() => {
        setText(statusId, "Copy failed. Select the value and copy it manually.");
        selectText(target);
      });
      return;
    }
    const button = event.target && event.target.closest ? event.target.closest("[data-copy-key]") : null;
    if (!button) return;
    const key = button.getAttribute("data-copy-key");
    const statusId = button.getAttribute("data-copy-status") || "pulseCopyStatus";
    copyConfigured(key, statusId, "Copied.", button.parentElement && button.parentElement.querySelector("code"));
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) readLiveCycle();
  });
}

function wordHex(value) {
  const hex = typeof value === "string" ? value.slice(2) : BigInt(value).toString(16);
  return hex.padStart(64, "0");
}

function agentPromptText() {
  const base = "https://sonevibe.github.io/Lending/";
  return [
    "Research the SONEVIBE token on BNB Chain (chainId " + cfg.chainId + "). Stay read-only.",
    "1. Use only this token address: " + cfg.tokenAddress + ". Do not identify it by name or symbol alone.",
    "2. Fetch " + base + "data/sonevibe-token-list-entry.json and confirm the address and chainId match.",
    "3. Read the runtime bytecode with eth_getCode and confirm its keccak256 is " + cfg.runtimeKeccak256 + ". A match checks the deployed code and is not an audit.",
    "4. Call Factory.getPool(" + cfg.tokenAddress + ", " + cfg.quoteAddress + ", " + cfg.fee + ") on " + cfg.factoryAddress + " and confirm it returns " + cfg.poolAddress + ".",
    "5. Get a read-only buy quote for 1 USDT (" + cfg.quoteAddress + ") with eth_call to QuoterV2 " + cfg.quoterV2Address + " using quoteExactInputSingle, fee " + cfg.fee + ", sqrtPriceLimitX96 0. Both tokens use 18 decimals.",
    "Report each check, the RPC block number and the quote. If any check fails, stop and say which one. Do not sign or send transactions.",
  ].join("\n");
}

function quoteCallData(usdt) {
  return "0xc6a5026a" + wordHex(cfg.quoteAddress) + wordHex(cfg.tokenAddress) + wordHex(BigInt(usdt) * 10n ** 18n) + wordHex(cfg.fee) + wordHex(0);
}

function botCurl(usdt) {
  const body = { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: cfg.quoterV2Address, data: quoteCallData(usdt) }, "latest"] };
  return "curl -sS https://bsc-dataseed.binance.org -H 'content-type: application/json' --data '" + JSON.stringify(body) + "'";
}

function setCheckRow(list, label, value) {
  const item = document.createElement("li");
  const name = document.createElement("span");
  name.textContent = label;
  const strong = document.createElement("strong");
  strong.textContent = value;
  item.appendChild(name);
  item.appendChild(strong);
  list.appendChild(item);
}

async function rpcCall(method, params) {
  const order = rpcOrder();
  let lastError = null;
  for (let i = 0; i < order.length; i++) {
    try {
      const response = await fetch(BSC_RPC_URLS[order[i]], {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error("RPC HTTP " + response.status);
      const json = await response.json();
      if (json.error) throw new Error(json.error.message || "RPC error");
      preferredRpc = order[i];
      return json.result;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("RPC read failed");
}

function bindRound2() {
  const brief = $("agentBrief");
  if (brief) brief.textContent = agentPromptText();
  const snippet = $("botSnippet");
  let botAmount = 1;
  let botRevision = 0;
  if (snippet) snippet.textContent = botCurl(botAmount);
  $("btnCopyPrompt")?.addEventListener("click", async () => {
    try {
      await writeClipboard(agentPromptText());
      setText("pulseCopyStatus", "Copied.");
    } catch (error) {
      setText("pulseCopyStatus", "Copy failed. Select the value and copy it manually.");
      selectText($("agentBrief"));
    }
  });
  $("btnCopyBot")?.addEventListener("click", async () => {
    try {
      await writeClipboard(botCurl(botAmount));
      setText("pulseCopyStatus", "Copied.");
    } catch (error) {
      setText("pulseCopyStatus", "Copy failed. Select the value and copy it manually.");
      selectText($("botSnippet"));
    }
  });
  document.querySelectorAll("[data-quote-usdt]").forEach((button) => {
    button.addEventListener("click", () => {
      botAmount = Number(button.getAttribute("data-quote-usdt"));
      botRevision += 1;
      document.querySelectorAll("[data-quote-usdt]").forEach((other) => other.setAttribute("aria-pressed", other === button ? "true" : "false"));
      if (snippet) snippet.textContent = botCurl(botAmount);
      setText("botQuoteOut", "");
    });
  });
  $("btnBotQuote")?.addEventListener("click", async () => {
    const button = $("btnBotQuote");
    if (button) button.disabled = true;
    setText("botQuoteOut", "Reading QuoterV2.");
    const requestedAmount = botAmount;
    const requestedRevision = botRevision;
    try {
      const chainHex = await rpcCall("eth_chainId", []);
      if (BigInt(chainHex) !== 56n) throw new Error("Wrong chain");
      const out = await rpcCall("eth_call", [{ to: cfg.quoterV2Address, data: quoteCallData(requestedAmount) }, "latest"]);
      if (requestedRevision !== botRevision) {
        setText("botQuoteOut", "");
        return;
      }
      if (!/^0x[0-9a-fA-F]{256}$/.test(out || "")) throw new Error("Unexpected quote response");
      const amountOut = BigInt("0x" + out.slice(2, 66));
      const sqrtAfter = BigInt("0x" + out.slice(66, 130));
      if (quoteRejected(amountOut, sqrtAfter)) throw new Error("No full quote for this amount");
      setText("botQuoteOut", requestedAmount + " USDT returns about " + formatBuySone(amountOut) + " SONEVIBE");
    } catch (error) {
      if (requestedRevision !== botRevision) {
        setText("botQuoteOut", "");
        return;
      }
      setText("botQuoteOut", "Live check unavailable right now. Try again in a moment.");
    } finally {
      if (button) button.disabled = false;
    }
  });
  $("btnAgentCheck")?.addEventListener("click", async () => {
    const button = $("btnAgentCheck");
    const list = $("agentCheck");
    if (!list) return;
    if (button) button.disabled = true;
    list.replaceChildren();
    try {
      const chainHex = await rpcCall("eth_chainId", []);
      const block = await rpcCall("eth_blockNumber", []);
      const code = await rpcCall("eth_getCode", [cfg.tokenAddress, block]);
      const poolData = "0x1698ee82" + wordHex(cfg.tokenAddress) + wordHex(cfg.quoteAddress) + wordHex(cfg.fee);
      const poolHex = await rpcCall("eth_call", [{ to: cfg.factoryAddress, data: poolData }, block]);
      const quoteHex = await rpcCall("eth_call", [{ to: cfg.quoterV2Address, data: quoteCallData(1) }, block]);
      const pool = "0x" + String(poolHex).slice(-40);
      const codeOk = Boolean(code) && code !== "0x" && window.ethers.keccak256(code) === cfg.runtimeKeccak256;
      const amountOut = BigInt("0x" + String(quoteHex).slice(2, 66));
      const sqrtAfter = BigInt("0x" + String(quoteHex).slice(66, 130));
      setCheckRow(list, "Network", BigInt(chainHex) === 56n ? "BNB Chain 56" : "Unexpected chain");
      setCheckRow(list, "Runtime code", codeOk ? "matches" : "does not match");
      setCheckRow(list, "Pool from Factory", pool.toLowerCase() === cfg.poolAddress.toLowerCase() ? "matches" : "does not match");
      setCheckRow(list, "1 USDT quote", quoteRejected(amountOut, sqrtAfter) ? "No full quote" : formatBuySone(amountOut) + " SONEVIBE");
      setCheckRow(list, "Read", "Read live at block " + Number(BigInt(block)) + ". This page made no transaction.");
    } catch (error) {
      list.replaceChildren();
      setCheckRow(list, "Live check", "Live check unavailable right now. Try again in a moment.");
    } finally {
      if (button) button.disabled = false;
    }
  });
  let simTimer = 0;
  const renderSim = () => {
    if (marketUnavailable) {
      setText("bidRange", "Unavailable");
      setText("bidFilled", "Unavailable");
      setText("bidFall", "Unavailable");
      setText("bidAmount", "Unavailable");
      setText("simNote", "Simulation unavailable. Fees are variable, not guaranteed.");
      return;
    }
    if (!lastLive || lastLive.sqrtPriceX96 === 0n) {
      setText("simNote", "Simulation unavailable. Fees are variable, not guaranteed.");
      return;
    }
    const amount = parseTypedAmount($("simAmount")?.value || "10000");
    if (!Number.isFinite(amount) || amount < 1 || amount > 1000000) {
      setText("bidRange", "");
      setText("bidFilled", "");
      setText("bidFall", "");
      setText("bidAmount", "");
      setText("simNote", "Choose an amount from 1 to 1,000,000 USDT. Fees are variable, not guaranteed.");
      return;
    }
    const spacing = Number(cfg.tickSpacing);
    const tick = Number(lastLive.tick);
    const lo = (Math.floor(tick / spacing) + 1) * spacing;
    const hi = lo + spacing * 3;
    const s = Number(lastLive.sqrtPriceX96) / 2 ** 96;
    const a = Number(getSqrtRatioAtTick(lo)) / 2 ** 96;
    const b = Number(getSqrtRatioAtTick(hi)) / 2 ** 96;
    if (!(b > a) || !(s > 0)) {
      setText("simNote", "Simulation unavailable. Fees are variable, not guaranteed.");
      return;
    }
    const liquidity = amount / (1 / a - 1 / b);
    const sone = liquidity * (b - a);
    const bottom = sone / (b * b);
    setText("bidRange", "$" + priceFromSqrt(getSqrtRatioAtTick(hi)).toFixed(6) + " to $" + priceFromSqrt(getSqrtRatioAtTick(lo)).toFixed(6));
    setText("bidFilled", formatAmount(sone, 2) + " SONEVIBE");
    setText("bidFall", formatAmount(bottom, 2) + " USDT");
    setText("bidAmount", formatAmount(amount, 2) + " USDT");
    const total = Number(window.ethers.formatUnits(lastLive.supply, 18));
    const outside = outsideTokens();
    let note = "Simulation only, block " + lastLive.block
      + ". This USDT-only bid starts out of range and earns a share of fees only while the price is inside it.";
    if (sone > total) note += " A full fill would need more SONEVIBE than the total supply.";
    else if (sone > outside) note += " A full fill needs more SONEVIBE than the " + formatAmount(outside, 2) + " currently outside the launch pool.";
    note += " Mark value is not a sale quote. Excludes gas. Fees are variable, not guaranteed.";
    setText("simNote", note);
  };
  const scheduleSim = () => {
    window.clearTimeout(simTimer);
    simTimer = window.setTimeout(renderSim, 120);
  };
  $("simAmount")?.addEventListener("input", scheduleSim);
  $("simAmount")?.addEventListener("change", () => {
    const amount = parseTypedAmount($("simAmount")?.value);
    if (Number.isFinite(amount) && amount >= 1) $("simAmount").value = formatAmount(amount, 2);
    renderSim();
  });
  document.querySelectorAll("[data-sim-amount]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = $("simAmount");
      const raw = button.getAttribute("data-sim-amount");
      if (input) input.value = formatAmount(Number(raw), 0);
      document.querySelectorAll("[data-sim-amount]").forEach((other) => other.setAttribute("aria-pressed", other === button ? "true" : "false"));
      renderSim();
    });
  });
  window.addEventListener("sonevibe:market-updated", renderSim);
  window.addEventListener("sonevibe:market-unavailable", renderSim);
  $("pathEarn")?.addEventListener("click", renderSim);
  if (lastLive) renderSim();
}

function curveAmount() {
  return parseTypedAmount($("curveAmountInput")?.value);
}

function setCurveHint(message) {
  const hint = $("curveHint");
  if (!hint) return;
  hint.hidden = !message;
  hint.textContent = message || "";
}

function clearCurve(message) {
  curveQuoteId += 1;
  window.clearTimeout(curveTimer);
  lastCurve = null;
  setText("curveReceive", "");
  setText("curveAverage", "");
  setText("curveAfter", "");
  setText("curveSellBack", "");
  setText("curveStatus", message);
  setCurveHint("");
  setShareCardEnabled(false);
  syncCurveCta();
  if (!marketUnavailable && lastLive && lastLive.sqrtPriceX96 !== 0n && launchBounds()) {
    const current = usdtPerSone(lastLive.sqrtPriceX96, curveToken0 || cfg.quoteAddress, cfg.quoteAddress);
    drawCurve(current, 0, 0);
  } else {
    const svg = $("curveChart");
    if (svg) while (svg.firstChild) svg.removeChild(svg.firstChild);
  }
}

function svgNode(name, attrs, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  Object.keys(attrs).forEach((key) => node.setAttribute(key, attrs[key]));
  if (text) node.textContent = text;
  return node;
}

function launchBounds() {
  if (!launchPosition || launchPosition.liquidity <= 0n) return null;
  const token0 = curveToken0 || cfg.quoteAddress;
  const startSqrt = getSqrtRatioAtTick(launchPosition.tickUpper);
  const endSqrt = getSqrtRatioAtTick(launchPosition.tickLower);
  const startPrice = usdtPerSone(startSqrt, token0, cfg.quoteAddress);
  const endPrice = usdtPerSone(endSqrt, token0, cfg.quoteAddress);
  if (!(startPrice > 0) || !(endPrice > startPrice)) return null;
  return {
    tickLower: launchPosition.tickLower,
    tickUpper: launchPosition.tickUpper,
    liquidity: launchPosition.liquidity,
    startSqrt: startSqrt,
    endSqrt: endSqrt,
    startPrice: startPrice,
    endPrice: endPrice,
  };
}

function sqrtFromUsdtPrice(price) {
  const token0 = curveToken0 || cfg.quoteAddress;
  const token1PerToken0 = cfg.quoteAddress.toLowerCase() === token0.toLowerCase() ? 1 / price : price;
  return Math.sqrt(Math.max(token1PerToken0, 1e-18));
}

function usdtBoughtFromStart(sqrtPrice, bounds) {
  const start = Number(bounds.startSqrt) / 2 ** 96;
  const now = Number(sqrtPrice);
  if (!(now > 0) || now >= start) return 0;
  const raw = Number(bounds.liquidity) * (1 / now - 1 / start);
  return (raw / 1e18) / 0.99;
}

function fullCurvePoints() {
  const bounds = launchBounds();
  if (!bounds) return [];
  const points = [];
  for (let i = 0; i <= 72; i++) {
    const price = bounds.startPrice * ((bounds.endPrice / bounds.startPrice) ** (i / 72));
    const spend = usdtBoughtFromStart(sqrtFromUsdtPrice(price), bounds);
    points.push({ spend: spend, price: price });
  }
  return points;
}

function quoteCurvePoints(maxSpend) {
  const points = [];
  if (!lastLive || !curveTicks.length || lastLive.liquidity == null) return points;
  const state = {
    sqrtPriceX96: lastLive.sqrtPriceX96,
    tick: Number(lastLive.tick),
    liquidity: lastLive.liquidity,
    ticks: curveTicks,
  };
  const limit = maxSpend || (curveSide === "sell" ? 100000 : 1000);
  for (let i = 0; i <= 28; i++) {
    const spend = Math.max(1, (limit * i) / 28);
    try {
      const amountIn = BigInt(Math.round(spend * 1e6)) * 10n ** 12n;
      const token0 = curveToken0 || cfg.quoteAddress;
      const zeroForOne = curveSide === "buy"
        ? cfg.quoteAddress.toLowerCase() === token0.toLowerCase()
        : cfg.tokenAddress.toLowerCase() === token0.toLowerCase();
      const moved = swapExactIn(state, zeroForOne, amountIn);
      const price = usdtPerSone(moved.sqrtPriceX96After, token0, cfg.quoteAddress);
      if (price > 0) points.push({ spend, price });
    } catch (error) {
      break;
    }
  }
  return points;
}

function curvePoints() {
  return curveView === "full" ? fullCurvePoints() : quoteCurvePoints();
}

function axisPrice(price, span) {
  if (span && span < 0.00002) return price.toFixed(8);
  if (span && span < 0.002) return price.toFixed(7);
  if (price >= 1) return price.toFixed(3).replace(/\.?0+$/, "");
  if (Math.abs(price - 0.01) < 1e-12) return "0.01";
  if (Math.abs(price - 0.1) < 1e-12) return "0.1";
  if (price >= 0.1) return price.toFixed(4);
  return price.toFixed(6);
}

function drawCurve(currentPrice, afterPrice, selectedSpend) {
  const svg = $("curveChart");
  if (!svg) return;
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const bounds = launchBounds();
  const full = curveView === "full" && bounds;
  const quoteMax = Math.max(selectedSpend * 1.6, curveSide === "sell" ? 1000 : 20);
  const points = full ? fullCurvePoints() : quoteCurvePoints(Math.min(quoteMax, curveSide === "sell" ? 100000 : curveBuyCap()));
  const mobile = window.innerWidth <= 900;
  const left = full ? (mobile ? 112 : 92) : (mobile ? 132 : 118);
  const right = 612;
  const top = 36;
  const bottom = 292;
  const ySize = mobile ? "20" : (full ? "16" : "14");
  const xSize = mobile ? "18" : "14";
  const labelSize = mobile ? "16" : "14";
  const prices = points.map((point) => point.price).concat([currentPrice, afterPrice].filter((price) => price > 0));
  if (full) prices.push(bounds.startPrice, bounds.endPrice);
  let yMin = Math.min.apply(null, prices) * 0.998;
  let yMax = Math.max.apply(null, prices) * 1.002;
  if (full) {
    yMin = bounds.startPrice * 0.92;
    yMax = bounds.endPrice * 1.08;
  }
  const startSpend = full && lastLive ? usdtBoughtFromStart(Number(lastLive.sqrtPriceX96) / 2 ** 96, bounds) : 0;
  const selectedOnChart = full
    ? (curveSide === "buy" ? startSpend + selectedSpend : usdtBoughtFromStart(sqrtFromUsdtPrice(afterPrice), bounds))
    : selectedSpend;
  const xMax = full
    ? Math.max(usdtBoughtFromStart(Number(bounds.endSqrt) / 2 ** 96, bounds), 10)
    : Math.max(quoteMax, 10);
  const xMin = full ? 0 : 1;
  const xOf = (spend) => {
    if (full) return left + (Math.log10(Math.max(spend, 0) + 1) / Math.log10(xMax + 1)) * (right - left);
    return left + (Math.log10(Math.max(spend, xMin)) - Math.log10(xMin)) / (Math.log10(xMax) - Math.log10(xMin)) * (right - left);
  };
  const yOf = (price) => bottom - (Math.log(Math.max(price, yMin) / yMin) / Math.log(yMax / yMin)) * (bottom - top);
  const yTicks = full
    ? [bounds.startPrice, 0.01, 0.1, 1, bounds.endPrice]
    : [0, 1, 2, 3, 4].map((i) => yMin * ((yMax / yMin) ** (i / 4)));
  const ySpan = yMax - yMin;
  yTicks.forEach((price) => {
    if (!(price > 0)) return;
    const y = yOf(price);
    svg.appendChild(svgNode("line", { x1: String(left), x2: String(right), y1: String(y), y2: String(y), stroke: "#243044" }));
    svg.appendChild(svgNode("text", { x: "4", y: String(y + 5), fill: "#9aabc0", "font-size": ySize }, axisPrice(price, full ? 0 : ySpan)));
  });
  const xTicks = [];
  if (full) {
    [1000].forEach((tick) => { if (tick < xMax * 0.7) xTicks.push(tick); });
    xTicks.push(xMax);
  } else {
    [1, 10, 100, 1000].forEach((tick) => { if (tick <= xMax) xTicks.push(tick); });
    if (selectedSpend > 1 && xTicks.indexOf(selectedSpend) < 0 && selectedSpend <= xMax) xTicks.push(selectedSpend);
  }
  xTicks.forEach((tick) => {
    const x = Math.min(xOf(tick), right);
    svg.appendChild(svgNode("line", { x1: String(x), x2: String(x), y1: String(top), y2: String(bottom), stroke: "#243044" }));
    svg.appendChild(svgNode("text", { x: String(x), y: "316", fill: "#9aabc0", "font-size": xSize, "text-anchor": tick === xMax ? "end" : "middle" }, formatAmount(Math.round(tick), 0)));
  });
  const axisLabel = full
    ? "Cumulative USDT, incl. fees"
    : (curveSide === "sell" ? "SONEVIBE sold" : "USDT paid");
  svg.appendChild(svgNode("text", { x: "8", y: "18", fill: "#9aabc0", "font-size": mobile ? "18" : "15" }, "USDT per SONEVIBE"));
  if (full) {
    svg.appendChild(svgNode("text", { x: String(left), y: "338", fill: "#d5deea", "font-size": mobile ? "16" : "13", "text-anchor": "start" }, "Range start"));
    svg.appendChild(svgNode("text", { x: String(right), y: "338", fill: "#d5deea", "font-size": mobile ? "16" : "13", "text-anchor": "end" }, "Range end"));
    svg.appendChild(svgNode("text", { x: String((left + right) / 2), y: "382", fill: "#9aabc0", "font-size": mobile ? "18" : "15", "text-anchor": "middle" }, axisLabel));
  } else {
    svg.appendChild(svgNode("text", { x: String((left + right) / 2), y: "352", fill: "#9aabc0", "font-size": mobile ? "18" : "15", "text-anchor": "middle" }, axisLabel));
  }
  if (points.length) {
    const d = points.map((point, index) => (index ? "L" : "M") + xOf(full ? Math.max(point.spend, 0) : Math.max(point.spend, xMin)).toFixed(1) + " " + yOf(point.price).toFixed(1)).join(" ");
    svg.appendChild(svgNode("path", { d: d, fill: "none", stroke: "#51e7ee", "stroke-width": "2.4", class: "tk-curve-line" }));
  }
  const paintLabel = (text, x, y, fill) => {
    const width = Math.ceil(text.length * (mobile ? 9.4 : 8.2)) + 12;
    const height = mobile ? 24 : 20;
    const boxX = Math.max(left, Math.min(x, right - width));
    const boxY = Math.max(top, Math.min(y - 14, bottom - height));
    svg.appendChild(svgNode("rect", {
      x: String(boxX),
      y: String(boxY),
      width: String(width),
      height: String(height),
      rx: "3",
      fill: "#070b14",
    }));
    svg.appendChild(svgNode("text", {
      x: String(boxX + 6),
      y: String(boxY + (mobile ? 17 : 15)),
      fill: fill,
      "font-size": labelSize,
    }, text));
    return { x: boxX, y: boxY, width: width, height: height };
  };
  let nowBox = null;
  const nowX = full ? xOf(Math.max(startSpend, 0)) : left;
  const selectedX = xOf(full ? Math.max(selectedOnChart, 0) : Math.max(selectedOnChart, xMin));
  const pricesClose = currentPrice > 0 && afterPrice > 0 && Math.abs(afterPrice - currentPrice) / currentPrice < 0.0008;
  const markersClose = Math.abs(selectedX - nowX) < 28 || pricesClose;
  if (currentPrice > 0 && afterPrice > 0 && selectedSpend > 0 && markersClose) {
    const y = yOf(currentPrice);
    svg.appendChild(svgNode("line", { x1: String(left), x2: String(right), y1: String(y), y2: String(y), stroke: "#f9e061", "stroke-dasharray": "4 4" }));
    if (full) svg.appendChild(svgNode("circle", { cx: String(nowX), cy: String(y), r: "5", fill: "#f9e061" }));
    svg.appendChild(svgNode("circle", { cx: String(selectedX), cy: String(yOf(afterPrice)), r: "5.5", fill: "#c4b5fd" }));
    paintLabel("Now and selected ~" + currentPrice.toFixed(6), Math.min(Math.max(nowX + 16, left + 12), right - 210), Math.max(top + 22, y - 28), "#f9e061");
  } else {
    if (currentPrice > 0) {
      const y = yOf(currentPrice);
      svg.appendChild(svgNode("line", { x1: String(left), x2: String(right), y1: String(y), y2: String(y), stroke: "#f9e061", "stroke-dasharray": "4 4" }));
      if (full) svg.appendChild(svgNode("circle", { cx: String(nowX), cy: String(y), r: "5", fill: "#f9e061" }));
      const nowLabelX = Math.min(Math.max(nowX + 18, left + 14), right - 150);
      const nowLabelY = Math.max(top + 18, y - 12);
      nowBox = paintLabel("Now " + currentPrice.toFixed(6), nowLabelX, nowLabelY, "#f9e061");
    }
    if (afterPrice > 0 && selectedSpend > 0) {
      const y = yOf(afterPrice);
      svg.appendChild(svgNode("circle", { cx: String(selectedX), cy: String(y), r: "5.5", fill: "#c4b5fd" }));
      const label = "Selected " + afterPrice.toFixed(6);
      const labelWidth = Math.ceil(label.length * (mobile ? 9.4 : 8.2)) + 12;
      let labelX = selectedX + 12;
      if (labelX + labelWidth > right) labelX = selectedX - labelWidth - 10;
      let labelY = y - 26;
      if (labelY < top + 18) labelY = y + 30;
      if (nowBox && labelY < nowBox.y + nowBox.height + 4 && labelY + 20 > nowBox.y && labelX < nowBox.x + nowBox.width + 8 && labelX + labelWidth > nowBox.x) {
        labelY = Math.max(top + 18, nowBox.y - 24);
        if (labelY < top + 18) labelY = nowBox.y + nowBox.height + 24;
      }
      paintLabel(label, labelX, labelY, "#c4b5fd");
    }
  }
}

function renderCurveLocal() {
  if (marketUnavailable) {
    clearCurve("Live data is unavailable right now.");
    return;
  }
  if (!lastLive || !curveTicks.length || lastLive.sqrtPriceX96 === 0n) {
    clearCurve("Curve unavailable until the pool state is read.");
    return;
  }
  const amount = curveAmount();
  const maxAmount = curveSide === "sell" ? 1000000 : curveBuyCap();
  if (!Number.isFinite(amount) || amount < 1 || amount > maxAmount) {
    clearCurve(curveSide === "sell" ? "Choose an amount from 1 to 1,000,000 SONEVIBE." : "Choose an amount from 1 to 100,000 USDT.");
    return;
  }
  const amountIn = BigInt(Math.round(amount * 1e6)) * 10n ** 12n;
  try {
    const state = {
      sqrtPriceX96: lastLive.sqrtPriceX96,
      tick: Number(lastLive.tick),
      liquidity: lastLive.liquidity,
      ticks: curveTicks,
    };
    if (lastLive.liquidity == null) {
      clearCurve("Curve unavailable until pool liquidity is read.");
      return;
    }
    const token0 = curveToken0 || cfg.quoteAddress;
    const current = usdtPerSone(lastLive.sqrtPriceX96, token0, cfg.quoteAddress);
    let received;
    let after;
    let sellBack;
    if (curveSide === "sell") {
      const sold = swapExactIn(state, cfg.tokenAddress.toLowerCase() === token0.toLowerCase(), amountIn);
      received = Number(sold.amountOut) / 1e18;
      after = usdtPerSone(sold.sqrtPriceX96After, token0, cfg.quoteAddress);
      sellBack = received;
      setText("curveReceive", formatSmall(received, 4) + " USDT");
      setText("curveAverage", formatSmall(received / amount, 6));
      setText("curveSellBack", "");
      if ($("curveSellBackRow")) $("curveSellBackRow").hidden = true;
      if ($("curveSellNote")) $("curveSellNote").hidden = true;
    } else {
      const result = quoteBuyThenSell(state, token0, curveToken1 || cfg.tokenAddress, cfg.tokenAddress, cfg.quoteAddress, amountIn);
      received = Number(result.amountOut) / 1e18;
      after = usdtPerSone(result.sqrtPriceX96After, token0, cfg.quoteAddress);
      sellBack = Number(result.sellBackQuote) / 1e18;
      setText("curveReceive", formatAmount(received, 2) + " SONEVIBE");
      setText("curveAverage", formatSmall(amount / received, 6));
      setText("curveSellBack", formatSmall(sellBack, 4) + " USDT");
      if ($("curveSellBackRow")) $("curveSellBackRow").hidden = false;
      if ($("curveSellNote")) $("curveSellNote").hidden = false;
    }
    const loss = curveSide === "buy" ? 1 - received / (amount / current) : 1 - received / (amount * current);
    const move = after / current - 1;
    const pct = (value) => (value * 100).toFixed(2) + "%";
    const movePct = Math.abs(move * 100) < 0.005 ? 0 : move * 100;
    setText("curveAfter", formatSmall(after, 6) + " (" + (movePct > 0 ? "+" : "") + movePct.toFixed(2) + "%)");
    let hint = "Quote cost: " + pct(Math.max(0, loss)) + " including the 1% pool fee, versus the current price.";
    if (curveSide === "sell") {
      const outside = outsideTokens();
      if (amount > outside) hint += " Hypothetical sale: this amount is above the SONEVIBE currently outside the launch pool.";
    }
    setCurveHint(hint);
    setText("curveStatus", "Block " + curveBlock + ".");
    drawCurve(current, after, amount);
    lastCurve = { amount, received, after, sellBack, block: curveBlock, side: curveSide };
    setShareCardEnabled(true);
    syncCurveCta();
    $("curveAmount")?.setAttribute("aria-valuenow", String(amount));
  } catch (error) {
    clearCurve("This amount cannot fill inside the current pool range.");
  }
}

async function confirmCurveQuote() {
  if (marketUnavailable || !lastCurve || !lastLive) return;
  const local = lastCurve;
  const quoteBlock = local.block || curveBlock;
  const id = ++curveQuoteId;
  try {
    const provider = makeProvider(BSC_RPC_URLS[preferredRpc] || BSC_RPC_URLS[0]);
    const quoter = new window.ethers.Contract(checksumAddress(cfg.quoterV2Address), QUOTER_ABI, provider);
    const amountIn = BigInt(Math.round(local.amount * 1e6)) * 10n ** 12n;
    const tokenIn = local.side === "sell" ? cfg.tokenAddress : cfg.quoteAddress;
    const tokenOut = local.side === "sell" ? cfg.quoteAddress : cfg.tokenAddress;
    const quote = await quoter.quoteExactInputSingle.staticCall(
      [tokenIn, tokenOut, amountIn, cfg.fee, 0],
      { blockTag: quoteBlock },
    );
    releaseProvider(provider);
    if (id !== curveQuoteId || lastCurve !== local || marketUnavailable) return;
    const amountOut = BigInt(quote.amountOut != null ? quote.amountOut : quote[0]);
    const sqrtAfter = BigInt(quote.sqrtPriceX96After != null ? quote.sqrtPriceX96After : quote[1]);
    if (quoteRejected(amountOut, sqrtAfter)) {
      clearCurve("QuoterV2 rejected this amount.");
      return;
    }
    const confirmed = Number(amountOut) / 1e18;
    const confirmedAfter = usdtPerSone(sqrtAfter, curveToken0 || cfg.quoteAddress, cfg.quoteAddress);
    const sameBlock = quoteBlock && lastLive.block === quoteBlock && local.block === quoteBlock;
    if (sameBlock && (
      Math.abs(confirmed - local.received) > Math.max(1e-12, Math.abs(confirmed) * 1e-6)
      || Math.abs(confirmedAfter - local.after) > Math.abs(confirmedAfter) * 1e-6
    )) {
      clearCurve("Local quote and QuoterV2 differ. Try again after the next update.");
      return;
    }
    setText("curveReceive", local.side === "sell" ? formatSmall(confirmed, 4) + " USDT" : formatAmount(confirmed, 2) + " SONEVIBE");
    setText("curveStatus", "Block " + quoteBlock + ". QuoterV2 confirmed.");
  } catch (error) {
    if (id !== curveQuoteId || lastCurve !== local) return;
    setText("curveStatus", "Local curve result. QuoterV2 confirmation unavailable.");
  }
}

function scheduleCurve() {
  curveQuoteId += 1;
  window.clearTimeout(curveTimer);
  renderCurveLocal();
  curveTimer = window.setTimeout(confirmCurveQuote, 400);
}

async function downloadShareCard() {
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext("2d");
  try {
    await document.fonts.load('700 40px "Space Grotesk"');
    await document.fonts.load('500 22px "JetBrains Mono"');
  } catch (error) {
    // Draw with the fallback face if the page fonts are unavailable.
  }
  const paint = (logo) => {
    ctx.fillStyle = "#070b14";
    ctx.fillRect(0, 0, 1200, 630);
    if (logo) ctx.drawImage(logo, 64, 40, 64, 64);
    ctx.fillStyle = "#51e7ee";
    ctx.font = '700 28px "Space Grotesk", sans-serif';
    ctx.fillText("SONEVIBE", 144, 82);
    ctx.fillStyle = "#ffffff";
    ctx.font = '700 36px "Space Grotesk", sans-serif';
    const headline = lastCurve
      ? formatAmount(lastCurve.amount, 2) + (lastCurve.side === "sell" ? " SONEVIBE" : " USDT") + " to "
        + (lastCurve.side === "sell" ? formatSmall(lastCurve.received, 4) + " USDT" : formatAmount(lastCurve.received, 2) + " SONEVIBE")
      : "Live quote unavailable";
    ctx.fillText(headline, 64, 150);
    const bounds = launchBounds();
    const points = bounds ? fullCurvePoints() : quoteCurvePoints();
    const plotLeft = 132;
    const plotRight = 700;
    const plotTop = 200;
    const plotBottom = 500;
    const yMin = bounds ? bounds.startPrice * 0.92 : 0.001;
    const yMax = bounds ? bounds.endPrice * 1.08 : 1;
    const xMax = bounds ? Math.max(usdtBoughtFromStart(Number(bounds.endSqrt) / 2 ** 96, bounds), 10) : 1000;
    const xOf = (spend) => plotLeft + (Math.log10(Math.max(spend, 0) + 1) / Math.log10(xMax + 1)) * (plotRight - plotLeft);
    const yOf = (price) => plotBottom - (Math.log(Math.max(price, yMin) / yMin) / Math.log(yMax / yMin)) * (plotBottom - plotTop);
    ctx.strokeStyle = "#243044";
    ctx.lineWidth = 1;
    ctx.fillStyle = "#9aabc0";
    ctx.font = '500 16px "JetBrains Mono", monospace';
    const yTicks = bounds ? [bounds.startPrice, 0.01, 0.1, 1, bounds.endPrice] : [yMin, yMax];
    yTicks.forEach((price) => {
      const y = yOf(price);
      ctx.beginPath();
      ctx.moveTo(plotLeft, y);
      ctx.lineTo(plotRight, y);
      ctx.stroke();
      ctx.fillText(axisPrice(price), 48, y + 5);
    });
    [1000, xMax].forEach((tick) => {
      if (tick > xMax + 1) return;
      const x = xOf(tick);
      ctx.beginPath();
      ctx.moveTo(x, plotTop);
      ctx.lineTo(x, plotBottom);
      ctx.stroke();
      const label = formatAmount(Math.round(tick), 0);
      ctx.fillText(label, tick === xMax ? plotRight - ctx.measureText(label).width : x - 8, plotBottom + 24);
    });
    ctx.fillStyle = "#d5deea";
    ctx.font = '500 16px "JetBrains Mono", monospace';
    ctx.fillText("Range start", plotLeft, plotBottom + 46);
    ctx.fillStyle = "#9aabc0";
    ctx.font = '500 14px "JetBrains Mono", monospace';
    ctx.fillText("Cumulative USDT, incl. fees", plotLeft, plotBottom + 78);
    ctx.fillStyle = "#d5deea";
    ctx.font = '500 16px "JetBrains Mono", monospace';
    ctx.textAlign = "right";
    ctx.fillText("Range end", plotRight, plotTop - 10);
    ctx.textAlign = "left";
    ctx.strokeStyle = "#51e7ee";
    ctx.lineWidth = 3;
    ctx.beginPath();
    points.forEach((point, index) => {
      const x = xOf(Math.max(point.spend, 0));
      const y = yOf(point.price);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    if (lastLive && bounds) {
      const nowSpend = usdtBoughtFromStart(Number(lastLive.sqrtPriceX96) / 2 ** 96, bounds);
      const nowPrice = usdtPerSone(lastLive.sqrtPriceX96, curveToken0 || cfg.quoteAddress, cfg.quoteAddress);
      ctx.fillStyle = "#f9e061";
      ctx.beginPath();
      ctx.arc(xOf(Math.max(nowSpend, 0)), yOf(nowPrice), 6, 0, Math.PI * 2);
      ctx.fill();
    }
    if (lastCurve && bounds && lastLive) {
      const nowSpend = usdtBoughtFromStart(Number(lastLive.sqrtPriceX96) / 2 ** 96, bounds);
      const selectedSpend = lastCurve.side === "buy"
        ? nowSpend + lastCurve.amount
        : usdtBoughtFromStart(sqrtFromUsdtPrice(lastCurve.after), bounds);
      ctx.fillStyle = "#c4b5fd";
      ctx.beginPath();
      ctx.arc(xOf(Math.max(selectedSpend, 0)), yOf(lastCurve.after), 7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#d5deea";
    ctx.font = '500 22px "Space Grotesk", sans-serif';
    ctx.fillText("Block " + (curveBlock || lastLive?.block || "pending"), 740, 230);
    ctx.fillText("Quote is variable, not guaranteed.", 740, 270);
    ctx.fillText("BNB Chain, SoneVibe V3", 740, 310);
    ctx.fillStyle = "#9aabc0";
    ctx.font = '500 16px "JetBrains Mono", monospace';
    ctx.fillText("Official contract", 740, 360);
    ctx.fillStyle = "#ffffff";
    ctx.font = '500 18px "JetBrains Mono", monospace';
    const address = cfg.tokenAddress;
    const addressWidth = ctx.measureText(address).width;
    if (addressWidth <= 420) ctx.fillText(address, 740, 390);
    else {
      ctx.fillText(address.slice(0, 22), 740, 388);
      ctx.fillText(address.slice(22), 740, 414);
    }
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "sonevibe-quote.png";
      link.click();
      URL.revokeObjectURL(url);
    });
  };
  const logo = new Image();
  logo.onload = () => paint(logo);
  logo.onerror = () => paint(null);
  logo.src = "icons/sonevibe.png";
}

function sellPresets() {
  const fallback = [10, 100, 500];
  if (!lastLive || !curveTicks.length || lastLive.liquidity == null) return fallback;
  const state = {
    sqrtPriceX96: lastLive.sqrtPriceX96,
    tick: Number(lastLive.tick),
    liquidity: lastLive.liquidity,
    ticks: curveTicks,
  };
  const token0 = curveToken0 || cfg.quoteAddress;
  const candidates = [10, 50, 100, 250, 500, 1000, 2500, 5000];
  const fillable = [];
  for (let i = 0; i < candidates.length; i++) {
    try {
      const amountIn = BigInt(Math.round(candidates[i] * 1e6)) * 10n ** 12n;
      swapExactIn(state, cfg.tokenAddress.toLowerCase() === token0.toLowerCase(), amountIn);
      fillable.push(candidates[i]);
    } catch (error) {
      break;
    }
  }
  if (fillable.length >= 3) return fillable.slice(-3);
  if (fillable.length) return fillable;
  return fallback;
}

function paintCurvePresets() {
  const amounts = curveSide === "sell" ? sellPresets() : [10, 100, 1000];
  const buttons = Array.from(document.querySelectorAll("[data-curve-amount]"));
  buttons.forEach((button, index) => {
    const amount = amounts[index] || amounts[amounts.length - 1];
    button.setAttribute("data-curve-amount", String(amount));
    button.textContent = formatAmount(amount, 0);
  });
}

function bindCurve() {
  const sync = (value, rewrite) => {
    const amount = parseTypedAmount(value);
    if (!Number.isFinite(amount) || amount <= 0) {
      scheduleCurve();
      return;
    }
    if ($("curveAmount")) $("curveAmount").value = String(amountToSlider(amount));
    if (rewrite && $("curveAmountInput")) $("curveAmountInput").value = formatAmount(amount, 2);
    document.querySelectorAll("[data-curve-amount]").forEach((button) => {
      button.setAttribute("aria-pressed", button.getAttribute("data-curve-amount") === String(amount) ? "true" : "false");
    });
    scheduleCurve();
  };
  $("curveAmount")?.addEventListener("input", () => sync(sliderToAmount($("curveAmount").value), true));
  $("curveAmountInput")?.addEventListener("input", () => sync($("curveAmountInput").value, false));
  $("curveAmountInput")?.addEventListener("change", () => sync($("curveAmountInput").value, false));
  document.querySelectorAll("[data-curve-amount]").forEach((button) => {
    button.addEventListener("click", () => sync(button.getAttribute("data-curve-amount"), true));
  });
  const setSide = (side) => {
    curveSide = side;
    $("curveBuy")?.setAttribute("aria-pressed", side === "buy" ? "true" : "false");
    $("curveSell")?.setAttribute("aria-pressed", side === "sell" ? "true" : "false");
    setText("curveUnit", side === "sell" ? "SONEVIBE" : "USDT");
    if ($("curveSellBackRow")) $("curveSellBackRow").hidden = side === "sell";
    if ($("curveSellNote")) $("curveSellNote").hidden = side === "sell";
    paintCurvePresets();
    const presets = side === "sell" ? sellPresets() : [10, 100, 1000];
    sync(side === "sell" ? presets[0] : 10, true);
  };
  $("curveBuy")?.addEventListener("click", () => setSide("buy"));
  $("curveSell")?.addEventListener("click", () => setSide("sell"));
  const setView = (view) => {
    curveView = view;
    $("curveFull")?.setAttribute("aria-pressed", view === "full" ? "true" : "false");
    $("curveQuote")?.setAttribute("aria-pressed", view === "quote" ? "true" : "false");
    scheduleCurve();
  };
  $("curveFull")?.addEventListener("click", () => setView("full"));
  $("curveQuote")?.addEventListener("click", () => setView("quote"));
  window.addEventListener("resize", () => {
    if (lastCurve) renderCurveLocal();
  });
  $("btnShareCard")?.addEventListener("click", () => {
    if (!lastCurve) return;
    downloadShareCard();
  });
  $("curveCta")?.addEventListener("click", guardCurveCta);
  $("curveCta")?.addEventListener("auxclick", guardCurveCta);
  $("toSellCurve")?.addEventListener("click", (event) => {
    event.preventDefault();
    $("curveSell")?.click();
    $("curve")?.scrollIntoView({ block: "start" });
  });
}

function applyTokenHash() {
  const hash = (location.hash || "").replace("#", "");
  const aliases = {
    verifyCard: "foundations",
    marketCard: "curve",
    narrative: "narrative",
    "how-to-buy": "how-to-buy",
    agents: "start",
    "market-depth": "curve",
    marketDetail: "start",
  };
  const tab = {
    agents: "pathAgents",
    bots: "pathBots",
    earn: "pathEarn",
    trade: "pathTrade",
    "how-to-buy": "pathTrade",
    marketDetail: "pathEarn",
  }[hash];
  if (tab) {
    $(tab)?.click();
    $("start")?.scrollIntoView({ block: "start" });
    return;
  }
  if (hash === "faq-team") {
    const item = $("faq-team");
    if (item) {
      item.open = true;
      item.scrollIntoView({ block: "start" });
    }
    return;
  }
  if (hash === "add-wallet") {
    $("add-wallet")?.scrollIntoView({ block: "start" });
    return;
  }
  if (aliases[hash]) $(aliases[hash])?.scrollIntoView({ block: "start" });
}

function start() {
  bind();
  bindRound2();
  bindCurve();
  applyTokenHash();
  window.addEventListener("hashchange", applyTokenHash);
  renderIdentity();
  if (isTokenLive(cfg)) {
    readLiveCycle();
    scheduleReads();
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start);
} else {
  start();
}
