// Position loading must isolate failures and survive wallets with many NFTs.
// Fixture data is a read-only BNB Chain snapshot; this file never calls RPC.
// Run: node --test scripts/v3-parity/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  RPC_BATCH_MAX, POSITION_CONCURRENCY, mapLimit, readWithRetry,
  settlePositionReads, isTransientRpcError, positionValueUsd
} from "../../../docs/js/v3/positions-load.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const fixture = JSON.parse(read("scripts/v3-parity/test/fixtures/positions-bnb-dc75.json"));
const app = read("docs/js/v3/app.js");
const many = fixture.wallets.many;
const few = fixture.wallets.few;

function burstReader(rows, batchLimit) {
  let inflight = 0;
  return async (id) => {
    inflight += 1;
    const seen = inflight;
    await Promise.resolve();
    try {
      if (seen > batchLimit) throw new Error("missing response for request");
      const row = rows.find((item) => String(item.tokenId) === String(id));
      if (!row) throw new Error("Position unavailable");
      return { tokenId: row.tokenId, pool: row.pool, sqrtPriceX96: row.sqrtPriceX96, tick: row.tick };
    } finally {
      inflight -= 1;
    }
  };
}

test("fixture captures the 16-position wallet and newest USDT/WBNB position", () => {
  assert.equal(fixture.chainId, 56);
  assert.equal(many.address, "0xDC75af658C86d79B0fda3Cf376CA5b16413b40FE");
  assert.equal(many.balance, 16);
  assert.equal(many.positions.length, 16);
  assert.equal(fixture.newestTokenId, "26");
  assert.equal(fixture.newestPool, "0x252ACB10d858C555E91eEC5110617B8fA0d798bd");
  const newest = many.positions.find((row) => row.tokenId === "26");
  assert.ok(newest, "newest position #26 is in the fixture");
  assert.equal(newest.pool, fixture.newestPool);
  assert.equal(newest.token0.symbol, "USDT");
  assert.equal(newest.token1.symbol, "WBNB");
  assert.equal(newest.fee, 10);
  assert.ok(BigInt(newest.sqrtPriceX96) > 0n, "newest pool has an on-chain price");
  assert.ok(BigInt(newest.liquidity) > 0n);
  assert.equal(few.address, "0xF4Bd3a98bFaE1923eDde3E87d14094c25eFCFC43");
  assert.equal(few.positions.length, 3);
});

test("an unbounded burst of the 16 fixture positions hits the RPC batch error", async () => {
  const ids = many.positions.map((row) => row.tokenId);
  const readOne = burstReader(many.positions, RPC_BATCH_MAX);
  const rows = await Promise.all(ids.map((id) => readOne(id).catch((error) => ({ tokenId: id, refused: error.message }))));
  assert.equal(rows.length, 16);
  assert.ok(rows.some((row) => row.refused === "missing response for request"));
  assert.ok(rows.filter((row) => row.refused).length > 1, "the batch failure takes down more than one row");
});

test("bounded loading reads all 16 fixture positions, including newest #26", async () => {
  const ids = many.positions.map((row) => row.tokenId);
  const rows = await settlePositionReads(ids, burstReader(many.positions, RPC_BATCH_MAX), {
    concurrency: POSITION_CONCURRENCY,
    retries: 0,
    delayMs: 0
  });
  assert.equal(rows.length, 16);
  assert.equal(rows.filter((row) => row.refused).length, 0);
  const newest = rows.find((row) => String(row.tokenId) === "26");
  assert.equal(newest.pool, "0x252ACB10d858C555E91eEC5110617B8fA0d798bd");
  assert.ok(newest.sqrtPriceX96);
  assert.equal(newest.tick, many.positions.find((row) => row.tokenId === "26").tick);
});

test("one failing position does not blank the others", async () => {
  const ids = many.positions.map((row) => row.tokenId);
  const rows = await settlePositionReads(ids, async (id) => {
    if (String(id) === "26") throw new Error("missing response for request");
    const row = many.positions.find((item) => item.tokenId === String(id));
    return { tokenId: row.tokenId, pool: row.pool, sqrtPriceX96: row.sqrtPriceX96 };
  }, { retries: 0, delayMs: 0 });
  assert.equal(rows.length, 16);
  const failed = rows.find((row) => String(row.tokenId) === "26");
  assert.equal(failed.refused, "missing response for request");
  const others = rows.filter((row) => String(row.tokenId) !== "26");
  assert.equal(others.length, 15);
  others.forEach((row) => {
    assert.equal(row.refused, undefined);
    assert.ok(row.sqrtPriceX96, "other positions keep their own pool price");
    assert.notEqual(row.pool, failed.pool);
  });
});

test("at least 20 positions load when reads stay bounded", async () => {
  const rows = many.positions.concat(few.positions).concat(
    many.positions.slice(0, 5).map((row, i) => ({ ...row, tokenId: String(100 + i) }))
  );
  assert.ok(rows.length >= 20);
  const loaded = await settlePositionReads(rows.map((row) => row.tokenId), burstReader(rows, RPC_BATCH_MAX), {
    retries: 0,
    delayMs: 0
  });
  assert.equal(loaded.length, rows.length);
  assert.equal(loaded.filter((row) => row.refused).length, 0);
});

test("a missing token price stays unavailable and is never copied from another row", () => {
  const priced = positionValueUsd(10n ** 18n, 10n ** 18n, 1, 478, 18, 18);
  assert.equal(priced, 479);
  assert.equal(positionValueUsd(10n ** 18n, 10n ** 18n, 1, null, 18, 18), null);
  assert.equal(positionValueUsd(10n ** 18n, 0n, null, 478, 18, 18), null);
  assert.equal(positionValueUsd(0n, 0n, null, null, 18, 18), 0);
});

test("transient RPC batch errors retry, permanent errors do not", async () => {
  assert.equal(isTransientRpcError(new Error("missing response for request")), true);
  assert.equal(isTransientRpcError(new Error("method eth_call in batch triggered rate limit")), true);
  let tries = 0;
  const value = await readWithRetry(async () => {
    tries += 1;
    if (tries < 3) throw new Error("missing response for request");
    return "ok";
  }, { delayMs: 0 });
  assert.equal(value, "ok");
  assert.equal(tries, 3);
  await assert.rejects(() => readWithRetry(async () => {
    throw new Error("Token refused");
  }, { delayMs: 0, retries: 3 }), /Token refused/);
});

test("mapLimit never runs more than the configured concurrency", async () => {
  let inflight = 0;
  let peak = 0;
  await mapLimit([1, 2, 3, 4, 5, 6, 7, 8], 3, async () => {
    inflight += 1;
    peak = Math.max(peak, inflight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inflight -= 1;
  });
  assert.equal(peak, 3);
});

test("the V3 app isolates position reads and labels missing prices in English", () => {
  assert.match(app, /batchMaxCount:\s*RPC_BATCH_MAX/);
  assert.match(app, /settlePositionReads/);
  assert.match(app, /Price unavailable/);
  assert.doesNotMatch(app, /Promise\.all\(ids\.map\(\(id\) => \(\s*readPosition/);
  assert.match(app, /A price lookup failure must not hide positions/);
  const load = app.slice(app.indexOf("async function loadPositions()"), app.indexOf("function sameAddress"));
  assert.match(load, /mapLimit\(indexes/);
  assert.match(load, /readWithRetry/);
});
