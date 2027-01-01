import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = file => readFileSync(new URL("../docs/" + file, import.meta.url), "utf8");
const json = file => JSON.parse(read(file));
const moduleFrom = file => import("data:text/javascript;base64," + Buffer.from(read("js/v3/" + file)).toString("base64"));
const {CHAINS} = await moduleFrom("chains.js");
const {validManifest, validSnapshot, briefing, totals, listedPools, stablePair, spot, trend, link, scenarios, eligible, pairOf} = await moduleFrom("markets.js");
const chain = CHAINS.bnb, deployment = json(chain.manifest), s = json(chain.stats);
const now = s.updatedAt * 1000;
const tokens = json("token-list.json").tokens;
const networks = (...snapshots) => snapshots.map(snapshot => ({snapshot}));

test("briefing reports the snapshot block and fee split without turning absent values into zero", () => {
  const published = structuredClone(s);
  Object.assign(published.totals, {fees24hUsd: 0.5204, lpFees24hUsd: 0.5169, tvlUsd: null, volume24hUsd: 0});
  const report = (time = s.updatedAt) => briefing([{chain, deployment, published}], time);
  assert.ok(report().includes(`block ${s.window.toBlock}`));
  assert.match(report(), /TVL unavailable · volume \$0 · fees \$0.5204 · LP \$0.5169 · protocol \$0.0035/);
  published.totals.lpFees24hUsd = null;
  assert.match(report(), /LP unavailable · protocol unavailable/);
  assert.doesNotMatch(report(s.updatedAt + 7200), /\$/);
  assert.doesNotMatch(report(s.updatedAt - 1), /\$/);
  published.pools = [];
  published.totals.pools = 0;
  assert.match(report(), /no indexed pools/);
  published.factory = chain.wrapped.address;
  assert.match(report(), /snapshot unavailable/);
});

test("V3 snapshots are validated against the matching deployment and token list", () => {
  for (const c of Object.values(CHAINS)) {
    const d = json(c.manifest);
    if (d.status === "pre-deploy") {
      assert(!validManifest(c,d), c.name);
      continue;
    }
    assert(validManifest(c,d));
    let snapshot;
    try { snapshot = json(c.stats); } catch (e) { if (e.code === "ENOENT") continue; throw e; }
    assert(validSnapshot(c,d,snapshot,snapshot.updatedAt*1000),c.name);
    const listed = listedPools(c,snapshot,d.tokens || tokens);
    assert(listed.every(p => p.token0.symbol && p.token1.symbol));
  }
  assert(!validSnapshot(CHAINS.base,deployment,s,now));
  assert(!validSnapshot(chain,deployment,{...s,factory:s.pools[0].address},now));
  assert(!validSnapshot(chain,deployment,{...s,updatedAt:s.updatedAt+601},now));
  assert(!validManifest(chain,{...deployment,contracts:{...deployment.contracts,WETH9:s.factory}}));
  const duplicate = structuredClone(s);
  duplicate.pools.push(duplicate.pools[0]);
  duplicate.totals.pools++;
  assert(!validSnapshot(chain,deployment,duplicate,now));
  assert.deepEqual(listedPools(chain,s,tokens.filter(t => t.chainId !== 56)),[]);
});

test("live Ethereum stats snapshot is accepted by Home validation", () => {
  const ethereum = CHAINS.ethereum;
  const deployment = json(ethereum.manifest);
  const snapshot = json(ethereum.stats);
  assert.equal(ethereum.listed, true);
  assert.equal(deployment.status, "live");
  assert(validManifest(ethereum, deployment));
  assert(validSnapshot(ethereum, deployment, snapshot, snapshot.updatedAt * 1000));
  assert.equal(snapshot.chainId, 1);
  assert.equal(snapshot.factory.toLowerCase(), deployment.contracts.UniswapV3Factory.toLowerCase());
  assert.equal(validSnapshot(ethereum, deployment, null, now), false);
  const withMissing = totals(networks(s, null), now);
  const bnbOnly = totals(networks(s), now);
  assert.deepEqual(withMissing, bnbOnly);
  assert.equal(withMissing.tvlUsd.value, s.totals.tvlUsd);
  assert.notEqual(withMissing.tvlUsd.value, 0);
});

test("refresh replaces each chain once; no V2, missing, expired or empty contributions", () => {
  const second = structuredClone(s);
  second.chainId = 8453;
  const empty = {...s,chainId:592,pools:[]};
  const stale = {...s,updatedAt:s.updatedAt-7201};
  const sum = totals(networks(s,s,second,empty,null),now);
  assert.equal(sum.count,2);
  assert.equal(sum.volume7dUsd.value,2*s.totals.volume7dUsd);
  assert.equal(sum.swaps24h.value,2*s.totals.swaps24h);
  assert.equal(sum.tvlUsd.value,2*s.totals.tvlUsd);
  assert.equal(sum.lpFees24hUsd.value,2*s.totals.lpFees24hUsd);
  assert.equal(sum.activePools.value,2*s.pools.filter(p => BigInt(p.liquidity)>0n).length);
  assert.deepEqual(totals(networks(stale,second),now),totals(networks(second),now));
  assert.equal(totals(networks(s),now+7200001).swaps24h.value,null);
  assert.equal(totals(networks(null),now).volume24hUsd.value,null);
});

test("unknown metrics are not zero; honest zero is retained with coverage", () => {
  const n = {...s,totals:{tvlUsd:null,lpFees24hUsd:null,volume24hUsd:0,swaps24h:0}};
  const sum = totals(networks(n),now);
  assert.deepEqual(sum.tvlUsd,{value:null,count:0});
  assert.deepEqual(sum.volume24hUsd,{value:0,count:1});
  assert.deepEqual(sum.swaps24h,{value:0,count:1});
  assert.deepEqual(sum.lpFees24hUsd,{value:null,count:0});
  assert.equal(totals(networks(n,{...s,chainId:8453}),now).tvlUsd.count,1);
});

test("market filters, spot decimals and deep links are network-specific", () => {
  const pools = listedPools(chain,s,tokens);
  const p = pools.find(p => stablePair(chain,p));
  assert(p);
  assert(!stablePair(CHAINS.base,p));
  assert.equal(pairOf(chain,p),pairOf(chain,{token0:p.token1,token1:p.token0}));
  assert.notEqual(pairOf(chain,p),pairOf(CHAINS.base,p));
  const mixed = {token0:{decimals:18},token1:{decimals:6},sqrtPriceX96:String(2n**96n)};
  assert.equal(spot(mixed),1e12);
  assert.equal(trend({volume24h:{usd:25},volume7d:{usd:85}}),15);
  const swap = link(chain,"swap",p.token0,p.token1,{amount:"1.005"});
  assert.equal(swap,`v3.html?tab=swap&in=${p.token0.address}&out=${p.token1.address}&amount=1.005`);
  assert.equal(link(chain,"new",p.token0,p.token1,{fee:p.fee,amount:42}),
    `v3.html?tab=new&in=${p.token0.address}&out=${p.token1.address}&fee=${p.fee}`);
  const stock = pools.find(p => p.token0.symbol === "NVDAB");
  if (stock) assert(stock.token0.exposure?.issuer);
});

test("LP scenarios reuse the V3 fee model, account for dilution and reject invalid deposits", () => {
  const context = {window:{},document:{addEventListener(){}}};
  vm.runInNewContext(read("js/v3-apr-calc.js"),context);
  const estimate = context.window.SVV3Calc.estimate;
  const p = {...s.pools[0],tvlUsd:100,liquidity:"1000000000",sqrtPriceX96:String(2n**96n),
    fees24h:{lpUsd:2},fees7d:{lpUsd:7},swaps7d:20};
  assert(eligible(p));
  assert.deepEqual(scenarios(p,100,"avg",estimate),{today:1,week:.5});
  assert.equal(scenarios(p,-1,"avg",estimate),null);
  assert.equal(scenarios({...p,liquidity:"0"},100,"avg",estimate),null);
  assert.equal(scenarios({...p,token0:{usd:null}},100,"full",estimate),null);
});

test("Home never presents legacy fees or CTAs as V3", () => {
  const html = read("index.html");
  assert.doesNotMatch(html.split("<footer>")[0],/href="(?:swap|pools)\.html|0\.25%|Main pool/i);
  for (const name of ["swap","pools"]) {
    assert.match(read(name+".html"),/<h1[^>]*>Legacy V2 /);
    assert(html.includes(`href="${name}.html">Legacy V2`));
  }
  assert.match(html,/ethers@6\.10\.0.*integrity="sha384-/);
});
