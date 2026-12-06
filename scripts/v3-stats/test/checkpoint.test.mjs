import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ETH, USDT } from "../volume.mjs";
import {
  DEPLOY, OVERLAP, emptyState, loadCheckpoint, saveCheckpoint, rewind, validateState
} from "../checkpoint.mjs";

const POOL = "0x60fD05b76425779c134EF7e2A9A8695D957a102e";
const ONE = 10n ** 18n;

function swap(block, logIndex) {
  return {
    block,
    pool: POOL,
    tx: "0x" + block.toString(16).padStart(64, "0"),
    logIndex,
    amount0: ONE.toString(),
    amount1: (-1900n * ONE).toString(),
    stable0: "0",
    stable1: (1900n * ONE).toString()
  };
}

function stateAt(cursor, swaps) {
  return {
    ...emptyState(),
    cursor,
    anchor: {
      number: Math.max(DEPLOY - 1, cursor - OVERLAP),
      hash: "0x" + "ab".repeat(32)
    },
    pools: [{
      address: POOL,
      token0: ETH,
      token1: USDT,
      fee: 500,
      tickSpacing: 10,
      createdBlock: DEPLOY + 10
    }],
    swaps,
    counts: { pools: 1, swaps: swaps.length }
  };
}

test("a valid checkpoint round-trips and a damaged file forces a full rebuild", () => {
  const dir = mkdtempSync(join(tmpdir(), "v3-checkpoint-"));
  const file = join(dir, "checkpoint.json");
  try {
    const cursor = DEPLOY + 1000;
    const original = stateAt(cursor, [swap(DEPLOY + 20, 1), swap(cursor, 2)]);
    assert.equal(validateState(original), "");
    saveCheckpoint(file, original);
    const loaded = loadCheckpoint(file);
    assert.equal(loaded.rebuilt, false);
    assert.equal(loaded.state.counts.swaps, 2);
    assert.equal(loaded.state.swaps[0].stable1, (1900n * ONE).toString());

    const parsed = JSON.parse(readFileSync(file, "utf8"));
    parsed.checksum = "0".repeat(64);
    const broken = join(dir, "broken.json");
    writeFileSync(broken, JSON.stringify(parsed));
    const rejected = loadCheckpoint(broken);
    assert.equal(rejected.rebuilt, true);
    assert.equal(rejected.state.cursor, DEPLOY - 1);
    assert.match(rejected.reason, /checksum/);

    parsed.checksum = JSON.parse(readFileSync(file, "utf8")).checksum;
    parsed.body.version = 1;
    writeFileSync(broken, JSON.stringify(parsed));
    assert.match(loadCheckpoint(broken).reason, /version/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bad counts, blocks, addresses, anchors, and same-sign amounts are rejected", () => {
  const cursor = DEPLOY + 1000;
  const good = stateAt(cursor, [swap(DEPLOY + 20, 1)]);
  assert.equal(validateState(good), "");

  const oneSided = stateAt(cursor, [{
    ...swap(DEPLOY + 20, 1),
    amount0: ONE.toString(),
    amount1: "0",
    stable0: "0",
    stable1: "0"
  }]);
  assert.equal(validateState(oneSided), "");
  const bothInputs = stateAt(cursor, [{
    ...swap(DEPLOY + 20, 1),
    amount0: ONE.toString(),
    amount1: (1900n * ONE).toString(),
    stable0: "0",
    stable1: (1900n * ONE).toString()
  }]);
  assert.match(validateState(bothInputs), /amount/);

  const counts = stateAt(cursor, [swap(DEPLOY + 20, 1)]);
  counts.counts = { pools: 1, swaps: 99 };
  assert.match(validateState(counts), /count/);

  const late = stateAt(cursor, [swap(cursor + 5, 1)]);
  assert.match(validateState(late), /block/);

  const badPool = stateAt(cursor, [swap(DEPLOY + 20, 1)]);
  badPool.pools[0].address = "0x123";
  assert.match(validateState(badPool), /address/);

  const badAnchor = stateAt(cursor, [swap(DEPLOY + 20, 1)]);
  badAnchor.anchor = { number: badAnchor.anchor.number, hash: "0x1234" };
  assert.match(validateState(badAnchor), /anchor/);

  const moved = stateAt(cursor, [swap(DEPLOY + 20, 1)]);
  moved.anchor = { ...moved.anchor, number: moved.anchor.number - 1 };
  assert.match(validateState(moved), /anchor/);
});

test("rewind replaces the overlap once and does not double-count", () => {
  const cursor = DEPLOY + 1000;
  const anchorBlock = cursor - OVERLAP;
  const kept = swap(anchorBlock, 1);
  const overlap = swap(cursor, 2);
  const { state, scanFrom } = rewind(stateAt(cursor, [kept, overlap]));
  assert.equal(scanFrom, anchorBlock + 1);
  assert.equal(state.swaps.length, 1);
  assert.equal(state.swaps[0].logIndex, 1);
  state.swaps.push(overlap);
  state.counts.swaps = state.swaps.length;
  assert.equal(validateState(state), "");
  assert.equal(state.swaps.length, 2);
});

test("daily7d self-check still passes", () => {
  const ran = spawnSync(process.execPath, ["index.mjs", "--self-check"], {
    cwd: new URL("..", import.meta.url)
  });
  assert.equal(ran.status, 0, ran.stderr.toString() + ran.stdout.toString());
});
