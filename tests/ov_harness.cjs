// Drives web/app.js's AI overview box with a tiny fake DOM and a fake EventSource (wizard-search#58).
// Used by tests/test_overview.py. Prints one JSON line: what the #ov box shows for each scripted stream.
// `node ov_harness.cjs on|later|no-tinfoil|refused|old-tinfoil|failed`: overviews off with Tinfoil connected, the Turn on card
// (wizard-search#93); old-tinfoil: a Tinfoil without app tokens; failed: its token request answers 404 (wizard-tinfoil#50).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MODE = process.argv[2] || '', CARD = !!MODE; // on | later | no-tinfoil | refused | old-tinfoil | failed
const els = {}, store = {}, posts = [];
function el(sel) {
  if (!els[sel]) {
    els[sel] = {
      sel, hidden: sel === '#lb', value: '', innerHTML: '', textContent: '', disabled: false, dataset: {},
      style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(k, f) { (this.ls ||= {})[k] = f; }, setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; },
      toggleAttribute() {}, click() { this.clicked = true; }, focus() {}, blur() {}, closest: () => null, querySelector: () => el(sel + ' *'), querySelectorAll: () => [],
    };
  }
  return els[sel];
}
let href = 'https://box.example/wizard-search/';
const document = {
  title: 'Search', documentElement: el('html'), body: el('body'),
  // `#ov <x>` exists only once #ov's markup has it (the card's parts).
  querySelector: s => s.startsWith('#ov ') ? (el('#ov').innerHTML.includes(s.slice(4).replace(/^\./, '').replace(/\[(.+?)\]/, '$1')) ? el(s) : null) : el(s), querySelectorAll: () => [], addEventListener() {}, getElementById: id => el('#' + id),
  createElement: t => el('new-' + t + Math.random()),
};
const config = { state: 'ready', capabilities: { web: true, images: true, overview: !CARD }, switches: {} };
const tinfoil = { installed: true, connected: MODE !== 'no-tinfoil', appTokens: MODE !== 'old-tinfoil' };
let provider = CARD ? { mode: 'off', model: null, tinfoil } : { mode: 'tinfoil-app', model: 'm', tinfoil };
const refuse = MODE === 'refused' ? 403 : MODE === 'failed' ? 404 : 0;
let script = [];
function FakeES() {
  const ls = {};
  this.close = () => {};
  this.addEventListener = (k, f) => { (ls[k] ||= []).push(f); };
  const events = script;
  setTimeout(() => { for (const [k, d] of events) (ls[k] || []).forEach(f => f({ data: JSON.stringify(d) })); }, 0);
}
const ctx = {
  document, console, URL, URLSearchParams, setTimeout, clearTimeout, Promise, JSON,
  location: { get href() { return href; }, get pathname() { return new URL(href).pathname; }, get search() { return new URL(href).search; } },
  history: { state: { __wizardAppGuard: true }, replaceState(s, _t, u) { this.state = s; href = String(u); }, pushState() {} },
  fetch: async (url, o) => {
    url = String(url);
    if (o?.method === 'POST') {
      posts.push(url);
      if (url.includes('app-tokens')) return refuse ? { ok: false, status: refuse, json: async () => ({ error: 'Use the trusted connection page.' }) } : { ok: true, json: async () => ({ token: 't', models: ['m'] }) };
      provider = { mode: 'tinfoil-app', model: 'm', tinfoil }; return { ok: true, json: async () => provider };
    }
    return { ok: true, json: async () => (url.includes('api/config') ? config : url.includes('overview-provider') ? provider : url.includes('api/images') ? { images: [] } : { results: [] }) };
  },
  localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
  EventSource: FakeES, requestAnimationFrame: f => setTimeout(f, 0),
  scrollTo() {}, addEventListener() {}, innerWidth: 390, get parent() { return MODE === 'refused' ? {} : ctx; }, // refused: inside the link sheet
  WizardApp: { hosted: true, ready() {}, back: { register() { return () => {}; } } },
};
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8'), ctx);

const tick = () => new Promise(r => setTimeout(r, 20));
const box = () => ({ hidden: !!el('#ov').hidden, html: el('#ov').innerHTML });
const SRC = [{ n: 1, url: 'https://ex.example/a', title: 'A', host: 'ex.example' }];
const tap = what => el('#ov').ls.click({ target: { closest: () => ({ dataset: { ovon: what } }) } });
async function card() {
  const out = {};
  script = [['sources', { sources: SRC }], ['delta', { t: 'Use hum to search [1].' }], ['done', { model: 'm', answer: 'Use hum to search [1].' }]];
  await ctx.WizardSearch.run('find a song by humming'); await tick(); out.off = box();
  if (MODE === 'later') { await tap('later'); out.later = box(); await ctx.WizardSearch.run('hum a song'); await tick(); out.again = box(); }
  if (MODE === 'on' || MODE === 'refused' || MODE === 'failed') { await tap('on'); await tick(); out.on = box(); out.own = !!el('#ov [data-ovon="own"]').clicked; }
  out.ai = { sub: el('#ai-sub').textContent, btnHidden: !!el('#ai-btn').hidden }; out.msg = el('#ov .ov-on-t').textContent;
  out.posts = posts;
  return out;
}
(async () => {
  if (CARD) { console.log(JSON.stringify(await card())); return; }
  const out = {};
  script = [['sources', { sources: SRC }], ['done', { model: 'm', answer: '', error: 'no answer' }]];
  await ctx.WizardSearch.run('asdkjh qwe'); await tick(); out.no_answer = box();
  script = [['sources', { sources: SRC }], ['delta', { t: 'That feeling is called anemoia.' }], ['done', { model: 'm', answer: 'That feeling is called anemoia.' }]];
  await ctx.WizardSearch.run('word for nostalgia for a time you never lived'); await tick(); out.ungrounded = box();
  script = [['sources', { sources: SRC }], ['delta', { t: 'Use hum to search [1].' }], ['done', { model: 'm', answer: 'Use hum to search [1].' }]];
  await ctx.WizardSearch.run('find a song by humming'); await tick(); out.grounded = box();
  console.log(JSON.stringify(out));
})().catch(e => { console.error(e); process.exit(1); });
