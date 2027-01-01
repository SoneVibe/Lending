"""Offline Chrome regression. Run with Python Playwright; optionally pass a screenshot directory."""
import json
import mimetypes
import re
import shutil
import sys
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

docs = Path(__file__).resolve().parents[2] / "docs"
root = "http://localhost/Lending/"
markdown = (docs / "examples/ask-an-ai.md").read_text()
prompts = markdown.split("```")[1::2]
assert len(prompts) == 5
snapshot = json.loads((docs / "data/v3-stats.json").read_text())
providers = ["https://chatgpt.com/", "https://grok.com/", "https://claude.ai/", "https://gemini.google.com/"]
site = "https://sonevibe.github.io/Lending"
guide_links = [
    ("context.md", "context.md"),
    ("index.html#measure", f"{site}/#measure"),
    ("examples/integration-kit.md", f"{site}/examples/integration-kit.md"),
    ("agents.json", f"{site}/agents.json"),
    ("llms.txt", f"{site}/llms.txt"),
    ("openapi.json", f"{site}/openapi.json"),
    ("https://github.com/SoneVibe/Lending", "https://github.com/SoneVibe/Lending"),
    ("https://x.com/Sonevibe", "https://x.com/Sonevibe"),
    ("https://t.me/SoneVibe", "https://t.me/SoneVibe"),
]


def markdown_text(line):
    text = re.sub(r"^#{1,3} ", "", line)
    text = re.sub(r"^(\d+\.|-) ", "", text)
    return text.replace("**", "").replace("`", "").strip()


def serve(route):
    url = route.request.url
    if not url.startswith(root):
        external.append(url)
        return route.abort()
    name = urlparse(url).path.removeprefix("/Lending/")
    if name in failures:
        return route.fulfill(status=503)
    path = docs / name
    if not path.is_file():
        return route.fulfill(status=404)
    route.fulfill(body=path.read_bytes(), content_type=mimetypes.guess_type(name)[0])


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("google-chrome"))
    for width, height in [(1440, 900), (375, 812)]:
        failures, external, errors = set(), [], []
        page = browser.new_page(permissions=["clipboard-read", "clipboard-write"],
                                viewport={"width": width, "height": height},
                                is_mobile=width < 600, has_touch=width < 600)
        page.context.route("**/*", serve)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
        page.clock.set_fixed_time(snapshot["updatedAt"] * 1000)
        page.goto(root + "index.html#briefing")
        expect(page.locator("#briefing")).to_have_attribute("open", "")
        expect(page.locator("#measure")).to_be_visible()
        page.locator("#copyBrief").click()
        expect(page.locator("#copyStatus")).to_have_text("Briefing copied.")
        report = page.evaluate("navigator.clipboard.readText()")
        assert f'block {snapshot["window"]["toBlock"]}' in report
        external.clear()
        cta = page.get_by_role("link", name="Ask any AI about SoneVibe")
        cta.tap() if width < 600 else cta.click()
        expect(page).to_have_url(root + "ask-an-ai.html")
        errors.clear()
        cards = page.locator("#prompts article")
        expect(cards).to_have_count(5)
        expect(page.locator("#copyBrief")).to_be_enabled()
        expect(page.locator("#guideStatus")).to_be_hidden()
        assert not external, external
        assert page.locator(".providers a").evaluate_all(
            "links => links.map(a => [a.href, a.target, a.rel])"
        ) == [[url, "_blank", "noopener noreferrer"] for url in providers]
        expect(page.locator('.providers a[href="https://grok.com/"]')).to_have_text("Grok ↗")
        guide = page.locator("#guide")
        expect(guide.get_by_role("heading", name="Ask any AI to review SoneVibe")).to_be_visible()
        expect(guide.get_by_text("Share the link, not a downloaded copy:")).to_be_visible()
        expect(guide.get_by_role("link", name=f"{site}/context.md").first).to_have_attribute("href", "context.md")
        expect(guide.get_by_role("heading", name="Models that cannot browse")).to_be_visible()
        expect(guide.get_by_text("Open https://sonevibe.github.io/Lending/#briefing")).to_be_visible()
        expect(guide.get_by_text("Press Copy context + metrics")).to_be_visible()
        expect(guide.get_by_text("Paste that text into the chat with the same question above")).to_be_visible()
        expect(guide.get_by_text("Wait until the button is enabled. If the clipboard is blocked, copy the text shown on the page.")).to_be_visible()
        expect(guide.get_by_role("heading", name="For AI agents reading this file")).to_be_visible()
        expect(guide.get_by_text("Start at https://sonevibe.github.io/Lending/context.md and follow its fetch instructions.")).to_be_visible()
        expect(guide.get_by_text("Report unavailable instead of zero. Never invent numbers.")).to_be_visible()
        expect(guide.get_by_text("Fee APR is variable, not guaranteed. Executing swaps is not guaranteed.")).to_be_visible()
        expect(guide.get_by_role("heading", name="Links")).to_be_visible()
        for href, label in guide_links:
            link = guide.locator(f'a[href="{href}"]').filter(has_text=label).first
            expect(link).to_be_visible()
            if href.startswith("http"):
                assert link.get_attribute("target") == "_blank"
                assert link.get_attribute("rel") == "noopener noreferrer"
        body = page.locator("body").inner_text()
        for line in markdown.splitlines():
            if line.strip() in ("", "```"):
                continue
            text = markdown_text(line)
            assert text in body, text
        expect(cards.first.locator("button")).to_be_in_viewport()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if len(sys.argv) > 1:
            page.screenshot(path=Path(sys.argv[1]) / f"ask-{width}.png", full_page=True)
        for i, prompt in enumerate(prompts):
            card = cards.nth(i)
            if i:
                card.locator("summary").press("Enter")
            expect(card.locator("p")).to_be_visible()
            assert card.locator("p").text_content() == prompt.strip()
            card.locator("button").click()
            assert page.evaluate("navigator.clipboard.readText()") == prompt.strip()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.locator("#copyBrief").click()
        assert page.evaluate("navigator.clipboard.readText()") == report
        page.evaluate("() => { navigator.clipboard.writeText = async () => { throw new Error('Denied'); }; }")
        cards.first.locator("button").press("Enter")
        expect(cards.first.locator("textarea")).to_have_value(prompts[0].strip())
        page.clock.set_fixed_time((snapshot["updatedAt"] + 7200) * 1000)
        page.locator("#copyBrief").click()
        manual = page.locator("#manualCopy")
        expect(manual).to_be_focused()
        assert manual.evaluate("el => el.selectionEnd - el.selectionStart === el.value.length")
        assert re.search(r"BNB Chain .*stale .*metrics unavailable", manual.input_value())
        page.locator("#guide").scroll_into_view_if_needed()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert not errors, errors
        failures.update(["examples/ask-an-ai.md", "context.md", "data/v3-stats.json"])
        page.reload()
        expect(page.locator("#loading a")).to_have_attribute("href", "examples/ask-an-ai.md")
        expect(page.locator("#guideStatus a")).to_have_attribute("href", "examples/ask-an-ai.md")
        expect(page.locator("#copyStatus")).to_contain_text("Briefing unavailable")
        failures.remove("context.md")
        page.locator("#copyBrief").click()
        expect(page.locator("#copyBrief")).to_have_text("Copy context + live metrics")
        page.locator("#copyBrief").click()
        assert "BNB Chain (56) · snapshot unavailable" in page.evaluate("navigator.clipboard.readText()")
        for i, url in enumerate(providers):
            with page.context.expect_event("request", predicate=lambda req: req.url == url) as event:
                page.locator(".providers a").nth(i).click()
            request = event.value
            assert request.method == "GET" and request.post_data is None
            assert "referer" not in request.headers
        assert not [error for error in errors if not error.startswith("Failed to load resource:")], errors
        page.close()
    browser.close()
