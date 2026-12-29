import {
  SONEVIBE_TOKEN_CONFIG as cfg,
  copyValueForKey,
  isTokenLive,
  v3BuyUrl,
  v3SellUrl,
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
    const at = text.toLowerCase().indexOf(needle);
    const start = Math.max(0, at - 40);
    snippet.textContent = text.slice(start, start + 140);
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
}

function start() {
  const toc = document.querySelector(".td-toc-wrap");
  if (toc && window.matchMedia("(max-width: 900px)").matches) toc.removeAttribute("open");
  bindSearch();
  bindCopy();
  bindLinks();
  bindToc();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start);
} else {
  start();
}
