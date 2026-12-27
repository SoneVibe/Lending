import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));

function run(args, env) {
  return spawnSync(process.execPath, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

function networkConfig(id) {
  const runResult = run(["--input-type=module", "-e", `
    import { NETWORK_ID, CHAIN_ID, FACTORY, DEPLOY, FILE_SUFFIX, DEFAULT_STEP, DEFAULT_LOG_RANGE, DEFAULT_RPCS, DEPLOYED, STABLE_ANCHOR, NETWORK_STABLES, NETWORKS } from "./network.mjs";
    console.log(JSON.stringify({ NETWORK_ID, CHAIN_ID, FACTORY, DEPLOY, FILE_SUFFIX, DEFAULT_STEP, DEFAULT_LOG_RANGE, DEFAULT_RPCS, DEPLOYED, STABLE_ANCHOR, stables: NETWORK_STABLES, wrappedNative: NETWORKS[NETWORK_ID].wrappedNative || "" }));
  `], { V3_STATS_NETWORK: id });
  assert.equal(runResult.status, 0, runResult.stderr);
  return JSON.parse(runResult.stdout);
}

test("BNB and Base network defaults are unchanged", () => {
  const bnb = networkConfig("bnb");
  assert.equal(bnb.CHAIN_ID, 56);
  assert.equal(bnb.FACTORY, "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0");
  assert.equal(bnb.DEPLOY, 137120115);
  assert.equal(bnb.FILE_SUFFIX, "");
  assert.equal(bnb.DEFAULT_STEP, 5_000_000);
  assert.equal(bnb.DEFAULT_LOG_RANGE, 5000);
  assert.equal(bnb.DEPLOYED, true);
  assert.equal(bnb.STABLE_ANCHOR, false);
  assert.deepEqual(bnb.stables, []);
  assert.ok(bnb.DEFAULT_RPCS.includes("https://bsc-dataseed.bnbchain.org"));

  const base = networkConfig("base");
  assert.equal(base.CHAIN_ID, 8453);
  assert.equal(base.FACTORY, "0xCe4a761e8673928E40F9C573777590b7d7e2212D");
  assert.equal(base.DEPLOY, 0x4113a3a);
  assert.equal(base.FILE_SUFFIX, "-base");
  assert.equal(base.DEFAULT_STEP, 5_000_000);
  assert.equal(base.DEFAULT_LOG_RANGE, 900);
  assert.equal(base.DEPLOYED, true);
  assert.equal(base.STABLE_ANCHOR, true);
  assert.equal(base.wrappedNative, "0x4200000000000000000000000000000000000006");
  assert.deepEqual(base.stables, [
    "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
  ]);
  assert.ok(base.DEFAULT_RPCS.includes("https://mainnet.base.org"));
});

test("soneium is deployed with its own factory, WETH, and stable anchors", () => {
  const cfg = networkConfig("soneium");
  assert.equal(cfg.NETWORK_ID, "soneium");
  assert.equal(cfg.CHAIN_ID, 1868);
  assert.equal(cfg.FACTORY, "0x4F93440A790c7356715A99Bfe6482e4c22CDf1bc");
  assert.equal(cfg.DEPLOY, 31935876);
  assert.equal(cfg.FILE_SUFFIX, "-soneium");
  assert.equal(cfg.DEFAULT_STEP, 100_000);
  assert.equal(cfg.DEFAULT_LOG_RANGE, 900);
  assert.equal(cfg.DEPLOYED, true);
  assert.equal(cfg.STABLE_ANCHOR, true);
  assert.equal(cfg.wrappedNative, "0x4200000000000000000000000000000000000006");
  assert.deepEqual(cfg.stables, [
    "0xbA9986D2381edf1DA03B0B9c1f8b00dc4AacC369",
    "0x3A337a6adA9d885b6Ad95ec48F9b75f197b5AE35",
  ]);
  assert.equal(cfg.DEFAULT_RPCS[0], "https://rpc.soneium.org");
  assert.ok(cfg.DEFAULT_RPCS.length >= 2);
  assert.notEqual(cfg.FACTORY, "0xCe4a761e8673928E40F9C573777590b7d7e2212D");
  assert.equal(cfg.stables.includes("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"), false);
  assert.equal(cfg.stables.includes("0x55d398326f99059fF775485246999027B3197955"), false);

  for (const [key, value] of [["V3_STATS_OUT", "../../docs/data/v3-stats.json"], ["V3_STATS_STATE", "./checkpoint.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-base.json"], ["V3_STATS_STATE", "./checkpoint-base.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-astar.json"], ["V3_STATS_STATE", "./checkpoint-astar.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-polkadot-hub.json"], ["V3_STATS_STATE", "./checkpoint-polkadot-hub.json"]]) {
    const blocked = run(["index.mjs", "--self-check"], { V3_STATS_NETWORK: "soneium", [key]: value });
    assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, /other network's files/);
  }
});

test("astar is deployed with its own factory, WASTR, and stable anchors", () => {
  const cfg = networkConfig("astar");
  assert.equal(cfg.NETWORK_ID, "astar");
  assert.equal(cfg.CHAIN_ID, 592);
  assert.equal(cfg.FACTORY, "0xB9bFE0b79c1F4f3D2aca857b47270292Bd827e8E");
  assert.equal(cfg.DEPLOY, 15857659);
  assert.equal(cfg.FILE_SUFFIX, "-astar");
  assert.equal(cfg.DEFAULT_STEP, 100_000);
  assert.equal(cfg.DEFAULT_LOG_RANGE, 900);
  assert.equal(cfg.DEPLOYED, true);
  assert.equal(cfg.STABLE_ANCHOR, true);
  assert.equal(cfg.wrappedNative, "0x37795FdD8C165CaB4D6c05771D564d80439CD093");
  assert.deepEqual(cfg.stables, [
    "0x6a2d262D56735DbA19Dd70682B39F6bE9a931D98",
    "0x3795C36e7D12A8c252A20C5a7B455f7c57b60283",
    "0xfFFfffFF000000000000000000000001000007C0",
  ]);
  assert.equal(cfg.DEFAULT_RPCS[0], "https://evm.astar.network");
  assert.ok(cfg.DEFAULT_RPCS.length >= 2);
  assert.notEqual(cfg.FACTORY, "0xCe4a761e8673928E40F9C573777590b7d7e2212D");
  assert.equal(cfg.stables.includes("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"), false);
  assert.equal(cfg.stables.includes("0x55d398326f99059fF775485246999027B3197955"), false);

  for (const [key, value] of [["V3_STATS_OUT", "../../docs/data/v3-stats.json"], ["V3_STATS_STATE", "./checkpoint.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-base.json"], ["V3_STATS_STATE", "./checkpoint-base.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-soneium.json"], ["V3_STATS_STATE", "./checkpoint-soneium.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-polkadot-hub.json"], ["V3_STATS_STATE", "./checkpoint-polkadot-hub.json"]]) {
    const blocked = run(["index.mjs", "--self-check"], { V3_STATS_NETWORK: "astar", [key]: value });
    assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, /other network's files/);
  }
});

test("polkadot-hub is deployed with its own factory, WDOT, and stable anchors", () => {
  const cfg = networkConfig("polkadot-hub");
  assert.equal(cfg.NETWORK_ID, "polkadot-hub");
  assert.equal(cfg.CHAIN_ID, 420420419);
  assert.equal(cfg.FACTORY, "0xB9D946BF202eD69CfBb2a23fAF80f10C05a79949");
  assert.equal(cfg.DEPLOY, 24275693);
  assert.equal(cfg.FILE_SUFFIX, "-polkadot-hub");
  assert.equal(cfg.DEFAULT_STEP, 100_000);
  assert.equal(cfg.DEFAULT_LOG_RANGE, 10000);
  assert.equal(cfg.DEPLOYED, true);
  assert.equal(cfg.STABLE_ANCHOR, true);
  assert.equal(cfg.wrappedNative, "0xaf905e66038EcE89e03D843B35a11D262053B630");
  assert.deepEqual(cfg.stables, [
    "0x000007c000000000000000000000000001200000",
    "0x0000053900000000000000000000000001200000",
  ]);
  assert.equal(cfg.DEFAULT_RPCS[0], "https://eth-rpc.polkadot.io");
  assert.ok(cfg.DEFAULT_RPCS.includes("https://blockscout.polkadot.io/api/eth-rpc"));
  assert.ok(cfg.DEFAULT_RPCS.length >= 2);
  assert.notEqual(cfg.FACTORY, "0xCe4a761e8673928E40F9C573777590b7d7e2212D");
  assert.notEqual(cfg.FACTORY, "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0");
  assert.equal(cfg.stables.includes("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"), false);
  assert.equal(cfg.stables.includes("0x55d398326f99059fF775485246999027B3197955"), false);
  assert.equal(cfg.stables.includes("0xbA9986D2381edf1DA03B0B9c1f8b00dc4AacC369"), false);
  assert.equal(cfg.stables.includes("0x6a2d262D56735DbA19Dd70682B39F6bE9a931D98"), false);

  for (const [key, value] of [["V3_STATS_OUT", "../../docs/data/v3-stats.json"], ["V3_STATS_STATE", "./checkpoint.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-base.json"], ["V3_STATS_STATE", "./checkpoint-base.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-soneium.json"], ["V3_STATS_STATE", "./checkpoint-soneium.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-astar.json"], ["V3_STATS_STATE", "./checkpoint-astar.json"]]) {
    const blocked = run(["index.mjs", "--self-check"], { V3_STATS_NETWORK: "polkadot-hub", [key]: value });
    assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, /other network's files/);
  }
});

test("ethereum is deployed with its own factory, WETH, and stable anchors", () => {
  const cfg = networkConfig("ethereum");
  assert.equal(cfg.NETWORK_ID, "ethereum");
  assert.equal(cfg.CHAIN_ID, 1);
  assert.equal(cfg.FACTORY, "0x9873067f133cA54a93D6627a09F26c5BF1702093");
  assert.equal(cfg.DEPLOY, 26718057);
  assert.equal(cfg.FILE_SUFFIX, "-ethereum");
  assert.equal(cfg.DEFAULT_STEP, 100_000);
  assert.equal(cfg.DEFAULT_LOG_RANGE, 100);
  assert.equal(cfg.DEPLOYED, true);
  assert.equal(cfg.STABLE_ANCHOR, true);
  assert.equal(cfg.wrappedNative, "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2");
  assert.deepEqual(cfg.stables, [
    "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  ]);
  assert.equal(cfg.DEFAULT_RPCS[0], "https://ethereum-rpc.publicnode.com");
  assert.ok(cfg.DEFAULT_RPCS.includes("https://eth.drpc.org"));
  assert.ok(cfg.DEFAULT_RPCS.includes("https://rpc.flashbots.net"));
  assert.ok(cfg.DEFAULT_RPCS.length >= 2);
  assert.notEqual(cfg.FACTORY, "0xCe4a761e8673928E40F9C573777590b7d7e2212D");
  assert.notEqual(cfg.FACTORY, "0xE8F28c9702526A309EF7B74c3B9d7579861b5fe0");
  assert.equal(cfg.stables.includes("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"), false);
  assert.equal(cfg.stables.includes("0x55d398326f99059fF775485246999027B3197955"), false);
  assert.equal(cfg.stables.includes("0xbA9986D2381edf1DA03B0B9c1f8b00dc4AacC369"), false);
  assert.equal(cfg.stables.includes("0x6a2d262D56735DbA19Dd70682B39F6bE9a931D98"), false);

  for (const [key, value] of [["V3_STATS_OUT", "../../docs/data/v3-stats.json"], ["V3_STATS_STATE", "./checkpoint.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-base.json"], ["V3_STATS_STATE", "./checkpoint-base.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-soneium.json"], ["V3_STATS_STATE", "./checkpoint-soneium.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-astar.json"], ["V3_STATS_STATE", "./checkpoint-astar.json"], ["V3_STATS_OUT", "../../docs/data/v3-stats-polkadot-hub.json"], ["V3_STATS_STATE", "./checkpoint-polkadot-hub.json"]]) {
    const blocked = run(["index.mjs", "--self-check"], { V3_STATS_NETWORK: "ethereum", [key]: value });
    assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, /other network's files/);
  }
});

test("an unknown stats network is rejected", () => {
  const runResult = run(["index.mjs", "--self-check"], { V3_STATS_NETWORK: "unknown-network" });
  assert.equal(runResult.status, 1);
  assert.match(runResult.stderr, /Unknown V3_STATS_NETWORK/);
});
