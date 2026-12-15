const KEY = 'backmirror.settings.v1';
const REC = 'backmirror.records.v1';

const DEFAULTS = {
  master: 0.8,
  sfx: 1.0,
  ambience: 0.8,
  sens: 1.0,
  invert: false,
  quality: 'medium',
  shake: true,
  reduceFlash: false,
  hud: true,
  lang: (navigator.language || 'ko').toLowerCase().startsWith('ko') ? 'ko' : 'en',
};

function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }
function store() { try { return window.localStorage; } catch { return null; } }

export const settings = { ...DEFAULTS, ...(safeParse(store()?.getItem(KEY)) || {}) };

export function saveSettings() { store()?.setItem(KEY, JSON.stringify(settings)); }

export const records = { endlessBest: 0, storyBest: 0, storyCleared: false, storyBestTime: 0, ...(safeParse(store()?.getItem(REC)) || {}) };

export function saveRecords() { store()?.setItem(REC, JSON.stringify(records)); }

export const QUALITY = {
  low: { pixelRatio: 0.75, mirrorRes: 0.5, sideMirrors: false, shadows: false, rain: 600, treeDensity: 0.6 },
  medium: { pixelRatio: 1.0, mirrorRes: 0.75, sideMirrors: true, shadows: false, rain: 1200, treeDensity: 0.85 },
  high: { pixelRatio: 1.5, mirrorRes: 1.0, sideMirrors: true, shadows: true, rain: 2000, treeDensity: 1.0 },
};
