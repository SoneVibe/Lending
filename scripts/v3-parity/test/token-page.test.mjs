// Run: node --test scripts/v3-parity/test/*.test.mjs
// Live SONEVIBE page: checksummed addresses, English copy, nav and token-list entry.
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

const LIVE_TOKEN = "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99";
const LIVE_POOL = "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8";

const PAGE_FILES = [
  ["js/token-config.js", configSource],
  ["js/token-page.js", pageSource],
  ["token.html", html],
  ["css/token.css", css],
  ["nav.js", nav],
];

test("SONEVIBE_TOKEN_CONFIG holds the live checksummed addresses", () => {
  assert.equal(SONEVIBE_TOKEN_CONFIG.name, "Sonevibe");
  assert.equal(SONEVIBE_TOKEN_CONFIG.symbol, "SONEVIBE");
  assert.equal(SONEVIBE_TOKEN_CONFIG.decimals, 18);
  assert.equal(SONEVIBE_TOKEN_CONFIG.fixedSupply, "100000000");
  assert.equal(SONEVIBE_TOKEN_CONFIG.chainId, 56);
  assert.equal(SONEVIBE_TOKEN_CONFIG.chainName, "BNB Chain");
  assert.equal(SONEVIBE_TOKEN_CONFIG.tokenAddress, LIVE_TOKEN);
  assert.equal(SONEVIBE_TOKEN_CONFIG.poolAddress, LIVE_POOL);
  assert.equal(SONEVIBE_TOKEN_CONFIG.quoteSymbol, "USDT");
  assert.equal(SONEVIBE_TOKEN_CONFIG.quoteAddress, "0x55d398326f99059fF775485246999027B3197955");
  assert.equal(SONEVIBE_TOKEN_CONFIG.logoPath, "icons/sonevibe.png");
  assert.equal(SONEVIBE_TOKEN_CONFIG.logoUrl, "https://sonevibe.github.io/Lending/icons/sonevibe.png");
  assert.equal(SONEVIBE_TOKEN_CONFIG.explorerBase, "https://bscscan.com");
  assert.equal(isTokenLive(SONEVIBE_TOKEN_CONFIG), true);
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
  assert.equal(isValidAddress(LIVE_POOL), true);
  assert.equal(isValidAddress("74d9431C9cD7a1872FCEf824348a8475F6E0Ef99"), false);
  assert.equal(isValidAddress("0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99aa"), false);
  assert.equal(isTokenLive({ ...SONEVIBE_TOKEN_CONFIG, tokenAddress: "0x0000000000000000000000000000000000000000" }), false);
  assert.equal(isTokenLive({ ...SONEVIBE_TOKEN_CONFIG, tokenAddress: "" }), false);
});

test("live URL helpers use the verified token and pool addresses", () => {
  assert.equal(v3BuyUrl(SONEVIBE_TOKEN_CONFIG), "v3.html?tab=swap&in=USDT&out=" + LIVE_TOKEN);
  assert.equal(bscScanTokenUrl(SONEVIBE_TOKEN_CONFIG), "https://bscscan.com/token/" + LIVE_TOKEN);
  assert.equal(dexScreenerPoolUrl(SONEVIBE_TOKEN_CONFIG), "https://dexscreener.com/bsc/" + LIVE_POOL);
  assert.equal(
    dexScreenerEmbedUrl(SONEVIBE_TOKEN_CONFIG),
    "https://dexscreener.com/bsc/" + LIVE_POOL + "?embed=1&theme=dark&trades=0&info=0",
  );
  assert.equal(v3BuyUrl({ ...SONEVIBE_TOKEN_CONFIG, tokenAddress: "" }), "v3.html?tab=swap");
  assert.equal(bscScanTokenUrl({ ...SONEVIBE_TOKEN_CONFIG, tokenAddress: "" }), "");
  assert.equal(dexScreenerPoolUrl({ ...SONEVIBE_TOKEN_CONFIG, poolAddress: "" }), "");
  assert.equal(dexScreenerEmbedUrl({ ...SONEVIBE_TOKEN_CONFIG, poolAddress: "0x0000000000000000000000000000000000000000" }), "");
});

test("token page copy is English and includes the required disclosures", () => {
  const required = [
    "Live on BNB Chain",
    LIVE_TOKEN,
    LIVE_POOL,
    "Only trust the SONEVIBE contract address published on this page and on official SoneVibe channels.",
    "Buy SONEVIBE on SoneVibe DEX V3",
    "Add SONEVIBE to Wallet",
    "SONEVIBE is listed on SoneVibe DEX V3",
    "USDT to SONEVIBE",
    "100,000,000 SONEVIBE",
    "100% fair-launch to market",
    "0% founder/team allocation",
    "1% fee tier",
    "$0.0010081",
    "$9.973",
    "LP NFT #19",
    "0x000000000000000000000000000000000000dEaD",
    "deployer balance 0",
    "variable, not guaranteed",
    "Nothing on this page is financial advice",
    "potential loss of principal",
  ];
  for (const text of required) assert.equal(html.includes(text), true, text);
  assert.equal(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(html), false, "token.html must stay English-only");
  assert.equal(html.includes("noindex"), false);
  assert.equal(html.includes("innerHTML"), false);
  assert.equal(html.includes("onclick="), false);
  assert.equal(html.includes("onerror="), false);
  assert.equal(html.toLowerCase().includes("cuba"), false);
  assert.equal(html.toLowerCase().includes("grok"), false);
});

test("token scripts never use innerHTML, secrets, ellipsis, or forbidden mentions", () => {
  for (const [file, source] of PAGE_FILES) {
    const low = source.toLowerCase();
    assert.equal(source.includes("innerHTML"), file === "nav.js", file);
    if (file !== "nav.js") {
      assert.equal(source.includes("outerHTML"), false, file);
      assert.equal(source.includes("insertAdjacentHTML"), false, file);
    }
    assert.equal(source.includes("…"), false, file);
    assert.equal(source.includes("..."), false, file);
    assert.equal(low.includes("mnemonic"), false, file);
    assert.equal(low.includes("cuba"), false, file);
    assert.equal(low.includes("grok"), false, file);
    assert.equal(/\b(api[_-]?key|secret[_-]?key|BEGIN PRIVATE KEY)\b/i.test(source), false, file);
    assert.equal(/0x[a-fA-F0-9]{64}/.test(source), false, file);
  }
  assert.equal(pageSource.includes("wallet_watchAsset"), true);
  assert.equal(pageSource.includes('chainId).toLowerCase() !== "0x38"') || pageSource.includes('!== "0x38"'), true);
  assert.equal(pageSource.includes('referrerPolicy = "no-referrer"'), true);
  assert.equal(pageSource.includes('sandbox", "allow-scripts allow-same-origin allow-popups"'), true);
  assert.equal(pageSource.includes("createElement"), true);
  assert.equal(pageSource.includes("textContent"), true);
  assert.equal(pageSource.includes("token.name()"), true);
  assert.equal(pageSource.includes("token.symbol()"), true);
  assert.equal(pageSource.includes("token.decimals()"), true);
  assert.equal(pageSource.includes("token.totalSupply()"), true);
});

test("nav and token list include the live SONEVIBE entry", () => {
  assert.equal(nav.includes("token.html"), true);
  assert.equal(nav.includes("SONEVIBE"), true);
  assert.equal(nav.includes("['token.html', 'SONEVIBE']"), true);
  const list = JSON.parse(tokenList);
  const entry = list.tokens.find((token) => String(token.symbol).toUpperCase() === "SONEVIBE");
  assert.ok(entry);
  assert.equal(entry.chainId, 56);
  assert.equal(entry.address, LIVE_TOKEN);
  assert.equal(entry.name, "Sonevibe");
  assert.equal(entry.decimals, 18);
  assert.equal(entry.logoURI, "icons/sonevibe.png");
  assert.equal(staged.chainId, 56);
  assert.equal(staged.symbol, "SONEVIBE");
  assert.equal(staged.name, "Sonevibe");
  assert.equal(staged.decimals, 18);
  assert.equal(staged.logoURI, "icons/sonevibe.png");
  assert.equal(staged.address, LIVE_TOKEN);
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
