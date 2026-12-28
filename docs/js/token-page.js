import {
  SONEVIBE_TOKEN_CONFIG as cfg,
  isValidAddress,
  isTokenLive,
  v3BuyUrl,
  bscScanTokenUrl,
  dexScreenerPoolUrl,
  dexScreenerEmbedUrl,
} from "./token-config.js";

const ERC20_ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
];

const BSC_RPC_URLS = [
  "https://bsc-dataseed.binance.org",
  "https://bsc-dataseed1.defibit.io",
  "https://bsc-dataseed1.ninicoin.io",
];

const $ = (id) => document.getElementById(id);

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

async function copyAddress() {
  if (!isTokenLive(cfg)) return;
  const address = checksumAddress(cfg.tokenAddress);
  try {
    await navigator.clipboard.writeText(address);
    setText("copyStatus", "Contract address copied.");
  } catch (error) {
    setText("copyStatus", "Copy failed. Select the address and copy it manually.");
  }
}

async function addToWallet() {
  if (!isTokenLive(cfg)) return;
  const ethereum = window.ethereum;
  if (!ethereum || typeof ethereum.request !== "function") {
    setText("walletStatus", "No injected wallet found. Open this page in a wallet browser to add SONEVIBE.");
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
  iframe.loading = "lazy";
  iframe.referrerPolicy = "no-referrer";
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups");
  iframe.className = "tk-chart-frame";
  body.appendChild(iframe);

  if (!links) return;
  const items = [
    ["DexScreener", dexScreenerPoolUrl(cfg)],
    ["GeckoTerminal", geckoTerminalPoolUrl(cfg.poolAddress)],
  ];
  for (const [label, href] of items) {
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
  const buyLive = $("buyLive");
  const buyPending = $("buyPending");
  const scanLive = $("scanLive");
  const scanPending = $("scanPending");
  const copyBtn = $("btnCopy");
  const walletBtn = $("btnWallet");

  if (buyLive) {
    buyLive.hidden = !live;
    if (live) buyLive.href = v3BuyUrl(cfg);
  }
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
  } else {
    setText("pendingAddress", "Contract address will be published here immediately after mainnet deployment.");
  }

  setActionState(live);
  setHidden("verifyCard", !live);
  renderChart();
}

async function readWithFallback(address) {
  if (!window.ethers) throw new Error("ethers unavailable");
  let lastError = null;
  for (const url of BSC_RPC_URLS) {
    try {
      const provider = new window.ethers.JsonRpcProvider(url, 56, { staticNetwork: true });
      const token = new window.ethers.Contract(address, ERC20_ABI, provider);
      const [name, symbol, decimals, totalSupply] = await Promise.all([
        token.name(),
        token.symbol(),
        token.decimals(),
        token.totalSupply(),
      ]);
      return { name, symbol, decimals: Number(decimals), totalSupply };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("RPC read failed");
}

async function verifyOnChain() {
  if (!isTokenLive(cfg)) return;
  setText("verifyStatus", "Reading name, symbol, decimals, and total supply from BNB Chain…");
  try {
    const address = checksumAddress(cfg.tokenAddress);
    const result = await readWithFallback(address);
    setText("verifyName", result.name);
    setText("verifySymbol", result.symbol);
    setText("verifyDecimals", String(result.decimals));
    setText("verifySupply", formatSupply(result.totalSupply));

    const supplyOk = result.totalSupply === expectedSupply();
    const metaOk = result.name === cfg.name && result.symbol === cfg.symbol && result.decimals === cfg.decimals;
    if (supplyOk && metaOk) {
      setText("verifyStatus", "On-chain values match the published SONEVIBE specification: 100,000,000 SONEVIBE.");
      $("verifyStatus")?.classList.remove("is-bad");
      $("verifyStatus")?.classList.add("is-ok");
    } else {
      setText("verifyStatus", "On-chain values do not match the published SONEVIBE specification. Do not trade this address.");
      $("verifyStatus")?.classList.remove("is-ok");
      $("verifyStatus")?.classList.add("is-bad");
    }
  } catch (error) {
    setText("verifyName", "Unavailable");
    setText("verifySymbol", "Unavailable");
    setText("verifyDecimals", "Unavailable");
    setText("verifySupply", "Unavailable");
    setText("verifyStatus", "Could not read the token contract from the public BNB Chain RPC.");
    $("verifyStatus")?.classList.add("is-bad");
  }
}

function bind() {
  $("btnCopy")?.addEventListener("click", copyAddress);
  $("btnWallet")?.addEventListener("click", addToWallet);
}

function start() {
  bind();
  renderIdentity();
  if (isTokenLive(cfg)) verifyOnChain();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start);
} else {
  start();
}
