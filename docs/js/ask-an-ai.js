import { briefingText, copyText, protocolContext, publishedNetworks } from "./v3/briefing.js";

const $ = id => document.getElementById(id);
const topics = ["Overview", "Quick status", "Security", "Integrations", "Liquidity bots and market makers"];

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

async function loadPrompts() {
  try {
    const response = await fetch("examples/ask-an-ai.md", {cache:"no-cache", signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const markdown = (await response.text()).replaceAll("\r\n", "\n");
    const prompts = Array.from(markdown.matchAll(/^```\n([\s\S]*?)\n```$/gm), match => match[1]);
    if (prompts.length !== topics.length || prompts.some(text => !text.trim())) throw new Error("Unexpected prompt format");
    $("prompts").replaceChildren(...prompts.map(card));
  } catch (error) {
    $("loading").firstChild.textContent = `Prompts unavailable (${error.message}). Open the `;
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

loadPrompts();
prepareBrief();
