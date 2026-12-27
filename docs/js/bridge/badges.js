/* Local PNG chain and token badges, with inline SVG fallbacks. Built with createElement and createElementNS only. */

const CHAIN_ICON = {
  56: "icons/bridge/chains/56.png",
  1: "icons/bridge/chains/1.png",
  8453: "icons/bridge/chains/8453.png",
  42161: "icons/bridge/chains/42161.png",
  1868: "icons/bridge/chains/1868.png"
};

const TOKEN_ICON = {
  BNB: "icons/bridge/tokens/bnb.png",
  ETH: "icons/bridge/tokens/eth.png",
  USDC: "icons/bridge/tokens/usdc.png",
  "USDC.e": "icons/bridge/tokens/usdc.png",
  USDT: "icons/bridge/tokens/usdt.png",
  DAI: "icons/bridge/tokens/dai.png"
};

const CHAIN_STYLE = {
  56: { bg: "#F3BA2F", fg: "#1A1403", mark: "bnb" },
  1: { bg: "#627EEA", fg: "#ffffff", mark: "eth" },
  8453: { bg: "#0052FF", fg: "#ffffff", mark: "base" },
  42161: { bg: "#213147", fg: "#12AAFF", mark: "arb" },
  1868: { bg: "#111827", fg: "#E5E7EB", mark: "soneium" }
};

const TOKEN_STYLE = {
  USDC: { bg: "#2775CA", fg: "#ffffff", mark: "usdc" },
  USDT: { bg: "#26A17B", fg: "#ffffff", mark: "usdt" },
  "USDC.e": { bg: "#1B6BB5", fg: "#ffffff", mark: "usdce" },
  DAI: { bg: "#F5AC37", fg: "#1A1403", mark: "dai" },
  ETH: { bg: "#627EEA", fg: "#ffffff", mark: "eth" },
  BNB: { bg: "#F3BA2F", fg: "#1A1403", mark: "bnb" }
};

function svg(name, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  }
  return node;
}

function add(parent, child) {
  parent.appendChild(child);
  return child;
}

function circleBadge(size, bg) {
  const root = svg("svg", {
    width: size,
    height: size,
    viewBox: "0 0 32 32",
    "aria-hidden": "true",
    focusable: "false"
  });
  add(root, svg("circle", { cx: "16", cy: "16", r: "16", fill: bg }));
  return root;
}

function markBnb(root, fg) {
  add(root, svg("path", {
    fill: fg,
    d: "M16 6.4 19.1 9.5 16 12.6 12.9 9.5 16 6.4Zm-6.2 6.2 3.1 3.1-3.1 3.1-3.1-3.1 3.1-3.1Zm12.4 0 3.1 3.1-3.1 3.1-3.1-3.1 3.1-3.1ZM16 12.6l3.1 3.1L16 18.8l-3.1-3.1L16 12.6Zm0 6.2 3.1 3.1L16 25.6l-3.1-3.1L16 18.8Z"
  }));
}

function markEth(root, fg) {
  add(root, svg("path", { fill: fg, d: "M16 5.2 10.4 16.1 16 19.3l5.6-3.2L16 5.2Z", opacity: "0.95" }));
  add(root, svg("path", { fill: fg, d: "M16 20.6 10.4 17.4 16 26.8l5.6-9.4L16 20.6Z", opacity: "0.75" }));
}

function markBase(root, fg) {
  add(root, svg("circle", { cx: "16", cy: "16", r: "7.2", fill: "none", stroke: fg, "stroke-width": "2.4" }));
  add(root, svg("rect", { x: "14.6", y: "8.4", width: "2.8", height: "15.2", rx: "1.2", fill: fg }));
}

function markArb(root, fg) {
  add(root, svg("path", {
    fill: fg,
    d: "M16 6.5 24.8 24h-3.3l-1.7-3.6h-7.6L10.5 24H7.2L16 6.5Zm0 6.2-2.3 5.1h4.6L16 12.7Z"
  }));
}

function markSoneium(root, fg) {
  add(root, svg("rect", { x: "8", y: "8", width: "16", height: "16", rx: "4", fill: "none", stroke: fg, "stroke-width": "2" }));
  add(root, svg("path", { fill: fg, d: "M12 16.2c0-2.4 1.8-4.2 4.2-4.2 1.5 0 2.7.6 3.5 1.7l-1.7 1.2c-.4-.6-1-.9-1.8-.9-1.2 0-2.1.9-2.1 2.2s.9 2.2 2.1 2.2c.8 0 1.4-.3 1.8-.9l1.7 1.2c-.8 1.1-2 1.7-3.5 1.7-2.4 0-4.2-1.8-4.2-4.2Z" }));
}

function markUsdc(root, fg) {
  add(root, svg("circle", { cx: "16", cy: "16", r: "8.4", fill: "none", stroke: fg, "stroke-width": "1.8" }));
  add(root, svg("path", {
    fill: fg,
    d: "M16.7 10.2v1.1c1.5.2 2.6 1 2.6 2.3h-1.8c0-.6-.6-1-1.5-1s-1.5.4-1.5 1 0.5.9 1.8 1.2c1.9.4 3.1 1.1 3.1 2.7 0 1.4-1.1 2.3-2.7 2.6v1.1h-1.5v-1.1c-1.7-.3-2.8-1.2-2.9-2.7h1.8c.1.8.8 1.2 1.8 1.2 1 0 1.6-.4 1.6-1.1 0-.6-.5-1-1.9-1.3-1.8-.4-3-1.1-3-2.6 0-1.3 1-2.2 2.6-2.5v-1.1h1.5Z"
  }));
}

function markUsdt(root, fg) {
  add(root, svg("path", { fill: fg, d: "M9.2 10.2h13.6v2.3h-5.5v1.6c3.3.2 5.7.9 5.7 1.8s-2.4 1.6-5.7 1.8v4.1h-2.6v-4.1c-3.3-.2-5.7-.9-5.7-1.8s2.4-1.6 5.7-1.8v-1.6H9.2v-2.3Zm6.8 6.3c2.4 0 4.3-.4 4.3-.8s-1.9-.8-4.3-.8-4.3.4-4.3.8 1.9.8 4.3.8Z" }));
}

function markUsdce(root, fg) {
  markUsdc(root, fg);
  add(root, svg("circle", { cx: "23.2", cy: "23.2", r: "4.4", fill: "#0b1220" }));
  add(root, svg("path", { fill: fg, d: "M21.4 23.2h3.6v1.3h-3.6z" }));
}

function markDai(root, fg) {
  add(root, svg("circle", { cx: "16", cy: "16", r: "8.2", fill: "none", stroke: fg, "stroke-width": "1.8" }));
  add(root, svg("path", { fill: fg, d: "M12.2 11.2h4.1c2.8 0 4.7 1.8 4.7 4.8s-1.9 4.8-4.7 4.8h-4.1V11.2Zm2.1 1.8v6h1.8c1.7 0 2.8-1.1 2.8-3s-1.1-3-2.8-3h-1.8Z" }));
  add(root, svg("rect", { x: "10.4", y: "14.4", width: "11.2", height: "1.3", fill: fg }));
  add(root, svg("rect", { x: "10.4", y: "16.6", width: "11.2", height: "1.3", fill: fg }));
}

function paintMark(root, mark, fg) {
  if (mark === "bnb") markBnb(root, fg);
  else if (mark === "eth") markEth(root, fg);
  else if (mark === "base") markBase(root, fg);
  else if (mark === "arb") markArb(root, fg);
  else if (mark === "soneium") markSoneium(root, fg);
  else if (mark === "usdc") markUsdc(root, fg);
  else if (mark === "usdt") markUsdt(root, fg);
  else if (mark === "usdce") markUsdce(root, fg);
  else if (mark === "dai") markDai(root, fg);
  else markEth(root, fg);
}

function svgChainBadge(chainId, size) {
  const style = CHAIN_STYLE[chainId] || { bg: "#334155", fg: "#fff", mark: "eth" };
  const root = circleBadge(size || 28, style.bg);
  paintMark(root, style.mark, style.fg);
  root.setAttribute("class", "br-svg");
  return root;
}

function svgTokenBadge(tokenKey, size) {
  const style = TOKEN_STYLE[tokenKey] || { bg: "#334155", fg: "#fff", mark: "eth" };
  const root = circleBadge(size || 28, style.bg);
  paintMark(root, style.mark, style.fg);
  root.setAttribute("class", "br-svg");
  return root;
}

function wrapBadge(node, size) {
  const px = size || 28;
  const wrap = document.createElement("span");
  wrap.className = "br-badge-wrap";
  wrap.style.width = px + "px";
  wrap.style.height = px + "px";
  wrap.appendChild(node);
  return wrap;
}

function imageBadge(src, size, fallback, alt) {
  const px = size || 28;
  const img = document.createElement("img");
  img.className = "br-badge-img";
  img.src = src;
  img.width = px;
  img.height = px;
  img.alt = alt || "";
  img.decoding = "async";
  img.draggable = false;
  img.setAttribute("draggable", "false");
  const wrap = wrapBadge(img, px);
  img.addEventListener("error", () => {
    wrap.replaceChildren(fallback());
  });
  return wrap;
}

export function chainBadge(chainId, size) {
  const id = Number(chainId);
  const px = size || 28;
  if (CHAIN_ICON[id]) {
    return imageBadge(CHAIN_ICON[id], px, () => svgChainBadge(id, px));
  }
  return wrapBadge(svgChainBadge(id, px), px);
}

export function tokenBadge(tokenKey, size) {
  const key = String(tokenKey || "");
  const px = size || 28;
  const src = TOKEN_ICON[key];
  if (src) {
    return imageBadge(src, px, () => svgTokenBadge(key, px));
  }
  return wrapBadge(svgTokenBadge(key, px), px);
}

export function createChainBadge(chain, size) {
  return chainBadge(chain && chain.chainId, size);
}

export function createTokenBadge(token, size) {
  const key = token && (token.key || token.symbol);
  return tokenBadge(key, size);
}

export function createPairBadge(chain, token, size) {
  const wrap = document.createElement("span");
  wrap.className = "br-pair-badge";
  wrap.appendChild(createTokenBadge(token, size || 28));
  const chainNode = createChainBadge(chain, Math.round((size || 28) * 0.52));
  chainNode.classList.add("br-pair-chain");
  wrap.appendChild(chainNode);
  return wrap;
}

const PROVIDER_ICON = {
  relay: { src: "icons/bridge/providers/relay.png", alt: "Relay" },
  lifi: { src: "icons/bridge/providers/lifi.png", alt: "LI.FI" },
  across: { src: "icons/bridge/providers/across.png", alt: "Across" }
};

function svgProviderBadge(providerId, size) {
  const colors = {
    relay: { bg: "#F5F3FF", fg: "#5B21B6", letter: "R" },
    lifi: { bg: "#ECFDF5", fg: "#047857", letter: "L" },
    across: { bg: "#EFF6FF", fg: "#1D4ED8", letter: "A" }
  };
  const style = colors[providerId] || { bg: "#1f2937", fg: "#fff", letter: "?" };
  const px = size || 28;
  const root = circleBadge(px, style.bg);
  const text = svg("text", {
    x: "16",
    y: "20.5",
    "text-anchor": "middle",
    fill: style.fg,
    "font-size": "13",
    "font-weight": "700",
    "font-family": "Inter, sans-serif"
  });
  text.textContent = style.letter;
  add(root, text);
  root.setAttribute("class", "br-svg");
  return root;
}

export function createProviderBadge(providerId, size) {
  const px = size || 28;
  const icon = PROVIDER_ICON[providerId];
  if (icon) {
    return imageBadge(icon.src, px, () => svgProviderBadge(providerId, px), icon.alt);
  }
  return wrapBadge(svgProviderBadge(providerId, px), px);
}
