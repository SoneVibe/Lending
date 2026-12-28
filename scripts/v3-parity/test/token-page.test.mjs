// Run: node --test scripts/v3-parity/test/*.test.mjs
// Pre-deploy SONEVIBE page: empty addresses, English copy, no live nav or token-list entry.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const docs = path.join(root, "docs");
const read = (file) => fs.readFileSync(path.join(docs, file), "utf8");
const configSource = read("js/token-config.js");
const pageSource = read("js/token-page.js");
const html = read("token.html");
const css = read("css/token.css");
const nav = read("nav.js");
const tokenList = read("token-list.json");
const staged = JSON.parse(read("data/sonevibe-token-list-entry.json"));

const {
  SONEVIBE_TOKEN_CONFIG,
  isValidAddress,
  isTokenLive,
  v3BuyUrl,
  bscScanTokenUrl,
  dexScreenerPoolUrl,
  dexScreenerEmbedUrl,
} = await import("data:text/javascript;base64," + Buffer.from(configSource).toString("base64"));

const LIVE_TOKEN = "0x55d398326f99059fF775485246999027B3197955";
const LIVE_POOL = "0x4d6d27e419181d384bb56d884e917eda1e5acd6e";
const liveCfg = {
  ...SONEVIBE_TOKEN_CONFIG,
  tokenAddress: LIVE_TOKEN,
  poolAddress: LIVE_POOL,
};

const PAGE_FILES = [
  ["js/token-config.js", configSource],
  ["js/token-page.js", pageSource],
  ["token.html", html],
  ["css/token.css", css],
];

test("SONEVIBE_TOKEN_CONFIG keeps pre-deploy safe defaults", () => {
  assert.equal(SONEVIBE_TOKEN_CONFIG.name, "Sonevibe");
  assert.equal(SONEVIBE_TOKEN_CONFIG.symbol, "SONEVIBE");
  assert.equal(SONEVIBE_TOKEN_CONFIG.decimals, 18);
  assert.equal(SONEVIBE_TOKEN_CONFIG.fixedSupply, "100000000");
  assert.equal(SONEVIBE_TOKEN_CONFIG.chainId, 56);
  assert.equal(SONEVIBE_TOKEN_CONFIG.chainName, "BNB Chain");
  assert.equal(SONEVIBE_TOKEN_CONFIG.tokenAddress, "");
  assert.equal(SONEVIBE_TOKEN_CONFIG.poolAddress, "");
  assert.equal(SONEVIBE_TOKEN_CONFIG.quoteSymbol, "USDT");
  assert.equal(SONEVIBE_TOKEN_CONFIG.quoteAddress, "0x55d398326f99059fF775485246999027B3197955");
  assert.equal(SONEVIBE_TOKEN_CONFIG.logoPath, "icons/sonevibe.png");
  assert.equal(SONEVIBE_TOKEN_CONFIG.logoUrl, "https://sonevibe.github.io/Lending/icons/sonevibe.png");
  assert.equal(SONEVIBE_TOKEN_CONFIG.explorerBase, "https://bscscan.com");
  assert.equal(isTokenLive(SONEVIBE_TOKEN_CONFIG), false);
});

test("address validation rejects empty, zero, and malformed values", () => {
  assert.equal(isValidAddress(""), false);
  assert.equal(isValidAddress("   "), false);
  assert.equal(isValidAddress(null), false);
  assert.equal(isValidAddress(undefined), false);
  assert.equal(isValidAddress("0x0"), false);
  assert.equal(isValidAddress("0x0000000000000000000000000000000000000000"), false);
  assert.equal(isValidAddress("0x0000000000000000000000000000000000000001"), true);
  assert.equal(isValidAddress(LIVE_TOKEN), true);
  assert.equal(isValidAddress("55d398326f99059fF775485246999027B3197955"), false);
  assert.equal(isValidAddress("0x55d398326f99059fF775485246999027B3197955aa"), false);
  assert.equal(isTokenLive({ ...SONEVIBE_TOKEN_CONFIG, tokenAddress: "0x0000000000000000000000000000000000000000" }), false);
  assert.equal(isTokenLive(liveCfg), true);
});

test("live URL helpers stay empty until addresses are valid", () => {
  assert.equal(v3BuyUrl(SONEVIBE_TOKEN_CONFIG), "v3.html?tab=swap");
  assert.equal(bscScanTokenUrl(SONEVIBE_TOKEN_CONFIG), "");
  assert.equal(dexScreenerPoolUrl(SONEVIBE_TOKEN_CONFIG), "");
  assert.equal(dexScreenerEmbedUrl(SONEVIBE_TOKEN_CONFIG), "");

  assert.equal(v3BuyUrl(liveCfg), "v3.html?tab=swap&in=USDT&out=" + LIVE_TOKEN);
  assert.equal(bscScanTokenUrl(liveCfg), "https://bscscan.com/token/" + LIVE_TOKEN);
  assert.equal(dexScreenerPoolUrl(liveCfg), "https://dexscreener.com/bsc/" + LIVE_POOL);
  assert.equal(
    dexScreenerEmbedUrl(liveCfg),
    "https://dexscreener.com/bsc/" + LIVE_POOL + "?embed=1&theme=dark&trades=0&info=0",
  );
  assert.equal(dexScreenerPoolUrl({ ...liveCfg, poolAddress: "" }), "");
  assert.equal(dexScreenerEmbedUrl({ ...liveCfg, poolAddress: "0x0000000000000000000000000000000000000000" }), "");
});

test("token page copy is English and includes the required disclosures", () => {
  const required = [
    "Pre-launch · Pending mainnet deployment on BNB Chain",
    "Contract address will be published here immediately after mainnet deployment.",
    "Only trust the SONEVIBE contract address published on this page and on official SoneVibe channels.",
    "Buy SONEVIBE on SoneVibe DEX V3",
    "Add SONEVIBE to Wallet",
    "100,000,000 SONEVIBE",
    "100% fair-launch to market",
    "0% founder/team allocation",
    "variable, not guaranteed",
    "Nothing on this page is financial advice",
    "potential loss of principal",
  ];
  for (const text of required) assert.equal(html.includes(text), true, text);
  assert.equal(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(html), false, "token.html must stay English-only");
  assert.equal(html.includes("innerHTML"), false);
  assert.equal(html.includes("onclick="), false);
  assert.equal(html.includes("onerror="), false);
});

test("token scripts never use innerHTML, secrets, or forbidden mentions", () => {
  for (const [file, source] of PAGE_FILES) {
    const low = source.toLowerCase();
    assert.equal(source.includes("innerHTML"), false, file);
    assert.equal(source.includes("outerHTML"), false, file);
    assert.equal(source.includes("insertAdjacentHTML"), false, file);
    assert.equal(low.includes("mnemonic"), false, file);
    assert.equal(/\b(api[_-]?key|secret[_-]?key|BEGIN PRIVATE KEY)\b/i.test(source), false, file);
    assert.equal(/0x[a-fA-F0-9]{64}/.test(source), false, file);
  }
  assert.equal(pageSource.includes("wallet_watchAsset"), true);
  assert.equal(pageSource.includes("createElement"), true);
  assert.equal(pageSource.includes("textContent"), true);
  assert.equal(configSource.includes("0x0000000000000000000000000000000000000000"), true);
  assert.equal(SONEVIBE_TOKEN_CONFIG.tokenAddress.includes("0x"), false);
});

test("nav and token list stay unchanged before deploy", () => {
  assert.equal(nav.includes("token.html"), false);
  assert.equal(nav.includes("SONEVIBE"), false);
  const list = JSON.parse(tokenList);
  assert.equal(list.tokens.some((token) => String(token.symbol).toUpperCase() === "SONEVIBE"), false);
  assert.equal(tokenList.includes("SONEVIBE"), false);
  assert.equal(staged.chainId, 56);
  assert.equal(staged.symbol, "SONEVIBE");
  assert.equal(staged.name, "Sonevibe");
  assert.equal(staged.decimals, 18);
  assert.equal(staged.logoURI, "icons/sonevibe.png");
  assert.equal(staged.address, "REPLACE_WITH_DEPLOYED_CHECKSUM_ADDRESS");
});

test("official logos exist at 500x500 and 256x256", () => {
  for (const [file, size] of [["icons/sonevibe.png", 500], ["icons/sonevibe-256.png", 256]]) {
    const bytes = fs.readFileSync(path.join(docs, file));
    assert.equal(bytes[0], 0x89);
    assert.equal(bytes[1], 0x50);
    assert.equal(bytes[2], 0x4e);
    assert.equal(bytes[3], 0x47);
    assert.equal(bytes.readUInt32BE(16), size, file + " width");
    assert.equal(bytes.readUInt32BE(20), size, file + " height");
  }
});
