// Run: node --test scripts/v3-parity/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const docs = path.join(root, "docs");
const html = fs.readFileSync(path.join(docs, "token-docs.html"), "utf8");
const css = fs.readFileSync(path.join(docs, "css/token-docs.css"), "utf8");
const js = fs.readFileSync(path.join(docs, "js/token-docs.js"), "utf8");

const LIVE_TOKEN = "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99";
const LIVE_POOL = "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8";

test("token docs keep the required guides, addresses, and safety copy", () => {
  const required = [
    "How to Buy SONEVIBE",
    "Add SONEVIBE to Your Wallet",
    "How to Sell SONEVIBE",
    LIVE_TOKEN,
    LIVE_POOL,
    "0xfb1c199B8C6F906F86961E9b6943edE918Bf454c",
    "Only trust this address. Ignore look-alike tokens using the SONEVIBE name.",
    "We never ask for your seed phrase or private key.",
    "There is no airdrop, migration, or claim.",
    "LP NFT #19 is held by 0x000000000000000000000000000000000000dEaD",
    "position #19 stays in place and its liquidity remains in the pool",
    "independent-price-v1",
    "tvlMethod",
    "variable, not guaranteed",
    "Nothing on this page is financial advice",
    "id=\"agent-guide\"",
    "id=\"tokenomics\"",
    "id=\"launch-liquidity\"",
    "Launch liquidity position #19",
    "docsSearch",
    "BNB Chain activity before the token launch",
    "The Economic Infrastructure of the Autonomous Internet.",
    "Live today.",
    "id=\"faq\"",
    "SONEVIBE market guide",
    "SONEVIBE's value is excluded from TVL",
    "id=\"narrative\"",
    "id=\"vision\"",
    "api/v1/opportunities.json",
    "abi/erc20.json",
    "examples/v3-agents.md",
    "license GNU GPLv3",
    "BscScan Exact Match",
    "id=\"liquidity\"",
    "id=\"evidence\"",
    "id=\"controls\"",
    "id=\"starter-block\"",
    "Quote rejected",
    "Before your agent signs a swap",
    "After launch, the team made four purchases from the public pool, receiving about 1,493 SONEVIBE for about 1.52 USDT in total",
    "BNB Chain block 142117631",
    "unmodified Uniswap V3 core and periphery",
    "feeProtocol",
    "BNB Chain block 142257026",
    "75% of that fee goes to in-range LPs and 25% goes to the protocol",
  ];
  for (const text of required) assert.equal(html.includes(text), true, text);
  assert.equal(html.includes("innerHTML"), false);
  assert.equal(html.toLowerCase().includes("burned"), false);
  assert.equal(html.toLowerCase().includes("locked"), false);
  assert.equal(html.toLowerCase().includes("never withdrawable"), false);
  assert.equal(html.includes("sdk.js"), false);
  assert.equal(html.includes("The factory owner can later enable a protocol fee on this pool."), false);
  assert.equal(html.includes("$1B"), false);
  assert.equal(html.includes("tk-alert"), true);
  assert.equal(/rgba\(255,\s*85,\s*85/.test(css), false);
  const blockLink = '<a href="https://bscscan.com/block/142117631" target="_blank" rel="noopener noreferrer">BNB Chain block 142117631</a>';
  assert.equal(html.split(blockLink).length - 1, 2);
  assert.equal(html.includes('<a href="https://bscscan.com/block/142117631">'), false);
});

test("token docs markdown follows the HTML section order", () => {
  const markdown = fs.readFileSync(path.join(docs, "token-docs.md"), "utf8");
  const receipts = text => text.match(/https:\/\/bscscan\.com\/tx\/0x[a-f0-9]{64}/g);
  const launch = receipts(html.split('id="tokenomics"')[1].split("</section>")[0]);
  assert.equal(new Set(launch).size, 4);
  assert.deepEqual(receipts(markdown), launch);
  for (const guide of [html, markdown]) {
    assert.doesNotMatch(guide, /\$1B|0% token tax/);
    for (const proof of ["142061738", "142061945", "142041319", "not measure AI or token adoption", "tvlComplete", "fees24h.lpUsd"]) {
      assert.ok(guide.includes(proof), proof);
    }
  }
  const requiredMarkdown = [
    "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99",
    "0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8",
    "0x55d398326f99059fF775485246999027B3197955",
    "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0",
    "0xfb1c199B8C6F906F86961E9b6943edE918Bf454c",
    "0x923dc2618Ba7ADe88f9e8CF41b9dF8ea581b3F94",
    "0x15E861a0b6f6AD1646a3002cfA924D59b114663C",
    "0xf29597adbd046da03f4db4541ca9d6d0412535f94c397ac95768ee2f26a37c74",
    "about $0.001008 to about $9.973",
    "Fixed: 100,000,000 supply",
    "Can change: price and USDT in the pool",
    "BNB Chain block 142257026",
    "75% of that fee goes to in-range LPs, and 25% goes to the protocol",
    "QuoterV2",
    "api/v1/pools.json",
    "Nothing on this page is financial advice",
    "After launch, the team made four purchases from the public pool, receiving about 1,493 SONEVIBE for about 1.52 USDT in total",
    "BNB Chain block 142117631",
    "There is no airdrop, migration, or claim. Ignore DMs offering them or asking for signatures.",
    "Before your agent signs a swap",
    "Use only the pinned addresses on this page",
    "What is the utility of SONEVIBE?",
    "token-docs.md",
    "Tick spacing 200",
    "Starter checks the pinned address",
  ];
  for (const text of requiredMarkdown) assert.equal(markdown.includes(text), true, text);
  const headings = [...html.matchAll(/<section[^>]*id="([^"]+)"/g)].map((match) => match[1]);
  const expected = ["quickstart", "buy", "liquidity", "add-wallet", "sell", "concepts", "controls", "tokenomics", "launch-liquidity", "contract", "vision", "narrative", "audience", "agent-guide", "api", "safety", "verify", "risk", "faq"];
  assert.deepEqual(headings, expected);
  for (const title of ["Quickstart", "How to Buy", "Provide liquidity", "Add to Wallet", "How to Sell", "Concepts", "Fixed or can change", "Tokenomics", "Launch liquidity", "Contract and Pool", "Vision", "Activity", "Human and machine", "Integration guide", "Agent API", "Official address", "Verification", "Risk", "FAQ"]) {
    assert.equal(markdown.includes("## " + title), true, title);
  }
  for (const alias of ["id=\"quote\"", "id=\"curve\"", "id=\"fees\"", "id=\"evidence\"", "id=\"starter-block\""]) {
    assert.equal(html.includes(alias), true, alias);
  }
  const toc = [...html.matchAll(/class="td-toc"[\s\S]*?<\/nav>/g)][0][0];
  const tocIds = [...toc.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(tocIds, expected);
});

test("token docs search renders with textContent and does not read addresses from the URL", () => {
  assert.equal(js.includes("innerHTML"), false);
  assert.equal(js.includes("textContent"), true);
  assert.equal(js.includes("createElement"), true);
  assert.equal(js.includes("location.search"), false);
  assert.equal(js.includes("wallet_"), false);
  assert.equal(js.includes("eth_send"), false);
  assert.equal(js.includes("function sectionBody"), true);
  assert.equal(js.includes("function clipSnippet"), true);
  assert.equal(js.includes("function collectText"), true);
  assert.equal(js.includes('parts.join(" ")'), true);
  assert.equal(js.includes('node.matches("h2, script, style, button")'), true);
});
