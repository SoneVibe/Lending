import { CHAINS } from "./js/v3/chains.js";
import { poolTvl, TVL_METHOD } from "./js/v3/valuation.js";
import {
  active, briefing, eligible, fresh, keyOf, link, listedPools, metric, pairOf, scenarios, spot,
  stablePair, totals, trend, validManifest, validSnapshot
} from "./js/v3/markets.js";
import { activitySummary } from "./js/v3/activity.js";
import { quote, radar } from "./js/v3/pulse-quotes.js";

const $ = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
const num = (value, digits = 2) => metric(value) ? value.toLocaleString("en-US", {maximumFractionDigits: digits}) : "—";
const usd = value => !metric(value) ? "—" : value > 0 && value < .0001 ? "&lt;$0.0001" : `$${num(value, value < 1 ? 4 : 2)}`;
const tier = fee => `${fee / 10000}%`;
const pair = p => `${p.token0.symbol} / ${p.token1.symbol}`;
const icon = t => /^icons\/[\w.-]+\.(png|svg)$/i.test(t?.logoURI) ? t.logoURI : "icons/unknown.svg";
const pairTitle = p => `<div class="pair"><img src="${icon(p.token0)}" alt=""><img src="${icon(p.token1)}" alt="">
  <div><b>${esc(pair(p))}</b><small>${esc(p.chain.name)} · ${tier(p.fee)}</small></div></div>`;
const facts = rows => `<dl class="facts">${rows.map(([label, value]) =>
  `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>`).join("")}</dl>`;
const poolLink = (p, tab) => link(p.chain, tab, p.token0, p.token1, {fee: p.fee});
const analytics = key => `analytics.html#${key === "bnb" ? "v3" : "v3-" + key}`;
const mainRoles = {UniswapV3Factory:"Factory", SwapRouter:"Router", QuoterV2:"QuoterV2", NonfungiblePositionManager:"Position manager", WETH9:"Wrapped native"};
const networks = new Map(Object.entries(CHAINS).filter(([, chain]) => chain.listed !== false).map(([key, chain]) => [key, {key, chain, pools: []}]));
const current = () => networks.get($("network").value);
let markets = [], opportunities = [], pairs = [];
let sort = "trending", mode = "trade";

function selectOptions(id, items, selected) {
  const el = $(id);
  el.replaceChildren(...items.map(([value, label]) => new Option(label, value)));
  if (items.some(([value]) => value === selected)) el.value = selected;
  el.disabled = !items.length;
}

function group(id, attr, handle) {
  $(id).onclick = event => {
    const button = event.target.closest("button");
    if (!button) return;
    for (const b of $(id).children) b.setAttribute("aria-pressed", String(b === button));
    handle(button.dataset[attr]);
  };
}

function setup() {
  // Decorative waveform, separate from the data charts.
  for (let i = 0; i < 36; i++) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", `M-10 ${40+i*4} C260 ${290-i*3},440 ${100+i*3},730 ${133-i*3} S1180 ${255+i*3},1450 ${84-i*2}`);
    path.setAttribute("opacity", .12 + i / 145);
    $("ribbons").append(path);
  }
  const menu = open => {
    $("nav").classList.toggle("open", open);
    $("menu").setAttribute("aria-expanded", String(open));
  };
  $("menu").onclick = () => menu(!$("nav").classList.contains("open"));
  document.addEventListener("click", e => { if (!e.target.closest("#menu")) menu(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") menu(false); });
  const options = [...networks].map(([key, n]) => [key, n.chain.name]);
  selectOptions("network", options, "bnb");
  selectOptions("marketChain", [["", "All networks"], ...options], "");
  $("network").onchange = () => pulse(true);
  group("modes", "mode", value => {
    mode = value;
    for (const id of ["trade", "earn", "build"]) $(id).hidden = mode !== id;
    schedule();
  });
  group("filters", "sort", value => { sort = value; renderMarkets(); });
  $("marketChain").onchange = renderMarkets;
  $("pay").oninput = schedule;
  $("refresh").onclick = () => schedule(0);
  $("flip").onclick = () => {
    const a = $("fromToken"), b = $("toToken");
    [a.value, b.value] = [b.value, a.value];
    schedule();
  };
  $("fromToken").onchange = $("toToken").onchange = schedule;
  $("scan").onclick = scan;
  $("compare").onclick = compare;
  $("briefLink").onclick = () => { $("briefing").open = true; };
  if (location.hash === "#briefing") $("briefing").open = true;
  $("briefing").ontoggle = renderBrief;
  $("copyBrief").onclick = copyBrief;
  $("target").oninput = gap;
  $("radarPair").onchange = resetDepth;
  $("depthLink").onclick = () => {
    const [token0, token1] = selectedTokens();
    if (token0 && token1) choosePair(pairOf(current().chain, {token0, token1}));
  };
  $("marketList").onclick = event => {
    const button = event.target.closest("[data-depth]");
    if (button) {
      choosePair(button.dataset.depth);
      $("radar").scrollIntoView();
      $("scan").focus({preventScroll:true});
    }
  };
  $("lpPool").onchange = $("range").onchange = $("deposit").oninput = calculator;
  $("endpoints").innerHTML = ["networks", "pools", "liquidity", "fees", "contracts", "opportunities"]
    .map(name => `<a href="api/v1/${name}.json">api/v1/${name}.json <span>↗</span></a>`).join("");
}

async function json(path) {
  try {
    const res = await fetch(path, {cache:"no-cache", signal:AbortSignal.timeout(12000)});
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

async function load({key, chain}, tokenList, sources) {
  // A deployment can precede the first successful index. The catalog only hints
  // at file availability; the deployment and actual snapshot are still validated.
  // A listed chain that is absent from a loaded catalog has no snapshot yet.
  const catalogReady = Array.isArray(sources) && sources.length > 0;
  const source = catalogReady ? sources.find(s => s.chainId === chain.chainId) : null;
  const pending = catalogReady && (!source || source.status === "missing");
  const [deployment, snapshot] = await Promise.all([json(chain.manifest), pending ? null : json(chain.stats)]);
  const result = {key, chain, pools: []};
  if (!validManifest(chain, deployment)) return result;
  result.deployment = deployment;
  if (!validSnapshot(chain, deployment, snapshot)) return result;
  result.snapshot = snapshot;
  result.published = snapshot;
  const listed = deployment.tokens || (await tokenList)?.tokens || [];
  result.pools = listedPools(chain, snapshot, listed).map(p => ({
    ...p, key, chain, id:keyOf(chain,p), pairId:pairOf(chain,p), snapshotTime:snapshot.updatedAt,
    recent: p.createdBlock >= snapshot.window7d?.fromBlock
  }));
  // Fresh stats with tvlMethod publish the TVL the V3 page shows. Otherwise revalue
  // snapshot balances with poolTvl. Never fall back to the old both-sides sum.
  if (!snapshot.pools.every(p => p.tvlMethod === TVL_METHOD)) {
    const anchors = [...chain.stables.map(s => s.address), chain.wrapped.address, ...(chain.tvlAnchors || [])];
    const anchorSet = new Set(anchors.map(a => a.toLowerCase()));
    for (const p of result.pools) {
      if (p.tvlMethod === TVL_METHOD) continue;
      const src = snapshot.prices || {};
      const priceOf = token => src[token.address] || src[token.address.toLowerCase()] || {};
      const p0 = priceOf(p.token0), p1 = priceOf(p.token1);
      const valued = poolTvl({
        chainId: chain.chainId,
        token0: p.token0.address, token1: p.token1.address,
        amount0: Number(p.balances?.token0), amount1: Number(p.balances?.token1),
        price0: p0.usd ?? p.token0.usd, price1: p1.usd ?? p.token1.usd,
        source0: anchorSet.has(p.token0.address.toLowerCase()) ? "anchor" : "pool-spot",
        source1: anchorSet.has(p.token1.address.toLowerCase()) ? "anchor" : "pool-spot",
        poolAddress: p.address, anchors
      });
      if (valued && typeof valued.usd === "number") p.tvlUsd = valued.usd;
      p.ownToken = valued?.excludedOwnToken || [];
    }
    if (result.snapshot?.totals) {
      result.snapshot = { ...snapshot, totals: { ...snapshot.totals, tvlUsd: snapshotTvlUsd(result.pools) } };
    }
  }
  return result;
}

function status({deployment, snapshot:s}) {
  if (!deployment) return "Manifest unavailable";
  if (!s) return "Snapshot unavailable";
  const age = Math.max(0, Math.floor((Date.now()/1000 - s.updatedAt) / 60));
  const ageText = age >= 120 ? `${Math.floor(age / 60)}h ago` : `${age}m ago`;
  return `${!fresh(s) ? "Delayed" : s.pools.length ? `${s.pools.filter(active).length} active` : "No indexed pools"} · ${ageText}`;
}

function chart(rows, name) {
  if (!rows?.length || !rows.every(r => metric(r.volumeUsd))) return "";
  const max = Math.max(...rows.map(r => r.volumeUsd));
  const label = esc(`${name} · 7d volume by UTC day`);
  return `<div class="chart" aria-label="${label}">${rows.map(r => {
    const text = `${esc(r.day)} · ${usd(r.volumeUsd)} · ${num(r.swaps)} swaps`;
    return `<span tabindex="0" title="${text}" aria-label="${text}" style="height:${max ? 100 * r.volumeUsd/max : 0}%"></span>`;
  }).join("")}</div><small>${label}</small>`;
}

function renderBrief() {
  $("metrics").textContent = briefing(networks.values());
}

async function copyBrief() {
  $("manualCopy").hidden = true;
  $("copyStatus").textContent = "Loading context…";
  let text;
  try {
    const response = await fetch("context.md", {signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const context = await response.text();
    if (!context.startsWith("# SoneVibe DEX V3")) throw new Error("Unexpected context file");
    renderBrief();
    text = `${context.trim()}\n\n## Published V3 metrics (USD)\n\n${$("metrics").textContent}`;
    await navigator.clipboard.writeText(text);
    $("copyStatus").textContent = "Briefing copied.";
  } catch (error) {
    if (!text) {
      $("copyStatus").textContent = `Context unavailable: ${error.message}`;
      return;
    }
    $("copyStatus").textContent = "Clipboard unavailable. Copy the selected text below.";
    $("manualCopy").value = text;
    $("manualCopy").hidden = false;
    $("manualCopy").select();
  }
}

async function compare() {
  $("compare").disabled = true;
  $("comparison").replaceChildren();
  $("comparisonStatus").textContent = "Checking factories and quoting three consecutive blocks…";
  try {
    const { measure, DAI } = await import("./api/v1/measure.js");
    const { blocks, rows } = await measure(window.ethers);
    const amount = raw => esc(window.ethers.formatUnits(raw, 18));
    const symbol = address => address === DAI ? "DAI" : "USDT";
    const failureLabel = reason => reason === "Partial fill" ? "Insufficient liquidity (partial fill)" : esc(reason);
    $("comparisonStatus").textContent = `BNB blocks ${blocks[0].block}–${blocks[2].block} · ${new Date(blocks[2].timestamp * 1000).toUTCString()} · Median gross output`;
    $("comparison").innerHTML = rows.map(({tokenIn, tokenOut, amountIn, results, verdict, excluded, venueCount}) => {
      const output = symbol(tokenOut);
      const lines = results.map(({name, best, observations, delta}) => {
        const failures = new Set(observations.flatMap(o => o.error ? [esc(o.error)] :
          o.details.filter(d => d.failure).map(d => `${tier(d.fee)}: ${failureLabel(d.failure)}`)));
        const diff = delta == null ? "" : delta === "0" ? " · Tied with SoneVibe" :
          ` · ${BigInt(delta) > 0n ? "+" : ""}${amount(delta)} vs SoneVibe`;
        const value = best ? `${amount(best.amountOut)}<small>${tier(best.fee)} pool${best.shallow ? " · Shallow" : ""}${diff}</small>` : "No three-block median";
        return [name, value + (failures.size ? `<small class="warn">${[...failures].join(" · ")}</small>` : "")];
      });
      const detail = blocks.map(({block}, i) => `<p>Block ${block}</p>` + results.map(v => {
        const observation = v.observations[i];
        if (observation.error) return `<div>${esc(v.name)} · ${esc(observation.error)}</div>`;
        return observation.details.map(d => {
          const label = `${esc(v.name)} ${tier(d.fee)}`;
          const link = d.pool ? `<a href="https://bscscan.com/address/${esc(d.pool)}">${label} ↗</a>` : label;
          const depth = d.liquidity == null ? "" : `<small>Active liquidity (raw): ${esc(d.liquidity)}</small>`;
          return `<div>${link} · ${d.amountOut ? amount(d.amountOut) : failureLabel(d.status)}${d.shallow ? " · Shallow" : ""}${depth}</div>`;
        }).join("");
      }).join("")).join("");
      return `<article class="panel inset"><div class="row between"><h3>${amount(amountIn)} ${symbol(tokenIn)} → ${output}</h3>
        <span class="badge">${esc(verdict)}</span></div>
        <small>${venueCount} of ${results.length} venues with medians · ${excluded} ${excluded === 1 ? "tier" : "tiers"} excluded (partial or failed)</small>${facts(lines)}
        <details><summary>All tiers · ${output} received</summary>${detail}</details></article>`;
    }).join("");
  } catch (error) {
    $("comparisonStatus").textContent = `Comparison unavailable. ${error.shortMessage || error.message}`;
  } finally {
    $("compare").disabled = false;
  }
}

function renderActivity() {
  renderBrief();
  $("copyBrief").disabled = false;
  const data = totals(networks.values());
  $("coverage").textContent = `${data.count} of ${networks.size} networks in totals · Sources ↓`;
  const fields = [
    ["tvlUsd","Liquidity"], ["volume24hUsd","Volume · 24h"], ["volume7dUsd","Volume · 7d"],
    ["lpFees24hUsd","LP fees · 24h"], ["swaps24h","Swaps · 24h"], ["activePools","Active pools"]
  ];
  $("totals").innerHTML = fields.map(([id, label]) => {
    const {value,count} = data[id];
    return `<div><dt>${label}</dt><dd>${id.endsWith("Usd") ? usd(value) : num(value)}</dd>
      ${count !== data.count ? `<small>${count} priced networks</small>` : ""}</div>`;
  }).join("");
  $("history").innerHTML = [...networks.values()].filter(n => n.snapshot?.pools.length).map(n => {
    const s = n.snapshot;
    return `<article class="panel inset"><h3>${esc(n.chain.name)}</h3><small>${status(n)} · ${esc(new Date(s.updatedAt*1000).toUTCString())}</small>
      ${chart(s.totals.daily7d, n.chain.name)}
      ${[activitySummary(s)].flat().map(text => `<p>${esc(text)}</p>`).join("")}
      <p><a href="${n.chain.stats}">Snapshot JSON ↗</a></p></article>`;
  }).join("") || "No validated history available.";
}

function contractLinks({chain, deployment:d}, owner = false) {
  if (!d) return "<p>Deployment unavailable.</p>";
  const roles = Object.entries(mainRoles).map(([key, label]) => [label, d.contracts[key]]);
  if (owner && /^0x[a-f0-9]{40}$/i.test(d.factoryOwner)) roles.push(["Owner at deployment", d.factoryOwner]);
  return roles.map(([label, value]) => `<div class="contract">${label}
    <a href="${chain.explorer}/address/${value}" title="${value}">${owner ? value : value.slice(0,6)+"…"+value.slice(-4)} ↗</a></div>`).join("");
}

function networkInfo(n) {
  const fees = n.snapshot?.discovery?.feeTiers || n.deployment?.feeTiers || [];
  return `Chain ${n.chain.chainId} · ${status(n)}<br>Snapshot block: ${num(n.snapshot?.window?.toBlock)}
    <br>Recorded tiers: ${fees.map(t => tier(Number(t.fee))).join(" · ") || "—"}`;
}

function renderNetworks() {
  const open = [...$("networks").querySelectorAll("details[open]")].map(el => el.id);
  $("networks").innerHTML = [...networks.values()].map(n => `<details id="net-${n.key}" ${open.includes("net-"+n.key) ? "open" : ""}>
    <summary>${esc(n.chain.name)} <span>${status(n)}</span></summary>
    <p>${networkInfo(n)}</p>${contractLinks(n, true)}
    <div class="actions"><a href="${n.chain.page}">Open DEX V3 ↗</a><a href="${n.chain.manifest}">Deployment JSON ↗</a>
    ${n.snapshot ? `<a href="${n.chain.stats}">Snapshot ↗</a>` : ""}<a href="${analytics(n.key)}">Analytics ↗</a></div></details>`).join("");
}

function pulse(reset) {
  const n = current(), {chain, pools, snapshot:s} = n;
  const tokens = new Map(pools.flatMap(p => [p.token0,p.token1]).map(t => [t.address.toLowerCase(),t]));
  const options = [...tokens].map(([address,t]) => [address, t.symbol]);
  const top = pools.filter(active).sort((a,b) => b.tvlUsd - a.tvlUsd)[0] || pools[0];
  const previous = selectedTokens();
  n.tokens = tokens;
  const keep = !reset && previous.every(t => t && tokens.has(t.address.toLowerCase()));
  const [a,b] = keep ? previous : [top?.token0,top?.token1];
  selectOptions("fromToken", options, a?.address.toLowerCase());
  selectOptions("toToken", options, b?.address.toLowerCase());
  $("flip").disabled = !top;
  if (!keep && top) $("pay").value = stablePair(chain,top) ? "100" : "1";
  const best = opportunities.find(p => p.key === n.key);
  $("earn").innerHTML = best ? `${pairTitle(best)}
    ${facts([["Liquidity",usd(best.tvlUsd)],["Volume · 24h",usd(best.volume24h.usd)],["LP fees · 24h",usd(best.fees24h.lpUsd)],
      ["Volume / TVL · 24h",metric(best.volume24h.usd) ? `${num(best.volume24h.usd/best.tvlUsd)}×` : "—"]])}
    ${chart(best.daily7d || s.totals.daily7d, best.daily7d ? pair(best) : chain.name)}
    <p>Highest 7-day LP fees among eligible pools here. Only in-range liquidity earns fees. Returns vary.</p>
    <div class="actions"><a id="analyze" href="#opportunities">Analyze pool &amp; estimate fees ↓</a><a href="${analytics(n.key)}">Analytics ↗</a></div>
    <a class="btn primary full" href="${poolLink(best,"new")}">Provide liquidity →</a>` :
    `<p>${status(n)}. No active pool with recent, priced fees to feature.</p><a class="btn full" href="${chain.page}?tab=pools">Browse V3 pools →</a>`;
  if (best) $("analyze").onclick = () => { $("lpPool").value = best.id; calculator(); };
  $("build").innerHTML = `${networkInfo(n)}${contractLinks(n)}
    <div class="actions"><a href="${chain.manifest}">Manifest</a><a href="abi/v3/quoterV2.json">Quoter ABI</a>
    <a href="examples/v3-agents.md">Examples</a><a href="#agents">Agent API ↓</a></div>
    <button id="copy" class="btn full" ${n.deployment ? "" : "disabled"}>Copy integration</button>`;
  $("copy").onclick = async event => {
    const button = event.currentTarget;
    const url = new URL(chain.manifest, document.baseURI);
    const snippet = `const deployment = await (await fetch(${JSON.stringify(url.href)})).json();\nif (deployment.chainId !== ${chain.chainId}) throw Error("Wrong chain");\nconst { UniswapV3Factory, SwapRouter, QuoterV2, NonfungiblePositionManager } = deployment.contracts;`;
    try {
      await navigator.clipboard.writeText(snippet);
      button.textContent = "Copied JavaScript";
    } catch {
      const box = document.createElement("textarea");
      box.value = snippet;
      box.readOnly = true;
      button.replaceWith(box);
      box.select();
    }
  };
  schedule();
}

function selectedTokens() {
  return ["fromToken","toToken"].map(id => current().tokens?.get($(id).value));
}

let timer, quoteRequest, expiry;
function schedule(delay) {
  clearTimeout(timer);
  clearTimeout(expiry);
  quoteRequest?.abort();
  const [a,b] = selectedTokens();
  const n = current(), {chain} = n;
  $("inIcon").src = icon(a);
  $("outIcon").src = icon(b);
  $("receive").textContent = "—";
  $("receive").removeAttribute("title");
  $("continue").href = link(chain,"swap",a,b);
  $("continue").textContent = "Open V3 swap →";
  $("depthLink").hidden = !a || !b || !pairs.some(p => p.pairId === pairOf(chain,{token0:a,token1:b}));
  if (mode !== "trade") return;
  const amount = $("pay").value.trim().replace(",",".");
  const error = !a || !b ? `${status(n)}. Open V3 to check pools on-chain.`
    : a === b ? "Choose two different tokens."
    : !/^\d{1,30}(\.\d{1,36})?$/.test(amount) || Number(amount) <= 0 || (amount.split(".")[1]?.length || 0) > a.decimals
      ? `Enter a positive amount with up to ${a.decimals} decimals.`
    : !n.pools.some(active) ? "No active liquidity in the indexed pools. Check V3 for changes."
    : "";
  $("quote").textContent = error || "Checking routes on-chain…";
  if (error) return;
  quoteRequest = new AbortController();
  const {signal} = quoteRequest;
  timer = setTimeout(async () => {
    try {
      const r = await quote({...n, tokenIn:a, tokenOut:b, amount, signal});
      if (signal.aborted) return;
      const display = x => Number(x).toLocaleString("en-US", {maximumSignificantDigits:9, useGrouping:false});
      $("receive").textContent = display(r.amountOut);
      $("receive").title = r.amountOut;
      const route = x => `${esc(x.path.join(" → "))} · ${x.fees.map(tier).join(" + ")}`;
      $("quote").innerHTML = `<div class="row between"><b>${route(r)}</b>
        <span class="${r.impactPct >= 1 ? "warn" : "ok"}">${num(r.impactPct,4)}% impact</span></div>
        <small>Best full quote checked · block ${num(r.block)} · before gas</small>
        ${r.alternatives?.length ? `<details><summary>Other routes</summary>${r.alternatives.map(x =>
          `<div>${route(x)} · ${display(x.amountOut)} ${esc(b.symbol)}</div>`).join("")}</details>` : ""}
        ${disclosure(a) || disclosure(b)}`;
      $("continue").href = link(chain,"swap",a,b,{amount});
      $("continue").textContent = "Continue in V3 →";
      expiry = setTimeout(() => {
        $("receive").textContent = "—";
        $("receive").removeAttribute("title");
        $("quote").textContent = "Preview expired. Refresh to check the price again.";
      }, 60000);
    } catch (e) {
      if (!signal.aborted) $("quote").textContent = e.message || "Quote unavailable. Try again.";
    }
  }, delay === 0 ? 0 : 380);
}

const descriptions = {
  trending:"Ranked by 24h volume above the previous six-day average in USD.",
  stable:"Both token addresses are listed as stablecoins on this network. Pegs can break.",
  tvl:"Sorted by total value locked, not tradable depth.",
  volume:"Sorted by priced volume in the last 24 hours.",
  new:"Pool creation block falls inside this network’s seven-day snapshot window.",
  assets:"Only assets with a documented issuer, contract and exposure qualify. A token symbol does not establish equity ownership."
};

function snapshotTvlUsd(pools) {
  const known = (pools || []).map(p => p && p.tvlUsd).filter(metric);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

function ownTokenHome(p) {
  const rows = Array.isArray(p.ownToken) ? p.ownToken : p.ownToken ? [p.ownToken] : [];
  if (!rows.length) return "";
  return rows.map(row => {
    if (!row || typeof row !== "object") return "";
    const token = [p.token0, p.token1].find(t => t && t.address && t.address.toLowerCase() === String(row.address || "").toLowerCase());
    const amount = Number(row.amount);
    if (!token || !Number.isFinite(amount)) return "";
    const compact = amount >= 1e6 ? (Math.floor(amount / 1e6 * 100) / 100).toFixed(2) + "M" : (Math.floor(amount * 100) / 100).toFixed(2);
    const label = compact + " " + token.symbol + " in pool · our own token, not in TVL";
    return `<details class="own-token"><summary>${esc(label)}</summary><small>Priced only by this pool. The launch LP position is held by 0x…dEaD and can't be withdrawn. Anyone can still trade against it. Not cash or an independent valuation.</small></details>`;
  }).join("");
}

function disclosure(t) {
  const e = t.exposure;
  return e ? `<small class="disclosure">Issued by ${esc(e.issuer)}. Contractual exposure to ${esc(e.underlying)}, not shares or voting rights. Eligibility and transfer restrictions apply.
    <a href="${e.terms}">Terms</a> · <a href="${e.prospectus}">Prospectus</a> · <a href="https://bscscan.com/token/${t.address}">${esc(t.symbol)} contract ↗</a></small>` : "";
}

function renderMarkets() {
  const key = $("marketChain").value;
  const rows = markets.filter(p => !key || p.key === key).filter(p => {
    if (sort === "stable") return stablePair(p.chain,p);
    if (sort === "new") return p.recent;
    if (sort === "assets") return p.token0.exposure || p.token1.exposure;
    return true;
  });
  const score = p => sort === "trending" ? trend(p) : sort === "volume" ? p.volume24h?.usd : p.tvlUsd;
  rows.sort((a,b) => (score(b) ?? -Infinity) - (score(a) ?? -Infinity));
  $("method").textContent = descriptions[sort] + " Listed pairs with recent snapshots only.";
  $("marketList").innerHTML = rows.length ? `<div class="market labels"><span>Market · fee</span><span>Spot price</span>
    <span>Liquidity</span><span>Volume · 24h</span><span>LP fees · 24h</span><span></span></div>` + rows.map(p =>
    `<article class="market">${pairTitle(p)}
      <span data-label="Spot price">${num(spot(p),7)}<small>${esc(p.token1.symbol)} per ${esc(p.token0.symbol)}</small></span>
      <span data-label="Liquidity">${usd(p.tvlUsd)}${ownTokenHome(p)}${active(p) ? `<small><button class="text" data-depth="${p.pairId}">Check depth ↓</button></small>` : "<small>No active range</small>"}</span>
      <span data-label="Volume · 24h">${usd(p.volume24h?.usd)}<small>${num(p.swaps24h)} swaps</small></span>
      <span data-label="LP fees · 24h">${usd(p.fees24h?.lpUsd)}</span>
      <div class="row">${active(p) ? `<a href="${poolLink(p,"swap")}">Swap</a>` : ""}
      <a class="btn" href="${poolLink(p,"new")}">Add</a></div>${disclosure(p.token0) || disclosure(p.token1)}</article>`).join("") :
    `<div class="inset">No matching verified listings in recent snapshots. ${key ? `<a href="${networks.get(key).chain.page}?tab=pools">Check pools on-chain →</a>` : ""}</div>`;
}

let scanRequest, depth, scanExpiry;
const chosenPair = () => pairs.find(p => p.pairId === $("radarPair").value);
function choosePair(id) {
  if (!pairs.some(p => p.pairId === id)) return;
  $("radarPair").value = id;
  resetDepth();
}
function resetDepth() {
  scanRequest?.abort();
  clearTimeout(scanExpiry);
  depth = null;
  $("scan").disabled = !chosenPair();
  $("depth").textContent = chosenPair() ? "" : "No active pairs in recent snapshots.";
  gap();
}
async function scan() {
  resetDepth();
  const p = chosenPair();
  if (!p) return;
  scanRequest = new AbortController();
  const {signal} = scanRequest;
  $("scan").disabled = true;
  $("depth").textContent = "Sampling full quotes in both directions…";
  try {
    const result = await radar({...networks.get(p.key), tokenIn:p.token0, tokenOut:p.token1, signal, timeoutMs:300000, allowAgedHead:true});
    if (signal.aborted) return;
    depth = result;
    $("depth").innerHTML = `<table><thead><tr><th>Impact</th>${result.map(side => `<th>Pay ${esc(side.symbolIn)}</th>`).join("")}</tr></thead>
      <tbody>${result[0].levels.map(({pct},i) => `<tr><td>≤ ${pct}%</td>${result.map(side =>
        `<td>${side.levels[i].amount == null ? "—" : num(Number(side.levels[i].amount),8)}</td>`).join("")}</tr>`).join("")}</tbody></table>
      <p>Largest sampled input that passed on live blocks, not a guaranteed maximum. A dash means no qualifying sample. If every impact row shows the same size, a larger full quote failed. Recheck before trading.</p>`;
    gap();
    scanExpiry = setTimeout(() => { resetDepth(); $("depth").textContent = "Sample expired. Run a new check."; }, 120000);
  } catch (e) {
    if (!signal.aborted) $("depth").textContent = e.message || "Depth unavailable.";
  } finally {
    if (!signal.aborted) $("scan").disabled = false;
  }
}

function gap() {
  const p = chosenPair(), target = $("target").valueAsNumber;
  if (!p || !(target > 0 && target <= 1e9)) {
    $("gap").textContent = p ? "Enter a positive target up to $1 billion." : "Select an active market.";
    return;
  }
  const rows = markets.filter(x => x.pairId === p.pairId);
  const volume = rows.every(x => metric(x.volume24h?.usd)) ? rows.reduce((sum,x) => sum+x.volume24h.usd,0) : null;
  const data = [["Pair volume · 24h",usd(volume)]];
  for (const side of depth || []) {
    const token = [p.token0,p.token1].find(t => t.symbol === side.symbolIn);
    const amount = side.levels.find(l => l.pct === .5)?.amount;
    const difference = amount && token?.usd > 0 ? Math.max(0,target - Number(amount)*token.usd) : null;
    data.push([`Pay ${side.symbolIn} · gap`,usd(difference)]);
  }
  $("gap").innerHTML = facts(data) + `<p>${depth ? "Target minus sampled input value, floored at zero. Uses snapshot token prices. This is not a deposit recommendation or an estimate of required LP capital." : "Run Liquidity Radar to see how far each side falls short of your target."}</p>`;
}

function calculator() {
  const p = opportunities.find(x => x.id === $("lpPool").value);
  $("positions").href = (p?.chain.page || "v3.html") + "?tab=positions";
  $("add").href = p ? poolLink(p,"new") : "v3.html?tab=new";
  $("lpFacts").innerHTML = p ? facts([["TVL",usd(p.tvlUsd)],["7-day LP fees",usd(p.fees7d.lpUsd)],
    ["Swaps · 24h / 7d",`${num(p.swaps24h)} / ${num(p.swaps7d)}`]]) : "No eligible pool in recent snapshots.";
  const result = p && scenarios(p,$("deposit").valueAsNumber,$("range").value,window.SVV3Calc.estimate);
  $("estimate").innerHTML = result ? facts([
    ["Per day · latest 24h",usd(result.today)],["Per day · 7d average",usd(result.week)],
    ["30 days · 7d pace",usd(result.week*30)],["Fee APR · 7d pace",`${num(36500*result.week/$("deposit").valueAsNumber)}%`]
  ]) + "<small>Variable, not guaranteed.</small>" : `<p>${p ? "Enter a positive deposit up to $1 billion. Range estimates require priced tokens." : "Estimates unavailable."}</p>`;
}

function render() {
  markets = [...networks.values()].filter(n => fresh(n.snapshot)).flatMap(n => n.pools);
  opportunities = markets.filter(eligible).sort((a,b) => b.fees7d.lpUsd-a.fees7d.lpUsd);
  pairs = [...new Map(markets.filter(active).map(p => [p.pairId,p])).values()];
  selectOptions("lpPool", opportunities.map(p => [p.id, `${p.chain.name} · ${pair(p)} · ${tier(p.fee)}`]), $("lpPool").value);
  selectOptions("radarPair", pairs.map(p => [p.pairId, `${p.chain.name} · ${pair(p)}`]), $("radarPair").value);
  renderActivity();
  renderMarkets();
  renderNetworks();
  resetDepth();
  calculator();
  pulse(false);
}
async function refresh() {
  const tokens = json("token-list.json");
  const catalog = await json("api/v1/networks.json");
  const sources = Array.isArray(catalog?.sources) ? catalog.sources : [];
  const results = await Promise.all([...networks.values()].map(n => load(n,tokens,sources)));
  for (const n of results) {
    n.tokens = networks.get(n.key).tokens;
    networks.set(n.key,n);
  }
  render();
  setTimeout(refresh, 300000);
}
setup();
refresh();
