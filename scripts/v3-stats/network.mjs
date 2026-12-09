// One process indexes one network. Preserve the legacy BNB defaults and files.
const network = process.env.V3_STATS_NETWORK || "bnb";
if (!["base", "bnb"].includes(network)) throw new Error("Unknown V3_STATS_NETWORK: " + network);
export const IS_BASE = network === "base";
export const CHAIN_ID = IS_BASE ? 8453 : 56;
export const FACTORY = IS_BASE ? "0xCe4a761e8673928E40F9C573777590b7d7e2212D" : "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0";
export const DEPLOY = IS_BASE ? 0x4113a3a : 137120115;
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const BASE_USDT = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2"; // Base standard bridge, 6 decimals
export const BASE_STABLES = [BASE_USDC, BASE_USDT];
export const BASE_WETH = "0x4200000000000000000000000000000000000006";
