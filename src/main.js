import * as THREE from 'three';
import { makeTextures, clamp, lerp, damp, smoothstep } from './util.js';
import { settings, records, saveRecords, QUALITY } from './settings.js';
import { t } from './i18n.js';
import { Road, DS } from './road.js';
import { HumanBot } from './bot.js';
// eyes rest a little below the horizon: more road, less sky
const BASE_PITCH = -0.045;
const vfovFor = (hfovDeg, aspect) => {
  const v = 2 * Math.atan(Math.tan(hfovDeg * Math.PI / 360) / aspect) * 180 / Math.PI;
  return clamp(v, 22, 82);
};
import { Car, EYE } from './car.js';
import { Monster, makePhantom } from './monster.js';
import { Environment } from './env.js';
import { AudioEngine } from './audio.js';
import { Input } from './input.js';
import { Post } from './post.js';
import { UI } from './ui.js';

const STORY_GOAL = 6000;
const START_S = 160;              // start a little way in so the road also exists behind the car
const GOAL_S = START_S + STORY_GOAL;
const CATCH_GAP = 3.2;

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.3;
const BOT = new URLSearchParams(location.search).has('bot'); // self-driving player for balance testing
const QS = new URLSearchParams(location.search);
const TURBO = BOT ? Math.max(1, parseInt(QS.get('turbo')) || 1) : 1; // bot runs: simulation steps per rendered frame
const SEED = QS.has('seed') ? parseInt(QS.get('seed')) : null;  // reproducible roads for tests
const FIXED_DT = parseFloat(new URLSearchParams(location.search).get('fixeddt')) || (new URLSearchParams(location.search).has('fixeddt') ? 1 / 60 : 0); // deterministic stepping for automated tests
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
  if (matchMedia('(pointer: coarse)').matches) document.body.classList.add('touch-on');
}

const tex = makeTextures();
const audio = new AudioEngine();
const input = new Input(canvas);
const ui = new UI(audio);

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _frustum = new THREE.Frustum();
const _pm = new THREE.Matrix4();
const _dawn = new THREE.Color(0x2c2a3a);

// ------------------------------------------------------------------ mirrors
class Mirrors {
  constructor(car, quality) {
    const r = quality.mirrorRes;
    const opts = { samples: quality.pixelRatio > 1 ? 4 : 0, type: THREE.HalfFloatType };
    this.rearRT = new THREE.WebGLRenderTarget(Math.round(1024 * r), Math.round(310 * r), opts);
    this.rearCam = new THREE.PerspectiveCamera(10, 1024 / 310, 0.05, 260);
    this.rearCam.position.set(0, 1.36, 0.46);
    this.rearCam.rotation.set(-0.025, 0, 0);
    this.rearCam.layers.enable(1);
    car.group.add(this.rearCam);
    this.cams = [this.rearCam];
    this.side = quality.sideMirrors;
    if (this.side) {
      const so = { samples: 0, type: THREE.HalfFloatType };
      this.lRT = new THREE.WebGLRenderTarget(Math.round(360 * r), Math.round(252 * r), so);
      this.rRT = new THREE.WebGLRenderTarget(Math.round(360 * r), Math.round(252 * r), so);
      this.lCam = new THREE.PerspectiveCamera(15, 0.2 / 0.14, 0.1, 200);
      this.rCam = new THREE.PerspectiveCamera(15, 0.2 / 0.14, 0.1, 200);
      this.lCam.position.set(1.02, 1.0, 0.6); this.lCam.rotation.set(-0.03, -0.1, 0);
      this.rCam.position.set(-1.02, 1.0, 0.6); this.rCam.rotation.set(-0.03, 0.1, 0);
      car.group.add(this.lCam, this.rCam);
      this.cams.push(this.lCam, this.rCam);
    }
    car.setMirrorTextures(this.rearRT.texture, this.side ? this.lRT.texture : null, this.side ? this.rRT.texture : null);
    this.car = car;
    this.frame = 0;
  }

  render(renderer, scene) {
    const car = this.car;
    const glass = [car.rearMirror.glass, car.sideMirrorL.glass, car.sideMirrorR.glass];
    glass.forEach((g) => (g.visible = false));
    const ws = car.windshield.visible; car.windshield.visible = false;
    renderer.setRenderTarget(this.rearRT);
    renderer.render(scene, this.rearCam);
    if (this.side) {
      // alternate side mirrors each frame to save fill rate
      if (this.frame % 2 === 0) { renderer.setRenderTarget(this.lRT); renderer.render(scene, this.lCam); }
      else { renderer.setRenderTarget(this.rRT); renderer.render(scene, this.rCam); }
    }
    renderer.setRenderTarget(null);
    glass.forEach((g) => (g.visible = true));
    car.windshield.visible = ws;
    this.frame++;
  }

  sees(cam, p) {
    cam.updateMatrixWorld();
    _pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pm);
    return _frustum.containsPoint(p);
  }

  dispose() {
    this.rearRT.dispose(); this.lRT?.dispose(); this.rRT?.dispose();
  }
}

// --------------------------------------------------------------------- game
class Game {
  constructor() {
    this.state = 'boot';
    this.scene = null;
    this.camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.03, 400);
    this.camera.rotation.order = 'YXZ';
    this.post = null;
    this.last = performance.now();
    this.look = { yaw: 0, pitch: 0, freeYaw: 0, freePitch: 0, idle: 0 };
    this.shake = 0;
    this.fov = 96;
    this.applyQuality();
    window.addEventListener('resize', () => this.resize());
    this.resize();
    renderer.setAnimationLoop(() => this.frame());

    input.onUnlock = () => { if (this.state === 'playing') this.pause(); };
    canvas.addEventListener('click', () => { if (this.state === 'playing' && !input.locked) input.lock(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.state === 'playing') this.pause(); });

    ui.bindButtons();
    ui.on('boot', () => this.boot());
    ui.on('story', () => this.startRun('story'));
    ui.on('endless', () => this.startRun('endless'));
    ui.on('resume', () => this.resume());
    ui.on('restart', () => this.startRun(this.mode, true));
    ui.on('retry', () => this.startRun(this.mode, true));
    ui.on('continue', () => this.continueRun());
    ui.on('quit', () => this.toMenu());
    ui.on('pauseTouch', () => { if (this.state === 'playing') this.pause(); });
    ui.on('settings', () => this.applySettings());
    this.applySettings();
  }

  // Resolution changes apply at once; shadows, mirrors, rain and trees are baked into the
  // world, so those follow when the next world is built (next run or back at the menu).
  applyQuality(rebuild = true) {
    this.q = QUALITY[settings.quality] || QUALITY.medium;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2) * this.q.pixelRatio);
    if (rebuild) renderer.shadowMap.enabled = this.q.shadows;
  }

  applySettings() {
    audio.setVolumes(settings.master, settings.sfx, settings.ambience);
    const prev = this.q;
    this.applyQuality(!this.scene);
    if (prev !== this.q) {
      this.resize();
      if (this.state === 'menu') this.buildWorld('attract');
    }
    if (this.env) this.env.reduceFlash = settings.reduceFlash;
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.post?.setSize(w, h, renderer.getPixelRatio());
  }

  // -------------------------------------------------------------- flow
  boot() {
    audio.init();
    audio.setVolumes(settings.master, settings.sfx, settings.ambience);
    this.toMenu();
  }

  toMenu() {
    input.unlock();
    audio.resume();
    audio.stopDrive(0.5);
    ui.clearHud();
    this.buildWorld('attract');
    this.state = 'menu';
    ui.show('menu');
    ui.fade(false);
    audio.menuAmbience(true);
  }

  startRun(mode, quick = false) {
    if (this.starting) return;          // double clicks would build two worlds
    this.starting = true;
    this.mode = mode;
    audio.resume();
    audio.menuAmbience(false);
    audio.stopDrive(0.2);
    ui.fade(true);
    setTimeout(() => {
      this.starting = false;
      this.buildWorld(mode);
      this.state = 'intro';
      const lines = t(mode === 'story' ? 'intro.story' : 'intro.endless');
      const go = () => {
        ui.show('hud');
        ui.fade(false);
        this.state = 'playing';
        input.lock();
        audio.engineStart();
        setTimeout(() => { if (this.state === 'playing' || this.state === 'paused') audio.startDrive(); }, 300);
        // engine running, handbrake on, and it is already standing back there
        this.countT = 3;
        ui.count('3', false, input.isTouch ? t('count.touch') : t('count.keys'));
        audio.beep(false);
      };
      if (quick) go();
      else { ui.fade(false); ui.playIntro(lines, go); }
    }, 700);
  }

  pause() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.pausedAt = performance.now();
    input.unlock();
    audio.suspend();
    ui.show('pause');
  }

  resume() {
    if (this.state !== 'paused') return;
    audio.resume();
    this.state = 'playing';
    ui.show('hud');
    input.lock();
  }

  // ------------------------------------------------------------ world
  disposeWorld() {
    if (!this.scene) return;
    for (const o of [this.watcher, this.phantom]) o?.traverse((m) => { m.geometry?.dispose(); m.material?.dispose?.(); });
    this.road?.dispose(); this.car?.dispose(); this.monster?.dispose(); this.env?.dispose(); this.mirrors?.dispose();
    this.post?.composer.dispose();
    this.post = null;
    this.road = this.car = this.monster = this.env = this.mirrors = null;
    this.scene = null;
  }

  buildWorld(mode) {
    this.disposeWorld();
    this.applyQuality();
    const scene = this.scene = new THREE.Scene();
    const attract = mode === 'attract';
    this.env = new Environment(scene, this.q);
    this.env.reduceFlash = settings.reduceFlash;
    this.env.onThunder = (d) => audio.thunder(d);
    const seed = SEED ?? ((Math.random() * 1e9) | 0);
    this.seed = seed;
    this.road = new Road(scene, tex, { seed, goal: mode === 'story' ? GOAL_S : Infinity, start: START_S, treeDensity: this.q.treeDensity });
    this.car = new Car(scene, tex, this.q);
    this.car.reset(this.road, attract ? 400 : START_S, 2);
    this.car.speed = attract ? 15 : 0;
    this.car.eye.add(this.camera);
    this.camera.position.set(0, 0, 0);
    this.camera.rotation.set(0, Math.PI, 0);
    this.monster = new Monster(scene, tex);
    this.monster.setShadows(this.q.shadows);
    this.monster.onStep = (p) => {
      if (!this.car) return;
      const d = p.distanceTo(this.car.pos);
      _v.copy(p).sub(this.car.pos);
      const right = -Math.cos(this.car.yaw) * _v.x + Math.sin(this.car.yaw) * _v.z;
      audio.step(clamp(1 - d / 70, 0, 1) * 0.8, clamp(-right / 10, -1, 1));
    };
    this.mirrors = new Mirrors(this.car, this.q);
    this.phantom = makePhantom();
    this.car.group.add(this.phantom);
    this.watcher = makeWatcher();
    scene.add(this.watcher);

    this.post = new Post(renderer, scene, this.camera);
    this.post.setSize(innerWidth, innerHeight, renderer.getPixelRatio());

    // run state
    this.runTime = 0;
    this.monsterS = attract ? 400 - 32 : START_S - 34;
    this.monsterSpawned = true;
    this.countT = 0;
    this.basePitch = BASE_PITCH;
    this.paceT = 0;
    this.monsterLat = 0;
    this.spawnTime = 0;
    this.gap = attract ? 999 : 34;
    this.startGrace = 0;
    this.paceV = undefined;
    this.fear = 0;
    this.watching = false;
    this.watchingPrev = false;
    this.unwatched = 0;
    this.sinceWatch = 0;
    this.surgeT = 0;
    this.crashGrace = 0;
    this.slowT = 0;
    this.safeSpeed = 15;
    this.checkpointS = START_S;
    this.continues = 0;
    this.bot = null;
    this.nextSurge = 38 + Math.random() * 25;
    this.phantomT = 0;
    this.phantomCooldown = 35;
    this.watcherCooldown = 60 + Math.random() * 60;
    this.watcherActive = false;
    this.flickerT = 0;
    this.caughtT = 0;
    this.winT = 0;
    this.flash = 0; this.flashColor = new THREE.Color(1, 1, 1);
    this.blackout = 0; this.glitch = 0;
    this.hints = {};
    this.look = { yaw: 0, pitch: 0, freeYaw: 0, freePitch: 0, idle: 0 };
    this.shake = 0;
    this.attackPos = new THREE.Vector3();
    this.monster.setVisible(true);
    this.monster.place(this.road.pointAt(this.monsterS, 0), this.road.headingAt(this.monsterS));
  }

  // ---------------------------------------------------------- per frame
  frame() {
    const now = performance.now();
    const dt = FIXED_DT || Math.min((now - this.last) / 1000, 1 / 20);
    this.last = now;
    if (window.__hold) { this.render(0); return; } // test hook: freeze simulation, keep rendering
    const inp = input.read();
    ui.tick(dt);

    switch (this.state) {
      case 'boot': if (inp.skip) ui.emit('boot'); break;
      case 'intro': if (inp.skip) ui.skipIntro(); this.updateAttract(dt, true); break;
      case 'menu':
        if (inp.pause && ['settings', 'howto', 'credits'].includes(ui.current)) ui.show('menu');
        this.updateAttract(dt); break;
      case 'playing': for (let i = 0; i < TURBO && this.state === 'playing'; i++) this.updatePlaying(dt, inp); break;
      case 'paused':
        if (inp.pause && performance.now() - this.pausedAt > 400) { if (ui.current === 'pause') this.resume(); else ui.show('pause'); }
        return this.render(0);
      case 'caught': this.updateCaught(dt); break;
      case 'won': this.updateWon(dt, inp); break;
      case 'over': case 'winscreen': this.updateAttract(dt, true); break;
      default: break;
    }
    audio.update({
      dt,
      rpm: this.car?.rpm ?? 0, throttle: this.car?.throttle ?? 0, speed: this.car?.speed ?? 0,
      offroad: this.car?.offroad ?? 0, slip: Math.max(this.car?.slip ?? 0, (this.car?.skid ?? 0) * 0.8),
      fear: this.state === 'playing' ? this.fear : 0,
      closeness: this.state === 'playing' ? clamp(1 - (this.gap - 3) / 40, 0, 1) : 0,
      pan: 0, horn: this.state === 'playing' && inp.horn, air: this.car?.air,
    });
    this.render(dt);
  }

  render(dt) {
    if (!this.scene) { renderer.setRenderTarget(null); renderer.clear(); return; }
    if (renderer.shadowMap.enabled) { renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true; }
    const u = this.post.u;
    u.fear.value = this.state === 'menu' ? 0.12 : this.fear;
    u.flash.value = this.flash * (settings.reduceFlash ? 0.25 : 1);
    u.flashColor.value.copy(this.flashColor);
    u.blackout.value = this.blackout;
    u.glitch.value = this.glitch;
    const v = this.state === 'playing' && this.car ? this.car.speed : 0;
    u.speed.value = smoothstep(22, 46, v) * (settings.shake ? 0.9 : 0.45) * (this.mirrorFocus ? 0.3 : 1);
    this.mirrors.render(renderer, this.scene);
    this.post.render(dt);
  }

  // menu background: the car drives itself, camera outside looking back at it
  updateAttract(dt, still = false) {
    if (!this.car || !this.road) return;
    const car = this.car, road = this.road;
    if (this.state === 'menu' || still) {
      // autopilot
      const h = road.headingAt(car.s + 6);
      let e = car.yaw - h;
      e = Math.atan2(Math.sin(e), Math.cos(e));
      const steer = clamp((2 - car.lat) * 0.25 + e * 3.2, -1, 1);
      const want = this.state === 'menu' ? 15 : 0;
      car.update(dt, { throttle: car.speed < want ? 0.6 : 0, brake: car.speed > want + 2 ? 0.5 : 0, steer }, road, {}, false);
      road.update(car.s, car.pos, dt);
      if (this.state === 'menu') {
        this.monsterS += car.speed * dt;
        this.monsterS = Math.min(this.monsterS, car.s - 21);
        const mp = road.pointAt(this.monsterS, Math.sin(this.runTime * 0.5) * 1.5);
        this.monster.update(dt, mp, Math.atan2(car.pos.x - mp.x, car.pos.z - mp.z));
        this.monster.setVisible(true);
      }
      this.runTime += dt;
      this.env.update(dt, car.pos, _v.set(Math.sin(car.velYaw) * car.speed, 0, Math.cos(car.velYaw) * car.speed), true);
    }
    if (this.state === 'menu') {
      // cinematic camera ahead of the car looking back
      const tt = this.runTime;
      // roadside, between the car and the thing chasing it
      const camS = this.monsterS + 7.5 + Math.sin(tt * 0.09) * 1.5;
      const p = road.pointAt(camS, 4.2 + Math.sin(tt * 0.07) * 0.8);
      p.y += 0.7 + Math.sin(tt * 0.13) * 0.2;
      if (this.camera.parent !== this.scene) { this.scene.add(this.camera); }
      this.camera.position.copy(p);
      _v.copy(car.pos); _v.y += 1.0;
      _v2.copy(this.monster.root.position); _v2.y += 3.4;
      _v2.lerp(_v, 0.12);
      this.camera.lookAt(_v2);
      this.camera.rotateY(0.6); // keep the creature to the right of the menu
      this.camera.fov = 55; this.camera.updateProjectionMatrix();
    } else if (this.camera.parent !== this.car.eye) {
      this.car.eye.add(this.camera);
      this.camera.position.set(0, 0, 0);
      this.camera.rotation.set(0, Math.PI, 0);
    }
  }

  // ------------------------------------------------------------ gameplay
  updatePlaying(dt, inp) {
    if (BOT) {
      if (!this.bot) { this.bot = new HumanBot(parseFloat(QS.get('skill') ?? '0.5'), (this.seed || 1) + 17); this.noMirrorBot = QS.has('nomirror'); }
      inp = this.bot.input(this, dt);
    }
    if (inp.pause) { this.pause(); return; }
    if (this.camera.parent !== this.car.eye) {
      this.car.eye.add(this.camera);
      this.camera.position.set(0, 0, 0);
    }
    const car = this.car, road = this.road, mon = this.monster;
    if (this.countT > 0) { this.updateCountdown(dt, inp); return; }
    this.runTime += dt;

    const events = {
      crash: (k, type) => {
        if (BOT) (window.__log ||= []).push(['crash', type, Math.round(car.s), +car.lat.toFixed(1), +k.toFixed(2)]);
        // no lunge on top of a crash: losing speed is the punishment
        this.crashGrace = 3.5;
        if (this.surgeT > 0) this.surgeT = 0;
        audio.crash(k);
        this.shake = Math.max(this.shake, k * 1.2);
        this.flash = Math.max(this.flash, 0.15 * k); this.flashColor.setRGB(0.6, 0.1, 0.05);
      },
      shift: () => audio.shift(),
      jump: (k) => { audio.jump(k); if (k > 0.5) this.shake = Math.max(this.shake, 0.25); },
      land: (k) => { audio.land(k); this.shake = Math.max(this.shake, k * 0.7); },
    };
    car.update(dt, inp, road, events);
    road.update(car.s, car.pos, dt);

    // checkpoints at every kilometre sign (story)
    if (this.mode === 'story') {
      const cp = START_S + Math.floor((car.s - START_S) / 1000) * 1000;
      if (cp > this.checkpointS && cp < GOAL_S - 300) { this.checkpointS = cp; ui.sub(t('sub.checkpoint'), 2); audio.ui('click'); }
    }


    // where is the player looking?
    this.updateLook(dt, inp);
    if (this.monsterSpawned) {
      const ts = this.runTime - this.spawnTime;
      const endless = this.mode === 'endless';
      // DO NOT STOP. Hold the pace and it can only keep its distance (and slowly falls back);
      // drop below it and it closes in fast, the slower you go the faster it comes.
      const prog = endless ? clamp(ts / 480, 0, 1) : clamp((car.s - START_S) / (GOAL_S - START_S - 300), 0, 1);
      const safe = this.safeSpeed = endless ? lerp(17.5, 27, prog) : lerp(17.5, 24, prog);
      const maxGap = endless ? lerp(80, 38, prog) : lerp(80, 44, prog);
      const v = Math.max(0, car.speed);
      let vm;
      if (v >= safe) {
        vm = v - clamp((maxGap - this.gap) * 0.08, 0, 3) * (this.watching ? 1.6 : 1);
        if (this.gap > maxGap) vm = v + (this.gap - maxGap) * 0.4;
      } else {
        vm = v + ((safe - v) * 1.35 + 1.8) * (this.watching ? 0.6 : 1);
      }
      if (this.startGrace > 0) { this.startGrace -= dt; vm = Math.min(vm, v + 5); }
      this.slowT = v < safe ? (this.slowT || 0) + dt : 0;
      this.crashGrace = Math.max(0, (this.crashGrace || 0) - dt);
      if (this.surgeT > 0) {
        this.surgeT -= dt;
        vm = Math.max(vm, v + (this.watching ? 3 : 8));
        // a lunge ends at striking distance... unless you have stopped looking back altogether
        if (this.gap < 12 && this.sinceWatch < 25) this.surgeT = 0;
        else if (this.sinceWatch > 25) this.surgeT = Math.max(this.surgeT, 0.3); // ...and then it does not stop
      }
      this.monsterS += vm * dt;
      this.gap = car.s - this.monsterS;

      // unwatched -> lunge
      this.unwatched = this.watching ? 0 : this.unwatched + dt;
      // checking the mirrors at all counts here, even when a bend hides it from them
      const checking = this.watching || this.mirrorFocus || Math.abs(this.look.yaw) > 1.9;
      if (!checking && this.sinceWatch < 18 && this.sinceWatch + dt >= 18) { ui.sub(t('sub.ignored'), 3); audio.whisper(0); }
      this.sinceWatch = checking ? 0 : this.sinceWatch + dt;
      this.nextSurge -= dt;
      if (this.surgeT <= 0 && this.crashGrace <= 0 && (this.gap > 22 || this.sinceWatch > 25) && ((this.unwatched > 14 && this.gap < 95) || this.nextSurge <= 0)) {
        this.surgeT = 2.2 + Math.random() * 0.6;
        this.nextSurge = 38 + Math.random() * 30;
        this.unwatched = 6;
        audio.surge();
        ui.sub(t('sub.surge'), 2.2);
        this.glitch = 0.6;
      }

      // place the creature
      this.monsterLat = damp(this.monsterLat, Math.sin(this.runTime * 0.37) * 2.2 + Math.sin(this.runTime * 1.1) * 0.6, 2, dt);
      const mp = road.pointAt(Math.max(0, this.monsterS), this.monsterLat, _v2);
      const yaw = Math.atan2(car.pos.x - mp.x, car.pos.z - mp.z);
      const visible = this.gap < 170;
      mon.setVisible(visible);
      if (visible) mon.update(dt, mp.clone(), yaw);
      else mon.initialised = false;

      if (this.gap < CATCH_GAP) { this.beginCaught(); return; }
      if (this.gap < 18 && Math.random() < dt * 0.4) ui.sub(t('sub.near'), 1.5);
    }

    // ---- fear & effects ----
    const fearTarget = this.monsterSpawned ? clamp(1 - (this.gap - 4) / 85, 0, 1) : 0;
    this.fear = damp(this.fear, fearTarget, 2.5, dt);
    // headlights flicker when it's near
    let flick = 1;
    if (this.monsterSpawned && this.gap < 30) {
      this.flickerT -= dt;
      if (this.flickerT < 0) this.flickerT = Math.random() * (this.gap / 10);
      if (this.flickerT < 0.08) flick = 0.1 + Math.random() * 0.4;
    }
    car.headlightFlicker = damp(car.headlightFlicker, flick, 25, dt);
    car.radio.material.color.setRGB(0.16 * flick, 0.42 * flick, 0.3 * flick);

    this.flash = Math.max(0, this.flash - dt * 2.5);
    this.glitch = Math.max(0, this.glitch - dt * 1.5, this.fear > 0.85 ? (this.fear - 0.85) * 2 * Math.random() : 0);
    this.updateScares(dt);
    this.updatePace(dt);

    // camera feel
    this.applyCamera(dt);
    this.env.update(dt, car.pos, _v.set(Math.sin(car.velYaw) * car.speed, 0, Math.cos(car.velYaw) * car.speed), true);

    ui.hud({
      endless: this.mode === 'endless', dist: car.distance, remain: GOAL_S - car.s,
      speed: car.speed, safe: this.safeSpeed || 17.5, active: true,
      watching: this.watching, unwatched: this.monsterSpawned ? this.unwatched : 0,
    });

    // story goal
    if (this.mode === 'story' && car.s > GOAL_S - 15) this.beginWin();
    if (this.mode === 'story' && !this.hints.station && car.s > GOAL_S - 220) { this.hints.station = true; ui.sub(t('sub.station'), 3); }
  }

  updateLook(dt, inp) {
    const L = this.look;
    const car = this.car;
    if (inp.anyLook) L.idle = 0; else L.idle += dt;
    L.freeYaw = clamp(L.freeYaw - inp.lookDX, -2.2, 2.2);
    L.freePitch = clamp(L.freePitch - inp.lookDY, -0.7, 0.55);
    if (L.idle > 2.5) {
      L.freeYaw = damp(L.freeYaw, 0, 1.2, dt);
      L.freePitch = damp(L.freePitch, 0, 1.2, dt);
    }
    let ty = L.freeYaw, tp = L.freePitch, rate = 10;
    const aim = (obj) => {
      obj.getWorldPosition(_v);
      car.eye.getWorldPosition(_v2);
      _v.sub(_v2);
      // into car-local space
      _v.applyQuaternion(_q.copy(car.group.quaternion).invert());
      return [Math.atan2(_v.x, _v.z), Math.atan2(_v.y, Math.hypot(_v.x, _v.z))];
    };
    this.mirrorFocus = inp.mirror || inp.sideL || inp.sideR;
    if (inp.mirror) { [ty, tp] = aim(car.rearMirror.grp); rate = 16; }
    else if (inp.sideL) { [ty, tp] = aim(car.sideMirrorL.grp); rate = 14; }
    else if (inp.sideR) { [ty, tp] = aim(car.sideMirrorR.grp); rate = 14; }
    L.yaw = damp(L.yaw, ty, rate, dt);
    L.pitch = damp(L.pitch, tp, rate, dt);

    // is the player looking at a mirror that shows the creature?
    this.camera.getWorldDirection(_fwd);
    this.watching = false;
    if (this.monsterSpawned && this.monster.visible && this.gap < 150) {
      const checks = [[car.rearMirror.grp, this.mirrors.rearCam, 0.2]];
      if (this.mirrors.side) checks.push([car.sideMirrorL.grp, this.mirrors.lCam, 0.17], [car.sideMirrorR.grp, this.mirrors.rCam, 0.17]);
      const head = this.monster.headWorld(new THREE.Vector3());
      const mid = this.monster.root.position.clone(); mid.y += 2;
      for (const [grp, cam, tol] of checks) {
        grp.getWorldPosition(_v); this.camera.getWorldPosition(_v2);
        _v.sub(_v2).normalize();
        if (_v.dot(_fwd) > Math.cos(tol) && (this.mirrors.sees(cam, head) || this.mirrors.sees(cam, mid))) { this.watching = true; break; }
      }
      // looking straight back through the rear window also counts
      if (!this.watching && Math.abs(L.yaw) > 1.9) this.watching = true;
    }
  }

  applyCamera(dt) {
    const L = this.look, car = this.car;
    const shakeOn = settings.shake ? 1 : 0.15;
    this.shake = Math.max(0, this.shake - dt * 1.6);
    const tt = this.runTime;
    const spd = clamp(Math.abs(car.speed) / 46, 0, 1);
    // smooth road ride: slow, small pitch/heave that grows with speed (no jitter on a straight road)
    const ride = spd * 0.0025;
    const heave = (Math.sin(tt * 2.1) * 0.6 + Math.sin(tt * 3.7 + 1.3) * 0.4) * ride;
    const ridePitch = (Math.sin(tt * 1.7 + 0.4) * 0.6 + Math.sin(tt * 2.9) * 0.4) * ride * 0.8;
    // hard vibration only from real events: off-road, skids, crashes, the creature close behind
    const vib = (car.bump * 0.012 + this.shake * 0.02 + Math.max(0, this.fear - 0.5) * 0.004) * shakeOn;
    const sx = (Math.sin(tt * 37) + Math.sin(tt * 23.3)) * 0.5 * vib;
    const sy = (Math.sin(tt * 41.1) + Math.sin(tt * 19.7)) * 0.5 * vib;
    // body roll from cornering, smoothed
    this.roll = damp(this.roll || 0, clamp(-car.latAccel * 0.0025, -0.04, 0.04), 5, dt);
    const roll = this.roll * (settings.shake ? 1 : 0.4);
    // the driver's eyes lead into a bend a little
    this.headYaw = damp(this.headYaw || 0, this.mirrorFocus ? 0 : clamp(car.yawRate * 0.12, -0.07, 0.07) + clamp(-car.slipAngle * 0.55, -0.4, 0.4), 3, dt);
    this.camera.position.set(sx + roll * 0.4, sy + heave * shakeOn, 0);
    this.basePitch = damp(this.basePitch ?? BASE_PITCH, this.mirrorFocus ? 0 : BASE_PITCH, 10, dt);
    this.camera.rotation.set(L.pitch + this.basePitch + (sy * 0.8 + ridePitch) * shakeOn, Math.PI + L.yaw + this.headYaw + sx * 0.5, roll + sx * 0.5);
    // glancing at a mirror narrows the view a little, like focusing on it
    // "Hor+" field of view: keep a wide horizontal view on any screen shape, so 4:3 and
    // tall phones see as much of the road as 16:9, and ultrawide doesn't stretch vertically
    // the view opens up with speed
    const hfov = this.mirrorFocus ? 44 : 96 + Math.pow(clamp((car.speed - 8) / 38, 0, 1), 1.3) * 16 + (this.surgeT > 0 ? 4 : 0) + (car.air ? 3 : 0);
    this.fov = damp(this.fov, hfov, this.mirrorFocus ? 9 : 4, dt);
    this.camera.fov = vfovFor(this.fov, this.camera.aspect);
    this.camera.updateProjectionMatrix();
  }

  updateScares(dt) {
    const car = this.car;
    // back-seat ghost: appears in the rear-view mirror the moment you look
    this.phantomCooldown -= dt;
    const lookingRear = this.look && Math.abs(this.look.yaw + 0.6) < 0.35 && this.look.pitch > 0.1;
    if (this.phantomT > 0) {
      this.phantomT -= dt;
      this.phantom.userData.head.rotation.y = Math.sin(this.runTime * 30) * 0.15;
      car.dome.intensity = Math.random() < 0.5 ? 0.6 : 0;
      if (this.phantomT <= 0) { this.phantom.visible = false; car.dome.intensity = 0; this.glitch = 0.5; }
    } else if (this.monsterSpawned && this.phantomCooldown <= 0 && lookingRear && this.gap > 45 && this.runTime > 30) {
      if (Math.random() < 0.5) {
        this.phantom.visible = true;
        this.phantomT = 0.85;
        audio.whisper(0.2);
        audio.sting(0.45);
        ui.sub(t('sub.backseat'), 2.5);
        this.phantomCooldown = 70 + Math.random() * 60;
      } else this.phantomCooldown = 12;
    }

    // a figure standing by the road ahead that is gone when you get close
    this.watcherCooldown -= dt;
    if (!this.watcherActive && this.watcherCooldown <= 0 && this.monsterSpawned && this.gap > 40 && this.road.curveAhead(car.s, 40, 100) < 1 / 200) {
      this.watcherActive = true;
      this.watcherS = car.s + 80;
      const side = Math.random() < 0.5 ? -1 : 1;
      this.watcher.position.copy(this.road.pointAt(this.watcherS, side * 7.5));
      this.watcher.lookAt(car.pos.x, this.watcher.position.y, car.pos.z);
      this.watcher.visible = true;
    }
    if (this.watcherActive) {
      if (this.watcherS - car.s < 28) {
        this.watcher.visible = false;
        this.watcherActive = false;
        this.watcherCooldown = 70 + Math.random() * 80;
        this.glitch = 0.8;
        audio.whisper(this.watcher.position.x > 0 ? 0.5 : -0.5);
      }
    }
  }

  // the "turn signal": which way the road goes next, and how hard
  updatePace(dt) {
    this.paceT -= dt;
    if (this.paceT > 0) return;
    this.paceT = 0.1;
    ui.pace(this.road.nextCurve(this.car.s));
  }

  updateCountdown(dt, inp) {
    const car = this.car, road = this.road, mon = this.monster;
    const prev = Math.ceil(this.countT);
    this.countT -= dt;
    const now = Math.ceil(this.countT);
    if (now !== prev) {
      if (now > 0) { ui.count(String(now)); audio.beep(false); }
      else {
        ui.count(t('count.go'), true);
        audio.beep(true);
        audio.sting(0.6);
        this.countT = 0;
        // holding the throttle through the count gets you a rolling start
        if (inp.throttle > 0) car.speed = 6;
        this.startGrace = 3;   // it comes off the line hard, but gives you a moment to get going
      }
    }
    car.update(dt, { throttle: 0, brake: 0, steer: 0 }, road, {}, false);
    car.speed = this.countT > 0 ? 0 : car.speed;
    car.throttle = inp.throttle;
    car.rpm = damp(car.rpm, 900 + inp.throttle * 4600 * (0.85 + Math.random() * 0.15), 8, dt);
    road.update(car.s, car.pos, dt);
    this.updateLook(dt, inp);
    // it stands back there and waits for the light
    const mp = road.pointAt(this.monsterS, 0, _v2);
    mon.update(dt, mp.clone(), Math.atan2(car.pos.x - mp.x, car.pos.z - mp.z));
    this.gap = car.s - this.monsterS;
    this.fear = damp(this.fear, 0.3, 2, dt);
    this.updatePace(dt);
    this.applyCamera(dt);
    this.env.update(dt, car.pos, _v.set(0, 0, 0), true);
    ui.hud({ endless: this.mode === 'endless', dist: car.distance, remain: GOAL_S - car.s, speed: 0, safe: 17.5, active: false, watching: this.watching, unwatched: 0 });
  }

  // ---------------------------------------------------------- caught
  beginCaught() {
    this.state = 'caught';
    this.caughtT = 0;
    this.mirrorFocus = false;
    this.car.engineOn = false;
    audio.stopDrive(0.15);
    audio.sputter();
    input.unlock();
    this.attackStage = 0;
    ui.clearHud();
    ui.show('none');
  }

  updateCaught(dt) {
    const car = this.car, mon = this.monster;
    this.caughtT += dt;
    const tt = this.caughtT;
    car.speed = damp(car.speed, 0, 6, dt);
    car.update(dt, { throttle: 0, brake: 0, steer: 0 }, this.road, {}, true);
    this.road.update(car.s, car.pos, dt);

    // camera: snap forward
    this.look.yaw = damp(this.look.yaw, 0, 12, dt);
    this.look.pitch = damp(this.look.pitch, 0.04, 12, dt);
    this.fear = 1;

    if (tt < 0.55) {
      // lights die
      car.headlightFlicker = Math.random() < 0.2 ? 0.4 : 0;
      this.shake = 0.6;
      if (this.attackStage === 0) { this.attackStage = 1; audio.sting(1); }
    } else {
      if (this.attackStage === 1) {
        // it is in front of the car now
        this.attackStage = 2;
        mon.setVisible(true);
        car.group.updateMatrixWorld(true);
        this.attackPos.copy(car.group.localToWorld(new THREE.Vector3(0, 0, 4.2)));
        mon.place(this.attackPos.clone(), car.yaw + Math.PI);
        mon.beginAttack(car);
        mon.attackY = 0.5;
        mon.updateAttackAnchors();
        this.flash = 0.5; this.flashColor.setRGB(1, 1, 1);
        audio.crash(1);
      }
      car.headlightFlicker = tt < 1.0 ? (Math.random() < 0.7 ? 1 : 0.2) : 1;
      car.dome.intensity = 0.4;
      car.faceLight.intensity = (tt < 1.0 ? (Math.random() < 0.6 ? 14 : 0) : 14) * (0.85 + Math.random() * 0.3);
      // head target: in front of the eye, approaching
      const lunge = smoothstep(1.35, 1.85, tt);
      const zHead = lerp(2.5, 0.42, lunge) + Math.sin(tt * 3) * 0.05 * (1 - lunge);
      const target = car.group.localToWorld(new THREE.Vector3(EYE.x * 0.75, EYE.y + 0.05 - lunge * 0.05, zHead));
      mon.open = smoothstep(1.2, 1.5, tt);
      if (this.attackStage === 2 && tt > 1.2) {
        this.attackStage = 3;
        audio.jumpscare();
        this.flash = 0.35; this.flashColor.setRGB(0.8, 0.05, 0.05);
      }
      mon.updateAttackAnchors();
      mon.update(dt, this.attackPos.clone(), car.yaw + Math.PI);
      const head = mon.headWorld(new THREE.Vector3());
      this.attackPos.add(target.sub(head).multiplyScalar(0.9));
      this.shake = tt > 1.2 ? 1.4 : 0.5;
      if (tt > 1.88) {
        this.blackout = 1;
        if (this.attackStage === 3) { this.attackStage = 4; audio.devour(); }
      }
    }
    this.flash = Math.max(0, this.flash - dt * 2);
    this.glitch = tt > 1.2 && tt < 1.9 ? 0.8 : 0.2;
    this.applyCamera(dt);
    this.env.update(dt, car.pos, _v.set(0, 0, 0), true);

    if (tt > 3.4 && this.state === 'caught') {
      this.state = 'over';
      const dist = car.distance;
      let newBest = false;
      if (this.mode === 'endless') { if (dist > records.endlessBest) { records.endlessBest = dist; newBest = true; } }
      else records.storyBest = Math.max(records.storyBest, car.s - START_S);
      saveRecords();
      ui.gameOver({ dist, time: this.runTime, remain: GOAL_S - car.s, endless: this.mode === 'endless', best: records.endlessBest, newBest,
        checkpoint: this.mode === 'story' && this.checkpointS > START_S ? this.checkpointS - START_S : 0, continues: this.continues });
      this.blackout = 0;
      mon.endAttack();
      mon.setVisible(false);
      this.fear = 0.3;
      // keep a slow, empty shot of the road behind the menu
      this.car.speed = 0;
      audio.menuAmbience(true);
    }
  }

  // ------------------------------------------------------------- won
  // pick the story up again at the last kilometre sign, already rolling
  continueRun() {
    if (this.state !== 'over' || this.mode !== 'story' || this.checkpointS <= START_S || this.starting) return;
    this.starting = true;
    this.continues++;
    audio.menuAmbience(false);
    ui.fade(true);
    setTimeout(() => {
      this.starting = false;
      const car = this.car, road = this.road, mon = this.monster, cp = this.checkpointS;
      car.reset(road, cp, 2);
      car.distance = cp - START_S;
      car.speed = 18;
      car.headlightFlicker = 1; car.dome.intensity = 0; car.faceLight.intensity = 0;
      road.update(car.s, car.pos, 0);
      mon.endAttack();
      this.monsterS = cp - 85; this.gap = 85;
      this.monsterSpawned = true;
      mon.setVisible(true); mon.initialised = false;
      Object.assign(this, { countT: 0, fear: 0, surgeT: 0, crashGrace: 3, slowT: 0, unwatched: 0, sinceWatch: 0, nextSurge: 40 + Math.random() * 20,
        flash: 0, blackout: 0, glitch: 0, shake: 0, flickerT: 0, phantomT: 0, watcherActive: false, mirrorFocus: false });
      this.phantom.visible = false; this.watcher.visible = false;
      this.look = { yaw: 0, pitch: 0, freeYaw: 0, freePitch: 0, idle: 0 };
      if (this.camera.parent !== car.eye) car.eye.add(this.camera);
      this.camera.position.set(0, 0, 0); this.camera.rotation.set(0, Math.PI, 0);
      this.state = 'playing';
      ui.show('hud');
      ui.fade(false);
      input.lock();
      audio.engineStart();
      setTimeout(() => { if (this.state === 'playing' || this.state === 'paused') audio.startDrive(); }, 300);
    }, 600);
  }

  beginWin() {
    this.state = 'won';
    this.winT = 0;
    this.mirrorFocus = false;
    audio.sting(0.5);
    this.monsterFrozen = this.monsterS;
    input.unlock();
    ui.clearHud();
    ui.show('none');
  }

  updateWon(dt) {
    const car = this.car;
    this.winT += dt;
    car.update(dt, { throttle: 0, brake: car.speed > 0.5 ? 0.6 : 0, steer: clamp((5 - car.lat) * 0.15, -0.5, 0.5) }, this.road, {}, true);
    this.road.update(car.s, car.pos, dt);
    // the creature stops at the edge of the light and backs away
    this.monsterS = this.monsterFrozen - this.winT * this.winT * 2;
    this.gap = car.s - this.monsterS;
    const mp = this.road.pointAt(this.monsterS, 0);
    this.monster.update(dt, mp, Math.atan2(car.pos.x - mp.x, car.pos.z - mp.z));
    this.monster.setVisible(this.gap < 170);
    this.fear = damp(this.fear, 0, 1, dt);
    // first light of dawn creeps into the fog
    this.env.fogColor.lerp(_dawn, 1 - Math.exp(-0.35 * dt));
    this.look.yaw = damp(this.look.yaw, this.winT > 1 && this.winT < 3.5 ? -0.62 : 0, 3, dt);
    this.look.pitch = damp(this.look.pitch, this.winT > 1 && this.winT < 3.5 ? 0.24 : 0, 3, dt);
    this.applyCamera(dt);
    this.env.update(dt, car.pos, _v.set(0, 0, 0), true);
    if (this.winT > 4.5) ui.fade(true);
    if (this.winT > 5.5 && this.state === 'won') {
      this.state = 'winscreen';
      audio.stopDrive(1);
      let newBest = false;
      if (!records.storyCleared || this.runTime < records.storyBestTime) { records.storyBestTime = this.runTime; newBest = records.storyCleared; }
      records.storyCleared = true;
      records.storyBest = STORY_GOAL;
      saveRecords();
      ui.win({ time: this.runTime, dist: car.distance, newBest, continues: this.continues });
      ui.fade(false);
      audio.menuAmbience(true);
    }
  }
}

// a tall thin figure for roadside appearances
function makeWatcher() {
  const g = new THREE.Group();
  const suit = new THREE.MeshStandardMaterial({ color: 0x030303, roughness: 0.9 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xe8e4dc, emissive: 0x8a8680, emissiveIntensity: 0.35, fog: false });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 2.2, 4, 8), suit);
  body.scale.set(1.2, 1, 0.7); body.position.y = 2.0;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), skin);
  head.scale.set(0.82, 1.1, 0.9); head.position.y = 3.6;
  g.add(body, head);
  for (const s of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.03, 2.2, 6), suit);
    arm.position.set(s * 0.32, 2.1, 0); arm.rotation.z = s * 0.06;
    g.add(arm);
  }
  g.visible = false;
  return g;
}

const game = new Game();
window.__game = game; // handy for debugging from the console
window.__renderer = renderer;
