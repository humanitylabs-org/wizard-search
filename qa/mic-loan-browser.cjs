/* Search's mic while Recorder records a meeting (wizard-ux#2107, Wizard switch wizard/app-mic-loan). Real Chromium with
 * a fake microphone. A small shell page runs the REAL Wizard core from a wizard-ux checkout (app-capture.js, orb-handoff.js,
 * app-services*.js) and frames the REAL Search page. The meeting is either a Recorder stand-in in a second frame of the
 * same shell (WizardApp.capture kind meeting, the browser recorder) or the Android meeting service of another Wizard
 * window (fake WizardOSDevice handoff ABI v1 + meeting bridge). Speech-to-text is a fixture.
 *   WIZARD_UX_WEB=<wizard-ux>/web PLAYWRIGHT_MODULE=<path>/playwright node qa/mic-loan-browser.cjs
 *   QA_SWITCH=off: the same steps with the switch off (Search's mic is refused as before).
 * Every check prints ok/FAIL; screenshots go to QA_EVIDENCE (default ./evidence). */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '../web'), ux = path.resolve(process.env.WIZARD_UX_WEB || '../wizard-ux/web');
const evidence = process.env.QA_EVIDENCE || path.resolve(__dirname, '../evidence');
const SW = (process.env.QA_SWITCH || 'on') !== 'off';
fs.mkdirSync(evidence, { recursive: true });
const types = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const journal = [];
const RECORDER = `<!doctype html><meta charset="utf-8"><script src="/wizard-os-home/core/app-client.js"></script><body>Recorder<script>
  window.states = [];
  window.startMeeting = async () => { window.s = await WizardApp.capture.start({ kind: 'meeting', meta: { meetingId: 'meet-qa-1' } }); s.onState(v => states.push(v)); return s.id; };
  window.info = () => s.getInfo();
  window.stopMeeting = async () => { const t = await s.stop(); return { durationMs: t.durationMs, bytes: t.blob.size, handoffs: t.meta.handoffs || [] }; };
</script></body>`;
// A fake Android app: the meeting service records in another Wizard window; DeviceBridge speaks handoff ABI v1.
const NATIVE = old => `(() => {
  const N = window.__native = { meeting: { meetingId: 'meet-native-1', recording: true, paused: false, t0: Date.now(), pausedMs: 0 }, borrow: null, log: [] };
  const st = () => ({ recording: N.meeting.recording, paused: N.meeting.paused, meetingId: N.meeting.meetingId, mediaMs: Date.now() - N.meeting.t0 });
  window.wizardNative = { meetings: { start: async () => st(), stop: async () => st(), status: async () => st(), pause: async () => {}, resume: async () => {}, pcm: async () => {} } };
  window.WizardOSDevice = { recActive: () => 'null', recStart: () => '', recLevel: () => 0, ${old ? '' : `recHandoffVersion: () => 1, recStartBorrowed: () => '',
    recHandoffBegin(id, mid) { if (N.borrow || mid !== N.meeting.meetingId) return 'null'; N.meeting.paused = true; N.borrow = { id, meetingId: mid, open: true, pausedByHandoff: true, atMediaMs: Date.now() - N.meeting.t0, pausedAt: Date.now() }; N.log.push('begin'); return JSON.stringify({ ...N.borrow, status: 'paused' }); },
    recHandoffEnd(id) { if (!N.borrow || N.borrow.id !== id) return 'null'; const b = N.borrow; N.borrow = null; N.meeting.paused = false; N.log.push('end'); return JSON.stringify({ ...b, open: false, status: 'recording' }); },`}
    recHandoffEvents: () => '{}' };
})();`;
const SHELL = q => `<!doctype html><html data-tweaks="${SW ? 'wizard/app-mic-loan' : ''}"><head><meta charset="utf-8">
<script>${q.has('native') ? NATIVE(q.has('old')) : ''}</script>
<script>
  window.WizCore = { apps: () => ({ APPS: [{ id: 'mizel', kind: 'wizard', url: '/mizel/', name: 'Recorder' }, { id: 'wizard-search', kind: 'wizard', url: '/wizard-search/', name: 'Search' }] }), workspaceNav: { setCount() {} } };
  window.sttCalls = 0; window.sttFail = false;
  window.WizConfig = { stripAddress: s => s, voicePrompt: () => '', transcribe: async blob => { sttCalls++; if (window.sttFail) throw new Error('Speech-to-text failed'); return { text: 'best hiking trails near Ljubljana', bytes: blob.size }; } };
</script>
<script src="/wizard-os-home/core/app-capture.js"></script><script src="/wizard-os-home/core/orb-handoff.js"></script>
<script src="/wizard-os-home/core/app-services-windows.js"></script><script src="/wizard-os-home/core/app-services-boundary.js"></script><script src="/wizard-os-home/core/app-services.js"></script>
<style>html,body{margin:0;background:#05030c}iframe{border:0;display:block;width:412px}#rec{height:40px}#search{height:860px}</style></head>
<body>${q.has('native') || q.has('nomeeting') ? '' : '<iframe id="rec" src="/mizel/"></iframe>'}<iframe id="search" src="/wizard-search/"></iframe>
<script>
  const rec = document.getElementById('rec'), search = document.getElementById('search');
  if (rec) WizAppServices.attach(rec, { appId: 'mizel', path: '/mizel/', isVisible: () => true, isFront: () => false });
  WizAppServices.attach(search, { appId: 'wizard-search', path: '/wizard-search/', isVisible: () => true, isFront: () => true });
</script></body></html>`;
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname === '/shell.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(SHELL(u.searchParams)); }
  if (u.pathname === '/mizel/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(RECORDER); }
  if (u.pathname === '/mizel-live/orb-events') {
    if (req.method === 'PUT') { let d = ''; for await (const c of req) d += c; const b = JSON.parse(d); journal.push(b); return json(res, 200, { event: b }); }
    const ev = {}; for (const b of journal) if (b.meetingId === u.searchParams.get('meetingId')) ev[b.id] = b;
    return json(res, 200, { events: Object.values(ev) });
  }
  if (u.pathname.startsWith('/wizard-os-home/')) {
    const f = path.join(ux, u.pathname.slice('/wizard-os-home/'.length));
    if (!f.startsWith(ux) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'text/plain' }); return res.end(fs.readFileSync(f));
  }
  if (u.pathname === '/wizard-search/api/config') return json(res, 200, { state: 'configured', capabilities: { web: true, images: true, overview: false }, switches: {} });
  if (u.pathname === '/wizard-search/api/overview-provider') return json(res, 200, { mode: 'off', tinfoil: {} });
  if (u.pathname === '/wizard-search/api/web') return json(res, 200, { results: [{ title: 'Fixture result: ' + u.searchParams.get('q'), host: 'example.test', url: 'https://example.test/r', snippet: 'Fixture web result' }] });
  if (u.pathname === '/wizard-search/api/images') return json(res, 200, { images: [] });
  if (u.pathname.startsWith('/wizard-search/')) {
    const f = path.join(root, u.pathname.slice('/wizard-search/'.length) || 'index.html');
    if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'text/plain' }); return res.end(fs.readFileSync(f)); }
  }
  res.writeHead(404); res.end();
});
// Two of the shell's skins as Search receives them (hosted tokens, like qa/opaque-bar-browser.cjs).
const skin = (base, ink, ink2, ink3, line, accent, win, light) => ({ win, light, tokens: { base, surface: `color-mix(in srgb, ${ink} 6%, transparent)`, 'surface-raised': `color-mix(in srgb, ${ink} 10%, transparent)`, text: ink, 'text-secondary': ink2, 'text-muted': ink3, border: line, accent } });
const SKINS = { dark: skin('#05030c', '#f3efff', '#b9b0d8', '#7d74a3', 'rgba(205,190,255,.24)', '#b99bff', 'rgba(12,8,26,.82)', false),
  light: skin('#f6f3ec', '#1d1b17', '#4a463c', '#7b766a', 'rgba(29,27,23,.16)', '#5b3fd6', 'rgba(246,243,236,.86)', true) };
const fails = [];
const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails.push(what); };
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const open = async (query = '', skinName = 'dark') => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 900 }, permissions: ['microphone'], deviceScaleFactor: 1 });
    const page = await ctx.newPage(), errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(base + '/shell.html' + query);
    const s = page.frameLocator('#search');
    await s.locator('#mic').waitFor({ state: 'visible', timeout: 10000 });
    const frame = page.frame({ url: /wizard-search/ });
    await frame.evaluate(sk => { const r = document.documentElement; r.setAttribute('data-wz-hosted', ''); for (const [k, v] of Object.entries(sk.tokens)) r.style.setProperty('--wz-' + k, v); r.style.colorScheme = sk.light ? 'light' : 'dark'; document.body.style.background = `linear-gradient(${sk.win},${sk.win}),${sk.tokens.base}`; }, SKINS[skinName]);
    const rec = /native|nomeeting/.test(query) ? null : page.frame({ url: /mizel/ });
    return { ctx, page, frame, rec, errors, status: () => frame.textContent('#voice-status'), phase: () => frame.getAttribute('#mic', 'data-phase'),
      shell: fn => page.evaluate(fn), mic: () => frame.click('#mic'), shot: name => page.locator('#search').screenshot({ path: path.join(evidence, 'loan-' + name + '.png') }) };
  };
  const waitPhase = (t, want, ms = 8000) => t.frame.waitForFunction(w => document.querySelector('#mic').dataset.phase === w, want, { timeout: ms });
  const capState = t => t.shell(() => { const s = WizAppCapture.getState(); return { phase: s.phase, appLoan: s.appLoan }; });
  try {
    // 1. Meeting in this Wizard window (Recorder frame): tap, speak, tap.
    for (const sk of ['dark', 'light']) {
      const t = await open('', sk);
      await t.rec.evaluate(() => startMeeting());
      await t.page.waitForTimeout(1500);
      await t.mic();
      if (!SW) {
        await waitPhase(t, 'idle');
        check(/held|recording in Recorder|Stop that recording/i.test(await t.status()), `[${sk}] switch off: Search's mic is refused as before ("${await t.status()}")`);
        check((await capState(t)).phase === 'recording', `[${sk}] switch off: the meeting keeps recording`);
        await t.shot('off-' + sk); await t.ctx.close(); continue;
      }
      await waitPhase(t, 'listening');
      const during = await t.status(), st = await capState(t);
      check(/Recorder paused for your search/.test(during), `[${sk}] status while borrowing: "${during}"`);
      check(st.phase === 'handoff' && st.appLoan?.appId === 'wizard-search', `[${sk}] the meeting is paused for the take (${st.phase})`);
      await t.page.waitForTimeout(1500);
      await t.shot('listening-' + sk);
      await t.mic();
      await t.frame.waitForFunction(() => document.querySelector('#web li'), null, { timeout: 10000 });
      check(await t.frame.inputValue('#q') === 'best hiking trails near Ljubljana', `[${sk}] the take returned a query and Search ran it`);
      const after = await capState(t);
      check(after.phase === 'recording' && !after.appLoan, `[${sk}] the meeting records again after the take (${after.phase})`);
      await t.shot('searched-' + sk);
      if (sk === 'dark') {
        await t.page.waitForTimeout(1500);
        const capId = await t.rec.evaluate(() => s.id), m = await t.rec.evaluate(() => stopMeeting());
        const h = m.handoffs.filter(x => x.source === 'wizard-search');
        check(h.length === 1 && h[0].kind === 'app-take' && h[0].endedAt > h[0].pausedAt && h[0].resumeStatus === 'recording', `one handoff note on the meeting: ${JSON.stringify(h.map(x => ({ kind: x.kind, atMediaMs: x.atMediaMs, status: x.status, resumeStatus: x.resumeStatus, took: x.endedAt - x.pausedAt })))}`);
        // Meeting audio: 16 kHz mono 16-bit = 32 bytes per ms. Before (~1.5 s) + after (~1.5 s), without the gap.
        check(m.durationMs > 2500 && m.bytes > 32 * 2500, `meeting audio before and after is kept: ${m.durationMs} ms, ${m.bytes} bytes`);
        check(h[0] && h[0].atMediaMs >= 1200 && h[0].atMediaMs <= m.durationMs, `the gap sits where the take was (${h[0]?.atMediaMs} ms of ${m.durationMs})`);
        await t.page.waitForTimeout(6000);
        const row = journal.filter(j => j.id === h[0]?.id).pop();
        check(row && row.status === 'local' && /Mic lent to Search/.test(row.question) && row.captureId === capId, `the meeting journal has the gap note: ${row && row.status + ' "' + row.question + '"'}`);
      }
      check(t.errors.length === 0, `[${sk}] no page errors ${t.errors.join(' | ')}`);
      await t.ctx.close();
    }
    if (!SW) throw 'done';
    // 2. Cancel (Back) and a failed transcription both give the mic back.
    {
      const t = await open('');
      await t.rec.evaluate(() => startMeeting()); await t.page.waitForTimeout(800);
      await t.mic(); await waitPhase(t, 'listening');
      const back = await t.shell(() => WizAppServices.back(document.getElementById('search')));
      await waitPhase(t, 'idle');
      await t.shell(() => new Promise(r => { const f = () => { const s = WizAppCapture.getState(); if (!s.appLoan && s.phase === 'recording') r(); else setTimeout(f, 50); }; setTimeout(f, 0); setTimeout(r, 4000); }));
      const st = await capState(t);
      check(back === 'handled' && st.phase === 'recording' && !st.appLoan, `Back cancels the take and the meeting records again (${back}, ${st.phase}; "${await t.status()}")`);
      await t.shell(() => { window.sttFail = true; });
      await t.mic(); await waitPhase(t, 'listening'); await t.page.waitForTimeout(800); await t.mic(); await waitPhase(t, 'idle');
      const st2 = await capState(t);
      check(st2.phase === 'recording' && !st2.appLoan && /Speech-to-text failed/.test(await t.status()), `failed transcription: the meeting has its mic back (${st2.phase}; "${await t.status()}")`);
      // A second app asking while the loan runs gets a clear "mic_borrowed".
      await t.shell(() => { window.sttFail = false; });
      await t.mic(); await waitPhase(t, 'listening');
      const second = await t.shell(() => WizAppCapture.start('other-app', { kind: 'audio', borrow: 'meeting' }).then(() => 'started', e => e.code + ': ' + e.message));
      check(/^mic_borrowed: Search is using/.test(second), `a second loan is refused clearly: ${second}`);
      await t.page.waitForTimeout(1000);
      await t.mic(); await t.frame.waitForFunction(() => document.querySelector('#web li'), null, { timeout: 10000 }).catch(async e => { throw new Error('third take: ' + await t.status()); });
      // Orb regression: the orb's own loan still works on the same meeting afterwards.
      const orb = await t.shell(async () => { const loan = await WosOrbHandoff.begin(); const mid = WizAppCapture.getState().phase; await WosOrbHandoff.end(loan, { status: 'cancelled' }); return mid + '/' + WizAppCapture.getState().phase; });
      check(orb === 'handoff/recording', `the orb still borrows and returns the meeting mic (${orb})`);
      // Closing Search mid-take returns the mic too.
      await t.mic(); await waitPhase(t, 'listening');
      await t.shell(() => WizAppCapture.closeApp('wizard-search')); await t.page.waitForTimeout(600);
      const st3 = await capState(t);
      check(st3.phase === 'recording' && !st3.appLoan, `closing Search mid-take gives the mic back (${st3.phase})`);
      await t.ctx.close();
    }
    // 3. Meeting on the Android meeting service of another Wizard window (fake bridge), and an old Android app.
    {
      const t = await open('?native');
      await t.mic(); await waitPhase(t, 'listening');
      const paused = await t.shell(() => window.__native.meeting.paused);
      check(paused && /Recorder paused for your search/.test(await t.status()), `native meeting: paused for the take ("${await t.status()}")`);
      await t.shot('native-listening');
      await t.page.waitForTimeout(1000); await t.mic();
      await t.frame.waitForFunction(() => document.querySelector('#web li'), null, { timeout: 10000 });
      const n = await t.shell(() => ({ paused: window.__native.meeting.paused, log: window.__native.log.join(','), borrow: window.__native.borrow }));
      check(!n.paused && n.log === 'begin,end' && !n.borrow, `native meeting: the mic went back and it records again (${JSON.stringify(n)})`);
      await t.page.waitForTimeout(6000);
      const row = journal.filter(j => j.meetingId === 'meet-native-1').pop();
      check(row && row.status === 'local' && row.captureId === 'native-meet-native-1' && /Mic lent to Search/.test(row.question), `native meeting: gap note posted (${row && row.question})`);
      await t.ctx.close();
      const o = await open('?native&old');
      await o.mic(); await waitPhase(o, 'idle');
      check(/Update the Wizard app on this phone/.test(await o.status()), `old Android app: a clear refusal ("${await o.status()}")`);
      check(!(await o.shell(() => window.__native.meeting.paused)), 'old Android app: the meeting is untouched');
      await o.ctx.close();
    }
    // 4. No meeting: exactly as before.
    {
      const t = await open('?nomeeting');
      await t.mic(); await waitPhase(t, 'listening');
      check(/^Listening… tap the mic again to search\.$/.test(await t.status()) && !(await capState(t)).appLoan, `no meeting: Search's mic as before ("${await t.status()}")`);
      await t.mic(); await t.frame.waitForFunction(() => document.querySelector('#web li'), null, { timeout: 10000 });
      check(await t.frame.inputValue('#q') === 'best hiking trails near Ljubljana', 'no meeting: the query ran');
      await t.ctx.close();
    }
  } catch (e) { if (e !== 'done') { console.error(e); fails.push(String(e && e.message || e)); } }
  await browser.close(); server.close();
  console.log(fails.length ? `${fails.length} FAILED` : 'all checks passed');
  process.exit(fails.length ? 1 : 0);
})();
