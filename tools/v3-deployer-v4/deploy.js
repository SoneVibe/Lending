// Local Uniswap V3 deployer for Polkadot Hub (420420419) and Paseo Hub Testnet (420420417).
// Signs only with window.ethereum. Creation bytecode comes from ./bytecode.json.
// Expected file and bytecode hashes come from ./hashes.json.
// Every other chain ID is refused, including BNB (56), Base (8453), Soneium (1868), and Astar (592).

(function () {
  "use strict";

  const MAINNET_WETH = "0xaf905e66038EcE89e03D843B35a11D262053B630";
  const EXPECTED_WETH_CODE_HASH = "0x7b89c60dc2917a55af4499bf906826594d914a3c4bedaee042ae49960a414aa1";
  const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

  const NETWORKS = {
    // WDOT is locked. Label bytes are ethers.encodeBytes32String("DOT").
    "420420419": {
      chainId: 420420419n,
      name: "Polkadot Hub",
      testnet: false,
      wethLocked: true,
      requireWethCodeHash: true,
      wrappedSymbol: "WDOT",
      weth: MAINNET_WETH,
      expectedWethCodeHash: EXPECTED_WETH_CODE_HASH,
      nativeCurrencyLabel: "DOT",
      nativeCurrencyLabelBytes: "0x444f540000000000000000000000000000000000000000000000000000000000",
      rpc: "https://eth-rpc.polkadot.io",
      explorer: "https://blockscout.polkadot.io",
      nativeCurrency: { name: "Polkadot", symbol: "DOT", decimals: 18 },
      auditNote: "",
    },
    // User-entered testnet WDOT. Label bytes are ethers.encodeBytes32String("PAS").
    "420420417": {
      chainId: 420420417n,
      name: "Paseo Hub Testnet",
      testnet: true,
      wethLocked: false,
      requireWethCodeHash: false,
      wrappedSymbol: "WDOT",
      weth: "",
      expectedWethCodeHash: EXPECTED_WETH_CODE_HASH,
      nativeCurrencyLabel: "PAS",
      nativeCurrencyLabelBytes: "0x5041530000000000000000000000000000000000000000000000000000000000",
      rpc: "https://eth-rpc-testnet.polkadot.io/",
      explorer: "https://blockscout-testnet.polkadot.io",
      nativeCurrency: { name: "Paseo", symbol: "PAS", decimals: 18 },
      auditNote: "TESTNET. Use a throwaway testnet wallet only. Never use the mainnet deployer key.",
    },
  };

  const FILE_NAMES = ["README.md", "bytecode.json", "deploy.js", "ethers-6.17.0.umd.min.js", "index.html"];
  const RECEIPT_WAIT_MS = 120000;

  const STEPS = [
    {
      id: "factory",
      name: "UniswapV3Factory",
      title: "UniswapV3Factory",
      runs: 800,
      runtimeBytes: 24535,
      types: [],
      link: false,
    },
    {
      id: "swapRouter",
      name: "SwapRouter",
      title: "SwapRouter",
      runs: 1000000,
      runtimeBytes: 12070,
      types: ["address", "address"],
      link: false,
    },
    {
      id: "nftDescriptor",
      name: "NFTDescriptor",
      title: "NFTDescriptor library",
      runs: 1000,
      runtimeBytes: 24541,
      types: [],
      link: false,
    },
    {
      id: "tokenDescriptor",
      name: "NonfungibleTokenPositionDescriptor",
      title: "NonfungibleTokenPositionDescriptor",
      runs: 1000,
      runtimeBytes: 5311,
      types: ["address", "bytes32"],
      link: true,
    },
    {
      id: "positionManager",
      name: "NonfungiblePositionManager",
      title: "NonfungiblePositionManager",
      runs: 2000,
      runtimeBytes: 24384,
      types: ["address", "address", "address"],
      link: false,
    },
    {
      id: "quoterV2",
      name: "QuoterV2",
      title: "QuoterV2",
      runs: 1000000,
      runtimeBytes: 8273,
      types: ["address", "address"],
      link: false,
    },
  ];

  const deployButton = document.getElementById("deploy");
  const resetButton = document.getElementById("reset");
  const downloadButton = document.getElementById("download");
  const signButton = document.getElementById("sign");
  const stepsEl = document.getElementById("steps");
  const messageEl = document.getElementById("message");
  const walletEl = document.getElementById("wallet");
  const compilerEl = document.getElementById("compiler");
  const filesEl = document.getElementById("files");
  const resultsEl = document.getElementById("results");
  const summaryEl = document.getElementById("summary");
  const reviewEl = document.getElementById("review");
  const reviewBodyEl = document.getElementById("review-body");
  const wethInput = document.getElementById("weth");
  const wethStatusEl = document.getElementById("weth-status");
  const testnetBannerEl = document.getElementById("testnet-banner");
  const verifyEl = document.getElementById("verify");
  const verifyListEl = document.getElementById("verify-list");
  const recoverButton = el("button", "Recover tx hash", "secondary");
  recoverButton.id = "recover";
  recoverButton.type = "button";
  recoverButton.disabled = true;
  resetButton.insertAdjacentElement("beforebegin", recoverButton);

  const stepEls = new Map();
  let contracts = null;
  let hashesManifest = null;
  let progress = emptyState(0);
  let running = false;
  let chainOk = false;
  let filesOk = false;
  let blocked = false;
  let network = null;
  let signWaiter = null;
  let signReject = null;
  let pendingReview = null;
  let deployGeneration = 0;
  let activeGeneration = 0;
  let runChainId = null;
  let lockedWeth = null;
  let lockedChainId = null;
  let lastGuard = null;

  resetButton.addEventListener("click", onReset);
  recoverButton.addEventListener("click", function () {
    recoverNextStep();
  });
  deployButton.addEventListener("click", function () {
    deployAll();
  });
  downloadButton.addEventListener("click", downloadJson);
  signButton.addEventListener("click", function () {
    if (signButton.disabled || !signWaiter || !pendingReview || !pendingReview.ok) return;
    signButton.disabled = true;
    const resolve = signWaiter;
    signWaiter = null;
    signReject = null;
    resolve();
  });

  if (wethInput) {
    wethInput.addEventListener("input", onWethEdited);
    wethInput.addEventListener("change", onWethEdited);
  }

  function emptyState(chainId) {
    return { version: 4, chainId: Number(chainId), deployer: null, weth: null, steps: {}, verification: null };
  }

  function storageKey(chainId) {
    return "sonevibe.uniswap-v3.v4." + chainId.toString();
  }

  function setMessage(text, isError) {
    messageEl.textContent = text || "";
    messageEl.className = isError ? "error" : "";
  }

  function explain(error) {
    const code = error && (error.code || (error.error && error.error.code));
    if (code === 4001 || code === "ACTION_REJECTED") {
      return "The wallet rejected the transaction. Finished steps were kept. Press Deploy all to continue.";
    }
    if (error && error.shortMessage) return error.shortMessage;
    if (error && error.message) return error.message;
    return String(error);
  }

  function parseChainId(value) {
    if (typeof value === "bigint") return value;
    if (typeof value === "number") return BigInt(value);
    if (typeof value !== "string" || value.length === 0) {
      throw new Error("The wallet returned an unreadable chain ID.");
    }
    return BigInt(value);
  }

  function wrongNetworkMessage(id) {
    const supported = "This deployer only supports Polkadot Hub mainnet (chain ID 420420419) and Paseo Hub Testnet (chain ID 420420417).";
    const named = {
      "56": "BNB Chain",
      "8453": "Base",
      "1868": "Soneium",
      "592": "Astar",
      "1": "Ethereum",
    };
    const label = named[id.toString()];
    if (label) {
      return "Wrong network (chain ID " + id.toString() + "). " + label + " is refused. " + supported;
    }
    return "Wrong network (chain ID " + id.toString() + "). " + supported;
  }

  function networkFor(id) {
    return NETWORKS[id.toString()] || null;
  }

  function assertNetworkTable() {
    const expected = {
      "420420419": {
        name: "Polkadot Hub",
        testnet: false,
        wethLocked: true,
        requireWethCodeHash: true,
        wrappedSymbol: "WDOT",
        weth: MAINNET_WETH,
        label: "DOT",
        rpc: "https://eth-rpc.polkadot.io",
      },
      "420420417": {
        name: "Paseo Hub Testnet",
        testnet: true,
        wethLocked: false,
        requireWethCodeHash: false,
        wrappedSymbol: "WDOT",
        weth: "",
        label: "PAS",
        rpc: "https://eth-rpc-testnet.polkadot.io/",
      },
    };
    ["56", "8453", "1868", "592", "1"].forEach(function (key) {
      if (NETWORKS[key]) throw new Error("Chain ID " + key + " must stay out of this deployer.");
    });
    const keys = Object.keys(NETWORKS).sort();
    if (keys.join(",") !== Object.keys(expected).sort().join(",")) {
      throw new Error("The network table is not Polkadot Hub and Paseo Hub Testnet.");
    }
    keys.forEach(function (key) {
      const item = NETWORKS[key];
      const want = expected[key];
      if (item.chainId !== BigInt(key)) throw new Error("Network chain id mismatch.");
      if (item.name !== want.name || item.wrappedSymbol !== want.wrappedSymbol) {
        throw new Error(key + " network name is wrong.");
      }
      if (item.testnet !== want.testnet || item.wethLocked !== want.wethLocked || item.requireWethCodeHash !== want.requireWethCodeHash) {
        throw new Error(item.name + " network flags are wrong.");
      }
      if (item.weth !== want.weth) throw new Error(item.name + " wrapped native is wrong.");
      if (item.wethLocked) {
        if (ethers.getAddress(item.weth) !== item.weth || item.weth === ZERO_ADDRESS) {
          throw new Error(item.name + " WDOT checksum is wrong.");
        }
        if (item.weth !== MAINNET_WETH) throw new Error("Polkadot Hub WDOT is not locked.");
      }
      if (item.expectedWethCodeHash.toLowerCase() !== EXPECTED_WETH_CODE_HASH.toLowerCase()) {
        throw new Error(item.name + " expected WDOT code hash is wrong.");
      }
      if (item.rpc !== want.rpc) throw new Error(item.name + " RPC is wrong.");
      if (item.nativeCurrencyLabel !== want.label) {
        throw new Error(item.name + " native currency label is not " + want.label + ".");
      }
      const encoded = ethers.encodeBytes32String(item.nativeCurrencyLabel);
      if (encoded.toLowerCase() !== String(item.nativeCurrencyLabelBytes).toLowerCase()) {
        throw new Error(item.name + " nativeCurrencyLabelBytes is not " + item.nativeCurrencyLabel + ".");
      }
    });
  }

  function assertBytecodeFile(data) {
    if (!data || data.solc !== "0.7.6+commit.7338295f") {
      throw new Error("bytecode.json was not built with solc 0.7.6.");
    }
    if (data.evmVersion !== "istanbul" || data.bytecodeHash !== "none") {
      throw new Error("bytecode.json does not use EVM istanbul and bytecode hash none.");
    }
    if (!Array.isArray(data.contracts) || data.contracts.length !== STEPS.length) {
      throw new Error("bytecode.json does not list the six deploy contracts.");
    }
    const byId = {};
    data.contracts.forEach(function (contract, index) {
      const step = STEPS[index];
      if (!contract || contract.id !== step.id || contract.name !== step.name) {
        throw new Error("bytecode.json is not in deploy order.");
      }
      if (contract.optimizerRuns !== step.runs || contract.runtimeBytes !== step.runtimeBytes) {
        throw new Error(step.name + " does not match the expected optimizer run or size.");
      }
      if (JSON.stringify(contract.constructorTypes) !== JSON.stringify(step.types)) {
        throw new Error(step.name + " constructor does not match.");
      }
      if (typeof contract.bytecode !== "string" || !contract.bytecode.startsWith("0x")) {
        throw new Error(step.name + " is missing creation bytecode.");
      }
      const hasPlaceholder = contract.bytecode.includes("__$");
      if (step.link) {
        if (!/^__\$[0-9a-fA-F]{34}\$__$/.test(contract.linkPlaceholder)) {
          throw new Error("The NFTDescriptor link placeholder is missing.");
        }
        if (!hasPlaceholder || contract.linkPlaceholderCount < 1) {
          throw new Error("The descriptor bytecode has no link placeholder.");
        }
        if (!Array.isArray(contract.linkPlaceholderOffsets) || contract.linkPlaceholderOffsets.length !== contract.linkPlaceholderCount) {
          throw new Error("The descriptor link offsets are incomplete.");
        }
      } else if (hasPlaceholder || contract.linkPlaceholder != null || contract.linkPlaceholderCount !== 0 || (contract.linkPlaceholderOffsets && contract.linkPlaceholderOffsets.length)) {
        throw new Error(step.name + " should not contain a library placeholder.");
      }
      byId[contract.id] = contract;
    });
    return byId;
  }

  function assertManifestShape(manifest) {
    if (!manifest || typeof manifest.files !== "object" || manifest.files == null) {
      throw new Error("hashes.json is missing file hashes.");
    }
    if (!manifest.creationBytecodeKeccak256 || typeof manifest.creationBytecodeKeccak256 !== "object") {
      throw new Error("hashes.json is missing creation bytecode hashes.");
    }
    const keys = Object.keys(manifest.files).sort();
    if (keys.join(",") !== FILE_NAMES.slice().sort().join(",")) {
      throw new Error("hashes.json file list is not the five deployer files.");
    }
    FILE_NAMES.forEach(function (name) {
      if (!/^[0-9a-f]{64}$/.test(String(manifest.files[name] || ""))) {
        throw new Error("hashes.json has a bad sha256 for " + name + ".");
      }
    });
    if (!/^0x[0-9a-fA-F]{64}$/.test(manifest.poolInitCodeHash || "")) {
      throw new Error("hashes.json pool init code hash is missing.");
    }
    STEPS.forEach(function (step) {
      if (!/^0x[0-9a-fA-F]{64}$/.test(manifest.creationBytecodeKeccak256[step.id] || "")) {
        throw new Error("hashes.json is missing the creation bytecode hash for " + step.name + ".");
      }
    });
  }

  function nonEmptyCode(code) {
    return typeof code === "string" && /^0x[0-9a-fA-F]{2,}$/.test(code);
  }

  function isHexHash(value) {
    return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
  }

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  async function sha256Hex(bytes) {
    if (!crypto || !crypto.subtle || typeof crypto.subtle.digest !== "function") {
      throw new Error("This browser cannot compute SHA-256. Open the page from the local server in the README.");
    }
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const view = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < view.length; i += 1) {
      hex += view[i].toString(16).padStart(2, "0");
    }
    return hex;
  }

  async function fetchBytes(name) {
    const response = await fetch("./" + name, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load " + name + ".");
    return new Uint8Array(await response.arrayBuffer());
  }

  async function loadHashes() {
    const bytes = await fetchBytes("hashes.json");
    const digest = await sha256Hex(bytes);
    let manifest;
    try {
      manifest = JSON.parse(new TextDecoder().decode(bytes));
    } catch (error) {
      throw new Error("hashes.json could not be read.");
    }
    assertManifestShape(manifest);
    return { manifest: manifest, sha256: digest };
  }

  async function assertFiles(manifest) {
    for (let i = 0; i < FILE_NAMES.length; i += 1) {
      const name = FILE_NAMES[i];
      const got = await sha256Hex(await fetchBytes(name));
      if (got !== String(manifest.files[name]).toLowerCase()) {
        throw new Error(name + " sha256 does not match hashes.json. This page will not send a transaction.");
      }
    }
  }

  function creationBytecodeHash(bytecode) {
    if (/^0x[0-9a-fA-F]+$/.test(bytecode)) return ethers.keccak256(bytecode);
    return ethers.keccak256(ethers.toUtf8Bytes(bytecode));
  }

  function assertCreationHashes() {
    STEPS.forEach(function (step) {
      const actual = creationBytecodeHash(contracts[step.id].bytecode);
      const expected = hashesManifest.creationBytecodeKeccak256[step.id];
      if (actual.toLowerCase() !== expected.toLowerCase()) {
        throw new Error(step.name + " bytecode does not match hashes.json. This page will not send it.");
      }
    });
  }

  function sameNonce(left, right) {
    try {
      return BigInt(left) === BigInt(right);
    } catch (error) {
      return false;
    }
  }

  function chainIdOf(tx) {
    if (!tx || tx.chainId == null || tx.chainId === "") return null;
    try {
      return BigInt(tx.chainId);
    } catch (error) {
      return -1n;
    }
  }

  function hasUnverifiedChainId(tx) {
    const id = chainIdOf(tx);
    return id === null || id === 0n;
  }

  function txProblem(tx, deployer, expectedData, net) {
    if (!tx) return "the transaction was not found";
    if (!tx.from || tx.from.toLowerCase() !== deployer.toLowerCase()) {
      return "the transaction was not sent by the connected account";
    }
    if (tx.to != null) return "the transaction is not a contract creation";
    const id = chainIdOf(tx);
    if (id !== null && id !== 0n && id !== net.chainId) {
      return "the transaction chain ID is not " + net.chainId.toString();
    }
    if (!tx.data || tx.data.toLowerCase() !== expectedData.toLowerCase()) {
      return "the transaction data does not match this contract";
    }
    return "";
  }

  function receiptProblem(receipt, savedAddress) {
    if (!receipt || Number(receipt.status) !== 1) return "the transaction did not succeed";
    if (!receipt.contractAddress || ethers.getAddress(receipt.contractAddress) !== ethers.getAddress(savedAddress)) {
      return "the receipt contract address does not match the saved address";
    }
    return "";
  }

  function discardFrom(state, step) {
    const index = STEPS.findIndex(function (item) { return item.id === step.id; });
    if (index < 0) return;
    for (let i = index; i < STEPS.length; i += 1) delete state.steps[STEPS[i].id];
    if (Object.keys(state.steps).length === 0) state.deployer = null;
    state.verification = null;
    saveState(state);
  }

  function rejectSaved(state, step, reason) {
    discardFrom(state, step);
    const error = new Error(step.name + " saved progress is invalid: " + reason + ". That step was discarded and will not be reused. Reset saved progress to clear every saved step.");
    error.stepId = step.id;
    throw error;
  }

  function assertDistinctHashes(state) {
    const seen = {};
    STEPS.forEach(function (step) {
      const item = state.steps[step.id];
      if (!item || !item.txHash) return;
      const key = item.txHash.toLowerCase();
      if (seen[key]) {
        rejectSaved(state, step, "it uses the same transaction hash as " + seen[key]);
      }
      seen[key] = step.name;
    });
  }

  function loadState(chainId) {
    const raw = localStorage.getItem(storageKey(chainId));
    if (!raw) return emptyState(chainId);
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error("Saved progress could not be read. Reset saved progress.");
    }
    if (!parsed || parsed.version !== 4 || parsed.chainId !== Number(chainId) || typeof parsed.steps !== "object" || parsed.steps == null) {
      throw new Error("Saved progress is not for this deployer. Reset saved progress.");
    }
    const steps = {};
    let blockedStep = false;
    STEPS.forEach(function (step) {
      const item = parsed.steps[step.id];
      if (!item) {
        blockedStep = true;
        return;
      }
      if (blockedStep) {
        throw new Error("Saved progress is out of order. Reset saved progress.");
      }
      if (!isHexHash(item.txHash)) {
        throw new Error("Saved progress has a bad transaction hash. Reset saved progress.");
      }
      if (item.address) {
        const block = item.block == null ? null : Number(item.block);
        steps[step.id] = {
          address: ethers.getAddress(item.address),
          txHash: item.txHash,
          block: Number.isInteger(block) ? block : null,
        };
      } else {
        steps[step.id] = { address: null, txHash: item.txHash, block: null };
        blockedStep = true;
      }
    });
    const deployer = parsed.deployer ? ethers.getAddress(parsed.deployer) : null;
    if (Object.keys(steps).length > 0 && !deployer) {
      throw new Error("Saved progress has no deployer account. Reset saved progress.");
    }
    const savedWeth = parsed.weth ? ethers.getAddress(parsed.weth) : null;
    if (Object.keys(steps).length > 0 && !savedWeth) {
      throw new Error("Saved progress has no WDOT address. Reset saved progress.");
    }
    if (savedWeth === ZERO_ADDRESS) {
      throw new Error("Saved progress WDOT is the zero address. Reset saved progress.");
    }
    return {
      version: 4,
      chainId: Number(chainId),
      deployer: deployer,
      weth: savedWeth,
      steps: steps,
      verification: parsed.verification && typeof parsed.verification === "object" ? parsed.verification : null,
    };
  }

  function saveState(state) {
    if (lockedWeth) state.weth = lockedWeth;
    localStorage.setItem(storageKey(state.chainId), JSON.stringify(state));
    progress = state;
  }

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function copyButton(value) {
    const button = el("button", "Copy", "copy");
    button.type = "button";
    button.addEventListener("click", function () {
      copyText(value, button);
    });
    return button;
  }

  function copyText(value, button) {
    const previous = button.textContent;
    function mark(text) {
      button.textContent = text;
      setTimeout(function () {
        button.textContent = previous;
      }, 1200);
    }
    function fallback() {
      const area = document.createElement("textarea");
      area.value = value;
      area.setAttribute("readonly", "");
      document.body.append(area);
      area.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (error) {
        ok = false;
      }
      area.remove();
      mark(ok ? "Copied" : "Copy failed");
    }
    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      fallback();
      return;
    }
    navigator.clipboard.writeText(value).then(function () {
      mark("Copied");
    }).catch(fallback);
  }

  function valueRow(label, value) {
    const wrap = el("p");
    wrap.append(el("span", label + " "), el("code", value), copyButton(value));
    return wrap;
  }

  function buildList() {
    STEPS.forEach(function (step, index) {
      const item = el("li");
      const status = el("p", "", "status");
      status.setAttribute("aria-live", "polite");
      const gas = el("p", "", "gas");
      const detail = el("div", "", "detail");
      item.append(
        el("h2", (index + 1) + ". " + step.title),
        el("p", "Optimizer runs: " + step.runs.toLocaleString("en-US"), "meta"),
        status,
        gas,
        detail
      );
      stepsEl.append(item);
      stepEls.set(step.id, { status: status, gas: gas, detail: detail });
    });
  }

  function renderStep(step, statusText) {
    const nodes = stepEls.get(step.id);
    const saved = progress.steps[step.id];
    nodes.detail.textContent = "";
    const label = typeof statusText === "string" ? statusText : "";
    if (!saved) {
      nodes.status.textContent = label || "Waiting.";
      return;
    }
    if (saved.address) {
      nodes.status.textContent = label || "Saved in this browser. Code is checked again when you press Deploy all.";
      nodes.detail.append(valueRow("Address", saved.address), valueRow("Transaction", saved.txHash));
      return;
    }
    nodes.status.textContent = label || "Transaction submitted. Press Deploy all to wait for the receipt.";
    nodes.detail.append(valueRow("Transaction", saved.txHash));
  }

  function renderAll() {
    STEPS.forEach(function (step) {
      renderStep(step);
    });
    renderResults();
  }

  function allDeployed() {
    return STEPS.every(function (step) {
      const saved = progress.steps[step.id];
      return saved && saved.address && saved.txHash;
    });
  }

  function report() {
    return buildDeploymentDocument(network, progress, hashesManifest, progress.verification);
  }

  function renderResults() {
    summaryEl.textContent = "";
    if (!allDeployed()) {
      resultsEl.hidden = true;
      return;
    }
    STEPS.forEach(function (step) {
      const saved = progress.steps[step.id];
      const row = document.createElement("tr");
      const nameCell = el("td", step.name);
      const addressCell = el("td");
      const txCell = el("td");
      addressCell.append(el("code", saved.address), copyButton(saved.address));
      txCell.append(el("code", saved.txHash), copyButton(saved.txHash));
      row.append(nameCell, addressCell, txCell);
      summaryEl.append(row);
    });
    resultsEl.hidden = false;
  }

  function downloadJson() {
    if (!allDeployed() || !network) return;
    const blob = new Blob([JSON.stringify(report(), null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "uniswap-v3-" + network.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + network.chainId.toString() + ".json";
    document.body.append(link);
    link.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      link.remove();
    }, 1500);
  }

  function updateButtons() {
    const canAct = !running && !blocked && !!contracts && filesOk && chainOk;
    deployButton.disabled = !canAct;
    recoverButton.disabled = !canAct || allDeployed();
    if (!signWaiter) signButton.disabled = true;
  }

  function setBusy(isBusy) {
    running = isBusy;
    if (!isBusy) runChainId = null;
    resetButton.disabled = isBusy;
    if (isBusy) signButton.disabled = true;
    updateButtons();
  }

  async function readChainId() {
    if (!window.ethereum || typeof window.ethereum.request !== "function") {
      throw new Error("MetaMask is not available. This page only signs with window.ethereum.");
    }
    return parseChainId(await window.ethereum.request({ method: "eth_chainId" }));
  }

  async function assertChain() {
    const id = await readChainId();
    if (running && (blocked || activeGeneration !== deployGeneration || (runChainId != null && id !== runChainId))) {
      blocked = true;
      if (activeGeneration === deployGeneration) deployGeneration += 1;
      throw new Error(CHAIN_LOCK_MESSAGE);
    }
    const table = networkFor(id);
    if (!table) throw new Error(wrongNetworkMessage(id));
    network = materialize(table);
    return network;
  }

  async function refreshWallet() {
    if (!window.ethereum || typeof window.ethereum.request !== "function") {
      chainOk = false;
      network = null;
      syncWethField(null);
      walletEl.textContent = "MetaMask is not available. This page only signs with window.ethereum.";
      updateButtons();
      return;
    }
    try {
      const id = await readChainId();
      const accounts = await window.ethereum.request({ method: "eth_accounts" });
      const account = accounts && accounts[0] ? ethers.getAddress(accounts[0]) : null;
      const table = networkFor(id);
      chainOk = !!table;
      if (!chainOk) {
        network = null;
        walletEl.textContent = wrongNetworkMessage(id);
        syncWethField(null);
      } else if (!running) {
        progress = contracts ? loadState(table.chainId) : emptyState(table.chainId);
        if (contracts) adoptSavedWeth(progress, table);
        network = materialize(table);
        syncWethField(network);
        walletEl.textContent = walletSummary(network, account);
        renderAll();
        if (progress.verification) renderVerification(progress.verification);
      } else {
        walletEl.textContent = walletSummary(materialize(table), account);
      }
    } catch (error) {
      if (!network) chainOk = false;
      walletEl.textContent = explain(error);
      setMessage(explain(error), true);
    }
    if (!running) updateButtons();
  }

  function paint() {
    return new Promise(function (resolve) {
      requestAnimationFrame(function () {
        requestAnimationFrame(resolve);
      });
    });
  }

  function linkLibrary(contract, libraryAddress) {
    const placeholder = contract.linkPlaceholder;
    if (!/^__\$[0-9a-fA-F]{34}\$__$/.test(placeholder)) {
      throw new Error("The NFTDescriptor link placeholder is missing or invalid.");
    }
    const body = contract.bytecode.slice(2);
    const parts = body.split(placeholder);
    const found = parts.length - 1;
    if (found < 1) throw new Error("The NFTDescriptor link placeholder is missing from the bytecode.");
    if (found !== contract.linkPlaceholderCount) {
      throw new Error("The NFTDescriptor link placeholder count does not match the bytecode.");
    }
    const offsets = contract.linkPlaceholderOffsets;
    if (!Array.isArray(offsets) || offsets.length !== found) {
      throw new Error("The NFTDescriptor link offsets do not match the bytecode.");
    }
    offsets.forEach(function (offset) {
      if (body.slice(offset * 2, offset * 2 + placeholder.length) !== placeholder) {
        throw new Error("The NFTDescriptor link placeholder is missing at a recorded offset.");
      }
    });
    const bare = ethers.getAddress(libraryAddress).slice(2).toLowerCase();
    if (!/^[\da-f]{40}$/.test(bare)) throw new Error("The NFTDescriptor address is not 20 bytes.");
    const linked = parts.join(bare);
    if (linked.includes(placeholder) || linked.includes("__$") || linked.length !== body.length) {
      throw new Error("The NFTDescriptor link placeholder was not fully replaced.");
    }
    if (!/^[\da-f]+$/.test(linked)) throw new Error("The linked bytecode is not hex.");
    offsets.forEach(function (offset) {
      if (linked.slice(offset * 2, offset * 2 + 40) !== bare) {
        throw new Error("The NFTDescriptor address was not written at a link offset.");
      }
    });
    return "0x" + linked;
  }

  function appendConstructor(bytecode, types, values) {
    if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(bytecode)) {
      throw new Error("Creation bytecode is not hex.");
    }
    if (types.length !== values.length) throw new Error("Wrong number of constructor arguments.");
    if (types.length === 0) return bytecode;
    const encoded = ethers.AbiCoder.defaultAbiCoder().encode(types, values);
    if (!/^0x(?:[0-9a-fA-F]{64})+$/.test(encoded)) throw new Error("Constructor encoding failed.");
    return bytecode + encoded.slice(2);
  }

  function constructorArgs(step, addresses, net) {
    if (step.id === "factory" || step.id === "nftDescriptor") return [];
    if (step.id === "swapRouter" || step.id === "quoterV2") return [addresses.factory, net.weth];
    if (step.id === "tokenDescriptor") return [net.weth, net.nativeCurrencyLabelBytes];
    if (step.id === "positionManager") return [addresses.factory, net.weth, addresses.tokenDescriptor];
    throw new Error("Unknown deploy step " + step.id);
  }

  function takesWeth(step) {
    return step.id === "swapRouter" || step.id === "quoterV2" || step.id === "tokenDescriptor" || step.id === "positionManager";
  }

  function buildInitCode(step, addresses, net) {
    const contract = contracts[step.id];
    let bytecode = contract.bytecode;
    if (step.link) {
      if (!addresses.nftDescriptor) throw new Error("NFTDescriptor is not deployed yet.");
      bytecode = linkLibrary(contract, addresses.nftDescriptor);
    } else if (bytecode.includes("__$")) {
      throw new Error(step.name + " still contains a library placeholder.");
    }
    return appendConstructor(bytecode, step.types, constructorArgs(step, addresses, net));
  }

  function calldataMatchesNetwork(step, data, net) {
    if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(data)) return false;
    const argBytes = step.types.length * 32;
    if (argBytes === 0) return !takesWeth(step);
    const dataBytes = (data.length - 2) / 2;
    if (dataBytes <= argBytes) return false;
    const prefix = data.slice(0, data.length - argBytes * 2);
    if (!step.link && prefix.toLowerCase() !== contracts[step.id].bytecode.toLowerCase()) return false;
    let decoded;
    try {
      decoded = ethers.AbiCoder.defaultAbiCoder().decode(step.types, "0x" + data.slice(data.length - argBytes * 2));
    } catch (error) {
      return false;
    }
    if (step.id === "swapRouter" || step.id === "quoterV2") {
      return ethers.getAddress(decoded[1]) === net.weth;
    }
    if (step.id === "tokenDescriptor") {
      return ethers.getAddress(decoded[0]) === net.weth && String(decoded[1]).toLowerCase() === net.nativeCurrencyLabelBytes.toLowerCase();
    }
    if (step.id === "positionManager") {
      return ethers.getAddress(decoded[1]) === net.weth;
    }
    return false;
  }

  async function prepareReview(step, addresses) {
    await assertFiles(hashesManifest);
    const net = await assertChain();
    const again = await assertChain();
    if (again.chainId !== net.chainId || again.weth !== net.weth || again.nativeCurrencyLabelBytes.toLowerCase() !== net.nativeCurrencyLabelBytes.toLowerCase()) {
      throw new Error("The wallet network changed while preparing " + step.name + ".");
    }
    if (ethers.encodeBytes32String(net.nativeCurrencyLabel).toLowerCase() !== net.nativeCurrencyLabelBytes.toLowerCase()) {
      throw new Error(net.name + " nativeCurrencyLabelBytes is not " + net.nativeCurrencyLabel + ".");
    }
    const creationActual = creationBytecodeHash(contracts[step.id].bytecode);
    const creationExpected = hashesManifest.creationBytecodeKeccak256[step.id];
    const creationOk = creationActual.toLowerCase() === creationExpected.toLowerCase();
    const data = buildInitCode(step, addresses, net);
    const expectedData = buildInitCode(step, addresses, again);
    const actualHash = ethers.keccak256(data);
    const expectedHash = ethers.keccak256(expectedData);
    const initOk = data.toLowerCase() === expectedData.toLowerCase() && actualHash.toLowerCase() === expectedHash.toLowerCase();
    const wethOk = calldataMatchesNetwork(step, data, net);
    const ok = creationOk && initOk && wethOk;
    return {
      step: step,
      network: net,
      data: data,
      actualHash: actualHash,
      expectedHash: expectedHash,
      creationActual: creationActual,
      creationExpected: creationExpected,
      ok: ok,
      wethOk: wethOk,
      creationOk: creationOk,
      initOk: initOk,
    };
  }

  function walletSummary(net, account) {
    const wrapped = net.weth
      ? "Wrapped native " + net.wrappedSymbol + " " + net.weth + "."
      : "Wrapped native " + net.wrappedSymbol + " is entered on this page for the testnet.";
    const label = " Native currency label " + net.nativeCurrencyLabel + ".";
    const note = net.auditNote ? " " + net.auditNote : "";
    const prefix = net.testnet ? "TESTNET " : "";
    if (account) {
      return prefix + "Connected account " + account + " on " + net.name + " (chain ID " + net.chainId.toString() + "). " + wrapped + label + note;
    }
    return prefix + net.name + " (chain ID " + net.chainId.toString() + "). " + wrapped + label + note + " Press Deploy all to connect MetaMask.";
  }

  function wethLabel(step, net) {
    if (!takesWeth(step)) {
      return net.weth + " (not a constructor argument of " + step.name + ")";
    }
    return net.weth + " (" + step.name + " constructor argument)";
  }

  function renderReview(review) {
    reviewEl.hidden = false;
    reviewEl.className = review.ok ? "" : "blocked";
    reviewBodyEl.textContent = "";
    const note = review.ok
      ? "Hashes match. Press Sign this transaction."
      : "Hashes differ. Signing is blocked.";
    const rows = [
      el("h2", "Review before signing"),
      valueRow("Network", review.network.name),
      valueRow("Chain ID", review.network.chainId.toString()),
      valueRow("Contract", review.step.title),
      valueRow("Wrapped native", wethLabel(review.step, review.network)),
    ];
    if (review.step.id === "tokenDescriptor") {
      rows.push(valueRow("Native currency label", review.network.nativeCurrencyLabel));
      rows.push(valueRow("nativeCurrencyLabelBytes", review.network.nativeCurrencyLabelBytes));
    }
    rows.push(
      valueRow("Init code keccak256", review.actualHash),
      valueRow("Expected init code keccak256", review.expectedHash),
      valueRow("Creation bytecode keccak256", review.creationActual),
      valueRow("Expected creation bytecode keccak256", review.creationExpected),
      el("p", note, review.ok ? "" : "error")
    );
    if (review.network.auditNote) rows.push(el("p", review.network.auditNote, "error"));
    if (lastGuard && lastGuard.address) {
      rows.push(valueRow("WDOT runtime keccak256", lastGuard.codeHash));
      rows.push(valueRow("Expected WDOT runtime keccak256", review.network.expectedWethCodeHash));
    }
    reviewBodyEl.append.apply(reviewBodyEl, rows);
    const nodes = stepEls.get(review.step.id);
    nodes.detail.textContent = "";
    const detailRows = [
      valueRow("Network", review.network.name + " (chain ID " + review.network.chainId.toString() + ")"),
      valueRow("Wrapped native", wethLabel(review.step, review.network)),
    ];
    if (review.step.id === "tokenDescriptor") {
      detailRows.push(valueRow("Native currency label", review.network.nativeCurrencyLabel));
      detailRows.push(valueRow("nativeCurrencyLabelBytes", review.network.nativeCurrencyLabelBytes));
    }
    detailRows.push(
      valueRow("Init code keccak256", review.actualHash),
      valueRow("Expected init code keccak256", review.expectedHash)
    );
    if (review.network.auditNote) detailRows.push(el("p", review.network.auditNote, "error"));
    nodes.detail.append.apply(nodes.detail, detailRows);
  }

  function blockSigning(review) {
    blocked = true;
    pendingReview = review;
    signWaiter = null;
    signButton.disabled = true;
    if (review) renderReview(review);
    updateButtons();
  }

  function waitForSign() {
    return new Promise(function (resolve, reject) {
      signWaiter = resolve;
      signReject = reject;
    });
  }

  async function codeAt(provider, address) {
    let code = "0x";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      code = await provider.getCode(address);
      if (nonEmptyCode(code)) return code;
      await sleep(400);
    }
    return code;
  }

  async function loadTx(provider, hash) {
    let tx = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      tx = await provider.getTransaction(hash);
      if (tx) return tx;
      await sleep(400);
    }
    return null;
  }

  async function finishReceipt(provider, step, state, txHash, receipt, deployer, tx, net) {
    assertSameRun();
    if (!receipt || Number(receipt.status) !== 1) {
      delete state.steps[step.id];
      saveState(state);
      throw new Error(step.name + " transaction reverted. Press Deploy all to try that step again.");
    }
    const confirmed = await assertChain();
    if (confirmed.chainId !== net.chainId) {
      throw new Error(wrongNetworkMessage(confirmed.chainId));
    }
    const sent = tx || await loadTx(provider, txHash);
    const sentChainId = chainIdOf(sent);
    if (sentChainId !== null && sentChainId !== 0n && sentChainId !== net.chainId) {
      rejectSaved(state, step, "the transaction chain ID is not " + net.chainId.toString());
    }
    let verifiedReceipt = receipt;
    if (hasUnverifiedChainId(sent)) {
      const still = await assertChain();
      if (still.chainId !== net.chainId) {
        rejectSaved(state, step, "eth_chainId changed while the transaction chain ID was missing");
      }
      verifiedReceipt = await provider.getTransactionReceipt(txHash);
      if (!verifiedReceipt || Number(verifiedReceipt.status) !== 1) {
        rejectSaved(state, step, "the transaction receipt was not confirmed with status 1 on chain ID " + net.chainId.toString());
      }
    }
    let deployed = verifiedReceipt.contractAddress || receipt.contractAddress;
    if (!deployed) {
      if (!sent || sent.to != null || !sent.from || sent.from.toLowerCase() !== deployer.toLowerCase()) {
        rejectSaved(state, step, "the receipt has no contract address from the connected account on chain ID " + net.chainId.toString());
      }
      deployed = ethers.getCreateAddress({ from: sent.from, nonce: sent.nonce });
    }
    deployed = ethers.getAddress(deployed);
    await assertChain();
    const code = await codeAt(provider, deployed);
    if (!nonEmptyCode(code)) {
      rejectSaved(state, step, "the address " + deployed + " has no code");
    }
    const blockNumber = verifiedReceipt && verifiedReceipt.blockNumber != null
      ? Number(verifiedReceipt.blockNumber)
      : (receipt && receipt.blockNumber != null ? Number(receipt.blockNumber) : null);
    state.steps[step.id] = {
      address: deployed,
      txHash: txHash,
      block: Number.isInteger(blockNumber) ? blockNumber : null,
    };
    assertDistinctHashes(state);
    saveState(state);
    return deployed;
  }

  async function waitForMined(tx, step, deployer, expectedData, state, net) {
    let watched = tx;
    if (tx.blockNumber == null && typeof tx.replaceableTransaction === "function") {
      const current = Number(await tx.provider.getBlockNumber());
      watched = tx.replaceableTransaction(current);
    }
    try {
      const receipt = await watched.wait(1, RECEIPT_WAIT_MS);
      return { receipt: receipt, hash: tx.hash, tx: tx };
    } catch (error) {
      if (error && error.code === "TIMEOUT") {
        const stopped = new Error(step.name + " is still pending (" + tx.hash + "). Check MetaMask, then press Deploy all to resume.");
        stopped.stepId = step.id;
        throw stopped;
      }
      if (error && error.code === "TRANSACTION_REPLACED" && error.reason === "repriced" && error.replacement && error.receipt) {
        const replacement = error.replacement;
        const accepted = sameNonce(replacement.nonce, tx.nonce)
          && BigInt(replacement.value || 0) === 0n
          && !txProblem(replacement, deployer, expectedData, net)
          && Number(error.receipt.status) === 1;
        if (accepted) {
          await assertChain();
          const nextHash = replacement.hash || error.hash;
          if (!isHexHash(nextHash)) rejectSaved(state, step, "the replacement transaction hash is unreadable");
          if (nextHash.toLowerCase() !== String(tx.hash).toLowerCase()) {
            const previous = state.steps[step.id];
            state.steps[step.id] = { address: null, txHash: nextHash };
            try {
              assertDistinctHashes(state);
            } catch (distinctError) {
              state.steps[step.id] = previous;
              saveState(state);
              throw distinctError;
            }
            saveState(state);
          }
          return { receipt: error.receipt, hash: nextHash, tx: replacement };
        }
      }
      if (error && error.code === "TRANSACTION_REPLACED") {
        const stopped = new Error(step.name + " was replaced in MetaMask (" + tx.hash + "). Check MetaMask, then press Deploy all to resume. Reset saved progress if that transaction was cancelled.");
        stopped.stepId = step.id;
        throw stopped;
      }
      if (error && error.code === "CALL_EXCEPTION") {
        delete state.steps[step.id];
        saveState(state);
        throw new Error(step.name + " transaction reverted. Press Deploy all to try that step again.");
      }
      throw error;
    }
  }

  async function approveSignature(step, addresses, nodes) {
    const review = await prepareReview(step, addresses);
    pendingReview = review;
    renderReview(review);
    await paint();
    if (!review.ok) {
      blockSigning(review);
      throw new Error(step.name + " init code hash does not match the expected value. Signing is blocked.");
    }
    nodes.status.textContent = "Review the hash, then press Sign this transaction.";
    signButton.disabled = false;
    await waitForSign();
    signButton.disabled = true;
    const confirmed = await prepareReview(step, addresses);
    pendingReview = confirmed;
    renderReview(confirmed);
    if (!confirmed.ok || confirmed.actualHash.toLowerCase() !== review.actualHash.toLowerCase() || confirmed.data.toLowerCase() !== review.data.toLowerCase() || confirmed.network.chainId !== review.network.chainId) {
      blockSigning(confirmed);
      throw new Error(step.name + " changed before it was signed. The transaction was not sent.");
    }
    const fresh = await assertChain();
    if (fresh.chainId !== confirmed.network.chainId || fresh.weth !== confirmed.network.weth) {
      blockSigning(confirmed);
      throw new Error(wrongNetworkMessage(fresh.chainId));
    }
    return confirmed;
  }

  const CHAIN_LOCK_MESSAGE = "The wallet chain changed during deployment. This run is locked and no further transactions will be sent. Reload the page to start again.";

  function assertSameRun() {
    if (blocked || activeGeneration !== deployGeneration) {
      blocked = true;
      throw new Error(CHAIN_LOCK_MESSAGE);
    }
  }

  function onChainChanged() {
    if (!running) {
      lockedWeth = null;
      lockedChainId = null;
      lastGuard = null;
      refreshWallet();
      return;
    }
    blocked = true;
    chainOk = false;
    deployGeneration += 1;
    const error = new Error(CHAIN_LOCK_MESSAGE);
    setMessage(error.message, true);
    if (signReject) {
      const reject = signReject;
      signWaiter = null;
      signReject = null;
      signButton.disabled = true;
      reject(error);
    }
    updateButtons();
  }

  function materialize(table) {
    const copy = {
      chainId: table.chainId,
      name: table.name,
      testnet: table.testnet === true,
      wethLocked: table.wethLocked === true,
      requireWethCodeHash: table.requireWethCodeHash === true,
      wrappedSymbol: table.wrappedSymbol,
      weth: table.weth,
      expectedWethCodeHash: table.expectedWethCodeHash,
      nativeCurrencyLabel: table.nativeCurrencyLabel,
      nativeCurrencyLabelBytes: table.nativeCurrencyLabelBytes,
      rpc: table.rpc,
      explorer: table.explorer,
      nativeCurrency: table.nativeCurrency,
      auditNote: table.auditNote || "",
    };
    if (copy.wethLocked) {
      copy.weth = ethers.getAddress(MAINNET_WETH);
    } else if (lockedWeth && lockedChainId === table.chainId) {
      copy.weth = lockedWeth;
    } else {
      copy.weth = "";
    }
    return copy;
  }

  function parseTestnetWeth(raw) {
    const value = String(raw || "").trim();
    if (!value || !ethers.isAddress(value)) {
      throw new Error("Enter a checksummed WDOT address for Paseo Hub Testnet.");
    }
    let checksum;
    try {
      checksum = ethers.getAddress(value);
    } catch (error) {
      throw new Error("Enter a checksummed WDOT address for Paseo Hub Testnet.");
    }
    if (value !== checksum) {
      throw new Error("WDOT address must be checksummed (" + checksum + ").");
    }
    if (checksum === ZERO_ADDRESS) {
      throw new Error("WDOT address must not be the zero address.");
    }
    return checksum;
  }

  function resolvedWethAddress(net) {
    if (net.wethLocked) {
      const locked = ethers.getAddress(MAINNET_WETH);
      if (net.chainId !== 420420419n || ethers.getAddress(net.weth) !== locked || locked === ZERO_ADDRESS) {
        throw new Error("Polkadot Hub WDOT is not the locked address. Deployment is refused.");
      }
      return locked;
    }
    if (net.chainId !== 420420417n) {
      throw new Error("A user-entered WDOT address is only accepted on Paseo Hub Testnet.");
    }
    return parseTestnetWeth(wethInput ? wethInput.value : "");
  }

  function bytecodeEmpty(code) {
    return typeof code !== "string" || !/^0x[0-9a-fA-F]{2,}$/.test(code);
  }

  function onWethEdited() {
    if (!wethInput || !wethStatusEl) return;
    if (!network || network.wethLocked) {
      if (wethInput) {
        wethInput.value = ethers.getAddress(MAINNET_WETH);
        wethInput.disabled = true;
        wethInput.readOnly = true;
      }
      return;
    }
    if (running) return;
    lockedWeth = null;
    lockedChainId = null;
    lastGuard = null;
    const raw = wethInput.value.trim();
    if (!raw) {
      wethStatusEl.textContent = "Enter a checksummed Paseo WDOT address. Throwaway testnet wallet only.";
      wethStatusEl.className = "warn";
      return;
    }
    try {
      const parsed = parseTestnetWeth(raw);
      wethStatusEl.textContent = "Checksummed WDOT " + parsed + ". Bytecode is checked when you press Deploy all.";
      wethStatusEl.className = "";
    } catch (error) {
      wethStatusEl.textContent = error.message;
      wethStatusEl.className = "fail";
    }
  }

  function syncWethField(net) {
    if (!wethInput || !wethStatusEl || !testnetBannerEl) return;
    if (!net) {
      testnetBannerEl.hidden = true;
      wethInput.disabled = true;
      wethInput.readOnly = true;
      return;
    }
    testnetBannerEl.hidden = !net.testnet;
    if (net.wethLocked) {
      wethInput.value = ethers.getAddress(MAINNET_WETH);
      wethInput.disabled = true;
      wethInput.readOnly = true;
      if (!lastGuard) {
        wethStatusEl.textContent = "Polkadot Hub WDOT is locked to " + MAINNET_WETH + ". This field cannot be edited.";
        wethStatusEl.className = "";
      }
      return;
    }
    wethInput.disabled = false;
    wethInput.readOnly = false;
    if (!lastGuard && !wethStatusEl.textContent) {
      wethStatusEl.textContent = "Enter a checksummed Paseo WDOT address. Throwaway testnet wallet only.";
      wethStatusEl.className = "warn";
    }
  }

  function adoptSavedWeth(state, table) {
    if (!state || !state.weth || !table) return;
    const saved = ethers.getAddress(state.weth);
    if (saved === ZERO_ADDRESS) {
      throw new Error("Saved progress WDOT is the zero address. Reset saved progress.");
    }
    if (table.wethLocked) {
      if (saved !== ethers.getAddress(MAINNET_WETH)) {
        throw new Error("Saved progress WDOT does not match the locked Polkadot Hub WDOT. Reset saved progress.");
      }
      lockedWeth = saved;
      lockedChainId = table.chainId;
      return;
    }
    const typed = wethInput ? wethInput.value.trim() : "";
    if (typed) {
      const current = parseTestnetWeth(typed);
      if (current !== saved) {
        throw new Error("Saved progress WDOT is " + saved + ". Enter that address, or reset saved progress.");
      }
    } else if (wethInput) {
      wethInput.value = saved;
    }
    lockedWeth = saved;
    lockedChainId = table.chainId;
  }

  async function assertWethGuard(provider, net) {
    const weth = resolvedWethAddress(net);
    const code = await provider.getCode(weth);
    if (bytecodeEmpty(code)) {
      const error = new Error("WDOT at " + weth + " has no bytecode (eth_getCode returned 0x). Deployment is refused.");
      if (wethStatusEl) {
        wethStatusEl.textContent = error.message;
        wethStatusEl.className = "fail";
      }
      throw error;
    }
    const hash = ethers.keccak256(code);
    const expected = String(net.expectedWethCodeHash || EXPECTED_WETH_CODE_HASH);
    const hashMatch = hash.toLowerCase() === expected.toLowerCase();
    if (net.requireWethCodeHash && !hashMatch) {
      const error = new Error("WDOT runtime bytecode keccak256 " + hash + " does not match " + expected + ". Deployment is refused.");
      if (wethStatusEl) {
        wethStatusEl.textContent = error.message;
        wethStatusEl.className = "fail";
      }
      throw error;
    }
    if (!net.requireWethCodeHash && !hashMatch && wethStatusEl) {
      wethStatusEl.textContent = "Warning: Paseo WDOT runtime keccak256 " + hash + " differs from Polkadot Hub mainnet " + expected + ". This is allowed on testnet only.";
      wethStatusEl.className = "warn";
    } else if (wethStatusEl) {
      wethStatusEl.textContent = "WDOT bytecode is present. Runtime keccak256 " + hash + ".";
      wethStatusEl.className = "pass";
    }
    lockedWeth = weth;
    lockedChainId = net.chainId;
    lastGuard = { address: weth, codeHash: hash, hashMatch: hashMatch, empty: false };
    return lastGuard;
  }

  function sameAnswer(expected, actual) {
    if (typeof expected === "string" && typeof actual === "string" && ethers.isAddress(expected) && ethers.isAddress(actual)) {
      return ethers.getAddress(expected) === ethers.getAddress(actual);
    }
    return String(expected) === String(actual);
  }

  function formatAnswer(value) {
    if (typeof value === "string" && ethers.isAddress(value)) return ethers.getAddress(value);
    return String(value);
  }

  function makeCheck(target, method, expected, actual) {
    const exp = formatAnswer(expected);
    const act = formatAnswer(actual);
    return { target: target, method: method, expected: exp, actual: act, ok: sameAnswer(exp, act) };
  }

  async function readView(provider, to, fragment) {
    const iface = new ethers.Interface([fragment]);
    const name = iface.fragments[0].name;
    const data = iface.encodeFunctionData(name, []);
    const raw = await provider.call({ to: to, data: data });
    if (!raw || raw === "0x") throw new Error(name + "() returned no data at " + to + ".");
    return iface.decodeFunctionResult(name, raw)[0];
  }

  async function verifyStep(provider, step, addresses, net, owner) {
    const target = addresses[step.id];
    if (!target) return [];
    try {
      return await verifyStepReads(provider, step, addresses, net, owner, target);
    } catch (error) {
      return [makeCheck(step.name, "reads", "success", error && error.message ? error.message : String(error))];
    }
  }

  async function verifyStepReads(provider, step, addresses, net, owner, target) {
    if (step.id === "factory") {
      const actual = await readView(provider, target, "function owner() view returns (address)");
      return [makeCheck(step.name, "owner()", owner, actual)];
    }
    if (step.id === "swapRouter" || step.id === "positionManager" || step.id === "quoterV2") {
      const factory = await readView(provider, target, "function factory() view returns (address)");
      const weth = await readView(provider, target, "function WETH9() view returns (address)");
      return [
        makeCheck(step.name, "factory()", addresses.factory, factory),
        makeCheck(step.name, "WETH9()", net.weth, weth),
      ];
    }
    if (step.id === "tokenDescriptor") {
      const weth = await readView(provider, target, "function WETH9() view returns (address)");
      const label = await readView(provider, target, "function nativeCurrencyLabel() view returns (string)");
      return [
        makeCheck(step.name, "WETH9()", net.weth, weth),
        makeCheck(step.name, "nativeCurrencyLabel()", net.nativeCurrencyLabel, label),
      ];
    }
    return [];
  }

  async function verifyAll(provider, addresses, net, owner) {
    const checks = [];
    for (let i = 0; i < STEPS.length; i += 1) {
      const part = await verifyStep(provider, STEPS[i], addresses, net, owner);
      for (let j = 0; j < part.length; j += 1) checks.push(part[j]);
    }
    return checks;
  }

  function renderVerification(result) {
    if (!verifyEl || !verifyListEl || !result) return;
    verifyEl.hidden = false;
    verifyListEl.textContent = "";
    const list = result.checks || [];
    const anyFail = list.some(function (item) { return !item.ok; });
    const passed = result.passed === true;
    const label = passed ? "Verification passed." : (anyFail ? "Verification failed." : "Verification in progress.");
    const tone = passed ? "pass" : (anyFail ? "fail" : "warn");
    verifyListEl.append(el("p", label, tone));
    (result.checks || []).forEach(function (check) {
      const line = (check.ok ? "PASS " : "FAIL ") + check.target + " " + check.method + " expected " + check.expected + " actual " + check.actual;
      verifyListEl.append(el("p", line, check.ok ? "pass" : "fail"));
    });
  }

  function recordVerification(state, net, guard, checks) {
    const list = checks || [];
    const passed = list.length === 9 && list.every(function (item) { return item.ok; });
    state.verification = {
      passed: passed,
      weth: net.weth,
      wethCodeHash: guard ? guard.codeHash : null,
      expectedWethCodeHash: net.expectedWethCodeHash,
      wethCodeHashMatch: guard ? guard.hashMatch === true : false,
      checks: list,
    };
    saveState(state);
    renderVerification(state.verification);
    return state.verification;
  }

  function mergeChecks(previous, checks) {
    const next = checks || [];
    const kept = (previous || []).filter(function (item) {
      return !next.some(function (itemNext) {
        return itemNext.target === item.target && itemNext.method === item.method;
      });
    });
    return kept.concat(next);
  }

  async function acceptVerified(provider, step, addresses, net, account, state) {
    assertSameRun();
    const checks = await verifyStep(provider, step, addresses, net, account);
    const stored = allDeployed()
      ? await verifyAll(provider, addresses, net, account)
      : mergeChecks(state.verification && state.verification.checks, checks);
    const result = recordVerification(state, net, lastGuard, stored);
    if (checks.some(function (item) { return !item.ok; }) || (allDeployed() && !result.passed)) {
      throw new Error(step.name + " on-chain verification failed. See the red checks.");
    }
    return result;
  }

  function buildDeploymentDocument(net, state, manifest, verification) {
    const contracts = {};
    const deploymentTransactions = {};
    const deploymentBlocks = {};
    const receipts = [];
    let deployBlock = null;
    STEPS.forEach(function (step) {
      const saved = state.steps[step.id] || {};
      contracts[step.name] = saved.address || "";
      deploymentTransactions[step.name] = saved.txHash || "";
      deploymentBlocks[step.name] = saved.block == null ? null : saved.block;
      receipts.push({
        name: step.name,
        address: saved.address || "",
        txHash: saved.txHash || "",
        block: saved.block == null ? null : saved.block,
      });
      if (saved.block != null && (deployBlock == null || saved.block < deployBlock)) deployBlock = saved.block;
    });
    contracts.WETH9 = net.weth;
    const ownerCheck = verification && verification.checks
      ? verification.checks.find(function (item) { return item.method === "owner()"; })
      : null;
    return {
      name: "SoneVibe V3",
      chainId: Number(net.chainId),
      network: net.name,
      testnet: net.testnet === true,
      explorer: net.explorer,
      rpcUrls: [net.rpc],
      source: {
        core: "Uniswap/v3-core v1.0.0 (e3589b192d0be27e100cd0daaf6c97204fdb1899), unmodified",
        periphery: "Uniswap/v3-periphery v1.3.0 (80f26c86c57b8a5e4b913f42844d4c8bd274d058), unmodified",
        path: "contracts/v3",
        compiler: "solc 0.7.6+commit.7338295f, evmVersion istanbul, bytecodeHash none",
        deployer: "tools/v3-deployer-v4",
        bytecodeSha256: "479525f41bf7822e53fdb0e9e101be26e74bfa2e26f95170a6830218f6854ba2",
      },
      contracts: contracts,
      receipts: receipts,
      factoryOwner: ownerCheck ? ownerCheck.actual : state.deployer,
      deployBlock: deployBlock,
      deploymentTransactions: deploymentTransactions,
      deploymentBlocks: deploymentBlocks,
      poolInitCodeHash: manifest ? manifest.poolInitCodeHash : "",
      nativeCurrencyLabel: net.nativeCurrencyLabel,
      nativeCurrencyLabelBytes: net.nativeCurrencyLabelBytes,
      nativeCurrency: net.nativeCurrency,
      weth: net.weth,
      wrappedNative: { symbol: net.wrappedSymbol, address: net.weth, decimals: 18 },
      feeTiers: [
        { fee: 500, tickSpacing: 10 },
        { fee: 3000, tickSpacing: 60 },
        { fee: 10000, tickSpacing: 200 },
      ],
      pools: [],
      tokens: [
        {
          chainId: Number(net.chainId),
          symbol: "WDOT",
          name: "Wrapped DOT",
          address: net.weth,
          decimals: 18,
        },
      ],
      verification: verification || null,
      wdotVsWeth9: [
        "deposit() with 0 value reverts",
        "no catch-all fallback; unknown selectors revert",
        "transferFrom always requires allowance even when from == msg.sender",
      ],
      indexer: "Read Polkadot Hub state on chain. Do not rely solely on eth_getLogs, because Substrate Revive.call emits no Ethereum logs. Treat WDOT Transfer from 0x0 to a user as a mint and Transfer from a user to 0x0 as a burn. Do not also count Deposit or Withdrawal for the same mint or burn.",
      stats: "",
      note: net.testnet
        ? "Paseo Hub Testnet deployment from a throwaway testnet wallet. Do not reuse these addresses on Polkadot Hub mainnet. docs/deployments/polkadot-hub.json stays disabled until a reviewed mainnet deploy."
        : "Polkadot Hub mainnet deployment export. docs/deployments/polkadot-hub.json stays a disabled placeholder until this deployment is reviewed and copied there. Do not index stats from an unreviewed file.",
    };
  }

  async function recoverNextStep() {
    if (running || !contracts || blocked || !filesOk) return;
    setMessage("");
    let state;
    try {
      const net = await assertChain();
      state = loadState(net.chainId);
    } catch (error) {
      setMessage(explain(error), true);
      return;
    }
    progress = state;
    const nextIndex = STEPS.findIndex(function (step) {
      const saved = state.steps[step.id];
      return !saved || !saved.address;
    });
    if (nextIndex < 0) {
      setMessage("All six contracts are already saved.");
      return;
    }
    const step = STEPS[nextIndex];
    const defaultHash = (state.steps[step.id] && state.steps[step.id].txHash) || "";
    const input = window.prompt(
      "Enter the " + network.name + " transaction hash for step " + (nextIndex + 1) + " (" + step.name + "):",
      defaultHash
    );
    if (input == null) return;
    const txHash = input.trim();
    if (!isHexHash(txHash)) {
      setMessage("That is not a valid transaction hash (0x followed by 64 hex characters).", true);
      return;
    }
    setBusy(true);
    try {
      assertNetworkTable();
      let net = await assertChain();
      runChainId = net.chainId;
      activeGeneration = deployGeneration;
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      if (!accounts || !accounts[0]) throw new Error("The wallet did not return an account.");
      const account = ethers.getAddress(accounts[0]);
      if (state.deployer && state.deployer !== account) {
        throw new Error("Saved progress belongs to " + state.deployer + ". Switch to that account, or reset saved progress.");
      }
      const provider = new ethers.BrowserProvider(window.ethereum);
      const signer = await provider.getSigner();
      if (ethers.getAddress(await signer.getAddress()) !== account) {
        throw new Error("The signing account does not match the connected account.");
      }
      adoptSavedWeth(state, networkFor(net.chainId));
      assertSameRun();
      lastGuard = await assertWethGuard(provider, networkFor(net.chainId));
      net = await assertChain();
      assertSameRun();
      for (let i = 0; i < nextIndex; i += 1) {
        const prior = state.steps[STEPS[i].id];
        if (prior && prior.txHash && prior.txHash.toLowerCase() === txHash.toLowerCase()) {
          throw new Error("That transaction hash is already used by " + STEPS[i].name + ".");
        }
      }
      const addresses = {};
      for (let i = 0; i < nextIndex; i += 1) {
        addresses[STEPS[i].id] = state.steps[STEPS[i].id].address;
      }
      const review = await prepareReview(step, addresses);
      renderReview(review);
      if (!review.ok) {
        blockSigning(review);
        throw new Error(step.name + " init code hash does not match the expected value. Signing is blocked.");
      }
      const expected = review.data;
      const nodes = stepEls.get(step.id);
      nodes.status.textContent = "Checking the transaction on " + net.name + ".";
      await assertChain();
      const tx = await loadTx(provider, txHash);
      const problem = txProblem(tx, account, expected, net);
      if (problem) throw new Error(step.name + " cannot be recovered: " + problem + ".");
      const receipt = await provider.getTransactionReceipt(txHash);
      if (!receipt || Number(receipt.status) !== 1) {
        throw new Error(step.name + " cannot be recovered: the transaction did not succeed on " + net.name + ".");
      }
      if (!receipt.contractAddress) {
        throw new Error(step.name + " cannot be recovered: the receipt has no contract address.");
      }
      const deployed = ethers.getAddress(receipt.contractAddress);
      await assertChain();
      const code = await codeAt(provider, deployed);
      if (!nonEmptyCode(code)) {
        throw new Error(step.name + " cannot be recovered: the address " + deployed + " has no code.");
      }
      state.deployer = account;
      const blockNumber = receipt.blockNumber != null ? Number(receipt.blockNumber) : null;
      state.steps[step.id] = {
        address: deployed,
        txHash: txHash,
        block: Number.isInteger(blockNumber) ? blockNumber : null,
      };
      assertDistinctHashes(state);
      saveState(state);
      addresses[step.id] = deployed;
      await acceptVerified(provider, step, addresses, net, account, state);
      renderAll();
      renderStep(step, "Recovered from chain.");
      setMessage(step.name + " recovered at " + deployed + ". Press Deploy all to continue.");
    } catch (error) {
      setMessage(explain(error), true);
      renderAll();
    } finally {
      signWaiter = null;
      signReject = null;
      setBusy(false);
      refreshWallet();
    }
  }

  async function deployAll() {
    if (running || !contracts || blocked || !filesOk) return;
    setMessage("");
    setBusy(true);
    try {
      assertNetworkTable();
      let net = await assertChain();
      runChainId = net.chainId;
      activeGeneration = deployGeneration;
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
      if (!accounts || !accounts[0]) throw new Error("The wallet did not return an account.");
      const account = ethers.getAddress(accounts[0]);
      const state = loadState(net.chainId);
      progress = state;
      adoptSavedWeth(state, networkFor(net.chainId));
      if (state.deployer && state.deployer !== account) {
        throw new Error("Saved progress belongs to " + state.deployer + ". Switch to that account, or reset saved progress.");
      }
      const provider = new ethers.BrowserProvider(window.ethereum);
      const signer = await provider.getSigner();
      if (ethers.getAddress(await signer.getAddress()) !== account) {
        throw new Error("The signing account does not match the connected account.");
      }
      assertSameRun();
      lastGuard = await assertWethGuard(provider, networkFor(net.chainId));
      net = await assertChain();
      assertSameRun();
      if (!net.weth || net.weth === ZERO_ADDRESS) {
        throw new Error("WDOT address must not be the zero address. Deployment is refused.");
      }
      assertDistinctHashes(state);
      const addresses = {};
      for (let index = 0; index < STEPS.length; index += 1) {
        assertSameRun();
        const step = STEPS[index];
        const nodes = stepEls.get(step.id);
        const saved = state.steps[step.id];
        const prepared = await prepareReview(step, addresses);
        if (!prepared.ok) {
          blockSigning(prepared);
          throw new Error(step.name + " init code hash does not match the expected value. Signing is blocked.");
        }
        const expected = prepared.data;
        if (saved && saved.address) {
          await assertChain();
          nodes.status.textContent = "Checking the saved transaction.";
          const tx = await loadTx(provider, saved.txHash);
          const problem = txProblem(tx, account, expected, net);
          if (problem) rejectSaved(state, step, problem);
          const receipt = await provider.getTransactionReceipt(saved.txHash);
          const receiptError = receiptProblem(receipt, saved.address);
          if (receiptError) rejectSaved(state, step, receiptError);
          await assertChain();
          const code = await codeAt(provider, saved.address);
          if (!nonEmptyCode(code)) rejectSaved(state, step, "the saved address has no code");
          addresses[step.id] = saved.address;
          await acceptVerified(provider, step, addresses, net, account, state);
          renderStep(step, "Already deployed. Skipped.");
          continue;
        }
        let pendingHash = saved && saved.txHash;
        let justSent = false;
        let sentTx = null;
        if (!pendingHash) {
          await assertChain();
          nodes.status.textContent = "Estimating gas.";
          const gas = await provider.estimateGas({ from: account, data: expected });
          nodes.gas.textContent = "Estimated gas: " + gas.toLocaleString("en-US");
          await paint();
          const current = await window.ethereum.request({ method: "eth_accounts" });
          if (!current || ethers.getAddress(current[0]) !== account) {
            throw new Error("The wallet account changed. Press Deploy all again with the same account.");
          }
          const signed = await approveSignature(step, addresses, nodes);
          if (signed.data.toLowerCase() !== expected.toLowerCase()) {
            blockSigning(signed);
            throw new Error(step.name + " init code changed before it was signed. The transaction was not sent.");
          }
          nodes.status.textContent = "Estimated gas: " + gas.toLocaleString("en-US") + ". Confirm the transaction in MetaMask.";
          const chainNow = await assertChain();
          if (chainNow.chainId !== net.chainId) throw new Error(wrongNetworkMessage(chainNow.chainId));
          sentTx = await signer.sendTransaction({ data: signed.data, chainId: Number(chainNow.chainId) });
          pendingHash = sentTx.hash;
          if (!isHexHash(pendingHash)) throw new Error("The wallet did not return a transaction hash.");
          state.deployer = account;
          state.steps[step.id] = { address: null, txHash: pendingHash };
          saveState(state);
          assertDistinctHashes(state);
          justSent = true;
          renderStep(step);
        }
        const pending = sentTx || await loadTx(provider, pendingHash);
        if (!pending) {
          if (justSent) {
            const missing = new Error(step.name + " was submitted (" + pendingHash + "). Check MetaMask, then press Deploy all to resume.");
            missing.stepId = step.id;
            throw missing;
          }
          rejectSaved(state, step, "transaction " + pendingHash + " was not found");
        }
        const pendingProblem = txProblem(pending, account, expected, net);
        if (pendingProblem) rejectSaved(state, step, pendingProblem);
        let mined;
        const existingReceipt = !justSent ? await provider.getTransactionReceipt(pendingHash) : null;
        if (existingReceipt) {
          await assertChain();
          mined = { receipt: existingReceipt, hash: pendingHash, tx: pending };
        } else {
          nodes.status.textContent = "Waiting for the receipt.";
          await assertChain();
          mined = await waitForMined(pending, step, account, expected, state, net);
        }
        const deployed = await finishReceipt(provider, step, state, mined.hash, mined.receipt, account, mined.tx, net);
        addresses[step.id] = deployed;
        await acceptVerified(provider, step, addresses, net, account, state);
        renderStep(step, existingReceipt ? "Recovered from chain." : "Confirmed.");
      }
      reviewEl.hidden = true;
      renderResults();
      if (!progress.verification || progress.verification.passed !== true) {
        throw new Error("On-chain verification failed. Download the JSON to keep the red checks.");
      }
      setMessage("All six contracts are deployed on " + net.name + " and the on-chain WETH9(), factory(), owner(), and nativeCurrencyLabel() checks passed. No further transactions were sent.");
    } catch (error) {
      setMessage(explain(error), true);
      renderAll();
      if (error && error.stepId && stepEls.has(error.stepId)) {
        stepEls.get(error.stepId).status.textContent = explain(error);
      }
    } finally {
      pendingReview = null;
      signWaiter = null;
      signReject = null;
      setBusy(false);
      runChainId = null;
      refreshWallet();
    }
  }

  function onReset() {
    if (running) return;
    if (!network) {
      setMessage(walletEl.textContent || "Connect Polkadot Hub or Paseo Hub Testnet before resetting saved progress.", true);
      return;
    }
    const ok = window.confirm(
      "Reset saved progress for " + network.name + "? This deletes the addresses and transaction hashes stored in this browser for that chain. Contracts already deployed stay on the chain."
    );
    if (!ok) return;
    localStorage.removeItem(storageKey(network.chainId));
    lockedWeth = null;
    lockedChainId = null;
    lastGuard = null;
    if (!network.wethLocked && wethInput) wethInput.value = "";
    if (wethStatusEl) {
      wethStatusEl.textContent = "";
      wethStatusEl.className = "";
    }
    if (verifyEl) verifyEl.hidden = true;
    if (verifyListEl) verifyListEl.textContent = "";
    progress = emptyState(network.chainId);
    syncWethField(network);
    stepEls.forEach(function (nodes) {
      nodes.status.textContent = "Waiting.";
      nodes.gas.textContent = "";
      nodes.detail.textContent = "";
    });
    resultsEl.hidden = true;
    summaryEl.textContent = "";
    reviewEl.hidden = true;
    reviewBodyEl.textContent = "";
    setMessage("Saved progress was reset.");
    updateButtons();
  }

  async function init() {
    if (!window.ethers || !window.ethers.BrowserProvider || !window.ethers.AbiCoder) {
      throw new Error("The ethers library did not load. From the repository root run python3 -m http.server 8765 --bind 127.0.0.1 --directory tools/v3-deployer-v4 and reload.");
    }
    if (!signButton || !reviewBodyEl || !wethInput || !wethStatusEl || !testnetBannerEl || !verifyEl || !verifyListEl) {
      throw new Error("The review, WDOT, or verification section is missing from this page.");
    }
    assertNetworkTable();
    buildList();
    const loaded = await loadHashes();
    hashesManifest = loaded.manifest;
    await assertFiles(hashesManifest);
    const bytecodeBytes = await fetchBytes("bytecode.json");
    if (await sha256Hex(bytecodeBytes) !== hashesManifest.files["bytecode.json"]) {
      throw new Error("bytecode.json sha256 does not match hashes.json. This page will not send a transaction.");
    }
    contracts = assertBytecodeFile(JSON.parse(new TextDecoder().decode(bytecodeBytes)));
    assertCreationHashes();
    filesOk = true;
    compilerEl.textContent = "Bytecode from solc 0.7.6+commit.7338295f, EVM istanbul, bytecode hash none. Pool init code hash " + hashesManifest.poolInitCodeHash + ".";
    filesEl.textContent = "Loaded files match hashes.json. hashes.json sha256 is " + loaded.sha256 + ".";
    if (window.ethereum && window.ethereum.on) {
      window.ethereum.on("chainChanged", onChainChanged);
      window.ethereum.on("accountsChanged", refreshWallet);
    }
    await refreshWallet();
  }

  if (typeof V4_TEST_HOOKS !== "undefined" && V4_TEST_HOOKS && typeof V4_TEST_HOOKS === "object") {
    V4_TEST_HOOKS.parseTestnetWeth = parseTestnetWeth;
    V4_TEST_HOOKS.assertWethGuard = assertWethGuard;
    V4_TEST_HOOKS.verifyStep = verifyStep;
    V4_TEST_HOOKS.verifyAll = verifyAll;
    V4_TEST_HOOKS.buildDeploymentDocument = buildDeploymentDocument;
    V4_TEST_HOOKS.wrongNetworkMessage = wrongNetworkMessage;
    V4_TEST_HOOKS.NETWORKS = NETWORKS;
    V4_TEST_HOOKS.MAINNET_WETH = MAINNET_WETH;
    V4_TEST_HOOKS.EXPECTED_WETH_CODE_HASH = EXPECTED_WETH_CODE_HASH;
  }

  init().catch(function (error) {
    filesOk = false;
    blocked = true;
    setMessage(explain(error), true);
    deployButton.disabled = true;
    recoverButton.disabled = true;
    signButton.disabled = true;
  });
})();
