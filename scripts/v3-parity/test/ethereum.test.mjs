// Ethereum mainnet: registry, live deployment, deadline, and USDT approve.
// Run: node --test scripts/v3-parity/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const docs = path.join(root, "docs");
const read = (file) => fs.readFileSync(path.join(docs, file), "utf8");
const { CHAINS } = await import("data:text/javascript;base64," + Buffer.from(read("js/v3/chains.js")).toString("base64"));
const app = read("js/v3/app.js");
const manifest = JSON.parse(read("deployments/ethereum.json"));
const LIVE = ["bnb", "base", "soneium", "astar", "polkadot"];
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const JPYC = "0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29";
const CONTRACTS = {
  UniswapV3Factory: "0x9873067f133cA54a93D6627a09F26c5BF1702093",
  SwapRouter: "0x6BEaD827b076f0a5f50b70CE435ACf531dEF575A",
  NonfungiblePositionManager: "0x9ECD17887F99FEb1b8270B59dC46bea97A406277",
  QuoterV2: "0x77d509Afa243EF87226117d2f4C573014258987f",
  NonfungibleTokenPositionDescriptor: "0x44dF8ED3917c12DE14062Ad57f70eD48E479c9aa",
  NFTDescriptor: "0x3e1e46AfE5a14b1D511c08ed5Ce0dc24531fa757",
  WETH9: WETH
};
const DEPLOYMENT_TRANSACTIONS = {
  UniswapV3Factory: "0xcf4b0f94148ad2d0c175a3f5b625dc16ee71f5d70ae2f7eab4b7187cef7009c5",
  SwapRouter: "0xba791bd23c3a4cb255b8596805750818acabdb678559169b0624d2bfe931814b",
  NFTDescriptor: "0x2dec8cebb1f2c37471eb005da1b65fa17a183d9b92987acc1965a3c8d99b61e1",
  NonfungibleTokenPositionDescriptor: "0xc83329f5ce3086de5358efd94399fa7eb4d7fe6bd7e8ec78571ea41505ee0cc1",
  NonfungiblePositionManager: "0xac195648efa0630b3b8ef943f3761a7fa18e4d542929889d94b481c51c2c23e7",
  QuoterV2: "0x6d143829a1db68c137bde0e95d60ca7a2b19ec1bef0e4751616f71523055e853"
};

function extractAsyncFn(src, name) {
  const needle = "async function " + name + "(";
  const start = src.indexOf(needle);
  assert.notEqual(start, -1, name + " is missing from app.js");
  let i = src.indexOf("{", start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error("unclosed " + name);
}

function closedReason(deployment, chain) {
  if (!deployment || Number(deployment.chainId) !== chain.chainId) return "missing";
  if (deployment.status === "pre-deploy") return "pre-deploy";
  const contracts = deployment.contracts || {};
  const weth = String(contracts.WETH9 || "").toLowerCase();
  if (weth && weth !== chain.wrapped.address.toLowerCase()) return "weth";
  const required = ["UniswapV3Factory", "NonfungiblePositionManager", "SwapRouter", "QuoterV2", "WETH9"];
  if (required.some((key) => !/^0x[0-9a-fA-F]{40}$/.test(contracts[key] || ""))) return "incomplete";
  return "";
}

async function loadEthers() {
  const candidates = [
    "ethers",
    pathToFileURL(path.join(root, "scripts/v3-stats/node_modules/ethers/lib.esm/index.js")).href,
    pathToFileURL("/tmp/ethers-check/node_modules/ethers/lib.esm/index.js").href
  ];
  for (const spec of candidates) {
    try {
      return await import(spec);
    } catch (error) {
      // Try the next location.
    }
  }
  return null;
}

test("ethereum registry matches the live manifest and is listed", () => {
  const chain = CHAINS.ethereum;
  assert.equal(chain.chainId, 1);
  assert.equal(chain.page, "v3-ethereum.html");
  assert.equal(chain.manifest, "deployments/ethereum.json");
  assert.equal(chain.stats, "data/v3-stats-ethereum.json");
  assert.equal(chain.name, "Ethereum");
  assert.equal(chain.explorer, "https://etherscan.io");
  assert.equal(chain.explorerName, "Etherscan");
  assert.deepEqual(chain.rpcUrls, [
    "https://ethereum-rpc.publicnode.com",
    "https://eth.drpc.org",
    "https://rpc.flashbots.net"
  ]);
  assert.equal(chain.storage, "V3_ETHEREUM");
  assert.equal(chain.native.symbol, "ETH");
  assert.equal(chain.wrapped.symbol, "WETH");
  assert.equal(chain.wrapped.address, WETH);
  assert.equal(chain.gasReserve, 2000000000000000n);
  assert.deepEqual(chain.feeCandidates, [50, 100, 300, 500, 2500, 3000, 10000]);
  assert.deepEqual(chain.defaultSwapFee, [300, 50, 500]);
  assert.deepEqual(chain.defaultMintFee, [300, 50, 500]);
  assert.ok(chain.feeCandidates.includes(300));
  assert.deepEqual(chain.stables, [{ address: USDC, decimals: 6 }, { address: USDT, decimals: 6 }]);
  assert.equal(chain.stables.some((stable) => stable.address === JPYC), false);
  assert.deepEqual(chain.routes, [WETH, USDC, USDT, JPYC]);
  assert.equal(chain.routeText, "WETH, USDC, USDT, or JPYC");
  assert.deepEqual(chain.defaultQuote, [USDC]);
  assert.deepEqual(chain.twins, { USDC, USDT });
  assert.deepEqual(chain.common, [null, WETH, USDC, USDT, JPYC]);
  assert.equal(chain.deadlineSeconds, 300);
  assert.equal(chain.listed, true);
  assert.match(chain.notice, /private RPC/);

  assert.equal(manifest.status, "live");
  assert.equal(manifest.name, "SoneVibe V3");
  assert.equal(manifest.chainId, 1);
  assert.equal(manifest.network, "Ethereum");
  assert.equal(manifest.explorer, "https://etherscan.io");
  assert.deepEqual(manifest.rpcUrls, chain.rpcUrls);
  assert.equal(manifest.nativeCurrencyLabel, "ETH");
  assert.deepEqual(manifest.nativeCurrency, { name: "Ether", symbol: "ETH", decimals: 18 });
  assert.deepEqual(manifest.feeTiers, [
    { fee: 50, tickSpacing: 1 },
    { fee: 300, tickSpacing: 6 },
    { fee: 500, tickSpacing: 10 },
    { fee: 3000, tickSpacing: 60 },
    { fee: 10000, tickSpacing: 200 }
  ]);
  assert.equal(manifest.stats, chain.stats);
  assert.deepEqual(manifest.contracts, CONTRACTS);
  assert.equal(manifest.factoryOwner, "0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE");
  assert.equal(manifest.deployBlock, 26718057);
  assert.deepEqual(manifest.deploymentTransactions, DEPLOYMENT_TRANSACTIONS);
  assert.equal(/pre-deploy/i.test(manifest.note), false);
  const tokens = Object.fromEntries(manifest.tokens.map((token) => [token.symbol, token]));
  assert.equal(tokens.WETH.address, WETH);
  assert.equal(tokens.WETH.decimals, 18);
  assert.equal(tokens.WETH.logoURI, "icons/weth.svg");
  assert.equal(tokens.USDC.address, USDC);
  assert.equal(tokens.USDC.decimals, 6);
  assert.equal(tokens.USDC.logoURI, "icons/usdc.svg");
  assert.equal(tokens.USDT.address, USDT);
  assert.equal(tokens.USDT.decimals, 6);
  assert.equal(tokens.USDT.logoURI, "icons/usdt.svg");
  assert.equal(tokens.JPYC.chainId, 1);
  assert.equal(tokens.JPYC.symbol, "JPYC");
  assert.equal(tokens.JPYC.name, "JPY Coin");
  assert.equal(tokens.JPYC.address, JPYC);
  assert.equal(tokens.JPYC.decimals, 18);
  assert.equal(tokens.JPYC.logoURI, "icons/jpyc.svg");
  const icon = fs.readFileSync(path.join(docs, "icons/jpyc.svg"), "utf8");
  assert.match(icon, /<svg[\s>]/);
  assert.equal(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/i.test(icon), false);
  for (const token of manifest.tokens) {
    assert.equal(token.chainId, 1);
    assert.ok(fs.existsSync(path.join(docs, token.logoURI)), token.logoURI);
  }
});

test("live ethereum deployment is complete; pre-deploy still fails closed", () => {
  assert.equal(closedReason(manifest, CHAINS.ethereum), "");
  assert.equal(closedReason({ ...manifest, status: "pre-deploy" }, CHAINS.ethereum), "pre-deploy");
  assert.equal(closedReason({ ...manifest, status: undefined, contracts: { ...manifest.contracts, UniswapV3Factory: "" } }, CHAINS.ethereum), "incomplete");
  assert.match(app, /if \(state\.deployment\.status === "pre-deploy"\) \{\s*closeDeployment\("pre-deploy"\);/);
  assert.match(app, /function closeDeployment\(reason\) \{\s*ADDRESS_KEYS\.forEach\(\(key\) => \{ V3_CONFIG\[key\] = ""; \}\);/);
  assert.match(app, /async function connectRpc\(\) \{\s*if \(!allAddressesConfigured\(\)\) \{\s*state\.rpc = null;\s*return;/);
  assert.match(app, /async function loadStats\(\) \{\s*if \(!allAddressesConfigured\(\)\) \{\s*state\.stats = \{ status: "missing" \};\s*return;/);
  const boot = app.slice(app.indexOf("async function boot()"));
  const closed = boot.indexOf("if (!allAddressesConfigured())");
  const start = boot.indexOf("await startData()");
  assert.ok(closed > 0 && start > closed, "boot must return before startData when addresses are missing");
  assert.match(boot.slice(closed, start), /return;/);
  assert.equal(fs.existsSync(path.join(docs, CHAINS.ethereum.stats)), true);
  const stats = JSON.parse(read(CHAINS.ethereum.stats));
  assert.equal(stats.chainId, 1);
  assert.equal(stats.factory.toLowerCase(), CONTRACTS.UniswapV3Factory.toLowerCase());
  const landing = fs.readFileSync(path.join(docs, "landing.js"), "utf8");
  assert.match(landing, /catalogReady && \(!source \|\| source\.status === "missing"\)/);
  assert.match(app, /if \(!row \|\| row\.status === "missing"\) throw new Error\("First index pending\."\);/);
});

test("live pages and nav list the Ethereum app", () => {
  assert.equal(read("nav.js").includes("v3-ethereum.html"), true);
  const html = read("v3-ethereum.html");
  assert.match(html, /<body data-chain="ethereum">/);
  assert.match(html, /data-manifest="deployments\/ethereum.json"/);
  assert.match(html, /5 minutes/);
  assert.match(html, /private RPC/);
  assert.match(app, /if \(chain\.listed === false && chain !== CHAIN\) return;/);
});

test("deadlineSeconds is 300 on Ethereum and 1200 on every live network", () => {
  assert.match(app, /deadlineSeconds: CHAIN\.deadlineSeconds \|\| 20 \* 60/);
  assert.equal(CHAINS.ethereum.deadlineSeconds || 20 * 60, 300);
  for (const key of LIVE) {
    assert.equal(CHAINS[key].deadlineSeconds, undefined, key);
    assert.equal(CHAINS[key].deadlineSeconds || 20 * 60, 1200, key);
  }
  assert.match(app, /function deadlineLabel\(\)/);
  assert.match(app, /function deadlineAdjective\(\)/);
  assert.equal(app.includes("20 minutes"), false);
  assert.equal(app.includes("20-minute"), false);
});

test("ERC-20 approve ABI accepts empty return data from mainnet USDT", async () => {
  assert.match(app, /"function approve\(address spender, uint256 amount\)"/);
  assert.equal(app.includes('approve(address spender, uint256 amount) returns (bool)'), false);

  const source = extractAsyncFn(app, "approveNeedsReset");
  const erc20 = app.match(/const ERC20_ABI = \[([\s\S]*?)\];/)[1];
  const ethers = await loadEthers();
  assert.ok(ethers, "ethers is required to exercise USDT approve decoding");

  const calls = [];
  const state = {
    user: "0x2222222222222222222222222222222222222222",
    rpc: {
      async call(tx) {
        calls.push(tx);
        return state.next;
      }
    }
  };
  const approveNeedsReset = new Function(
    "ethers",
    "state",
    "withTimeout",
    "RPC_TIMEOUT_MS",
    "ERC20_ABI",
    source + "; return approveNeedsReset;"
  )(
    ethers,
    state,
    async (promise) => promise,
    20000,
    eval("[" + erc20 + "]")
  );

  const token = { address: USDT };
  const spender = "0x1111111111111111111111111111111111111111";

  state.next = "0x";
  assert.equal(await approveNeedsReset(token, spender, 0n), false);
  assert.equal(await approveNeedsReset(token, spender, 5n), false);

  state.next = "0x" + "0".repeat(63) + "1";
  assert.equal(await approveNeedsReset(token, spender, 5n), false);

  state.next = "0x" + "0".repeat(64);
  assert.equal(await approveNeedsReset(token, spender, 5n), true);

  state.rpc.call = async () => {
    throw new Error("execution reverted");
  };
  assert.equal(await approveNeedsReset(token, spender, 5n), true);

  const iface = new ethers.Interface(eval("[" + erc20 + "]"));
  assert.deepEqual([...iface.decodeFunctionResult("approve", "0x")], []);
  const encodedZero = iface.encodeFunctionData("approve", [spender, 0]);
  const encodedAmount = iface.encodeFunctionData("approve", [spender, 5]);
  assert.equal(encodedZero.slice(0, 10), "0x095ea7b3");
  assert.equal(encodedAmount.slice(0, 10), "0x095ea7b3");

  class FakeSigner {
    provider = this;
    async call() { return "0x"; }
    async estimateGas() { return 50000n; }
    async resolveName(name) { return name; }
    async sendTransaction(tx) {
      return { hash: "0x" + "11".repeat(32), wait: async () => ({ status: 1 }), ...tx };
    }
    async getAddress() { return state.user; }
  }
  const contract = new ethers.Contract(USDT, eval("[" + erc20 + "]"), new FakeSigner());
  const resetTx = await contract.approve(spender, 0);
  const amountTx = await contract.approve(spender, 5);
  assert.equal(resetTx.hash, "0x" + "11".repeat(32));
  assert.equal(amountTx.hash, "0x" + "11".repeat(32));
  assert.equal(calls.length >= 2, true);
});
