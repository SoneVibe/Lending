// One process indexes one network. Preserve the legacy BNB defaults and files.
// Soneium uses the same stable-anchor scan as Base, with its own factory, WETH, and stablecoins.
// Astar and Polkadot Hub stay pre-deploy until factory and deployBlock are filled in.
// Polkadot Hub has no wrapped-native address yet. WETH9 / precompile confirmation is still open.

const BNB_RPCS = [
  "https://bsc.publicnode.com",
  "https://bsc-rpc.publicnode.com",
  "https://bsc-dataseed.bnbchain.org",
  "https://bsc-dataseed1.defibit.io",
  "https://bsc-dataseed1.ninicoin.io",
  // Keyless confirmers for eth_getLogs. No API key in the URL.
  "https://bsc.rpc.sentio.xyz",
  "https://bsc.api.pocket.network",
  "https://bsc.mytokenpocket.vip"
];

const BASE_RPCS = [
  "https://base-rpc.publicnode.com",
  "https://base.gateway.tenderly.co",
  "https://mainnet.base.org",
  "https://base.drpc.org"
];

export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const BASE_USDT = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2"; // Base standard bridge, 6 decimals
export const BASE_STABLES = [BASE_USDC, BASE_USDT];
export const BASE_WETH = "0x4200000000000000000000000000000000000006";

// Soneium docs (docs.soneium.org): bridged USDC and USDT. Not the Base or BNB addresses.
const SONEIUM_USDC = "0xbA9986D2381edf1DA03B0B9c1f8b00dc4AacC369"; // Bridged USDC (USDC.e), 6 decimals
const SONEIUM_USDT = "0x3A337a6adA9d885b6Ad95ec48F9b75f197b5AE35"; // Tether USD, 6 decimals
const SONEIUM_WETH = "0x4200000000000000000000000000000000000006"; // OP Stack WETH9 predeploy

export const NETWORKS = {
  bnb: {
    chainId: 56,
    factory: "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0",
    deployBlock: 137120115,
    suffix: "",
    deployed: true,
    rpcs: BNB_RPCS,
    logRange: 5000,
    step: 5_000_000,
  },
  base: {
    chainId: 8453,
    factory: "0xCe4a761e8673928E40F9C573777590b7d7e2212D",
    deployBlock: 0x4113a3a,
    suffix: "-base",
    deployed: true,
    valuation: "stable-anchor",
    stables: BASE_STABLES,
    wrappedNative: BASE_WETH,
    rpcs: BASE_RPCS,
    logRange: 900,
    step: 5_000_000,
  },
  soneium: {
    chainId: 1868,
    factory: "0x4F93440A790c7356715A99Bfe6482e4c22CDf1bc",
    deployBlock: 31935876,
    suffix: "-soneium",
    deployed: true,
    valuation: "stable-anchor",
    stables: [SONEIUM_USDC, SONEIUM_USDT],
    rpcs: [
      "https://rpc.soneium.org",
      "https://soneium-rpc.publicnode.com",
      // drpc's free plan rejects eth_getLogs ranges over 100 blocks, so it stays last.
      "https://soneium.drpc.org"
    ],
    logRange: 900,
    step: 100_000,
    wrappedNative: SONEIUM_WETH,
    nativeCurrencyLabel: "ETH",
  },
  astar: {
    chainId: 592,
    factory: "",
    deployBlock: null,
    suffix: "-astar",
    deployed: false,
    rpcs: [
      "https://evm.astar.network",
      "https://1rpc.io/astr"
    ],
    logRange: 900,
    step: 100_000,
    // Canonical WASTR. Not the old ArthSwap WASTR.
    wrappedNative: "0x37795FdD8C165CaB4D6c05771D564d80439CD093",
    nativeCurrencyLabel: "ASTR",
  },
  "polkadot-hub": {
    chainId: 420420419,
    factory: "",
    deployBlock: null,
    suffix: "-polkadot-hub",
    deployed: false,
    rpcs: [
      "https://eth-rpc.polkadot.io/",
      "https://blockscout.polkadot.io/api/eth-rpc"
    ],
    logRange: 900,
    // Public getLogs windows on this RPC are small. Keep the same cap the Base workflow uses.
    step: 100_000,
    // Disabled. Do not fill this until the wrapped native / precompile address is confirmed.
    wrappedNative: "",
    nativeCurrencyLabel: "DOT",
    note: "Polkadot Hub is not selectable in the deployer. WETH9 / precompile address is pending confirmation.",
  },
};

const network = process.env.V3_STATS_NETWORK || "bnb";
const selected = NETWORKS[network];
if (!selected) throw new Error("Unknown V3_STATS_NETWORK: " + network);

export const NETWORK_ID = network;
export const STABLE_ANCHOR = selected.valuation === "stable-anchor";
export const NETWORK_STABLES = Array.isArray(selected.stables) ? selected.stables : [];
export const WRAPPED_NATIVE = selected.wrappedNative || "";
export const DEPLOYED = selected.deployed === true;
export const CHAIN_ID = selected.chainId;
export const FACTORY = selected.factory;
export const DEPLOY = selected.deployBlock;
export const FILE_SUFFIX = selected.suffix;
export const DEFAULT_RPCS = selected.rpcs;
export const DEFAULT_LOG_RANGE = selected.logRange;
export const DEFAULT_STEP = selected.step;
// Base already checks eth_chainId per endpoint. BNB keeps its previous path.
export const VERIFY_CHAIN_ID = network !== "bnb";
