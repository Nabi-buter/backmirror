import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, clamp, smoothstep, signTexture, chevronTexture, warnTexture } from './util.js';
import { t } from './i18n.js';

export const DS = 2;                 // metres between centreline samples
export const ROAD_HALF = 4;          // asphalt half width (two lanes)
export const SHOULDER = 5.6;         // beyond this you are off-road
export const WALL = 9.2;             // the treeline: hard collision
const CS = 50;                       // samples per chunk (100 m)
const CHUNK_LEN = CS * DS;
const KEEP_BEHIND = 2;               // chunks kept behind the player (mirror view)
const BUILD_AHEAD = 4;               // chunks built ahead

const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

export class Road {
  constructor(scene, tex, opts) {
    this.scene = scene;
    this.tex = tex;
    this.seed = opts.seed;
    this.goal = opts.goal;            // metres, or Infinity for endless
    this.treeDensity = opts.treeDensity ?? 1;
    this.endless = !isFinite(this.goal);
    this.start = opts.start ?? 0;
    const r = mulberry32(this.seed);
    this.ph = [r() * 100, r() * 100, r() * 100, r() * 100, r() * 100];
    this.sign = r() < 0.5 ? 1 : -1;

    this.xs = [0]; this.zs = [0]; this.hs = [0]; this.ks = [0];
    this.chunks = new Map();
    this.group = new THREE.Group();
    scene.add(this.group);
    this.hazardTime = 0;

    this._initShared();
    this.ensureSamples(CHUNK_LEN * (BUILD_AHEAD + 2));

    // The destination's light exists from the start (switched off) so that turning it on
    // later does not change the scene's light count and force every shader to recompile.
    if (!this.endless) {
      this.stationLight = new THREE.PointLight(0xfff0d0, 0, 60, 1.5);
      this.stationLight.position.copy(this.pointAt(this.goal, 12));
      this.stationLight.position.y = 4.3;
      this.group.add(this.stationLight);
    }
  }

  // ------------------------------------------------------------------ curve
  curvature(s) {
    const p = this.ph;
    const diff = this.endless ? 0.5 + 0.5 * clamp(s / 6000, 0, 1.2) : 0.45 + 0.55 * clamp(s / 5000, 0, 1);
    let shape = 0.62 * Math.sin(s / 170 + p[0]) + 0.38 * Math.sin(s / 71 + p[1]) + 0.22 * Math.sin(s / 37 + p[2]);
    shape = clamp(shape, -1, 1);
    // gate: alternate between straights and winding stretches
    const gate = smoothstep(-0.35, 0.35, Math.sin(s / 260 + p[3]));
    const intro = smoothstep(this.start + 60, this.start + 260, s);
    // near the destination the road calms down
    const outro = this.endless ? 1 : 1 - smoothstep(this.goal - 400, this.goal - 150, s);
    return this.sign * shape * gate * intro * outro * diff * (1 / 52);
  }

  ensureSamples(maxS) {
    const xs = this.xs, zs = this.zs, hs = this.hs, ks = this.ks;
    while ((xs.length - 1) * DS < maxS) {
      const i = xs.length - 1;
      const s = i * DS;
      const k = this.curvature(s);
      const h = hs[i] + k * DS;
      const hm = (hs[i] + h) * 0.5;
      xs.push(xs[i] + Math.sin(hm) * DS);
      zs.push(zs[i] + Math.cos(hm) * DS);
      hs.push(h);
      ks.push(this.curvature(s + DS));
    }
  }

  // world point at road distance s and lateral offset (positive = right)
  pointAt(s, lat, out = new THREE.Vector3()) {
    s = Math.max(0, s);
    this.ensureSamples(s + DS * 2);
    const f = s / DS;
    const i = Math.floor(f);
    const tt = f - i;
    const x = this.xs[i] + (this.xs[i + 1] - this.xs[i]) * tt;
    const z = this.zs[i] + (this.zs[i + 1] - this.zs[i]) * tt;
    const h = this.hs[i] + (this.hs[i + 1] - this.hs[i]) * tt;
    out.set(x - Math.cos(h) * lat, 0, z + Math.sin(h) * lat);
    return out;
  }

  headingAt(s) {
    s = Math.max(0, s);
    this.ensureSamples(s + DS * 2);
    const f = s / DS, i = Math.floor(f), tt = f - i;
    return this.hs[i] + (this.hs[i + 1] - this.hs[i]) * tt;
  }

  // nearest road coordinates for a world position
  project(x, z, hint = 0) {
    const n = this.xs.length - 2;
    let best = clamp(hint | 0, 0, n), bestD = Infinity;
    const lo = clamp(best - 20, 0, n), hi = clamp(best + 20, 0, n);
    for (let i = lo; i <= hi; i++) {
      const dx = x - this.xs[i], dz = z - this.zs[i];
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = i; }
    }
    const h = this.hs[best];
    const dx = x - this.xs[best], dz = z - this.zs[best];
    const along = dx * Math.sin(h) + dz * Math.cos(h);
    const lateral = -dx * Math.cos(h) + dz * Math.sin(h);
    return { s: best * DS + along, lateral, index: best };
  }

  // strongest curvature in a window ahead (for warnings / AI)
  curveAhead(s, from = 30, to = 130) {
    let m = 0;
    for (let d = from; d <= to; d += DS * 2) m = Math.max(m, Math.abs(this.curvature(s + d)));
    return m;
  }

  // ---------------------------------------------------------------- shared
  _initShared() {
    const tex = this.tex;
    const roadTex = tex.road.clone(); roadTex.needsUpdate = true;
    this.mat = {
      road: new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.62, metalness: 0.05, color: 0xbbbbbb }),
      gravel: new THREE.MeshLambertMaterial({ map: tex.gravel, color: 0x9a9080 }),
      pine: new THREE.MeshLambertMaterial({ color: 0x0f1a12, flatShading: true }),
      trunk: new THREE.MeshLambertMaterial({ map: tex.bark, color: 0x6a5a4c }),
      dead: new THREE.MeshLambertMaterial({ map: tex.bark, color: 0x4a4440 }),
      post: new THREE.MeshLambertMaterial({ color: 0x8a8a84 }),
      reflector: new THREE.MeshBasicMaterial({ color: 0x9a8a50 }),
      reflectorR: new THREE.MeshBasicMaterial({ color: 0x8a2020 }),
      pole: new THREE.MeshLambertMaterial({ map: tex.bark, color: 0x5a4a3a }),
      wire: new THREE.LineBasicMaterial({ color: 0x080808 }),
      metal: new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.5, metalness: 0.7 }),
      log: new THREE.MeshLambertMaterial({ map: tex.bark, color: 0x7a6a58 }),
      rock: new THREE.MeshLambertMaterial({ color: 0x4a4844, flatShading: true }),
      wreck: new THREE.MeshStandardMaterial({ color: 0x2a3a44, roughness: 0.55, metalness: 0.6 }),
      wreckDark: new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.3, metalness: 0.2 }),
      rust: new THREE.MeshLambertMaterial({ color: 0x4a2a18 }),
      hazard: new THREE.MeshBasicMaterial({ color: 0xff8a10 }),
      // road flares in front of every obstacle: unfogged, so they read from far away
      flare: new THREE.SpriteMaterial({ map: tex.glow, color: 0xff2a10, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
      flareCore: new THREE.MeshBasicMaterial({ color: 0xff5030, fog: false }),
      warn: new THREE.MeshBasicMaterial({ map: warnTexture(), transparent: true, alphaTest: 0.3, side: THREE.DoubleSide }),
      chevron: new THREE.MeshBasicMaterial({ map: chevronTexture(), color: 0x9a9a9a }),
    };

    // pine: stacked cones, local origin at the base
    const cones = [];
    const layers = 5;
    for (let i = 0; i < layers; i++) {
      const r = 2.3 * (1 - i / layers) + 0.35;
      const g = new THREE.ConeGeometry(r, 3.4, 7, 1, false);
      g.translate(0, 2.4 + i * 1.75, 0);
      cones.push(g);
    }
    this.geo = {};
    this.geo.pine = mergeGeometries(cones.map((g) => g.toNonIndexed()));
    this.geo.trunk = new THREE.CylinderGeometry(0.16, 0.28, 3.2, 6).translate(0, 1.6, 0);
    // dead tree with branches
    const dparts = [new THREE.CylinderGeometry(0.1, 0.32, 11, 6).translate(0, 5.5, 0)];
    const dr = mulberry32(99);
    for (let i = 0; i < 7; i++) {
      const len = 1.5 + dr() * 3;
      const b = new THREE.CylinderGeometry(0.03, 0.09, len, 4).translate(0, len / 2, 0);
      b.rotateZ(0.6 + dr() * 0.7);
      b.rotateY(dr() * Math.PI * 2);
      b.translate(0, 4 + dr() * 6, 0);
      dparts.push(b);
    }
    this.geo.dead = mergeGeometries(dparts.map((g) => g.toNonIndexed()));
    this.geo.post = new THREE.BoxGeometry(0.1, 1.1, 0.1).translate(0, 0.55, 0);
    this.geo.reflector = new THREE.BoxGeometry(0.11, 0.18, 0.02).translate(0, 0.92, -0.06);
    const pole = new THREE.CylinderGeometry(0.12, 0.16, 9, 6).translate(0, 4.5, 0);
    const bar = new THREE.BoxGeometry(2.2, 0.12, 0.12).translate(0, 8.4, 0);
    this.geo.pole = mergeGeometries([pole.toNonIndexed(), bar.toNonIndexed()]);

    const mk = (geo, mat, n, shadow = false) => {
      const m = new THREE.InstancedMesh(geo, mat, n);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = shadow;
      this.group.add(m);
      return m;
    };
    this.inst = {
      pine: mk(this.geo.pine, this.mat.pine, 3000, true),
      trunk: mk(this.geo.trunk, this.mat.trunk, 3000),
      dead: mk(this.geo.dead, this.mat.dead, 800, true),
      post: mk(this.geo.post, this.mat.post, 400),
      reflL: mk(this.geo.reflector, this.mat.reflector, 200),
      reflR: mk(this.geo.reflector, this.mat.reflectorR, 200),
      pole: mk(this.geo.pole, this.mat.pole, 120),
    };

    // obstacle prototypes
    this.geo.log = new THREE.CylinderGeometry(0.32, 0.38, 4.0, 8).rotateZ(Math.PI / 2);
    this.geo.rock = new THREE.DodecahedronGeometry(0.6, 0);
    this.geo.flare = new THREE.CylinderGeometry(0.035, 0.035, 0.3, 5).translate(0, 0.15, 0);
    this.geo.warn = new THREE.PlaneGeometry(0.95, 0.85);
    this.geo.signPost = new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6).translate(0, 1.3, 0);
    this.geo.chevron = new THREE.PlaneGeometry(0.75, 0.75);

    // ground plane follows the player
    const gtex = tex.ground;
    gtex.repeat.set(200, 200);
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(800, 800),
      new THREE.MeshLambertMaterial({ map: gtex, color: 0x6a6a60 })
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.group.add(this.ground);
  }

  // --------------------------------------------------------------- chunks
  update(carS, carPos, dt) {
    this.hazardTime += dt;
    const blink = (Math.sin(this.hazardTime * 7) > 0) ? 1 : 0.08;
    this.mat.hazard.color.setRGB(1 * blink, 0.55 * blink, 0.06 * blink);
    
    const cur = Math.floor(carS / CHUNK_LEN);
    const want = new Set();
    for (let c = Math.max(0, cur - KEEP_BEHIND); c <= cur + BUILD_AHEAD; c++) want.add(c);
    let changed = false;
    for (const c of want) if (!this.chunks.has(c)) { this._buildChunk(c); changed = true; }
    for (const [c, ch] of this.chunks) if (!want.has(c)) { this._disposeChunk(ch); this.chunks.delete(c); changed = true; }
    if (changed) this._rebuildInstances();

    // flares sputter
    this.mat.flare.opacity = 0.75 + 0.25 * Math.sin(this.hazardTime * 23) * Math.sin(this.hazardTime * 7.3);

    // ground follows
    const gx = Math.round(carPos.x / 8) * 8, gz = Math.round(carPos.z / 8) * 8;
    this.ground.position.set(gx, -0.02, gz);
    this.ground.material.map.offset.set((gx / 4) % 1, (-gz / 4) % 1);
  }

  _ribbon(i0, i1, latA, latB, y, uA, uB, vScale) {
    const rows = i1 - i0 + 1;
    const pos = new Float32Array(rows * 2 * 3);
    const uv = new Float32Array(rows * 2 * 2);
    const nor = new Float32Array(rows * 2 * 3);
    const idx = [];
    for (let r = 0; r < rows; r++) {
      const i = i0 + r;
      const h = this.hs[i], cx = this.xs[i], cz = this.zs[i];
      const rx = -Math.cos(h), rz = Math.sin(h);
      pos.set([cx + rx * latA, y, cz + rz * latA, cx + rx * latB, y, cz + rz * latB], r * 6);
      const v = (i * DS) / vScale;
      uv.set([uA, v, uB, v], r * 4);
      nor.set([0, 1, 0, 0, 1, 0], r * 6);
      if (r < rows - 1) {
        const a = r * 2, b = a + 1, c = a + 2, d = a + 3;
        idx.push(a, b, c, b, d, c);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  _buildChunk(c) {
    const i0 = c * CS, i1 = i0 + CS;
    this.ensureSamples((i1 + 2) * DS);
    const s0 = i0 * DS;
    const rng = mulberry32((this.seed * 7919 + c * 104729) >>> 0);
    const ch = { c, meshes: [], trees: [], dead: [], posts: [], reflL: [], reflR: [], poles: [], obstacles: [], disposables: [] };
    const add = (m) => { this.group.add(m); ch.meshes.push(m); return m; };

    // surfaces
    const road = add(new THREE.Mesh(this._ribbon(i0, i1, -ROAD_HALF - 0.4, ROAD_HALF + 0.4, 0.02, 0, 1, 16), this.mat.road));
    road.receiveShadow = true;
    const shL = add(new THREE.Mesh(this._ribbon(i0, i1, -SHOULDER - 1.8, -ROAD_HALF - 0.4, 0.01, 0, 2, 4), this.mat.gravel));
    const shR = add(new THREE.Mesh(this._ribbon(i0, i1, ROAD_HALF + 0.4, SHOULDER + 1.8, 0.01, 0, 2, 4), this.mat.gravel));
    shL.receiveShadow = shR.receiveShadow = true;
    ch.disposables.push(road.geometry, shL.geometry, shR.geometry);

    const place = (s, lat, rotY, scale, list, sy = scale) => {
      const p = this.pointAt(s, lat, _v);
      _q.setFromAxisAngle(_up, rotY);
      _s.set(scale, sy, scale);
      list.push(new THREE.Matrix4().compose(p.clone(), _q.clone(), _s.clone()));
    };

    // forest
    const nTrees = Math.round(150 * this.treeDensity);
    const nearStation = !this.endless && Math.abs(s0 + CHUNK_LEN / 2 - this.goal) < 140;
    for (let k = 0; k < nTrees; k++) {
      const s = s0 + rng() * CHUNK_LEN;
      const side = rng() < 0.5 ? -1 : 1;
      let lat = WALL + 0.6 + Math.pow(rng(), 1.6) * 55;
      if (nearStation && side > 0 && lat < 40) continue;
      if (side < 0 && Math.abs(lat - 12) < 1.2) lat += 2.5; // keep the power line corridor clear
      const sc = 0.75 + rng() * 0.7;
      if (rng() < 0.16) place(s, side * lat, rng() * 6.28, sc, ch.dead);
      else place(s, side * lat, rng() * 6.28, sc, ch.trees, sc * (0.9 + rng() * 0.4));
    }

    // delineator posts every 25 m (amber left, red right as seen driving)
    for (let s = Math.ceil(s0 / 25) * 25; s < s0 + CHUNK_LEN; s += 25) {
      const h = this.headingAt(s);
      place(s, -SHOULDER, h, 1, ch.posts); place(s, -SHOULDER, h, 1, ch.reflL);
      place(s, SHOULDER, h, 1, ch.posts); place(s, SHOULDER, h, 1, ch.reflR);
    }

    // power line on the left
    const poleS = [];
    for (let s = Math.ceil(s0 / 40) * 40; s < s0 + CHUNK_LEN + 40; s += 40) poleS.push(s);
    for (const s of poleS) if (s < s0 + CHUNK_LEN) place(s, -12, this.headingAt(s) + Math.PI / 2, 1, ch.poles);
    {
      const pts = [];
      for (let j = 0; j < poleS.length - 1; j++) {
        for (const off of [-1, 1]) {
          const segs = 8;
          for (let k = 0; k < segs; k++) {
            for (const kk of [k, k + 1]) {
              const tt = kk / segs;
              const s = poleS[j] + (poleS[j + 1] - poleS[j]) * tt;
              const p = this.pointAt(s, -12 + off * 1.0, new THREE.Vector3());
              p.y = 8.35 - Math.sin(tt * Math.PI) * 1.4;
              pts.push(p.x, p.y, p.z);
            }
          }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      add(new THREE.LineSegments(g, this.mat.wire));
      ch.disposables.push(g);
    }

    // distance signs every 1000 m
    for (let s = this.start + Math.ceil((s0 - this.start) / 1000) * 1000; s < s0 + CHUNK_LEN; s += 1000) {
      if (s < this.start + 100 || s < s0) continue;
      let lines;
      if (this.endless) lines = ['ROUTE 13', `${Math.round((s - this.start) / 1000)} km`];
      else {
        const remain = (this.goal - s) / 1000;
        if (remain < 0.5) continue;
        lines = [t('sign.dest'), `${remain.toFixed(0)} km`];
      }
      const signTex = signTexture(lines);
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2), new THREE.MeshLambertMaterial({ map: signTex }));
      const back = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2), this.mat.post);
      back.rotation.y = Math.PI;
      const grp = new THREE.Group();
      plate.position.y = 2.6; back.position.y = 2.6; back.position.z = -0.01;
      const p1 = new THREE.Mesh(this.geo.signPost, this.mat.metal); p1.position.x = -0.9;
      const p2 = new THREE.Mesh(this.geo.signPost, this.mat.metal); p2.position.x = 0.9;
      grp.add(plate, back, p1, p2);
      grp.position.copy(this.pointAt(s, SHOULDER + 1.2));
      grp.rotation.y = this.headingAt(s) + Math.PI;
      add(grp);
      ch.disposables.push(signTex, plate.geometry, plate.material, back.geometry);
    }

    // chevrons on sharp curves (outer side)
    let lastChev = -1e9;
    for (let i = i0; i < i1; i++) {
      const s = i * DS;
      const k = this.ks[i];
      if (Math.abs(k) > 1 / 95 && s - lastChev > 14) {
        lastChev = s;
        const outer = k > 0 ? 1 : -1;
        const grp = new THREE.Group();
        const plate = new THREE.Mesh(this.geo.chevron, this.mat.chevron);
        plate.position.y = 1.5;
        plate.scale.x = k > 0 ? -1 : 1;
        const post = new THREE.Mesh(this.geo.signPost, this.mat.metal);
        post.scale.y = 0.55;
        grp.add(plate, post);
        grp.position.copy(this.pointAt(s, outer * (SHOULDER + 0.9)));
        grp.rotation.y = this.headingAt(s) + Math.PI;
        add(grp);
      }
    }

    // ---- gameplay objects ----

    // Obstacles are spaced out (never two in a row), only placed where the road runs
    // straight for a good stretch before them, block one lane, and are announced by a
    // warning sign and burning flares you can see well before the headlights reach them.
    // The plan is fixed per road, so a chunk rebuilt after a checkpoint gets the same ones.
    this._planObstacles(s0 + CHUNK_LEN);
    for (const o of this.obsPlan) {
      if (o.s < s0 || o.s >= s0 + CHUNK_LEN) continue;
      const orng = mulberry32(o.seed);
      if (o.kind === 'log') this._addLog(ch, o.s, o.lane, orng);
      else if (o.kind === 'wreck') this._addWreck(ch, o.s, o.lane, orng);
      else this._addRocks(ch, o.s, o.lane, orng);
      this._addWarning(ch, o.s, o.lane);
    }

    // destination
    if (!this.endless && this.goal >= s0 && this.goal < s0 + CHUNK_LEN) this._addStation(ch);

    this.chunks.set(c, ch);
  }

  _addLog(ch, s, lane, rng) {
    const m = new THREE.Mesh(this.geo.log, this.mat.log);
    const lat = lane * 2.4;
    m.position.copy(this.pointAt(s, lat)); m.position.y = 0.36;
    m.rotation.y = this.headingAt(s) + (rng() - 0.5) * 0.3;
    m.castShadow = true;
    this.group.add(m); ch.meshes.push(m);
    // a few broken branches
    for (let i = 0; i < 3; i++) {
      const b = new THREE.Mesh(this.geo.signPost, this.mat.log);
      b.scale.set(1.5, 0.4 + rng() * 0.4, 1.5);
      b.position.copy(this.pointAt(s + (rng() - 0.5) * 1.2, lat + (rng() - 0.5) * 2.4)); b.position.y = 0.4;
      b.rotation.set(rng() * 2 - 1, rng() * 6, rng() * 2 - 1);
      this.group.add(b); ch.meshes.push(b);
    }
    ch.obstacles.push({ s, lat0: lat - 1.9, lat1: lat + 1.9, len: 0.8, hit: false, type: 'log' });
  }

  _addWreck(ch, s, lane, rng) {
    const grp = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.7, 4.3), this.mat.wreck);
    body.position.y = 0.6;
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.6, 2.2), this.mat.wreckDark);
    cab.position.set(0, 1.2, -0.3);
    grp.add(body, cab);
    for (const [x, z] of [[-0.85, 1.4], [0.85, 1.4], [-0.85, -1.4], [0.85, -1.4]]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.25, 10).rotateZ(Math.PI / 2), this.mat.wreckDark);
      w.position.set(x, 0.3, z); grp.add(w);
      ch.disposables.push(w.geometry);
    }
    // hazard lights at the back (facing the player)
    for (const x of [-0.7, 0.7]) {
      const h = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.12, 0.05), this.mat.hazard);
      h.position.set(x, 0.75, -2.17); grp.add(h);
      ch.disposables.push(h.geometry);
    }
    const lat = lane * (2.2 + rng() * 0.5);
    grp.position.copy(this.pointAt(s, lat));
    const yaw = (rng() - 0.5) * 0.5;
    grp.rotation.y = this.headingAt(s) + yaw;
    grp.rotation.z = (rng() - 0.5) * 0.08;
    body.castShadow = cab.castShadow = true;
    this.group.add(grp); ch.meshes.push(grp);
    ch.disposables.push(body.geometry, cab.geometry);
    const half = 1.1 + Math.abs(Math.sin(yaw)) * 1.5;
    ch.obstacles.push({ s, lat0: lat - half, lat1: lat + half, len: 2.4, hit: false, type: 'wreck' });
  }

  _addRocks(ch, s, lane, rng) {
    const lat = lane * 2.4;
    for (let i = 0; i < 5; i++) {
      const m = new THREE.Mesh(this.geo.rock, this.mat.rock);
      const sc = 0.4 + rng() * 0.8;
      m.scale.set(sc, sc * 0.7, sc);
      m.position.copy(this.pointAt(s + (rng() - 0.5) * 3, lat + (rng() - 0.5) * 2.4)); m.position.y = sc * 0.3;
      m.rotation.set(rng() * 3, rng() * 3, rng() * 3);
      m.castShadow = true;
      this.group.add(m); ch.meshes.push(m);
    }
    ch.obstacles.push({ s, lat0: lat - 1.8, lat1: lat + 1.8, len: 1.8, hit: false, type: 'rocks' });
  }

  _planObstacles(upto) {
    if (!this.obsPlan) { this.obsPlan = []; this.obsRng = mulberry32((this.seed * 31 + 7) >>> 0); this.nextObs = this.start + 520; }
    const rng = this.obsRng;
    while (this.nextObs < upto) {
      const s = this.nextObs;
      if (!this.endless && s > this.goal - 250) { this.nextObs = Infinity; break; }
      let ok = true;
      for (let d = -130; d <= 15; d += 5) if (Math.abs(this.curvature(s + d)) > 1 / 260) { ok = false; break; }
      if (!ok) { this.nextObs += 25; continue; }   // not here: try a bit further on
      const r = rng();
      this.obsPlan.push({ s, kind: r < 0.45 ? 'log' : r < 0.75 ? 'wreck' : 'rocks', lane: rng() < 0.5 ? -1 : 1, seed: (rng() * 1e9) | 0 });
      const prog = this.endless ? clamp((s - this.start) / 9000, 0, 1) : clamp((s - this.start) / (this.goal - this.start), 0, 1);
      this.nextObs += (this.endless ? 480 - 280 * prog : 480 - 220 * prog) + rng() * 160;
    }
  }

  _addWarning(ch, s, lane) {
    const h = this.headingAt(s);
    // a row of flares across the blocked lane, a few metres before the obstacle
    for (let i = 0; i < 3; i++) {
      const fs = s - 7 - i * 1.5, fl = lane * (1.2 + i * 1.3);
      const p = this.pointAt(fs, fl);
      const core = new THREE.Mesh(this.geo.flare, this.mat.flareCore);
      core.position.copy(p);
      const glow = new THREE.Sprite(this.mat.flare);
      glow.position.set(p.x, 0.4, p.z); glow.scale.set(2.3, 2.3, 1);
      this.group.add(core, glow); ch.meshes.push(core, glow);
    }
    // warning triangle on the shoulder further back
    const ws = s - 75;
    const sign = new THREE.Group();
    const plate = new THREE.Mesh(this.geo.warn, this.mat.warn);
    plate.position.y = 2.0;
    const post = new THREE.Mesh(this.geo.signPost, this.mat.metal);
    post.scale.y = 0.65;
    sign.add(plate, post);
    sign.position.copy(this.pointAt(ws, lane * (SHOULDER + 0.6)));
    sign.rotation.y = h + Math.PI;
    this.group.add(sign); ch.meshes.push(sign);
  }

  _addStation(ch) {
    const s = this.goal;
    const grp = new THREE.Group();
    const h = this.headingAt(s);
    grp.position.copy(this.pointAt(s, 15));
    grp.rotation.y = h;
    const white = new THREE.MeshLambertMaterial({ color: 0xd8d4c8 });
    const lightMat = new THREE.MeshBasicMaterial({ color: 0xfff6e0 });
    const red = new THREE.MeshLambertMaterial({ color: 0x8a1414, emissive: 0x400000 });
    // forecourt
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(26, 34), new THREE.MeshStandardMaterial({ color: 0x3a3a3a, roughness: 0.8 }));
    pad.rotation.x = -Math.PI / 2; pad.position.set(-2, 0.03, 0); pad.receiveShadow = true;
    grp.add(pad);
    // canopy
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(12, 0.8, 16), white);
    canopy.position.set(-3, 5.2, 0); grp.add(canopy);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(12.1, 0.3, 16.1), red);
    stripe.position.set(-3, 5.2, 0); grp.add(stripe);
    const under = new THREE.Mesh(new THREE.PlaneGeometry(11, 15), lightMat);
    under.rotation.x = Math.PI / 2; under.position.set(-3, 4.79, 0); grp.add(under);
    for (const [x, z] of [[-7, -6], [1, -6], [-7, 6], [1, 6]]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.5, 4.8, 0.5), white);
      p.position.set(x, 2.4, z); grp.add(p);
    }
    // pumps
    for (const z of [-3, 3]) {
      const pump = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.7, 1.2), red);
      pump.position.set(-3, 0.85, z); grp.add(pump);
    }
    // shop
    const shop = new THREE.Mesh(new THREE.BoxGeometry(8, 4, 12), white);
    shop.position.set(9, 2, 0); grp.add(shop);
    const win = new THREE.Mesh(new THREE.PlaneGeometry(10, 2.2), new THREE.MeshBasicMaterial({ color: 0xffe8b0 }));
    win.position.set(4.99, 1.7, 0); win.rotation.y = -Math.PI / 2; grp.add(win);
    // 24H sign
    const signTex = signTexture(['24H'], { bg: '#8a1010' });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(3, 1.5), new THREE.MeshBasicMaterial({ map: signTex }));
    sign.position.set(-9, 7.5, -9); sign.rotation.y = Math.PI; grp.add(sign);
    const signPole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 7), this.mat.metal);
    signPole.position.set(-9, 3.5, -8.9); grp.add(signPole);
    if (this.stationLight) this.stationLight.intensity = 220;
    // halo that reads through the fog from far away
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex.glow, color: 0xffd9a0, transparent: true, opacity: 0.55, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
    halo.position.set(-3, 5, 0); halo.scale.set(34, 22, 1);
    grp.add(halo);
    ch.disposables.push(halo.material);
    this.group.add(grp); ch.meshes.push(grp);
  }

  _disposeChunk(ch) {
    for (const m of ch.meshes) this.group.remove(m);
    for (const d of ch.disposables) d.dispose?.();
  }

  _rebuildInstances() {
    const fill = (inst, key) => {
      let n = 0;
      for (const ch of this.chunks.values()) {
        for (const m of ch[key]) { if (n >= inst.instanceMatrix.count) break; inst.setMatrixAt(n++, m); }
      }
      inst.count = n;
      inst.instanceMatrix.needsUpdate = true;
    };
    fill(this.inst.pine, 'trees');
    fill(this.inst.trunk, 'trees');
    fill(this.inst.dead, 'dead');
    fill(this.inst.post, 'posts');
    fill(this.inst.reflL, 'reflL');
    fill(this.inst.reflR, 'reflR');
    fill(this.inst.pole, 'poles');
  }

  // check obstacle collisions in a road-space window
  collide(s, lat, halfWidth = 0.8, halfLen = 2.2) {
    for (const ch of this.chunks.values()) {
      for (const o of ch.obstacles) {
        if (o.hit) continue;
        if (Math.abs(o.s - s) < o.len + halfLen && lat + halfWidth > o.lat0 && lat - halfWidth < o.lat1) {
          o.hit = true;
          return o;
        }
      }
    }
    return null;
  }

  dispose() {
    for (const ch of this.chunks.values()) this._disposeChunk(ch);
    this.chunks.clear();
    this.scene.remove(this.group);
    for (const g of Object.values(this.geo)) g.dispose();
    for (const m of Object.values(this.mat)) { m.map && m.map !== this.tex.gravel && m.map !== this.tex.bark && m.map !== this.tex.glow && m.map.dispose(); m.dispose(); }
    for (const i of Object.values(this.inst)) i.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
  }
}
