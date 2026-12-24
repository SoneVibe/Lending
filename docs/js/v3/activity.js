const count = n => Number.isSafeInteger(n) && n >= 0;
const fmt = n => n.toLocaleString("en-US");
const events = n => `${fmt(n)} swap event${n === 1 ? "" : "s"}`;
const day = 86400;

// The first block at/after the cutoff can be a few seconds late. A scan
// clipped to a more recent factory deployment is not a full window.
function covered(snapshot, window, seconds) {
  const discovery = snapshot?.discovery;
  return window?.seconds === seconds && count(window.fromBlock) && count(window.toBlock) &&
    window.fromBlock <= window.toBlock && window.toBlock === discovery?.scannedToBlock &&
    count(discovery.deployBlock) && window.fromBlock >= discovery.deployBlock &&
    count(window.fromTimestamp) && count(window.toTimestamp) && window.toTimestamp === snapshot.updatedAt &&
    window.fromTimestamp >= window.toTimestamp - seconds && window.fromTimestamp <= window.toTimestamp - seconds + 60 &&
    (window.fromBlock > discovery.deployBlock || window.fromTimestamp === window.toTimestamp - seconds);
}

function share(n, total) {
  const pct = Math.round(n * 1000 / total) / 10;
  if (pct === 100 && n < total) return "over 99.9%";
  return pct ? `${pct}%` : "under 0.1%";
}

// Raw V3 snapshot in, plain text lines out. Never infer recipients from volume.
export function activitySummary(snapshot) {
  const { totals, window7d, window, pools, history, activity24h: a } = snapshot || {};
  const lines = [];
  const week = totals?.swaps7d;
  if (count(week) && covered(snapshot, window7d, 7 * day)) {
    const days = totals.daily7d;
    const first = Math.floor(window7d.fromTimestamp / day);
    const last = Math.floor(window7d.toTimestamp / day);
    const complete = Array.isArray(days) && days.length === last - first + 1 &&
      days.every((d, i) => count(d?.swaps) && Date.parse(d.day + "T00:00:00Z") === (first + i) * day * 1000) &&
      days.reduce((n, d) => n + d.swaps, 0) === week;
    const active = complete && days.filter(d => d.swaps).length;
    const dates = active ? ` on ${active} UTC date${active === 1 ? "" : "s"}` : "";
    const volume = totals.volume7dUsd;
    const priced = Number.isFinite(volume) && volume > 0 ? ` · $${fmt(volume)} in priced volume` : "";
    lines.push(`7 days: ${events(week)}${dates}${priced}.`);
    if (week && Array.isArray(pools) && pools.length === totals.pools && pools.every(p => count(p?.swaps7d)) &&
        pools.reduce((n, p) => n + p.swaps7d, 0) === week) {
      const top = pools.reduce((n, p) => Math.max(n, p.swaps7d), 0);
      lines.push(`The busiest pool accounted for ${share(top, week)} of swap events.`);
    }
  } else {
    lines.push("Full 7-day activity unavailable.");
  }
  const swaps = totals?.swaps24h;
  if (covered(snapshot, window, day) && count(swaps) && a?.swaps === swaps &&
      [a.uniqueRecipients, a.repeatRecipients, a.topRecipientSwaps].every(count) &&
      a.repeatRecipients <= a.uniqueRecipients && a.uniqueRecipients + a.repeatRecipients <= swaps &&
      a.topRecipientSwaps <= swaps && (!swaps || (a.uniqueRecipients > 0 &&
        a.topRecipientSwaps >= Math.ceil(swaps / a.uniqueRecipients) &&
        a.topRecipientSwaps <= swaps - a.uniqueRecipients + 1))) {
    lines.push(swaps
      ? `24 hours: ${fmt(a.uniqueRecipients)} distinct recipient address${a.uniqueRecipients === 1 ? "" : "es"}; ${fmt(a.repeatRecipients)} appeared in multiple transactions. The top recipient accounted for ${share(a.topRecipientSwaps, swaps)} of swaps.`
      : "24 hours: no swap events.");
  } else {
    lines.push("24-hour recipient counts and repeat activity unavailable.");
  }
  if (count(history?.swaps) && count(history.fromBlock) && history.fromBlock === snapshot.discovery?.deployBlock &&
      history.toBlock === snapshot.discovery?.scannedToBlock && history.swaps >= week) {
    lines.push(`${events(history.swaps)} since deployment.`);
  }
  lines.push("Recipients can be routers, not individual traders. Bots and experiments can generate volume without organic demand.");
  return lines;
}
