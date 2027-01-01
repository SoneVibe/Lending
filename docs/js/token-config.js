// SONEVIBE token page config for the verified BNB Chain deployment.
// Never put a fake, sample, or zero address here.
// Addresses and chainId are read only from this module. URL parameters cannot override them.

export const SONEVIBE_TOKEN_CONFIG = {
  name: "Sonevibe",
  symbol: "SONEVIBE",
  decimals: 18,
  fixedSupply: "100000000",
  chainId: 56,
  chainName: "BNB Chain",
  tokenAddress: "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99",
  poolAddress: "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8",
  quoteSymbol: "USDT",
  quoteAddress: "0x55d398326f99059fF775485246999027B3197955",
  quoteDecimals: 18,
  quoterV2Address: "0x923dc2618Ba7ADe88f9e8CF41b9dF8ea581b3F94",
  swapRouterAddress: "0xfb1c199B8C6F906F86961E9b6943edE918Bf454c",
  factoryAddress: "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0",
  positionManagerAddress: "0x15E861a0b6f6AD1646a3002cfA924D59b114663C",
  burnAddress: "0x000000000000000000000000000000000000dEaD",
  fee: 10000,
  tickSpacing: 200,
  launchNftId: "19",
  runtimeKeccak256: "0xf29597adbd046da03f4db4541ca9d6d0412535f94c397ac95768ee2f26a37c74",
  runtimeSha256: "cb5e7e1cd7d242103a8175ecad4b8e6837bc1a8b18ba465a68caa3bed4954e8d",
  logoPath: "icons/sonevibe.png",
  logoUrl: "https://sonevibe.github.io/Lending/icons/sonevibe.png",
  explorerBase: "https://bscscan.com",
  pageUrl: "https://sonevibe.github.io/Lending/token.html",
  docsUrl: "https://sonevibe.github.io/Lending/token-docs.html",
};

export const SONEVIBE_AGENT_FEEDS = [
  {
    id: "stats",
    label: "BNB V3 stats",
    url: "https://sonevibe.github.io/Lending/data/v3-stats.json",
    path: "data/v3-stats.json",
    description: "BNB snapshot. Use this file for pool TVL only when the pool row has tvlMethod independent-price-v1. SONEVIBE is excluded from TVL.",
    updates: "Indexer about hourly. Fresh for up to 2 hours.",
  },
  {
    id: "tokenEntry",
    label: "SONEVIBE token entry",
    url: "https://sonevibe.github.io/Lending/data/sonevibe-token-list-entry.json",
    path: "data/sonevibe-token-list-entry.json",
    description: "Official SONEVIBE token: chain, address, symbol, name, decimals and logo",
    updates: "Static file, changes with site releases",
  },
  {
    id: "tokenList",
    label: "Token list",
    url: "https://sonevibe.github.io/Lending/token-list.json",
    path: "token-list.json",
    description: "SoneVibe token list; SONEVIBE is one entry in tokens",
    updates: "Static file, changes with site releases",
  },
  {
    id: "pools",
    label: "V3 pools",
    url: "https://sonevibe.github.io/Lending/api/v1/pools.json",
    path: "api/v1/pools.json",
    description: "Indexed V3 pools, including the SONEVIBE/USDT pool, its tokens and fee tier. Derived feed: copies tvlUsd without tvlMethod, so it cannot distinguish the older TVL.",
    updates: "Scheduled every 20 minutes and after stats updates",
  },
  {
    id: "liquidity",
    label: "V3 liquidity",
    url: "https://sonevibe.github.io/Lending/api/v1/liquidity.json",
    path: "api/v1/liquidity.json",
    description: "Per-pool balances, current tick and active liquidity, including the SONEVIBE pool. Derived feed: copies tvlUsd without tvlMethod.",
    updates: "Scheduled every 20 minutes and after stats updates",
  },
  {
    id: "contracts",
    label: "V3 contracts",
    url: "https://sonevibe.github.io/Lending/api/v1/contracts.json",
    path: "api/v1/contracts.json",
    description: "V3 contract addresses, ABIs and RPC URLs per network. General DEX data; no token entry",
    updates: "Scheduled every 20 minutes and after stats updates",
  },
  {
    id: "networks",
    label: "Networks",
    url: "https://sonevibe.github.io/Lending/api/v1/networks.json",
    path: "api/v1/networks.json",
    description: "Supported networks, RPC URLs and fee tiers. General DEX data",
    updates: "Scheduled every 20 minutes and after stats updates",
  },
  {
    id: "agents",
    label: "agents.json",
    url: "https://sonevibe.github.io/Lending/agents.json",
    path: "agents.json",
    description: "Index of SoneVibe agent resources",
    updates: "Static file, changes with site releases",
  },
  {
    id: "llms",
    label: "llms.txt",
    url: "https://sonevibe.github.io/Lending/llms.txt",
    path: "llms.txt",
    description: "SoneVibe discovery notes for language models",
    updates: "Static file, changes with site releases",
  },
  {
    id: "openapi",
    label: "OpenAPI",
    url: "https://sonevibe.github.io/Lending/openapi.json",
    path: "openapi.json",
    description: "OpenAPI 3.1 description of the public read-only feeds",
    updates: "Static file, changes with site releases",
  },
  {
    id: "agentCard",
    label: "Agent card",
    url: "https://sonevibe.github.io/Lending/.well-known/agent.json",
    path: ".well-known/agent.json",
    description: "Static discovery card for SoneVibe DEX V3",
    updates: "Static file, changes with site releases",
  },
  {
    id: "agentRegistration",
    label: "Agent registration",
    url: "https://sonevibe.github.io/Lending/.well-known/agent-registration.json",
    path: ".well-known/agent-registration.json",
    description: "ERC-8004 registration for SoneVibe DeFi, agent ID 398753 on BNB Chain",
    updates: "Static file, changes with site releases",
  },
];

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export function isValidAddress(addr) {
  if (typeof addr !== "string") return false;
  const value = addr.trim();
  if (!ADDRESS_RE.test(value)) return false;
  return value.toLowerCase() !== ZERO_ADDRESS;
}

export function isTokenLive(cfg) {
  return Boolean(cfg) && Number(cfg.chainId) === 56 && isValidAddress(cfg.tokenAddress);
}

export function v3BuyUrl(cfg) {
  if (!isTokenLive(cfg)) return "v3.html?tab=swap";
  const params = new URLSearchParams();
  params.set("tab", "swap");
  params.set("in", cfg.quoteSymbol || "USDT");
  params.set("out", cfg.tokenAddress.trim());
  params.set("fee", String(cfg.fee));
  return "v3.html?" + params.toString();
}

export function v3NewPositionUrl(cfg) {
  if (!isTokenLive(cfg)) return "v3.html?tab=new";
  const params = new URLSearchParams();
  params.set("tab", "new");
  params.set("in", cfg.quoteSymbol || "USDT");
  params.set("out", cfg.tokenAddress.trim());
  params.set("fee", String(cfg.fee));
  return "v3.html?" + params.toString();
}

export function v3SellUrl(cfg) {
  if (!isTokenLive(cfg)) return "v3.html?tab=swap";
  const params = new URLSearchParams();
  params.set("tab", "swap");
  params.set("in", cfg.tokenAddress.trim());
  params.set("out", cfg.quoteSymbol || "USDT");
  params.set("fee", String(cfg.fee));
  return "v3.html?" + params.toString();
}

export function bscScanTokenUrl(cfg) {
  if (!isTokenLive(cfg)) return "";
  const base = String(cfg.explorerBase || "https://bscscan.com").replace(/\/$/, "");
  return base + "/token/" + cfg.tokenAddress.trim();
}

export function explorerAddressUrl(cfg, address) {
  if (!cfg || !isValidAddress(address)) return "";
  const base = String(cfg.explorerBase || "https://bscscan.com").replace(/\/$/, "");
  return base + "/address/" + address.trim();
}

export function bscScanAddressUrl(cfg, address) {
  return explorerAddressUrl(cfg, address);
}

export function sourcifyTokenUrl(cfg) {
  if (!isTokenLive(cfg)) return "";
  return "https://sourcify.dev/server/v2/contract/56/" + cfg.tokenAddress.trim() + "?fields=metadata";
}

export function dexScreenerPoolUrl(cfg) {
  if (!cfg || !isValidAddress(cfg.poolAddress)) return "";
  return "https://dexscreener.com/bsc/" + cfg.poolAddress.trim();
}

export function dexScreenerEmbedUrl(cfg) {
  const poolUrl = dexScreenerPoolUrl(cfg);
  if (!poolUrl) return "";
  return poolUrl + "?embed=1&theme=dark&trades=0&info=0";
}

export function officialAddress(cfg, key) {
  if (!cfg || typeof key !== "string") return "";
  const value = cfg[key];
  return isValidAddress(value) ? value.trim() : "";
}

export function copyValueForKey(cfg, key) {
  if (!cfg || typeof key !== "string") return "";
  if (key === "chainId") return String(cfg.chainId);
  if (key === "fee") return String(cfg.fee);
  if (key === "runtimeKeccak256") return String(cfg.runtimeKeccak256 || "");
  if (key === "runtimeSha256") return String(cfg.runtimeSha256 || "");
  if (key === "pageUrl") return String(cfg.pageUrl || "");
  const feed = SONEVIBE_AGENT_FEEDS.find((item) => item.id === key);
  if (feed) return feed.url;
  return officialAddress(cfg, key);
}
