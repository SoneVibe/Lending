/* SoneVibe DEX V3: one entry per network. Everything that differs between networks lives here.

   Contract addresses are NOT here. They come from deployments/<network>.json at runtime, and the page
   stays closed (no RPC, no stats, no actions) when that file is missing, has the wrong chainId, is
   marked "pre-deploy", lacks an address, or names a wrapped token other than `wrapped.address`.

   Fields
     page, manifest, stats   shell page, deployment file, and the only stats file the page may read
     name, walletName        display name, and the chainName sent to wallet_addEthereumChain
     explorerName, nftPath   explorer label, and its path style for one position NFT
     storage                 localStorage prefix. Never change it: users would lose their settings.
     native, wrapped         gas token, and the only WETH9 accepted
     gasReserve              native wei that Max leaves for gas
     nativeBuffer            wei added to msg.value on top of the exact amount; refundETH returns it
     feeCandidates           tiers to probe. The factory decides which ones exist.
     defaultSwapFee, defaultMintFee   first enabled tier of the list wins; empty means the lowest
     stables                 tokens counted as about $1, matched by address and decimals only
     tvlAnchors              extra tokens whose USD price still counts in the pool that quoted them
     tvlExclude              tokens that never count in TVL, matched by address
     routes                  intermediate tokens for two-hop routes
     defaultQuote            token selected against the gas token when the page opens
     twins                   the network's USDC and USDT, so the network selector can keep the pair
     common, chipLabels      quick-pick tokens (null is the gas token), and labels when symbols repeat
     seedTokens              tokens listed even if the manifest omits them; these rows win
     fallbackTokens          same, but a manifest row wins
     reservedSymbols         symbols no other listed token may use
     quoteByAddress          rank quote tokens by address instead of by symbol
     wrappedReadsAsNative    show the wrapped token as the gas token, and trade it as such
     linkBySymbol            deep links accept and write symbols as well as addresses
     reference               fixed pool for the price chip. Without it: the most liquid stable pool.
     priceFallback           PancakeSwap V2 factory read when the reference pool is empty
     tokenHint               warning for one token with unusual transfer rules
     deadlineSeconds         optional swap/mint deadline; omitted networks keep 20 minutes
     listed                  false keeps a staged network out of live selectors and Home
     notice                  optional English hint shown by the shell page */

const WETH_PREDEPLOY = "0x4200000000000000000000000000000000000006";
const ONCHAIN_VALUE = "valued at the current on-chain price";
const STABLE_SIDE_VALUE = "valued using the stablecoin side when available";

const BSC = {
  WBNB: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
  USDT: "0x55d398326f99059fF775485246999027B3197955",
  USDC: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d",
  BTCB: "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c",
  ETH: "0x2170Ed0880ac9A755fd29B2688956BD959F933F8",
  SONEVIBE: "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99"
};
const BASE = {
  USDC: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  USDT: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2"
};
const SONEIUM = {
  USDCE: "0xbA9986D2381edf1DA03B0B9c1f8b00dc4AacC369",
  USDT: "0x3A337a6adA9d885b6Ad95ec48F9b75f197b5AE35",
  ASTR: "0x2CAE934a1e84F693fbb78CA5ED3B0A6893259441",
  WBTC: "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c"
};
const ASTAR = {
  WASTR: "0x37795FdD8C165CaB4D6c05771D564d80439CD093", // canonical, not the old ArthSwap WASTR 0xAeaa…F720
  USDC: "0x6a2d262D56735DbA19Dd70682B39F6bE9a931D98", // cBridge
  XC_USDC: "0xffFFFfff000000000000000000000001000007C1", // Polkadot Asset Hub XC-20
  USDT: "0x3795C36e7D12A8c252A20C5a7B455f7c57b60283", // cBridge
  XC_USDT: "0xfFFfffFF000000000000000000000001000007C0", // Polkadot Asset Hub XC-20
  WETH: "0x81ECac0D6Be0550A00FF064a4f9dd2400585FE9c", // cBridge
  DOT: "0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF" // XC-20
};
const HUB = {
  WDOT: "0xaf905e66038EcE89e03D843B35a11D262053B630",
  USDT: "0x000007C000000000000000000000000001200000",
  USDC: "0x0000053900000000000000000000000001200000",
  DOTUSD: "0x00001EC100000000000000000000000001200000",
  WUD: "0x00007a6900000000000000000000000001200000"
};
const ETHEREUM = {
  WETH: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  USDC: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  USDT: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  JPYC: "0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29"
};

export const CHAINS = {
  bnb: {
    chainId: 56,
    page: "v3.html",
    manifest: "deployments/bsc.json",
    stats: "data/v3-stats.json",
    name: "BNB Chain",
    walletName: "BNB Smart Chain",
    explorer: "https://bscscan.com",
    explorerName: "BscScan",
    nftPath: "/nft/{npm}/{id}",
    rpcUrls: ["https://bsc-dataseed.binance.org/", "https://bsc-dataseed1.defibit.io/", "https://bsc-dataseed1.ninicoin.io/"],
    trustCoinId: 20000714,
    storage: "V3",
    native: { symbol: "BNB", name: "BNB", logoURI: "icons/bnb.png" },
    wrapped: { symbol: "WBNB", address: BSC.WBNB },
    gasReserve: 3000000000000000n, // 0.003 BNB
    nativeBuffer: 0n,
    feeCandidates: [10, 50, 500, 2500, 3000, 10000],
    defaultSwapFee: [3000],
    defaultMintFee: [3000],
    stables: [
      { address: BSC.USDT, decimals: 18 },
      { address: BSC.USDC, decimals: 18 },
      { address: "0xe9e7CEA3DedcA5984780Bafc599bD69ADd087D56", decimals: 18 }, // BUSD
      { address: "0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409", decimals: 18 }, // FDUSD
      { address: "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d", decimals: 18 }, // USD1
      { address: "0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3", decimals: 18 } // DAI (Binance-Peg)
    ],
    priceStables: [BSC.USDT],
    tvlAnchors: [BSC.ETH],
    tvlExclude: [BSC.SONEVIBE],
    routes: [BSC.WBNB, BSC.USDT],
    routeText: "WBNB or USDT",
    defaultQuote: [BSC.USDT],
    twins: { USDC: BSC.USDC, USDT: BSC.USDT },
    common: [null, BSC.USDT, BSC.WBNB, BSC.USDC, BSC.BTCB, BSC.ETH],
    majorSymbols: ["WBNB", "BNB", "ETH", "WETH", "BTCB"],
    wrappedReadsAsNative: true,
    linkBySymbol: true,
    reference: { stable: BSC.USDT, fee: 500 },
    priceFallback: {
      factory: "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73",
      text: "USDT per 1 WBNB · PancakeSwap V2 reserves (SoneVibe DEX V3 reference pool is empty)"
    },
    valueText: ONCHAIN_VALUE,
    noPriceText: "Could not read an on-chain BNB price"
  },

  base: {
    chainId: 8453,
    page: "v3-base.html",
    manifest: "deployments/base.json",
    stats: "data/v3-stats-base.json",
    name: "Base",
    explorer: "https://basescan.org",
    explorerName: "Basescan",
    nftPath: "/nft/{npm}/{id}",
    rpcUrls: ["https://mainnet.base.org"],
    storage: "V3_BASE",
    native: { symbol: "ETH", name: "Ether", logoURI: "icons/weth.svg" },
    wrapped: { symbol: "WETH", address: WETH_PREDEPLOY },
    gasReserve: 200000000000000n, // 0.0002 ETH
    nativeBuffer: 0n,
    feeCandidates: [50, 100, 500, 2500, 3000, 10000],
    stables: [{ address: BASE.USDC, decimals: 6 }, { address: BASE.USDT, decimals: 6 }],
    routes: [WETH_PREDEPLOY, BASE.USDC, BASE.USDT],
    routeText: "WETH, USDC, or USDT",
    defaultQuote: [BASE.USDC],
    twins: { USDC: BASE.USDC, USDT: BASE.USDT },
    common: [null, WETH_PREDEPLOY, BASE.USDC, BASE.USDT],
    majorSymbols: ["WETH", "ETH"],
    linkBySymbol: true,
    valueText: STABLE_SIDE_VALUE,
    noPriceText: "No price available from a liquid Base WETH/USDC or WETH/USDT pool."
  },

  soneium: {
    chainId: 1868,
    page: "v3-soneium.html",
    manifest: "deployments/soneium.json",
    stats: "data/v3-stats-soneium.json",
    name: "Soneium",
    explorer: "https://soneium.blockscout.com",
    explorerName: "Blockscout",
    nftPath: "/token/{npm}/instance/{id}",
    rpcUrls: ["https://rpc.soneium.org"],
    storage: "V3_SONEIUM",
    native: { symbol: "ETH", name: "Ether", logoURI: "icons/weth.svg" },
    wrapped: { symbol: "WETH", address: WETH_PREDEPLOY },
    gasReserve: 200000000000000n, // 0.0002 ETH
    nativeBuffer: 0n,
    feeCandidates: [50, 100, 500, 2500, 3000, 10000],
    defaultMintFee: [3000, 500],
    stables: [{ address: SONEIUM.USDCE, decimals: 6 }, { address: SONEIUM.USDT, decimals: 6 }],
    routes: [WETH_PREDEPLOY, SONEIUM.USDCE, SONEIUM.USDT],
    routeText: "WETH, USDC.e, or USDT",
    defaultQuote: [SONEIUM.USDCE],
    twins: { USDC: SONEIUM.USDCE, USDT: SONEIUM.USDT },
    common: [null, WETH_PREDEPLOY, SONEIUM.USDCE, SONEIUM.USDT, SONEIUM.ASTR, SONEIUM.WBTC],
    majorSymbols: ["WETH", "ETH"],
    valueText: STABLE_SIDE_VALUE,
    noPriceText: "No price available from a liquid Soneium WETH/USDC.e or WETH/USDT pool."
  },

  astar: {
    chainId: 592,
    page: "v3-astar.html",
    manifest: "deployments/astar.json",
    stats: "data/v3-stats-astar.json",
    name: "Astar",
    explorer: "https://astar.blockscout.com",
    explorerName: "Blockscout",
    nftPath: "/token/{npm}/instance/{id}",
    rpcUrls: ["https://evm.astar.network"],
    storage: "V3_ASTAR",
    native: { symbol: "ASTR", name: "Astar", logoURI: "icons/wastr.svg" },
    wrapped: { symbol: "WASTR", address: ASTAR.WASTR },
    gasReserve: 200000000000000n, // 0.0002 ASTR
    nativeBuffer: 1000000000n, // 1 gwei
    feeCandidates: [50, 100, 500, 2500, 3000, 10000],
    defaultMintFee: [3000, 500],
    stables: [
      { address: ASTAR.USDC, decimals: 6 },
      { address: ASTAR.XC_USDC, decimals: 6 },
      { address: ASTAR.USDT, decimals: 6 },
      { address: ASTAR.XC_USDT, decimals: 6 }
    ],
    routes: [ASTAR.WASTR, ASTAR.USDC, ASTAR.XC_USDC, ASTAR.USDT, ASTAR.XC_USDT],
    routeText: "WASTR, USDC, or USDT",
    defaultQuote: [ASTAR.USDC],
    twins: { USDC: ASTAR.USDC, USDT: ASTAR.USDT },
    common: [null, ASTAR.WASTR, ASTAR.USDC, ASTAR.XC_USDC, ASTAR.USDT, ASTAR.XC_USDT, ASTAR.WETH, ASTAR.DOT],
    // USDC and USDT each have two contracts, so the chip says which bridge it is.
    chipLabels: {
      [ASTAR.USDC]: "USDC · cBridge",
      [ASTAR.XC_USDC]: "USDC · Asset Hub",
      [ASTAR.USDT]: "USDT · cBridge",
      [ASTAR.XC_USDT]: "USDT · Asset Hub",
      [ASTAR.WETH]: "WETH · cBridge",
      [ASTAR.DOT]: "DOT · XC-20"
    },
    fallbackTokens: [{ address: ASTAR.DOT, decimals: 10, symbol: "DOT", name: "Polkadot (XC-20)", logoURI: "icons/polkadot.svg" }],
    majorSymbols: ["WASTR", "ASTR", "WETH", "DOT"],
    valueText: STABLE_SIDE_VALUE,
    noPriceText: "No price available from a liquid Astar WASTR pool against USDC or USDT."
  },

  polkadot: {
    chainId: 420420419,
    page: "v3-polkadot.html",
    manifest: "deployments/polkadot-hub.json",
    stats: "data/v3-stats-polkadot-hub.json",
    name: "Polkadot Hub",
    explorer: "https://blockscout.polkadot.io",
    explorerName: "Blockscout",
    nftPath: "/token/{npm}/instance/{id}",
    rpcUrls: ["https://eth-rpc.polkadot.io"],
    storage: "V3_POLKADOT",
    native: { symbol: "DOT", name: "Polkadot", logoURI: "icons/polkadot.svg" },
    wrapped: { symbol: "WDOT", address: HUB.WDOT },
    gasReserve: 20000000000000000n, // 0.02 DOT
    nativeBuffer: 1000000000n, // 1 gwei
    feeCandidates: [50, 100, 500, 2500, 3000, 10000],
    defaultMintFee: [500],
    // USDt, USDC, dotUSD and WUD are native ERC-20 precompiles, not wrapper contracts.
    stables: [{ address: HUB.USDT, decimals: 6 }, { address: HUB.USDC, decimals: 6 }, { address: HUB.DOTUSD, decimals: 6 }],
    routes: [HUB.WDOT, HUB.USDT, HUB.USDC, HUB.DOTUSD],
    routeText: "WDOT, USDt, USDC, or dotUSD",
    defaultQuote: [HUB.USDT, HUB.USDC, HUB.DOTUSD],
    twins: { USDC: HUB.USDC, USDT: HUB.USDT },
    common: [null, HUB.WDOT, HUB.USDT, HUB.USDC, HUB.DOTUSD, HUB.WUD],
    seedTokens: [
      { address: HUB.WDOT, decimals: 18, symbol: "WDOT", name: "Wrapped DOT", logoURI: "icons/wdot.svg" },
      { address: HUB.USDT, decimals: 6, symbol: "USDt", name: "Tether USD", logoURI: "icons/usdt.svg" },
      { address: HUB.USDC, decimals: 6, symbol: "USDC", name: "USD Coin", logoURI: "icons/usdc.svg" },
      { address: HUB.DOTUSD, decimals: 6, symbol: "dotUSD", name: "dotUSD", logoURI: "icons/dotusd.svg" },
      { address: HUB.WUD, decimals: 10, symbol: "WUD", name: "Gavun Wud", logoURI: "icons/wud.png" }
    ],
    reservedSymbols: ["DOT", "WDOT", "USDT", "USDC", "DOTUSD", "WUD"],
    quoteByAddress: true,
    majorSymbols: ["WDOT", "DOT"],
    tokenHint: {
      address: HUB.WUD,
      text: "WUD (Gavun Wud) is not a sufficient asset. Keep at least 0.001 WUD in the account. The account also needs a native DOT existential deposit. A swap or mint that would leave less than either minimum reverts."
    },
    valueText: STABLE_SIDE_VALUE,
    noPriceText: "No price available from a liquid Polkadot Hub WDOT pool against USDt, USDC, or dotUSD."
  },

  ethereum: {
    chainId: 1,
    page: "v3-ethereum.html",
    manifest: "deployments/ethereum.json",
    stats: "data/v3-stats-ethereum.json",
    name: "Ethereum",
    explorer: "https://etherscan.io",
    explorerName: "Etherscan",
    nftPath: "/nft/{npm}/{id}",
    rpcUrls: ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org", "https://rpc.flashbots.net"],
    storage: "V3_ETHEREUM",
    native: { symbol: "ETH", name: "Ether", logoURI: "icons/weth.svg" },
    wrapped: { symbol: "WETH", address: ETHEREUM.WETH },
    gasReserve: 2000000000000000n, // 0.002 ETH
    nativeBuffer: 0n,
    feeCandidates: [50, 100, 300, 500, 2500, 3000, 10000],
    defaultSwapFee: [300, 50, 500],
    defaultMintFee: [300, 50, 500],
    stables: [{ address: ETHEREUM.USDC, decimals: 6 }, { address: ETHEREUM.USDT, decimals: 6 }],
    routes: [ETHEREUM.WETH, ETHEREUM.USDC, ETHEREUM.USDT, ETHEREUM.JPYC],
    routeText: "WETH, USDC, USDT, or JPYC",
    defaultQuote: [ETHEREUM.USDC],
    twins: { USDC: ETHEREUM.USDC, USDT: ETHEREUM.USDT },
    common: [null, ETHEREUM.WETH, ETHEREUM.USDC, ETHEREUM.USDT, ETHEREUM.JPYC],
    majorSymbols: ["WETH", "ETH"],
    linkBySymbol: true,
    deadlineSeconds: 300,
    listed: true,
    notice: "Ethereum mainnet transactions can be sandwiched in the public mempool. Prefer a private RPC. The swap deadline is 5 minutes.",
    valueText: STABLE_SIDE_VALUE,
    noPriceText: "No price available from a liquid Ethereum WETH/USDC or WETH/USDT pool."
  }
};
