// One process indexes one network. Preserve the legacy BNB defaults and files.
// Base, Soneium, Astar, Polkadot Hub, and Ethereum use the stable-anchor scan, each with its own factory, wrapped native, and stablecoins.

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

// Polkadot Hub Asset Hub native ERC-20 precompiles, checked with eth_call on
// https://eth-rpc.polkadot.io (symbol, name, decimals, totalSupply). Not the Base, BNB, Soneium, or Astar addresses.
const POLKADOT_HUB_USDT = "0x000007c000000000000000000000000001200000"; // asset 1984, USDt, Tether USD, 6 decimals
const POLKADOT_HUB_USDC = "0x0000053900000000000000000000000001200000"; // asset 1337, USDC, USD Coin, 6 decimals
const POLKADOT_HUB_WDOT = "0xaf905e66038EcE89e03D843B35a11D262053B630"; // Wrapped DOT, 18 decimals
const POLKADOT_HUB_STABLES = [POLKADOT_HUB_USDT, POLKADOT_HUB_USDC];

// Ethereum mainnet stables and WETH, matching docs/js/v3/chains.js. Not the Base, BNB, Soneium, Astar, or Polkadot Hub addresses.
const ETHEREUM_USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // USD Coin, 6 decimals
const ETHEREUM_USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7"; // Tether USD, 6 decimals
const ETHEREUM_WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"; // canonical WETH9
const ETHEREUM_STABLES = [ETHEREUM_USDC, ETHEREUM_USDT];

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
    factory: "0xB9D946BF202eD69CfBb2a23fAF80f10C05a79949",
    deployBlock: 24275693,
    suffix: "-polkadot-hub",
    deployed: true,
    valuation: "stable-anchor",
    stables: POLKADOT_HUB_STABLES,
    rpcs: [
      "https://eth-rpc.polkadot.io",
      // Second confirmer. eth_getLogs is kept only when both endpoints agree.
      "https://blockscout.polkadot.io/api/eth-rpc"
    ],
    // On 2026-12-11 both RPCs accepted eth_getLogs spans of 1_000_000 blocks
    // (factory address filter). 10000 stays inside that cap.
    logRange: 10000,
    step: 100_000,
    wrappedNative: POLKADOT_HUB_WDOT,
    nativeCurrencyLabel: "DOT",
  },
  ethereum: {
    chainId: 1,
    factory: "0x9873067f133cA54a93D6627a09F26c5BF1702093",
    deployBlock: 26718057,
    suffix: "-ethereum",
    deployed: true,
    valuation: "stable-anchor",
    stables: ETHEREUM_STABLES,
    rpcs: [
      "https://ethereum-rpc.publicnode.com",
      // drpc's free plan rejects eth_getLogs ranges over 100 blocks.
      "https://eth.drpc.org",
      "https://rpc.flashbots.net"
    ],
    logRange: 100,
    step: 100_000,
    wrappedNative: ETHEREUM_WETH,
    nativeCurrencyLabel: "ETH",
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
