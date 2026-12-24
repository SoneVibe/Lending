// Preloaded only into the integration test's child process. No network calls.
import { Interface, zeroPadValue, toBeHex } from "ethers";
import { BASE_USDC as USDC, BASE_USDT, BASE_WETH, DEPLOY, FACTORY } from "../../network.mjs";
const fixtureStable = process.env.TEST_BASE_USDT === "1" ? BASE_USDT : USDC;

const pool = "0x1111111111111111111111111111111111111111";
const hash = n => zeroPadValue(toBeHex(n), 32);
const iface = new Interface([
  "event FeeAmountEnabled(uint24 indexed fee,int24 indexed tickSpacing)",
  "event PoolCreated(address indexed token0,address indexed token1,uint24 indexed fee,int24 tickSpacing,address pool)",
  "event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)",
  "function getPool(address,address,uint24) view returns (address)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function balanceOf(address) view returns (uint256)",
  "function liquidity() view returns (uint128)",
  "function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)"
]);
const sqrtPrice = (1n << 96n) / 100000n; // 100 USDC per WETH (18 vs 6 decimals)
function event(address, n, name, args) {
  return {address, blockNumber: toBeHex(n), blockHash: hash(n), transactionHash: hash(n+1), logIndex: "0x0",
    ...iface.encodeEventLog(iface.getEvent(name), args)};
}
const logs = [
  event(FACTORY, DEPLOY+1, "FeeAmountEnabled", [2500, 50]),
  event(FACTORY, DEPLOY+2, "PoolCreated", [BASE_WETH, fixtureStable, 2500, 50, pool]),
  event(pool, DEPLOY+3, "Swap", [pool, pool, 10n**18n, -100_000_000n, sqrtPrice, 1234, 0]),
  event(pool, DEPLOY+4, "Swap", [pool, pool, -(10n**18n), 100_000_000n, sqrtPrice, 1234, 0])
];
if (process.env.TEST_ACTIVITY) {
  // Two legs of one transaction must not count as a returning recipient.
  const leg = event(pool, DEPLOY+5, "Swap", [pool, "0x2222222222222222222222222222222222222222",
    10n**18n, -100_000_000n, sqrtPrice, 1234, 0]);
  logs.push(leg, { ...leg, logIndex: "0x1" });
}
function handle(method, params) {
  if (method === "eth_chainId") return "0x2105";
  if (method === "eth_blockNumber") return toBeHex(DEPLOY+5_000_000);
  if (method === "eth_getBlockByNumber") return {hash: hash(+params[0]), timestamp: toBeHex(1760000000+Math.floor((+params[0]-DEPLOY)/5))};
  if (method === "eth_getLogs") {
    const [{ address, topics, fromBlock, toBlock }] = params;
    return logs.filter(l => [address].flat().includes(l.address) && [topics[0]].flat().includes(l.topics[0])
      && +l.blockNumber >= +fromBlock && +l.blockNumber <= +toBlock);
  }
  if (method === "eth_call") {
    const [{to,data}] = params;
    const {name, args} = iface.parseTransaction({data});
    const weth = to === BASE_WETH;
    let result;
    if (to === FACTORY && name === "getPool" && args[2] === 2500n) result = [pool];
    if (to === pool && name === "liquidity") result = [1234];
    if (to === pool && name === "slot0") result = [sqrtPrice,0,0,1,1,0,true];
    if (weth || to === fixtureStable) {
      if (name === "decimals") result = [weth ? 18 : 6];
      if (name === "symbol") result = [weth ? "WETH" : (fixtureStable === BASE_USDT ? "USDT" : "USDC")];
      if (name === "balanceOf" && args[0] === pool) result = [weth ? 2n*10n**18n : 200_000_000n];
    }
    if (result) return iface.encodeFunctionResult(name, result);
  }
  throw new Error("Unexpected fixture call: " + method + " " + JSON.stringify(params));
}
globalThis.fetch = async (url, { body }) => {
  if (!["https://first.test", "https://second.test"].includes(url)) throw new Error("Unexpected endpoint");
  const {method, params} = JSON.parse(body);
  const result = handle(method, params);
  if (method === "eth_getLogs" && +params[0].fromBlock === DEPLOY+3) {
    if (process.env.TEST_ACTIVITY === "missing") result.pop();
    if (process.env.TEST_ACTIVITY === "mismatch" && url === "https://second.test") {
      result[0] = { ...result[0], topics: result.at(-1).topics };
    }
  }
  return Response.json({jsonrpc:"2.0", id:1, result});
};
