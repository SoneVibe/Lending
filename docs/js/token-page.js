import {
  SONEVIBE_TOKEN_CONFIG as cfg,
  SONEVIBE_AGENT_FEEDS,
  isValidAddress,
  isTokenLive,
  v3BuyUrl,
  v3SellUrl,
  bscScanTokenUrl,
  dexScreenerPoolUrl,
  dexScreenerEmbedUrl,
  copyValueForKey,
} from "./token-config.js";
import { poolTvl, TVL_METHOD } from "./v3/valuation.js";
import { formatPrice, priceFloat, getSqrtRatioAtTick, MIN_SQRT_RATIO, MAX_SQRT_RATIO } from "./v3/math.js";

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
];

const BSC_RPC_URLS = [
  "https://bsc-dataseed.binance.org",
  "https://bsc-dataseed1.defibit.io",
  "https://bsc-dataseed1.ninicoin.io",
];

const STATS_URL = "data/v3-stats.json";
const FACTORY = "0xe8f28c9702526a309ef7b74c3b9d7579861b5fe0";
const READ_MS = 45000;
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
let timer = 0;
let poolTokensChecked = false;
let detailLoaded = false;
let rangeMode = "near";
let lastLive = null;

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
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

function geckoTerminalPoolUrl(poolAddress) {
  if (!isValidAddress(poolAddress)) return "";
  return "https://www.geckoterminal.com/bsc/pools/" + poolAddress.trim();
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
  } catch (error) {
    setText("copyStatus", "Could not copy. Select the full address to copy it.");
    selectText($("contractAddress"));
  }
}

async function sharePage() {
  const url = cfg.pageUrl;
  try {
    if (navigator.share) {
      await navigator.share({
        title: "SONEVIBE",
        text: "SONEVIBE is the native token of the agent economy on BNB Chain, built for AI agents, bots, and humans. 100% fair launch, 100,000,000 fixed supply, and a permanent launch LP position.",
        url: url,
      });
      setText("shareStatus", "Share sheet opened.");
      setText("shareStatusClose", "Share sheet opened.");
      return;
    }
    await writeClipboard(url);
    setText("shareStatus", "Page link copied");
    setText("shareStatusClose", "Page link copied");
  } catch (error) {
    try {
      await writeClipboard(url);
      setText("shareStatus", "Page link copied");
      setText("shareStatusClose", "Page link copied");
    } catch (copyError) {
      setText("shareStatus", "Copy failed. Select the page URL and copy it manually.");
      setText("shareStatusClose", "Copy failed. Select the page URL and copy it manually.");
    }
  }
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
    ["GeckoTerminal", geckoTerminalPoolUrl(cfg.poolAddress)],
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

function setActionState(live) {
  const buyIds = ["buyLive", "buyLiveSecondary", "buyLiveSticky", "agentsBuy"];
  for (let i = 0; i < buyIds.length; i++) {
    const buyLive = $(buyIds[i]);
    if (!buyLive) continue;
    if (buyLive.tagName === "A") {
      buyLive.hidden = !live;
      if (live) buyLive.href = v3BuyUrl(cfg);
    }
  }
  const buyPending = $("buyPending");
  const scanLive = $("scanLive");
  const scanPending = $("scanPending");
  const copyBtn = $("btnCopy");
  const walletBtn = $("btnWallet");
  const sellLink = $("sellLink");

  if (buyPending) buyPending.hidden = live;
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
  renderFeeds();
  renderMetadata();
}

function renderFeeds() {
  const list = $("feedList");
  if (!list) return;
  list.replaceChildren();
  for (let i = 0; i < SONEVIBE_AGENT_FEEDS.length; i++) {
    const feed = SONEVIBE_AGENT_FEEDS[i];
    const row = document.createElement("div");
    row.className = "tk-feed-row";
    const label = document.createElement("span");
    label.textContent = feed.label;
    const link = document.createElement("a");
    link.href = feed.path;
    link.textContent = feed.url;
    const desc = document.createElement("p");
    desc.className = "tk-muted";
    desc.textContent = feed.description + " " + feed.updates;
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "btn-connected tk-copy-mini";
    copy.setAttribute("data-copy-key", feed.id);
    copy.setAttribute("aria-label", "Copy " + feed.label + " URL");
    copy.textContent = "Copy";
    row.appendChild(label);
    row.appendChild(link);
    row.appendChild(desc);
    row.appendChild(copy);
    list.appendChild(row);
  }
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

async function withRpc(run) {
  if (!window.ethers) throw new Error("ethers unavailable");
  let lastError = null;
  for (let i = 0; i < BSC_RPC_URLS.length; i++) {
    try {
      const provider = new window.ethers.JsonRpcProvider(BSC_RPC_URLS[i], 56, { staticNetwork: true });
      const network = await provider.getNetwork();
      if (Number(network.chainId) !== 56) throw new Error("Wrong chain");
      return await run(provider);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("RPC read failed");
}

async function readStats() {
  try {
    const res = await fetch(STATS_URL, { cache: "no-cache" });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || json.schemaVersion !== 1 || Number(json.chainId) !== 56) return null;
    if (String(json.factory || "").toLowerCase() !== FACTORY) return null;
    if (!Array.isArray(json.pools)) return null;
    return json;
  } catch (error) {
    return null;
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

function setMarketUnavailable(message) {
  setText("livePrice", "Unavailable");
  setText("marketPrice", "Unavailable");
  setText("marketTvl", "Unavailable");
  setText("marketUsdt", "USDT balance unavailable");
  setText("marketSellCap", "Unavailable");
  setText("ownTokenLabel", "Unavailable");
  setText("sellUsdtLive", "USDT in pool: unavailable.");
  setHidden("supplySplit", true);
  setHidden("supplyFallback", false);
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
  const height = 210;
  const padLeft = 18;
  const padRight = 18;
  const padTop = 26;
  const padBottom = 34;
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
    label.setAttribute("y", String(height - 10));
    label.setAttribute("fill", "#c5d0de");
    label.setAttribute("font-size", "22");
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
    tag.setAttribute("y", "16");
    tag.setAttribute("fill", "#f9e061");
    tag.setAttribute("font-size", "15");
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

async function loadMarketDetail(provider, blockNumber, live) {
  const pool = new window.ethers.Contract(checksumAddress(cfg.poolAddress), POOL_ABI, provider);
  const tag = { blockTag: blockNumber };
  const spacing = Number(await pool.tickSpacing(tag));
  const slot0 = await pool.slot0(tag);
  const tick = Number(slot0.tick != null ? slot0.tick : slot0[1]);
  const sqrt = BigInt(slot0.sqrtPriceX96 != null ? slot0.sqrtPriceX96 : slot0[0]);
  const words = rangeMode === "full" ? [-2, -1, 0, 1, 2] : [-1, 0, 1];
  const initialized = [];
  for (let i = 0; i < words.length; i++) {
    const bitmap = BigInt(await pool.tickBitmap(words[i], tag));
    for (let bit = 0; bit < 256; bit++) {
      if (((bitmap >> BigInt(bit)) & 1n) === 1n) {
        const compressed = words[i] * 256 + bit;
        initialized.push(compressed * spacing);
      }
    }
  }
  initialized.sort((a, b) => a - b);
    const segments = [];
  let active = 0n;
  const q96 = 2 ** 96;
  for (let i = 0; i < initialized.length; i++) {
    const info = await pool.ticks(initialized[i], tag);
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
  const currentPrice = priceFromSqrt(sqrt);
  renderRangeChart(segments, currentPrice, true);
  renderBidSim(tick, spacing, currentPrice);
  setText("rangeStatus", "Current executable price marked in gold.");
  void live;
}

async function readLiveCycle() {
  if (!isTokenLive(cfg) || document.hidden) return;
  const id = ++cycleId;
  const snapshot = await readStats();
  const statsPool = findStatsPool(snapshot);
  const fresh = statsFresh(snapshot, Date.now());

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
        const token0 = await pool.token0(tag);
        const token1 = await pool.token1(tag);
        const fee = await pool.fee(tag);
        if (String(token0).toLowerCase() !== cfg.quoteAddress.toLowerCase()) throw new Error("Unexpected token0");
        if (String(token1).toLowerCase() !== cfg.tokenAddress.toLowerCase()) throw new Error("Unexpected token1");
        if (Number(fee) !== Number(cfg.fee)) throw new Error("Unexpected fee");
        poolTokensChecked = true;
      }

      const slot0 = await pool.slot0(tag);
      const supply = await token.totalSupply(tag);
      const poolSone = await token.balanceOf(cfg.poolAddress, tag);
      const deadSone = await token.balanceOf(cfg.burnAddress, tag);
      const poolUsdt = await quote.balanceOf(cfg.poolAddress, tag);
      const owner = await npm.ownerOf(cfg.launchNftId, tag);

      const quotes = [];
      for (let i = 0; i < QUOTE_ROWS.length; i++) {
        const spec = QUOTE_ROWS[i];
        const tokenIn = spec.tokenIn === "quote" ? cfg.quoteAddress : cfg.tokenAddress;
        const tokenOut = spec.tokenIn === "quote" ? cfg.tokenAddress : cfg.quoteAddress;
        try {
          const amountIn = window.ethers.parseUnits(spec.amount, 18);
          if (amountIn > supply && spec.side === "Sell") {
            quotes.push({ spec: spec, amountOut: 0n, sqrtAfter: 0n, filledIn: 0n, failed: false, overSupply: true });
            continue;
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
          quotes.push({ spec: spec, amountOut: amountOut, sqrtAfter: sqrtAfter, filledIn: filledIn, failed: false, overSupply: false });
        } catch (error) {
          quotes.push({ spec: spec, amountOut: 0n, sqrtAfter: 0n, filledIn: 0n, failed: true, overSupply: false });
        }
      }

      let sellCap = null;
      try {
        const probe = window.ethers.parseUnits("100000", 18);
        const capQuote = await quoter.quoteExactInputSingle.staticCall(
          [cfg.tokenAddress, cfg.quoteAddress, probe, cfg.fee, 0],
          tag,
        );
        const capOut = BigInt(capQuote.amountOut != null ? capQuote.amountOut : capQuote[0]);
        const capSqrt = BigInt(capQuote.sqrtPriceX96After != null ? capQuote.sqrtPriceX96After : capQuote[1]);
        if (capOut > 0n) sellCap = capOut;
        void capSqrt;
      } catch (capError) {
        sellCap = null;
      }

      return {
        block: block.number,
        sqrtPriceX96: BigInt(slot0.sqrtPriceX96 != null ? slot0.sqrtPriceX96 : slot0[0]),
        feeProtocol: Number(slot0.feeProtocol != null ? slot0.feeProtocol : slot0[5]),
        supply: supply,
        poolSone: poolSone,
        deadSone: deadSone,
        poolUsdt: poolUsdt,
        owner: owner,
        quotes: quotes,
        sellCap: sellCap,
        provider: provider,
      };
    });

    if (id !== cycleId) return;

    if (live.sqrtPriceX96 === 0n) {
      setText("livePrice", "Unavailable");
      setText("marketPrice", "Unavailable");
    } else {
      const priceText = formatPrice(live.sqrtPriceX96, 18, 18, true) + " USDT";
      setText("livePrice", priceText);
      setText("marketPrice", priceText);
      setText("priceNote", "USDT per SONEVIBE. Live price is variable, not guaranteed.");
    }

    const usdtAmount = Number(window.ethers.formatUnits(live.poolUsdt, 18));
    const soneAmount = Number(window.ethers.formatUnits(live.poolSone, 18));
    setText("marketUsdt", formatTokenAmount(live.poolUsdt, 18) + " USDT in the pool, including unclaimed fees");
    setText("sellUsdtLive", "USDT in pool: " + formatTokenAmount(live.poolUsdt, 18) + " USDT.");
    setText("marketSellCap", live.sellCap == null ? "Unavailable" : formatSellUsdt(live.sellCap) + " USDT");

    let tvlText = "Unavailable";
    if (fresh && statsPool && statsPool.tvlMethod === TVL_METHOD && typeof statsPool.tvlUsd === "number" && Number.isFinite(statsPool.tvlUsd) && statsPool.tvlUsd >= 0) {
      tvlText = "$" + statsPool.tvlUsd.toLocaleString("en-US", { maximumFractionDigits: 2 });
    } else if (Number.isFinite(usdtAmount) && Number.isFinite(soneAmount)) {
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
    setText("marketUsdt", "USDT in pool");
    setText("ownTokenLabel", formatOwnAmount(soneAmount) + " SONEVIBE in pool · our own token, not in TVL");

    if (Number.isFinite(live.feeProtocol)) {
      const feeText = live.feeProtocol === 0 ? "Protocol fee: 0%." : "Protocol fee: on.";
      setText("feeProtocolNote", feeText + " The factory owner can enable a protocol fee later.");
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
          spanText: spanText,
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
    lastLive = live;
    if (detailLoaded) {
      loadMarketDetail(live.provider, live.block, live).catch(() => {
        setText("rangeStatus", "Range data unavailable.");
      });
    }

    const ownerOk = String(live.owner).toLowerCase() === cfg.burnAddress.toLowerCase();
    markStatus(
      "marketStatus",
      ownerOk
        ? "Updated at block " + live.block
        : "Launch LP owner does not match the published dEaD address.",
      ownerOk,
    );
  } catch (error) {
    if (id !== cycleId) return;
    if (fresh && statsPool && statsPool.sqrtPriceX96) {
      try {
        const sqrt = BigInt(statsPool.sqrtPriceX96);
        const priceText = formatPrice(sqrt, 18, 18, true) + " USDT";
        setText("livePrice", priceText);
        setText("marketPrice", priceText + " · snapshot " + snapshot.updatedAtIso);
      } catch (priceError) {
        setMarketUnavailable("Live data is unavailable right now. Try again or check the contract on BscScan.");
        return;
      }
    }
    setMarketUnavailable("Live data is unavailable right now. Try again or check the contract on BscScan.");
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

async function verifyOnChain() {
  if (!isTokenLive(cfg)) return;
  setText("verifyStatus", "Reading name, symbol, decimals, and total supply from BNB Chain.");
  try {
    const result = await withRpc(async (provider) => {
      const block = await provider.getBlock("latest");
      const token = new window.ethers.Contract(checksumAddress(cfg.tokenAddress), ERC20_ABI, provider);
      const tag = { blockTag: block.number };
      const name = await token.name(tag);
      const symbol = await token.symbol(tag);
      const decimals = await token.decimals(tag);
      const totalSupply = await token.totalSupply(tag);
      return { name: name, symbol: symbol, decimals: Number(decimals), totalSupply: totalSupply };
    });
    setText("verifyName", result.name);
    setText("verifySymbol", result.symbol);
    setText("verifyDecimals", String(result.decimals));
    setText("verifySupply", formatSupply(result.totalSupply));

    const supplyOk = result.totalSupply === expectedSupply();
    const metaOk = result.name === cfg.name && result.symbol === cfg.symbol && result.decimals === cfg.decimals;
    if (supplyOk && metaOk) {
      $("verifyReads")?.classList.add("is-ok");
      markStatus("verifyStatus", "On-chain values match the published SONEVIBE specification.", true);
    } else {
      markStatus("verifyStatus", "On-chain values do not match the published SONEVIBE specification. Do not trade this address.", false);
    }
  } catch (error) {
    setText("verifyName", "Unavailable");
    setText("verifySymbol", "Unavailable");
    setText("verifyDecimals", "Unavailable");
    setText("verifySupply", "Unavailable");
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

function bind() {
  bindPaths();
  $("btnCopy")?.addEventListener("click", copyAddress);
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
  $("tabBuyQuotes")?.addEventListener("click", () => {
    quoteSide = "buy";
    $("quoteBody")?.setAttribute("data-side", "buy");
    $("tabBuyQuotes")?.setAttribute("aria-selected", "true");
    $("tabSellQuotes")?.setAttribute("aria-selected", "false");
  });
  $("tabSellQuotes")?.addEventListener("click", () => {
    quoteSide = "sell";
    $("quoteBody")?.setAttribute("data-side", "sell");
    $("tabBuyQuotes")?.setAttribute("aria-selected", "false");
    $("tabSellQuotes")?.setAttribute("aria-selected", "true");
  });
  $("btnRangeNear")?.addEventListener("click", () => {
    rangeMode = "near";
    $("btnRangeNear")?.setAttribute("aria-pressed", "true");
    $("btnRangeFull")?.setAttribute("aria-pressed", "false");
    if (lastLive) loadMarketDetail(lastLive.provider, lastLive.block, lastLive).catch(() => setText("rangeStatus", "Range data unavailable."));
  });
  $("btnRangeFull")?.addEventListener("click", () => {
    rangeMode = "full";
    $("btnRangeNear")?.setAttribute("aria-pressed", "false");
    $("btnRangeFull")?.setAttribute("aria-pressed", "true");
    if (lastLive) loadMarketDetail(lastLive.provider, lastLive.block, lastLive).catch(() => setText("rangeStatus", "Range data unavailable."));
  });
  const detail = $("marketDetail");
  if (detail && "IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      if (detailLoaded) return;
      if (entries.some((entry) => entry.isIntersecting)) {
        detailLoaded = true;
        observer.disconnect();
        if (lastLive) {
          loadMarketDetail(lastLive.provider, lastLive.block, lastLive).catch(() => setText("rangeStatus", "Range data unavailable."));
        }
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
      setText("agentsCopyStatus", "Metadata JSON copied.");
    } catch (error) {
      setText("agentsCopyStatus", "Copy failed. Select the value and copy it manually.");
      selectText($("metaView"));
    }
  });
  document.addEventListener("click", (event) => {
    const button = event.target && event.target.closest ? event.target.closest("[data-copy-key]") : null;
    if (!button) return;
    const key = button.getAttribute("data-copy-key");
    copyConfigured(key, "agentsCopyStatus", "Copied.", button.parentElement && button.parentElement.querySelector("code"));
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) readLiveCycle();
  });
}

function start() {
  bind();
  renderIdentity();
  if (isTokenLive(cfg)) {
    verifyOnChain();
    readLiveCycle();
    scheduleReads();
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start);
} else {
  start();
}
