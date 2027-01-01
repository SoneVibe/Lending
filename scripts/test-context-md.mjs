// Run: node --test scripts/test-context-md.mjs
// Fails when docs/context.md drifts from the V3 deployment sources.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE_PREFIX = "https://sonevibe.github.io/Lending";
const SONEVIBE = "0x74d9431C9cD7a1872FCEf824348a8475F6E0Ef99";

const low = (value) => String(value).toLowerCase();
const sameAddr = (a, b) => Boolean(a && b) && low(a) === low(b);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function loadRepoSources(root = repoRoot) {
  const docsDir = path.join(root, "docs");
  return {
    contextMd: fs.readFileSync(path.join(docsDir, "context.md"), "utf8"),
    agents: readJson(path.join(docsDir, "agents.json")),
    networksFeed: readJson(path.join(docsDir, "api/v1/networks.json")),
    contractsFeed: readJson(path.join(docsDir, "api/v1/contracts.json")),
    deploymentsMd: fs.readFileSync(path.join(root, "contracts/v3/DEPLOYMENTS.md"), "utf8"),
    tokenList: readJson(path.join(docsDir, "token-list.json")),
    docsDir,
  };
}

function docsFileExists(docsDir, rel) {
  const cleaned = String(rel || "").replace(/^\/+/, "");
  const target = cleaned === "" || cleaned.endsWith("/")
    ? path.join(docsDir, cleaned, "index.html")
    : path.join(docsDir, cleaned);
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function sitePathFromUrl(url) {
  const trimmed = url.replace(/[.,;:]+$/, "");
  if (trimmed === SITE_PREFIX || trimmed === SITE_PREFIX + "/") return "";
  if (!trimmed.startsWith(SITE_PREFIX + "/")) return null;
  return trimmed.slice(SITE_PREFIX.length + 1).split(/[?#]/)[0];
}

function extractSiteUrls(text) {
  return [...text.matchAll(/https:\/\/sonevibe\.github\.io\/Lending(?:\/[^\s)\]>'"]*)?/g)]
    .map((match) => match[0].replace(/[.,;:]+$/, ""));
}

function extractMarkdownLinks(text) {
  return [...text.matchAll(/\[[^\]]*]\(([^)]+)\)/g)].map((match) => match[1].trim());
}

function extractAddresses(text) {
  return [...text.matchAll(/0x[a-fA-F0-9]{40}/g)].map((match) => match[0]);
}

function extractSnapshotRows(text) {
  const rows = [];
  const re = /^- (.+?) \((\d+),\s*[^)]+\):\s+(\S+)/gm;
  for (const match of text.matchAll(re)) {
    rows.push({
      network: match[1].trim(),
      chainId: Number(match[2]),
      url: match[3].replace(/[.,;:]+$/, ""),
    });
  }
  return rows;
}

function parseDeploymentsMd(md) {
  const factoryMatch = md.match(/UniswapV3Factory\s*\|\s*\[`(0x[a-fA-F0-9]{40})`\]/);
  const chainMatch = md.match(/chainId\s+(\d+)/i);
  const tiers = [];
  const feeLine = md.match(/Fee tiers:\s*(.+)/);
  if (feeLine) {
    for (const part of feeLine[1].matchAll(/([\d.]+)%\s*\((?:tick spacing\s*)?(\d+)\)/g)) {
      tiers.push({
        percent: part[1] + "%",
        fee: Math.round(Number(part[1]) * 10000),
        tickSpacing: Number(part[2]),
      });
    }
  }
  return {
    chainId: chainMatch ? Number(chainMatch[1]) : 56,
    factory: factoryMatch ? factoryMatch[1] : null,
    network: /BNB Chain/.test(md) ? "BNB Chain" : null,
    tiers,
  };
}

function namesFor(agentsName, networksName, deploymentsName) {
  return [...new Set([agentsName, networksName, deploymentsName].filter(Boolean))];
}

function nameMatches(cited, allowed) {
  return allowed.some((name) => low(name) === low(cited));
}

function citedBnbFeeClaims(text) {
  const line = text.split(/\n/).find((entry) => /DAI\/USDT/.test(entry) && /tick spacing/i.test(entry));
  if (!line) return [];
  const spacingMatch = line.match(/tick spacing\s+(\d+)/i);
  const tickSpacing = spacingMatch ? Number(spacingMatch[1]) : null;
  return [...line.matchAll(/\b(\d+)\s+\(([\d.]+%)\)/g)].map((match) => ({
    fee: Number(match[1]),
    percent: match[2],
    tickSpacing,
  }));
}

function sonevibeFromTokenList(tokenList) {
  const tokens = tokenList?.tokens || [];
  const hit = tokens.find((token) => token.symbol === "SONEVIBE" && Number(token.chainId) === 56)
    || tokens.find((token) => token.symbol === "SONEVIBE");
  return hit ? hit.address : null;
}

function feedMentionsAddress(feed, address) {
  return low(JSON.stringify(feed)).includes(low(address));
}

function factoryRecords(chainId, networksFeed, contractsFeed) {
  const networkRow = (networksFeed.networks || []).find((row) => Number(row.chainId) === chainId);
  const networkSource = (networksFeed.sources || []).find((row) => Number(row.chainId) === chainId);
  const contractRow = (contractsFeed.contracts || []).find((row) => Number(row.chainId) === chainId);
  const contractSource = (contractsFeed.sources || []).find((row) => Number(row.chainId) === chainId);
  return {
    networkRow,
    records: [
      ["docs/api/v1/networks.json", networkRow?.factory],
      ["docs/api/v1/networks.json", networkSource?.factory],
      ["docs/api/v1/contracts.json", contractRow?.factory],
      ["docs/api/v1/contracts.json", contractRow?.addresses?.UniswapV3Factory],
      ["docs/api/v1/contracts.json", contractSource?.factory],
    ].filter(([, factory]) => factory),
  };
}

export function checkContextSync(sources) {
  const errors = [];
  const {
    contextMd,
    agents,
    networksFeed,
    contractsFeed,
    deploymentsMd,
    tokenList,
    docsDir,
    fileExists = (rel) => docsFileExists(docsDir, rel),
  } = sources;

  const deployments = agents?.v3Deployments || [];
  const md = parseDeploymentsMd(deploymentsMd || "");
  const byChain = new Map();

  for (const deployment of deployments) {
    const chainId = Number(deployment.chainId);
    const { networkRow, records } = factoryRecords(chainId, networksFeed, contractsFeed);
    if (!networkRow) {
      errors.push(`docs/agents.json v3Deployments chainId ${chainId} (${deployment.network}) is missing from docs/api/v1/networks.json`);
    }
    if (!(contractsFeed.contracts || []).some((row) => Number(row.chainId) === chainId)) {
      errors.push(`docs/agents.json v3Deployments chainId ${chainId} (${deployment.network}) is missing from docs/api/v1/contracts.json`);
    }

    const canonical = records[0]?.[1] || null;
    for (const [file, factory] of records) {
      if (canonical && !sameAddr(factory, canonical)) {
        errors.push(`factory ${canonical} for chainId ${chainId} disagrees with ${factory} in ${file}`);
      }
    }
    if (chainId === md.chainId && md.factory && canonical && !sameAddr(md.factory, canonical)) {
      errors.push(`factory ${canonical} for chainId ${chainId} disagrees with ${md.factory} in contracts/v3/DEPLOYMENTS.md`);
    }

    byChain.set(chainId, {
      chainId,
      network: deployment.network,
      names: namesFor(deployment.network, networkRow?.network, chainId === 56 ? md.network : null),
      factory: canonical,
      feeTiers: networkRow?.feeTiers || [],
    });
  }

  const knownFactories = new Set(
    [...byChain.values()].map((entry) => entry.factory).filter(Boolean).map(low),
  );
  const snapshotRows = extractSnapshotRows(contextMd);

  for (const deployment of deployments) {
    const chainId = Number(deployment.chainId);
    const cited = snapshotRows.find((row) => row.chainId === chainId);
    if (!cited) {
      errors.push(`docs/context.md does not cite chainId ${chainId} (${deployment.network}) from docs/agents.json v3Deployments`);
      continue;
    }
    const allowed = byChain.get(chainId).names;
    if (!nameMatches(cited.network, allowed)) {
      errors.push(`docs/context.md network name "${cited.network}" for chainId ${chainId} disagrees with docs/agents.json ("${deployment.network}") and docs/api/v1/networks.json`);
    }
  }

  for (const row of snapshotRows) {
    const known = byChain.get(row.chainId);
    if (!known) {
      errors.push(`docs/context.md cites chainId ${row.chainId} (${row.network}), which is absent from docs/agents.json v3Deployments, docs/api/v1/networks.json and docs/api/v1/contracts.json`);
      continue;
    }
    if (!nameMatches(row.network, known.names)) {
      errors.push(`docs/context.md network name "${row.network}" for chainId ${row.chainId} does not match docs/agents.json or docs/api/v1/networks.json`);
    }
  }

  const tokenListAddress = sonevibeFromTokenList(tokenList);
  for (const address of extractAddresses(contextMd)) {
    if (knownFactories.has(low(address))) continue;
    if (sameAddr(address, SONEVIBE) || (tokenListAddress && sameAddr(address, tokenListAddress))) continue;
    errors.push(`docs/context.md cites address ${address}, which is not a V3 factory in docs/api/v1/contracts.json or docs/api/v1/networks.json`);
  }

  const feeClaims = citedBnbFeeClaims(contextMd);
  if (/DAI\/USDT/.test(contextMd) && /tick spacing/i.test(contextMd) && feeClaims.length === 0) {
    errors.push("docs/context.md cites BNB DAI/USDT fee tiers, but the test could not parse fee and tick spacing values");
  }
  for (const claim of feeClaims) {
    const live = (byChain.get(56)?.feeTiers || []).find((tier) => Number(tier.fee) === claim.fee);
    if (!live) {
      errors.push(`docs/context.md cites BNB DAI/USDT fee ${claim.fee}, which is not in docs/api/v1/networks.json feeTiers for chainId 56`);
    } else if (claim.tickSpacing != null && Number(live.tickSpacing) !== claim.tickSpacing) {
      errors.push(`docs/context.md cites BNB fee ${claim.fee} tick spacing ${claim.tickSpacing}, but docs/api/v1/networks.json feeTiers lists tick spacing ${live.tickSpacing}`);
    }
    if (md.tiers.length) {
      const mdTier = md.tiers.find((tier) => tier.fee === claim.fee || tier.percent === claim.percent);
      if (!mdTier) {
        errors.push(`docs/context.md cites BNB fee ${claim.fee} (${claim.percent}), which is not listed in contracts/v3/DEPLOYMENTS.md fee tiers`);
      } else if (claim.tickSpacing != null && mdTier.tickSpacing !== claim.tickSpacing) {
        errors.push(`docs/context.md cites BNB fee ${claim.fee} tick spacing ${claim.tickSpacing}, but contracts/v3/DEPLOYMENTS.md lists tick spacing ${mdTier.tickSpacing}`);
      }
    }
  }

  const citedSonevibe = extractAddresses(contextMd).find((address) => sameAddr(address, SONEVIBE) || (tokenListAddress && sameAddr(address, tokenListAddress)));
  if (citedSonevibe || contextMd.toLowerCase().includes(low(SONEVIBE))) {
    const cited = citedSonevibe || SONEVIBE;
    if (tokenListAddress && !sameAddr(cited, tokenListAddress)) {
      errors.push(`docs/context.md SONEVIBE address ${cited} disagrees with docs/token-list.json address ${tokenListAddress}`);
    }
    if (!tokenListAddress && !feedMentionsAddress(contractsFeed, cited)) {
      errors.push(`docs/context.md cites SONEVIBE ${cited}, which is not listed in docs/token-list.json or docs/api/v1/contracts.json`);
    }
    if (feedMentionsAddress(contractsFeed, SONEVIBE) && !feedMentionsAddress(contractsFeed, cited)) {
      errors.push(`docs/context.md SONEVIBE address ${cited} disagrees with docs/api/v1/contracts.json`);
    }
  }

  const citedDataFiles = new Set();
  for (const match of contextMd.matchAll(/(?:data\/v3-stats(?:-[a-z0-9-]+)?\.json|api\/v1\/[A-Za-z0-9._-]+\.json)/g)) {
    citedDataFiles.add(match[0]);
  }
  for (const rel of citedDataFiles) {
    if (!fileExists(rel)) {
      errors.push(`docs/context.md cites ${rel}, but docs/${rel} does not exist`);
    }
  }

  const internalLinks = new Set(extractSiteUrls(contextMd));
  for (const href of extractMarkdownLinks(contextMd)) {
    if (href.startsWith("#") || href.startsWith("mailto:") || (href.includes("://") && !href.startsWith(SITE_PREFIX))) continue;
    internalLinks.add(href);
  }
  for (const link of internalLinks) {
    let rel = null;
    if (link.startsWith(SITE_PREFIX) || link === SITE_PREFIX) rel = sitePathFromUrl(link);
    else if (link.startsWith("/Lending/")) rel = link.slice("/Lending/".length).split(/[?#]/)[0];
    else if (!link.includes("://")) rel = link.replace(/^\.\//, "").split(/[?#]/)[0];
    if (rel == null) continue;
    if (!fileExists(rel)) {
      errors.push(`docs/context.md link ${link} does not resolve to an existing file under docs/ (looked for docs/${rel || "index.html"})`);
    }
  }

  return [...new Set(errors)];
}

test("docs/context.md matches V3 deployment sources, cited fee tiers, token address, snapshots and links", () => {
  const errors = checkContextSync(loadRepoSources());
  assert.equal(errors.length, 0, errors.join("\n"));
});

test("adding a fee tier or pool does not fail checks of facts context.md already cites", () => {
  const sources = loadRepoSources();
  const networksFeed = structuredClone(sources.networksFeed);
  const bnb = networksFeed.networks.find((row) => row.chainId === 56);
  bnb.feeTiers.push({ fee: 250, tickSpacing: 5 });
  bnb.poolCount = (bnb.poolCount || 0) + 3;
  const errors = checkContextSync({ ...sources, networksFeed });
  assert.equal(errors.length, 0, errors.join("\n"));
});

test("wrong factory address is reported against the deployment feeds", () => {
  const sources = loadRepoSources();
  const contextMd = sources.contextMd + "\nBNB factory `0x00000000000000000000000000000000000000aa`.\n";
  const errors = checkContextSync({ ...sources, contextMd });
  assert.ok(errors.length > 0, "expected a factory drift error");
  assert.ok(
    errors.some((error) => /0x00000000000000000000000000000000000000aa/i.test(error)
      && /contracts\.json|networks\.json|factory/i.test(error)),
    errors.join("\n"),
  );
});

test("broken internal link is reported with the missing docs path", () => {
  const sources = loadRepoSources();
  const contextMd = sources.contextMd + "\nSee https://sonevibe.github.io/Lending/missing-context-page.html\n";
  const errors = checkContextSync({ ...sources, contextMd });
  assert.ok(
    errors.some((error) => /missing-context-page\.html/.test(error) && /docs\//.test(error)),
    errors.join("\n"),
  );
});

test("cited BNB fee tier that is absent from networks.json is reported", () => {
  const sources = loadRepoSources();
  const networksFeed = structuredClone(sources.networksFeed);
  const bnb = networksFeed.networks.find((row) => row.chainId === 56);
  bnb.feeTiers = bnb.feeTiers.filter((tier) => tier.fee !== 10);
  const errors = checkContextSync({ ...sources, networksFeed });
  assert.ok(
    errors.some((error) => /fee 10/.test(error) && /networks\.json/.test(error)),
    errors.join("\n"),
  );
});
