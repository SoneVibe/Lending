/* SoneVibe Bridge: EVM networks and canonical tokens.
   Addresses below were checked against docs/deployments/*.json, docs/token-list.json,
   docs/js/v3/chains.js, and live symbol()/decimals() reads. Native gas tokens use
   address "native" in this registry. Providers receive the format each API expects. */

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const NATIVE_ADDRESS = "native";
export const QUOTE_SENDER = "0x1111111111111111111111111111111111111111";
export const DEFAULT_SLIPPAGE_BPS = 50;
export const MAX_UINT256 = (1n << 256n) - 1n;
export const ETHEREUM_USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";

export const FEE_RECIPIENT = "0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE";
export const STABLE_FEE_BPS = 5;
export const VOLATILE_FEE_BPS = 10;
export const STABLE_TOKEN_KEYS = new Set(["USDT", "USDC", "USDC.e", "DAI"]);
export const LIFI_INTEGRATOR = "sonevibe";
// LI.FI returns HTTP 400 until `sonevibe` + fee wallet `0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE` are registered on `https://portal.li.fi/`. Keeping `false` preserves live LI.FI quotes while enabling 1-line activation once registered.
export const LIFI_FEE_ENABLED = false;

export const CHAINS = [
  {
    chainId: 56,
    key: "bnb",
    name: "BNB Chain",
    walletName: "BNB Smart Chain",
    explorer: "https://bscscan.com",
    explorerName: "BscScan",
    rpcUrls: ["https://bsc-dataseed.binance.org/", "https://bsc-dataseed1.defibit.io/"],
    native: { symbol: "BNB", name: "BNB", decimals: 18, logoURI: "icons/bnb.png" },
    tokens: [
      { key: "BNB", symbol: "BNB", name: "BNB", decimals: 18, address: NATIVE_ADDRESS, native: true, logoURI: "icons/bnb.png" },
      { key: "USDT", symbol: "USDT", name: "Tether USD", decimals: 18, address: "0x55d398326f99059fF775485246999027B3197955", logoURI: "icons/tether.svg" },
      { key: "USDC", symbol: "USDC", name: "USD Coin", decimals: 18, address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", logoURI: "icons/usdc.svg" },
      { key: "DAI", symbol: "DAI", name: "DAI", decimals: 18, address: "0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3", logoURI: "icons/dai.png" },
      { key: "ETH", symbol: "ETH", name: "Ether", decimals: 18, address: "0x2170Ed0880ac9A755fd29B2688956BD959F933F8", logoURI: "icons/weth.svg" }
    ]
  },
  {
    chainId: 1,
    key: "ethereum",
    name: "Ethereum",
    walletName: "Ethereum",
    explorer: "https://etherscan.io",
    explorerName: "Etherscan",
    rpcUrls: ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org"],
    native: { symbol: "ETH", name: "Ether", decimals: 18, logoURI: "icons/weth.svg" },
    tokens: [
      { key: "ETH", symbol: "ETH", name: "Ether", decimals: 18, address: NATIVE_ADDRESS, native: true, logoURI: "icons/weth.svg" },
      { key: "USDC", symbol: "USDC", name: "USD Coin", decimals: 6, address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", logoURI: "icons/usdc.svg" },
      { key: "USDT", symbol: "USDT", name: "Tether USD", decimals: 6, address: ETHEREUM_USDT, logoURI: "icons/usdt.svg" },
      { key: "DAI", symbol: "DAI", name: "Dai Stablecoin", decimals: 18, address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", logoURI: "icons/dai.png" }
    ]
  },
  {
    chainId: 8453,
    key: "base",
    name: "Base",
    walletName: "Base",
    explorer: "https://basescan.org",
    explorerName: "Basescan",
    rpcUrls: ["https://mainnet.base.org"],
    native: { symbol: "ETH", name: "Ether", decimals: 18, logoURI: "icons/weth.svg" },
    tokens: [
      { key: "ETH", symbol: "ETH", name: "Ether", decimals: 18, address: NATIVE_ADDRESS, native: true, logoURI: "icons/weth.svg" },
      { key: "USDC", symbol: "USDC", name: "USD Coin", decimals: 6, address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", logoURI: "icons/usdc.svg" },
      { key: "USDT", symbol: "USDT", name: "Bridged Tether USD", decimals: 6, address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", logoURI: "icons/base-usdt.png" },
      { key: "DAI", symbol: "DAI", name: "Dai Stablecoin", decimals: 18, address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", logoURI: "icons/dai.png" }
    ]
  },
  {
    chainId: 42161,
    key: "arbitrum",
    name: "Arbitrum",
    walletName: "Arbitrum One",
    explorer: "https://arbiscan.io",
    explorerName: "Arbiscan",
    rpcUrls: ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one.publicnode.com"],
    native: { symbol: "ETH", name: "Ether", decimals: 18, logoURI: "icons/weth.svg" },
    tokens: [
      { key: "ETH", symbol: "ETH", name: "Ether", decimals: 18, address: NATIVE_ADDRESS, native: true, logoURI: "icons/weth.svg" },
      { key: "USDC", symbol: "USDC", name: "USD Coin", decimals: 6, address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", logoURI: "icons/usdc.svg" },
      { key: "USDT", symbol: "USDT", name: "USD₮0", decimals: 6, address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", logoURI: "icons/tether.svg" },
      { key: "DAI", symbol: "DAI", name: "Dai Stablecoin", decimals: 18, address: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", logoURI: "icons/dai.png" }
    ]
  },
  {
    chainId: 1868,
    key: "soneium",
    name: "Soneium",
    walletName: "Soneium",
    explorer: "https://soneium.blockscout.com",
    explorerName: "Blockscout",
    rpcUrls: ["https://rpc.soneium.org", "https://soneium-rpc.publicnode.com"],
    native: { symbol: "ETH", name: "Ether", decimals: 18, logoURI: "icons/weth.svg" },
    tokens: [
      { key: "ETH", symbol: "ETH", name: "Ether", decimals: 18, address: NATIVE_ADDRESS, native: true, logoURI: "icons/weth.svg" },
      { key: "USDC.e", symbol: "USDC.e", name: "Bridged USDC", decimals: 6, address: "0xbA9986D2381edf1DA03B0B9c1f8b00dc4AacC369", logoURI: "icons/usdc.e.svg" },
      { key: "USDT", symbol: "USDT", name: "Tether USD", decimals: 6, address: "0x3A337a6adA9d885b6Ad95ec48F9b75f197b5AE35", logoURI: "icons/usdt.svg" }
    ]
  }
];

export function chainById(chainId) {
  const id = Number(chainId);
  return CHAINS.find((chain) => chain.chainId === id) || null;
}

export function tokenByKey(chainId, key) {
  const chain = chainById(chainId);
  if (!chain) return null;
  return chain.tokens.find((token) => token.key === key) || null;
}

export function isNativeToken(token) {
  return !!(token && (token.native || token.address === NATIVE_ADDRESS));
}

export function isStableToken(token) {
  return !!(token && STABLE_TOKEN_KEYS.has(token.key));
}

export function appFeeBpsForRoute(fromToken, toToken) {
  return isStableToken(fromToken) && isStableToken(toToken) ? STABLE_FEE_BPS : VOLATILE_FEE_BPS;
}

export function formatFeeBps(bps) {
  const value = Number(bps);
  if (!Number.isFinite(value) || value === 0) return "0%";
  return (value / 100).toFixed(2) + "%";
}

// LI.FI, Relay and Across all accept the zero address for a native gas token.
// Across rejects 0xEeee…EEeE. Wrapped WETH/WBNB is a different asset.
export function providerTokenAddress(token) {
  if (!token) return "";
  return isNativeToken(token) ? ZERO_ADDRESS : token.address;
}

export function explorerTxUrl(chainId, hash) {
  const chain = chainById(chainId);
  if (!chain || !hash) return "";
  return chain.explorer + "/tx/" + hash;
}

export function explorerAddressUrl(chainId, address) {
  const chain = chainById(chainId);
  if (!chain || !address) return "";
  return chain.explorer + "/address/" + address;
}

export function walletAddParams(chain) {
  return {
    chainId: "0x" + chain.chainId.toString(16),
    chainName: chain.walletName,
    nativeCurrency: { name: chain.native.name, symbol: chain.native.symbol, decimals: chain.native.decimals },
    rpcUrls: chain.rpcUrls.slice(),
    blockExplorerUrls: [chain.explorer]
  };
}

export const NATIVE_ETH_GAS_RESERVE = 2n * 10n ** 15n; // 0.002 ETH
export const NATIVE_BNB_GAS_RESERVE = 5n * 10n ** 15n; // 0.005 BNB
export const SONEIUM_CHAIN_ID = 1868;

export function nativeGasReserveWei(token) {
  if (!isNativeToken(token)) return 0n;
  if (token.symbol === "BNB" || token.key === "BNB") return NATIVE_BNB_GAS_RESERVE;
  return NATIVE_ETH_GAS_RESERVE;
}

export function mapTokenKeyForChain(tokenKey, destChainId) {
  const chain = chainById(destChainId);
  if (!chain) return tokenKey || "";
  const key = String(tokenKey || "");
  if (chain.tokens.some((token) => token.key === key)) return key;
  if (key === "USDC" && Number(destChainId) === SONEIUM_CHAIN_ID && tokenByKey(SONEIUM_CHAIN_ID, "USDC.e")) {
    return "USDC.e";
  }
  if (key === "USDC.e" && Number(destChainId) !== SONEIUM_CHAIN_ID && tokenByKey(destChainId, "USDC")) {
    return "USDC";
  }
  if (key === "BNB") {
    const eth = chain.tokens.find((token) => token.key === "ETH");
    if (eth) return "ETH";
  }
  if (key === "ETH") {
    const bnb = chain.tokens.find((token) => token.key === "BNB" && token.native);
    if (bnb) return "BNB";
  }
  const stable = chain.tokens.find((token) => STABLE_TOKEN_KEYS.has(token.key));
  return (stable || chain.tokens[0]).key;
}

export function defaultTokenKey(chain, prefer) {
  if (!chain) return "";
  if (prefer && chain.tokens.some((token) => token.key === prefer)) return prefer;
  const mapped = prefer ? mapTokenKeyForChain(prefer, chain.chainId) : "";
  if (mapped && chain.tokens.some((token) => token.key === mapped)) return mapped;
  const stable = chain.tokens.find((token) => STABLE_TOKEN_KEYS.has(token.key));
  return (stable || chain.tokens[0]).key;
}

export function flipRoute(route) {
  const fromChainId = Number(route && route.toChainId);
  const toChainId = Number(route && route.fromChainId);
  return {
    fromChainId,
    toChainId,
    fromTokenKey: mapTokenKeyForChain(route && route.toTokenKey, fromChainId),
    toTokenKey: mapTokenKeyForChain(route && route.fromTokenKey, toChainId)
  };
}

export function amountFromPercent(balance, percent, token) {
  let bal;
  try { bal = BigInt(balance); } catch (error) { return 0n; }
  if (bal < 0n) bal = 0n;
  const pct = Number(percent);
  if (!Number.isFinite(pct) || pct <= 0) return 0n;
  if (pct >= 100) {
    if (isNativeToken(token)) {
      const reserve = nativeGasReserveWei(token);
      return bal > reserve ? bal - reserve : 0n;
    }
    return bal;
  }
  return (bal * BigInt(Math.round(pct))) / 100n;
}

export function parseUsdAmount(value) {
  if (value == null || value === "") return null;
  const number = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(number)) return null;
  return number;
}

export function formatUsdApprox(value) {
  const number = parseUsdAmount(value);
  if (number == null) return "";
  const sign = number < 0 ? "-" : "";
  return "≈ " + sign + "$" + Math.abs(number).toFixed(2);
}

export function formatUsdDelta(delta, versus) {
  const number = parseUsdAmount(delta);
  if (number == null) return "";
  const abs = Math.abs(number).toFixed(2);
  const sign = number > 0 ? "+" : number < 0 ? "-" : "";
  return sign + "$" + abs + " vs " + versus;
}
