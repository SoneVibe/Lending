import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const page = path.join(root, "tools/v3-deployer-v4");
const v3 = path.join(root, "tools/v3-deployer-v3");
const require = createRequire(path.join(page, "deploy.js"));
const ethers = require(path.join(page, "ethers-6.17.0.umd.min.js"));
const ACCOUNT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const MAINNET_WETH = "0xaf905e66038EcE89e03D843B35a11D262053B630";
const EXPECTED_WETH_CODE_HASH = "0x7b89c60dc2917a55af4499bf906826594d914a3c4bedaee042ae49960a414aa1";
const WDOT_CODE = fs.readFileSync(path.join(page, "test/wdot-runtime.hex"), "utf8").trim();
const DUMMY_CODE = "0x60016000f3";

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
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
    this.readOnly = false;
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
  get id() { return this._id; }
  set textContent(value) {
    this._text = value == null ? "" : String(value);
    this.children = [];
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this.children.map(function (child) { return child.textContent; }).join("");
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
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
  add("input", "weth", document.body, { readOnly: true, value: "" });
  add("p", "weth-status", document.body);
  add("p", "testnet-banner", document.body, {
    hidden: true,
    className: "error",
    textContent: "TESTNET. Paseo Hub Testnet (chain ID 420420417) is only for White Hat's testnet gate. Use a throwaway testnet wallet. Never use the mainnet deployer key.",
  });
  const review = add("section", "review", document.body, { hidden: true });
  add("div", "review-body", review);
  add("button", "sign", review, { disabled: true, type: "button" });
  add("button", "deploy", document.body, { disabled: true, type: "button" });
  add("button", "reset", document.body, { type: "button" });
  add("ol", "steps", document.body);
  const verify = add("section", "verify", document.body, { hidden: true });
  add("div", "verify-list", verify);
  const results = add("section", "results", document.body, { hidden: true });
  add("tbody", "summary", results);
  add("button", "download", results, { type: "button" });
  return document;
}

function makeStorage() {
  const map = new Map();
  return {
    getItem: function (key) { return map.has(key) ? map.get(key) : null; },
    setItem: function (key, value) { map.set(key, String(value)); },
    removeItem: function (key) { map.delete(key); },
  };
}

function responseFrom(bytes) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return {
    ok: true,
    status: 200,
    arrayBuffer: async function () { return copy.buffer; },
  };
}

async function boot(ethereum, hooks) {
  const document = makeDocument();
  const sandbox = {
    console,
    crypto: globalThis.crypto,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    BigInt,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: function (fn) { return setTimeout(function () { fn(Date.now()); }, 0); },
    cancelAnimationFrame: function (id) { clearTimeout(id); },
    navigator: { clipboard: { writeText: async function () {} } },
    localStorage: makeStorage(),
    fetch: async function (url) {
      const name = String(url).replace(/^\.\//, "").split("?")[0].split("/").pop();
      const file = path.join(page, name);
      if (!fs.existsSync(file)) return { ok: false, status: 404, arrayBuffer: async function () { return new ArrayBuffer(0); } };
      return responseFrom(fs.readFileSync(file));
    },
    document,
    ethers,
    URL,
    Blob,
    confirm: function () { return true; },
    prompt: function (_label, value) { return value || ""; },
    V4_TEST_HOOKS: hooks || null,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.ethereum = ethereum;
  sandbox.window.ethereum = ethereum;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(page, "deploy.js"), "utf8"), sandbox, { filename: "deploy.js" });
  const started = Date.now();
  while (Date.now() - started < 8000) {
    const files = document.getElementById("files").textContent;
    const message = document.getElementById("message").textContent;
    const wallet = document.getElementById("wallet").textContent;
    if (files.includes("Loaded files match") && wallet) {
      return { document, sandbox, hooks: hooks || null };
    }
    if (message && document.getElementById("message").className === "error" && !files.includes("Loaded files match")) {
      throw new Error(message);
    }
    await sleep(20);
  }
  throw new Error("boot timeout " + document.getElementById("message").textContent + " " + document.getElementById("wallet").textContent);
}

function mockEthereum(options) {
  const calls = [];
  const sent = [];
  const listeners = {};
  let chainId = options.chainId;
  const ethereum = {
    calls,
    sent,
    listeners,
    on: function (event, fn) {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(fn);
    },
    request: async function (payload) {
      const method = payload.method;
      calls.push(method + ":" + JSON.stringify(payload.params || []));
      if (method === "eth_chainId") return chainId;
      if (method === "eth_accounts" || method === "eth_requestAccounts") return options.accounts || [];
      if (method === "eth_getCode") {
        const address = ethers.getAddress(payload.params[0]);
        if (options.onCode) return options.onCode(address);
        return "0x";
      }
      if (method === "eth_estimateGas") {
        if (options.estimateError) throw options.estimateError;
        return options.estimate || "0x100000";
      }
      if (method === "eth_sendTransaction") {
        sent.push(payload);
        throw new Error("eth_sendTransaction should not run in this test");
      }
      if (options.rpc) return options.rpc(payload);
      throw new Error("unexpected " + method);
    },
  };
  ethereum.setChain = function (next) { chainId = next; };
  return ethereum;
}

test("bytecode, ethers, and hashes.json match the v3 pins", () => {
  for (const name of ["bytecode.json", "ethers-6.17.0.umd.min.js"]) {
    const digest = sha256(path.join(page, name));
    assert.equal(digest, sha256(path.join(v3, name)));
  }
  assert.equal(sha256(path.join(page, "bytecode.json")), "479525f41bf7822e53fdb0e9e101be26e74bfa2e26f95170a6830218f6854ba2");
  assert.equal(sha256(path.join(page, "ethers-6.17.0.umd.min.js")), "532950515fd29ae9f7a21ceb2b68100815024d7944c3d5a92246d5b900bd703b");
  const manifest = JSON.parse(fs.readFileSync(path.join(page, "hashes.json"), "utf8"));
  const expectedNames = ["README.md", "bytecode.json", "deploy.js", "ethers-6.17.0.umd.min.js", "index.html"];
  assert.deepEqual(Object.keys(manifest.files).sort(), expectedNames.slice().sort());
  for (const name of expectedNames) assert.equal(sha256(path.join(page, name)), manifest.files[name]);
  const v3Manifest = JSON.parse(fs.readFileSync(path.join(v3, "hashes.json"), "utf8"));
  assert.deepEqual(manifest.creationBytecodeKeccak256, v3Manifest.creationBytecodeKeccak256);
  assert.equal(manifest.poolInitCodeHash, v3Manifest.poolInitCodeHash);
  assert.equal(ethers.keccak256(WDOT_CODE), EXPECTED_WETH_CODE_HASH);
  const syntax = spawnSync(process.execPath, ["--check", path.join(page, "deploy.js")], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);
});

test("only Polkadot Hub and Paseo are accepted", async () => {
  const cases = [
    ["0x190f1b43", /Polkadot Hub \(chain ID 420420419\).*WDOT 0xaf905e66038EcE89e03D843B35a11D262053B630/],
    ["0x190f1b41", /TESTNET Paseo Hub Testnet \(chain ID 420420417\)/],
    ["0x38", /Wrong network \(chain ID 56\)\. BNB Chain is refused/],
    ["0x2105", /Wrong network \(chain ID 8453\)\. Base is refused/],
    ["0x74c", /Wrong network \(chain ID 1868\)\. Soneium is refused/],
    ["0x250", /Wrong network \(chain ID 592\)\. Astar is refused/],
    ["0x1", /Wrong network \(chain ID 1\)\. Ethereum is refused/],
  ];
  for (const [chainId, pattern] of cases) {
    const booted = await boot(mockEthereum({ chainId }));
    const wallet = booted.document.getElementById("wallet").textContent;
    assert.match(wallet, pattern);
    const input = booted.document.getElementById("weth");
    if (chainId === "0x190f1b43") {
      assert.equal(input.disabled, true);
      assert.equal(input.readOnly, true);
      assert.equal(input.value, MAINNET_WETH);
      assert.equal(booted.document.getElementById("testnet-banner").hidden, true);
    } else if (chainId === "0x190f1b41") {
      assert.equal(input.disabled, false);
      assert.equal(input.readOnly, false);
      assert.equal(booted.document.getElementById("testnet-banner").hidden, false);
      assert.match(booted.document.getElementById("testnet-banner").textContent, /throwaway testnet wallet/i);
    }
  }
});

test("the reviewed Polkadot Hub manifest and workflow are active", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "docs/deployments/polkadot-hub.json"), "utf8"));
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/v3-stats-polkadot-hub.yml"), "utf8");
  assert.equal(manifest.contracts.WETH9, MAINNET_WETH);
  assert.equal(manifest.contracts.UniswapV3Factory, "0xB9D946BF202eD69CfBb2a23fAF80f10C05a79949");
  assert.equal(manifest.deployBlock, 24275693);
  assert.equal(manifest.chainId, 420420419);
  assert.equal(manifest.status, undefined);
  assert.equal(manifest.nativeCurrencyLabel, "DOT");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /^\s*schedule:/m);
  assert.match(workflow, /cron: "5 \* \* \* \*"/);
  assert.match(workflow, /sleep 2700/);
  assert.match(workflow, /group: v3-stats-polkadot-hub/);
  assert.equal(workflow.toLowerCase().includes(MAINNET_WETH.toLowerCase()), false);
});

test("WDOT code-hash guard refuses empty or unexpected mainnet bytecode", async () => {
  const hooks = {};
  const booted = await boot(mockEthereum({ chainId: "0x190f1b43", accounts: [ACCOUNT] }), hooks);
  const mainnet = hooks.NETWORKS["420420419"];
  const seen = [];
  booted.document.getElementById("weth").value = "0x0000000000000000000000000000000000000001";
  await assert.rejects(
    () => hooks.assertWethGuard({ async getCode(address) { seen.push(ethers.getAddress(address)); return "0x"; } }, mainnet),
    /no bytecode/
  );
  assert.deepEqual(seen, [MAINNET_WETH]);
  await assert.rejects(
    () => hooks.assertWethGuard({ async getCode() { return DUMMY_CODE; } }, mainnet),
    /does not match/
  );
  const matched = await hooks.assertWethGuard({ async getCode() { return WDOT_CODE; } }, mainnet);
  assert.equal(matched.hashMatch, true);
  assert.equal(matched.codeHash, EXPECTED_WETH_CODE_HASH);
  assert.equal(matched.address, MAINNET_WETH);
});

test("Paseo accepts a checksummed WDOT and only warns on a different runtime hash", async () => {
  const hooks = {};
  const booted = await boot(mockEthereum({ chainId: "0x190f1b41", accounts: [ACCOUNT] }), hooks);
  const paseo = hooks.NETWORKS["420420417"];
  const input = booted.document.getElementById("weth");
  input.value = MAINNET_WETH.toLowerCase();
  await assert.rejects(() => hooks.assertWethGuard({ async getCode() { return DUMMY_CODE; } }, paseo), /checksummed/);
  input.value = ethers.ZeroAddress;
  await assert.rejects(() => hooks.assertWethGuard({ async getCode() { return DUMMY_CODE; } }, paseo), /zero address/);
  input.value = "not an address";
  await assert.rejects(() => hooks.assertWethGuard({ async getCode() { return DUMMY_CODE; } }, paseo), /checksummed/);
  const testWeth = ethers.getAddress("0x1000000000000000000000000000000000000001");
  input.value = testWeth;
  await assert.rejects(() => hooks.assertWethGuard({ async getCode() { return "0x"; } }, paseo), /no bytecode/);
  const warned = await hooks.assertWethGuard({ async getCode() { return DUMMY_CODE; } }, paseo);
  assert.equal(warned.hashMatch, false);
  assert.equal(warned.address, testWeth);
  assert.match(booted.document.getElementById("weth-status").textContent, /Warning: Paseo WDOT/);
  input.value = testWeth;
  const matched = await hooks.assertWethGuard({ async getCode() { return WDOT_CODE; } }, paseo);
  assert.equal(matched.hashMatch, true);
});

test("mainnet guard runs before step 1 and a mid-deploy chain change sends nothing", async () => {
  const empty = mockEthereum({ chainId: "0x190f1b43", accounts: [ACCOUNT], onCode: function () { return "0x"; } });
  const emptyBoot = await boot(empty);
  emptyBoot.document.getElementById("deploy").click();
  await waitFor(function () {
    return /no bytecode/.test(emptyBoot.document.getElementById("message").textContent);
  });
  assert.equal(empty.sent.length, 0);
  assert.equal(empty.calls.some(function (call) { return call.startsWith("eth_sendTransaction"); }), false);
  assert.equal(empty.calls.some(function (call) { return call.startsWith("eth_estimateGas"); }), false);

  const switched = mockEthereum({
    chainId: "0x190f1b43",
    accounts: [ACCOUNT],
    onCode: function () { return WDOT_CODE; },
    estimate: "0x100000",
  });
  const switchedBoot = await boot(switched);
  switchedBoot.document.getElementById("deploy").click();
  await waitFor(function () {
    const sign = switchedBoot.document.getElementById("sign");
    return sign && sign.disabled === false;
  });
  switched.setChain("0x38");
  for (const fn of switched.listeners.chainChanged || []) fn();
  await waitFor(function () {
    return /chain changed during deployment/i.test(switchedBoot.document.getElementById("message").textContent);
  });
  assert.equal(switched.sent.length, 0);
  assert.equal(switchedBoot.document.getElementById("deploy").disabled, true);
});

test("verification reads and the deployment JSON carry the audit checks", async () => {
  const hooks = {};
  await boot(mockEthereum({ chainId: "0x190f1b43" }), hooks);
  const factory = "0x00000000000000000000000000000000000000a1";
  const router = "0x00000000000000000000000000000000000000a2";
  const descriptor = "0x00000000000000000000000000000000000000a3";
  const manager = "0x00000000000000000000000000000000000000a4";
  const quoter = "0x00000000000000000000000000000000000000a5";
  const library = "0x00000000000000000000000000000000000000a6";
  const net = {
    chainId: 420420419n,
    name: "Polkadot Hub",
    testnet: false,
    wethLocked: true,
    wrappedSymbol: "WDOT",
    weth: MAINNET_WETH,
    expectedWethCodeHash: EXPECTED_WETH_CODE_HASH,
    nativeCurrencyLabel: "DOT",
    nativeCurrencyLabelBytes: "0x444f540000000000000000000000000000000000000000000000000000000000",
    rpc: "https://eth-rpc.polkadot.io",
    explorer: "https://blockscout.polkadot.io",
    nativeCurrency: { name: "Polkadot", symbol: "DOT", decimals: 18 },
  };
  const addresses = {
    factory: factory,
    swapRouter: router,
    nftDescriptor: library,
    tokenDescriptor: descriptor,
    positionManager: manager,
    quoterV2: quoter,
  };
  const answers = {
    owner: ACCOUNT,
    factory: factory,
    WETH9: MAINNET_WETH,
    nativeCurrencyLabel: "DOT",
  };
  const provider = {
    async call(tx) {
      const iface = new ethers.Interface([
        "function owner() view returns (address)",
        "function factory() view returns (address)",
        "function WETH9() view returns (address)",
        "function nativeCurrencyLabel() view returns (string)",
      ]);
      const parsed = iface.parseTransaction({ data: tx.data });
      return iface.encodeFunctionResult(parsed.name, [answers[parsed.name]]);
    },
  };
  const steps = [
    { id: "factory", name: "UniswapV3Factory" },
    { id: "swapRouter", name: "SwapRouter" },
    { id: "tokenDescriptor", name: "NonfungibleTokenPositionDescriptor" },
    { id: "positionManager", name: "NonfungiblePositionManager" },
    { id: "quoterV2", name: "QuoterV2" },
  ];
  const checks = [];
  for (const step of steps) {
    const part = await hooks.verifyStep(provider, step, addresses, net, ACCOUNT);
    for (const item of part) checks.push(item);
  }
  assert.equal(checks.length, 9);
  assert.equal(checks.every(function (item) { return item.ok; }), true);
  assert.equal(checks.find(function (item) { return item.method === "owner()"; }).actual, ACCOUNT);
  assert.equal(checks.filter(function (item) { return item.method === "WETH9()"; }).every(function (item) { return item.actual === MAINNET_WETH; }), true);
  answers.WETH9 = ethers.getAddress("0x00000000000000000000000000000000000000b1");
  const failed = await hooks.verifyStep(provider, { id: "swapRouter", name: "SwapRouter" }, addresses, net, ACCOUNT);
  assert.equal(failed.find(function (item) { return item.method === "WETH9()"; }).ok, false);
  const state = {
    deployer: ACCOUNT,
    steps: {
      factory: { address: factory, txHash: "0x" + "11".repeat(32), block: 10 },
      swapRouter: { address: router, txHash: "0x" + "22".repeat(32), block: 11 },
      nftDescriptor: { address: library, txHash: "0x" + "33".repeat(32), block: 12 },
      tokenDescriptor: { address: descriptor, txHash: "0x" + "44".repeat(32), block: 13 },
      positionManager: { address: manager, txHash: "0x" + "55".repeat(32), block: 14 },
      quoterV2: { address: quoter, txHash: "0x" + "66".repeat(32), block: 15 },
    },
  };
  const doc = hooks.buildDeploymentDocument(net, state, { poolInitCodeHash: "0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54" }, {
    passed: false,
    weth: MAINNET_WETH,
    checks: failed,
  });
  assert.equal(doc.chainId, 420420419);
  assert.equal(doc.weth, MAINNET_WETH);
  assert.equal(doc.contracts.WETH9, MAINNET_WETH);
  assert.equal(doc.nativeCurrencyLabel, "DOT");
  assert.equal(doc.nativeCurrencyLabelBytes, net.nativeCurrencyLabelBytes);
  assert.equal(doc.deployBlock, 10);
  assert.equal(doc.receipts.length, 6);
  assert.equal(doc.receipts[0].block, 10);
  assert.equal(doc.receipts[0].txHash, state.steps.factory.txHash);
  assert.equal(doc.deploymentTransactions.UniswapV3Factory, state.steps.factory.txHash);
  assert.equal(doc.deploymentBlocks.QuoterV2, 15);
  assert.equal(doc.verification.passed, false);
  assert.equal(doc.wdotVsWeth9.length, 3);
  assert.match(doc.indexer, /Revive\.call/);
  assert.match(doc.indexer, /Deposit/);
});

function waitFor(predicate) {
  const started = Date.now();
  return new Promise(function (resolve, reject) {
    const timer = setInterval(function () {
      let ok = false;
      try { ok = predicate(); } catch (error) { ok = false; }
      if (ok) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > 20000) {
        clearInterval(timer);
        reject(new Error("timed out"));
      }
    }, 20);
  });
}

function findAnvil() {
  const candidates = [path.join(os.homedir(), ".foundry", "bin", "anvil")];
  for (const dir of (process.env.PATH || "").split(":")) {
    if (dir) candidates.push(path.join(dir, "anvil"));
  }
  return candidates.find(function (candidate) { return fs.existsSync(candidate); }) || "";
}

function startAnvil(chainId) {
  const bin = findAnvil();
  if (!bin) return null;
  return new Promise(function (resolve, reject) {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", function () {
      const port = server.address().port;
      server.close(function () {
        const child = spawn(bin, ["--host", "127.0.0.1", "--port", String(port), "--chain-id", String(chainId)], { stdio: ["ignore", "pipe", "pipe"] });
        let log = "";
        const timer = setTimeout(function () {
          child.kill("SIGKILL");
          reject(new Error("anvil did not start\n" + log.slice(-2000)));
        }, 20000);
        function ready() {
          clearTimeout(timer);
          resolve({
            url: "http://127.0.0.1:" + port,
            stop: function () { child.kill("SIGTERM"); },
          });
        }
        child.stdout.on("data", function (chunk) {
          log += chunk.toString();
          if (log.includes("Listening on")) ready();
        });
        child.stderr.on("data", function (chunk) { log += chunk.toString(); });
        child.on("exit", function (code) {
          clearTimeout(timer);
          reject(new Error("anvil exited " + code + "\n" + log.slice(-2000)));
        });
      });
    });
  });
}

async function rpc(url, method, params) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params || [] }),
  });
  const json = await response.json();
  if (json.error) throw new Error(method + ": " + json.error.message);
  return json.result;
}

function anvilEthereum(url) {
  const sent = [];
  const listeners = {};
  return {
    sent: sent,
    listeners: listeners,
    on: function (event, fn) {
      if (!listeners[event]) listeners[event] = [];
      listeners[event].push(fn);
    },
    request: async function (payload) {
      const method = payload.method;
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [ACCOUNT];
      const json = await rpc(url, method, payload.params || []);
      if (method === "eth_sendTransaction") sent.push({ params: payload.params, result: json });
      return json;
    },
  };
}

async function clickSigns(document) {
  const timer = setInterval(function () {
    const sign = document.getElementById("sign");
    if (sign && sign.disabled === false && sign.parent && sign.parent.hidden === false) sign.click();
    const review = document.getElementById("review");
    if (sign && sign.disabled === false && review && review.hidden === false) sign.click();
  }, 15);
  return function () { clearInterval(timer); };
}

async function ethCall(url, to, fragment, fn) {
  const iface = new ethers.Interface([fragment]);
  const data = iface.encodeFunctionData(fn, []);
  const raw = await rpc(url, "eth_call", [{ to: to, data: data }, "latest"]);
  return iface.decodeFunctionResult(fn, raw)[0];
}

test("anvil deployment verifies WETH9, factory, owner, and nativeCurrencyLabel", { timeout: 180000 }, async (t) => {
  if (!findAnvil()) {
    t.skip("anvil is not installed");
    return;
  }
  const testWeth = ethers.getAddress("0x1000000000000000000000000000000000000001");
  const paseo = await startAnvil(420420417);
  try {
    await rpc(paseo.url, "anvil_setCode", [testWeth, DUMMY_CODE]);
    const ethereum = anvilEthereum(paseo.url);
    const booted = await boot(ethereum);
    booted.document.getElementById("weth").value = testWeth;
    const stopClicks = await clickSigns(booted.document);
    booted.document.getElementById("deploy").click();
    await waitForMessage(booted.document, /checks passed/, 120000);
    stopClicks();
    assert.equal(ethereum.sent.length, 6);
    assert.match(booted.document.getElementById("verify-list").textContent, /Verification passed/);
    assert.match(booted.document.getElementById("weth-status").textContent, /Warning: Paseo WDOT/);
    const summary = booted.document.getElementById("summary").textContent;
    const factory = ethers.getAddress(summary.match(/UniswapV3Factory(0x[0-9a-fA-F]{40})/)[1]);
    const router = ethers.getAddress(summary.match(/SwapRouter(0x[0-9a-fA-F]{40})/)[1]);
    const manager = ethers.getAddress(summary.match(/NonfungiblePositionManager(0x[0-9a-fA-F]{40})/)[1]);
    const quoter = ethers.getAddress(summary.match(/QuoterV2(0x[0-9a-fA-F]{40})/)[1]);
    const descriptor = ethers.getAddress(summary.match(/NonfungibleTokenPositionDescriptor(0x[0-9a-fA-F]{40})/)[1]);
    assert.equal(await ethCall(paseo.url, factory, "function owner() view returns (address)", "owner"), ACCOUNT);
    for (const address of [router, manager, quoter, descriptor]) {
      assert.equal(await ethCall(paseo.url, address, "function WETH9() view returns (address)", "WETH9"), testWeth);
    }
    for (const address of [router, manager, quoter]) {
      assert.equal(await ethCall(paseo.url, address, "function factory() view returns (address)", "factory"), factory);
    }
    assert.equal(await ethCall(paseo.url, descriptor, "function nativeCurrencyLabel() view returns (string)", "nativeCurrencyLabel"), "PAS");
  } finally {
    paseo.stop();
  }

  const mainnet = await startAnvil(420420419);
  try {
    await rpc(mainnet.url, "anvil_setCode", [MAINNET_WETH, WDOT_CODE]);
    const code = await rpc(mainnet.url, "eth_getCode", [MAINNET_WETH, "latest"]);
    assert.equal(ethers.keccak256(code), EXPECTED_WETH_CODE_HASH);
    const ethereum = anvilEthereum(mainnet.url);
    const booted = await boot(ethereum);
    assert.equal(booted.document.getElementById("weth").value, MAINNET_WETH);
    assert.equal(booted.document.getElementById("weth").disabled, true);
    const stopClicks = await clickSigns(booted.document);
    booted.document.getElementById("deploy").click();
    await waitForMessage(booted.document, /Polkadot Hub and the on-chain/, 120000);
    stopClicks();
    assert.equal(ethereum.sent.length, 6);
    assert.match(booted.document.getElementById("verify-list").textContent, /Verification passed/);
    const summary = booted.document.getElementById("summary").textContent;
    const factory = ethers.getAddress(summary.match(/UniswapV3Factory(0x[0-9a-fA-F]{40})/)[1]);
    const router = ethers.getAddress(summary.match(/SwapRouter(0x[0-9a-fA-F]{40})/)[1]);
    const descriptor = ethers.getAddress(summary.match(/NonfungibleTokenPositionDescriptor(0x[0-9a-fA-F]{40})/)[1]);
    assert.equal(await ethCall(mainnet.url, factory, "function owner() view returns (address)", "owner"), ACCOUNT);
    assert.equal(await ethCall(mainnet.url, router, "function WETH9() view returns (address)", "WETH9"), MAINNET_WETH);
    assert.equal(await ethCall(mainnet.url, router, "function factory() view returns (address)", "factory"), factory);
    assert.equal(await ethCall(mainnet.url, descriptor, "function nativeCurrencyLabel() view returns (string)", "nativeCurrencyLabel"), "DOT");
  } finally {
    mainnet.stop();
  }
});

function waitForMessage(document, pattern, ms) {
  const started = Date.now();
  return new Promise(function (resolve, reject) {
    const timer = setInterval(function () {
      const message = document.getElementById("message").textContent;
      if (pattern.test(message)) {
        clearInterval(timer);
        resolve(message);
      } else if (Date.now() - started > ms) {
        clearInterval(timer);
        reject(new Error("timeout message=" + message + " verify=" + document.getElementById("verify-list").textContent + " wallet=" + document.getElementById("wallet").textContent));
      }
    }, 40);
  });
}
