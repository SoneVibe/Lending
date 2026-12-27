/* SoneVibe Bridge UI. Quotes stay read-only until the user reviews and signs. */

import {
  CHAINS,
  DEFAULT_SLIPPAGE_BPS,
  amountFromPercent,
  chainById,
  defaultTokenKey,
  explorerAddressUrl,
  explorerTxUrl,
  flipRoute,
  formatUsdApprox,
  isNativeToken,
  tokenByKey,
  walletAddParams
} from "./chains.js";
import {
  createChainBadge,
  createPairBadge,
  createProviderBadge,
  createTokenBadge
} from "./badges.js";
import {
  fetchStatus,
  quoteAll
} from "./providers.js";
import {
  assertExactAmount,
  assertQuoteMatchesExecution,
  assertWalletChain,
  encodeApprove,
  encodeApproveReset,
  formatUnits,
  isNonZeroAddress,
  normalizeAddress,
  parseChainId,
  parseUnits,
  planExactApproval,
  shortAddress,
  toBigInt,
  validateBridgeTx
} from "./safety.js";

const STORE_KEY = "sonevibe.bridge.recent";
const MAX_RECENT = 20;
const QUOTE_MAX_AGE_MS = 45000;
const AMOUNT_DEBOUNCE_MS = 380;
const ERC20_ABI = [
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)"
];

const state = {
  fromChainId: 1,
  toChainId: 56,
  fromTokenKey: "USDC",
  toTokenKey: "USDT",
  amount: "100",
  slippageBps: DEFAULT_SLIPPAGE_BPS,
  quotes: [],
  selected: null,
  quoting: false,
  quotedAt: 0,
  quoteGen: 0,
  eth: null,
  user: "",
  busy: false,
  balance: null,
  picking: "",
  pickerChainId: 1,
  tracker: null
};
const boundProviders = new WeakSet();
let amountTimer = 0;
let freshnessTimer = 0;

const $ = (id) => document.getElementById(id);

function setText(el, value) {
  if (el) el.textContent = value == null ? "" : String(value);
}

function show(el, on) {
  if (el) el.hidden = !on;
}

function fillSelect(select, items, valueKey, labelFn, selected) {
  select.replaceChildren();
  for (const item of items) {
    const option = document.createElement("option");
    option.value = item[valueKey];
    option.textContent = labelFn(item);
    select.appendChild(option);
  }
  if (selected != null) select.value = String(selected);
}

function currentFromChain() { return chainById(state.fromChainId); }
function currentToChain() { return chainById(state.toChainId); }
function currentFromToken() { return tokenByKey(state.fromChainId, state.fromTokenKey); }
function currentToToken() { return tokenByKey(state.toChainId, state.toTokenKey); }

function ensureRouteTokens() {
  const fromChain = currentFromChain();
  const toChain = currentToChain();
  if (!fromChain.tokens.some((token) => token.key === state.fromTokenKey)) {
    state.fromTokenKey = defaultTokenKey(fromChain, "USDC");
  }
  if (!toChain.tokens.some((token) => token.key === state.toTokenKey)) {
    state.toTokenKey = defaultTokenKey(toChain, "USDT");
  }
}

function setStatus(message, kind) {
  const el = $("pageStatus");
  setText(el, message || "");
  el.className = "br-status" + (kind ? " " + kind : "");
  show(el, !!message);
}

function formatEta(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return "—";
  const value = Number(seconds);
  if (value < 60) return "~" + Math.max(1, Math.round(value)) + "s";
  return "~" + Math.round(value / 60) + " min";
}

function formatSlippage(bps) {
  const value = Number(bps);
  if (!Number.isFinite(value)) return "0.5%";
  return (value / 100).toFixed(value % 10 === 0 ? 1 : 2) + "%";
}

function bestAvailableQuote() {
  const live = state.quotes.filter((quote) => quote && quote.available);
  return live.find((quote) => quote.bestReturn || quote.best) || live[0] || null;
}

function displayQuote() {
  return (state.selected && state.selected.available) ? state.selected : bestAvailableQuote();
}

function liveUsd(field) {
  const selected = displayQuote();
  if (selected && selected[field] != null) return selected[field];
  const live = state.quotes.find((quote) => quote && quote.available && quote[field] != null);
  return live ? live[field] : null;
}

function renderPickButton(button, chain, token) {
  button.replaceChildren();
  button.appendChild(createPairBadge(chain, token, 28));
  const copy = document.createElement("span");
  copy.className = "br-pick-copy";
  const symbol = document.createElement("strong");
  symbol.textContent = token.symbol;
  const network = document.createElement("span");
  network.textContent = chain.name;
  copy.append(symbol, network);
  button.appendChild(copy);
  const caret = document.createElement("span");
  caret.className = "br-pick-caret";
  caret.setAttribute("aria-hidden", "true");
  caret.textContent = "▾";
  button.appendChild(caret);
}

function renderRouteControls() {
  ensureRouteTokens();
  const fromChain = currentFromChain();
  const toChain = currentToChain();
  const fromToken = currentFromToken();
  const toToken = currentToToken();
  renderPickButton($("fromPick"), fromChain, fromToken);
  renderPickButton($("toPick"), toChain, toToken);
  $("fromPick").setAttribute("aria-label", "From " + fromToken.symbol + " on " + fromChain.name);
  $("toPick").setAttribute("aria-label", "To " + toToken.symbol + " on " + toChain.name);
  setText($("btnSlip"), formatSlippage(state.slippageBps));
  setText($("btnConnect"), state.user ? shortAddress(state.user) : "Connect");
  $("btnConnect").classList.toggle("is-connected", !!state.user);
  renderBalance();
  renderUsdHints();
  renderToAmount();
}

function renderBalance() {
  const fromToken = currentFromToken();
  const chips = $("amountChips");
  if (!state.user) {
    setText($("fromBalance"), "Connect wallet for balance");
    show(chips, false);
    show($("fromWarn"), false);
    return;
  }
  show(chips, true);
  if (state.balance == null) {
    setText($("fromBalance"), "Balance: …");
    show($("fromWarn"), false);
    return;
  }
  setText($("fromBalance"), "Balance: " + formatUnits(state.balance, fromToken.decimals, 4) + " " + fromToken.symbol);
  const amount = parseUnits(state.amount, fromToken.decimals);
  const insufficient = amount != null && amount > state.balance;
  show($("fromWarn"), insufficient);
}

function renderUsdHints() {
  const quote = displayQuote();
  const fromUsd = liveUsd("fromAmountUsd");
  const toUsd = quote && quote.toAmountUsd;
  setText($("fromUsd"), formatUsdApprox(fromUsd));
  setText($("toUsd"), formatUsdApprox(toUsd));
  show($("fromUsd"), !!formatUsdApprox(fromUsd));
  show($("toUsd"), !!formatUsdApprox(toUsd));
}

function renderToAmount() {
  const toToken = currentToToken();
  const quote = displayQuote();
  if (state.quoting && !quote) {
    setText($("toAmount"), "…");
    return;
  }
  if (!quote || !quote.toAmount) {
    setText($("toAmount"), "0.00");
    return;
  }
  setText($("toAmount"), formatUnits(quote.toAmount, toToken.decimals, 6));
}

function skeletonCard() {
  const card = document.createElement("article");
  card.className = "br-quote br-skel";
  card.setAttribute("aria-hidden", "true");
  for (const cls of ["br-skel-line wide", "br-skel-line", "br-skel-line short"]) {
    const line = document.createElement("div");
    line.className = cls;
    card.appendChild(line);
  }
  return card;
}

function renderQuotes() {
  const list = $("quoteList");
  const unavailableBox = $("unavailableBox");
  list.replaceChildren();
  unavailableBox.replaceChildren();
  const toToken = currentToToken();
  if (state.quoting) {
    list.append(skeletonCard(), skeletonCard(), skeletonCard());
    show(unavailableBox, false);
    renderToAmount();
    renderUsdHints();
    return;
  }
  if (!state.quotes.length) {
    const empty = document.createElement("p");
    empty.className = "br-note";
    empty.textContent = "Enter an amount to compare live quotes from LI.FI, Relay and Across.";
    list.appendChild(empty);
    show(unavailableBox, false);
    renderToAmount();
    renderUsdHints();
    return;
  }
  const available = state.quotes.filter((quote) => quote.available);
  const unavailable = state.quotes.filter((quote) => !quote.available);
  if (!available.length) {
    const empty = document.createElement("p");
    empty.className = "br-note";
    empty.textContent = "No provider returned a quote for this route.";
    list.appendChild(empty);
  }
  for (const quote of available) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "br-quote" + ((quote.bestReturn || quote.best) ? " is-best" : "") + (state.selected && state.selected.provider === quote.provider ? " is-selected" : "");
    card.addEventListener("click", () => selectQuote(quote));

    const head = document.createElement("div");
    head.className = "br-quote-head";
    const ident = document.createElement("div");
    ident.className = "br-quote-ident";
    ident.appendChild(createProviderBadge(quote.provider, 28));
    const names = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = quote.providerName;
    const tool = document.createElement("span");
    tool.textContent = quote.tool || quote.providerName;
    names.append(title, tool);
    ident.appendChild(names);
    head.appendChild(ident);
    const pills = document.createElement("div");
    pills.className = "br-pills";
    if (quote.bestReturn || quote.best) {
      const badge = document.createElement("span");
      badge.className = "br-badge";
      badge.textContent = "Best return";
      pills.appendChild(badge);
    }
    if (quote.fastest) {
      const badge = document.createElement("span");
      badge.className = "br-badge is-fast";
      badge.textContent = "Fastest";
      pills.appendChild(badge);
    }
    head.appendChild(pills);
    card.appendChild(head);

    const out = document.createElement("div");
    out.className = "br-quote-out";
    const amount = document.createElement("strong");
    amount.textContent = formatUnits(quote.toAmount, toToken.decimals, 6) + " " + toToken.symbol;
    out.appendChild(amount);
    const usd = formatUsdApprox(quote.toAmountUsd);
    if (usd) {
      const usdEl = document.createElement("span");
      usdEl.textContent = usd;
      out.appendChild(usdEl);
    }
    if (quote.deltaText) {
      const delta = document.createElement("span");
      delta.className = "br-delta" + (String(quote.deltaText).startsWith("+") ? " up" : String(quote.deltaText).startsWith("-") ? " down" : "");
      delta.textContent = quote.deltaText;
      out.appendChild(delta);
    }
    card.appendChild(out);

    const meta = document.createElement("div");
    meta.className = "br-meta";
    for (const text of [
      formatEta(quote.etaSeconds),
      quote.gasText || "Gas on source network",
      "Interface fee " + (quote.interfaceFeeText || "0% (none)")
    ]) {
      const item = document.createElement("span");
      item.textContent = text;
      meta.appendChild(item);
    }
    card.appendChild(meta);
    list.appendChild(card);
  }

  if (unavailable.length) {
    show(unavailableBox, true);
    const details = document.createElement("details");
    details.className = "br-unavail";
    const summary = document.createElement("summary");
    summary.textContent = unavailable.length + " unavailable";
    details.appendChild(summary);
    for (const quote of unavailable) {
      const row = document.createElement("p");
      row.className = "br-note";
      row.textContent = quote.providerName + ": " + (quote.unavailableReason || "Unavailable for this route");
      details.appendChild(row);
    }
    unavailableBox.appendChild(details);
  } else {
    show(unavailableBox, false);
  }
  renderToAmount();
  renderUsdHints();
}

function addReviewRow(parent, label, value, mono) {
  const row = document.createElement("div");
  row.className = "br-row";
  const left = document.createElement("span");
  left.textContent = label;
  const right = document.createElement("span");
  if (mono) right.className = "mono";
  right.textContent = value;
  row.append(left, right);
  parent.appendChild(row);
}

function addReviewProviderRow(parent, quote) {
  const row = document.createElement("div");
  row.className = "br-row";
  const left = document.createElement("span");
  left.textContent = "Provider & ETA";
  const right = document.createElement("span");
  right.className = "br-provider-value";
  right.appendChild(createProviderBadge(quote.provider, 20));
  const text = document.createElement("span");
  text.textContent = quote.providerName + " · " + formatEta(quote.etaSeconds);
  right.appendChild(text);
  row.append(left, right);
  parent.appendChild(row);
}

function addExplorerLink(parent, chainId, address, label) {
  addReviewRow(parent, label, address || "—", true);
  const href = explorerAddressUrl(chainId, address);
  if (href) {
    const link = document.createElement("a");
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "View on " + ((chainById(chainId) || {}).explorerName || "explorer");
    parent.appendChild(link);
  }
}

function renderReview() {
  const box = $("reviewBox");
  const quote = state.selected;
  show(box, !!quote);
  if (!quote) return;
  const fromChain = currentFromChain();
  const fromToken = currentFromToken();
  const toToken = currentToToken();
  setText($("reviewTitle"), "Review");
  const body = $("reviewBody");
  body.replaceChildren();
  const amount = parseUnits(state.amount, fromToken.decimals);
  addReviewRow(body, "From", formatUnits(amount, fromToken.decimals) + " " + fromToken.symbol + " on " + fromChain.name);
  addReviewRow(body, "To", formatUnits(quote.toAmount, toToken.decimals) + " " + toToken.symbol + " on " + currentToChain().name);
  addReviewRow(body, "Minimum received", quote.toAmountMin ? formatUnits(quote.toAmountMin, toToken.decimals) + " " + toToken.symbol : "Not provided");
  addReviewProviderRow(body, quote);
  addReviewRow(body, "Interface fee", quote.interfaceFeeText || "0% (none)");
  if (quote.interfaceFeeBps > 0) {
    const feeRecipient = quote.interfaceFeeRecipient || "";
    addReviewRow(body, "Fee recipient", (shortAddress(feeRecipient) ? shortAddress(feeRecipient) + " · " : "") + (feeRecipient || "—"), true);
    const feeHref = explorerAddressUrl(fromChain.chainId, feeRecipient);
    if (feeHref) {
      const feeLink = document.createElement("a");
      feeLink.href = feeHref;
      feeLink.target = "_blank";
      feeLink.rel = "noopener noreferrer";
      feeLink.textContent = "View fee recipient on " + (fromChain.explorerName || "explorer");
      body.appendChild(feeLink);
    }
  }
  const extraValue = toBigInt(quote.tx && quote.tx.value);
  if (!isNativeToken(fromToken) && extraValue != null && extraValue > 0n) {
    addReviewRow(body, "Extra native fee", formatUnits(extraValue, fromChain.native.decimals) + " " + fromChain.native.symbol);
  }
  addExplorerLink(body, fromChain.chainId, quote.tx && quote.tx.to, "Target contract");
  if (!isNativeToken(fromToken)) addExplorerLink(body, fromChain.chainId, quote.spender, "Approval spender");
  const warn = document.createElement("p");
  warn.className = "br-note";
  warn.textContent = isNativeToken(fromToken)
    ? "Native tokens do not need an ERC-20 approval. The wallet will be asked to send the bridge transaction on the source network."
    : "If an approval is needed, this page asks for the exact amount only. Unlimited approvals from provider APIs are ignored.";
  body.appendChild(warn);
}

function setTrackerStep(step, status, detail) {
  if (!state.tracker) state.tracker = { steps: {} };
  state.tracker.steps[step] = { status, detail: detail || "" };
  renderTracker();
}

function renderTracker() {
  const box = $("trackerBox");
  show(box, !!state.tracker);
  if (!state.tracker) return;
  const providerBox = $("trackerProvider");
  if (providerBox) {
    providerBox.replaceChildren();
    if (state.tracker.provider) {
      providerBox.appendChild(createProviderBadge(state.tracker.provider, 22));
      const name = document.createElement("strong");
      name.textContent = state.tracker.providerName || state.tracker.provider;
      providerBox.appendChild(name);
    }
  }
  const list = $("trackerSteps");
  list.replaceChildren();
  const native = isNativeToken(currentFromToken());
  const labels = [
    ["network", "1. Network"],
    ["approval", "2. Exact approval"],
    ["send", "3. Send bridge tx"],
    ["delivery", "4. Delivery"]
  ];
  for (const [key, label] of labels) {
    const item = document.createElement("li");
    const info = (state.tracker.steps && state.tracker.steps[key]) || { status: "idle", detail: "" };
    item.className = "br-step is-" + info.status;
    const title = document.createElement("strong");
    title.textContent = label;
    const badge = document.createElement("span");
    badge.className = "br-step-badge";
    let statusText = info.status;
    if (key === "approval" && native && info.status === "idle") statusText = "skipped";
    badge.textContent = statusText;
    item.append(title, badge);
    if (info.detail) {
      const detail = document.createElement("p");
      detail.className = "br-note";
      detail.textContent = info.detail;
      item.appendChild(detail);
    }
    list.appendChild(item);
  }
  const links = $("trackerLinks");
  links.replaceChildren();
  if (state.tracker.sourceTx) {
    const href = explorerTxUrl(state.tracker.fromChainId, state.tracker.sourceTx);
    if (href) {
      const link = document.createElement("a");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Source transaction";
      links.appendChild(link);
    }
  }
  if (state.tracker.destTx) {
    const href = explorerTxUrl(state.tracker.toChainId, state.tracker.destTx);
    if (href) {
      const link = document.createElement("a");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Destination transaction";
      links.appendChild(link);
    }
  }
}

function selectQuote(quote) {
  state.selected = quote;
  renderQuotes();
  renderReview();
  renderToAmount();
  renderUsdHints();
  $("reviewBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function clearSelectedQuote() {
  state.selected = null;
  renderReview();
  renderQuotes();
}

function executionExpectation(amount) {
  return {
    user: state.user,
    fromChainId: state.fromChainId,
    toChainId: state.toChainId,
    fromTokenKey: state.fromTokenKey,
    toTokenKey: state.toTokenKey,
    fromAmount: amount.toString()
  };
}

function quoteNeedsRefresh(quote, amount) {
  if (!quote) return true;
  if (Date.now() - quote.quotedAt > QUOTE_MAX_AGE_MS) return true;
  if (!quote.quotedFor) return true;
  if (quote.quotedFor !== normalizeAddress(state.user)) return true;
  if (Number(quote.fromChainId) !== Number(state.fromChainId)) return true;
  if (Number(quote.toChainId) !== Number(state.toChainId)) return true;
  if (String(quote.fromTokenKey || "") !== String(state.fromTokenKey)) return true;
  if (String(quote.toTokenKey || "") !== String(state.toTokenKey)) return true;
  if (String(quote.fromAmount || "") !== String(amount)) return true;
  return false;
}

function updateFreshness() {
  const label = $("freshLabel");
  const fill = $("freshFill");
  if (!state.quotedAt || state.quoting) {
    setText(label, state.quoting ? "Updating quotes…" : "Waiting for quotes");
    if (fill) fill.style.width = "0%";
    return;
  }
  const age = Date.now() - state.quotedAt;
  const seconds = Math.max(0, Math.round(age / 1000));
  setText(label, "Updated " + seconds + "s ago");
  const remain = Math.max(0, 1 - age / QUOTE_MAX_AGE_MS);
  if (fill) fill.style.width = (remain * 100).toFixed(1) + "%";
  if (age >= QUOTE_MAX_AGE_MS && !state.busy && !state.quoting) fetchQuotes();
}

function startFreshnessClock() {
  if (freshnessTimer) clearInterval(freshnessTimer);
  freshnessTimer = setInterval(updateFreshness, 1000);
  updateFreshness();
}

async function fetchQuotes() {
  const fromToken = currentFromToken();
  const toToken = currentToToken();
  const amount = parseUnits(state.amount, fromToken.decimals);
  if (state.fromChainId === state.toChainId && state.fromTokenKey === state.toTokenKey) {
    setStatus("Choose two different networks or tokens.", "bad");
    return;
  }
  if (amount == null || amount <= 0n) {
    setStatus("Enter a valid amount.", "bad");
    return;
  }
  const gen = ++state.quoteGen;
  state.quoting = true;
  state.selected = null;
  $("btnRefresh").disabled = true;
  setStatus("Fetching live quotes…", "wait");
  renderReview();
  renderQuotes();
  updateFreshness();
  try {
    const quotes = await quoteAll({
      fromChainId: state.fromChainId,
      toChainId: state.toChainId,
      fromToken,
      toToken,
      fromAmount: amount.toString(),
      fromAddress: state.user,
      slippageBps: state.slippageBps
    });
    if (gen !== state.quoteGen) return;
    state.quotes = quotes;
    state.quotedAt = Date.now();
    const live = state.quotes.filter((quote) => quote.available);
    const best = live.find((quote) => quote.bestReturn || quote.best) || live[0] || null;
    state.selected = best;
    setStatus(live.length ? "" : "No provider returned a quote for this route.", live.length ? "" : "bad");
  } catch (error) {
    if (gen !== state.quoteGen) return;
    state.quotes = [];
    setStatus(error && error.message ? error.message : "Quote request failed.", "bad");
  } finally {
    if (gen === state.quoteGen) {
      state.quoting = false;
      $("btnRefresh").disabled = false;
      renderQuotes();
      renderReview();
      updateFreshness();
    }
  }
}

function scheduleQuotes() {
  clearSelectedQuote();
  if (amountTimer) clearTimeout(amountTimer);
  amountTimer = setTimeout(() => { fetchQuotes(); }, AMOUNT_DEBOUNCE_MS);
}

function injectedProvider() {
  if (window.ethereum && Array.isArray(window.ethereum.providers) && window.ethereum.providers.length) {
    return window.ethereum.providers.find((item) => item && item.request) || window.ethereum;
  }
  return window.ethereum || null;
}

function bindAccountsChanged(eth) {
  if (!eth || boundProviders.has(eth) || typeof eth.on !== "function") return;
  boundProviders.add(eth);
  eth.on("accountsChanged", (accounts) => {
    const next = Array.isArray(accounts) && accounts.length ? normalizeAddress(accounts[0]) : "";
    state.user = next;
    renderRouteControls();
    refreshBalance();
    clearSelectedQuote();
    fetchQuotes();
  });
}

async function connectWallet() {
  const eth = injectedProvider();
  if (!eth) {
    setStatus("No EIP-1193 wallet found. Install MetaMask, Startale, or another EVM wallet.", "bad");
    return;
  }
  const accounts = await eth.request({ method: "eth_requestAccounts" });
  if (!accounts || !accounts.length) throw new Error("The wallet did not return an account.");
  state.eth = eth;
  state.user = normalizeAddress(accounts[0]);
  renderRouteControls();
  clearSelectedQuote();
  bindAccountsChanged(eth);
  setStatus("Wallet connected.", "ok");
  await refreshBalance();
  await fetchQuotes();
}

async function walletChainId() {
  const hex = await state.eth.request({ method: "eth_chainId" });
  return parseChainId(hex);
}

async function switchToChain(chain) {
  const hex = "0x" + chain.chainId.toString(16);
  try {
    await state.eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (error) {
    const code = error && (error.code || (error.error && error.error.code));
    const unknown = code === 4902 || /unrecognized chain|chain .*not (been )?added|unknown chain/i.test(String(error && error.message || ""));
    if (!unknown) throw error;
    await state.eth.request({ method: "wallet_addEthereumChain", params: [walletAddParams(chain)] });
    if ((await walletChainId()) !== chain.chainId) {
      await state.eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
    }
  }
}

async function ensureSourceChain(chain) {
  if (!state.eth || !state.user) throw new Error("Connect a wallet first.");
  let current = await walletChainId();
  if (current !== chain.chainId) {
    await switchToChain(chain);
    current = await walletChainId();
  }
  assertWalletChain(current, chain.chainId);
}

function readProvider(chain) {
  if (!window.ethers) throw new Error("Wallet library failed to load.");
  return new ethers.JsonRpcProvider(chain.rpcUrls[0], chain.chainId, { staticNetwork: true });
}

async function readAllowance(chain, token, owner, spender) {
  const rpc = readProvider(chain);
  const contract = new ethers.Contract(token.address, ERC20_ABI, rpc);
  return BigInt(await contract.allowance(owner, spender));
}

async function refreshBalance() {
  if (!state.user) {
    state.balance = null;
    renderBalance();
    return;
  }
  const chain = currentFromChain();
  const token = currentFromToken();
  const owner = state.user;
  try {
    const rpc = readProvider(chain);
    if (isNativeToken(token)) {
      state.balance = BigInt(await rpc.getBalance(owner));
    } else {
      const contract = new ethers.Contract(token.address, ERC20_ABI, rpc);
      state.balance = BigInt(await contract.balanceOf(owner));
    }
  } catch (error) {
    state.balance = null;
  }
  if (state.user === owner && currentFromToken() === token) renderBalance();
}

async function sendAndWait(tx) {
  const hash = await state.eth.request({
    method: "eth_sendTransaction",
    params: [{
      from: state.user,
      to: tx.to,
      data: tx.data,
      value: tx.value && tx.value !== "0" && tx.value !== "0x0" ? ethers.toBeHex(toBigInt(tx.value) || 0n) : "0x0"
    }]
  });
  const provider = new ethers.BrowserProvider(state.eth);
  const receipt = await provider.waitForTransaction(hash, 1, 180000);
  if (!receipt || receipt.status !== 1) throw new Error("Transaction failed or was not confirmed.");
  return hash;
}

async function executeSelected() {
  const quote = state.selected;
  if (!quote || !quote.available) {
    setStatus("Select an available quote first.", "bad");
    return;
  }
  if (!state.user) {
    await connectWallet();
    if (!state.user) return;
  }
  const fromChain = currentFromChain();
  const fromToken = currentFromToken();
  const amount = parseUnits(state.amount, fromToken.decimals);
  if (amount == null || amount <= 0n) throw new Error("Enter a valid amount.");
  if (quoteNeedsRefresh(quote, amount) || quoteNeedsRefresh(state.selected, amount)) {
    setStatus("Refreshing the quote for the connected wallet…", "wait");
    await fetchQuotes();
    const refreshed = state.quotes.find((item) => item.provider === quote.provider && item.available);
    if (!refreshed) throw new Error("That provider is no longer available for this route.");
    state.selected = refreshed;
    renderQuotes();
    renderReview();
    setStatus("Quote refreshed. Review the updated minimum received and click Confirm and bridge again.", "wait");
    return;
  }
  const live = state.selected;
  if (!live || !live.available) throw new Error("Select an available quote first.");
  const check = validateBridgeTx(live.tx, fromChain.chainId);
  if (!check.ok) throw new Error(check.errors.join(" "));
  if (!isNativeToken(fromToken) && !isNonZeroAddress(live.spender)) {
    throw new Error("The quote did not include a valid approval spender.");
  }

  state.busy = true;
  $("btnBridge").disabled = true;
  state.tracker = {
    fromChainId: state.fromChainId,
    toChainId: state.toChainId,
    provider: live.provider,
    providerName: live.providerName,
    sourceTx: "",
    destTx: "",
    steps: {}
  };
  setTrackerStep("network", "active", "Checking the source network…");
  try {
    await ensureSourceChain(fromChain);
    setTrackerStep("network", "done", fromChain.name);
    if (!isNativeToken(fromToken)) {
      setTrackerStep("approval", "active", "Checking allowance…");
      const allowance = await readAllowance(fromChain, fromToken, state.user, live.spender);
      const steps = planExactApproval({
        chainId: fromChain.chainId,
        token: fromToken,
        spender: live.spender,
        exactAmount: amount,
        currentAllowance: allowance
      });
      if (!steps.length) setTrackerStep("approval", "done", "Allowance already covers the exact amount.");
      for (const step of steps) {
        await ensureSourceChain(fromChain);
        assertQuoteMatchesExecution(live, executionExpectation(amount));
        const data = step.reset
          ? encodeApproveReset(step.spender)
          : encodeApprove(step.spender, step.amount);
        if (!step.reset) assertExactAmount(step.amount);
        setStatus(step.reset ? "Resetting Ethereum USDT allowance to 0…" : "Approving the exact amount…", "wait");
        setTrackerStep("approval", "active", step.reset ? "Resetting Ethereum USDT allowance to 0…" : "Approving the exact amount…");
        await sendAndWait({ to: fromToken.address, data, value: "0" });
      }
      if (steps.length) setTrackerStep("approval", "done", "Exact amount approved.");
    } else {
      setTrackerStep("approval", "skipped", "Native tokens do not need an ERC-20 approval.");
    }
    await ensureSourceChain(fromChain);
    const again = validateBridgeTx(live.tx, fromChain.chainId);
    if (!again.ok) throw new Error(again.errors.join(" "));
    assertQuoteMatchesExecution(live, executionExpectation(amount));
    setStatus("Confirm the bridge transaction in your wallet…", "wait");
    setTrackerStep("send", "active", "Confirm the bridge transaction in your wallet…");
    const value = isNativeToken(fromToken) ? amount.toString() : (live.tx.value || "0");
    if (isNativeToken(fromToken)) {
      const txValue = toBigInt(live.tx.value) || 0n;
      if (txValue !== amount) throw new Error("Native bridge value does not match the entered amount.");
    }
    const hash = await sendAndWait({ to: live.tx.to, data: live.tx.data, value });
    state.tracker.sourceTx = hash;
    setTrackerStep("send", "done", shortAddress(hash) || hash);
    setTrackerStep("delivery", "active", "Waiting for destination delivery…");
    const entry = {
      provider: live.provider,
      providerName: live.providerName,
      txHash: hash,
      requestId: live.requestId || "",
      fromChainId: state.fromChainId,
      toChainId: state.toChainId,
      fromSymbol: fromToken.symbol,
      toSymbol: currentToToken().symbol,
      amount: state.amount,
      createdAt: Date.now(),
      state: "pending"
    };
    saveRecent(entry);
    renderRecent();
    setStatus("Bridge submitted. Tracking status…", "ok");
    pollEntry(entry);
  } catch (error) {
    const message = error && error.message ? error.message : "Bridge failed.";
    if (state.tracker) {
      const current = ["network", "approval", "send", "delivery"].find((key) => state.tracker.steps[key] && state.tracker.steps[key].status === "active");
      if (current) setTrackerStep(current, "failed", message);
    }
    throw error;
  } finally {
    state.busy = false;
    $("btnBridge").disabled = false;
  }
}

function loadRecent() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
    return Array.isArray(raw) ? raw.slice(0, MAX_RECENT) : [];
  } catch (error) {
    return [];
  }
}

function saveRecent(entry) {
  const next = [entry, ...loadRecent().filter((item) => item.txHash !== entry.txHash)].slice(0, MAX_RECENT);
  localStorage.setItem(STORE_KEY, JSON.stringify(next));
}

function updateRecent(txHash, patch) {
  const next = loadRecent().map((item) => item.txHash === txHash ? { ...item, ...patch } : item);
  localStorage.setItem(STORE_KEY, JSON.stringify(next));
}

function renderRecent() {
  const list = $("recentList");
  list.replaceChildren();
  const items = loadRecent();
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "br-note";
    empty.textContent = "No recent bridge transactions in this browser.";
    list.appendChild(empty);
    return;
  }
  for (const item of items) {
    const card = document.createElement("article");
    card.className = "br-recent";
    const title = document.createElement("strong");
    title.textContent = (item.providerName || item.provider) + " · " + (item.state || "pending");
    card.appendChild(title);
    const detail = document.createElement("p");
    detail.className = "br-note";
    detail.textContent = (item.amount || "") + " " + (item.fromSymbol || "") + " → " + (item.toSymbol || "");
    card.appendChild(detail);
    const hash = document.createElement("p");
    hash.className = "mono";
    hash.textContent = item.txHash;
    card.appendChild(hash);
    const source = explorerTxUrl(item.fromChainId, item.txHash);
    if (source) {
      const link = document.createElement("a");
      link.href = source;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Source transaction";
      card.appendChild(link);
    }
    if (item.destTx) {
      const dest = explorerTxUrl(item.toChainId, item.destTx);
      if (dest) {
        const link = document.createElement("a");
        link.href = dest;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Destination transaction";
        card.appendChild(link);
      }
    }
    list.appendChild(card);
  }
}

async function pollEntry(entry) {
  const started = Date.now();
  while (Date.now() - started < 20 * 60 * 1000) {
    try {
      const status = await fetchStatus(entry);
      updateRecent(entry.txHash, {
        state: status.state,
        destTx: status.destTx || entry.destTx || "",
        detail: status.detail
      });
      renderRecent();
      if (state.tracker && state.tracker.sourceTx === entry.txHash) {
        state.tracker.destTx = status.destTx || "";
        if (status.state === "completed") setTrackerStep("delivery", "done", status.detail || "Completed");
        else if (status.state === "failed/refunded") setTrackerStep("delivery", "failed", status.detail || "Failed or refunded");
        else setTrackerStep("delivery", "active", status.state + (status.detail ? " · " + status.detail : ""));
      }
      setStatus((entry.providerName || entry.provider) + " status: " + status.state + (status.detail ? " (" + status.detail + ")" : ""), status.state === "completed" ? "ok" : "wait");
      if (status.state === "completed" || status.state === "failed/refunded") return;
    } catch (error) {
      setStatus("Status check failed. Retrying…", "wait");
    }
    await new Promise((resolve) => setTimeout(resolve, 8000));
  }
}

async function trackManual() {
  const provider = $("trackProvider").value;
  const txHash = $("trackHash").value.trim();
  const fromChainId = Number($("trackFrom").value);
  const toChainId = Number($("trackTo").value);
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    setStatus("Enter a valid transaction hash.", "bad");
    return;
  }
  const entry = {
    provider,
    providerName: provider === "lifi" ? "LI.FI" : provider === "relay" ? "Relay" : "Across",
    txHash,
    requestId: $("trackRequest").value.trim(),
    fromChainId,
    toChainId,
    createdAt: Date.now(),
    state: "pending"
  };
  saveRecent(entry);
  renderRecent();
  pollEntry(entry);
}

function closePicker() {
  show($("picker"), false);
  state.picking = "";
  document.body.classList.remove("br-lock");
}

function renderPicker() {
  const chainWrap = $("pickerChains");
  const tokenWrap = $("pickerTokens");
  chainWrap.replaceChildren();
  tokenWrap.replaceChildren();
  for (const chain of CHAINS) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "br-chain-tab" + (chain.chainId === state.pickerChainId ? " is-active" : "");
    tab.appendChild(createChainBadge(chain, 22));
    const label = document.createElement("span");
    label.textContent = chain.name;
    tab.appendChild(label);
    tab.addEventListener("click", () => {
      state.pickerChainId = chain.chainId;
      renderPicker();
    });
    chainWrap.appendChild(tab);
  }
  const chain = chainById(state.pickerChainId);
  if (!chain) return;
  const selectedKey = state.picking === "from" ? state.fromTokenKey : state.toTokenKey;
  const selectedChain = state.picking === "from" ? state.fromChainId : state.toChainId;
  for (const token of chain.tokens) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "br-token-row" + (chain.chainId === selectedChain && token.key === selectedKey ? " is-active" : "");
    row.appendChild(createTokenBadge(token, 32));
    const copy = document.createElement("span");
    copy.className = "br-token-copy";
    const symbol = document.createElement("strong");
    symbol.textContent = token.symbol;
    const name = document.createElement("span");
    name.textContent = token.name;
    copy.append(symbol, name);
    row.appendChild(copy);
    row.addEventListener("click", () => applyPicker(chain.chainId, token.key));
    tokenWrap.appendChild(row);
  }
}

function openPicker(side) {
  state.picking = side;
  state.pickerChainId = side === "from" ? state.fromChainId : state.toChainId;
  setText($("pickerTitle"), side === "from" ? "From network and token" : "To network and token");
  renderPicker();
  show($("picker"), true);
  document.body.classList.add("br-lock");
  $("pickerClose").focus();
}

function applyPicker(chainId, tokenKey) {
  if (state.picking === "from") {
    state.fromChainId = chainId;
    state.fromTokenKey = tokenKey;
  } else if (state.picking === "to") {
    state.toChainId = chainId;
    state.toTokenKey = tokenKey;
  }
  closePicker();
  renderRouteControls();
  refreshBalance();
  scheduleQuotes();
}

function applyPercent(percent) {
  if (state.balance == null) return;
  const token = currentFromToken();
  const raw = amountFromPercent(state.balance, percent, token);
  state.amount = formatUnits(raw, token.decimals, token.decimals);
  $("amount").value = state.amount;
  renderBalance();
  scheduleQuotes();
}

function setSlippage(bps) {
  const value = Math.round(Number(bps));
  if (!Number.isFinite(value) || value < 1 || value > 500) {
    setStatus("Slippage must be between 1 and 500 bps.", "bad");
    return;
  }
  state.slippageBps = value;
  setText($("btnSlip"), formatSlippage(value));
  show($("slipPopover"), false);
  $("btnSlip").setAttribute("aria-expanded", "false");
  scheduleQuotes();
}

function closeOverlays() {
  if (!$("picker").hidden) closePicker();
  if (!$("slipPopover").hidden) {
    show($("slipPopover"), false);
    $("btnSlip").setAttribute("aria-expanded", "false");
  }
}

function bind() {
  $("fromPick").addEventListener("click", () => openPicker("from"));
  $("toPick").addEventListener("click", () => openPicker("to"));
  $("pickerClose").addEventListener("click", closePicker);
  $("pickerBackdrop").addEventListener("click", closePicker);
  $("amount").addEventListener("input", () => {
    state.amount = $("amount").value;
    renderBalance();
    scheduleQuotes();
  });
  $("btnFlip").addEventListener("click", () => {
    const next = flipRoute(state);
    state.fromChainId = next.fromChainId;
    state.toChainId = next.toChainId;
    state.fromTokenKey = next.fromTokenKey;
    state.toTokenKey = next.toTokenKey;
    renderRouteControls();
    refreshBalance();
    scheduleQuotes();
  });
  $("btnRefresh").addEventListener("click", () => { fetchQuotes(); });
  $("btnConnect").addEventListener("click", () => { connectWallet().catch((error) => setStatus(error.message || "Wallet connection failed.", "bad")); });
  $("btnBridge").addEventListener("click", () => {
    executeSelected().catch((error) => setStatus(error && error.message ? error.message : "Bridge failed.", "bad"));
  });
  $("btnTrack").addEventListener("click", () => { trackManual(); });
  $("btnSlip").addEventListener("click", () => {
    const open = $("slipPopover").hidden;
    show($("slipPopover"), open);
    $("btnSlip").setAttribute("aria-expanded", open ? "true" : "false");
  });
  for (const button of $("slipPopover").querySelectorAll("[data-bps]")) {
    button.addEventListener("click", () => setSlippage(button.getAttribute("data-bps")));
  }
  $("btnSlipCustom").addEventListener("click", () => setSlippage($("slipCustom").value));
  $("chip25").addEventListener("click", () => applyPercent(25));
  $("chip50").addEventListener("click", () => applyPercent(50));
  $("chipMax").addEventListener("click", () => applyPercent(100));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeOverlays();
  });
}

function boot() {
  fillSelect($("trackFrom"), CHAINS, "chainId", (chain) => chain.name, 1);
  fillSelect($("trackTo"), CHAINS, "chainId", (chain) => chain.name, 56);
  $("amount").value = state.amount;
  renderRouteControls();
  renderQuotes();
  renderRecent();
  renderTracker();
  bind();
  startFreshnessClock();
  fetchQuotes();
  for (const item of loadRecent()) {
    if (item.state !== "completed" && item.state !== "failed/refunded") pollEntry(item);
  }
}

boot();
