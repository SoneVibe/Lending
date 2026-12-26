// Opens the V3 pages of a git ref and of the working tree side by side, against the same chain data,
// and compares what the user sees and what the wallet is asked to sign.
//
//   node scripts/v3-parity/pages.mjs [--ref origin/main] [--chain bnb,base] [--shots DIR] [--new-only]
//   node scripts/v3-parity/pages.mjs --home [--shots DIR]   (read-only, live RPC, no wallet)
//
// Node 20 and Google Chrome (CHROME=/path to override). No dependencies.
//
// Nothing is ever sent. The wallet is a stub that holds no key: it records eth_sendTransaction and
// answers "rejected by user". Its account is a public address (a pool, or the owner of a position), so
// its positions are real; balances, allowances and gas estimates are stubbed so every flow reaches the
// signature. RPC answers are recorded once and replayed to both pages, at one pinned block when the
// node still has it.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf("--" + name);
  return i < 0 ? fallback : process.argv[i + 1];
};
const REF = arg("ref", "origin/main");
const NEW_ONLY = process.argv.includes("--new-only");
const SHOTS = arg("shots", "");
const { CHAINS } = await import("data:text/javascript;base64," + fs.readFileSync(path.join(root, "docs/js/v3/chains.js")).toString("base64"));
const wanted = arg("chain", Object.keys(CHAINS).filter((key) => CHAINS[key].listed !== false).join(",")).split(",");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- static server: /old/ is the git ref, /new/ is the working tree ----
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg" };
const server = http.createServer((req, res) => {
  const [, side, ...rest] = decodeURIComponent(new URL(req.url, "http://x").pathname).split("/");
  const file = path.posix.normalize(rest.join("/"));
  try {
    if (file.startsWith("..")) throw new Error("outside docs");
    const body = side === "old"
      ? execFileSync("git", ["show", REF + ":docs/" + file], { cwd: root, maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] })
      : fs.readFileSync(path.join(root, "docs", file));
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" }).end(body);
  } catch (error) {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const ORIGIN = "http://127.0.0.1:" + server.address().port;

// ---- Chrome over a local pipe ----
const chrome = spawn(process.env.CHROME || "google-chrome", ["--headless=new", "--remote-debugging-pipe", "--no-first-run",
  "--disable-gpu", "--hide-scrollbars", "--user-data-dir=" + fs.mkdtempSync("/tmp/v3-parity-"), "about:blank"],
{ stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
let seq = 0;
let buffer = "";
const waiting = new Map();
const listeners = new Map();
chrome.stdio[4].on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\0")) >= 0) {
    const msg = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (msg.id) {
      const { resolve, reject, method } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) reject(new Error(method + ": " + msg.error.message)); else resolve(msg.result);
    } else if (listeners.has(msg.sessionId)) listeners.get(msg.sessionId)(msg.method, msg.params);
  }
});
function cdp(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    waiting.set(id, { resolve, reject, method });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}

// The CDN script is fetched once and served to every page. Chrome still checks its SRI hash. Web fonts are left out.
const ETHERS_URL = fs.readFileSync(path.join(root, "docs/v3.html"), "utf8").match(/https:\/\/[^"]+ethers[^"]+\.js/)[0];
const ETHERS = process.env.ETHERS_UMD
  ? fs.readFileSync(process.env.ETHERS_UMD)
  : Buffer.from(await (await fetch(ETHERS_URL)).arrayBuffer());
// swap.html loads this before its body. A CDN timeout leaves the Legacy V2 heading unreadable.
const CHARTS_URL = "https://cdn.jsdelivr.net/npm/lightweight-charts@3.8.0/dist/lightweight-charts.standalone.production.js";
const CHARTS = process.env.CHARTS_UMD
  ? fs.readFileSync(process.env.CHARTS_UMD)
  : Buffer.from(await (await fetch(CHARTS_URL)).arrayBuffer());
if ((await import("node:crypto")).createHash("sha384").update(CHARTS).digest("base64") !== "7/4mCPzNngsbDuJa6jilz7GgN9gBRDCcCq94wXAcJerUsOopCxf8NS/MS8530Xmu") {
  throw new Error("lightweight-charts SRI mismatch");
}

// ---- RPC record and replay ----
const pad = (value) => BigInt(value).toString(16).padStart(64, "0");
class Chain {
  constructor(key) {
    Object.assign(this, { key, spec: CHAINS[key], cache: new Map(), pinned: null, allowance: true });
    this.deployment = JSON.parse(fs.readFileSync(path.join(root, "docs", this.spec.manifest)));
    this.urls = [...new Set([...this.spec.rpcUrls, ...(this.deployment.rpcUrls || [])])];
  }
  // At most six reads in flight: public nodes slow down or refuse beyond that.
  async upstream(method, params) {
    while (this.busy >= (FREEZE_CLOCK ? 6 : 16)) await sleep(20);
    this.busy = (this.busy || 0) + 1;
    try { return await this.request(method, params); } finally { this.busy--; }
  }
  async request(method, params) {
    let last;
    for (let attempt = 0; attempt < 6; attempt++) {
      const url = (this.order || this.urls)[attempt % this.urls.length];
      try {
        const res = await fetch(url, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(method === "eth_getCode" ? 90000 : 12000)
        });
        const body = await res.json();
        if (body.error && /limit|too many|busy|timeout/i.test(body.error.message || "")) throw new Error(body.error.message);
        return body.error ? { error: body.error } : { result: body.result };
      } catch (error) {
        last = error;
        await sleep(400 * (attempt + 1));
      }
    }
    return { offline: true, error: { code: -32000, message: String(last && last.message) } };
  }
  async pin() { this.pinned = (await this.upstream("eth_blockNumber", [])).result; }
  answer(method, params) {
    if (method === "eth_sendRawTransaction" || method === "eth_sendTransaction") throw new Error("Refusing to send a transaction.");
    if (method === "eth_chainId") return { result: "0x" + this.spec.chainId.toString(16) };
    if (method === "eth_blockNumber") return this.pinned ? { result: this.pinned } : this.upstream(method, params);
    if (method === "eth_estimateGas") return { result: "0x493e0" };
    if (method === "eth_getBalance") return { result: "0x" + (1000n * 10n ** 18n).toString(16) };
    const data = method === "eth_call" ? String(params[0].data || params[0].input || "") : "";
    if (data.startsWith("0xdd62ed3e")) return { result: "0x" + pad(this.allowance ? (1n << 255n) : 0n) };
    const nft = this.deployment.contracts.NonfungiblePositionManager.toLowerCase(); // same balanceOf(address), but it counts positions
    if (this.user && data && String(params[0].to).toLowerCase() !== nft && data.toLowerCase() === "0x70a08231" + pad(this.user)) return { result: "0x" + pad(10n ** 24n) };
    // "Add liquidity" is simulated before the wallet opens. The stub account holds nothing, so say it passed.
    if (data.startsWith("0x219f5d17")) return { result: "0x" + pad(1).repeat(3) };
    if (data.startsWith("0xac9650d8") && data.includes("219f5d17")) {
      return { result: "0x" + [32, 2, 64, 192, 96, 1, 1, 1, 0].map(pad).join("") };
    }
    const id = method + JSON.stringify(params).toLowerCase();
    // Home quotes reject a head older than 90s. Replaying the first "latest"
    // header would make a later viewport fail after a long radar scan.
    const live = !FREEZE_CLOCK && (method === "eth_getBlockByNumber" || method === "eth_call") && id.includes("latest");
    if (live) return this.read(method, params);
    if (!this.cache.has(id)) {
      this.cache.set(id, this.read(method, params).then((got) => {
        if (got.offline) this.cache.delete(id); // a node that did not answer is not an answer to replay
        return got;
      }));
    }
    return this.cache.get(id);
  }
  // Bytecode does not change, so it is read once, before any page starts its own timeouts.
  async warm() {
    const timed = await Promise.all(this.urls.map(async (url) => {
      const start = Date.now();
      const ok = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [this.deployment.contracts.QuoterV2, "latest"] }), signal: AbortSignal.timeout(12000)
      }).then((res) => res.json()).then((body) => (body.result || "").length > 2, () => false);
      return { url, time: ok ? Date.now() - start : Infinity };
    }));
    this.order = timed.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)).map((item) => item.url);
    const { UniswapV3Factory, SwapRouter, NonfungiblePositionManager, QuoterV2, WETH9 } = this.deployment.contracts;
    const multicall3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
    await Promise.all([UniswapV3Factory, SwapRouter, NonfungiblePositionManager, QuoterV2, WETH9, multicall3].map((address) => this.answer("eth_getCode", [address, "latest"])));
  }
  async read(method, params) {
    if (method === "eth_getCode") return this.upstream(method, params);
    const at = params.indexOf("latest");
    if (at >= 0 && this.pinned) {
      const pinned = params.slice();
      pinned[at] = this.pinned;
      const got = await this.upstream(method, pinned);
      if (!got.error || !/missing trie|not available|not found|pruned|unknown block|header|state/i.test(got.error.message || "")) return got;
    }
    return this.upstream(method, params);
  }
  async call(to, data) { return (await this.upstream("eth_call", [{ to, data }, "latest"])).result; }
}

// ---- one page ----
let NOW = Date.now();
let FREEZE_CLOCK = true;
function stub(user, spec) {
  return `(() => {
    ${FREEZE_CLOCK ? `const now = ${NOW}; Date.now = () => now;` : ""}
    const sent = window.__sent = [];
    if (${JSON.stringify(user)}) {
      sessionStorage.setItem(${JSON.stringify(spec.storage + "_WALLET_KIND")}, "metamask");
      window.ethereum = { isMetaMask: true, on() {}, removeListener() {}, async request({ method, params }) {
        if (method === "eth_accounts" || method === "eth_requestAccounts") return [${JSON.stringify(user)}];
        if (method === "eth_sendTransaction") { sent.push(params[0]); throw Object.assign(new Error("rejected"), { code: 4001 }); }
        const res = await fetch(${JSON.stringify(spec.rpcUrls[0])}, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params || [] }) });
        const body = await res.json();
        if (body.error) throw Object.assign(new Error(body.error.message), body.error);
        return body.result;
      } };
    }
  })();`;
}

class Page {
  static async open(chain, side, query, user, size = [1440, 900], file = chain.spec.page) {
    const page = new Page();
    Object.assign(page, { chain, side, errors: [], pending: 0, idleAt: Date.now() });
    const { browserContextId } = await cdp("Target.createBrowserContext");
    const { targetId } = await cdp("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await cdp("Target.attachToTarget", { targetId, flatten: true });
    page.session = sessionId;
    page.context = browserContextId;
    listeners.set(sessionId, (method, params) => page.on(method, params));
    await page.cdp("Page.enable");
    await page.cdp("Runtime.enable");
    await page.cdp("Log.enable");
    await page.cdp("Emulation.setDeviceMetricsOverride", { width: size[0], height: size[1], deviceScaleFactor: 1, mobile: size[0] < 600 });
    await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: stub(user, chain.spec) });
    await page.cdp("Fetch.enable", { patterns: [ETHERS_URL, CHARTS_URL, "https://fonts.*", ...chain.urls.map((url) => new URL(url).origin + "/*")].map((urlPattern) => ({ urlPattern })) });
    await page.cdp("Page.navigate", { url: ORIGIN + "/" + side + "/" + file + query });
    return page;
  }
  cdp(method, params) { return cdp(method, params, this.session); }
  on(method, params) {
    if (method === "Fetch.requestPaused") this.rpc(params);
    if (method === "Runtime.exceptionThrown") this.errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
    if (method === "Runtime.consoleAPICalled" && params.type === "error") this.errors.push(params.args.map((a) => a.value || a.description).join(" "));
    if (method === "Log.entryAdded" && params.entry.level === "error") this.errors.push(params.entry.text + " " + (params.entry.url || ""));
  }
  async rpc({ requestId, request }) {
    if (request.url === ETHERS_URL || request.url === CHARTS_URL || request.url.startsWith("https://fonts.")) {
      const font = request.url.startsWith("https://fonts.");
      const script = request.url === CHARTS_URL ? CHARTS : ETHERS;
      const responseHeaders = [{ name: "content-type", value: font ? "text/css" : "text/javascript" }, { name: "access-control-allow-origin", value: "*" }];
      return this.cdp("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders, body: font ? "" : script.toString("base64") }).catch(() => {});
    }
    this.pending++;
    const headers = [["access-control-allow-origin", "*"], ["access-control-allow-headers", "*"], ["content-type", "application/json"]].map(([name, value]) => ({ name, value }));
    let body = "";
    if (request.method === "POST") {
      const calls = JSON.parse(request.postData);
      const one = async (call) => ({ jsonrpc: "2.0", id: call.id, ...(await this.chain.answer(call.method, call.params || [])) });
      body = JSON.stringify(Array.isArray(calls) ? await Promise.all(calls.map(one)) : await one(calls));
    }
    await this.cdp("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(body).toString("base64") }).catch(() => {});
    this.pending--;
    this.idleAt = Date.now();
  }
  async run(expression) {
    const got = await this.cdp("Runtime.evaluate", { expression: "(async () => { " + expression + " })()", awaitPromise: true, returnByValue: true });
    if (got.exceptionDetails) throw new Error(got.exceptionDetails.exception?.description || got.exceptionDetails.text);
    return got.result.value;
  }
  async settle(limit = 45000) {
    const start = Date.now();
    await sleep(700);
    while (Date.now() - start < limit) {
      if (!this.pending && Date.now() - this.idleAt > 1300) return true;
      await sleep(150);
    }
    return false;
  }
  // Contracts verified, fee tiers read, and no RPC call in flight.
  async ready() {
    const start = Date.now();
    while (Date.now() - start < 60000) {
      if (await this.run(`return /verified/.test(document.getElementById("statVerified").innerText) && /%/.test(document.getElementById("statTiers").innerText)`).catch(() => false)) return this.settle();
      if (Date.now() - start > 20000) await this.run(`const again = document.querySelector("#deployBanner button"); if (again && again.offsetParent) again.click();`).catch(() => {});
      await sleep(400);
    }
    throw new Error("The page never verified its contracts: " + await this.run(`return document.getElementById("deployBanner").innerText`));
  }
  async loaded(id) {
    const start = Date.now();
    while (Date.now() - start < 90000) {
      if (await this.run(`const el = document.getElementById("${id}"); return !!el.children.length && !el.querySelector(".v3-skel") && !/Loading|Reading/.test(el.innerText)`)) return this.settle();
      await sleep(300);
    }
    throw new Error(id + " did not load");
  }
  text() {
    return this.run(`const out = {};
      document.querySelectorAll("main [id], .modal-overlay.open [id]").forEach((el) => {
        if (el.offsetParent === null || el.querySelector("[id]")) return;
        out[el.id] = ("value" in el && el.tagName !== "BUTTON" ? el.value : el.innerText).trim().replace(/\\s+/g, " ");
      });
      return out;`);
  }
  async shot(file) {
    const { data } = await this.cdp("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }
  close() { listeners.delete(this.session); return cdp("Target.disposeBrowserContext", { browserContextId: this.context }); }
}

// ---- scenarios ----
const type = (id, value) => `const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true }));`;
const click = (selector) => `const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return "no element"; if (el.disabled) return "disabled: " + el.textContent; el.click(); return "ok";`;
// The same made-up trades on both pages: one and two hops, exact input and exact output. Works without liquidity.
const BUILT = (spec) => `const wrapped = ${JSON.stringify(spec.wrapped.address)}, stable = ${JSON.stringify(spec.stables[0].address)}, other = ${JSON.stringify(spec.stables[1].address)};
  const nativeIn = new URLSearchParams(location.search).get("in") === ${JSON.stringify(spec.native.symbol)};
  const direct = [[wrapped, stable, 500]], two = [[wrapped, other, 3000], [other, stable, 500]];
  const out = [];
  for (const legs of [direct, two]) for (const exactOut of [false, true]) {
    const path = nativeIn ? legs : legs.slice().reverse().map(([a, b, fee]) => [b, a, fee]);
    const hops = path.map(([tokenIn, tokenOut, fee]) => ({ tokenIn, tokenOut, fee }));
    const built = V3_PAGE.buildSwapCalls({ exactOut, amountIn: 1234567n, amountOut: 7654321n, limit: exactOut ? 1240740n : 7616049n, route: { hops } }, "0x000000000000000000000000000000000000dEaD", 1900000000n);
    out.push({ exactOut, hops: hops.length, calls: built.calls, value: String(built.value) });
  }
  return out;`;
const CALLDATA = `const trade = await V3_PAGE.computeTrade(); const built = V3_PAGE.buildSwapCalls(trade, "0x000000000000000000000000000000000000dEaD", 1900000000n);
  return JSON.stringify({ trade, built }, (key, value) => key === "pool" ? value && value.address : typeof value === "bigint" ? String(value) : value);`;

async function swap(page, field, amount) {
  const out = {};
  await page.ready();
  await page.run(type(field, amount));
  await page.settle();
  out.text = await page.text();
  out.calldata = await page.run(CALLDATA).catch((error) => "error: " + error.message.split("\n")[0]);
  out.calldataBuilt = await page.run(BUILT(page.chain.spec));
  out.click = await page.run(click("#btnSwapAction"));
  await page.settle();
  out.review = await page.text();
  out.ack = await page.run(`const box = document.getElementById("revAck"); if (box && box.offsetParent && !box.checked) box.click(); return "";`);
  out.confirm = await page.run(click("#reviewConfirm"));
  await page.settle();
  if (await page.run(`return document.getElementById("approveModal").classList.contains("open")`)) {
    out.approval = await page.text();
    out.approve = await page.run(click("#approveConfirm"));
    await page.settle();
  }
  out.sent = await page.run("return __sent");
  out.status = await page.run(`return document.getElementById("swapStatus").innerText`);
  return out;
}

async function mint(page, field, amount) {
  const out = {};
  await page.ready();
  await page.run(type(field, amount));
  await page.settle();
  out.text = await page.text();
  if (page.side === "new") {
    const wrong = await page.run("return V3_PAGE.checkTickMath()");
    if (wrong.length) throw new Error("tick self-check: " + wrong.join("; "));
  }
  out.presets = [];
  const count = await page.run(`return document.querySelectorAll("#rangePresetRow button").length`);
  for (let i = 0; i < count; i++) {
    await page.run(`document.querySelectorAll("#rangePresetRow button")[${i}].click()`);
    await page.settle();
    out.presets.push(await page.run(`return ["priceMin", "priceMax"].map((id) => document.getElementById(id).value).concat(document.getElementById("tickPreview").innerText, document.getElementById("mintMinPreview").innerText)`));
  }
  out.click = await page.run(click("#btnMint"));
  await page.settle();
  out.sent = await page.run("return __sent");
  out.status = await page.run(`return document.getElementById("mintStatus").innerText`);
  return out;
}

async function positions(page) {
  const out = {};
  await page.ready();
  await page.loaded("positionList");
  out.cards = await page.run(`return document.getElementById("positionList").innerText.replace(/\\s+/g, " ")`);
  // Every card: collect, remove all of it, and add a little. Each step must reach the wallet or give the same reason.
  const cards = `[...document.getElementById("positionList").querySelectorAll('[data-act="collect"]')].map((el) => el.closest("article"))`;
  const count = await page.run(`return ${cards}.length`);
  const step = async (code) => {
    const before = (await page.run("return __sent")).length;
    const note = await page.run(code);
    await page.settle();
    const after = (await page.run("return __sent")).length;
    return note + " · " + (after - before) + " signature(s) · " + await page.run(`return document.getElementById("positionStatus").innerText`);
  };
  const press = (i, act) => `const el = ${cards}[${i}].querySelector('[data-act="${act}"]'); if (!el) return "no ${act}"; if (el.disabled) return "${act} off: " + el.innerText; el.click(); return "${act}";`;
  out.steps = [];
  for (let i = 0; i < Math.min(count, 6); i++) {
    out.steps.push(await step(press(i, "collect")));
    await page.run(press(i, "remove"));
    out.steps.push(await step(press(i, "confirm-remove")));
    await page.run(press(i, "add"));
    await page.settle();
    await page.run(`const box = [...${cards}[${i}].querySelectorAll('[data-field="add0"], [data-field="add1"]')].find((el) => el.offsetParent && !el.disabled); if (!box) return; box.value = "0.0001"; box.dispatchEvent(new Event("input", { bubbles: true }));`);
    await page.settle();
    out["add" + i] = await page.run(`const el = ${cards}[${i}].querySelector('[data-form="add"]'); return el && el.innerText.replace(/\\s+/g, " ")`);
    out.steps.push(await page.run(press(i, "confirm-add")));
    await page.settle();
    out["review" + i] = await page.run(`const el = document.getElementById("incModal"); return el.classList.contains("open") ? el.innerText.replace(/\\s+/g, " ") : "closed"`);
    out.steps.push(await step(`const el = document.getElementById("incConfirm"); if (!el.offsetParent) return "no review"; if (el.disabled) return "off: " + el.innerText; el.click(); return "confirm";`));
    await page.run(`const el = document.getElementById("incCancel"); if (el.offsetParent) el.click();`);
    await page.settle();
  }
  out.sent = await page.run("return __sent");
  out.status = await page.run(`return document.getElementById("positionStatus").innerText`);
  return out;
}

async function pools(page) {
  await page.ready();
  await page.loaded("poolList");
  return { list: await page.run(`return [...document.getElementById("poolList").children].map((el) => el.innerText.replace(/\\s+/g, " "))`), text: await page.text() };
}

async function scenarios(chain) {
  const { spec } = chain;
  const { UniswapV3Factory, NonfungiblePositionManager: npm } = chain.deployment.contracts;
  // The wrapped/stablecoin pool that holds the most of the stablecoin.
  let pool = null;
  for (const { address } of spec.stables) {
    for (const fee of spec.feeCandidates) {
      const [a, b] = [spec.wrapped.address, address].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1));
      const found = "0x" + String(await chain.call(UniswapV3Factory, "0x1698ee82" + pad(a) + pad(b) + pad(fee))).slice(-40);
      if (!/^0x[0-9a-f]{40}$/.test(found) || BigInt(found) === 0n) continue;
      const held = BigInt(await chain.call(address, "0x70a08231" + pad(found)) || 0);
      const active = BigInt(await chain.call(found, "0x1a686502") || 0) > 0n;
      if (held > 0n && (!pool || active > pool.active || (active === pool.active && held > pool.held))) pool = { address: found, fee, stable: address, held, active };
    }
  }
  const stable = pool ? pool.stable : spec.stables[0].address;
  chain.active = !!pool && pool.active;
  const native = spec.native.symbol;
  const small = /^(BNB|ETH)$/.test(native) ? "0.001" : "1"; // enough to get a quote, cheap coins included
  if (!pool) return [
    ["swap native in", `?in=${native}&out=${stable}`, "", (p) => swap(p, "amountIn", small)],
    ["swap native out", `?in=${stable}&out=${native}`, "", (p) => swap(p, "amountIn", "0.05")],
    ["pools", "?tab=pools", "", pools]
  ];
  const list = [
    ["swap native in", `?in=${native}&out=${stable}`, pool.address, (p) => swap(p, "amountIn", small)],
    ["swap native out", `?in=${stable}&out=${native}`, pool.address, (p) => swap(p, "amountIn", "0.05")],
    ["swap exact out", `?in=${native}&out=${stable}`, pool.address, (p) => swap(p, "amountOut", "0.02")],
    ["swap approval", `?in=${stable}&out=${native}`, pool.address, (p) => swap(p, "amountIn", "0.05"), { allowance: false }],
    ["mint", `?tab=new&in=${native}&out=${stable}&fee=${pool.fee}`, pool.address, (p) => mint(p, "mintAmountA", "0.001")],
    ["pools", "?tab=pools", "", pools]
  ];
  for (let id = 1; id < 40; id++) {
    const owner = await chain.call(npm, "0x6352211e" + pad(id));
    const position = await chain.call(npm, "0x99fbab88" + pad(id));
    if (!owner || !position || position.length < 2 + 64 * 8 || BigInt("0x" + position.slice(2 + 64 * 7, 2 + 64 * 8)) === 0n) continue;
    list.push(["positions (owner of #" + id + ")", "?tab=positions", "0x" + owner.slice(-40), positions]);
    break;
  }
  return list;
}

function diff(a, b, at = "") {
  if (typeof a === "string" && /^[{[]/.test(a) && typeof b === "string" && /^[{[]/.test(b)) return diff(JSON.parse(a), JSON.parse(b), at);
  if (a && b && typeof a === "object" && typeof b === "object") {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) => diff(a[key], b[key], at + "." + key));
  }
  return a === b ? [] : [{ at: at.slice(1), old: a, new: b }];
}

if (SHOTS) fs.mkdirSync(SHOTS, { recursive:true });
if (process.argv.includes("--home")) {
  const { checkHome } = await import("./home.mjs");
  const chain = new Chain("bnb");
  try {
    // Home quotes reject blocks older than 90s. A pinned block goes stale while
    // the radar scan runs, and public nodes then answer "missing trie node".
    FREEZE_CLOCK = false;
    await chain.warm();
    let header;
    for (let attempt = 0; attempt < 4 && !header; attempt++) {
      header = (await chain.upstream("eth_getBlockByNumber", ["latest", false])).result;
      if (header && Math.abs(Date.now()/1000 - Number(header.timestamp)) <= 90) break;
      header = null;
      await sleep(1000);
    }
    if (!header) throw new Error("Could not read a recent BNB block for the Home checks.");
    chain.pinnedBlock = header.number;
    await checkHome({ open: (file, size, query = "") => Page.open(chain, "new", query, "", size, file),
      sleep, shots: SHOTS, chain, repin: async () => {} });
  } finally {
    chrome.kill();
    server.close();
  }
  process.exit(0);
}

let failed = 0;
for (const key of wanted) {
  const chain = new Chain(key);
  await chain.warm();
  for (const [name, query, user, action, options] of (await scenarios(chain)).filter(([name]) => name.includes(arg("only", "")))) {
    chain.allowance = !(options && options.allowance === false);
    chain.user = user;
    await chain.pin();
    const sides = NEW_ONLY ? ["new"] : ["old", "new"];
    const results = await Promise.all(sides.map(async (side) => {
      const page = await Page.open(chain, side, query, user);
      try {
        const out = await action(page);
        out.errors = page.errors;
        if (SHOTS) await page.shot(path.join(SHOTS, [key, name.replace(/\W+/g, "-"), side].join("_") + ".png"));
        return out;
      } catch (error) {
        return { crash: error.message, errors: page.errors };
      } finally {
        await page.close();
      }
    }));
    const last = results[results.length - 1];
    const changes = NEW_ONLY ? [] : diff(results[0], last);
    const signed = changes.filter((c) => /^(sent|calldata)/.test(c.at));
    const sent = (last.sent || []).length;
    // Without active liquidity neither page can quote; only the made-up trades are compared.
    const idle = name.startsWith("swap") && !chain.active;
    const expected = name === "pools" || idle ? 0 : name.startsWith("positions") ? 2 : 1;
    if (signed.length || last.crash || last.errors.length || sent < expected) failed++;
    console.log(`\n${key} · ${name}: ${sent} signature request(s), ${signed.length} calldata difference(s), ${changes.length - signed.length} text difference(s)`
      + (sent < expected ? ` · EXPECTED ${expected}` : "") + (idle ? " · no active liquidity on this network" : "") + (last.status ? ` · "${last.status}"` : ""));
    if (process.argv.includes("--verbose")) console.log(JSON.stringify({ ...last, text: undefined, review: undefined, approval: undefined }, null, 1));
    if (last.crash) console.log("  CRASH " + last.crash);
    last.errors.forEach((error) => console.log("  CONSOLE " + error));
    const seen = new Set();
    changes.filter((c) => { const id = c.at.split(".").pop() + c.old + c.new; return !seen.has(id) && seen.add(id); }).forEach((c) => console.log("  " + c.at + "\n    - " + JSON.stringify(c.old) + "\n    + " + JSON.stringify(c.new)));
  }
}
chrome.kill();
server.close();
console.log(failed ? `\n${failed} scenario(s) need a look.` : "\nEvery scenario asks the wallet for the same bytes.");
process.exit(failed ? 1 : 0);
