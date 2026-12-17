/* Keyboard first on desktop (issue #100), in the REAL wizard-ux desktop shell (desktop.html, wide 1440 and narrow 900
 * windows) hosting the REAL Search server.py, plus the phone shell (index.html, touch): opening Search puts the caret
 * in the box on desktop (not on a phone), coming back to the front with no search refocuses it, and / jumps to the box
 * with its text selected without typing a slash or opening the shell's launcher. Screenshots go to $QA_EVIDENCE.
 * Usage: WIZARD_UX_WEB=<ux>/web PLAYWRIGHT_MODULE=<path>/playwright node qa/desktop-focus-browser.cjs */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const UX = path.resolve(process.env.WIZARD_UX_WEB || '../wizard-ux/web'), SRC = path.resolve(__dirname, '..');
const OUT = process.env.QA_EVIDENCE || path.join(SRC, 'evidence'); fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'search100-'));
const port = 21000 + Math.floor(Math.random() * 9000);
const py = spawn('python3', ['server.py'], { cwd: SRC, stdio: 'ignore', env: { ...process.env, WIZARD_SEARCH_PORT: String(port), WIZARD_SEARCH_BIND: '127.0.0.1',
  WIZARD_SEARCH_DATA: tmp, WIZARD_SWITCHES_DIR: tmp, SEARXNG_URL: 'http://searx.invalid:8080' } });
const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const apps = { apps: [{ id: 'wizard-search', name: 'Search', url: '/wizard-search/', source: 'apps.json', type: 'app' }] };
async function route(r) {
  const u = new URL(r.request().url());
  if (u.pathname.startsWith('/wizard-os-home/')) {
    const rel = u.pathname.slice(16) || 'index.html', f = path.resolve(UX, rel);
    if (f.startsWith(UX) && fs.existsSync(f) && fs.statSync(f).isFile()) return r.fulfill({ body: fs.readFileSync(f), contentType: types[path.extname(f)] || 'application/octet-stream' });
    return r.fulfill({ status: 404, body: '' });
  }
  if (u.pathname === '/wizard/v1/bootstrap') return r.fulfill({ json: { bootstrap: 1, settings: {}, capabilities: {}, endpoints: { apps: '/wizard/v1/apps' } } });
  if (u.pathname === '/wizard/v1/apps') return r.fulfill({ json: apps });
  if (u.pathname.startsWith('/wizard/')) return r.fulfill({ status: 404, json: { error: 'fixture' } });
  if (u.pathname === '/wizard-search/api/web') return r.fulfill({ json: { results: [{ title: 'Fixture: ' + u.searchParams.get('q'), host: 'example.test', url: 'https://example.test/', snippet: 'x' }] } });
  if (u.pathname.startsWith('/wizard-search/')) { const resp = await r.fetch({ url: `http://127.0.0.1:${port}${u.pathname}${u.search}` }); return r.fulfill({ response: resp }); }
  return r.fulfill({ status: 404, body: '' });
}
const fails = [];
async function railClick(p, text) {
  const r = await p.evaluate(t => { const els = [...document.querySelectorAll('body *')].filter(e => e.textContent.trim() === t && e.getClientRects().length && e.getBoundingClientRect().width > 0);
    const e = els[els.length - 1]; if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }, text);
  if (!r) throw new Error('no visible ' + text); await p.mouse.click(r.x, r.y);
}
const check = (ok, name, detail) => { console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : JSON.stringify(detail)); if (!ok) fails.push(name); };
(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/wizard-search/api/health`); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  const b = await chromium.launch();
  try {
    for (const [label, vp, mobile] of [['wide', { width: 1440, height: 900 }, false], ['narrow', { width: 900, height: 800 }, false], ['phone', { width: 412, height: 915 }, true]]) {
      const c = await b.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
      await c.route('**/*', route);
      await c.addInitScript(() => { for (const [k, v] of Object.entries({ 'wos.wsync.off': 'true', 'wos.tour.v1': 'true', 'wos.tour.done': '1', 'wos.coached': 'true' })) localStorage.setItem(k, v); });
      const p = await c.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto('http://wizard.test/wizard-os-home/' + (mobile ? '' : 'desktop.html'));
      await p.waitForFunction(() => !!(window.__wos || window.__wux || window.WizCore?.deeplink), null, { timeout: 60000 });
      await p.waitForTimeout(1500);
      await p.evaluate(() => WizCore.deeplink.route('/wizard-os-home/?open=wizard-search'));
      await p.waitForFunction(() => [...document.querySelectorAll('iframe')].some(f => f.src.includes('/wizard-search/')), null, { timeout: 30000 });
      const f = () => p.frames().find(x => x.url().includes('/wizard-search/'));
      await p.waitForTimeout(500); await f().waitForFunction(() => !!window.WizardSearch, null, { timeout: 30000 }); await p.waitForTimeout(1500);
      const where = async () => ({ top: await p.evaluate(() => { const a = document.activeElement; return a ? a.tagName + (a.className ? '.' + String(a.className).split(' ')[0] : '') : null; }), inner: await f().evaluate(() => document.activeElement?.id || document.activeElement?.tagName), hasFocus: await f().evaluate(() => document.hasFocus()) });
      console.log(label, 'after open', JSON.stringify(await where()));
      await p.screenshot({ path: path.join(OUT, `desk-${label}-open.png`) });
      if (mobile) { const w = await where(); check(w.inner !== 'q', `${label}: phone open does not focus the box`, w); await c.close(); continue; }
      // Brought back to the front: click the empty page (caret leaves the box), go to Chats, come back to Search.
      await f().locator('#empty').click(); await p.waitForTimeout(200);
      const away = await f().evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
      await railClick(p, 'AI Chats'); await p.waitForTimeout(800);
      await railClick(p, 'Search'); await p.waitForTimeout(800);
      await p.screenshot({ path: path.join(OUT, `desk-${label}-back.png`) });
      console.log(label, 'clicked away ->', away, '; back to front', JSON.stringify(await where()));
      await p.keyboard.type('weather');
      const v = await f().evaluate(() => document.querySelector('#q').value);
      check(v === 'weather', `${label}: typing after open lands in the box`, { v, at: await where() });
      await p.screenshot({ path: path.join(OUT, `desk-${label}-typed.png`) });
      await f().locator('#q').press('Enter'); await f().waitForSelector('#web li .t');
      await f().locator('#web li .s').first().click();
      const launcherBefore = await p.evaluate(() => !!document.querySelector('#palette:not([hidden])'));
      await p.keyboard.press('/');
      await p.waitForTimeout(300);
      const s = await f().evaluate(() => { const q = document.querySelector('#q'); return { focused: document.activeElement === q, v: q.value, sel: [q.selectionStart, q.selectionEnd] }; });
      const palOpen = await p.evaluate(() => !!document.querySelector('#palette:not([hidden])') || document.activeElement?.tagName !== 'IFRAME');
      check(s.focused && s.v === 'weather' && s.sel[0] === 0 && s.sel[1] === 7 && !palOpen && !launcherBefore, `${label}: / focuses and selects, no slash, no launcher`, { s, palOpen });
      await p.screenshot({ path: path.join(OUT, `desk-${label}-slash.png`) });
      check(!errs.length, `${label}: no page errors`, errs);
      await c.close();
    }
  } finally { await b.close(); py.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(fails.length ? 'FAILED ' + fails.join('; ') : 'ALL PASS'); process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); py.kill(); process.exit(1); });
