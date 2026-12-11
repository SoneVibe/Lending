"""Offline browser regression: run with Python Playwright and google-chrome on PATH."""
import json
import mimetypes
import shutil
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


DOCS = Path(__file__).resolve().parents[2] / "docs"
URL = "http://analytics.test/Lending/"
bnb = json.loads((DOCS / "data/v3-stats.json").read_text())
base = json.loads((DOCS / "data/v3-stats-base.json").read_text())
override = {}
requests = []


def route_request(route):
    url = route.request.url
    if not url.startswith(URL):
        return route.abort()
    name = urlparse(url).path.removeprefix("/Lending/")
    requests.append(name)
    if name in override:
        status, payload = override[name]
        return route.fulfill(status=status, json=payload)
    if name == "networks.json":
        return route.fulfill(json={"BNB": {"chainId": "56", "label": "BNB Mainnet", "enabled": True}})
    path = DOCS / name
    if not path.is_file():
        return route.fulfill(status=404)
    return route.fulfill(body=path.read_bytes(), content_type=mimetypes.guess_type(name)[0])


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("google-chrome"))
    page = browser.new_page()
    page.route("**/*", route_request)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    # Exercise the V2 UI without an external CDN, RPC, or wallet; V3 needs none of these.
    # Hold response bodies, not request headers, to intentionally complete an obsolete request.
    page.add_init_script("""
        window.ethers = { id: () => 'unused' };
        const orig = window.fetch;
        window.fetch = async (...args) => {
          const res = await orig(...args);
          if (!window.hold || !String(args[0]).endsWith(window.hold)) return res;
          window.hold = '';
          const text = await res.text();
          return {ok: true, text: () => new Promise(resolve => {
            window.release = () => { window.release = null; resolve(text); };
          })};
        };
    """)
    el = lambda id_: page.locator("#" + id_)
    expect.set_options(timeout=4000)
    page.goto(URL + "analytics.html")
    expect(el("plV3")).to_have_attribute("aria-selected", "true")
    expect(el("svV3HistSwaps")).to_have_text(f"{bnb['history']['swaps']:,}")
    expect(el("svV3PoolsBody").locator("tr").first.locator("a").first).to_have_attribute(
        "href", "https://bscscan.com/address/" + bnb["pools"][0]["address"])
    assert "networks.json" not in requests and "data/v3-stats-base.json" not in requests
    for extra in ("data/v3-stats-soneium.json", "data/v3-stats-astar.json", "data/v3-stats-polkadot-hub.json"):
        assert extra not in requests

    def base_tab():
        expect(el("plV3Base")).to_have_attribute("aria-selected", "true")
        expect(el("svV3Panel")).to_have_attribute("aria-labelledby", "plV3Base")
        expect(el("networkSelect")).to_be_hidden()
        expect(el("svV3Dex")).to_have_attribute("href", "v3-base.html")

    page.evaluate("window.hold = 'v3-stats-base.json'")
    el("plV3Base").click()
    page.wait_for_function("typeof window.release === 'function'")
    base_tab()
    expect(el("svV3Stats")).to_have_attribute("aria-busy", "true")
    expect(el("svV3Status")).to_have_text("Loading Base stats…")
    expect(el("svV3History")).to_be_hidden()
    expect(el("svV3PoolsBody").locator("tr")).to_have_count(0)
    el("plV3").click()
    expect(el("svV3History")).to_be_visible()
    page.evaluate("window.release()")
    expect(el("svV3HistSwaps")).to_have_text(f"{bnb['history']['swaps']:,}")
    expect(el("svV3Dex")).to_have_attribute("href", "v3.html")

    page.go_back()
    base_tab()
    expect(el("svV3HistSwaps")).to_have_text(f"{base['history']['swaps']:,}")
    expect(el("svV3Chart").locator("svg")).to_have_count(1)
    page.go_forward()
    expect(el("plV3")).to_have_attribute("aria-selected", "true")
    el("plV3").focus()
    page.keyboard.press("End")
    expect(el("plV3Polkadot")).to_be_focused()
    expect(el("plV3Polkadot")).to_have_attribute("aria-selected", "true")
    expect(el("svV3Status")).to_contain_text("Polkadot Hub V3 stats unavailable")
    expect(el("svV3Totals")).to_be_hidden()
    page.keyboard.press("ArrowRight")
    expect(el("plV2Panel")).to_be_visible()
    expect(el("networkSelect")).to_have_value("56")
    assert "v=2" in page.url
    page.keyboard.press("ArrowLeft")
    expect(el("plV3Polkadot")).to_be_focused()
    page.keyboard.press("Home")
    expect(el("plV2")).to_be_focused()
    page.goto(URL + "analytics.html?v=2")
    expect(el("plV2Panel")).to_be_visible()
    page.evaluate("location.hash = 'svV3History'")
    el("plV3Base").click()
    assert urlparse(page.url).fragment == "svV3History"
    page.reload()
    base_tab()

    # The production Base snapshot can have zero pools. Test both empty and populated
    # snapshots regardless of which data was most recently published.
    key = "data/v3-stats-base.json"
    override[key] = 200, {**base, "pools": [], "totals": {**base["totals"], "pools": 0}}
    page.evaluate("location.hash = 'v3-base'")
    el("svV3Refresh").click()
    expect(el("svV3PoolsBody")).to_contain_text("No pools")
    pool = {**bnb["pools"][0], "fee": 3000, "fees24h": {"usd": 9, "lpUsd": 6}}
    override[key] = 200, {**base, "updatedAt": 1, "pools": [pool], "history": {
        "fromBlock": 4, "toBlock": 9, "swaps": 3, "unpricedSwaps": 3, "feesUsd": None, "volumeUsd": None}}
    el("svV3Refresh").click()
    expect(el("svV3Stale")).to_be_visible()
    expect(el("svV3HistVol")).to_have_text("Not priced")
    row = el("svV3PoolsBody").locator("tr").first
    expect(row.locator("a").first).to_have_attribute("href", "https://basescan.org/address/" + pool["address"])
    expect(row.locator("[data-label='Fee tier']")).to_have_text("0.3%")
    for invalid in [(503, {}), (200, bnb), (200, {**base, "factory": bnb["factory"]}), (200, {})]:
        override[key] = invalid
        el("svV3Refresh").click()
        expect(el("svV3Status")).to_contain_text("Base V3 stats unavailable")
        expect(el("svV3Stale")).to_be_hidden()
        expect(el("svV3Totals")).to_be_hidden()
        expect(el("svV3History")).to_be_hidden()
        expect(el("svV3PoolsBody").locator("tr")).to_have_count(0)
    del override[key]

    added = [
        ("plV3Soneium", "Soneium", "v3-soneium.html", "data/v3-stats-soneium.json", 1868,
         "0x4f93440a790c7356715a99bfe6482e4c22cdf1bc", "https://soneium.blockscout.com"),
        ("plV3Astar", "Astar", "v3-astar.html", "data/v3-stats-astar.json", 592,
         "0xb9bfe0b79c1f4f3d2aca857b47270292bd827e8e", "https://astar.blockscout.com"),
        ("plV3Polkadot", "Polkadot Hub", "v3-polkadot.html", "data/v3-stats-polkadot-hub.json", 420420419,
         "0xb9d946bf202ed69cfbb2a23faf80f10c05a79949", "https://blockscout.polkadot.io"),
    ]
    sample = {**bnb["pools"][0], "fee": 3000, "fees24h": {"usd": 9, "lpUsd": 6}}
    for button, label, dex, file, chain_id, factory, scan in added:
        el(button).click()
        expect(el(button)).to_have_attribute("aria-selected", "true")
        expect(el("svV3Panel")).to_have_attribute("aria-labelledby", button)
        expect(el("svV3Dex")).to_have_attribute("href", dex)
        expect(el("networkSelect")).to_be_hidden()
        expect(el("svV3Status")).to_contain_text(f"{label} V3 stats unavailable")
        expect(el("svV3Totals")).to_be_hidden()
        expect(el("svV3PoolsBody").locator("tr")).to_have_count(0)
        override[file] = 200, {**base, "chainId": chain_id, "factory": factory, "pools": [sample]}
        el("svV3Refresh").click()
        expect(el("svV3Totals")).to_be_visible()
        expect(el("svV3Chain")).to_have_text(f"({label})")
        row = el("svV3PoolsBody").locator("tr").first
        expect(row.locator("a").first).to_have_attribute("href", scan + "/address/" + sample["address"])
        override[file] = 200, {**base, "chainId": chain_id, "factory": bnb["factory"], "pools": [sample]}
        el("svV3Refresh").click()
        expect(el("svV3Status")).to_contain_text(f"{label} V3 stats unavailable")
        override[file] = 404, {}
        el("svV3Refresh").click()
        expect(el("svV3Status")).to_contain_text(f"{label} V3 stats unavailable")
        expect(el("svV3Totals")).to_be_hidden()
        del override[file]

    page.set_viewport_size({"width": 1440, "height": 900})
    page.goto(URL + "analytics.html#v3-base")
    base_tab()
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.set_viewport_size({"width": 375, "height": 812})
    page.reload()
    base_tab()
    expect(el("svV3History")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.locator(".nav-toggle").click()
    page.locator("nav.sidebar details.nav-v3-group > summary").click()
    expect(page.locator("nav.sidebar a[href='v3-soneium.html']")).to_be_visible()
    expect(page.locator("nav.sidebar a[href='v3-astar.html']")).to_be_visible()
    expect(page.locator("nav.sidebar a[href='v3-polkadot.html']")).to_be_visible()
    expect(page.locator("nav.sidebar a[href='portal.html']")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    assert not errors, errors
    browser.close()
    print("PASS: desktop/mobile, tab history, request race, chain validation, snapshot data, fees and links")
