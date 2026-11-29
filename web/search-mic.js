/* Search bar microphone (wizard-search#29). Tap to listen, tap again to search.
 * The microphone is Wizard's shared capture (WizardApp.capture) and the words come from the box's own speech-to-text:
 * through the shell when Search is open inside Wizard, or the same system route (WizConfig.transcribe) when Search runs
 * as its own installed app. There is deliberately no browser speech-recognition fallback.
 * While Recorder records a meeting, the mic asks to borrow the meeting's microphone for this one query
 * (`borrow: 'meeting'`, wizard-ux#2107, Wizard switch wizard/app-mic-loan): the meeting pauses, the query records, the
 * mic goes straight back to the meeting. Without that switch the shell ignores the request and nothing changes here.
 * Standalone (a plain tab or a browser-installed app) has no Wizard window around it to lend the mic, so with the
 * switch on a failed take points to Search inside Wizard instead. */
(() => {
  'use strict';
  const HOME = '/wizard-os-home/core/', MAX_MS = 30000;
  const loads = {};
  // Standalone pages load the shared capture resource and system config on demand (inside Wizard the shell has them).
  const load = name => loads[name] ||= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = HOME + name;
    el.onload = resolve;
    el.onerror = () => { delete loads[name]; reject(new Error('Wizard voice could not load here')); };
    document.head.append(el);
  });
  // Top-level page = Search installed as its own app (or a plain tab); a frame = inside Wizard, where the shell serves voice.
  const standalone = () => window.parent === window;
  const IN_WIZARD = '/wizard-os-home/?open=wizard-search';
  // The shell says so when it lends a recording meeting's mic to apps (capabilities().meetingLoan, switch on).
  const loanOn = () => { try { return WizardApp.capture.capabilities?.({ kind: 'audio' })?.meetingLoan === true; } catch (_) { return false; } };
  // Words the shell wrote for an app to show about a borrowed meeting mic are whole sentences already.
  const WHOLE = ['mic_borrowed', 'handoff_unavailable', 'recorder_failed', 'loan_timeout', 'empty_take'];
  const said = (e, fallback, next) => WHOLE.includes(e?.code) && e.message ? e.message + ' ' + next : (e?.message || fallback) + '. ' + next;
  async function prepare() {
    if (!standalone()) return;
    if (!window.WizAppCapture) await load('app-capture.js');
    if (!window.WizConfig) await load('config.js');
  }
  async function transcribe(blob) {
    if (!standalone()) {
      const r = await WizardApp.voice.transcribe(blob);
      if (r?.unavailable) throw new Error('Voice is not set up on this Wizard');
      return String(r?.text || '').trim();
    }
    await prepare();
    await window.WizConfig.ready;
    const r = await window.WizConfig.transcribe(blob, { prompt: window.WizConfig.voicePrompt?.() || '' });
    return String(r?.text || '').trim();
  }

  window.SearchMic = { register({ button, run, feedback }) {
    if (!button || !window.WizardApp?.capture?.start) return null;
    let phase = 'idle', session = null, timer = 0;
    const paint = () => {
      button.dataset.phase = phase;
      button.setAttribute('aria-pressed', String(phase === 'listening'));
      button.setAttribute('aria-label', phase === 'listening' ? 'Stop and search' : 'Search by voice');
      button.disabled = phase === 'starting' || phase === 'working';
    };
    const reset = (message, link) => { clearTimeout(timer); session = null; phase = 'idle'; paint(); feedback(message || '', link); };
    // Standalone with the switch on: Recorder may hold this phone's mic, and only Search inside Wizard can borrow it.
    const hint = () => standalone() && loanOn() ? { text: 'If Recorder is using the mic, open Search in Wizard to search by voice without stopping it.', href: IN_WIZARD } : null;
    async function start() {
      phase = 'starting'; paint(); feedback('Starting the microphone…');
      try {
        await prepare();
        session = await WizardApp.capture.start({ kind: 'audio', borrow: 'meeting', maxMs: MAX_MS + 5000, meta: { purpose: 'search-query' } });
      } catch (e) { return reset(said(e, 'Microphone unavailable', 'Type your search instead.'), hint()); }
      let info = null; try { info = await session.getInfo?.(); } catch (_) {}
      phase = 'listening'; paint();
      feedback(info?.micLoan ? 'Recorder paused for your search… tap the mic again to search.' : 'Listening… tap the mic again to search.');
      timer = setTimeout(stop, MAX_MS);
    }
    async function stop() {
      if (phase !== 'listening' || !session) return;
      clearTimeout(timer); const s = session; phase = 'working'; paint(); feedback('Working out what you said…');
      let take;
      try { take = await s.stop(); }
      catch (e) { return reset(said(e, 'Recording failed', 'Tap the mic to try again.')); }
      try {
        const text = await transcribe(take.blob);
        if (!text) return reset('No speech heard. Tap the mic and try again.', hint());
        reset(); run(text.slice(0, 300));
      } catch (e) { reset((e.message || 'Speech-to-text failed') + '. Tap the mic to try again, or type.'); }
      finally { if (take?.id) WizardApp.capture.ack(take.id).catch(() => {}); }
    }
    button.addEventListener('click', () => { if (phase === 'idle') start(); else if (phase === 'listening') stop(); });
    button.hidden = false; paint();
    if (standalone()) prepare().catch(() => {}); // warm up so the first tap starts listening at once
    return {
      busy: () => phase !== 'idle',
      // Back while listening cancels the take; it never leaves Search.
      cancel() { const s = session; if (phase === 'listening' && s) { s.cancel().catch(() => {}); reset('Voice search cancelled.'); } return true; },
    };
  } };
})();
