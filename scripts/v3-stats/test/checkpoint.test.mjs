import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ETH, USDT, quoteSwap } from "../volume.mjs";
import {
  DEPLOY, OVERLAP, emptyState, loadCheckpoint, saveCheckpoint, rewind, validateState, foldAggregates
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

function quoteOf(swap) {
  return quoteSwap({
    amount0: BigInt(swap.amount0),
    amount1: BigInt(swap.amount1),
    token0: ETH,
    token1: USDT,
    decimals0: 18,
    decimals1: 18,
    fee: 500,
    ethPrice: 2100
  });
}

test("pruned rows join the all-time aggregate once across two incremental folds", () => {
  const cursor = DEPLOY + 5000;
  let state = stateAt(cursor, [swap(DEPLOY + 100, 1), swap(DEPLOY + 200, 2), swap(DEPLOY + 300, 3)]);
  state = foldAggregates(state, DEPLOY + 150, quoteOf);
  assert.equal(state.aggregates.swaps, 1);
  assert.equal(state.aggregates.unpricedSwaps, 0);
  assert.equal(state.aggregates.volume1e18, (1900n * ONE).toString());
  assert.equal(state.swaps.length, 2);
  state = foldAggregates(state, DEPLOY + 250, quoteOf);
  assert.equal(state.aggregates.swaps, 2);
  assert.equal(state.aggregates.volume1e18, (3800n * ONE).toString());
  assert.equal(state.aggregates.fees1e18, (3800n * ONE * 500n / 1000000n).toString());
  assert.equal(state.swaps.length, 1);
  assert.equal(state.swaps[0].logIndex, 3);
  const again = foldAggregates(state, DEPLOY + 250, quoteOf);
  assert.equal(again.aggregates.swaps, 2);
  assert.equal(again.aggregates.volume1e18, state.aggregates.volume1e18);
});

test("the overlap replay does not double-count aggregated swaps", () => {
  const cursor = DEPLOY + 1000;
  const anchor = cursor - OVERLAP;
  const old = swap(DEPLOY + 30, 1);
  const overlap = swap(cursor, 2);
  let state = foldAggregates(stateAt(cursor, [old, overlap]), anchor - 1, quoteOf);
  assert.equal(state.aggregates.swaps, 1);
  assert.equal(state.swaps.length, 1);
  assert.equal(state.swaps[0].logIndex, 2);
  const rewound = rewind(state).state;
  assert.equal(rewound.aggregates.swaps, 1);
  assert.equal(rewound.swaps.length, 0);
  const again = foldAggregates(rewound, anchor - 1, quoteOf);
  assert.equal(again.aggregates.swaps, 1);
  assert.equal(again.aggregates.volume1e18, (1900n * ONE).toString());
  again.swaps.push(overlap);
  assert.equal(again.aggregates.swaps + again.swaps.length, 2);
});

test("rewind keeps aggregates at or below the anchor and rejects one that overlaps", () => {
  const cursor = DEPLOY + 1000;
  const anchor = cursor - OVERLAP;
  const folded = foldAggregates(stateAt(cursor, [swap(DEPLOY + 40, 1), swap(cursor, 2)]), anchor, quoteOf);
  assert.equal(folded.aggregates.aggregatedThroughBlock, anchor);
  assert.equal(folded.aggregates.swaps, 1);
  const rewound = rewind(folded).state;
  assert.equal(rewound.aggregates.volume1e18, folded.aggregates.volume1e18);
  assert.equal(rewound.aggregates.swaps, 1);
  assert.equal(rewound.swaps.length, 0);
  const overlap = { ...folded, aggregates: { ...folded.aggregates, aggregatedThroughBlock: anchor + 1 } };
  assert.throws(() => rewind(overlap), /aggregate overlaps the replay/);
});

test("a tampered aggregate forces a full rebuild", () => {
  const dir = mkdtempSync(join(tmpdir(), "v3-aggregate-"));
  const file = join(dir, "checkpoint.json");
  try {
    const cursor = DEPLOY + 1000;
    const state = stateAt(cursor, [swap(DEPLOY + 20, 1)]);
    saveCheckpoint(file, state);
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    parsed.body.aggregates.volume1e18 = "1";
    writeFileSync(file, JSON.stringify(parsed));
    const rejected = loadCheckpoint(file);
    assert.equal(rejected.rebuilt, true);
    assert.equal(rejected.state.aggregates.swaps, 0);
    assert.match(rejected.reason, /checksum|aggregate/);
    const ahead = stateAt(cursor, [swap(DEPLOY + 20, 1)]);
    ahead.aggregates = { ...ahead.aggregates, aggregatedThroughBlock: ahead.anchor.number + 1 };
    assert.match(validateState(ahead), /aggregate/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("daily7d self-check still passes", () => {
  const ran = spawnSync(process.execPath, ["index.mjs", "--self-check"], {
    cwd: new URL("..", import.meta.url)
  });
  assert.equal(ran.status, 0, ran.stderr.toString() + ran.stdout.toString());
});
