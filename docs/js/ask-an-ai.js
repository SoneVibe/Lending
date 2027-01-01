import { briefingText, copyText, protocolContext, publishedNetworks } from "./v3/briefing.js";

const $ = id => document.getElementById(id);
const topics = ["Overview", "Quick status", "Security", "Integrations", "Liquidity bots and market makers"];
const SITE = "https://sonevibe.github.io/Lending";

let lastCopy;
function copy(text, container, success) {
  if (lastCopy) {
    lastCopy.querySelector("small").textContent = "";
    lastCopy.querySelector("textarea").hidden = true;
  }
  lastCopy = container;
  return copyText(text, container.querySelector("small"), container.querySelector("textarea"), success);
}

function card(prompt, index) {
  const article = $("card").content.firstElementChild.cloneNode(true);
  article.querySelector("details").open = index === 0;
  article.querySelector("summary").textContent = topics[index];
  article.querySelector("p").textContent = prompt;
  const manual = article.querySelector("textarea");
  manual.setAttribute("aria-label", `${topics[index]} prompt for manual copy`);
  const button = article.querySelector("button");
  button.setAttribute("aria-label", `Copy prompt: ${topics[index]}`);
  button.onclick = () => copy(prompt, article, "Prompt copied. Paste it into your chat.");
  return article;
}

function siteHref(url) {
  if (url === SITE || url === SITE + "/") return "index.html";
  if (!url.startsWith(SITE + "/")) return url;
  const path = url.slice(SITE.length + 1);
  return path.startsWith("#") || path.startsWith("?") ? "index.html" + path : path;
}

function appendInline(parent, text) {
  const token = /(\*\*[^*]+\*\*|`[^`]+`|https:\/\/[^\s]+)/g;
  let last = 0;
  for (const match of text.matchAll(token)) {
    if (match.index > last) parent.append(text.slice(last, match.index));
    const value = match[0];
    if (value.startsWith("**")) {
      const strong = document.createElement("strong");
      strong.textContent = value.slice(2, -2);
      parent.append(strong);
    } else if (value.startsWith("`")) {
      const code = document.createElement("code");
      code.textContent = value.slice(1, -1);
      parent.append(code);
    } else {
      const url = value.replace(/[.,;:]+$/, "");
      const trailing = value.slice(url.length);
      const link = document.createElement("a");
      link.href = siteHref(url);
      link.textContent = url;
      if (!url.startsWith(SITE)) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      parent.append(link);
      if (trailing) parent.append(trailing);
    }
    last = match.index + value.length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

function heading(level, text) {
  const node = document.createElement(level === 1 ? "h2" : `h${level}`);
  appendInline(node, text);
  return node;
}

function paragraph(text) {
  const node = document.createElement("p");
  appendInline(node, text);
  return node;
}

function list(tag, items) {
  const node = document.createElement(tag);
  for (const item of items) {
    const li = document.createElement("li");
    appendInline(li, item);
    node.append(li);
  }
  return node;
}

function renderMarkdown(markdown) {
  const lines = markdown.split("\n");
  const body = document.createDocumentFragment();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (line.startsWith("```")) {
      const block = [];
      i += 1;
      while (i < lines.length && lines[i] !== "```") {
        block.push(lines[i]);
        i += 1;
      }
      if (i >= lines.length) throw new Error("Unexpected prompt format");
      const pre = document.createElement("pre");
      pre.textContent = block.join("\n");
      body.append(pre);
      i += 1;
      continue;
    }
    const title = /^(#{1,3}) (.+)$/.exec(line);
    if (title) {
      body.append(heading(title[1].length, title[2]));
      i += 1;
      continue;
    }
    if (/^\d+\. /.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\. /.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\. /, ""));
        i += 1;
      }
      body.append(list("ol", items));
      continue;
    }
    if (line.startsWith("- ")) {
      const items = [];
      while (i < lines.length && lines[i].startsWith("- ")) {
        items.push(lines[i].slice(2));
        i += 1;
      }
      body.append(list("ul", items));
      continue;
    }
    const parts = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !/^(#{1,3} |```|\d+\. |- )/.test(lines[i])) {
      parts.push(lines[i]);
      i += 1;
    }
    body.append(paragraph(parts.join(" ")));
  }
  return body;
}

async function loadMarkdown() {
  const response = await fetch("examples/ask-an-ai.md", {cache:"no-cache", signal:AbortSignal.timeout(12000)});
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.text()).replaceAll("\r\n", "\n");
}

async function loadGuide() {
  let markdown;
  try {
    markdown = await loadMarkdown();
  } catch (error) {
    $("loading").firstChild.textContent = `Prompts unavailable (${error.message}). Open the `;
    $("guideStatus").firstChild.textContent = `Guide unavailable (${error.message}). Open the `;
    return;
  }
  try {
    const prompts = Array.from(markdown.matchAll(/^```\n([\s\S]*?)\n```$/gm), match => match[1]);
    if (prompts.length !== topics.length || prompts.some(text => !text.trim())) throw new Error("Unexpected prompt format");
    $("prompts").replaceChildren(...prompts.map(card));
  } catch (error) {
    $("loading").firstChild.textContent = `Prompts unavailable (${error.message}). Open the `;
  }
  try {
    $("guideBody").replaceChildren(renderMarkdown(markdown));
    $("guideStatus").hidden = true;
  } catch (error) {
    $("guideStatus").firstChild.textContent = `Guide unavailable (${error.message}). Open the `;
  }
}

async function prepareBrief() {
  const button = $("copyBrief");
  const status = $("copyStatus");
  button.disabled = true;
  status.textContent = "Loading context and snapshots…";
  try {
    const [context, networks] = await Promise.all([protocolContext(), publishedNetworks()]);
    status.textContent = "";
    button.textContent = "Copy context + live metrics";
    button.onclick = () => copy(briefingText(context, networks), $("context"), "Briefing copied. Paste it before your prompt.");
  } catch (error) {
    status.textContent = `Briefing unavailable (${error.message}). Try again or use the protocol context below.`;
    button.textContent = "Retry loading briefing";
    button.onclick = prepareBrief;
  }
  button.disabled = false;
}

loadGuide();
prepareBrief();
