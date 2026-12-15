import * as THREE from 'three';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

function toTex(c, repeat = true, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function noiseFill(ctx, w, h, base, amount, rand) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (rand() - 0.5) * amount;
    d[i] = clamp(base[0] + n, 0, 255);
    d[i + 1] = clamp(base[1] + n, 0, 255);
    d[i + 2] = clamp(base[2] + n, 0, 255);
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

export function makeTextures() {
  const rand = mulberry32(1337);
  const tex = {};

  // ---- asphalt with lane markings (u across road, v along) ----
  {
    const [c, ctx] = canvas(256, 512);
    noiseFill(ctx, 256, 512, [38, 38, 40], 26, rand);
    // patches / cracks
    for (let i = 0; i < 40; i++) {
      ctx.fillStyle = `rgba(${rand() < 0.5 ? 20 : 55},${rand() < 0.5 ? 20 : 55},${rand() < 0.5 ? 22 : 55},${0.15 + rand() * 0.2})`;
      ctx.beginPath();
      ctx.ellipse(rand() * 256, rand() * 512, 6 + rand() * 30, 6 + rand() * 50, rand() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(10,10,10,0.6)';
    for (let i = 0; i < 12; i++) {
      ctx.lineWidth = 0.6 + rand();
      ctx.beginPath();
      let x = rand() * 256, y = rand() * 512;
      ctx.moveTo(x, y);
      for (let k = 0; k < 6; k++) { x += (rand() - 0.5) * 30; y += rand() * 25; ctx.lineTo(x, y); }
      ctx.stroke();
    }
    // edge lines (white, worn)
    const edge = (x) => {
      for (let y = 0; y < 512; y += 2) {
        ctx.fillStyle = `rgba(210,205,190,${0.55 + rand() * 0.35})`;
        ctx.fillRect(x, y, 6, 2);
      }
    };
    edge(14); edge(256 - 20);
    // center dashed yellow double
    for (let y = 0; y < 512; y += 2) {
      if ((y % 256) < 150) {
        ctx.fillStyle = `rgba(200,160,40,${0.55 + rand() * 0.35})`;
        ctx.fillRect(122, y, 4, 2);
        ctx.fillRect(130, y, 4, 2);
      }
    }
    tex.road = toTex(c);
  }

  // ---- gravel shoulder ----
  {
    const [c, ctx] = canvas(128, 128);
    noiseFill(ctx, 128, 128, [44, 40, 34], 40, rand);
    for (let i = 0; i < 300; i++) {
      const g = 30 + rand() * 50;
      ctx.fillStyle = `rgb(${g},${g * 0.95},${g * 0.85})`;
      ctx.fillRect(rand() * 128, rand() * 128, 1 + rand() * 2, 1 + rand() * 2);
    }
    tex.gravel = toTex(c);
  }

  // ---- forest floor ----
  {
    const [c, ctx] = canvas(256, 256);
    noiseFill(ctx, 256, 256, [20, 24, 16], 22, rand);
    for (let i = 0; i < 900; i++) {
      const r = rand();
      ctx.fillStyle = r < 0.5 ? `rgba(40,34,20,${0.3 + rand() * 0.4})` : `rgba(15,28,12,${0.3 + rand() * 0.4})`;
      ctx.beginPath();
      ctx.ellipse(rand() * 256, rand() * 256, 1 + rand() * 4, 1 + rand() * 2, rand() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
    tex.ground = toTex(c);
  }

  // ---- bark ----
  {
    const [c, ctx] = canvas(64, 256);
    noiseFill(ctx, 64, 256, [36, 28, 22], 30, rand);
    for (let i = 0; i < 40; i++) {
      ctx.strokeStyle = `rgba(10,8,6,${0.4 + rand() * 0.4})`;
      ctx.lineWidth = 1 + rand() * 2;
      ctx.beginPath();
      const x = rand() * 64;
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + (rand() - 0.5) * 10, 80, x + (rand() - 0.5) * 10, 160, x + (rand() - 0.5) * 8, 256);
      ctx.stroke();
    }
    tex.bark = toTex(c);
  }

  // ---- dashboard plastic ----
  {
    const [c, ctx] = canvas(128, 128);
    noiseFill(ctx, 128, 128, [26, 25, 25], 10, rand);
    tex.plastic = toTex(c);
  }

  // ---- seat fabric ----
  {
    const [c, ctx] = canvas(128, 128);
    noiseFill(ctx, 128, 128, [34, 30, 28], 18, rand);
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    for (let y = 0; y < 128; y += 16) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(128, y); ctx.stroke(); }
    tex.fabric = toTex(c);
  }

  // ---- windshield grime (alpha) ----
  {
    const [c, ctx] = canvas(512, 256);
    ctx.clearRect(0, 0, 512, 256);
    for (let i = 0; i < 420; i++) {
      const x = rand() * 512, y = rand() * 256, r = 0.5 + rand() * 1.8;
      ctx.fillStyle = `rgba(200,210,220,${0.04 + rand() * 0.1})`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    // wiper arcs
    ctx.strokeStyle = 'rgba(200,200,200,0.05)';
    ctx.lineWidth = 30;
    ctx.beginPath(); ctx.arc(160, 300, 190, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(380, 300, 190, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
    // dirt at bottom
    const g = ctx.createLinearGradient(0, 180, 0, 256);
    g.addColorStop(0, 'rgba(60,50,40,0)'); g.addColorStop(1, 'rgba(60,50,40,0.35)');
    ctx.fillStyle = g; ctx.fillRect(0, 180, 512, 76);
    tex.grime = toTex(c, false);
  }

  // ---- soft glow sprite ----
  {
    const [c, ctx] = canvas(64, 64);
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.25, 'rgba(255,255,255,0.5)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
    tex.glow = toTex(c, false);
  }

  // ---- monster skin (pale, slightly waxy) ----
  {
    const [c, ctx] = canvas(128, 128);
    noiseFill(ctx, 128, 128, [226, 222, 214], 14, rand);
    for (let i = 0; i < 30; i++) {
      ctx.strokeStyle = `rgba(120,110,140,${0.05 + rand() * 0.08})`;
      ctx.lineWidth = 0.5 + rand();
      ctx.beginPath();
      let x = rand() * 128, y = rand() * 128; ctx.moveTo(x, y);
      for (let k = 0; k < 5; k++) { x += (rand() - 0.5) * 20; y += (rand() - 0.5) * 20; ctx.lineTo(x, y); }
      ctx.stroke();
    }
    tex.skin = toTex(c);
  }

  // ---- flesh (inside the mouth) ----
  {
    const [c, ctx] = canvas(128, 128);
    noiseFill(ctx, 128, 128, [110, 14, 18], 40, rand);
    for (let i = 0; i < 60; i++) {
      ctx.strokeStyle = `rgba(${40 + rand() * 40},0,${rand() * 10},${0.4 + rand() * 0.4})`;
      ctx.lineWidth = 1 + rand() * 2;
      ctx.beginPath();
      let x = rand() * 128, y = rand() * 128; ctx.moveTo(x, y);
      for (let k = 0; k < 4; k++) { x += (rand() - 0.5) * 30; y += (rand() - 0.5) * 30; ctx.lineTo(x, y); }
      ctx.stroke();
    }
    tex.flesh = toTex(c);
  }

  return tex;
}

// Draw a road sign on a canvas texture.
export function signTexture(lines, opts = {}) {
  const [c, ctx] = canvas(512, 256);
  ctx.fillStyle = opts.bg || '#0d4a2a';
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#e8e8e0';
  ctx.lineWidth = 10;
  ctx.strokeRect(14, 14, 484, 228);
  ctx.fillStyle = '#ecebe2';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (lines.length === 1) {
    ctx.font = 'bold 110px Arial, sans-serif';
    ctx.fillText(lines[0], 256, 132);
  } else {
    ctx.font = 'bold 64px Arial, "Malgun Gothic", sans-serif';
    ctx.fillText(lines[0], 256, 90);
    ctx.font = 'bold 84px Arial, sans-serif';
    ctx.fillText(lines[1], 256, 180);
  }
  // grime
  const rand = mulberry32(lines.join('').length * 97 + 3);
  for (let i = 0; i < 120; i++) {
    ctx.fillStyle = `rgba(20,15,10,${rand() * 0.25})`;
    ctx.beginPath(); ctx.arc(rand() * 512, rand() * 256, 2 + rand() * 12, 0, Math.PI * 2); ctx.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function chevronTexture() {
  const [c, ctx] = canvas(128, 128);
  ctx.fillStyle = '#d8b018';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#111';
  ctx.beginPath();
  ctx.moveTo(30, 14); ctx.lineTo(70, 14); ctx.lineTo(104, 64); ctx.lineTo(70, 114); ctx.lineTo(30, 114); ctx.lineTo(64, 64);
  ctx.closePath(); ctx.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// red-rimmed warning triangle with an exclamation mark
export function warnTexture() {
  const [c, ctx] = canvas(128, 128);
  ctx.clearRect(0, 0, 128, 128);
  const tri = (inset) => {
    ctx.beginPath();
    ctx.moveTo(64, 8 + inset * 1.6); ctx.lineTo(122 - inset * 1.4, 118 - inset * 0.8); ctx.lineTo(6 + inset * 1.4, 118 - inset * 0.8);
    ctx.closePath();
  };
  ctx.fillStyle = '#e01810'; tri(0); ctx.fill();
  ctx.fillStyle = '#f2eee4'; tri(12); ctx.fill();
  ctx.fillStyle = '#111';
  ctx.fillRect(58, 46, 12, 40);
  ctx.fillRect(58, 92, 12, 11);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
