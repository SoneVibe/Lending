// Shared SoneVibe navigation:
//  1. App pages: sidebar DEX V3 network group, mobile drawer (≤900px), and "More" state.
//  2. Landing / Docs / Portal: desktop DEX V3 dropdown and the mobile menu.
(function () {
  const V3_NETWORKS = [
    ['v3.html', 'BNB Chain'],
    ['v3-base.html', 'Base'],
    ['v3-soneium.html', 'Soneium'],
    ['v3-astar.html', 'Astar'],
    ['v3-polkadot.html', 'Polkadot Hub'],
    ['v3-ethereum.html', 'Ethereum'],
  ];
  const MENU_BEFORE = [
    ['index.html', 'Home'],
    ['v3.html?tab=swap', 'Swap'],
    ['v3.html?tab=pools', 'Pools'],
  ];
  const MENU_AFTER = [
    ['bridge.html', 'Bridge'],
    ['portal.html', 'Portal'],
    ['analytics.html', 'Analytics'],
    ['docs.html', 'Docs'],
    ['token.html', 'SONEVIBE'],
    ['swap.html', 'Legacy V2 swap'],
    ['pools.html', 'Legacy V2 pools'],
  ];
  const DISCLOSURE = 'details.nav-dropdown[open], details.nav-v3-group[open], details.site-menu-v3[open]';
  const here = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
  const onV3 = V3_NETWORKS.some(([href]) => href.toLowerCase() === here);
  let disclosureTookEscape = false;

  function linkHtml(href, label) {
    const current = href.toLowerCase() === here;
    return '<a href="' + href + '"' + (current ? ' class="active" aria-current="page"' : '') + '>' + label + '</a>';
  }

  function markNetworkLink(link, href, label) {
    link.classList.add('nav-link');
    link.href = href;
    link.textContent = label;
    link.removeAttribute('title');
    link.removeAttribute('aria-label');
    const current = href.toLowerCase() === here;
    link.classList.toggle('active', current);
    if (current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  function initSidebar() {
    const sidebar = document.querySelector('nav.sidebar');
    if (!sidebar) return;

    const stray = V3_NETWORKS
      .map(([href]) => sidebar.querySelector(':scope > a[href="' + href + '"]'))
      .filter(Boolean);
    let group = sidebar.querySelector('details.nav-v3-group');
    if (!group) {
      const anchor = stray[0] || sidebar.querySelector('a.nav-link[href="v3.html"]');
      if (!anchor) return;
      group = document.createElement('details');
      group.className = 'nav-v3-group';
      const summary = document.createElement('summary');
      summary.textContent = 'DEX V3';
      group.appendChild(summary);
      anchor.before(group);
    }

    let summary = group.querySelector(':scope > summary');
    if (!summary) {
      summary = document.createElement('summary');
      group.prepend(summary);
    }
    summary.textContent = 'DEX V3';
    summary.classList.toggle('active', onV3);
    if (onV3) group.open = true;

    V3_NETWORKS.forEach(([href, label]) => {
      const link = group.querySelector(':scope > a[href="' + href + '"]')
        || sidebar.querySelector('a[href="' + href + '"]')
        || document.createElement('a');
      markNetworkLink(link, href, label);
      group.appendChild(link);
    });

    let portal = sidebar.querySelector('a[href="portal.html"]');
    if (!portal) {
      portal = document.createElement('a');
      portal.className = 'nav-link';
      portal.href = 'portal.html';
      portal.textContent = 'Portal';
      group.after(portal);
    } else if (group.contains(portal)) {
      group.after(portal);
    }

    let bridge = sidebar.querySelector('a[href="bridge.html"]');
    if (!bridge) {
      bridge = document.createElement('a');
      bridge.className = 'nav-link';
      bridge.href = 'bridge.html';
      bridge.textContent = 'Bridge';
      portal.before(bridge);
    } else if (group.contains(bridge)) {
      portal.before(bridge);
    }
    const onBridge = here === 'bridge.html';
    bridge.classList.toggle('active', onBridge);
    if (onBridge) bridge.setAttribute('aria-current', 'page');
    else bridge.removeAttribute('aria-current');

    let docsLink = sidebar.querySelector('a[href="docs.html"]');
    let tokenLink = sidebar.querySelector('a[href="token.html"]');
    if (!tokenLink) {
      tokenLink = document.createElement('a');
      tokenLink.className = 'nav-link';
      tokenLink.href = 'token.html';
      tokenLink.textContent = 'SONEVIBE';
      if (docsLink) docsLink.after(tokenLink);
      else {
        const moreNav = sidebar.querySelector('details.nav-more');
        if (moreNav) moreNav.before(tokenLink);
        else sidebar.appendChild(tokenLink);
      }
    } else if (docsLink) {
      docsLink.after(tokenLink);
    }
    const onToken = here === 'token.html';
    tokenLink.classList.toggle('active', onToken);
    if (onToken) tokenLink.setAttribute('aria-current', 'page');
    else tokenLink.removeAttribute('aria-current');

    const more = sidebar.querySelector('details.nav-more');
    if (more && more.querySelector('.nav-link.active')) more.open = true;

    // SonevibeAI.html ships its own drawer (#mobileMenuBtn).
    if (document.getElementById('mobileMenuBtn')) return;

    if (!sidebar.id) sidebar.id = 'appSidebar';
    const main = document.querySelector('.main-content');
    if (!main) return;

    const bar = document.createElement('div');
    bar.className = 'mobile-bar';
    bar.innerHTML =
      '<a class="mobile-bar-brand" href="index.html" aria-label="SoneVibe home"><img src="icons/vibe.svg" alt="" width="28" height="28"> SoneVibe</a>' +
      '<button type="button" class="nav-toggle" aria-label="Open menu" aria-expanded="false" aria-controls="' + sidebar.id + '">' +
      '<span></span><span></span><span></span></button>';
    main.insertBefore(bar, main.firstChild);

    const backdrop = document.createElement('div');
    backdrop.className = 'nav-backdrop';
    backdrop.hidden = true;
    document.body.appendChild(backdrop);

    const toggle = bar.querySelector('.nav-toggle');
    const mq = window.matchMedia('(max-width: 900px)');

    function setOpen(open) {
      sidebar.classList.toggle('is-open', open);
      document.body.classList.toggle('nav-open', open);
      backdrop.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      if (open) {
        const first = sidebar.querySelector('.nav-link, summary');
        if (first) requestAnimationFrame(() => first.focus());
      }
    }

    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      setOpen(!sidebar.classList.contains('is-open'));
    });
    backdrop.addEventListener('click', () => setOpen(false));
    sidebar.addEventListener('click', (e) => { if (e.target.closest('a') && mq.matches) setOpen(false); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && sidebar.classList.contains('is-open') && !disclosureTookEscape) {
        setOpen(false);
        toggle.focus();
      }
    });
    mq.addEventListener('change', (e) => { if (!e.matches) setOpen(false); });
  }

  function initTopMenu() {
    const pairs = [['.lp-nav', '.lp-links'], ['.dc-nav', '.dc-links'], ['.pt-nav', '.pt-links']];
    const found = pairs.map(([n, l]) => [document.querySelector(n), document.querySelector(l)]).find(([n, l]) => n && l);
    if (!found) return;
    const [nav, links] = found;
    const wrap = links.parentElement;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'site-menu-btn';
    btn.setAttribute('aria-label', 'Open menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'siteMenu');
    btn.innerHTML = '<span></span><span></span><span></span>';
    wrap.appendChild(btn);

    const panel = document.createElement('div');
    panel.id = 'siteMenu';
    panel.className = 'site-menu';
    panel.hidden = true;
    panel.innerHTML =
      '<div class="site-menu-grid">' + MENU_BEFORE.map(([href, label]) => linkHtml(href, label)).join('') + '</div>' +
      '<details class="site-menu-v3"' + (onV3 ? ' open' : '') + '>' +
        '<summary' + (onV3 ? ' class="active"' : '') + '>DEX V3</summary>' +
        '<div class="site-menu-grid">' + V3_NETWORKS.map(([href, label]) => linkHtml(href, label)).join('') + '</div>' +
      '</details>' +
      '<div class="site-menu-grid">' + MENU_AFTER.map(([href, label]) => linkHtml(href, label)).join('') + '</div>' +
      '<a class="site-menu-cta" href="v3.html">Launch App</a>';
    nav.appendChild(panel);

    function setOpen(open) {
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      if (open) requestAnimationFrame(() => { const a = panel.querySelector('a, summary'); if (a) a.focus(); });
    }
    function sync() {
      const collapsed = getComputedStyle(links).display === 'none';
      btn.hidden = !collapsed;
      if (!collapsed) setOpen(false);
      if (collapsed) links.querySelectorAll('details.nav-dropdown[open]').forEach((el) => { el.open = false; });
    }

    btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(panel.hidden); });
    panel.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
    document.addEventListener('click', (e) => { if (!panel.hidden && !nav.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.hidden && !disclosureTookEscape) { setOpen(false); btn.focus(); }
    });
    window.addEventListener('resize', sync);
    sync();
  }

  function initTopDropdowns() {
    document.querySelectorAll('.lp-links, .dc-links, .pt-links').forEach((bar) => {
      const flat = V3_NETWORKS
        .map(([href]) => bar.querySelector(':scope > a[href="' + href + '"]'))
        .filter(Boolean);
      let dropdown = bar.querySelector(':scope > details.nav-dropdown');
      if (!dropdown && !flat.length) return;
      if (!dropdown) {
        dropdown = document.createElement('details');
        dropdown.className = 'nav-dropdown';
        const summary = document.createElement('summary');
        summary.textContent = 'DEX V3';
        const panel = document.createElement('div');
        panel.className = 'nav-dropdown-panel';
        dropdown.append(summary, panel);
        flat[0].before(dropdown);
      }
      let summary = dropdown.querySelector(':scope > summary');
      if (!summary) {
        summary = document.createElement('summary');
        summary.textContent = 'DEX V3';
        dropdown.prepend(summary);
      }
      summary.textContent = 'DEX V3';
      summary.classList.toggle('active', onV3);
      let panel = dropdown.querySelector(':scope > .nav-dropdown-panel');
      if (!panel) {
        panel = document.createElement('div');
        panel.className = 'nav-dropdown-panel';
        dropdown.appendChild(panel);
      }
      V3_NETWORKS.forEach(([href, label]) => {
        const link = panel.querySelector(':scope > a[href="' + href + '"]')
          || bar.querySelector('a[href="' + href + '"]')
          || document.createElement('a');
        link.href = href;
        link.textContent = label;
        link.removeAttribute('title');
        link.removeAttribute('aria-label');
        const current = href.toLowerCase() === here;
        link.classList.toggle('active', current);
        if (current) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
        panel.appendChild(link);
      });
    });
    document.querySelectorAll('.lp-links, .dc-links, .pt-links, #nav').forEach((bar) => {
      if (bar.querySelector('a[href="bridge.html"]')) return;
      const portal = bar.querySelector(':scope > a[href="portal.html"]');
      if (!portal) return;
      const link = document.createElement('a');
      link.href = 'bridge.html';
      link.textContent = 'Bridge';
      if (here === 'bridge.html') {
        link.classList.add('on');
        link.setAttribute('aria-current', 'page');
      }
      portal.before(link);
    });
    document.querySelectorAll('.lp-links, .dc-links, .pt-links, #nav').forEach((bar) => {
      if (bar.querySelector('a[href="token.html"]')) return;
      const docs = bar.querySelector(':scope > a[href="docs.html"]');
      const link = document.createElement('a');
      link.href = 'token.html';
      link.textContent = 'SONEVIBE';
      if (here === 'token.html') {
        link.classList.add('on');
        link.setAttribute('aria-current', 'page');
      }
      if (docs) docs.after(link);
      else bar.appendChild(link);
    });
  }

  function installDismiss() {
    document.addEventListener('click', (e) => {
      const summary = e.target.closest('details.nav-dropdown > summary, details.nav-v3-group > summary, details.site-menu-v3 > summary');
      document.querySelectorAll(DISCLOSURE).forEach((el) => {
        if (summary && el === summary.parentElement) return;
        if (!el.contains(e.target)) el.open = false;
      });
    });
    document.addEventListener('keydown', (e) => {
      disclosureTookEscape = false;
      if (e.key !== 'Escape') return;
      const open = document.querySelector(DISCLOSURE);
      if (!open) return;
      open.open = false;
      const summary = open.querySelector('summary');
      if (summary) summary.focus();
      disclosureTookEscape = true;
    }, true);
  }

  initSidebar();
  initTopMenu();
  initTopDropdowns();
  installDismiss();
})();
