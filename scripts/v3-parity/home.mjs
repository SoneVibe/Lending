// Reuses the Chrome pipe, SRI-checked CDN asset and pinned reads from pages.mjs.
import assert from "node:assert/strict";
import path from "node:path";

export async function checkHome({open, sleep, shots, chain, repin}) {
  const wait = async (page, condition, timeout = 30000) => {
    const start = Date.now();
    do {
      if (await page.run(`return !!(${condition})`).catch(() => false)) return;
      await sleep(200);
    } while (Date.now() - start < timeout);
    throw Error(`${condition}: ${page.errors.join(", ")} · ${await page.run("return document.body.innerText.slice(0,750)")}`);
  };
  const layout = async (page, label) => {
    assert.equal(await page.run("return document.documentElement.scrollWidth - innerWidth"), 0, label);
    assert.deepEqual(page.errors, []);
  };
  const shot = async (page, name, size) => {
    if (shots) await page.shot(path.join(shots, `${name}-${size[0]}.png`));
  };
  for (const size of [[1440,900],[375,812]]) {
    let previewQuery = "";
    const page = await open("index.html", size);
    const run = expr => page.run(`const $ = id => document.getElementById(id); ${expr}`);
    try {
      await wait(page, "document.querySelector('#networks details')");
      try {
        await wait(page, "/Best full quote/.test(document.querySelector('#quote').innerText)", 100000);
      } catch (error) {
        await run(`$("refresh").click()`);
        await wait(page, "/Best full quote/.test(document.querySelector('#quote').innerText)", 100000);
      }
      console.log(size[0], await run(`return [$("coverage").innerText,$("quote").innerText,$("estimate").innerText]`));
      await shot(page, "home", size);
      await layout(page,"Home");
      assert.equal(await run(`return document.querySelectorAll('main a[href^="swap.html"],main a[href^="pools.html"]').length`),0);
      assert.equal(await run(`return $("network").options.length`),5);
      if (size[0] < 600) {
        await run(`$("menu").click()`);
        assert(await run(`return $("nav").getBoundingClientRect().height > 0`));
        await run(`$("menu").click()`);
      }
      const preview = await run(`return $("continue").getAttribute("href")`);
      assert.match(preview,/^v3\.html\?tab=swap&in=.*&out=.*&amount=/);
      previewQuery = preview.slice(preview.indexOf("?"));
      await run(`$("flip").click();$("pay").value="0";$("pay").dispatchEvent(new Event("input"));`);
      assert.equal(await run(`return $("receive").textContent`),"—");
      for (const mode of ["earn","build"]) {
        await run(`document.querySelector('[data-mode="${mode}"]').click();$("pulse").scrollIntoView({block:"center"})`);
        await layout(page,mode);
        await shot(page, mode, size);
      }
      for (let i = 0; i < 5; i++) {
        assert(await run(`const n=$("network");n.selectedIndex=${i};n.dispatchEvent(new Event("change"));return $("build").innerText.includes("Factory")`));
        await layout(page,`chain ${i}`);
      }
      await run(`$("marketChain").value="bnb";$("marketChain").dispatchEvent(new Event("change"));$("markets").scrollIntoView()`);
      await shot(page, "markets", size);
      for (const filter of ["volume","stable","new","assets","tvl"]) {
        await run(`document.querySelector('[data-sort="${filter}"]').click()`);
        await layout(page,filter);
      }
      await run(`$("proof").open=true;document.querySelector("#networks details").open=true;$("range").value="0.1";$("range").dispatchEvent(new Event("change"));`);
      await layout(page,"open panels");
      assert(await run(`return $("estimate").innerText.includes("APR")`));
      if (size[0] === 1440) {
        await run(`$("marketList").querySelector("[data-depth]").click();$("scan").click()`);
        await wait(page, "!document.querySelector('#scan').disabled", 330000);
        console.log("Radar", await run(`return [$("depth").innerText,$("gap").innerText]`));
        await shot(page, "radar", size);
        assert(await run(`return $("depth").querySelectorAll("tbody tr").length===4`));
      }
      await layout(page,"final");
    } finally { await page.close(); }
    if (size[0] === 1440) {
      await repin();
      const expectedAmount = new URLSearchParams(previewQuery).get("amount");
      let last;
      for (let attempt = 0; attempt < 2; attempt++) {
        const trade = await open("v3.html", size, previewQuery);
        try {
          await wait(trade, "/verified/.test(document.getElementById('statVerified')?.innerText || '')", 120000);
          await wait(trade, `document.querySelector('#amountIn')?.value === ${JSON.stringify(expectedAmount)}`, 60000);
          assert.equal(await trade.run("return document.querySelector('#amountIn').value"), expectedAmount);
          await layout(trade, "V3");
          last = null;
          break;
        } catch (error) {
          last = error;
        } finally {
          await trade.close().catch(() => {});
        }
      }
      if (last) throw last;
    }
    await repin();
    const positions = await open("v3.html", size, "?tab=positions");
    try {
      await wait(positions, "document.querySelector('#panelPositions') && !document.querySelector('#panelPositions').hidden && document.querySelector('#lpTokenId')");
      await positions.run(`document.querySelector('#lpTokenId').value='0';document.querySelector('#lpPerformance form').requestSubmit()`);
      assert.equal(await positions.run("return document.querySelector('#lpPerformanceStatus').textContent"), "Enter a positive position token ID.");
      await positions.run(`document.querySelector('#lpPerformance').scrollIntoView({block:"center"})`);
      await layout(positions, "positions");
      await shot(positions, "positions", size);
    } finally { await positions.close(); }
    for (const file of ["swap.html","pools.html"]) {
      const legacy = await open(file,size);
      try {
        await wait(legacy, "document.querySelector('h1')?.innerText.includes('Legacy V2')");
        await legacy.settle(6000);
        await layout(legacy,file);
      } finally { await legacy.close(); }
    }
  }
  console.log("Home, V3 handoff and Legacy V2 passed. BNB block:", chain.pinnedBlock || chain.pinned);
}
