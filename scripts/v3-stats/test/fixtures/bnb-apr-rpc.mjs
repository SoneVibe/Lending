// Preloaded only into the BNB feeApr integration test. No network calls.
import { Interface, zeroPadValue, toBeHex, getAddress } from "ethers";

const FACTORY = getAddress("0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0");
const DEPLOY = 137120115;
const USDT = getAddress("0x55d398326f99059fF775485246999027B3197955");
const WBNB = getAddress("0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c");
const SONEVIBE = getAddress("0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99");
const WBNB_POOL = getAddress("0x4d6D27e419181d384BB56D884E917eda1E5aCD6E");
const LAUNCH_POOL = getAddress("0x8fEB23344eB8e82fB8aA5119eA2fAc1c30dEc1E8");
const WBNB_FEED = getAddress("0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE");
const ETH_FEED = getAddress("0x9ef1B8c0E4F7dc8bF5719Ea496883DC6401d5b2e");
const BTC_FEED = getAddress("0x264990fbd0A4796A3E3d8E37C4d5F87a3aCa5Ebf");
const SNAPSHOT_TS = 1_800_000_000;
const HEAD = DEPLOY + 40;
const TO_BLOCK = DEPLOY + 30;

const hash = (n) => zeroPadValue(toBeHex(n), 32);
const lc = (value) => String(value).toLowerCase();
const sqrtPriceX96 = (token1PerToken0) => BigInt(Math.round(Math.sqrt(token1PerToken0) * 2 ** 96));

const iface = new Interface([
  "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "function getPool(address,address,uint24) view returns (address)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function balanceOf(address) view returns (uint256)",
  "function liquidity() view returns (uint128)",
  "function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function description() view returns (string)"
]);

function event(address, block, logIndex, name, args) {
  return {
    address,
    blockNumber: toBeHex(block),
    blockHash: hash(block),
    transactionHash: hash(block + 1000 + logIndex),
    logIndex: toBeHex(logIndex),
    ...iface.encodeEventLog(iface.getEvent(name), args)
  };
}

const wbnbSqrt = sqrtPriceX96(1 / 400); // WBNB per USDT when 1 WBNB = 400 USDT
const launchSqrt = sqrtPriceX96(1000); // 1000 SONEVIBE per USDT
const logs = [
  event(FACTORY, DEPLOY + 1, 0, "PoolCreated", [USDT, WBNB, 500, 10, WBNB_POOL]),
  event(FACTORY, DEPLOY + 2, 0, "PoolCreated", [USDT, SONEVIBE, 500, 10, LAUNCH_POOL]),
  event(WBNB_POOL, DEPLOY + 3, 0, "Swap", [WBNB_POOL, WBNB_POOL, 1000n * 10n ** 18n, -(2n * 10n ** 18n), wbnbSqrt, 10n ** 18n, 0]),
  event(LAUNCH_POOL, DEPLOY + 4, 0, "Swap", [LAUNCH_POOL, LAUNCH_POOL, 20n * 10n ** 18n, -(20000n * 10n ** 18n), launchSqrt, 10n ** 18n, 0])
];

const tokens = {
  [lc(USDT)]: { decimals: 18, symbol: "USDT" },
  [lc(WBNB)]: { decimals: 18, symbol: "WBNB" },
  [lc(SONEVIBE)]: { decimals: 18, symbol: "SONEVIBE" }
};
const pools = {
  [lc(WBNB_POOL)]: {
    token0: USDT, token1: WBNB, fee: 500, sqrt: wbnbSqrt,
    bal0: 200n * 10n ** 18n, bal1: 5n * 10n ** 17n
  },
  [lc(LAUNCH_POOL)]: {
    token0: USDT, token1: SONEVIBE, fee: 500, sqrt: launchSqrt,
    bal0: 10n * 10n ** 18n, bal1: 100000n * 10n ** 18n
  }
};
const feeds = {
  [lc(WBNB_FEED)]: { pair: "BNB / USD", answer: 40000000000n },
  [lc(ETH_FEED)]: { pair: "ETH / USD", answer: 200000000000n },
  [lc(BTC_FEED)]: { pair: "BTC / USD", answer: 4000000000000n }
};

function topicMatch(filterTopics, logTopics) {
  if (!filterTopics || !filterTopics.length) return true;
  return filterTopics.every((topic, i) => {
    if (topic == null) return true;
    const want = [topic].flat().map(lc);
    return want.includes(lc(logTopics[i]));
  });
}

function handle(method, params) {
  if (method === "eth_chainId") return "0x38";
  if (method === "eth_blockNumber") return toBeHex(HEAD);
  if (method === "eth_getBlockByNumber") {
    const n = Number(BigInt(params[0]));
    return { hash: hash(n), timestamp: toBeHex(SNAPSHOT_TS + (n - TO_BLOCK)), number: toBeHex(n) };
  }
  if (method === "eth_getLogs") {
    const filter = params[0];
    const addresses = [filter.address].flat().map(lc);
    const from = Number(BigInt(filter.fromBlock));
    const to = Number(BigInt(filter.toBlock));
    return logs.filter((log) => addresses.includes(lc(log.address))
      && Number(BigInt(log.blockNumber)) >= from
      && Number(BigInt(log.blockNumber)) <= to
      && topicMatch(filter.topics, log.topics));
  }
  if (method === "eth_call") {
    const [{ to, data }] = params;
    const parsed = iface.parseTransaction({ data });
    const target = lc(to);
    let result;
    if (target === lc(FACTORY) && parsed.name === "getPool") {
      const pair = [lc(parsed.args[0]), lc(parsed.args[1])].sort().join();
      const fee = Number(parsed.args[2]);
      if (fee === 500 && pair === [lc(USDT), lc(WBNB)].sort().join()) result = [WBNB_POOL];
      else if (fee === 500 && pair === [lc(USDT), lc(SONEVIBE)].sort().join()) result = [LAUNCH_POOL];
      else result = ["0x0000000000000000000000000000000000000000"];
    }
    if (pools[target] && parsed.name === "liquidity") result = [10n ** 18n];
    if (pools[target] && parsed.name === "slot0") result = [pools[target].sqrt, 0, 0, 1, 1, 0, true];
    if (tokens[target]) {
      if (parsed.name === "decimals") result = [tokens[target].decimals];
      if (parsed.name === "symbol") result = [tokens[target].symbol];
      if (parsed.name === "balanceOf") {
        const pool = pools[lc(parsed.args[0])];
        if (pool) result = [lc(pool.token0) === target ? pool.bal0 : pool.bal1];
      }
    }
    if (feeds[target]) {
      if (parsed.name === "decimals") result = [8];
      if (parsed.name === "description") result = [feeds[target].pair];
      if (parsed.name === "latestRoundData") {
        result = [1n, feeds[target].answer, BigInt(SNAPSHOT_TS - 10), BigInt(SNAPSHOT_TS - 10), 1n];
      }
    }
    if (result) return iface.encodeFunctionResult(parsed.name, result);
  }
  throw new Error("Unexpected fixture call: " + method + " " + JSON.stringify(params).slice(0, 300));
}

const urls = new Set(["https://bnb-a.test", "https://bnb-b.test"]);
globalThis.fetch = async (url, options = {}) => {
  if (!urls.has(String(url))) throw new Error("Unexpected endpoint " + url);
  const { method, params, id } = JSON.parse(options.body);
  return Response.json({ jsonrpc: "2.0", id, result: handle(method, params) });
};
