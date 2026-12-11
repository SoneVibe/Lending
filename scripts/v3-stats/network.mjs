// One process indexes one network. Preserve the legacy BNB defaults and files.
// Base, Soneium, and Astar use the stable-anchor scan, each with its own factory, wrapped native, and stablecoins.
// Polkadot Hub stays pre-deploy until factory and deployBlock are filled in.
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

// Astar stables checked with eth_call on https://evm.astar.network (symbol, name, decimals, totalSupply).
// Not the Base or BNB addresses. DAI and BUSD are on Astar but are not anchors.
const ASTAR_USDC = "0x6a2d262D56735DbA19Dd70682B39F6bE9a931D98"; // cBridge USD Coin, 6 decimals
const ASTAR_USDT = "0x3795C36e7D12A8c252A20C5a7B455f7c57b60283"; // cBridge Tether USD, 6 decimals
const ASTAR_USDT_XC20 = "0xfFFfffFF000000000000000000000001000007C0"; // Statemint Tether USD, 6 decimals
const ASTAR_WASTR = "0x37795FdD8C165CaB4D6c05771D564d80439CD093"; // canonical WASTR
const ASTAR_STABLES = [ASTAR_USDC, ASTAR_USDT, ASTAR_USDT_XC20];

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
    factory: "0xB9bFE0b79c1F4f3D2aca857b47270292Bd827e8E",
    deployBlock: 15857659,
    suffix: "-astar",
    deployed: true,
    valuation: "stable-anchor",
    stables: ASTAR_STABLES,
    rpcs: [
      "https://evm.astar.network",
      "https://astar.api.onfinality.io/public",
      // Same 1024-block eth_getLogs cap. Slower than the two above, kept as a third confirmer.
      "https://rpc.astar.network"
    ],
    // https://evm.astar.network accepts eth_getLogs through 1024 blocks and rejects 1025.
    logRange: 900,
    step: 100_000,
    wrappedNative: ASTAR_WASTR,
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
