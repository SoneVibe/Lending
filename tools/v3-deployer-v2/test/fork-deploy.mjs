// Deploys tools/v3-deployer-v2 through deploy.js onto local anvil forks.
// The anvil dev account is unlocked. Transactions use eth_sendTransaction.
// This file has no private key and does not target a testnet.

import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE = path.resolve(HERE, "..");
const ROOT = path.resolve(HERE, "../../..");
const require = createRequire(path.join(PAGE, "package.json"));
const ethers = require(path.join(PAGE, "ethers-6.17.0.umd.min.js"));
const realFetch = globalThis.fetch.bind(globalThis);
const ACCOUNT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const POOL_INIT_CODE_HASH = "0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54";

const NETWORKS = {
  base: {
    chainId: 8453,
    name: "Base",
    weth: "0x4200000000000000000000000000000000000006",
    label: "0x4554480000000000000000000000000000000000000000000000000000000000",
    rpcs: [
      "https://base.publicnode.com",
      "https://mainnet.base.org",
      "https://base.llamarpc.com",
      "https://1rpc.io/base",
    ],
  },
  ethereum: {
    chainId: 1,
    name: "Ethereum",
    weth: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
    label: "0x4554480000000000000000000000000000000000000000000000000000000000",
    rpcs: [
      "https://ethereum.publicnode.com",
      "https://eth.llamarpc.com",
      "https://cloudflare-eth.com",
      "https://rpc.ankr.com/eth",
      "https://1rpc.io/eth",
    ],
  },
};

const STEPS = [
  { id: "factory", name: "UniswapV3Factory", title: "UniswapV3Factory", types: [], link: false, artifact: "UniswapV3Factory.sol/UniswapV3Factory.json", runtimeBytes: 24535 },
  { id: "swapRouter", name: "SwapRouter", title: "SwapRouter", types: ["address", "address"], link: false, artifact: "SwapRouter.sol/SwapRouter.json", runtimeBytes: 12070, weth: true },
  { id: "nftDescriptor", name: "NFTDescriptor", title: "NFTDescriptor library", types: [], link: false, artifact: "NFTDescriptor.sol/NFTDescriptor.json", runtimeBytes: 24541 },
  { id: "tokenDescriptor", name: "NonfungibleTokenPositionDescriptor", title: "NonfungibleTokenPositionDescriptor", types: ["address", "bytes32"], link: true, artifact: "NonfungibleTokenPositionDescriptor.sol/NonfungibleTokenPositionDescriptor.json", runtimeBytes: 5311, weth: true },
  { id: "positionManager", name: "NonfungiblePositionManager", title: "NonfungiblePositionManager", types: ["address", "address", "address"], link: false, artifact: "NonfungiblePositionManager.sol/NonfungiblePositionManager.json", runtimeBytes: 24384, weth: true },
  { id: "quoterV2", name: "QuoterV2", title: "QuoterV2", types: ["address", "address"], link: false, artifact: "QuoterV2.sol/QuoterV2.json", runtimeBytes: 8273, weth: true },
];

const V1_SHA256 = {
  "index.html": "99b793f07ec35415f3bf45074906900e6ff59ff1c564d18039bf082cd4788060",
  "deploy.js": "987f8181cb02947d0e9587a17237d43d6685a6b5da5083d87fcfdcb1b9ce3ef6",
  "bytecode.json": "479525f41bf7822e53fdb0e9e101be26e74bfa2e26f95170a6830218f6854ba2",
  "ethers-6.17.0.umd.min.js": "532950515fd29ae9f7a21ceb2b68100815024d7944c3d5a92246d5b900bd703b",
  "README.md": "c5a07da1f523d52abf9806f1dc8ba898de839ccee87c06730388f0e8d746519a",
};

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

function findBin(name) {
  const candidates = [path.join(os.homedir(), ".foundry", "bin", name)];
  for (const dir of (process.env.PATH || "").split(":")) {
    if (dir) candidates.push(path.join(dir, name));
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(name + " is not on PATH");
}

function sha256File(file) {
  return require("node:crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function freePort() {
  return new Promise(function (resolve, reject) {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", function () {
      const port = server.address().port;
      server.close(function () {
        resolve(port);
      });
    });
  });
}

async function rpc(url, method, params) {
  const response = await realFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params || [] }),
  });
  const json = await response.json();
  if (json.error) {
    const error = new Error(method + ": " + (json.error.message || JSON.stringify(json.error)));
    error.data = json.error.data || json.error;
    throw error;
  }
  return json.result;
}

async function probeRpc(url, chainId) {
  const controller = new AbortController();
  const timer = setTimeout(function () {
    controller.abort();
  }, 12000);
  try {
    const response = await realFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: controller.signal,
    });
    const json = await response.json();
    return json.result && Number(BigInt(json.result)) === chainId;
  } catch (error) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function firstRpc(urls, chainId) {
  const errors = [];
  for (const url of urls) {
    const ok = await probeRpc(url, chainId);
    if (ok) return url;
    errors.push(url);
  }
  throw new Error("No public RPC responded for chain " + chainId + ": " + errors.join(", "));
}

function startAnvil(args) {
  const anvil = findBin("anvil");
  return new Promise(function (resolve, reject) {
    const child = spawn(anvil, args, { stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    let settled = false;
    const timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("anvil did not start\n" + log.slice(-4000)));
    }, 90000);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        child.kill("SIGKILL");
        reject(error);
      } else {
        resolve({
          child: child,
          log: function () {
            return log;
          },
        });
      }
    }
    function onData(chunk) {
      log += chunk.toString();
      if (log.includes("Listening on")) finish(null);
    }
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", function (error) {
      finish(error);
    });
    child.on("exit", function (code) {
      if (!settled) finish(new Error("anvil exited " + code + "\n" + log.slice(-4000)));
    });
  });
}

async function stopAnvil(handle) {
  if (!handle) return;
  handle.child.kill("SIGTERM");
  await sleep(300);
  if (handle.child.exitCode == null) handle.child.kill("SIGKILL");
}

async function withAnvil(extraArgs, fn) {
  const port = await freePort();
  const handle = await startAnvil(["--host", "127.0.0.1", "--port", String(port)].concat(extraArgs));
  const url = "http://127.0.0.1:" + port;
  try {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        await rpc(url, "eth_chainId", []);
        break;
      } catch (error) {
        if (attempt === 49) throw error;
        await sleep(100);
      }
    }
    return await fn(url, handle);
  } finally {
    await stopAnvil(handle);
  }
}

function responseFrom(bytes) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return {
    ok: true,
    status: 200,
    arrayBuffer: async function () {
      return copy.buffer;
    },
    json: async function () {
      return JSON.parse(Buffer.from(copy).toString("utf8"));
    },
    text: async function () {
      return Buffer.from(copy).toString("utf8");
    },
  };
}

function makeFetch(hashesOverride) {
  return async function (url) {
    const name = String(url).replace(/^\.\//, "").split("?")[0].split("/").pop();
    if (name === "hashes.json" && hashesOverride) {
      return responseFrom(Buffer.from(JSON.stringify(hashesOverride)));
    }
    const file = path.join(PAGE, name);
    if (!fs.existsSync(file)) {
      return { ok: false, status: 404, arrayBuffer: async function () { return new ArrayBuffer(0); } };
    }
    return responseFrom(fs.readFileSync(file));
  };
}

class El {
  constructor(tag, ids) {
    this.tagName = String(tag).toUpperCase();
    this.ids = ids;
    this.children = [];
    this.parent = null;
    this.className = "";
    this.hidden = false;
    this.disabled = false;
    this.type = "";
    this.value = "";
    this._id = "";
    this._text = "";
    this._listeners = {};
    this.attributes = {};
  }
  set id(value) {
    this._id = value;
    if (this.ids && value) this.ids.set(value, this);
  }
  get id() {
    return this._id;
  }
  set textContent(value) {
    this._text = value == null ? "" : String(value);
    this.children = [];
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this.children.map(function (child) { return child.textContent; }).join("");
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  append() {
    for (let i = 0; i < arguments.length; i += 1) {
      const node = arguments[i];
      node.parent = this;
      this.children.push(node);
    }
  }
  insertAdjacentElement(position, node) {
    if (!this.parent) throw new Error("insertAdjacentElement without a parent");
    const index = this.parent.children.indexOf(this);
    if (position !== "beforebegin") throw new Error("unsupported position " + position);
    this.parent.children.splice(index, 0, node);
    node.parent = this.parent;
    return node;
  }
  addEventListener(type, fn) {
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(fn);
  }
  click() {
    const list = (this._listeners.click || []).slice();
    for (const fn of list) fn();
  }
  remove() {
    if (!this.parent) return;
    const index = this.parent.children.indexOf(this);
    if (index >= 0) this.parent.children.splice(index, 1);
    this.parent = null;
  }
  select() {}
}

function makeDocument() {
  const ids = new Map();
  const document = {
    body: new El("body", ids),
    createElement: function (tag) { return new El(tag, ids); },
    getElementById: function (id) { return ids.get(id) || null; },
    execCommand: function () { return false; },
  };
  function add(tag, id, parent, extra) {
    const node = new El(tag, ids);
    if (id) node.id = id;
    if (extra) Object.assign(node, extra);
    parent.append(node);
    return node;
  }
  add("p", "compiler", document.body);
  add("p", "files", document.body);
  add("p", "wallet", document.body);
  add("p", "message", document.body);
  const review = add("section", "review", document.body, { hidden: true });
  add("div", "review-body", review);
  const reviewActions = add("div", "", review);
  add("button", "sign", reviewActions, { disabled: true, type: "button" });
  const actions = add("div", "", document.body);
  add("button", "deploy", actions, { disabled: true, type: "button" });
  add("button", "reset", actions, { type: "button" });
  add("ol", "steps", document.body);
  const results = add("section", "results", document.body, { hidden: true });
  const table = add("table", "", results);
  add("tbody", "summary", table);
  const downloadActions = add("div", "", results);
  add("button", "download", downloadActions, { type: "button" });
  return document;
}

function makeStorage(initial) {
  const map = new Map();
  if (initial) {
    for (const key of Object.keys(initial)) map.set(key, initial[key]);
  }
  return {
    getItem: function (key) { return map.has(key) ? map.get(key) : null; },
    setItem: function (key, value) { map.set(key, String(value)); },
    removeItem: function (key) { map.delete(key); },
    dump: function () { return Object.fromEntries(map.entries()); },
  };
}

function makeEthereum(url, options) {
  const sent = [];
  const calls = [];
  return {
    sent: sent,
    calls: calls,
    on: function () {},
    request: async function (payload) {
      const method = payload.method;
      const params = payload.params || [];
      calls.push(method);
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [ACCOUNT];
      const response = await realFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params }),
      });
      const json = await response.json();
      if (json.error) {
        const error = new Error(json.error.message || method + " failed");
        error.code = json.error.code;
        error.error = json.error;
        throw error;
      }
      if (method === "eth_getTransactionByHash" && options && options.stripChainId && json.result) {
        delete json.result.chainId;
      }
      if (method === "eth_sendTransaction") {
        sent.push({ params: params, result: json.result });
      }
      return json.result;
    },
  };
}

function makeContext(document, ethereum, storage, hashesOverride) {
  const sandbox = {
    console: console,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    queueMicrotask: queueMicrotask,
    TextDecoder: TextDecoder,
    TextEncoder: TextEncoder,
    URL: URL,
    crypto: globalThis.crypto,
    BigInt: BigInt,
    Math: Math,
    Date: Date,
    JSON: JSON,
    Number: Number,
    String: String,
    Boolean: Boolean,
    Array: Array,
    Object: Object,
    Promise: Promise,
    Map: Map,
    Set: Set,
    WeakMap: WeakMap,
    WeakSet: WeakSet,
    Symbol: Symbol,
    Error: Error,
    TypeError: TypeError,
    RangeError: RangeError,
    Uint8Array: Uint8Array,
    ArrayBuffer: ArrayBuffer,
    DataView: DataView,
    parseInt: parseInt,
    parseFloat: parseFloat,
    isFinite: isFinite,
    isNaN: isNaN,
    decodeURIComponent: decodeURIComponent,
    encodeURIComponent: encodeURIComponent,
    atob: atob,
    btoa: btoa,
    requestAnimationFrame: function (cb) { return setTimeout(function () { cb(Date.now()); }, 0); },
    cancelAnimationFrame: function (id) { clearTimeout(id); },
    document: document,
    ethereum: ethereum,
    localStorage: storage,
    ethers: ethers,
    navigator: { clipboard: { writeText: async function () {} } },
    fetch: makeFetch(hashesOverride),
    confirm: function () { return true; },
    prompt: function (_label, value) { return value || ""; },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  return sandbox;
}

async function boot(options) {
  const document = makeDocument();
  const storage = makeStorage(options.storage || null);
  const ethereum = options.ethereum || makeEthereum(options.url, options);
  const sandbox = makeContext(document, ethereum, storage, options.hashesOverride || null);
  vm.runInContext(fs.readFileSync(path.join(PAGE, "deploy.js"), "utf8"), sandbox, { filename: "deploy.js" });
  const start = Date.now();
  let compiler = "";
  let message = "";
  let wallet = "";
  while (Date.now() - start < 20000) {
    compiler = document.getElementById("compiler").textContent;
    message = document.getElementById("message").textContent;
    wallet = document.getElementById("wallet").textContent;
    if (compiler.includes("solc") && wallet) break;
    if (message && !compiler.includes("solc")) break;
    await sleep(20);
  }
  const files = document.getElementById("files").textContent;
  if (!compiler.includes("solc")) {
    if (options.expectInitError) {
      return { sandbox: sandbox, document: document, ethereum: ethereum, storage: storage, initError: message };
    }
    throw new Error("init failed\ncompiler: " + compiler + "\nfiles: " + files + "\nwallet: " + wallet + "\nmessage: " + message);
  }
  return { sandbox: sandbox, document: document, ethereum: ethereum, storage: storage, initError: "" };
}

function watchSignatures(document, reviews) {
  const timer = setInterval(function () {
    const sign = document.getElementById("sign");
    const review = document.getElementById("review");
    const body = document.getElementById("review-body");
    if (!sign || sign.disabled || !review || review.hidden || !body) return;
    reviews.push(body.textContent);
    sign.click();
  }, 15);
  return function () { clearInterval(timer); };
}

async function waitForMessage(document, pattern, ms) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const message = document.getElementById("message").textContent;
    if (pattern.test(message)) return message;
    await sleep(40);
  }
  throw new Error("Timed out waiting for " + pattern + ". Message: " + document.getElementById("message").textContent + " Wallet: " + document.getElementById("wallet").textContent);
}

function creationHash(bytecode) {
  if (/^0x[0-9a-fA-F]+$/.test(bytecode)) return ethers.keccak256(bytecode);
  return ethers.keccak256(ethers.toUtf8Bytes(bytecode));
}

function linkBytecode(contract, libraryAddress) {
  const placeholder = contract.linkPlaceholder;
  const bare = ethers.getAddress(libraryAddress).slice(2).toLowerCase();
  const body = contract.bytecode.slice(2).split(placeholder).join(bare);
  return "0x" + body;
}

function constructorArgs(step, addresses, network) {
  if (step.id === "factory" || step.id === "nftDescriptor") return [];
  if (step.id === "swapRouter" || step.id === "quoterV2") return [addresses.factory, network.weth];
  if (step.id === "tokenDescriptor") return [network.weth, network.label];
  if (step.id === "positionManager") return [addresses.factory, network.weth, addresses.tokenDescriptor];
  throw new Error("unknown step " + step.id);
}

function expectedInitCode(bytecodeFile, step, addresses, network) {
  const contract = bytecodeFile.contracts.find(function (item) { return item.id === step.id; });
  let bytecode = contract.bytecode;
  if (step.link) bytecode = linkBytecode(contract, addresses.nftDescriptor);
  if (step.types.length === 0) return bytecode;
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(step.types, constructorArgs(step, addresses, network));
  return bytecode + encoded.slice(2);
}

function paddedAddress(address) {
  return address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

function loadArtifact(step) {
  const file = path.join(ROOT, "out", "v3", step.artifact);
  assert(fs.existsSync(file), "Missing " + file + ". Run forge build --profile v3 from the repository root.");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function runtimeTemplate(step, libraryAddress) {
  const artifact = loadArtifact(step);
  let object = artifact.deployedBytecode.object;
  if (step.link) {
    const contract = JSON.parse(fs.readFileSync(path.join(PAGE, "bytecode.json"), "utf8")).contracts.find(function (item) {
      return item.id === step.id;
    });
    object = object.split(contract.linkPlaceholder).join(libraryAddress.slice(2).toLowerCase());
    assert(!object.includes("__$"), step.name + " artifact still has a link placeholder");
  }
  return {
    hex: (object.startsWith("0x") ? object.slice(2) : object).toLowerCase(),
    refs: artifact.deployedBytecode.immutableReferences || {},
  };
}

function zeroImmutables(codeHex, refs) {
  const bytes = Buffer.from(codeHex.replace(/^0x/, ""), "hex");
  const values = [];
  for (const sites of Object.values(refs)) {
    for (const site of sites) {
      values.push(bytes.subarray(site.start, site.start + site.length).toString("hex"));
      bytes.fill(0, site.start, site.start + site.length);
    }
  }
  return { hex: bytes.toString("hex"), values: values };
}

async function ethCall(url, to, iface, fn, args) {
  const data = iface.encodeFunctionData(fn, args || []);
  const result = await rpc(url, "eth_call", [{ to: to, data: data }, "latest"]);
  return iface.decodeFunctionResult(fn, result);
}

async function sendCall(url, from, to, iface, fn, args, value) {
  const tx = { from: from, to: to, data: iface.encodeFunctionData(fn, args || []) };
  if (value != null) tx.value = ethers.toQuantity(value);
  const hash = await rpc(url, "eth_sendTransaction", [tx]);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const receipt = await rpc(url, "eth_getTransactionReceipt", [hash]);
    if (receipt) {
      assert(receipt.status === "0x1", fn + " reverted: " + hash);
      return receipt;
    }
    await sleep(50);
  }
  throw new Error("no receipt for " + fn);
}

async function compileTestToken() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v3-token-"));
  fs.writeFileSync(path.join(dir, "foundry.toml"), "[profile.default]\nsrc = \".\"\nout = \"out\"\nsolc = \"0.7.6\"\nauto_detect_solc = false\noptimizer = true\nevm_version = \"istanbul\"\nbytecode_hash = \"none\"\n");
  fs.copyFileSync(path.join(HERE, "TestToken.sol"), path.join(dir, "TestToken.sol"));
  await new Promise(function (resolve, reject) {
    const child = spawn(findBin("forge"), ["build"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    child.stdout.on("data", function (chunk) { log += chunk.toString(); });
    child.stderr.on("data", function (chunk) { log += chunk.toString(); });
    child.on("exit", function (code) {
      if (code === 0) resolve();
      else reject(new Error("forge build TestToken failed\n" + log));
    });
  });
  const artifact = JSON.parse(fs.readFileSync(path.join(dir, "out", "TestToken.sol", "TestToken.json"), "utf8"));
  const bytecode = artifact.bytecode.object.startsWith("0x") ? artifact.bytecode.object : "0x" + artifact.bytecode.object;
  fs.rmSync(dir, { recursive: true, force: true });
  return bytecode;
}

async function deployContract(url, bytecode) {
  const hash = await rpc(url, "eth_sendTransaction", [{ from: ACCOUNT, data: bytecode }]);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const receipt = await rpc(url, "eth_getTransactionReceipt", [hash]);
    if (receipt) {
      assert(receipt.status === "0x1", "contract creation reverted");
      return ethers.getAddress(receipt.contractAddress);
    }
    await sleep(50);
  }
  throw new Error("token deployment had no receipt");
}

function poolAddress(factory, token0, token1, fee) {
  const salt = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "address", "uint24"], [token0, token1, fee]));
  const digest = ethers.keccak256(ethers.concat(["0xff", factory, salt, POOL_INIT_CODE_HASH]));
  return ethers.getAddress("0x" + digest.slice(-40));
}

async function exercisePool(url, deployed) {
  const tokenBytecode = await compileTestToken();
  const tokenA = await deployContract(url, tokenBytecode);
  const tokenB = await deployContract(url, tokenBytecode);
  const token0 = tokenA.toLowerCase() < tokenB.toLowerCase() ? tokenA : tokenB;
  const token1 = token0 === tokenA ? tokenB : tokenA;
  const minted = 1000000n * 10n ** 18n;
  const lpAmount = 1000n * 10n ** 18n;
  const amountIn = 10n ** 18n;
  const tokenIface = new ethers.Interface([
    "function mint(address,uint256)",
    "function approve(address,uint256) returns (bool)",
    "function balanceOf(address) view returns (uint256)",
  ]);
  await sendCall(url, ACCOUNT, token0, tokenIface, "mint", [ACCOUNT, minted]);
  await sendCall(url, ACCOUNT, token1, tokenIface, "mint", [ACCOUNT, minted]);
  const factoryIface = new ethers.Interface([
    "function createPool(address,address,uint24) returns (address)",
    "function getPool(address,address,uint24) view returns (address)",
    "function owner() view returns (address)",
    "function feeAmountTickSpacing(uint24) view returns (int24)",
  ]);
  const owner = await ethCall(url, deployed.factory, factoryIface, "owner");
  assert(ethers.getAddress(owner[0]) === ACCOUNT, "factory owner is " + owner[0]);
  for (const [fee, spacing] of [[500, 10], [3000, 60], [10000, 200]]) {
    const got = await ethCall(url, deployed.factory, factoryIface, "feeAmountTickSpacing", [fee]);
    assert(Number(got[0]) === spacing, "fee " + fee + " spacing " + got[0]);
  }
  await sendCall(url, ACCOUNT, deployed.factory, factoryIface, "createPool", [token0, token1, 3000]);
  const pool = ethers.getAddress((await ethCall(url, deployed.factory, factoryIface, "getPool", [token0, token1, 3000]))[0]);
  const predicted = poolAddress(deployed.factory, token0, token1, 3000);
  assert(pool === predicted, "pool " + pool + " != CREATE2 " + predicted);
  const poolIface = new ethers.Interface([
    "function initialize(uint160)",
    "function liquidity() view returns (uint128)",
  ]);
  const sqrtPrice = 1n << 96n;
  await sendCall(url, ACCOUNT, pool, poolIface, "initialize", [sqrtPrice]);
  const block = await rpc(url, "eth_getBlockByNumber", ["latest", false]);
  const deadline = BigInt(block.timestamp) + 1200n;
  await sendCall(url, ACCOUNT, token0, tokenIface, "approve", [deployed.positionManager, lpAmount]);
  await sendCall(url, ACCOUNT, token1, tokenIface, "approve", [deployed.positionManager, lpAmount]);
  const npmIface = new ethers.Interface([
    "function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline)) payable returns (uint256 tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)",
    "function ownerOf(uint256) view returns (address)",
  ]);
  await sendCall(url, ACCOUNT, deployed.positionManager, npmIface, "mint", [[
    token0, token1, 3000, -887220, 887220, lpAmount, lpAmount, 0, 0, ACCOUNT, deadline,
  ]]);
  const liquidity = await ethCall(url, pool, poolIface, "liquidity");
  assert(liquidity[0] > 0n, "pool liquidity is zero");
  const positionOwner = await ethCall(url, deployed.positionManager, npmIface, "ownerOf", [1]);
  assert(ethers.getAddress(positionOwner[0]) === ACCOUNT, "position owner mismatch");
  const quoterIface = new ethers.Interface([
    "function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)",
  ]);
  const quoted = await ethCall(url, deployed.quoterV2, quoterIface, "quoteExactInputSingle", [[
    token0, token1, amountIn, 3000, 0,
  ]]);
  assert(quoted[0] > 0n, "quote returned zero");
  const before = (await ethCall(url, token1, tokenIface, "balanceOf", [ACCOUNT]))[0];
  await sendCall(url, ACCOUNT, token0, tokenIface, "approve", [deployed.swapRouter, amountIn]);
  const routerIface = new ethers.Interface([
    "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)",
  ]);
  await sendCall(url, ACCOUNT, deployed.swapRouter, routerIface, "exactInputSingle", [[
    token0, token1, 3000, ACCOUNT, deadline, amountIn, 0, 0,
  ]]);
  const after = (await ethCall(url, token1, tokenIface, "balanceOf", [ACCOUNT]))[0];
  const swapped = after - before;
  assert(swapped === quoted[0], "swap " + swapped.toString() + " != quote " + quoted[0].toString());
  assert(swapped > 0n, "swap returned zero");
  return {
    pool: pool,
    predicted: predicted,
    liquidity: liquidity[0].toString(),
    quoted: quoted[0].toString(),
    swapped: swapped.toString(),
    token0: token0,
    token1: token1,
  };
}

async function verifyDeployment(url, network, ethereum) {
  assert(ethereum.sent.length === 6, "expected 6 transactions, got " + ethereum.sent.length);
  const bytecodeFile = JSON.parse(fs.readFileSync(path.join(PAGE, "bytecode.json"), "utf8"));
  const addresses = {};
  const sent = [];
  for (let index = 0; index < STEPS.length; index += 1) {
    const step = STEPS[index];
    const tx = ethereum.sent[index];
    const params = tx.params[0];
    const data = params.data || params.input;
    const expected = expectedInitCode(bytecodeFile, step, addresses, network);
    assert(typeof data === "string" && data.toLowerCase() === expected.toLowerCase(), step.name + " init code does not match the independent encoding");
    assert(params.to == null, step.name + " transaction has a recipient");
    assert(ethers.getAddress(params.from) === ACCOUNT, step.name + " sender mismatch");
    if (params.chainId != null) {
      assert(BigInt(params.chainId) === BigInt(network.chainId), step.name + " chainId " + params.chainId);
    }
    const review = tx.review || "";
    assert(review.includes(network.name), step.name + " review missing network");
    assert(review.includes("Chain ID " + network.chainId), step.name + " review missing chain id");
    assert(review.includes(step.title), step.name + " review missing contract");
    assert(review.includes(network.weth), step.name + " review missing WETH");
    const hash = ethers.keccak256(data);
    assert(review.includes(hash), step.name + " review missing init code hash " + hash);
    const receipt = await rpc(url, "eth_getTransactionReceipt", [tx.result]);
    assert(receipt && receipt.status === "0x1", step.name + " was not successful");
    const address = ethers.getAddress(receipt.contractAddress);
    addresses[step.id] = address;
    let code = await rpc(url, "eth_getCode", [address, "latest"]);
    const template = runtimeTemplate(step, addresses.nftDescriptor);
    assert((code.length - 2) / 2 === step.runtimeBytes, step.name + " runtime size " + ((code.length - 2) / 2));
    if (step.id === "nftDescriptor") {
      assert(code.toLowerCase().startsWith("0x73"), "NFTDescriptor runtime is missing its leading PUSH20");
      const embedded = code.slice(4, 44).toLowerCase();
      assert(embedded === address.slice(2).toLowerCase(), "NFTDescriptor runtime does not contain its own address");
      const bytes = Buffer.from(code.slice(2), "hex");
      bytes.fill(0, 1, 21);
      code = "0x" + bytes.toString("hex");
    }
    const zeroed = zeroImmutables(code, template.refs);
    assert(zeroed.hex === template.hex, step.name + " runtime bytecode does not match the compiler artifact");
    if (step.weth) {
      const needle = paddedAddress(network.weth);
      assert(zeroed.values.includes(needle), step.name + " runtime immutables do not contain WETH");
    }
    sent.push({ name: step.name, address: address, txHash: tx.result, initCodeHash: hash });
  }
  const view = new ethers.Interface([
    "function WETH9() view returns (address)",
    "function factory() view returns (address)",
    "function nativeCurrencyLabel() view returns (string)",
    "function nativeCurrencyLabelBytes() view returns (bytes32)",
  ]);
  for (const id of ["swapRouter", "positionManager", "quoterV2", "tokenDescriptor"]) {
    const weth = await ethCall(url, addresses[id], view, "WETH9");
    assert(ethers.getAddress(weth[0]) === network.weth, id + " WETH9 is " + weth[0]);
  }
  for (const id of ["swapRouter", "positionManager", "quoterV2"]) {
    const factory = await ethCall(url, addresses[id], view, "factory");
    assert(ethers.getAddress(factory[0]) === addresses.factory, id + " factory mismatch");
  }
  const label = await ethCall(url, addresses.tokenDescriptor, view, "nativeCurrencyLabel");
  const labelBytes = await ethCall(url, addresses.tokenDescriptor, view, "nativeCurrencyLabelBytes");
  assert(label[0] === "ETH", "native label is " + label[0]);
  assert(labelBytes[0].toLowerCase() === network.label.toLowerCase(), "native label bytes mismatch");
  const wethCode = await rpc(url, "eth_getCode", [network.weth, "latest"]);
  assert(wethCode && wethCode !== "0x" && wethCode.length > 2, "canonical WETH has no code on the fork");
  const symbol = await ethCall(url, network.weth, new ethers.Interface(["function symbol() view returns (string)"]), "symbol");
  assert(symbol[0] === "WETH", "canonical WETH symbol is " + symbol[0]);
  const pool = await exercisePool(url, addresses);
  return { contracts: sent, pool: pool, wethSymbol: symbol[0] };
}

function attachReviews(ethereum, reviews) {
  const original = ethereum.request;
  ethereum.request = async function (payload) {
    const result = await original(payload);
    if (payload.method === "eth_sendTransaction") {
      const last = ethereum.sent[ethereum.sent.length - 1];
      last.review = reviews[reviews.length - 1] || "";
    }
    return result;
  };
  return ethereum;
}

async function runDeploy(url, network, options) {
  const reviews = [];
  const booted = await boot({
    url: url,
    storage: options && options.storage,
    stripChainId: options && options.stripChainId,
    hashesOverride: options && options.hashesOverride,
  });
  attachReviews(booted.ethereum, reviews);
  const stop = watchSignatures(booted.document, reviews);
  try {
    const deploy = booted.document.getElementById("deploy");
    const wallet = booted.document.getElementById("wallet").textContent;
    assert(!deploy.disabled, "Deploy all is disabled. Wallet: " + wallet + " Message: " + booted.document.getElementById("message").textContent);
    deploy.click();
    const message = await waitForMessage(booted.document, /All six contracts are deployed|Signing is blocked|Wrong network|does not match/, 180000);
    assert(/All six contracts are deployed/.test(message), message);
    assert(message.includes(network.name), message);
    const verified = await verifyDeployment(url, network, booted.ethereum);
    assert(reviews.length === 6, "expected 6 reviews, got " + reviews.length);
    return { message: message, storage: booted.storage.dump(), verified: verified, reviews: reviews.length };
  } finally {
    stop();
  }
}

async function runRefusal(chainId) {
  return withAnvil(["--chain-id", String(chainId), "--accounts", "1"], async function (url) {
    const booted = await boot({ url: url });
    const wallet = booted.document.getElementById("wallet").textContent;
    const deploy = booted.document.getElementById("deploy");
    const sign = booted.document.getElementById("sign");
    assert(wallet.includes("chain ID " + chainId), "wallet text: " + wallet);
    assert(wallet.includes("Base") && wallet.includes("8453") && wallet.includes("Ethereum"), wallet);
    assert(deploy.disabled, "Deploy all should be disabled on chain " + chainId);
    assert(sign.disabled, "Sign should be disabled on chain " + chainId);
    deploy.click();
    await sleep(1000);
    const message = booted.document.getElementById("message").textContent;
    assert(message.includes("chain ID " + chainId), "message: " + message);
    assert(message.includes("Base") && message.includes("Ethereum"), message);
    assert(booted.ethereum.sent.length === 0, "a transaction was sent on chain " + chainId);
    assert(!booted.ethereum.calls.includes("eth_sendTransaction"), "eth_sendTransaction was called on chain " + chainId);
    return { chainId: chainId, wallet: wallet, message: message, transactions: 0 };
  });
}

async function runBadHashes(kind) {
  const manifest = JSON.parse(fs.readFileSync(path.join(PAGE, "hashes.json"), "utf8"));
  const tweaked = JSON.parse(JSON.stringify(manifest));
  if (kind === "file") tweaked.files["deploy.js"] = "0".repeat(64);
  if (kind === "bytecode") tweaked.creationBytecodeKeccak256.factory = "0x" + "11".repeat(32);
  const ethereum = {
    sent: [],
    calls: [],
    on: function () {},
    request: async function (payload) {
      ethereum.calls.push(payload.method);
      if (payload.method === "eth_chainId") return "0x1";
      if (payload.method === "eth_accounts" || payload.method === "eth_requestAccounts") return [ACCOUNT];
      if (payload.method === "eth_sendTransaction") {
        ethereum.sent.push(payload);
        throw new Error("transaction sent despite a bad hash");
      }
      throw new Error("unexpected RPC " + payload.method);
    },
  };
  const booted = await boot({ ethereum: ethereum, hashesOverride: tweaked, expectInitError: true });
  const message = booted.initError || booted.document.getElementById("message").textContent;
  assert(/does not match hashes\.json/.test(message), "bad " + kind + " message: " + message);
  assert(booted.document.getElementById("deploy").disabled, "deploy enabled after bad " + kind);
  assert(booted.document.getElementById("sign").disabled, "sign enabled after bad " + kind);
  assert(ethereum.sent.length === 0, "transaction sent after bad " + kind);
  return { kind: kind, message: message };
}

async function resumeWithoutChainId(url, network, previous) {
  const stored = JSON.parse(JSON.stringify(previous));
  const key = "sonevibe.uniswap-v3.v2." + network.chainId;
  const state = JSON.parse(stored[key]);
  state.steps.quoterV2.address = null;
  stored[key] = JSON.stringify(state);
  const reviews = [];
  const booted = await boot({ url: url, storage: stored, stripChainId: true });
  attachReviews(booted.ethereum, reviews);
  const stop = watchSignatures(booted.document, reviews);
  try {
    booted.document.getElementById("deploy").click();
    const message = await waitForMessage(booted.document, /All six contracts are deployed|Signing is blocked|does not match|invalid|not found/, 120000);
    assert(/All six contracts are deployed/.test(message), "resume failed: " + message);
    assert(booted.ethereum.sent.length === 0, "resume sent a new transaction");
    const restored = JSON.parse(booted.storage.dump()[key]);
    assert(restored.steps.quoterV2.address, "quoter address was not restored");
    assert(restored.steps.quoterV2.txHash === state.steps.quoterV2.txHash, "resume changed the transaction hash");
    return { message: message, transactions: 0, quoter: restored.steps.quoterV2.address };
  } finally {
    stop();
  }
}

function assertV1Untouched() {
  const out = {};
  for (const name of Object.keys(V1_SHA256)) {
    const got = sha256File(path.join(ROOT, "tools", "v3-deployer", name));
    assert(got === V1_SHA256[name], "v1 " + name + " changed: " + got);
    out[name] = got;
  }
  return out;
}

function assertNoSecrets() {
  const deploy = fs.readFileSync(path.join(PAGE, "deploy.js"), "utf8");
  assert(!deploy.includes("PINNED_CREATION_HASH"), "deploy.js still embeds PINNED_CREATION_HASH");
  assert(!/privateKey|PRIVATE_KEY|mnemonic|new ethers\.Wallet/i.test(deploy), "deploy.js contains a signing secret");
  const page = fs.readFileSync(path.join(PAGE, "index.html"), "utf8");
  assert(!/https?:|wss?:/.test(page) && !/https?:|wss?:/.test(deploy), "page references a remote URL");
  const manifest = JSON.parse(fs.readFileSync(path.join(PAGE, "hashes.json"), "utf8"));
  assert(manifest.poolInitCodeHash === POOL_INIT_CODE_HASH, "pool init code hash changed");
}

async function main() {
  const report = { v1: assertV1Untouched() };
  assertNoSecrets();
  console.log("v1 deployer hashes unchanged");
  report.refusal56 = await runRefusal(56);
  console.log("chain 56 refused:", report.refusal56.message);
  report.refusal999 = await runRefusal(999);
  console.log("chain 999 refused:", report.refusal999.message);
  report.badFile = await runBadHashes("file");
  report.badBytecode = await runBadHashes("bytecode");
  console.log("bad hashes blocked:", report.badFile.message, "|", report.badBytecode.message);

  for (const key of ["base", "ethereum"]) {
    const network = NETWORKS[key];
    const forkUrl = await firstRpc(network.rpcs, network.chainId);
    console.log("forking", network.name, "from", forkUrl);
    report[key] = await withAnvil([
      "--fork-url", forkUrl,
      "--chain-id", String(network.chainId),
      "--accounts", "1",
      "--balance", "10000",
      "--gas-limit", "30000000",
    ], async function (url) {
      const chain = Number(BigInt(await rpc(url, "eth_chainId", [])));
      assert(chain === network.chainId, "anvil chain id " + chain);
      const deployed = await runDeploy(url, network);
      console.log(network.name, "deployed", deployed.verified.contracts.map(function (item) {
        return item.name + " " + item.address;
      }).join(", "));
      console.log(network.name, "pool", deployed.verified.pool.pool, "quote", deployed.verified.pool.quoted, "swap", deployed.verified.pool.swapped);
      let resume = null;
      if (key === "base") {
        resume = await resumeWithoutChainId(url, network, deployed.storage);
        console.log("base resume without tx chainId:", resume.message);
      }
      return {
        fork: forkUrl,
        chainId: chain,
        weth: network.weth,
        message: deployed.message,
        contracts: deployed.verified.contracts,
        pool: deployed.verified.pool,
        wethSymbol: deployed.verified.wethSymbol,
        resume: resume,
      };
    });
  }
  console.log("RESULT " + JSON.stringify(report, null, 2));
}

main().catch(function (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
