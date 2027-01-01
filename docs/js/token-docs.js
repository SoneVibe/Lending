import {
  SONEVIBE_TOKEN_CONFIG as cfg,
  copyValueForKey,
  isTokenLive,
  v3BuyUrl,
  v3SellUrl,
  v3NewPositionUrl,
} from "./token-config.js";

const $ = (id) => document.getElementById(id);

function selectText(el) {
  if (!el || !window.getSelection) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

async function copyKey(key, statusId, codeEl) {
  const value = copyValueForKey(cfg, key);
  const status = $(statusId);
  if (!value) {
    if (status) status.textContent = "Copy failed. Select the value and copy it manually.";
    return;
  }
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      throw new Error("clipboard unavailable");
    }
    await navigator.clipboard.writeText(value);
    if (status) status.textContent = "Copied.";
  } catch (error) {
    if (status) status.textContent = "Copy failed. Select the value and copy it manually.";
    selectText(codeEl);
  }
}

function sectionText(section) {
  return (section.textContent || "").replace(/\s+/g, " ").trim();
}

function collectText(node, parts) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = (node.textContent || "").replace(/\s+/g, " ").trim();
    if (!text) return;
    if (parts.length && /^[,.:;!?)]/.test(text)) parts[parts.length - 1] += text;
    else parts.push(text);
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  if (node.matches("h2, script, style, button")) return;
  for (const child of node.childNodes) collectText(child, parts);
}

function sectionBody(section) {
  const heading = section.querySelector("h2");
  const parts = [];
  collectText(section, parts);
  return parts.join(" ").replace(/\s+/g, " ").trim() || (heading ? heading.textContent : section.id);
}

function clipSnippet(text, needle) {
  const lower = text.toLowerCase();
  const at = lower.indexOf(needle);
  if (at < 0) {
    let end = Math.min(text.length, 140);
    if (end < text.length) {
      const space = text.lastIndexOf(" ", end);
      if (space > 40) end = space;
    }
    return text.slice(0, end).trim();
  }
  let start = Math.max(0, at - 36);
  if (start > 0) {
    const sentence = Math.max(text.lastIndexOf(". ", at), text.lastIndexOf("? ", at));
    if (sentence >= 0 && at - sentence < 90) start = sentence + 2;
    else {
      const space = text.indexOf(" ", start);
      if (space !== -1 && space < at) start = space + 1;
    }
  }
  let end = Math.min(text.length, start + 140);
  if (end < text.length) {
    const sentence = Math.max(text.lastIndexOf(". ", end), text.lastIndexOf("? ", end));
    if (sentence >= start + 40) end = sentence + 1;
    else {
      const space = text.lastIndexOf(" ", end);
      if (space > start + 40) end = space;
    }
  }
  return text.slice(start, end).trim();
}

function renderResults(query) {
  const box = $("docsSearchResults");
  const status = $("docsSearchStatus");
  if (!box) return;
  box.replaceChildren();
  const needle = query.trim().toLowerCase();
  if (!needle) {
    if (status) status.textContent = "";
    return;
  }
  const sections = document.querySelectorAll(".td-page section[id]");
  let hits = 0;
  for (let i = 0; i < sections.length; i++) {
    const section = sections[i];
    const text = sectionText(section);
    if (text.toLowerCase().indexOf(needle) === -1) continue;
    hits += 1;
    const heading = section.querySelector("h2");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "td-search-hit";
    const title = document.createElement("strong");
    title.textContent = heading ? heading.textContent : section.id;
    const snippet = document.createElement("span");
    snippet.textContent = clipSnippet(sectionBody(section), needle);
    button.appendChild(title);
    button.appendChild(snippet);
    button.addEventListener("click", () => {
      section.scrollIntoView({ block: "start" });
      const focusTarget = heading || section;
      if (focusTarget && typeof focusTarget.focus === "function") {
        focusTarget.setAttribute("tabindex", "-1");
        focusTarget.focus();
      }
    });
    box.appendChild(button);
  }
  if (status) {
    status.textContent = hits ? hits + " matching section" + (hits === 1 ? "" : "s") : "No matching section.";
  }
}

function bindSearch() {
  const input = $("docsSearch");
  if (!input) return;
  input.addEventListener("input", () => renderResults(input.value));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    const tag = event.target && event.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    event.preventDefault();
    input.focus();
  });
}

function bindCopy() {
  document.addEventListener("click", (event) => {
    const button = event.target && event.target.closest ? event.target.closest("[data-copy-key]") : null;
    if (!button) return;
    const row = button.closest(".td-copy-row") || button.parentElement;
    const code = row ? row.querySelector("code") : null;
    const key = button.getAttribute("data-copy-key");
    if (!key && code) {
      const status = $("docsCopyStatus");
      const value = code.textContent || "";
      const write = navigator.clipboard && navigator.clipboard.writeText
        ? navigator.clipboard.writeText(value)
        : Promise.reject(new Error("clipboard unavailable"));
      write.then(() => { if (status) status.textContent = "Copied."; }).catch(() => {
        if (status) status.textContent = "Copy failed. Select the value and copy it manually.";
        selectText(code);
      });
      return;
    }
    copyKey(key, "docsCopyStatus", code);
  });
  document.addEventListener("click", (event) => {
    const button = event.target && event.target.closest ? event.target.closest("[data-copy-example]") : null;
    if (!button) return;
    const id = button.getAttribute("data-copy-example");
    const pre = id ? $(id) : null;
    const value = pre ? pre.textContent : "";
    const status = $("docsCopyStatus");
    if (!value) return;
    const write = navigator.clipboard && navigator.clipboard.writeText
      ? navigator.clipboard.writeText(value)
      : Promise.reject(new Error("clipboard unavailable"));
    write.then(() => {
      if (status) status.textContent = "Example copied.";
    }).catch(() => {
      if (status) status.textContent = "Copy failed. Select the value and copy it manually.";
      selectText(pre);
    });
  });
}

function bindToc() {
  const links = Array.from(document.querySelectorAll(".td-toc a"));
  if (!links.length || !("IntersectionObserver" in window)) return;
  const byId = new Map(links.map((link) => [link.getAttribute("href").slice(1), link]));
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      links.forEach((link) => link.classList.remove("is-active"));
      const active = byId.get(entry.target.id);
      if (active) active.classList.add("is-active");
    });
  }, { rootMargin: "-20% 0px -70% 0px", threshold: 0.01 });
  byId.forEach((_link, id) => {
    const section = document.getElementById(id);
    if (section) observer.observe(section);
  });
}

function bindLinks() {
  if (!isTokenLive(cfg)) return;
  const buy = document.querySelectorAll("[data-buy-link]");
  for (let i = 0; i < buy.length; i++) buy[i].href = v3BuyUrl(cfg);
  const sell = document.querySelectorAll("[data-sell-link]");
  for (let i = 0; i < sell.length; i++) sell[i].href = v3SellUrl(cfg);
  const created = document.querySelectorAll("[data-new-link]");
  for (let i = 0; i < created.length; i++) created[i].href = v3NewPositionUrl(cfg);
}

function starterSource() {
  return [
    "const BASE = \"https://sonevibe.github.io/Lending/\";",
    "const RPC = \"https://bsc-dataseed.binance.org\";",
    "const TOKEN = \"" + cfg.tokenAddress + "\";",
    "const USDT = \"" + cfg.quoteAddress + "\";",
    "const FACTORY = \"" + cfg.factoryAddress + "\";",
    "const QUOTER = \"" + cfg.quoterV2Address + "\";",
    "const POOL = \"" + cfg.poolAddress + "\";",
    "const FEE = " + cfg.fee + ";",
    "const MIN_SQRT = 4295128739n;",
    "const MAX_SQRT = 1461446703485210103287273052203988822378723970342n;",
    "const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();",
    "const word = (v) => (typeof v === \"string\" ? v.slice(2) : BigInt(v).toString(16)).padStart(64, \"0\");",
    "async function rpc(method, params) {",
    "  const r = await fetch(RPC, { method: \"POST\", headers: { \"content-type\": \"application/json\" }, body: JSON.stringify({ jsonrpc: \"2.0\", id: 1, method, params }) });",
    "  if (!r.ok) throw new Error(\"RPC HTTP \" + r.status);",
    "  const j = await r.json();",
    "  if (j.error) throw new Error(j.error.message);",
    "  return j.result;",
    "}",
    "const res = await fetch(BASE + \"data/sonevibe-token-list-entry.json\");",
    "if (!res.ok) throw new Error(\"Token entry HTTP \" + res.status);",
    "const entry = await res.json();",
    "if (entry.chainId !== 56 || !same(entry.address, TOKEN)) throw new Error(\"Token entry mismatch\");",
    "if (BigInt(await rpc(\"eth_chainId\", [])) !== 56n) throw new Error(\"Wrong chain\");",
    "const block = await rpc(\"eth_blockNumber\", []);",
    "const call = (to, data) => rpc(\"eth_call\", [{ to, data }, block]);",
    "const decimals = await call(TOKEN, \"0x313ce567\");",
    "const supply = await call(TOKEN, \"0x18160ddd\");",
    "if (BigInt(decimals) !== 18n || BigInt(supply) !== 100000000n * 10n ** 18n) throw new Error(\"Unexpected token state\");",
    "if (BigInt(await call(QUOTER, \"0xc45a0155\")) !== BigInt(FACTORY)) throw new Error(\"Unexpected QuoterV2 factory\");",
    "const found = await call(FACTORY, \"0x1698ee82\" + word(TOKEN) + word(USDT) + word(FEE));",
    "if (BigInt(found) !== BigInt(POOL)) throw new Error(\"Unexpected pool\");",
    "const out = await call(QUOTER, \"0xc6a5026a\" + word(USDT) + word(TOKEN) + word(10n ** 18n) + word(FEE) + word(0));",
    "if (!/^0x[0-9a-f]{256}$/i.test(out)) throw new Error(\"Invalid quote response\");",
    "const amountOut = BigInt(\"0x\" + out.slice(2, 66));",
    "const sqrtAfter = BigInt(\"0x\" + out.slice(66, 130));",
    "if (amountOut === 0n || sqrtAfter <= MIN_SQRT + 1n || sqrtAfter >= MAX_SQRT - 1n) throw new Error(\"No full quote\");",
    "console.log(JSON.stringify({ chainId: 56, block: Number(BigInt(block)), token: TOKEN, pool: POOL, feeTier: FEE, totalSupplyRaw: BigInt(supply).toString(), quote: { in: \"1 USDT\", outSonevibeRaw: amountOut.toString() } }, null, 2));",
  ].join("\n");
}

function bindStarter() {
  const pre = $("starter");
  if (!pre) return;
  const source = starterSource();
  pre.textContent = source;
  $("btnDownloadStarter")?.addEventListener("click", () => {
    const blob = new Blob([source], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "sonevibe-starter.mjs";
    link.click();
    URL.revokeObjectURL(url);
  });
}

function bindReader() {
  const human = $("readerHuman");
  const machine = $("readerMachine");
  const show = (machineOn) => {
    human?.setAttribute("aria-pressed", machineOn ? "false" : "true");
    machine?.setAttribute("aria-pressed", machineOn ? "true" : "false");
    if ($("humanPanel")) $("humanPanel").hidden = machineOn;
    if ($("machinePanel")) $("machinePanel").hidden = !machineOn;
  };
  human?.addEventListener("click", () => show(false));
  machine?.addEventListener("click", () => show(true));
}

function openHashedDetails() {
  const id = (location.hash || "").replace("#", "");
  if (!id) return;
  const node = document.getElementById(id);
  if (!node) return;
  if (node.tagName === "DETAILS") node.open = true;
  const parent = node.closest("details");
  if (parent) parent.open = true;
  node.scrollIntoView({ block: "start" });
}

function start() {
  const toc = document.querySelector(".td-toc-wrap");
  if (toc && window.matchMedia("(max-width: 900px)").matches) toc.removeAttribute("open");
  bindSearch();
  bindCopy();
  bindLinks();
  bindToc();
  bindStarter();
  bindReader();
  openHashedDetails();
  window.addEventListener("hashchange", openHashedDetails);
  toc?.addEventListener("click", (event) => {
    if (event.target.closest && event.target.closest(".td-toc a") && window.matchMedia("(max-width: 900px)").matches) toc.removeAttribute("open");
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start);
} else {
  start();
}
