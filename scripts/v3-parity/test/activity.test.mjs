import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../../docs/js/v3/activity.js", import.meta.url));
const { activitySummary } = await import("data:text/javascript;base64," + source.toString("base64"));
const text = snapshot => activitySummary(snapshot).join(" ");

function sample() {
  const updatedAt = Date.UTC(2026, 11, 24, 12) / 1000;
  const window = seconds => ({ seconds, fromTimestamp: updatedAt - seconds, toTimestamp: updatedAt,
    fromBlock: 1000000 - seconds, toBlock: 1000000 });
  const daily7d = [1, 2, 0, 0, 0, 1, 1, 5].map((swaps, i) => ({ day: `2026-12-${17 + i}`, swaps }));
  return {
    updatedAt, window: window(86400), window7d: window(604800),
    discovery: { deployBlock: 1, scannedToBlock: 1000000 },
    history: { fromBlock: 1, toBlock: 1000000, swaps: 42 },
    totals: { pools: 2, swaps24h: 6, swaps7d: 10, volume7dUsd: 1234.56, daily7d },
    pools: [{ swaps7d: 7 }, { swaps7d: 3 }]
  };
}

test("legacy snapshot: UTC activity, priced volume, pool share and deployment history", () => {
  const summary = text(sample());
  assert.match(summary, /10 swap events on 5 UTC dates/);
  assert.match(summary, /\$1,234.56 in priced volume/);
  assert.match(summary, /busiest pool accounted for 70%/);
  assert.match(summary, /42 swap events since deployment/);
  assert.match(summary, /repeat activity unavailable/);
  assert.match(summary, /routers.*experiments.*organic demand/);
});

test("recipient counts and concentration require coverage of all 24h events", () => {
  const s = sample();
  s.activity24h = { swaps: 6, uniqueRecipients: 3, topRecipientSwaps: 3, repeatRecipients: 2 };
  assert.match(text(s), /3 distinct recipient addresses; 2 appeared in multiple transactions.*50%/);
  s.activity24h.swaps--;
  assert.match(text(s), /repeat activity unavailable/);
  s.activity24h.swaps++;
  s.window.fromTimestamp += 3600;
  assert.match(text(s), /repeat activity unavailable/);
});

test("partial and unpriced snapshots do not imply zero, complete coverage or concentration", () => {
  const s = sample();
  s.totals.volume7dUsd = null;
  s.totals.daily7d.splice(2, 1);
  s.pools.pop();
  assert.doesNotMatch(text(s), /UTC date|\$|busiest pool/);
  s.window7d.fromBlock = s.discovery.deployBlock;
  s.window7d.fromTimestamp++;
  assert.match(text(s), /7-day activity unavailable/);
  assert.match(text(null), /unavailable/);
});
