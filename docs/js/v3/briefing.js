import { CHAINS } from "./chains.js";
import { briefing, validManifest, validSnapshot } from "./markets.js";

export const listedNetworks = Object.entries(CHAINS)
  .filter(([, chain]) => chain.listed !== false)
  .map(([key, chain]) => ({key, chain}));

export async function json(path) {
  try {
    const res = await fetch(path, {cache:"no-cache", signal:AbortSignal.timeout(12000)});
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

export async function publishedNetworks() {
  const catalog = await json("api/v1/networks.json");
  const sources = Array.isArray(catalog?.sources) ? catalog.sources : [];
  return Promise.all(listedNetworks.map(async ({key, chain}) => {
    // The catalog only hints at availability. Validate each deployment and snapshot.
    const catalogReady = sources.length > 0;
    const source = sources.find(s => s?.chainId === chain.chainId);
    const pending = catalogReady && (!source || source.status === "missing");
    const [deployment, snapshot] = await Promise.all([json(chain.manifest), pending ? null : json(chain.stats)]);
    const result = {key, chain, pools: []};
    if (!validManifest(chain, deployment)) return result;
    result.deployment = deployment;
    if (validSnapshot(chain, deployment, snapshot)) result.published = snapshot;
    return result;
  }));
}

export async function protocolContext() {
  const response = await fetch("context.md", {cache:"no-cache", signal:AbortSignal.timeout(12000)});
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const context = await response.text();
  if (!context.startsWith("# SoneVibe DEX V3")) throw new Error("Unexpected context file");
  return context.trim();
}

export function briefingText(context, networks) {
  return `${context}\n\n## Published V3 metrics (USD)\n\n${briefing(networks)}`;
}

export async function copyText(text, status, manual, success) {
  manual.hidden = true;
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = success;
  } catch {
    status.textContent = "Clipboard unavailable. Copy the selected text below.";
    manual.value = text;
    manual.hidden = false;
    manual.focus();
    manual.select();
  }
}
