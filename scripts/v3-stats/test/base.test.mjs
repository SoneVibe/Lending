import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
test("24h boundary is timestamp-based even with 432,000 Base blocks in a day", () => {
  const env = {...process.env, V3_STATS_NETWORK:"base", V3_STATS_RPCS:"https://first.test,https://second.test"};
  const run = spawnSync(process.execPath, ["--import", "./test/fixtures/base-rpc.mjs", "--input-type=module", "-e", `
    import {confirmedHeader, windowStartBlock, FACTORY_DEPLOY_BLOCK} from "./index.mjs";
    const end = await confirmedHeader(FACTORY_DEPLOY_BLOCK + 500_000);
    console.log(end.number - await windowStartBlock(end, 86400));
  `], {cwd, env, encoding:"utf8"});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(Number(run.stdout.trim()), 432000);
});

for (const stable of ["USDC", "USDT"]) test(`Base full scan and overlap replay price WETH/${stable} with mixed decimals and never double count`, t => {
  const dir = mkdtempSync(join(tmpdir(), "base-stats-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "base.json");
  const env = { ...process.env, TEST_BASE_USDT: stable === "USDT" ? "1" : "0", V3_STATS_NETWORK: "base", V3_STATS_RPCS: "https://first.test,https://second.test",
    V3_STATS_OUT: out, V3_STATS_STATE: join(dir, "state.json"), V3_STATS_TO_BLOCK: String(0x4113a3a+20), V3_STATS_BLOCK_HASH: "", GITHUB_OUTPUT: "" };
  for (let i = 0; i < 2; i++) {
    const run = spawnSync(process.execPath, ["--import", "./test/fixtures/base-rpc.mjs", "index.mjs"], {cwd, env, encoding:"utf8"});
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const {chainId, discovery, totals, history, pools, activity24h} = JSON.parse(readFileSync(out));
    assert.equal(activity24h, null, "less than 24h since deployment");
    assert.equal(chainId, 8453);
    assert.deepEqual(discovery.feeTiers, [{ fee:2500, tickSpacing:50, block:0x4113a3b }]);
    assert.equal(pools.length, 1);
    assert.equal(pools[0].token1.symbol, stable);
    assert.equal(pools[0].token0.usd, 100);
    assert.deepEqual(pools[0].balances, {token0:"2.0",token1:"200.0"});
    assert.equal(totals.tvlUsd, 400);
    assert.equal(totals.swaps24h, 2);
    assert.equal(totals.volume24hUsd, 200);
    assert.equal(totals.fees24hUsd, 0.5);
    assert.equal(totals.feeApr, 45.625);
    assert.equal(totals.daily7d[0].feesUsd, 0.5);
    assert.deepEqual(pools[0].daily7d, totals.daily7d.map(({day, volumeUsd, swaps, unpricedSwaps}) =>
      ({day, volumeUsd, swaps, unpricedSwaps})));
    assert.equal(history.volumeUsd, 200);
    assert.equal(history.swaps, 2);
    assert.equal(history.unpricedSwaps, 0);
  }
});

test("recipient aggregates cover every swap or are unavailable, including on checkpoint replay", t => {
  const dir = mkdtempSync(join(tmpdir(), "base-activity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "stats.json");
  const state = join(dir, "state.json");
  const env = { ...process.env, V3_STATS_NETWORK: "base", V3_STATS_RPCS: "https://first.test,https://second.test",
    V3_STATS_OUT: out, V3_STATS_STATE: state, V3_STATS_LOG_RANGE: "500000",
    V3_STATS_TO_BLOCK: String(0x4113a3a + 432000), V3_STATS_BLOCK_HASH: "", GITHUB_OUTPUT: "" };
  const complete = { swaps: 4, uniqueRecipients: 2, topRecipientSwaps: 2, repeatRecipients: 1 };
  for (const mode of ["ok", "ok", "missing", "mismatch"]) {
    env.TEST_ACTIVITY = mode;
    const run = spawnSync(process.execPath, ["--import", "./test/fixtures/base-rpc.mjs", "index.mjs"], {cwd, env, encoding:"utf8"});
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const snapshot = JSON.parse(readFileSync(out));
    assert.equal(snapshot.totals.swaps24h, 4);
    assert.deepEqual(snapshot.activity24h, mode === "ok" ? complete : null);
    for (const file of [state, out]) assert.doesNotMatch(readFileSync(file, "utf8"), /0x2{40}/);
  }
});

test("Base process rejects BNB output and checkpoint paths before scanning", () => {
  for (const [key, value] of [["V3_STATS_OUT","../../docs/data/v3-stats.json"],["V3_STATS_STATE","./checkpoint.json"]]) {
    const run = spawnSync(process.execPath, ["index.mjs", "--self-check"], {cwd, env:{...process.env,V3_STATS_NETWORK:"base",[key]:value},encoding:"utf8"});
    assert.equal(run.status, 1);
    assert.match(run.stderr, /other network's files/);
  }
});
