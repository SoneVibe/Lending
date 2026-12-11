import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const page = path.join(root, "tools/v3-deployer-v3");
const v1 = path.join(root, "tools/v3-deployer");
const v2 = path.join(root, "tools/v3-deployer-v2");
const require = createRequire(path.join(page, "deploy.js"));
const ethers = require(path.join(page, "ethers-6.17.0.umd.min.js"));

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

test("bytecode.json and ethers match v1 and v2, and hashes.json pins this folder", () => {
  for (const name of ["bytecode.json", "ethers-6.17.0.umd.min.js"]) {
    const digest = sha256(path.join(page, name));
    assert.equal(digest, sha256(path.join(v1, name)));
    assert.equal(digest, sha256(path.join(v2, name)));
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(page, "hashes.json"), "utf8"));
  const expectedNames = ["README.md", "bytecode.json", "deploy.js", "ethers-6.17.0.umd.min.js", "index.html"];
  assert.deepEqual(Object.keys(manifest.files).sort(), expectedNames.slice().sort());
  for (const name of expectedNames) {
    assert.equal(sha256(path.join(page, name)), manifest.files[name]);
  }
  assert.equal(manifest.files["bytecode.json"], "479525f41bf7822e53fdb0e9e101be26e74bfa2e26f95170a6830218f6854ba2");
  assert.equal(manifest.files["ethers-6.17.0.umd.min.js"], "532950515fd29ae9f7a21ceb2b68100815024d7944c3d5a92246d5b900bd703b");
  const v2Manifest = JSON.parse(fs.readFileSync(path.join(v2, "hashes.json"), "utf8"));
  assert.deepEqual(manifest.creationBytecodeKeccak256, v2Manifest.creationBytecodeKeccak256);
  assert.equal(manifest.poolInitCodeHash, v2Manifest.poolInitCodeHash);
  const syntax = spawnSync(process.execPath, ["--check", path.join(page, "deploy.js")], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);
});

test("descriptor label bytes are per network and the page boots", async () => {
  const labels = { ETH: "1868", ASTR: "592" };
  const src = fs.readFileSync(path.join(page, "deploy.js"), "utf8");
  const html = fs.readFileSync(path.join(page, "index.html"), "utf8");
  const readme = fs.readFileSync(path.join(page, "README.md"), "utf8");
  assert.match(src, /return \[net\.weth, net\.nativeCurrencyLabelBytes\]/);
  for (const [label, chainId] of Object.entries(labels)) {
    const encoded = ethers.encodeBytes32String(label);
    assert.match(src, new RegExp(encoded.slice(2), "i"));
    assert.equal(encoded.length, 66);
    assert.ok(chainId);
  }
  const forbidden = "0xaf905e66038EcE89e03D843B35a11D262053B630";
  const scanned = [src, html, readme,
    fs.readFileSync(path.join(root, "scripts/v3-stats/network.mjs"), "utf8"),
    fs.readFileSync(path.join(root, "docs/deployments/polkadot-hub.json"), "utf8"),
    fs.readFileSync(path.join(root, ".github/workflows/v3-stats-polkadot-hub.yml"), "utf8")];
  for (const text of scanned) assert.equal(text.toLowerCase().includes(forbidden.toLowerCase()), false);
  assert.match(html, /WETH9 \/ precompile address is pending confirmation/);
  assert.match(src, /Polkadot Hub must stay out of this deployer/);

  const chains = [
    { id: "0x74c", text: /Soneium \(chain ID 1868\).*WETH 0x4200000000000000000000000000000000000006.*Native currency label ETH/ },
    { id: "0x250", text: /Astar \(chain ID 592\).*WASTR 0x37795FdD8C165CaB4D6c05771D564d80439CD093.*Native currency label ASTR/ },
    { id: "0x190f1b43", text: /Wrong network \(chain ID 420420419\)\. Polkadot Hub is not selectable/ },
    { id: "0x38", text: /Wrong network \(chain ID 56\)/ },
  ];
  for (const chain of chains) {
    const loaded = await boot(chain.id);
    assert.match(loaded.files, /Loaded files match hashes\.json/);
    assert.match(loaded.wallet, chain.text);
    assert.equal(loaded.message, "");
    assert.equal(loaded.wallet.toLowerCase().includes(forbidden.toLowerCase()), false);
  }
});

function createElement(tag) {
  return {
    tagName: String(tag),
    textContent: "",
    className: "",
    hidden: false,
    disabled: false,
    id: "",
    type: "",
    value: "",
    children: [],
    append(...nodes) { this.children.push(...nodes); },
    insertAdjacentElement() {},
    addEventListener() {},
    setAttribute() {},
    remove() {},
    select() {},
  };
}

function boot(chainIdHex) {
  const elements = new Map();
  function getElementById(id) {
    if (!elements.has(id)) elements.set(id, createElement("div"));
    return elements.get(id);
  }
  const sandbox = {
    console,
    crypto: globalThis.crypto,
    TextDecoder,
    Uint8Array,
    setTimeout,
    clearTimeout,
    requestAnimationFrame(fn) { fn(); },
    navigator: {},
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    fetch: async (url) => {
      const name = String(url).replace(/^\.\//, "").split("?")[0];
      const buf = fs.readFileSync(path.join(page, name));
      const copy = new Uint8Array(buf.byteLength);
      copy.set(buf);
      return { ok: true, arrayBuffer: async () => copy.buffer };
    },
    document: {
      getElementById,
      createElement,
      body: createElement("body"),
      execCommand() { return false; },
    },
    ethers,
    window: {},
  };
  sandbox.window = sandbox;
  sandbox.window.ethers = ethers;
  sandbox.window.ethereum = {
    request: async ({ method }) => {
      if (method === "eth_chainId") return chainIdHex;
      if (method === "eth_accounts") return [];
      throw new Error(method);
    },
    on() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(page, "deploy.js"), "utf8"), sandbox, { filename: "deploy.js" });
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const files = getElementById("files").textContent;
      const messageEl = getElementById("message");
      const wallet = getElementById("wallet").textContent;
      if (files.includes("Loaded files match") && wallet) {
        clearInterval(timer);
        resolve({ files, message: messageEl.textContent, wallet });
      } else if (messageEl.className === "error" && messageEl.textContent) {
        clearInterval(timer);
        reject(new Error(messageEl.textContent));
      } else if (Date.now() - started > 8000) {
        clearInterval(timer);
        reject(new Error("timeout wallet=" + wallet + " message=" + messageEl.textContent));
      }
    }, 20);
  });
}
