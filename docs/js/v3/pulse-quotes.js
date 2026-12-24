/* Read-only Home quotes. The snapshot is an index, never a source of prices or
   executable liquidity. Each invocation uses one RPC, one recent block number
   and no wallet, polling, caching or retries. No transfer-tax or gas modeling. */
import { MIN_SQRT_RATIO, MAX_SQRT_RATIO, Q96 } from "./math.js";

const ABI = [
  "function factory() view returns (address)",
  "function WETH9() view returns (address)",
  "function getPool(address,address,uint24) view returns (address)",
  "function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)",
  "function liquidity() view returns (uint128)",
  "function quoteExactInput(bytes,uint256) returns (uint256,uint160[],uint32[],uint256)"
];
const MAX_ROUTES = 8;
const PPM = 1000000n;
const MAX_INPUT = (1n << 255n) - 1n;
const BATCH = 8;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

// JSON-RPC batching keeps fetch abortable and avoids requiring Multicall3.
async function batch(url, requests, signal) {
  signal.throwIfAborted();
  const body = requests.map(([method, params], id) => ({ jsonrpc: "2.0", id, method, params }));
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal, cache: "no-store"
  });
  check(response.ok, `Quote RPC HTTP ${response.status}`);
  const replies = await response.json();
  check(Array.isArray(replies) && replies.length === body.length, "Incomplete quote RPC batch");
  const byId = new Map(replies.map(reply => [reply.id, reply]));
  return body.map(({ id }) => {
    const reply = byId.get(id);
    check(reply && (reply.error || reply.result != null), "Missing quote RPC result");
    return reply;
  });
}

function fresh(head) {
  const age = Date.now() / 1000 - Number(head.timestamp);
  check(age >= -30 && age <= 90, "Stale quote block or incorrect clock");
}

async function connect(chain, signal, url) {
  check(new URL(url).protocol === "https:", "Invalid quote RPC");
  const [network, latest] = await batch(url, [
    ["eth_chainId", []], ["eth_getBlockByNumber", ["latest", false]]
  ], signal);
  check(Number(network.result) === chain.chainId, "Wrong quote RPC network");
  const head = latest.result;
  const block = Number(head?.number);
  check(Number.isSafeInteger(block) && block > 0, "Missing quote block");
  fresh(head);
  const abi = new window.ethers.Interface(ABI);
  async function read(calls, blockTag = head.number) {
    const results = [];
    // At most two concurrent batches, even for a many-route radar.
    for (let i = 0; i < calls.length; i += BATCH) {
      const chunk = calls.slice(i, i + BATCH);
      const requests = chunk.map(([to, name, args]) => [
        "eth_call", [{ to, data: abi.encodeFunctionData(name, args) }, blockTag]
      ]);
      let replies = await batch(url, requests, signal);
      // Public nodes sometimes drop a burst. One retry, then fail closed.
      if (replies.some(({ error }, index) => error && !(chunk[index][1] === "quoteExactInput" && /revert/i.test(error.message)))) {
        replies = await batch(url, requests, signal);
      }
      results.push(...replies.map(({ error, result }, index) => {
        const name = chunk[index][1];
        // A reverting trade disqualifies that sample, not the other routes.
        if (name === "quoteExactInput" && error && /revert/i.test(error.message)) return null;
        check(!error, `Quote RPC failed: ${name}${error?.message ? " · " + error.message : ""}`);
        return abi.decodeFunctionResult(name, result);
      }));
    }
    return results;
  }
  return { read, block, head };
}

function address(value) {
  const { getAddress, ZeroAddress } = window.ethers;
  const addr = getAddress(value);
  check(addr !== ZeroAddress, "Zero address");
  return addr.toLowerCase();
}

// Build every simple path of length one or two, including parallel fee tiers.
function routesFor(pools, tokenIn, tokenOut) {
  const start = address(tokenIn.address), end = address(tokenOut.address);
  check(start !== end, "Choose different tokens");
  const edges = new Map(), seen = new Set();
  for (const pool of pools) {
    if (!(BigInt(pool.liquidity) > 0n)) continue;
    const id = address(pool.address);
    if (seen.has(id)) continue;
    seen.add(id);
    const a = address(pool.token0.address), b = address(pool.token1.address);
    check(a < b && Number.isInteger(pool.fee) && pool.fee > 0 && pool.fee < 1e6, "Invalid indexed pool");
    for (const [from, to] of [[a, b], [b, a]]) {
      if (!edges.has(from)) edges.set(from, []);
      edges.get(from).push({ pool, from, to, zeroForOne: from === a });
    }
  }
  const routes = [];
  for (const first of edges.get(start) || []) {
    if (first.to === end) routes.push([first]);
    else for (const second of edges.get(first.to) || []) {
      if (second.to === end) routes.push([first, second]);
      check(routes.length <= MAX_ROUTES, "Too many indexed routes");
    }
  }
  check(routes.length <= MAX_ROUTES, "Too many indexed routes");
  check(routes.length, "No active indexed route");
  return routes;
}

async function prepare({ chain, deployment, pools, tokenIn, tokenOut }, signal, url) {
  const contracts = deployment?.contracts;
  check(contracts && deployment.chainId === chain.chainId && deployment.status !== "pre-deploy" &&
    address(contracts.WETH9) === address(chain.wrapped.address), "Wrong or incomplete deployment");
  const factory = address(contracts.UniswapV3Factory), quoter = address(contracts.QuoterV2);
  const routes = routesFor(pools, tokenIn, tokenOut);
  const used = [...new Set(routes.flat().map(hop => hop.pool))];
  const rpc = await connect(chain, signal, url);
  const [[boundFactory], [wrapped], ...states] = await rpc.read([
    [quoter, "factory"], [quoter, "WETH9"],
    ...used.flatMap(pool => [
      [factory, "getPool", [pool.token0.address, pool.token1.address, pool.fee]],
      [pool.address, "slot0"], [pool.address, "liquidity"]
    ])
  ]);
  check(address(boundFactory) === factory && address(wrapped) === address(chain.wrapped.address),
    "Wrong QuoterV2 deployment");
  const live = new Map();
  used.forEach((pool, i) => {
    const [[registered], [sqrt], [liquidity]] = states.slice(3 * i, 3 * i + 3);
    check(address(registered) === address(pool.address), "Indexed pool does not match factory");
    if (liquidity && sqrt >= MIN_SQRT_RATIO && sqrt < MAX_SQRT_RATIO) live.set(pool, { sqrt, liquidity });
  });
  const active = routes.filter(route => route.every(hop => live.has(hop.pool)))
    .map(route => route.map(hop => ({ ...hop, ...live.get(hop.pool) })));
  check(active.length, "No live route with liquidity");
  return { ...rpc, quoter, active };
}

// Mid price after fees, in raw token units. For depth probes only, compose
// constant-liquidity virtual reserves in input units: inverse depths add.
function describe(hops) {
  let num = 1n, den = 1n, depth = 0n;
  let path = hops[0].from;
  for (const { pool, zeroForOne, sqrt, liquidity, to } of hops) {
    path += window.ethers.solidityPacked(["uint24", "address"], [pool.fee, to]).slice(2);
    num *= PPM - BigInt(pool.fee);
    den *= PPM;
    const [p, q] = zeroForOne ? [sqrt, Q96] : [Q96, sqrt];
    const reserve = liquidity * q * den / (p * num);
    depth = depth ? depth * reserve / (depth + reserve) : reserve;
    num *= p * p;
    den *= q * q;
  }
  return { hops, path, num, den, depth };
}

async function simulate(rpc, samples) {
  const replies = await rpc.read(samples.map(({ route, amount }) =>
    [rpc.quoter, "quoteExactInput", [route.path, amount]]));
  const fills = [];
  replies.forEach((reply, i) => {
    if (!reply) return;
    const [out, after] = reply;
    const { route, amount } = samples[i];
    // QuoterV2 does NOT report unspent input. V3 swap can terminate early
    // only at its price limit. Reject even exact hits, on *every* hop.
    if (!out || after.length !== route.hops.length || route.hops.some(({ zeroForOne, sqrt }, j) =>
      zeroForOne ? after[j] <= MIN_SQRT_RATIO + 1n || after[j] >= sqrt
        : after[j] >= MAX_SQRT_RATIO - 1n || after[j] <= sqrt)) return;
    const ideal = amount * route.num;
    const loss = ideal - out * route.den;
    if (loss < 0n) return;
    fills.push({ route, amount, out, loss, ideal });
  });
  return fills;
}

/** Exact input, highest raw output first. Same-output ties prefer fewer hops.
 * Impact is the percent shortfall from this route's fee-adjusted slot0 mid. */
export async function quote(options) {
  const { amount, tokenIn, tokenOut } = options;
  check(typeof amount === "string" && /^(?:\d+\.?\d*|\.\d+)$/.test(amount), "Invalid decimal amount");
  const input = window.ethers.parseUnits(amount, tokenIn.decimals);
  check(input > 0n && input <= MAX_INPUT, "Invalid input amount");
  return run(options, async rpc => {
    const fills = await simulate(rpc, rpc.active.map(hops => ({ route: describe(hops), amount: input })));
    check(fills.length, "No complete quote for this amount");
    fills.sort((a, b) => a.out === b.out ? a.route.hops.length - b.route.hops.length : a.out > b.out ? -1 : 1);
    const [best, ...alternatives] = fills.map(({ route, out, loss, ideal }) => ({
      amountOut: window.ethers.formatUnits(out, tokenOut.decimals),
      impactPct: Number(loss * 10000000000n / ideal) / 1e8,
      fees: route.hops.map(hop => hop.pool.fee),
      path: [tokenIn.symbol, ...route.hops.map(hop => hop.pool[hop.zeroForOne ? "token1" : "token0"].symbol)],
      block: rpc.block
    }));
    return { ...best, alternatives };
  });
}

/** Highest tested complete input per impact ceiling, NOT an interpolated
 * maximum. Probe both ways independently of the amount field. Tick crossings
 * may move the true boundary far from the virtual-reserve sampling grid.
 * Each route is measured against its own mid; no splitting across routes. */
export async function radar(options) {
  return run(options, async rpc => {
    const { tokenIn, tokenOut } = options;
    const samples = [];
    for (const forward of rpc.active) {
      const reverse = forward.slice().reverse().map(hop =>
        ({ ...hop, from: hop.to, to: hop.from, zeroForOne: !hop.zeroForOne }));
      for (const hops of [forward, reverse]) {
        const route = describe(hops);
        const sizes = new Set([1n, 5n, 10n, 25n, 50n, 75n, 100n, 150n, 200n, 400n]
          .map(bps => route.depth * bps / 10000n));
        for (const amount of sizes) {
          if (amount > 0n && amount <= MAX_INPUT) samples.push({ route, amount });
        }
      }
    }
    // Depth probes can outlive a public node's state for one block. Sample latest
    // instead of holding the preparation block until the scan finishes.
    const pinned = rpc.read;
    rpc.read = calls => pinned(calls, "latest");
    const fills = await simulate(rpc, samples);
    // Virtual depth can stop well below a fill the pool can still complete.
    // Search upward from the largest full fill until impact passes 2% or a quote fails.
    const routes = [...new Set(samples.map(sample => sample.route))];
    for (let step = 0; step < 6; step++) {
      const next = [];
      for (const route of routes) {
        const filled = fills.filter(fill => fill.route === route);
        if (!filled.length) continue;
        const bestFill = filled.reduce((best, fill) => fill.amount > best.amount ? fill : best);
        if (bestFill.loss * 10000n > bestFill.ideal * 200n) continue;
        const failed = samples.filter(sample => sample.route === route && sample.amount > bestFill.amount
          && !filled.some(fill => fill.amount === sample.amount)).map(sample => sample.amount);
        let amount;
        if (failed.length) {
          const hi = failed.reduce((low, value) => value < low ? value : low);
          amount = (bestFill.amount + hi) / 2n;
          if (amount <= bestFill.amount || amount >= hi) continue;
        } else {
          amount = bestFill.amount * 2n;
          if (amount <= bestFill.amount || amount > MAX_INPUT) continue;
        }
        if (samples.some(sample => sample.route === route && sample.amount === amount)) continue;
        const sample = { route, amount };
        samples.push(sample);
        next.push(sample);
      }
      if (!next.length) break;
      fills.push(...await simulate(rpc, next));
    }
    return [[tokenIn, tokenOut], [tokenOut, tokenIn]].map(([from, to]) => {
      const side = fills.filter(fill => fill.route.hops[0].from === address(from.address));
      const levels = [10, 50, 100, 200].map(bps => {
        let max = 0n;
        for (const { loss, ideal, amount } of side) {
          if (loss * 10000n <= ideal * BigInt(bps) && amount > max) max = amount;
        }
        return { pct: bps / 100, amount: max ? window.ethers.formatUnits(max, from.decimals) : null };
      });
      return { symbolIn: from.symbol, symbolOut: to.symbol, levels };
    });
  });
}

async function run(options, work) {
  const timeout = AbortSignal.timeout(options.timeoutMs || 90000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  signal.throwIfAborted();
  let last;
  for (const url of options.chain.rpcUrls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const rpc = await prepare(options, signal, url);
        const result = await work(rpc);
        signal.throwIfAborted();
        if (!options.allowAgedHead) fresh(rpc.head);
        return result;
      } catch (error) {
        // A stale head is specific to one public node. Try the next RPC.
        // A wrong clock fails the same way on every node and still ends here.
        if (signal.aborted || /Wrong|Invalid|deployment|route|amount|liquidity|complete quote|indexed|decoded|different tokens/i.test(error.message || "")) throw error;
        last = error;
        // A slow scan can outlive a public node's state for that block. Start over once.
        if (!/missing trie|header not found|unknown block/i.test(error.message || "")) break;
      }
    }
  }
  throw last || new Error("Quote RPC unavailable");
}
