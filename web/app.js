/* Wizard Search: private web + image search with an AI overview. Opens in Wizard's link sheet. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BASE = location.pathname.replace(/[^/]*$/, '');
  const api = (p, q) => fetch(`${BASE}api/${p}?q=${encodeURIComponent(q)}`, { credentials: 'same-origin' }).then(r => r.ok ? r.json() : r.json().then(j => Promise.reject(new Error(j.error || r.status))));
  const S = { q: '', tab: 'all', images: null, web: null, ov: null, seq: 0 };
  // Search owns its result viewer; shared Back owns the exit boundary.
  const shellViewer = () => null;
  const setupText = 'Setup required — configure this capability using the setup instructions above.';
  // Fast open (issue #42, on for everyone): Search paints the last-known provider state at once, keeps its shell in a
  // scoped worker (sw.js) and refreshes everything a moment later.
  const SEARCH_VERSION = '0.3.23';
  const LAST = 'wizard-search:last';
  const lastSeen = (() => { try { return JSON.parse(window.localStorage.getItem(LAST) || 'null'); } catch (_) { return null; } })();
  const remember = (k, v) => { if (!v) return; try { const o = JSON.parse(window.localStorage.getItem(LAST) || 'null') || {}; o[k] = v; window.localStorage.setItem(LAST, JSON.stringify(o)); } catch (_) {} };
  function paintConfig(d) {
    S.config = d;
    const missing = Object.entries(d.capabilities).filter(([, enabled]) => !enabled).map(([name]) => name);
    $('#setup-status').textContent = d.state === 'setup_required' ? 'Setup required: connect a search provider.' : missing.length ? `Optional setup: ${missing.join(', ')} unavailable.` : 'Search providers configured.';
    // Optional extras (e.g. AI overview) stay quiet: only a box with no search provider at all shows setup.
    $('#setup').hidden = d.state !== 'setup_required';
    $('#ov').hidden = !d.capabilities.overview && !$('#ov .ov-on'); // the Turn on card (#93) stays until paintAi decides
    if (!window.WizardApp) { $('#setup').hidden = false; $('#setup-status').textContent = 'Wizard shared client missing. Configure /wizard-os-home/core/app-client.js at the gateway.'; }
    document.documentElement.setAttribute('data-config-known', '');
  }
  if (lastSeen?.config?.capabilities) paintConfig(lastSeen.config);
  const configReady = fetch(`${BASE}api/config`).then(r => { if (!r.ok) throw new Error('config'); return r.json(); }).then(d => {
    paintConfig(d); remember('config', d);
    return d;
  }).catch(() => {
    if (S.config) return null; // offline or a slow tailnet: keep the last-known screen, results say what failed
    $('#setup-status').textContent = 'Configuration check failed. Reload to retry.';
    $('#setup').hidden = false; document.documentElement.setAttribute('data-config-known', '');
    return null;
  });
  // Bottom search bar (issue #51, on for everyone): on a phone the field sits at the bottom and rides above the
  // on-screen keyboard: --kb is how much of the layout viewport the keyboard covers (0 where the page itself resizes).
  { const hint = $('#type-where'); if (hint && window.matchMedia?.('(max-width:820px)').matches) hint.textContent = 'below'; }
  const vv = window.visualViewport;
  if (vv) {
    const kb = () => document.documentElement.style.setProperty('--kb', `${Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))}px`);
    vv.addEventListener('resize', kb); vv.addEventListener('scroll', kb);
  }
  // A search waits for the provider check only when there is no last-known answer to go on.
  const configKnown = S.config ? Promise.resolve(S.config) : configReady;
  // A sandboxed (opaque-origin) frame throws on serviceWorker and caches: no worker there, plain page as before.
  const sw = (() => { try { return window.navigator?.serviceWorker || null; } catch (_) { return null; } })();
  if (sw) window.addEventListener('load', () => sw.register(`${BASE}sw.js?v=${SEARCH_VERSION}`, { scope: BASE, updateViaCache: 'none' }).catch(() => {}));

  // Optional AI overviews: only offered when the Tinfoil app is on this box. Turning on asks Tinfoil (sibling app,
  // same origin, owner's page) for a Search-only token and hands it to Search's server; Turn off revokes it.
  const TINFOIL = new URL('../wizard-tinfoil/', location.href).pathname;
  const post = (url, body) => fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Wizard-Request': '1' }, body: JSON.stringify(body) })
    .then(r => r.json().catch(() => ({})).then(j => r.ok ? j : Promise.reject(Object.assign(new Error(j.error || r.status), { status: r.status }))));
  async function turnOn() {
    const g = await post(`${TINFOIL}api/app-tokens`, { app: 'wizard-search' });
    const p = paintAi(await post(`${BASE}api/overview-provider`, { provider: 'tinfoil', token: g.token, models: g.models, recommended: g.recommended }));
    remember('ai', p); return p;
  }
  // Turn on card (#93): with overviews off and Tinfoil connected, the overview slot of a results page offers a one-tap
  // Turn on (also in the link sheet, which never shows the start screen's AI overviews section). Not now: this device.
  const CARD_LATER = 'wizard-search:ov-card-later';
  const OWN_AI = `${BASE}#ai`;
  const cardLater = () => { try { return window.localStorage.getItem(CARD_LATER) === '1'; } catch (_) { return false; } };
  const offerOn = () => !!S.config && !S.config.capabilities.overview && S.config.state !== 'setup_required'
    && S.ai?.mode === 'off' && !!S.ai.tinfoil?.connected && !cardLater();
  // A connected Tinfoil too old to hand out app tokens (no `apps` in its status): say it needs an update, no Turn on.
  const tinfoilOld = t => !!t?.connected && t.appTokens === false;
  const NEEDS_UPDATE = 'Tinfoil needs an update before AI overviews can turn on. Update Tinfoil in the App Store, then come back.';
  let cardKind = ''; // which card is up: on | old | own (refused here, links to Search's own page)
  const wantCard = () => tinfoilOld(S.ai?.tinfoil) ? 'old' : 'on';
  function paintCard(refused) {
    $('#ov').hidden = false; cardKind = refused ? 'own' : wantCard();
    $('#ov').innerHTML = `<div class="ov-on" role="group" aria-label="AI overview">${refused
      ? `<span class="ov-on-t">Turn on AI overviews on Search's own page.</span><a class="ai-btn" data-ovon="own" href="${esc(OWN_AI)}" target="_blank" rel="noopener">Open Search ↗</a>`
      : cardKind === 'old' ? `<span class="ov-on-t">${esc(NEEDS_UPDATE)}</span><button type="button" class="ov-on-later" data-ovon="later">Not now</button>`
      : '<span class="ov-on-t"><i>✦</i> AI overview is off</span><button type="button" class="ai-btn" data-ovon="on">Turn on</button><button type="button" class="ov-on-later" data-ovon="later">Not now</button>'}</div>`;
  }
  function ovOff() { // the overview slot while overviews are off: the card, or nothing
    // A card painted from the last-known state is repainted when Tinfoil turned out older (or newer) than that.
    if (offerOn()) { if (!$('#ov .ov-on') || (cardKind !== 'own' && cardKind !== wantCard())) paintCard(); $('#ov').hidden = false; }
    else { $('#ov').hidden = true; if ($('#ov .ov-on')) $('#ov').innerHTML = ''; }
  }
  function ovNow() { // overviews just came on: the current query's overview streams in
    S.ov = null;
    if (S.q && S.tab === 'all') { $('#ov').hidden = false; $('#ov').innerHTML = shimmer(); streamOv(S.seq, S.q); }
    else $('#ov').innerHTML = '';
  }
  // The trusted-page check refused (or blocked) the token request, e.g. inside the link sheet: Search's own page opens
  // at its AI overviews section (the shell routes the link), and the card keeps that link.
  const refusedHere = e => e?.status === 401 || e?.status === 403 || e instanceof TypeError;
  function openOwn() { paintCard(true); $('#ov [data-ovon="own"]').click(); }
  $('#ov').addEventListener('click', async e => {
    const b = e.target.closest?.('[data-ovon]'); if (!b || b.dataset.ovon === 'own') return;
    if (b.dataset.ovon === 'later') { try { window.localStorage.setItem(CARD_LATER, '1'); } catch (_) {} ovOff(); return; }
    b.disabled = true;
    try { await turnOn(); }
    catch (err) {
      if (refusedHere(err) && window.parent !== window) return openOwn();
      paintCard();
      $('#ov .ov-on-t').textContent = 'Could not turn on AI overviews. Check the Tinfoil app and try again.';
    }
  });
  function paintAi(p) {
    S.ai = p;
    const on = p.mode !== 'off', t = p.tinfoil || {};
    $('#ai').hidden = !(on || t.installed);
    $('#ai-btn').hidden = !on && (!t.connected || tinfoilOld(t));
    $('#ai-btn').textContent = on ? 'Turn off' : 'Turn on';
    $('#ai-btn').setAttribute('aria-pressed', String(on));
    $('#ai-sub').textContent = on ? `On · private answers from Tinfoil (${p.model}).`
      : tinfoilOld(t) ? NEEDS_UPDATE
      : t.connected ? 'A short private answer above your results, from Tinfoil. Uses your Tinfoil credit.' : 'Connect Tinfoil in the Tinfoil app first, then turn this on here.';
    if (S.config) {
      const was = S.config.capabilities.overview;
      S.config.capabilities.overview = on && S.config.state !== 'setup_required';
      if (!S.config.capabilities.overview) ovOff(); else if (!was) ovNow(); else $('#ov').hidden = false;
    }
    return p;
  }
  if (lastSeen?.ai && S.config) paintAi(lastSeen.ai);
  const aiReady = configReady.then(() => fetch(`${BASE}api/overview-provider`).then(r => r.json())).then(p => { paintAi(p); remember('ai', p); }).catch(() => {});
  // Search's own page at its AI overviews section (#93: where the Turn on card sends a refused request).
  if (location.hash === '#ai') aiReady.then(() => {
    const s = $('#ai'); if (s.hidden || S.q) return;
    s.classList.add('ai-here'); s.scrollIntoView({ block: 'center' }); $('#ai-btn').focus({ preventScroll: true });
  });
  $('#ai-btn').addEventListener('click', async () => {
    const b = $('#ai-btn'), on = b.getAttribute('aria-pressed') === 'true'; b.disabled = true;
    try {
      if (on) {
        remember('ai', paintAi(await post(`${BASE}api/overview-provider`, { provider: 'off' })));
        post(`${TINFOIL}api/app-tokens/remove`, { app: 'wizard-search' }).catch(() => {});
      } else {
        await turnOn();
      }
    } catch (e) { $('#ai-sub').textContent = 'Could not change AI overviews. Check the Tinfoil app and try again.'; }
    finally { b.disabled = false; }
  });

  function setUrl() {
    const u = new URL(location.href); u.searchParams.set('q', S.q);
    if (S.tab === 'images') u.searchParams.set('tab', 'images'); else u.searchParams.delete('tab');
    history.replaceState(null, '', u);
    document.title = S.q ? `${S.q} · ${S.tab === 'images' ? 'Images' : 'Search'}` : 'Search';
  }
  function tab(t, load = true) {
    S.tab = t;
    document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.t === t)));
    $('#empty').hidden = !!S.q; $('#all').hidden = !S.q || t !== 'all'; $('#images').hidden = !S.q || t !== 'images';
    if (S.q) { setUrl(); if (load) ensure(); }
    window.scrollTo(0, 0);
  }
  async function run(q, t) {
    await configKnown;
    q = String(q || '').trim(); if (!q) return;
    S.q = q; S.images = S.web = S.ov = null; S.seq++;
    $('#q').value = q; $('#clear').hidden = false; $('#q').blur();
    if (S.config?.capabilities.overview) { $('#ov').hidden = false; $('#ov').innerHTML = shimmer(); } else ovOff(); $('#web').innerHTML = ''; $('#strip').innerHTML = ''; $('#grid').innerHTML = '<p class="note">Finding images…</p>';
    tab(t || S.tab);
  }
  function ensure() {
    const seq = S.seq, q = S.q;
    if (!S.images) { S.images = 'loading'; api('images', q).then(d => { if (seq === S.seq) { S.images = d; paintImages(); } }).catch(e => { if (seq === S.seq) { S.images = { images: [], error: e.message }; paintImages(); } }); }
    if (S.tab !== 'all') return;
    if (!S.web) { S.web = 'loading'; api('web', q).then(d => { if (seq === S.seq) { S.web = d; paintWeb(); } }).catch(e => { if (seq === S.seq) { S.web = { results: [], error: e.message }; paintWeb(); } }); }
    if (!S.ov) streamOv(seq, q);
  }
  // The overview streams: sources land first (~1-2 s), then the answer types in token by token.
  function streamOv(seq, q) {
    if (!S.config?.capabilities.overview) { S.ov = {answer: '', error: 'setup_required'}; return; }
    S.ov = { answer: '', sources: [], streaming: true };
    let es;
    const fail = err => { if (seq !== S.seq) return; S.ov = { ...S.ov, streaming: false, error: S.ov.answer ? '' : err }; paintOv(); };
    try { es = new EventSource(`${BASE}api/overview-stream?q=${encodeURIComponent(q)}`); } catch (e) { return fail('stream'); }
    S.es && S.es.close(); S.es = es;
    let raf = 0; const paintSoon = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (seq === S.seq) paintOv(); }); };
    es.addEventListener('sources', ev => { if (seq !== S.seq) return es.close(); S.ov.sources = JSON.parse(ev.data).sources || []; });
    es.addEventListener('delta', ev => { if (seq !== S.seq) return es.close(); S.ov.answer += JSON.parse(ev.data).t || ''; paintSoon(); });
    es.addEventListener('done', ev => {
      es.close(); if (seq !== S.seq) return; const d = JSON.parse(ev.data || '{}');
      S.ov = { ...S.ov, streaming: false, model: d.model || S.ov.model, answer: d.answer || S.ov.answer, error: d.error || '' }; paintOv();
    });
    es.onerror = () => { es.close(); fail('stream'); };
  }
  const shimmer = () => '<h3><i>✦</i> AI overview</h3><div class="shimmer"></div><div class="shimmer"></div><div class="shimmer s"></div>';
  function paintOv() {
    const d = S.ov, el = $('#ov');
    if (!d || d === 'loading' || (d.streaming && !d.answer)) { el.innerHTML = shimmer(); return; }
    if (!S.config?.capabilities.overview) return ovOff();
    el.hidden = false;
    // Never vanish after the shimmer (#58): a query the model can't make sense of gets one plain line.
    if (!d.answer) { el.innerHTML = `<h3><i>✦</i> AI overview</h3><p class="dim">${d.error === 'setup_required' ? setupText : d.error === 'no results' ? 'No sources found for an overview.' : d.error === 'no answer' ? 'No overview for this search.' : 'Overview unavailable right now.'}</p>`; return; }
    const src = Object.fromEntries((d.sources || []).map(s => [s.n, s]));
    const body = d.answer.replace(/【(\d+)[^】]*】/g, '[$1]').split(/\n{2,}/).map(par => `<p>${esc(par).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\[(\d+)\]/g, (m, n) => src[n] ? `<a class="cite" href="${esc(src[n].url)}" target="_blank" rel="noopener noreferrer" title="${esc(src[n].title)}">${n}</a>` : '')}</p>`).join('');
    const used = new Set([...d.answer.matchAll(/\[(\d+)\]/g)].map(m => +m[1]));
    const chips = (d.sources || []).filter(s => used.has(s.n)).map(s => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer"><b>${s.n}</b>${esc(s.host)}</a>`).join('');
    el.innerHTML = `<h3><i>✦</i> AI overview</h3>${body}${d.streaming ? '<span class="caret"></span>' : ''}${chips && !d.streaming ? `<div class="srcs">${chips}</div>` : ''}${d.streaming ? '' : `<div class="meta">${chips ? '' : 'From the model, not the sources · '}Private model · ${esc(d.model || '')}</div>`}`;
  }
  function paintWeb() {
    const d = S.web, el = $('#web');
    if (!d || d === 'loading') return;
    if (!d.results.length) { el.innerHTML = `<li class="note">${d.error === 'setup_required' ? setupText : d.error ? 'Web provider unavailable or returned no results. Check provider health and retry.' : 'No web results.'}</li>`; return; }
    el.innerHTML = d.results.map(r => `<li><div class="host"><img src="https://icons.duckduckgo.com/ip3/${esc(r.host)}.ico" alt="" loading="lazy" onerror="this.style.visibility='hidden'">${esc(r.host)}</div><a class="t" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a><p class="s">${esc(r.snippet)}</p></li>`).join('');
  }
  function paintImages() {
    const d = S.images; if (!d || d === 'loading') return;
    const list = d.images || [];
    $('#grid').innerHTML = list.length ? list.map((im, i) => {
      const ar = im.w && im.h ? ` style="aspect-ratio:${im.w}/${im.h}"` : '';
      return `<button class="tile" data-i="${i}"><span class="im"${ar}><img src="${BASE}thumb/${im.id}.jpg" alt="${esc(im.title)}" loading="lazy" referrerpolicy="no-referrer"></span><span class="cap"><b>${esc(im.host)}</b> · ${esc(im.title)}</span></button>`;
    }).join('') : `<p class="note">${d.error === 'setup_required' ? setupText : d.error ? 'Image provider unavailable or returned no results. Check provider health and retry.' : 'No images found.'}</p>`;
    $('#strip').innerHTML = list.length ? list.slice(0, 8).map((im, i) => `<button data-i="${i}"><img src="${BASE}thumb/${im.id}.jpg" alt="${esc(im.title)}" loading="lazy"></button>`).join('') + '<button class="more" data-more>More images →</button>' : '';
  }
  function view(i, withMenu) {
    const list = (S.images && S.images.images) || []; const im = list[i]; if (!im) return;
    // download: the same image as a named attachment, so Save on Android files it under the result's title.
    const items = list.map(x => ({ url: `${BASE}img/${x.id}.jpg`, download: `${BASE}img/${x.id}.jpg?dl=${encodeURIComponent(x.title || x.host || 'image')}`, name: x.title || x.host, kind: 'image', mime: '' }));
    const V = shellViewer();
    if (V && V.open(items, i)) { if (withMenu && V.menu) V.menu(); return; }
    const lb = $('#lb'); lb.hidden = false; lb.querySelector('img').src = items[i].url;
    lb.querySelector('b').textContent = im.title; const a = lb.querySelector('a'); a.href = im.page || im.full;
    $('#save-image').href = items[i].download;
  }

  $('#f').addEventListener('submit', e => { e.preventDefault(); run($('#q').value); });
  $('#q').addEventListener('input', () => { $('#clear').hidden = !$('#q').value; });
  $('#clear').addEventListener('click', () => { $('#q').value = ''; $('#clear').hidden = true; $('#q').focus(); });
  document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) tab(b.dataset.t); });
  document.addEventListener('click', e => {
    const more = e.target.closest('[data-more]'); if (more) return tab('images');
    const t = e.target.closest('[data-i]'); if (t) { e.preventDefault(); const V = shellViewer(); if (V && V.isOpen && V.isOpen()) return; view(+t.dataset.i); } // already open: the finger lifting off a long-press
    if (e.target.closest('[data-lb="close"]')) $('#lb').hidden = true;
  });
  // Long-press (Android) or right-click a result: open it with Save / Share, like holding an image in a browser.
  const holdOpen = t => { const V = shellViewer(); if (!V) return false; if (V.isOpen && V.isOpen()) { if (V.menu) V.menu(); } else view(+t.dataset.i, true); return true; };
  document.addEventListener('contextmenu', e => { const t = e.target.closest('[data-i]'); if (t && holdOpen(t)) e.preventDefault(); });
  let lp = null; // touch hold timer (WebViews don't always turn a hold into contextmenu); a scroll cancels it
  const lpStop = () => { if (lp) { clearTimeout(lp.t); lp = null; } };
  document.addEventListener('pointerdown', e => {
    const t = e.target.closest('[data-i]'); lpStop(); if (!t || e.pointerType === 'mouse' || !shellViewer()) return;
    lp = { x: e.clientX, y: e.clientY, t: setTimeout(() => { lp = null; holdOpen(t); }, 500) };
  }, { passive: true });
  document.addEventListener('pointermove', e => { if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) lpStop(); }, { passive: true });
  ['pointerup', 'pointercancel', 'scroll'].forEach(k => document.addEventListener(k, lpStop, { passive: true, capture: true }));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#lb').hidden) { e.stopPropagation(); $('#lb').hidden = true; } }, true);
  // Keyboard first (issue 100): `/` outside a text field jumps to the search box with its text selected, like most
  // search pages. In a field it types; ⌥/ (the shell's keys sheet), Ctrl+/ and ⌘/ are left alone.
  const typing = el => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''));
  document.addEventListener('keydown', e => {
    if (e.key !== '/' || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.defaultPrevented || typing(e.target) || !$('#lb').hidden) return;
    e.preventDefault(); const q = $('#q'); q.focus({ preventScroll: true }); q.select();
  });
  // Desktop (a mouse or trackpad): the caret waits in the box when Search opens or comes back to the front with no
  // search in progress. A phone (touch) never gets it: focusing would raise the keyboard over the page. Decided by the
  // pointer alone: WizardApp.hosted turns true only after the first focus would already have run.
  const deskFocus = () => !!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
  addEventListener('focus', () => setTimeout(() => {
    if (!S.q && deskFocus() && $('#lb').hidden && location.hash !== '#ai' && (!document.activeElement || document.activeElement === document.body)) $('#q').focus({ preventScroll: true });
  }, 0));

  if (!window.WizardApp) { $('#setup').hidden = false; $('#setup-status').textContent = 'Wizard shared client missing. Configure the gateway resource /wizard-os-home/core/app-client.js before opening Search.'; return; }
  WizardApp.ready({ name: 'Search', version: '0.3.23' });

  let mic = null; // search bar microphone (issue #29)
  // Back closes one layer per press: mic, image viewer, Images tab, then the search itself
  // (query and results, back to the empty start screen). Only then does the shell leave Search (issue #38).
  function clearSearch() {
    S.es?.close(); S.es = null; S.seq++; S.q = ''; S.images = S.web = S.ov = null;
    $('#q').value = ''; $('#clear').hidden = true; $('#lb').hidden = true;
    $('#ov').innerHTML = ''; $('#web').innerHTML = ''; $('#strip').innerHTML = ''; $('#grid').innerHTML = '';
    const u = new URL(location.href); u.searchParams.delete('q'); u.searchParams.delete('tab');
    history.replaceState(history.state, '', u); document.title = 'Search';
    tab('all', false);
  }
  WizardApp.back.register({
    canGoBack: () => !!mic?.busy() || !$('#lb').hidden || S.tab !== 'all' || !!S.q,
    back: () => { if (mic?.busy()) return mic.cancel(); if (!$('#lb').hidden) { $('#lb').hidden = true; return true; } if (S.tab !== 'all') { tab('all'); return true; } if (S.q) { clearSearch(); return true; } return false; }
  });
  const feedback = (message, link) => {
    const el = $('#voice-status'); el.hidden = !message; el.textContent = message;
    // One tap to Search inside Wizard (wizard-ux#2107): a link only the mic sets, to this Wizard's own shell.
    if (message && link?.href?.startsWith('/wizard-os-home/')) { const a = document.createElement('a'); a.href = link.href; a.target = '_top'; a.textContent = link.text; el.append(' ', a); }
  };
  mic = window.SearchMic?.register({ button: $('#mic'), feedback, run: q => run(q) }) || null;
  function voiceView(result) {
    S.es?.close(); S.seq++; S.q = result.q;
    // A voice query searches the frozen tab only. No additional inference or Chat call.
    S.web = result.web || null; S.images = result.images || null;
    S.ov = { answer: '', error: 'voice_query' };
    $('#q').value = S.q; $('#clear').hidden = false; $('#lb').hidden = true;
    $('#ov').innerHTML = '<p class="dim">Voice query · web results below.</p>';
    $('#web').innerHTML = ''; $('#strip').innerHTML = ''; $('#grid').innerHTML = '';
    tab(result.tab, false); paintWeb(); paintImages();
  }
  const voice = window.SearchVoiceInput?.register({
    state: () => ({ q: S.q, tab: S.tab, seq: S.seq, results: S.tab === 'images' ? S.images?.images : S.web?.results }),
    feedback, restore: voiceView,
    async search(q, target, authorize) {
      authorize();
      voiceView({ q, tab: target.tab });
      const seq = S.seq, kind = target.tab === 'images' ? 'images' : 'web';
      S[kind] = 'loading';
      if (kind === 'images') $('#grid').innerHTML = '<p class="note">Finding images…</p>';
      else $('#web').innerHTML = '<li class="note">Finding web results…</li>';
      let data;
      try {
        data = await api(kind, q);
        if (data.error) throw new Error(data.error);
      } catch (error) {
        if (seq === S.seq) {
          S[kind] = { results: [], images: [], error: error.message };
          if (kind === 'images') paintImages(); else paintWeb();
        }
        throw error;
      }
      const result = { q, tab: target.tab, [kind]: data };
      if (seq === S.seq) { S[kind] = data; if (kind === 'images') paintImages(); else paintWeb(); }
      return result;
    }
  });
  const p = new URLSearchParams(location.search);
  if (p.get('q')) {
    const q = p.get('q'), t = p.get('tab') === 'images' ? 'images' : 'all';
    if (voice) voice.restoreQuery(q).then(restored => { if (!restored) run(q, t); }).catch(() => feedback('Voice storage unavailable. Type a query to search; previous voice requests will not be replayed.'));
    else run(q, t);
  } else setTimeout(() => { if (deskFocus() && location.hash !== '#ai') $('#q').focus(); }, 50); // A phone: no focus, so no keyboard (issue 100: desktop gets it).
  window.WizardSearch = { run, tab, state: () => ({ q: S.q, tab: S.tab, images: S.images?.images?.length || 0, web: S.web?.results?.length || 0, overview: !!S.ov?.answer && !S.ov?.streaming, streaming: !!S.ov?.streaming }) };
})();
