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
  SONEVIBE_AGENT_FEEDS,
  isValidAddress,
  isTokenLive,
  v3BuyUrl,
  v3SellUrl,
  bscScanTokenUrl,
  dexScreenerPoolUrl,
  dexScreenerEmbedUrl,
  copyValueForKey,
} = await import("data:text/javascript;base64," + Buffer.from(configSource).toString("base64"));

const LIVE_TOKEN = "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99";
const LIVE_POOL = "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8";
const DEAD = "0x000000000000000000000000000000000000dEaD";

const PAGE_FILES = [
  ["js/token-config.js", configSource],
  ["js/token-page.js", pageSource],
  ["js/token-curve.js", fs.readFileSync(path.join(docs, "js/token-curve.js"), "utf8")],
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
  assert.equal(SONEVIBE_TOKEN_CONFIG.swapRouterAddress, "0xfb1c199B8C6F906F86961E9b6943edE918Bf454c");
  assert.equal(SONEVIBE_TOKEN_CONFIG.quoterV2Address, "0x923dc2618Ba7ADe88f9e8CF41b9dF8ea581b3F94");
  assert.equal(SONEVIBE_TOKEN_CONFIG.factoryAddress, "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0");
  assert.equal(SONEVIBE_TOKEN_CONFIG.burnAddress, DEAD);
  assert.equal(SONEVIBE_TOKEN_CONFIG.fee, 10000);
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
  assert.equal(v3SellUrl(SONEVIBE_TOKEN_CONFIG), "v3.html?tab=swap&in=" + LIVE_TOKEN + "&out=USDT");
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
  assert.equal(copyValueForKey(SONEVIBE_TOKEN_CONFIG, "tokenAddress"), LIVE_TOKEN);
  assert.equal(copyValueForKey(SONEVIBE_TOKEN_CONFIG, "poolAddress"), LIVE_POOL);
});

test("token page copy is English and includes the required disclosures", () => {
  const required = [
    "Live on BNB Chain",
    "The Open Market for the Machine Economy.",
    "SONEVIBE · The native token of the agent economy · BNB Chain",
    LIVE_TOKEN,
    LIVE_POOL,
    "Only trust the SONEVIBE contract address published on this page and on official SoneVibe channels.",
    "Only trust this address. Ignore look-alike tokens using the SONEVIBE name.",
    "We never ask for your seed phrase or private key.",
    "There is no airdrop, migration, or claim. Ignore DMs offering them or asking for signatures.",
    "Buy SONEVIBE",
    "Add SONEVIBE to Wallet",
    "One market. Four ways in.",
    "You pay shows USDT and You receive shows SONEVIBE",
    "100,000,000 SONEVIBE",
    "100% fair-launch to market",
    "0% founder and team allocation at launch",
    "Machines are already trading on SoneVibe V3.",
    "Your agent. Our liquidity.",
    "The Economic Infrastructure of the Autonomous Internet.",
    "0% token tax",
    "SONEVIBE's value is excluded from TVL",
    "token-docs.html#starter-block",
    "v3.html?tab=pools",
    "1% fee tier",
    "$9.973",
    "LP NFT #19",
    DEAD,
    "0% token tax",
    "Permanent launch LP position",
    "token-docs.html#launch-liquidity",
    "Outside the pool",
    "No yield for holders",
    "After launch, the team made four purchases from the public pool, receiving about 1,493 SONEVIBE for about 1.52 USDT in total",
    "BNB Chain block 142117631",
    "btnCopyHero",
    "Sell it right back",
    "A mechanism, not a forecast.",
    "Full curve",
    "Quote view",
    "Sell-back assumes no other trades.",
    "Ask your agent to check SONEVIBE",
    "Verifiable foundations",
    "Fixed by the contracts",
    "variable, not guaranteed",
    "The factory owner can change the protocol fee",
    "id=\"feeProtocolNote\"",
    "id=\"launchFeeProtocol\"",
    "Nothing on this page is financial advice",
    "potential loss of principal",
    "our own token, not in TVL",
    "Available for sellers",
    "about 1,493 SONEVIBE",
    "about 1.52 USDT",
    "View the pool on DexScreener",
    "id=\"curveCta\"",
    "How to buy SONEVIBE",
    "100% fair launch",
    "v3.html?tab=new",
    "icons/og-sonevibe.png",
    "tvlMethod",
  ];
  for (const text of required) assert.equal(html.includes(text), true, text);
  assert.equal(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(html), false, "token.html must stay English-only");
  assert.equal(html.includes("noindex"), false);
  assert.equal(html.includes("innerHTML"), false);
  assert.equal(html.includes("onclick="), false);
  assert.equal(html.includes("onerror="), false);
  assert.equal(html.toLowerCase().includes("cuba"), false);
  assert.equal(html.toLowerCase().includes("grok"), false);
  assert.equal(html.toLowerCase().includes("burned"), false);
  assert.equal(html.toLowerCase().includes("locked"), false);
  assert.equal(html.toLowerCase().includes("never withdrawable"), false);
  assert.equal(html.toLowerCase().includes("tax-free"), false);
  assert.equal(html.includes("sdk.js"), false);
  assert.equal(html.includes("$1B TVL"), false);
  assert.equal(pageSource.includes("sdk.js"), false);
  assert.equal(html.includes('role="tablist"'), true);
  assert.equal(html.includes('id="pathBots"'), true);
  assert.equal(pageSource.includes("Range start"), true);
  assert.equal(pageSource.includes("Cumulative USDT, incl. fees"), true);
  assert.equal(pageSource.includes("Cumulative USDT paid since launch"), false);
  assert.equal(pageSource.includes("Price is variable, not guaranteed."), true);
  assert.equal(html.includes('id="priceNote">Price is variable, not guaranteed.'), true);
  assert.equal(pageSource.includes('curveStatus", "Block " + curveBlock + ". Price is variable'), false);
  assert.equal(html.indexOf('id="curveSellNote"') < html.indexOf('id="curveCta"'), true);
  assert.equal(html.includes("Each swap pays the 1% pool fee. In-range LPs receive the LP share of that fee.</p>"), true);
  assert.equal(html.includes("Each swap pays the 1% pool fee. In-range LPs receive the LP share of that fee. Fees are variable, not guaranteed.</p>"), false);
  assert.equal(html.includes("The factory owner can enable a protocol fee."), false);
  assert.equal(pageSource.includes("packed % 16"), true);
  assert.equal(pageSource.includes("packed >> 4"), true);
  assert.equal(pageSource.includes("Protocol fee: unavailable."), true);
  assert.equal(pageSource.includes("Protocol fee: on."), false);
  assert.equal(pageSource.includes("The factory owner can enable a protocol fee later."), false);
  assert.equal(pageSource.includes("function formatProtocolFee"), true);
  assert.equal(pageSource.includes("function decodeFeeProtocol"), true);
  assert.equal(pageSource.includes("In-range LPs receive "), true);
  assert.equal(pageSource.includes("Read at block "), true);
  assert.equal(html.includes('id="simNote">Simulation only. Fees are variable, not guaranteed.</p>'), true);
  assert.equal(pageSource.includes('Simulation unavailable. Fees are variable, not guaranteed.'), true);
  assert.equal(pageSource.includes('Choose an amount from 1 to 1,000,000 USDT. Fees are variable, not guaranteed.'), true);
  assert.equal(pageSource.includes('ctx.fillText("Range end"'), true);
  assert.equal(pageSource.includes('500 16px "JetBrains Mono"'), true);
  assert.equal(pageSource.includes("positions(uint256 tokenId)"), true);
  assert.equal(html.includes("Immediately after launch, the deployer held 0 SONEVIBE."), false);
  assert.equal(html.includes("deployer balance 0"), false);
  assert.equal(html.includes("sdk.js"), false);
  assert.equal(/\bguaranteed\b/.test(html.replaceAll("variable, not guaranteed", "")), false);
  assert.equal(html.toLowerCase().includes("geckoterminal"), false);
  assert.equal(html.includes("0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE"), false);
  assert.equal(html.includes("0xF4Bd3a98bFaE1923eDde3E87d14094c25eFCFC43"), false);
});

test("token page keeps earn, bots, curve, and swap handoff guards", () => {
  assert.equal(pageSource.includes("sonevibe:market-updated"), true);
  assert.equal(pageSource.includes("sonevibe:market-unavailable"), true);
  assert.equal(pageSource.includes("botRevision"), true);
  assert.equal(pageSource.includes("requestedAmount"), true);
  assert.equal(pageSource.includes("marketUnavailable"), true);
  assert.equal(pageSource.includes("Available for sellers: unavailable."), true);
  assert.equal(pageSource.includes("usdtBoughtFromStart(sqrtFromUsdtPrice(afterPrice), bounds)"), true);
  assert.equal(pageSource.includes("formatSmall(lastCurve.received, 4)"), true);
  assert.equal(pageSource.includes("verifiedBuys"), true);
  assert.equal(pageSource.includes("syncCurveCta"), true);
  assert.equal(pageSource.includes("curveCta"), true);
  assert.equal(html.includes('id="curveCta" class="tk-btn-secondary"'), true);
  assert.equal(html.includes('id="curveCta"') && !html.includes('id="curveCta" data-buy-link'), true);
  assert.equal(pageSource.includes("AbortSignal.timeout(RPC_TIMEOUT_MS)"), true);
  assert.equal(pageSource.includes("Quote cost:"), true);
});

test("buy links hide, drop hrefs when disabled, and restore the default V3 buy URL", () => {
  const defaultHref = "v3.html?tab=swap&in=USDT&out=" + LIVE_TOKEN;
  assert.equal(v3BuyUrl(SONEVIBE_TOKEN_CONFIG), defaultHref);
  const buyTags = html.match(/<a\b[^>]*\bdata-buy-link\b[^>]*>/g) || [];
  assert.equal(buyTags.length, 4);
  for (const tag of buyTags) {
    const href = (tag.match(/\bhref="([^"]+)"/) || [])[1];
    assert.equal(String(href || "").replaceAll("&amp;", "&"), defaultHref, tag);
  }
  assert.equal(css.includes(".tk-sticky [hidden] { display: none !important; }"), true);

  const start = pageSource.indexOf("function setBuyLinksEnabled(enabled)");
  const end = pageSource.indexOf("function syncToUsdtLink()");
  assert.equal(start >= 0 && end > start, true);
  const source = pageSource.slice(start, end);
  const links = buyTags.map((tag, index) => {
    const href = String((tag.match(/\bhref="([^"]+)"/) || [])[1] || "").replaceAll("&amp;", "&");
    return {
      id: (tag.match(/\bid="([^"]+)"/) || [])[1] || "buy-" + index,
      hidden: false,
      attrs: { href },
      get href() {
        return this.attrs.href || "";
      },
      set href(value) {
        this.attrs.href = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
      },
      setAttribute(name, value) {
        this.attrs[name] = String(value);
      },
      removeAttribute(name) {
        delete this.attrs[name];
      },
    };
  });
  const pending = { hidden: true };
  const state = { buysBlocked: false, actionLinksEnabled: false };
  const setBuyLinksEnabled = new Function(
    "document",
    "$",
    "v3BuyUrl",
    "cfg",
    "state",
    "syncToUsdtLink",
    "syncCurveCta",
    source + "\nreturn setBuyLinksEnabled;",
  )(
    { querySelectorAll: (selector) => (selector === "[data-buy-link]" ? links : []) },
    (id) => (id === "buyPending" ? pending : null),
    v3BuyUrl,
    SONEVIBE_TOKEN_CONFIG,
    state,
    () => {},
    () => {},
  );

  Object.defineProperty(globalThis, "buysBlocked", {
    configurable: true,
    get: () => state.buysBlocked,
    set: (value) => { state.buysBlocked = value; },
  });
  Object.defineProperty(globalThis, "actionLinksEnabled", {
    configurable: true,
    get: () => state.actionLinksEnabled,
    set: (value) => { state.actionLinksEnabled = value; },
  });

  setBuyLinksEnabled(false);
  for (const link of links) {
    assert.equal(link.hidden, true, link.id);
    assert.equal(link.getAttribute("href"), null, link.id);
    assert.equal(link.getAttribute("aria-disabled"), "true", link.id);
  }

  setBuyLinksEnabled(true);
  for (const link of links) {
    assert.equal(link.hidden, false, link.id);
    assert.equal(link.getAttribute("href"), defaultHref, link.id);
    assert.equal(link.getAttribute("aria-disabled"), null, link.id);
  }
});

test("BscScan block 142117631 links open with noopener noreferrer", () => {
  const blockLink = '<a href="https://bscscan.com/block/142117631" target="_blank" rel="noopener noreferrer">BNB Chain block 142117631</a>';
  assert.equal(html.includes(blockLink), true);
  assert.equal(html.includes('<a href="https://bscscan.com/block/142117631">'), false);
});

test("token scripts never use innerHTML, secrets, ellipsis, or forbidden mentions", () => {
  for (const [file, source] of PAGE_FILES) {
    const low = source.toLowerCase();
    assert.equal(source.includes("innerHTML"), file === "nav.js", file);
    if (file !== "nav.js") {
      assert.equal(source.includes("outerHTML"), false, file);
      assert.equal(source.includes("insertAdjacentHTML"), false, file);
    }
    const withoutDead = source.replaceAll("0x…dEaD", "");
    assert.equal(withoutDead.includes("…"), false, file);
    assert.equal(source.includes("..."), false, file);
    assert.equal(low.includes("mnemonic"), false, file);
    assert.equal(low.includes("cuba"), false, file);
    assert.equal(low.includes("grok"), false, file);
    assert.equal(/\b(api[_-]?key|secret[_-]?key|BEGIN PRIVATE KEY)\b/i.test(source), false, file);
    const hashes = source.match(/0x[a-fA-F0-9]{64}/g) || [];
    const allowed = new Set([
      "0xf29597adbd046da03f4db4541ca9d6d0412535f94c397ac95768ee2f26a37c74",
      "0xfaa8b8490525f608dcbee5f0ca719e994b79e5ab7f67437502557fb40cd6ca63",
      "0x42c21478cd403dfae43ee81141a322127a92622fbcd94bf41158a81f6b5fdbff",
      "0xbe43aeda5abea822aaa72755f63da72594b43a10556d6b9cd691a06fad0088e7",
    ]);
    for (const hash of hashes) assert.equal(allowed.has(hash), true, file + " " + hash);
  }
  assert.equal(pageSource.includes("wallet_watchAsset"), true);
  assert.equal(pageSource.includes('chainId).toLowerCase() !== "0x38"') || pageSource.includes('!== "0x38"'), true);
  assert.equal(pageSource.includes('referrerPolicy = "no-referrer"'), true);
  assert.equal(pageSource.includes('sandbox", "allow-scripts allow-same-origin allow-popups"'), true);
  assert.equal(pageSource.includes("createElement"), true);
  assert.equal(pageSource.includes("textContent"), true);
  assert.equal(pageSource.includes("token.name("), true);
  assert.equal(pageSource.includes("token.symbol("), true);
  assert.equal(pageSource.includes("token.decimals("), true);
  assert.equal(pageSource.includes("token.totalSupply("), true);
  assert.equal(pageSource.includes("eth_chainId"), true);
  assert.equal(pageSource.includes("Showing last snapshot"), true);
  assert.equal(pageSource.includes("navigator.share"), false);
  assert.equal(copyValueForKey(SONEVIBE_TOKEN_CONFIG, "runtimeSha256"), "cb5e7e1cd7d242103a8175ecad4b8e6837bc1a8b18ba465a68caa3bed4954e8d");
  assert.equal(pageSource.includes("eth_getLogs"), false);
  assert.equal(pageSource.includes("poolTvl"), true);
  assert.equal(pageSource.includes("TVL_METHOD"), true);
  assert.equal(pageSource.includes("quoteExactInputSingle"), true);
  assert.equal(pageSource.includes("location.search"), false);
  assert.equal(configSource.includes("location"), false);
});

test("agent feeds listed on the token page are the published set", () => {
  assert.equal(SONEVIBE_AGENT_FEEDS.some((feed) => feed.path === "data/v3-stats.json"), true);
  assert.equal(SONEVIBE_AGENT_FEEDS.some((feed) => feed.path === "api/v1/pools.json"), true);
  assert.equal(SONEVIBE_AGENT_FEEDS.some((feed) => String(feed.path).includes("sdk.js")), false);
  const meta = html.match(/<script type="application\/json" id="sonevibe-agent-metadata">([\s\S]*?)<\/script>/);
  assert.ok(meta);
  const parsed = JSON.parse(meta[1]);
  assert.equal(parsed.address, LIVE_TOKEN);
  assert.equal(parsed.pool.address, LIVE_POOL);
  assert.equal(parsed.chainId, 56);
  assert.equal(parsed.contracts.swapRouter, "0xfb1c199B8C6F906F86961E9b6943edE918Bf454c");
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

test("every copy control has a handler hook", () => {
  const tokenButtons = html.match(/<button\b[^>]*>/g) || [];
  for (const button of tokenButtons) {
    if (!/copy/i.test(button) && !button.includes("btnShare") && !button.includes("btnCopy")) continue;
    const handled = button.includes("data-copy-key") || button.includes("data-copy-target") || button.includes("id=\"btnCopy\"") || button.includes("id=\"btnShare\"") || button.includes("id=\"btnShareBottom\"") || button.includes("id=\"btnCopyMeta\"") || button.includes("id=\"btnCopyPrompt\"") || button.includes("id=\"btnCopyBot\"") || button.includes("id=\"btnCopyHero\"") || button.includes("id=\"btnShareCard\"");
    assert.equal(handled, true, button);
  }
  const docsHtml = fs.readFileSync(path.join(docs, "token-docs.html"), "utf8");
  const docsButtons = docsHtml.match(/<button\b[^>]*>/g) || [];
  for (const button of docsButtons) {
    if (!/copy/i.test(button)) continue;
    assert.equal(button.includes("data-copy-key") || button.includes("data-copy-example"), true, button);
    assert.equal(button.includes("data-copy-text"), false, button);
  }
});

test("official logos and share image exist", () => {
  for (const [file, size] of [["icons/sonevibe.png", 500], ["icons/sonevibe-256.png", 256]]) {
    const bytes = fs.readFileSync(path.join(docs, file));
    assert.equal(bytes[0], 0x89);
    assert.equal(bytes[1], 0x50);
    assert.equal(bytes[2], 0x4e);
    assert.equal(bytes[3], 0x47);
    assert.equal(bytes.readUInt32BE(16), size, file + " width");
    assert.equal(bytes.readUInt32BE(20), size, file + " height");
  }
  const og = fs.readFileSync(path.join(docs, "icons/og-sonevibe.png"));
  assert.equal(og.readUInt32BE(16), 1200);
  assert.equal(og.readUInt32BE(20), 630);
});
