// Run: node --test scripts/v3-parity/test/*.test.mjs   (Node 20, no dependencies, no network)
// The registry, the deployment files and the five pages must name the same networks and addresses.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const docs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../docs");
const read = (file) => fs.readFileSync(path.join(docs, file), "utf8");
const { CHAINS } = await import("data:text/javascript;base64," + Buffer.from(read("js/v3/chains.js")).toString("base64"));
const low = (address) => address.toLowerCase();

for (const [key, chain] of Object.entries(CHAINS)) {
  const manifest = JSON.parse(read(chain.manifest));
  const listed = new Map((manifest.tokens || []).concat(JSON.parse(read("token-list.json")).tokens.filter((t) => t.chainId === chain.chainId))
    .map((token) => [low(token.address), token]));

  test(key + ": the deployment file belongs to this network", () => {
    assert.equal(manifest.chainId, chain.chainId);
    assert.equal(low(manifest.contracts.WETH9), low(chain.wrapped.address));
    assert.equal(manifest.stats, chain.stats);
    assert.equal(manifest.explorer, chain.explorer);
    // A network without a stats file yet shows no volume, fees or APR.
    if (!fs.existsSync(path.join(docs, chain.stats))) return;
    const stats = JSON.parse(read(chain.stats));
    assert.equal(stats.chainId, chain.chainId);
    assert.equal(low(stats.factory), low(manifest.contracts.UniswapV3Factory));
  });

  test(key + ": stablecoin decimals match the token lists", () => {
    for (const { address, decimals } of chain.stables) {
      if (listed.has(low(address))) assert.equal(listed.get(low(address)).decimals, decimals, address);
    }
    const known = new Set([low(chain.wrapped.address), ...chain.stables.map((s) => low(s.address))]);
    for (const address of chain.defaultQuote.concat(Object.values(chain.twins))) assert.ok(known.has(low(address)), address);
    const routeKnown = new Set([...known, ...listed.keys()]);
    for (const address of chain.routes) assert.ok(routeKnown.has(low(address)), address);
  });

  test(key + ": the page loads this network and no other", () => {
    const html = read(chain.page);
    assert.match(html, new RegExp('<body data-chain="' + key + '">'));
    assert.match(html, /<script type="module" src="js\/v3\/app\.js"><\/script>/);
    assert.ok(html.includes('data-manifest="' + chain.manifest + '"'));
  });
}

test("chain ids, storage prefixes and pages are unique", () => {
  for (const field of ["chainId", "storage", "page", "manifest", "stats"]) {
    const values = Object.values(CHAINS).map((chain) => chain[field]);
    assert.equal(new Set(values).size, values.length, field);
  }
});

test("the shared app names no network and holds no address except Multicall3", () => {
  const app = read("js/v3/app.js");
  assert.deepEqual(app.match(/BNB Chain|\bBase\b|Soneium|Astar|Polkadot|WBNB|WASTR|WDOT|BscScan|Blockscout/g) || [], []);
  assert.deepEqual([...new Set(app.match(/0x[0-9a-fA-F]{40}\b/g) || [])].filter((a) => !/^0x0{40}$/.test(a)), ["0xcA11bde05977b3631167028862bE2a173976CA11"]);
});
