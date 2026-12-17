// Drives web/app.js's keyboard focus (issue #100) with a tiny fake DOM (no browser needed).
// Usage: node tests/keys_harness.cjs <fine|coarse> [query]. Prints one JSON line. Used by tests/test_keys.py.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const [pointer = 'fine', startQ = ''] = process.argv.slice(2);
const els = {};
let active = null;
function el(sel, tagName = 'DIV') {
  if (!els[sel]) {
    const listeners = {};
    els[sel] = {
      sel, tagName, hidden: sel === '#lb', value: '', innerHTML: '', textContent: '', disabled: false, dataset: {},
      style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, selected: false,
      addEventListener(k, f) { (listeners[k] ||= []).push(f); }, listeners,
      setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; },
      focus() { active = this; }, select() { this.selected = true; }, blur() {}, closest: () => null,
      querySelector: () => el(sel + ' *'), querySelectorAll: () => [], scrollIntoView() {},
    };
  }
  return els[sel];
}
el('#q', 'INPUT');
const body = el('body', 'BODY');
active = body;
const docListeners = {}, winListeners = {};
const document = {
  title: 'Search', documentElement: el('html'), body, get activeElement() { return active; },
  querySelector: s => el(s), querySelectorAll: () => [], getElementById: id => el('#' + id),
  addEventListener(k, f) { (docListeners[k] ||= []).push(f); }, createElement: t => el('new-' + t + Math.random()),
};
let href = 'https://box.example/wizard-search/' + (startQ ? '?q=' + encodeURIComponent(startQ) : '');
const config = { state: 'ready', capabilities: { web: true, images: true, overview: false }, switches: {} };
const ctx = {
  document, console, URL, URLSearchParams, setTimeout, clearTimeout, Promise, JSON,
  location: { hash: '', get href() { return href; }, get pathname() { return new URL(href).pathname; }, get search() { return new URL(href).search; } },
  history: { state: {}, replaceState(s, _t, u) { this.state = s; href = String(u); }, pushState() {} },
  fetch: async url => ({ ok: true, json: async () => (String(url).includes('api/config') ? config : String(url).includes('api/images') ? { images: [] } : { results: [] }) }),
  EventSource: function () { this.close = () => {}; this.addEventListener = () => {}; },
  scrollTo() {}, addEventListener(k, f) { (winListeners[k] ||= []).push(f); }, innerWidth: 1440,
  matchMedia: q => ({ matches: pointer === 'fine' && /pointer: fine/.test(q) }),
  // hosted stays false: on a box the shell answers only after Search's first focus would run (phone case).
  WizardApp: { hosted: false, ready() {}, back: { register() { return () => {}; } } },
};
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8'), ctx);

const wait = ms => new Promise(r => setTimeout(r, ms));
const key = (k, target, mods = {}) => {
  const e = { key: k, target, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, defaultPrevented: false, ...mods,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
  for (const f of docListeners.keydown || []) f(e);
  return { prevented: e.defaultPrevented, focused: active === el('#q'), selected: el('#q').selected };
};
const reset = () => { active = body; el('#q').selected = false; };
const front = async () => { for (const f of winListeners.focus || []) f({}); await wait(5); return active === el('#q'); };
(async () => {
  const out = {};
  await wait(120);
  out.open_focused = active === el('#q');
  reset(); el('#q').value = 'weather';
  out.slash = key('/', body);
  reset(); out.slash_in_field = key('/', el('#q'));
  reset(); out.alt_slash = key('/', body, { altKey: true });
  reset(); out.ctrl_slash = key('/', body, { ctrlKey: true });
  reset(); out.meta_slash = key('/', body, { metaKey: true });
  reset(); out.other_key = key('a', body);
  reset(); el('#lb').hidden = false; out.slash_viewer_open = key('/', body); el('#lb').hidden = true;
  reset(); el('#q').value = ''; out.front_empty = await front();
  reset(); await ctx.WizardSearch.run('weather'); out.front_with_query = await front();
  console.log(JSON.stringify(out));
})().catch(e => { console.error(e); process.exit(1); });
