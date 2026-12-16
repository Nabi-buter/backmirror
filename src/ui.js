import { settings, saveSettings, records } from './settings.js';
import { setLang, t, getLang } from './i18n.js';

const $ = (id) => document.getElementById(id);

export class UI {
  constructor(audio) {
    this.audio = audio;
    this.current = 'boot';
    this.returnTo = 'menu';
    this.hintTimer = 0;
    this.subTimer = 0;
    this.handlers = {};
    setLang(settings.lang);
    document.body.classList.toggle('nohud', !settings.hud);

    // hover / click sounds for every button
    document.querySelectorAll('.btn').forEach((b) => {
      b.addEventListener('mouseenter', () => this.audio.ui('hover'));
      b.addEventListener('click', () => this.audio.ui('click'));
    });
    document.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', () => {
      settings.lang = b.dataset.lang; saveSettings(); setLang(settings.lang); this._syncSettings();
    }));
    document.querySelectorAll('[data-back]').forEach((b) => b.addEventListener('click', () => this.show(this.returnTo)));

    this._bindSettings();
  }

  on(name, fn) { this.handlers[name] = fn; }
  emit(name, ...a) { this.handlers[name]?.(...a); }

  bindButtons() {
    const map = {
      'btn-boot': 'boot', 'btn-story': 'story', 'btn-endless': 'endless',
      'btn-resume': 'resume', 'btn-restart': 'restart', 'btn-quit': 'quit',
      'btn-retry': 'retry', 'btn-continue': 'continue', 'btn-over-menu': 'quit', 'btn-win-menu': 'quit', 'btn-win-endless': 'endless',
      't-pause': 'pauseTouch',
    };
    for (const [id, ev] of Object.entries(map)) $(id)?.addEventListener('click', () => this.emit(ev));
    $('btn-settings').addEventListener('click', () => { this.returnTo = 'menu'; this.show('settings'); });
    $('btn-howto').addEventListener('click', () => { this.returnTo = 'menu'; this.show('howto'); });
    $('btn-credits').addEventListener('click', () => { this.returnTo = 'menu'; this.show('credits'); });
    $('btn-pause-settings').addEventListener('click', () => { this.returnTo = 'pause'; this.show('settings'); });
    $('btn-pause-howto').addEventListener('click', () => { this.returnTo = 'pause'; this.show('howto'); });
  }

  show(name) {
    const ids = { boot: 'screen-boot', menu: 'screen-menu', settings: 'screen-settings', howto: 'screen-howto', credits: 'screen-credits',
      intro: 'screen-intro', hud: 'hud', pause: 'screen-pause', over: 'screen-over', win: 'screen-win', none: null };
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
    if (ids[name]) $(ids[name]).classList.add('active');
    this.current = name;
    $('touch').classList.toggle('visible', name === 'hud');
    if (name === 'menu') this.renderRecords();
    if (name === 'settings') this._syncSettings();
    if (ids[name] && name !== 'hud' && !('ontouchstart' in window)) setTimeout(() => {
      const first = [...$(ids[name]).querySelectorAll('.btn')].find((b) => b.offsetParent !== null);
      first?.focus({ preventScroll: true });
    }, 50);
  }

  fade(on) { $('fade').classList.toggle('on', on); }

  renderRecords() {
    const lines = [];
    if (records.storyCleared) lines.push(`✦ ${t('menu.storyCleared')} — ${fmtTime(records.storyBestTime)}`);
    else if (records.storyBest > 0) lines.push(`${t('menu.storyBest')}: ${(records.storyBest / 1000).toFixed(2)} km`);
    if (records.endlessBest > 0) lines.push(`${t('menu.bestEndless')}: ${(records.endlessBest / 1000).toFixed(2)} km`);
    $('records').innerHTML = lines.join('<br>');
  }

  // --------------------------------------------------------------- intro
  playIntro(lines, onDone) {
    const box = $('intro-text');
    box.innerHTML = '';
    const els = lines.map((l) => {
      const d = document.createElement('span');
      d.className = 'line' + (l.startsWith('!') ? ' red' : '');
      d.textContent = l.replace(/^!/, '');
      box.appendChild(d);
      return d;
    });
    this.show('intro');
    let i = 0;
    this._introDone = () => {
      if (!this._introDone) return;
      this._introDone = null;
      clearInterval(this._introTimer);
      onDone();
    };
    const step = () => {
      if (i < els.length) { els[i++].classList.add('show'); }
      else this._introDone?.();
    };
    step();
    this._introTimer = setInterval(step, 2100);
    $('screen-intro').onclick = () => this._introDone?.();
  }
  skipIntro() { this._introDone?.(); }

  // ----------------------------------------------------------------- HUD
  hud(data) {
    $('hud-dest').textContent = data.endless ? t('hud.endless') : t('hud.dest');
    $('hud-dist').textContent = data.endless ? `${(data.dist / 1000).toFixed(2)} km` : `${Math.max(0, data.remain / 1000).toFixed(2)} km`;
    // speed against the pace you must hold (the red mark sits at 60% of the bar)
    const kmh = Math.max(0, data.speed) * 3.6, safe = data.safe * 3.6;
    $('speed-num').textContent = Math.round(kmh);
    $('speed-fill').style.width = `${clamp01(kmh / (safe / 0.6)) * 100}%`;
    $('speed-mark').style.left = '60%';
    $('speedo').classList.toggle('slow', data.active && kmh < safe);
    const eye = $('hud-eye');
    eye.classList.toggle('on', data.watching || data.unwatched > 5);
    eye.classList.toggle('warn', !data.watching && data.unwatched > 5);
  }

  // 3, 2, 1, GO (with the controls under the numbers until the light goes)
  count(text, go = false, keys) {
    const box = $('hud-count'), num = $('count-num');
    if (keys !== undefined) $('count-keys').textContent = keys;
    num.textContent = text;
    num.classList.toggle('go', go);
    num.classList.remove('pop'); void num.offsetWidth; num.classList.add('pop');
    box.classList.add('show');
    $('count-keys').style.display = go ? 'none' : '';
    this.hintTimer = go ? 0.9 : 99;
  }

  pace(p) {
    const L = $('pace-l'), R = $('pace-r');
    const cols = ['', '#7fd36a', '#e8c040', '#ff7a20', '#ff2a1a'];
    const rates = ['', '1s', '.7s', '.45s', '.25s'];
    for (const [el, d] of [[L, -1], [R, 1]]) {
      const on = p.dir === d;
      el.className = `pace-lamp ${d < 0 ? 'left' : 'right'}${on ? ` on s${p.sev}` : ''}`;
      if (on) { el.style.setProperty('--pc', cols[p.sev]); el.style.setProperty('--pr', rates[p.sev]); }
    }
    $('pace-dist').textContent = p.dir === 0 ? '—' : p.dist > 0 ? `${Math.round(p.dist / 10) * 10} m` : '';
  }

  sub(text, dur = 3) {
    const el = $('hud-sub');
    el.textContent = text;
    el.classList.add('show');
    this.subTimer = dur;
  }

  tick(dt) {
    if (this.hintTimer > 0) { this.hintTimer -= dt; if (this.hintTimer <= 0) $('hud-count').classList.remove('show'); }
    if (this.subTimer > 0) { this.subTimer -= dt; if (this.subTimer <= 0) $('hud-sub').classList.remove('show'); }
  }

  clearHud() {
    this.hintTimer = this.subTimer = 0;
    $('hud-count').classList.remove('show');
    this.pace({ dir: 0, sev: 0, dist: 0 });
    $('hud-sub').classList.remove('show');
  }

  // ----------------------------------------------------------- end screens
  gameOver(stats) {
    const cont = $('btn-continue');
    cont.style.display = stats.checkpoint ? '' : 'none';
    if (stats.checkpoint) $('continue-km').textContent = `(${(stats.checkpoint / 1000).toFixed(0)} km)`;
    const subs = t('over.subs');
    $('over-sub').textContent = subs[Math.floor(Math.random() * subs.length)];
    const rows = [
      `${t('over.distance')}: ${(stats.dist / 1000).toFixed(2)} km`,
      `${t('over.time')}: ${fmtTime(stats.time)}`,
    ];
    if (!stats.endless) rows.push(`${t('over.remain')}: ${(Math.max(0, stats.remain) / 1000).toFixed(2)} km`);
    if (stats.continues) rows.push(`${t('over.continues')}: ${stats.continues}`);
    else rows.push(`${t('over.best')}: ${(stats.best / 1000).toFixed(2)} km ${stats.newBest ? `<span class="new">— ${t('over.newbest')}</span>` : ''}`);
    $('over-stats').innerHTML = rows.join('<br>');
    this.show('over');
  }

  win(stats) {
    $('win-stats').innerHTML = [
      `${t('over.time')}: ${fmtTime(stats.time)}${stats.newBest ? ` <span class="new">— ${t('over.newbest')}</span>` : ''}`,
      `${t('over.distance')}: ${(stats.dist / 1000).toFixed(2)} km`,
      ...(stats.continues ? [`${t('over.continues')}: ${stats.continues}`] : []),
    ].join('<br>');
    this.show('win');
  }

  // ------------------------------------------------------------ settings
  _bindSettings() {
    const bindRange = (id, key) => $(id).addEventListener('input', (e) => { settings[key] = parseFloat(e.target.value); saveSettings(); this.emit('settings'); });
    bindRange('set-master', 'master'); bindRange('set-sfx', 'sfx'); bindRange('set-amb', 'ambience'); bindRange('set-sens', 'sens');
    const bindCheck = (id, key) => $(id).addEventListener('change', (e) => { settings[key] = e.target.checked; saveSettings(); this.emit('settings'); });
    bindCheck('set-invert', 'invert'); bindCheck('set-shake', 'shake'); bindCheck('set-flash', 'reduceFlash'); bindCheck('set-hud', 'hud');
    $('set-hud').addEventListener('change', () => document.body.classList.toggle('nohud', !settings.hud));
    $('set-quality').addEventListener('change', (e) => { settings.quality = e.target.value; saveSettings(); this.emit('settings'); });
    $('set-lang').addEventListener('change', (e) => { settings.lang = e.target.value; saveSettings(); setLang(settings.lang); this.emit('settings'); });
  }

  _syncSettings() {
    $('set-master').value = settings.master; $('set-sfx').value = settings.sfx; $('set-amb').value = settings.ambience;
    $('set-sens').value = settings.sens; $('set-invert').checked = settings.invert; $('set-shake').checked = settings.shake;
    $('set-flash').checked = settings.reduceFlash; $('set-hud').checked = settings.hud;
    $('set-quality').value = settings.quality; $('set-lang').value = getLang();
    document.body.classList.toggle('nohud', !settings.hud);
  }
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

export function fmtTime(s) {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}
