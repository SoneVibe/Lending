// SONEVIBE token page config for the verified BNB Chain deployment.
// Never put a fake, sample, or zero address here.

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
  logoPath: "icons/sonevibe.png",
  logoUrl: "https://sonevibe.github.io/Lending/icons/sonevibe.png",
  explorerBase: "https://bscscan.com",
};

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
  return "v3.html?" + params.toString();
}

export function bscScanTokenUrl(cfg) {
  if (!isTokenLive(cfg)) return "";
  const base = String(cfg.explorerBase || "https://bscscan.com").replace(/\/$/, "");
  return base + "/token/" + cfg.tokenAddress.trim();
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
