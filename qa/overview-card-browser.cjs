/* Turn on card (issue #93): with Tinfoil connected and AI overviews off, a results page shows a compact
 * "AI overview is off · Turn on" card in the overview slot. One tap links Tinfoil (app token -> /api/overview-provider)
 * and the overview for the current query streams in. "Not now" hides it on this device (the AI overviews section on
 * the start screen keeps its Turn on). With Tinfoil not connected there is no card. When the token request is refused
 * (the trusted-page check), Search's own page opens at its AI overviews section instead of failing silently.
 * A connected Tinfoil too old to hand out app tokens (no `apps` in /api/connection, 404 on /api/app-tokens, the
 * live-transcription fork build of wizard-tinfoil#50) gets no Turn on: the card and the section say Tinfoil needs an update.
 * Runs the REAL server.py behind a small gateway with a fake Tinfoil app (connection, app tokens, /v1 models and a
 * streaming chat answer) and a fake SearXNG, in a phone (412), a wide desktop (1440) and a narrow desktop (900) window.
 * Screenshots go to $QA_EVIDENCE (default evidence/), named with $QA_PHASE.
 * Usage: WIZARD_UX_WEB=<ux>/web PLAYWRIGHT_MODULE=<path>/playwright node qa/overview-card-browser.cjs */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const repo = path.resolve(__dirname, '..'), ux = path.resolve(process.env.WIZARD_UX_WEB || '../wizard-ux/web');
const evidence = process.env.QA_EVIDENCE || path.join(repo, 'evidence');
fs.mkdirSync(evidence, { recursive: true });
const tag = process.env.QA_PHASE || 'run';
const data = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'search93-'));
const port = 20000 + Math.floor(Math.random() * 20000);
const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const body = req => new Promise(r => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => r(b)); });
// Fake Tinfoil app (wizard-tinfoil app/server.py): connection state, per-app tokens, the private /v1 gateway.
const T = { connected: true, refuse: false, old: false, tokens: new Set() };
async function tinfoil(req, res, p) {
  if (p === '/api/connection') return json(res, T.connected ? { status: 'connected', credentialStored: true, ...(T.old ? {} : { apps: [] }) } : { status: 'disconnected' });
  if (p === '/api/app-tokens' && req.method === 'POST') {
    await body(req);
    if (T.old) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    if (T.refuse || req.headers['x-wizard-request'] !== '1') return json(res, { error: 'Use the trusted connection page.' }, 403);
    if (!T.connected) return json(res, { error: 'Connect Tinfoil first.' }, 409);
    const token = 'tok-' + Math.random().toString(36).slice(2) + 'x'.repeat(30); T.tokens.add(token);
    return json(res, { app: 'wizard-search', token, models: ['gpt-oss-120b'], recommended: ['gpt-oss-120b'] });
  }
  if (p === '/api/app-tokens/remove') { await body(req); T.tokens.clear(); return json(res, {}); }
  const ok = T.tokens.has(String(req.headers.authorization || '').replace(/^Bearer /, ''));
  if (p === '/v1/models') return ok ? json(res, { data: [{ id: 'gpt-oss-120b' }] }) : json(res, { error: 'no' }, 401);
  if (p === '/v1/chat/completions') {
    await body(req); if (!ok) return json(res, { error: 'no' }, 401);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const t of ['Fixture overview: ', 'the Yoneda lemma ', 'embeds a category [1].']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  json(res, { error: 'not found' }, 404);
}
const fake = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/search') return json(res, { results: [1, 2, 3].map(i => ({ url: `https://example.test/${i}`, title: `Yoneda lemma fixture ${i}`, content: 'The Yoneda lemma says a functor is determined by its representable maps.' })) });
  tinfoil(req, res, u.pathname);
});
let py;
const types = { '.js': 'text/javascript', '.css': 'text/css' };
const gateway = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname.startsWith('/wizard-os-home/')) {
    const f = path.join(ux, u.pathname.slice('/wizard-os-home/'.length));
    if (!f.startsWith(ux) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'text/plain' }); return res.end(fs.readFileSync(f));
  }
  // A same-origin frame standing in for the shell's link sheet (a search from a chat's selection menu).
  if (u.pathname === '/sheet/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><body style="margin:0"><iframe id="sheet" src="/wizard-search/?q=Yoneda+lemma" style="border:0;width:100vw;height:100vh"></iframe>'); }
  if (u.pathname === '/wizard/v1/bootstrap') return json(res, { bootstrap: 1, settings: {}, capabilities: {} });
  if (u.pathname.startsWith('/wizard-tinfoil/')) return tinfoil(req, res, u.pathname.slice('/wizard-tinfoil'.length));
  if (u.pathname === '/wizard-search/api/images') return json(res, { images: [] });
  const p = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  p.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(p);
});
(async () => {
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const fk = 'http://127.0.0.1:' + fake.address().port;
  py = spawn('python3', ['server.py'], { cwd: repo, stdio: 'ignore', env: { ...process.env, WIZARD_SEARCH_PORT: String(port),
    WIZARD_SEARCH_DATA: data, WIZARD_SWITCHES_DIR: data, SEARXNG_URL: fk, WIZARD_SEARCH_TINFOIL_APP: fk } });
  await new Promise(r => gateway.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + gateway.address().port + '/wizard-search/';
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/wizard-search/api/health`); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  const off = () => fetch(base + 'api/overview-provider', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Wizard-Request': '1', Origin: new URL(base).origin }, body: '{"provider":"off"}' }).then(r => r.json());
  const browser = await chromium.launch();
  const fails = [], errors = [];
  const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails.push(what); };
  const card = f => f.evaluate(() => { const c = document.querySelector('#ov .ov-on'); return c && !document.querySelector('#ov').hidden && c.getBoundingClientRect().height > 0 ? c.textContent.replace(/\s+/g, ' ').trim() : ''; });
  const q = '?q=Yoneda+lemma';
  try {
    for (const [vw, vh, mobile] of [[412, 860, true], [1440, 900, false], [900, 800, false]]) {
      const where = `${vw}px`;
      const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
      const fresh = async (url = base + q) => { const page = await ctx.newPage(); page.on('pageerror', e => errors.push(e.message)); await page.goto(url); return page; };
      const sheet = async () => { const page = await fresh(new URL(base).origin + '/sheet/'); const h = await page.waitForSelector('#sheet'); const f = await h.contentFrame(); await f.waitForSelector('#web li .t'); await f.waitForTimeout(600); return { page, f }; };
      // 1. Tinfoil connected, overviews off: the card sits in the overview slot; one tap and the overview streams in.
      T.connected = true; T.refuse = false; await off();
      let page = await fresh();
      await page.waitForSelector('#web li .t');
      await page.waitForTimeout(600);
      const own = await card(page);
      await page.screenshot({ path: path.join(evidence, `card-${tag}-${vw}.png`) });
      check(/AI overview is off/.test(own) && /Turn on/.test(own), `${where}: Search's own results page shows the Turn on card (${JSON.stringify(own)})`);
      await page.close();
      let f; ({ page, f } = await sheet());
      const text = await card(f);
      await page.screenshot({ path: path.join(evidence, `sheet-${tag}-${vw}.png`) });
      check(/AI overview is off/.test(text) && /Turn on/.test(text), `${where}: results in the link sheet show the Turn on card (${JSON.stringify(text)})`);
      if (text) {
        const t0 = Date.now();
        await f.click('#ov .ov-on [data-ovon="on"]');
        const got = await f.waitForFunction(() => /Fixture overview/.test(document.querySelector('#ov').textContent) && !window.WizardSearch.state().streaming, null, { timeout: 15000 }).then(() => true, () => false);
        check(got, `${where}: one tap on Turn on streams the overview for "Yoneda lemma" in (${Date.now() - t0} ms)`);
        await page.screenshot({ path: path.join(evidence, `on-${tag}-${vw}.png`) });
        const prov = await f.evaluate(() => fetch('api/overview-provider').then(r => r.json()));
        check(prov.mode === 'tinfoil-app', `${where}: overviews are now on (${prov.mode})`);
        const sec = await f.evaluate(() => document.querySelector('#ai-btn').textContent);
        check(sec === 'Turn off', `${where}: the AI overviews section shows Turn off (${sec})`);
      }
      await page.close();
      // 2. Not now hides the card on this device; the AI overviews section keeps its Turn on.
      await off(); page = await fresh();
      await page.waitForSelector('#web li .t'); await page.waitForTimeout(600);
      if (await card(page)) {
        await page.click('#ov .ov-on [data-ovon="later"]');
        check(!(await card(page)), `${where}: Not now hides the card`);
        await page.reload(); await page.waitForSelector('#web li .t'); await page.waitForTimeout(600);
        check(!(await card(page)), `${where}: still hidden after a reload (this device)`);
        await page.goto(base); await page.waitForTimeout(800);
        const ai = await page.evaluate(() => ({ shown: !document.querySelector('#ai').hidden, btn: document.querySelector('#ai-btn').textContent, hidden: document.querySelector('#ai-btn').hidden }));
        check(ai.shown && !ai.hidden && ai.btn === 'Turn on', `${where}: the AI overviews section keeps Turn on ${JSON.stringify(ai)}`);
        await page.evaluate(() => localStorage.clear());
      } else check(false, `${where}: Not now (no card to dismiss)`);
      await page.close();
      // 3. Tinfoil not connected: no card.
      T.connected = false; await off();
      await new Promise(r => setTimeout(r, 50));
      page = await fresh();
      await page.evaluate(() => localStorage.clear()); await page.reload();
      await page.waitForSelector('#web li .t'); await page.waitForTimeout(800);
      // The server caches the Tinfoil probe ~90 s; the off POST above reset it.
      check(!(await card(page)), `${where}: no card while Tinfoil is not connected`);
      await page.close();
      // 4. The trusted-page check refuses the token request: Search's own page opens at its AI overviews section.
      T.connected = true; T.refuse = true; await off();
      ({ page, f } = await sheet());
      if (await card(f)) {
        const popup = ctx.waitForEvent('page', { timeout: 8000 }).catch(() => null);
        await f.click('#ov .ov-on [data-ovon="on"]');
        const ownPage = await popup;
        if (ownPage) { await ownPage.waitForLoadState(); await ownPage.waitForTimeout(800); }
        const at = ownPage ? await ownPage.evaluate(() => ({ url: location.href, ai: !document.querySelector('#ai').hidden && document.querySelector('#ai').getBoundingClientRect().top < innerHeight })) : null;
        check(!!at && /#ai$/.test(at.url) && at.ai, `${where}: refused token request opens Search's own page at AI overviews ${JSON.stringify(at)}`);
        const said = await card(f);
        check(/Open Search/.test(said), `${where}: the card says where to turn it on (${JSON.stringify(said)})`);
        await page.screenshot({ path: path.join(evidence, `refused-${tag}-${vw}.png`) });
        if (ownPage) { await ownPage.screenshot({ path: path.join(evidence, `own-${tag}-${vw}.png`) }); await ownPage.close(); }
      } else check(false, `${where}: refused path (no card)`);
      await page.close();
      // 5. A connected Tinfoil without app tokens (wizard-tinfoil#50): no Turn on, plain words, no status code.
      T.refuse = false; T.old = true; await off();
      page = await fresh();
      await page.waitForSelector('#web li .t'); await page.waitForTimeout(800);
      let said = await card(page);
      const tap = await page.$('#ov .ov-on [data-ovon="on"]');
      if (tap) { await tap.click(); await page.waitForTimeout(800); said = await card(page); }
      await page.screenshot({ path: path.join(evidence, `old-${tag}-${vw}.png`) });
      check(!tap && /Tinfoil needs an update/.test(said), `${where}: an old Tinfoil gets no Turn on, the card says it needs an update (${JSON.stringify(said)})`);
      check(!/\d{3}/.test(said), `${where}: no status code in the card (${JSON.stringify(said)})`);
      await page.goto(base); await page.waitForTimeout(800);
      const sec = await page.evaluate(() => ({ sub: document.querySelector('#ai-sub').textContent, btn: !document.querySelector('#ai-btn').hidden }));
      check(/Tinfoil needs an update/.test(sec.sub) && !sec.btn, `${where}: the AI overviews section says Tinfoil needs an update, no Turn on ${JSON.stringify(sec)}`);
      await page.close(); T.old = false;
      await ctx.close();
    }
    check(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
    console.log(fails.length ? `FAIL (${fails.length})` : 'PASS');
    process.exitCode = fails.length ? 1 : 0;
  } finally { await browser.close(); gateway.close(); fake.close(); py.kill(); }
})().catch(e => { console.error(e); py?.kill(); process.exit(1); });
