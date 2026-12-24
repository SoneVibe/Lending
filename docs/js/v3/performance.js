// Opt-in LP report. Only a public JSON-RPC provider; never a browser wallet or signer.
import { CHAINS } from "./chains.js";
import { amountsForLiquidity, getSqrtRatioAtTick } from "./math.js";
import { positionId, ledger, splitFees, rangeStart, rangeShare, gasPaid, returns } from "./performance-math.js";

const chain = CHAINS[document.body.dataset.chain];
const managerAbi = [
  "function factory() view returns (address)",
  "function WETH9() view returns (address)",
  "function ownerOf(uint256) view returns (address)",
  "function positions(uint256) view returns (uint96,address,address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint128 liquidity,uint256,uint256,uint128 tokensOwed0,uint128 tokensOwed1)",
  "function collect((uint256,address,uint128,uint128)) returns (uint256,uint256)",
  "event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)",
  "event IncreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)",
  "event DecreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)",
  "event Collect(uint256 indexed tokenId,address recipient,uint256 amount0,uint256 amount1)"
];
const factoryAbi = [
  "function getPool(address,address,uint24) view returns (address)"
];
const poolAbi = [
  "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)",
  "function snapshotCumulativesInside(int24,int24) view returns (int56,uint160,uint32 secondsInside)"
];
const tokenAbi = ["function symbol() view returns (string)", "function decimals() view returns (uint8)"];
const max128 = (1n << 128n) - 1n;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const short = a => a.slice(0, 6) + "…" + a.slice(-4);
const units = (n, decimals) => Number(n) / 10 ** decimals;
const optional = promise => promise.catch(() => null);
const money = n => n == null || !Number.isFinite(n) ? "—" : (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 4 });
const amount = (n, decimals, symbol) => n == null ? "—" : `${units(n, decimals).toLocaleString("en-US", { maximumFractionDigits: 8 })} ${symbol}`;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function row(list, label, value) {
  const item = el("div", "", "v3-perf-row");
  item.append(el("span", label), el("strong", value));
  list.append(item);
}

async function json(path) {
  const response = await fetch(path, { cache: "no-cache", signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("Could not load " + path);
  return response.json();
}

async function logs(provider, filter, from, to, deadline, budget) {
  if (Date.now() > deadline || ++budget.calls > 160) throw new Error("Position history scan timed out");
  try {
    return await provider.getLogs({ ...filter, fromBlock: from, toBlock: to });
  } catch (error) {
    if (to - from < 1500) throw error;
    const mid = from + Math.floor((to - from) / 2);
    const left = await logs(provider, filter, from, mid, deadline, budget);
    const right = await logs(provider, filter, mid + 1, to, deadline, budget);
    return left.concat(right);
  }
}

async function history(provider, npm, tokenId, fromBlock, toBlock) {
  const topic = ethers.zeroPadValue(ethers.toBeHex(tokenId), 32);
  const names = [
    ["Transfer", [ethers.id("Transfer(address,address,uint256)"), null, null, topic]],
    ["IncreaseLiquidity", [ethers.id("IncreaseLiquidity(uint256,uint128,uint256,uint256)"), topic]],
    ["DecreaseLiquidity", [ethers.id("DecreaseLiquidity(uint256,uint128,uint256,uint256)"), topic]],
    ["Collect", [ethers.id("Collect(uint256,address,uint256,uint256)"), topic]]
  ];
  const deadline = Date.now() + 40000;
  const budget = { calls: 0 };
  const events = [];
  for (const [name, topics] of names) {
    const found = await logs(provider, { address: npm, topics }, fromBlock, toBlock, deadline, budget);
    for (const log of found) {
      const parsed = new ethers.Interface(managerAbi).parseLog(log);
      if (parsed.name !== name) throw new Error("Unexpected position event");
      events.push({
        name: parsed.name,
        args: parsed.args,
        blockNumber: log.blockNumber,
        index: log.index,
        transactionHash: log.transactionHash
      });
    }
  }
  events.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
  return events;
}

function priceOf(snapshot, address) {
  const prices = snapshot?.prices || {};
  const key = Object.keys(prices).find(item => same(item, address));
  const usd = key ? prices[key]?.usd : null;
  return Number.isFinite(usd) && usd >= 0 ? usd : null;
}

function valueUsd(snapshot, token0, amount0, token1, amount1, decimals0, decimals1) {
  const p0 = priceOf(snapshot, token0), p1 = priceOf(snapshot, token1);
  if (p0 == null || p1 == null || amount0 == null || amount1 == null) return null;
  return units(amount0, decimals0) * p0 + units(amount1, decimals1) * p1;
}

async function report(tokenId) {
  if (!chain || !window.ethers) throw new Error("Network scripts are not ready.");
  const deployment = await json(chain.manifest);
  if (deployment.chainId !== chain.chainId || deployment.status === "pre-deploy" ||
      !same(deployment.contracts?.WETH9 || "", chain.wrapped.address)) {
    throw new Error("Deployment does not match this network.");
  }
  const provider = new ethers.JsonRpcProvider(chain.rpcUrls[0], chain.chainId, { staticNetwork: true });
  const network = await provider.getNetwork();
  if (Number(network.chainId) !== chain.chainId) throw new Error("Wrong RPC chain.");
  const head = await provider.getBlock("latest");
  if (!head || Date.now() / 1000 - head.timestamp > 120) throw new Error("Latest block is stale.");
  const npmAddress = deployment.contracts.NonfungiblePositionManager;
  const factoryAddress = deployment.contracts.UniswapV3Factory;
  const npm = new ethers.Contract(npmAddress, managerAbi, provider);
  const [boundFactory, wrapped, owner, position] = await Promise.all([
    npm.factory(), npm.WETH9(), npm.ownerOf(tokenId), npm.positions(tokenId)
  ]);
  if (!same(boundFactory, factoryAddress) || !same(wrapped, chain.wrapped.address)) {
    throw new Error("Position manager does not match this deployment.");
  }
  const token0 = position.token0, token1 = position.token1, fee = Number(position.fee);
  const factory = new ethers.Contract(factoryAddress, factoryAbi, provider);
  const poolAddress = await factory.getPool(token0, token1, fee);
  if (!poolAddress || poolAddress === ethers.ZeroAddress) throw new Error("Factory has no pool for this position.");
  const pool = new ethers.Contract(poolAddress, poolAbi, provider);
  const [slot, meta0, meta1, snapshot] = await Promise.all([
    pool.slot0(),
    Promise.all([new ethers.Contract(token0, tokenAbi, provider).symbol(), new ethers.Contract(token0, tokenAbi, provider).decimals()]),
    Promise.all([new ethers.Contract(token1, tokenAbi, provider).symbol(), new ethers.Contract(token1, tokenAbi, provider).decimals()]),
    optional(json(chain.stats))
  ]);
  const statsOk = snapshot?.chainId === chain.chainId && same(snapshot.factory || "", factoryAddress);
  const prices = statsOk ? snapshot : null;
  const decimals0 = Number(meta0[1]), decimals1 = Number(meta1[1]);
  const symbol0 = String(meta0[0]).slice(0, 24), symbol1 = String(meta1[0]).slice(0, 24);
  const liquidity = BigInt(position.liquidity);
  const sqrt = BigInt(slot.sqrtPriceX96);
  const amounts = liquidity === 0n ? [0n, 0n] : amountsForLiquidity(
    sqrt, getSqrtRatioAtTick(Number(position.tickLower)), getSqrtRatioAtTick(Number(position.tickUpper)), liquidity
  );
  const tick = Number(slot.tick);
  const inRange = tick >= Number(position.tickLower) && tick < Number(position.tickUpper);
  let claimable = null;
  try {
    const data = npm.interface.encodeFunctionData("collect", [[tokenId, owner, max128, max128]]);
    const raw = await provider.call({ to: npmAddress, from: owner, data, blockTag: head.number });
    const decoded = npm.interface.decodeFunctionResult("collect", raw);
    claimable = [decoded[0], decoded[1]];
  } catch { claimable = null; }

  const deployBlock = Number(prices?.discovery?.deployBlock);
  let book = { reason: "Snapshot deployment block unavailable" };
  let events = [];
  if (Number.isSafeInteger(deployBlock) && deployBlock > 0 && deployBlock <= head.number) {
    try {
      events = await history(provider, npmAddress, tokenId, deployBlock, head.number);
      book = ledger(events, owner, liquidity);
    } catch (error) {
      book = { reason: error.message || "Position history unavailable" };
    }
  }
  const stored = [BigInt(position.tokensOwed0), BigInt(position.tokensOwed1)];
  const fees = book.reason ? { collected: null, unclaimed: claimable } : splitFees(book, stored, claimable);

  let gas = null;
  if (!book.reason) {
    const hashes = [...new Set(events.map(event => event.transactionHash))];
    if (hashes.length <= 40) {
      const receipts = await Promise.all(hashes.map(hash => optional(provider.getTransactionReceipt(hash))));
      gas = gasPaid(receipts.map(receipt => receipt && ({
        from: receipt.from,
        gasUsed: receipt.gasUsed,
        effectiveGasPrice: receipt.effectiveGasPrice,
        l1Fee: receipt.l1Fee
      })), owner);
    }
  }

  let inRangePct = null;
  const start = book.reason ? null : rangeStart(events, liquidity, events[0]?.blockNumber);
  if (start != null && liquidity > 0n) {
    try {
      const [before, after, startBlock] = await Promise.all([
        pool.snapshotCumulativesInside(position.tickLower, position.tickUpper, { blockTag: start }),
        pool.snapshotCumulativesInside(position.tickLower, position.tickUpper, { blockTag: head.number }),
        provider.getBlock(start)
      ]);
      if (startBlock) inRangePct = rangeShare(before.secondsInside, after.secondsInside, head.timestamp - startBlock.timestamp);
    } catch { inRangePct = null; }
  }

  const currentUsd = valueUsd(prices, token0, amounts[0], token1, amounts[1], decimals0, decimals1);
  const basisUsd = book.invested ? valueUsd(prices, token0, book.invested[0], token1, book.invested[1], decimals0, decimals1) : null;
  const paidTokens = fees.collected;
  const feeUsd = paidTokens && claimable
    ? valueUsd(prices, token0, paidTokens[0] + claimable[0], token1, paidTokens[1] + claimable[1], decimals0, decimals1)
    : null;
  const nativeUsd = priceOf(prices, chain.wrapped.address);
  const gasUsd = gas != null && nativeUsd != null ? units(gas, 18) * nativeUsd : null;
  const outcome = returns(
    currentUsd,
    feeUsd,
    basisUsd,
    gasUsd,
    basisUsd
  );
  return {
    owner, token0, token1, fee, symbol0, symbol1, decimals0, decimals1,
    amounts, claimable, inRange, book, fees, gas, gasUsd, currentUsd, basisUsd, feeUsd,
    outcome, inRangePct, block: head.number, snapshotAt: prices?.updatedAt || null,
    native: chain.native.symbol
  };
}

function render(root, data) {
  root.replaceChildren();
  const card = el("div", "", "glass-panel v3-perf");
  card.append(el("h3", `Position #${data.id}`, "v3-section-title"));
  card.append(el("p", `${data.symbol0} / ${data.symbol1} · ${data.fee / 10000}% · owner ${short(data.owner)} · block ${data.block}`, "v3-note"));
  const list = el("div", "", "v3-perf-grid");
  row(list, "Current tokens", `${amount(data.amounts[0], data.decimals0, data.symbol0)} + ${amount(data.amounts[1], data.decimals1, data.symbol1)}`);
  row(list, "Current value", money(data.currentUsd));
  row(list, "Range now", data.inRange ? "In range" : "Out of range");
  row(list, "Time in range", data.inRangePct == null ? "Unavailable" : data.inRangePct.toFixed(1) + "% of this stint");
  if (data.book.reason) {
    row(list, "Cost basis", data.book.reason);
  } else {
    row(list, "Deposited", `${amount(data.book.invested[0], data.decimals0, data.symbol0)} + ${amount(data.book.invested[1], data.decimals1, data.symbol1)}`);
    row(list, "Deposited value now", money(data.basisUsd));
    row(list, "Withdrawn principal", `${amount(data.book.removed[0], data.decimals0, data.symbol0)} + ${amount(data.book.removed[1], data.decimals1, data.symbol1)}`);
  }
  row(list, "Collected fees", data.fees.collected
    ? `${amount(data.fees.collected[0], data.decimals0, data.symbol0)} + ${amount(data.fees.collected[1], data.decimals1, data.symbol1)}`
    : "Unavailable");
  row(list, "Unclaimed fees", data.claimable
    ? `${amount(data.claimable[0], data.decimals0, data.symbol0)} + ${amount(data.claimable[1], data.decimals1, data.symbol1)}`
    : "Unavailable");
  row(list, "Fees at snapshot prices", money(data.feeUsd));
  row(list, "Gas paid by owner", data.gas == null ? "Unavailable" : `${units(data.gas, 18).toLocaleString("en-US", { maximumFractionDigits: 8 })} ${data.native}`);
  row(list, "Net vs deposited tokens", data.outcome.net == null ? "Unavailable" : money(data.outcome.net));
  row(list, "Vs holding those tokens", data.outcome.vsHold == null ? "Unavailable" : money(data.outcome.vsHold));
  card.append(list);
  card.append(el("p", "USD figures use the latest stats snapshot prices, not the prices when tokens were deposited. Holding comparison values the deposited tokens at those same current prices. Gas is counted only when every position transaction was sent by the current owner. Fees are variable, not guaranteed. This is not tax advice.", "v3-note"));
  if (data.snapshotAt) card.append(el("p", "Snapshot " + new Date(data.snapshotAt * 1000).toUTCString(), "v3-note"));
  root.append(card);
}

function mount() {
  const host = document.getElementById("lpPerformance");
  if (!host || !chain) return;
  host.replaceChildren();
  const panel = el("div", "", "glass-panel");
  panel.append(el("h3", "LP performance", "v3-section-title"));
  panel.append(el("p", "Read one position NFT without connecting a wallet. The report needs an uninterrupted mint history. Transferred positions stay unmarked rather than guessed.", "v3-note"));
  const form = el("form", "", "v3-perf-form");
  const input = el("input");
  input.id = "lpTokenId";
  input.inputMode = "numeric";
  input.autocomplete = "off";
  input.placeholder = "Position token ID";
  input.setAttribute("aria-label", "Position token ID");
  const button = el("button", "Analyze position", "btn-ghost");
  button.type = "submit";
  form.append(input, button);
  const status = el("p", "", "v3-note");
  status.id = "lpPerformanceStatus";
  status.setAttribute("role", "status");
  const result = el("div");
  result.id = "lpPerformanceResult";
  panel.append(form, status, result);
  host.append(panel);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const id = positionId(input.value.trim());
    result.replaceChildren();
    if (id == null) {
      status.textContent = "Enter a positive position token ID.";
      return;
    }
    button.disabled = true;
    status.textContent = "Reading position history…";
    try {
      const data = await report(id);
      data.id = id.toString();
      render(result, data);
      status.textContent = "";
    } catch (error) {
      status.textContent = error.shortMessage || error.message || "Performance unavailable.";
    } finally {
      button.disabled = false;
    }
  });
  const preset = new URLSearchParams(location.search).get("position");
  if (positionId(preset || "")) {
    input.value = preset;
    form.requestSubmit();
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
else mount();
