// Independent recount of Swap logs at one block.
//
// This file does not read checkpoint.json and does not import the stable-side
// arithmetic. It confirms logs with the same two-endpoint reader, then applies
// the stablecoin rule itself. Pass the indexer JSON to compare counts and USD.

import { Interface, formatUnits, getAddress, id as topicId } from "ethers";
import { readFileSync } from "node:fs";
import { FACTORY, FACTORY_DEPLOY_BLOCK, confirmedHeader, windowStartBlock, getLogs, rpc } from "./index.mjs";
import { CHAIN_ID, STABLE_ANCHOR, NETWORK_STABLES } from "./network.mjs";

const USDT = "0x55d398326f99059ff775485246999027b3197955";
const ETH = "0x2170ed0880ac9a755fd29b2688956bd959f933f8";
const ETH_USDT_POOL = "0x60fd05b76425779c134ef7e2a9a8695d957a102e";
const STABLES = new Set(STABLE_ANCHOR ? NETWORK_STABLES.map(a => a.toLowerCase()) : [
  "0x55d398326f99059ff775485246999027b3197955",
  "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
  "0xe9e7cea3dedca5984780bafc599bd69add087d56",
  "0xc5f0f7b66764f6ec8c8dff7ba683102295e16409",
  "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d",
  "0x1af3f329e8be154074d8769d1ffa4ee058b1dbc3"
]);
const WINDOW_24H = 86400;
const WINDOW_7D = 604800;

const factoryIface = new Interface([
  "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)"
]);
const poolIface = new Interface([
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)"
]);
const erc20Iface = new Interface(["function decimals() view returns (uint8)"]);
const TOPIC_POOL = topicId("PoolCreated(address,address,uint24,int24,address)");
const TOPIC_SWAP = topicId("Swap(address,address,int256,int256,uint160,uint128,int24)");

const lc = (value) => String(value).toLowerCase();

function spot(sqrtPriceX96, d0, d1) {
  const s = Number(sqrtPriceX96) / 2 ** 96;
  return s * s * 10 ** (d0 - d1);
}

// Same usability rule as the indexer, written out here so a shared helper cannot hide a mismatch.
function ethPriceUsable(pool) {
  if (!pool || lc(pool.address) !== ETH_USDT_POOL) return null;
  const t0 = lc(pool.token0);
  const t1 = lc(pool.token1);
  if (!((t0 === ETH && t1 === USDT) || (t0 === USDT && t1 === ETH))) return null;
  if (pool.liquidity <= 0n || pool.sqrtPriceX96 <= 0n) return null;
  const raw = spot(pool.sqrtPriceX96, pool.decimals0, pool.decimals1);
  const usd = t0 === ETH ? raw : 1 / raw;
  if (!Number.isFinite(usd) || usd <= 0) return null;
  return usd;
}

function to1e18(amount, decimals) {
  if (decimals === 18) return amount;
  if (decimals < 18) return amount * 10n ** BigInt(18 - decimals);
  return amount / 10n ** BigInt(decimals - 18);
}

// Count the stablecoin side once. Two stables: the input only. No stable: ETH leg or unpriced.
function classify(amount0, amount1, pool, ethPrice) {
  if ((amount0 === 0n && amount1 === 0n) || (amount0 !== 0n && amount1 !== 0n && (amount0 > 0n) === (amount1 > 0n))) {
    throw new Error("Bad swap shape");
  }
  const s0 = STABLES.has(lc(pool.token0));
  const s1 = STABLES.has(lc(pool.token1));
  const in0 = amount0 > 0n ? amount0 : 0n;
  const in1 = amount1 > 0n ? amount1 : 0n;
  const fee0 = in0 * BigInt(pool.fee) / 1000000n;
  const fee1 = in1 * BigInt(pool.fee) / 1000000n;
  if (s0 || s1) {
    let base = 0n;
    let decimals = 18;
    if (s0 && s1) {
      if (amount0 > 0n) { base = amount0; decimals = pool.decimals0; }
      else if (amount1 > 0n) { base = amount1; decimals = pool.decimals1; }
      else if (amount0 < 0n) { base = -amount0; decimals = pool.decimals0; }
      else { base = amount1 < 0n ? -amount1 : 0n; decimals = pool.decimals1; }
    } else if (s0) {
      base = amount0 < 0n ? -amount0 : amount0;
      decimals = pool.decimals0;
    } else {
      base = amount1 < 0n ? -amount1 : amount1;
      decimals = pool.decimals1;
    }
    if (base === 0n) return { volume1e18: 0n, fee1e18: null, ethUsd: 0, unpriced: true, in0, in1, fee0, fee1 };
    const volume1e18 = to1e18(base, decimals);
    return { volume1e18, fee1e18: volume1e18 * BigInt(pool.fee) / 1000000n, ethUsd: 0, unpriced: false, in0, in1, fee0, fee1 };
  }
  return { volume1e18: 0n, fee1e18: null, ethUsd: 0, unpriced: true, in0, in1, fee0, fee1 };
}

async function ethCall(to, data, blockTag) {
  const raw = await rpc("eth_call", [{ to, data }, blockTag]);
  return raw;
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Usage: node recount.mjs <v3-stats.json>");
  const published = JSON.parse(readFileSync(file, "utf8"));
  if (published.chainId !== CHAIN_ID || lc(published.factory) !== lc(FACTORY)) throw new Error("Wrong stats network");
  const toBlock = Number(process.env.V3_STATS_TO_BLOCK || published.window.toBlock);
  const end = await confirmedHeader(toBlock);
  if (process.env.V3_STATS_BLOCK_HASH && end.hash !== process.env.V3_STATS_BLOCK_HASH.toLowerCase()) {
    throw new Error("Block hash mismatch");
  }
  const tag = "0x" + toBlock.toString(16);
  const pools = new Map();
  const created = await getLogs({ address: FACTORY, topics: [TOPIC_POOL] }, FACTORY_DEPLOY_BLOCK, toBlock);
  for (const log of created) {
    const ev = factoryIface.parseLog(log);
    const address = getAddress(ev.args.pool);
    const token0 = getAddress(ev.args.token0);
    const token1 = getAddress(ev.args.token1);
    const [d0] = erc20Iface.decodeFunctionResult("decimals", await ethCall(token0, erc20Iface.encodeFunctionData("decimals"), tag));
    const [d1] = erc20Iface.decodeFunctionResult("decimals", await ethCall(token1, erc20Iface.encodeFunctionData("decimals"), tag));
    pools.set(lc(address), {
      address, token0, token1, fee: Number(ev.args.fee),
      createdBlock: Number(BigInt(log.blockNumber)),
      decimals0: Number(d0), decimals1: Number(d1),
      in0: 0n, in1: 0n, fee0: 0n, fee1: 0n
    });
  }
  let ethPrice = null;
  const ethPool = !STABLE_ANCHOR && pools.get(ETH_USDT_POOL);
  if (ethPool) {
    const slot0 = poolIface.decodeFunctionResult("slot0", await ethCall(ethPool.address, poolIface.encodeFunctionData("slot0"), tag));
    const [liquidity] = poolIface.decodeFunctionResult("liquidity", await ethCall(ethPool.address, poolIface.encodeFunctionData("liquidity"), tag));
    ethPrice = ethPriceUsable({
      address: ethPool.address, token0: ethPool.token0, token1: ethPool.token1,
      liquidity: BigInt(liquidity), sqrtPriceX96: BigInt(slot0[0]),
      decimals0: ethPool.decimals0, decimals1: ethPool.decimals1
    });
  }
  const fromBlock7d = await windowStartBlock(end, WINDOW_7D);
  const fromBlock = await windowStartBlock(end, WINDOW_24H);
  if (published.window.fromBlock !== fromBlock || published.window7d.fromBlock !== fromBlock7d || published.window.toBlock !== toBlock) {
    throw new Error("Window mismatch: recount " + fromBlock7d + ".." + fromBlock + ".." + toBlock
      + " vs file " + published.window7d.fromBlock + ".." + published.window.fromBlock + ".." + published.window.toBlock);
  }
  const blank = () => ({ base: 0n, feeBase: 0n, eth: 0, priced: 0, unpriced: 0, count: 0, in0: 0n, in1: 0n, fee0: 0n, fee1: 0n });
  const day = blank();
  const week = blank();
  const all = blank();
  const addresses = [...pools.values()].map((pool) => pool.address);
  const logFrom = addresses.length ? Math.min(...[...pools.values()].map((pool) => pool.createdBlock)) : FACTORY_DEPLOY_BLOCK;
  for (let i = 0; i < addresses.length; i += 25) {
    const logs = await getLogs({ address: addresses.slice(i, i + 25), topics: [TOPIC_SWAP] }, logFrom, toBlock);
    for (const log of logs) {
      const pool = pools.get(lc(log.address));
      const block = Number(BigInt(log.blockNumber));
      if (!pool || block < pool.createdBlock || block < FACTORY_DEPLOY_BLOCK) continue;
      const ev = poolIface.parseLog(log);
      const row = classify(BigInt(ev.args.amount0), BigInt(ev.args.amount1), pool, ethPrice);
      const apply = (acc) => {
        acc.count += 1;
        acc.in0 += row.in0;
        acc.in1 += row.in1;
        acc.fee0 += row.fee0;
        acc.fee1 += row.fee1;
        if (row.unpriced) acc.unpriced += 1;
        else { acc.priced += 1; acc.base += row.volume1e18; acc.feeBase += row.fee1e18; acc.eth += row.ethUsd; }
      };
      apply(all);
      if (block >= fromBlock7d) apply(week);
      if (block >= fromBlock) apply(day);
    }
  }
  const volume = (acc) => Number(formatUnits(acc.base, 18)) + acc.eth;
  const fees = (acc) => Number(formatUnits(acc.feeBase, 18));
  const result = {
    block: toBlock,
    hash: end.hash,
    pools: pools.size,
    swaps24h: day.count,
    swaps7d: week.count,
    unpriced24h: day.unpriced,
    unpriced7d: week.unpriced,
    volume24hUsd: volume(day),
    volume7dUsd: volume(week),
    fees24hUsd: fees(day),
    fees7dUsd: fees(week),
    history: {
      fromBlock: FACTORY_DEPLOY_BLOCK,
      toBlock,
      swaps: all.count,
      unpricedSwaps: all.unpriced,
      volumeUsd: volume(all),
      feesUsd: fees(all)
    }
  };
  console.log("RECOUNT", JSON.stringify(result));
  const near = (a, b) => Math.abs(a - b) <= 0.01;
  if (result.pools !== published.totals.pools) throw new Error("Pool count " + result.pools + " != " + published.totals.pools);
  if (result.swaps24h !== published.totals.swaps24h) throw new Error("24h swaps " + result.swaps24h + " != " + published.totals.swaps24h);
  if (result.swaps7d !== published.totals.swaps7d) throw new Error("7d swaps " + result.swaps7d + " != " + published.totals.swaps7d);
  if (!near(result.volume24hUsd, published.totals.volume24hUsd)) throw new Error("24h volume " + result.volume24hUsd + " != " + published.totals.volume24hUsd);
  if (!near(result.volume7dUsd, published.totals.volume7dUsd)) throw new Error("7d volume " + result.volume7dUsd + " != " + published.totals.volume7dUsd);
  if (!near(result.fees24hUsd, published.totals.fees24hUsd)) throw new Error("24h fees " + result.fees24hUsd + " != " + published.totals.fees24hUsd);
  if (!near(result.fees7dUsd, published.totals.fees7dUsd)) throw new Error("7d fees " + result.fees7dUsd + " != " + published.totals.fees7dUsd);
  const dailySwaps = published.totals.daily7d.reduce((sum, row) => sum + row.swaps, 0);
  const dailyUnpriced = published.totals.daily7d.reduce((sum, row) => sum + row.unpricedSwaps, 0);
  const dailyVolume = published.totals.daily7d.reduce((sum, row) => sum + row.volumeUsd, 0);
  const dailyFees = published.totals.daily7d.reduce((sum, row) => sum + row.feesUsd, 0);
  if (dailySwaps !== published.totals.swaps7d) throw new Error("daily7d swaps do not add up");
  if (dailyUnpriced !== result.unpriced7d) throw new Error("daily7d unpriced swaps do not add up");
  if (Math.abs(dailyVolume - published.totals.volume7dUsd) > 0.01) throw new Error("daily7d volume does not add up");
  if (Math.abs(dailyFees - published.totals.fees7dUsd) > 0.01) throw new Error("daily7d fees do not add up");
  const history = published.history;
  if (!history || history.fromBlock !== FACTORY_DEPLOY_BLOCK || history.toBlock !== toBlock) throw new Error("history window mismatch");
  if (result.history.swaps !== history.swaps) throw new Error("history swaps " + result.history.swaps + " != " + history.swaps);
  if (result.history.unpricedSwaps !== history.unpricedSwaps) throw new Error("history unpriced " + result.history.unpricedSwaps + " != " + history.unpricedSwaps);
  if (!near(result.history.volumeUsd, history.volumeUsd)) throw new Error("history volume " + result.history.volumeUsd + " != " + history.volumeUsd);
  if (!near(result.history.feesUsd, history.feesUsd)) throw new Error("history fees " + result.history.feesUsd + " != " + history.feesUsd);
  console.log("RECOUNT_OK", result.swaps7d, "swaps", result.volume7dUsd, "usd", result.fees7dUsd, "fees", "history", history.swaps, history.volumeUsd, history.feesUsd);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
