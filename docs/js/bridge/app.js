/* SoneVibe Bridge UI. Quotes stay read-only until the user reviews and signs. */

import {
  CHAINS,
  DEFAULT_SLIPPAGE_BPS,
  chainById,
  explorerAddressUrl,
  explorerTxUrl,
  isNativeToken,
  tokenByKey,
  walletAddParams
} from "./chains.js";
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
  quotes: [],
  selected: null,
  quoting: false,
  eth: null,
  user: "",
  busy: false
};
const boundProviders = new WeakSet();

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

function defaultTokenKey(chain, prefer) {
  if (chain.tokens.some((token) => token.key === prefer)) return prefer;
  const stable = chain.tokens.find((token) => /USD/i.test(token.symbol));
  return (stable || chain.tokens[0]).key;
}

function renderSelectors() {
  fillSelect($("fromChain"), CHAINS, "chainId", (chain) => chain.name, state.fromChainId);
  fillSelect($("toChain"), CHAINS, "chainId", (chain) => chain.name, state.toChainId);
  const fromChain = currentFromChain();
  const toChain = currentToChain();
  if (!fromChain.tokens.some((token) => token.key === state.fromTokenKey)) {
    state.fromTokenKey = defaultTokenKey(fromChain, "USDC");
  }
  if (!toChain.tokens.some((token) => token.key === state.toTokenKey)) {
    state.toTokenKey = defaultTokenKey(toChain, "USDT");
  }
  fillSelect($("fromToken"), fromChain.tokens, "key", (token) => token.symbol, state.fromTokenKey);
  fillSelect($("toToken"), toChain.tokens, "key", (token) => token.symbol, state.toTokenKey);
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
  if (value < 60) return Math.max(1, Math.round(value)) + "s";
  return Math.round(value / 60) + " min";
}

function renderQuotes() {
  const list = $("quoteList");
  list.replaceChildren();
  const toToken = currentToToken();
  if (!state.quotes.length) {
    const empty = document.createElement("p");
    empty.className = "br-note";
    empty.textContent = "Enter an amount and fetch live quotes from LI.FI, Relay and Across.";
    list.appendChild(empty);
    return;
  }
  for (const quote of state.quotes) {
    const card = document.createElement("article");
    card.className = "br-quote" + (quote.available ? "" : " is-unavailable") + (quote.best ? " is-best" : "");
    const head = document.createElement("div");
    head.className = "br-quote-head";
    const title = document.createElement("h3");
    title.textContent = quote.providerName;
    head.appendChild(title);
    if (quote.best) {
      const badge = document.createElement("span");
      badge.className = "br-badge";
      badge.textContent = "Best output";
      head.appendChild(badge);
    }
    card.appendChild(head);
    if (!quote.available) {
      const note = document.createElement("p");
      note.className = "br-note";
      note.textContent = "Unavailable for this route";
      card.appendChild(note);
      if (quote.unavailableReason && quote.unavailableReason !== "Unavailable for this route") {
        const detail = document.createElement("p");
        detail.className = "br-note";
        detail.textContent = quote.unavailableReason;
        card.appendChild(detail);
      }
    } else {
      const rows = [
        ["Route", quote.tool || quote.providerName],
        ["Estimated received", formatUnits(quote.toAmount, toToken.decimals) + " " + toToken.symbol],
        ["Minimum received", quote.toAmountMin ? formatUnits(quote.toAmountMin, toToken.decimals) + " " + toToken.symbol : "Not provided"],
        ["Estimated time", formatEta(quote.etaSeconds)],
        ["Fees", quote.feeText || "—"],
        ["Interface fee", quote.interfaceFeeText || "0% (none)"],
        ["Estimated gas", quote.gasText || "—"]
      ];
      for (const [label, value] of rows) {
        const row = document.createElement("div");
        row.className = "br-row";
        const left = document.createElement("span");
        left.textContent = label;
        const right = document.createElement("span");
        right.textContent = value;
        row.append(left, right);
        card.appendChild(row);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn-primary";
      button.textContent = state.selected && state.selected.provider === quote.provider ? "Selected" : "Review this quote";
      button.addEventListener("click", () => selectQuote(quote));
      card.appendChild(button);
    }
    list.appendChild(card);
  }
}

function addExplorerLink(parent, chainId, address, label) {
  const wrap = document.createElement("div");
  wrap.className = "br-row";
  const left = document.createElement("span");
  left.textContent = label;
  const right = document.createElement("span");
  right.className = "mono";
  right.textContent = address || "—";
  wrap.append(left, right);
  parent.appendChild(wrap);
  const href = explorerAddressUrl(chainId, address);
  if (href) {
    const link = document.createElement("a");
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "View on " + (chainById(chainId) || {}).explorerName;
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
  setText($("reviewTitle"), quote.providerName + " · " + (quote.tool || "route"));
  const body = $("reviewBody");
  body.replaceChildren();
  const amount = parseUnits(state.amount, fromToken.decimals);
  const lines = [
    ["From", formatUnits(amount, fromToken.decimals) + " " + fromToken.symbol + " on " + fromChain.name],
    ["To", formatUnits(quote.toAmount, toToken.decimals) + " " + toToken.symbol + " on " + currentToChain().name],
    ["Minimum received", quote.toAmountMin ? formatUnits(quote.toAmountMin, toToken.decimals) + " " + toToken.symbol : "Not provided"],
    ["Source chainId", String(fromChain.chainId)],
    ["Interface fee", quote.interfaceFeeText || "0% (none)"]
  ];
  for (const [label, value] of lines) {
    const row = document.createElement("div");
    row.className = "br-row";
    const left = document.createElement("span");
    left.textContent = label;
    const right = document.createElement("span");
    right.textContent = value;
    row.append(left, right);
    body.appendChild(row);
  }
  if (quote.interfaceFeeBps > 0) {
    const feeRecipient = quote.interfaceFeeRecipient || "";
    const feeRow = document.createElement("div");
    feeRow.className = "br-row";
    const feeLeft = document.createElement("span");
    feeLeft.textContent = "Fee recipient";
    const feeRight = document.createElement("span");
    feeRight.className = "mono";
    feeRight.textContent = (shortAddress(feeRecipient) ? shortAddress(feeRecipient) + " · " : "") + (feeRecipient || "—");
    feeRow.append(feeLeft, feeRight);
    body.appendChild(feeRow);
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
    const extraRow = document.createElement("div");
    extraRow.className = "br-row";
    const extraLeft = document.createElement("span");
    extraLeft.textContent = "Extra native fee";
    const extraRight = document.createElement("span");
    extraRight.textContent = formatUnits(extraValue, fromChain.native.decimals) + " " + fromChain.native.symbol;
    extraRow.append(extraLeft, extraRight);
    body.appendChild(extraRow);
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

function selectQuote(quote) {
  state.selected = quote;
  renderQuotes();
  renderReview();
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
  state.quoting = true;
  state.selected = null;
  $("btnQuote").disabled = true;
  setStatus("Fetching live quotes…", "wait");
  renderReview();
  try {
    state.quotes = await quoteAll({
      fromChainId: state.fromChainId,
      toChainId: state.toChainId,
      fromToken,
      toToken,
      fromAmount: amount.toString(),
      fromAddress: state.user,
      slippageBps: DEFAULT_SLIPPAGE_BPS
    });
    const live = state.quotes.filter((quote) => quote.available).length;
    setStatus(live ? live + " live quote" + (live === 1 ? "" : "s") + " ready." : "No provider returned a quote for this route.", live ? "ok" : "bad");
  } catch (error) {
    state.quotes = [];
    setStatus(error && error.message ? error.message : "Quote request failed.", "bad");
  } finally {
    state.quoting = false;
    $("btnQuote").disabled = false;
    renderQuotes();
  }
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
    $("btnConnect").textContent = next ? shortAddress(next) : "Connect Wallet";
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
  $("btnConnect").textContent = shortAddress(state.user);
  clearSelectedQuote();
  bindAccountsChanged(eth);
  setStatus("Wallet connected.", "ok");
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
  try {
    await ensureSourceChain(fromChain);
    if (!isNativeToken(fromToken)) {
      const allowance = await readAllowance(fromChain, fromToken, state.user, live.spender);
      const steps = planExactApproval({
        chainId: fromChain.chainId,
        token: fromToken,
        spender: live.spender,
        exactAmount: amount,
        currentAllowance: allowance
      });
      for (const step of steps) {
        await ensureSourceChain(fromChain);
        assertQuoteMatchesExecution(live, executionExpectation(amount));
        const data = step.reset
          ? encodeApproveReset(step.spender)
          : encodeApprove(step.spender, step.amount);
        if (!step.reset) assertExactAmount(step.amount);
        setStatus(step.reset ? "Resetting Ethereum USDT allowance to 0…" : "Approving the exact amount…", "wait");
        await sendAndWait({ to: fromToken.address, data, value: "0" });
      }
    }
    await ensureSourceChain(fromChain);
    const again = validateBridgeTx(live.tx, fromChain.chainId);
    if (!again.ok) throw new Error(again.errors.join(" "));
    assertQuoteMatchesExecution(live, executionExpectation(amount));
    setStatus("Confirm the bridge transaction in your wallet…", "wait");
    const value = isNativeToken(fromToken) ? amount.toString() : (live.tx.value || "0");
    if (isNativeToken(fromToken)) {
      const txValue = toBigInt(live.tx.value) || 0n;
      if (txValue !== amount) throw new Error("Native bridge value does not match the entered amount.");
    }
    const hash = await sendAndWait({ to: live.tx.to, data: live.tx.data, value });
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

function bind() {
  $("fromChain").addEventListener("change", () => {
    state.fromChainId = Number($("fromChain").value);
    renderSelectors();
    clearSelectedQuote();
  });
  $("toChain").addEventListener("change", () => {
    state.toChainId = Number($("toChain").value);
    renderSelectors();
    clearSelectedQuote();
  });
  $("fromToken").addEventListener("change", () => {
    state.fromTokenKey = $("fromToken").value;
    clearSelectedQuote();
  });
  $("toToken").addEventListener("change", () => {
    state.toTokenKey = $("toToken").value;
    clearSelectedQuote();
  });
  $("amount").addEventListener("input", () => {
    state.amount = $("amount").value;
    clearSelectedQuote();
  });
  $("btnFlip").addEventListener("click", () => {
    const fromChainId = state.fromChainId;
    const fromTokenKey = state.fromTokenKey;
    state.fromChainId = state.toChainId;
    state.toChainId = fromChainId;
    state.fromTokenKey = state.toTokenKey;
    state.toTokenKey = fromTokenKey;
    renderSelectors();
    clearSelectedQuote();
  });
  $("btnQuote").addEventListener("click", () => { fetchQuotes(); });
  $("btnConnect").addEventListener("click", () => { connectWallet().catch((error) => setStatus(error.message || "Wallet connection failed.", "bad")); });
  $("btnBridge").addEventListener("click", () => {
    executeSelected().catch((error) => setStatus(error && error.message ? error.message : "Bridge failed.", "bad"));
  });
  $("btnTrack").addEventListener("click", () => { trackManual(); });
}

function boot() {
  renderSelectors();
  fillSelect($("trackFrom"), CHAINS, "chainId", (chain) => chain.name, 1);
  fillSelect($("trackTo"), CHAINS, "chainId", (chain) => chain.name, 56);
  $("amount").value = state.amount;
  renderQuotes();
  renderRecent();
  bind();
  fetchQuotes();
  for (const item of loadRecent()) {
    if (item.state !== "completed" && item.state !== "failed/refunded") pollEntry(item);
  }
}

boot();
