import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const HorrorShader = {
  uniforms: {
    tDiffuse: { value: null },
    time: { value: 0 },
    fear: { value: 0 },
    flash: { value: 0 },
    flashColor: { value: new THREE.Color(1, 1, 1) },
    blackout: { value: 0 },
    glitch: { value: 0 },
    res: { value: new THREE.Vector2(1, 1) },
    grain: { value: 1 },
    speed: { value: 0 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float time, fear, flash, blackout, glitch, grain, speed;
    uniform vec3 flashColor;
    uniform vec2 res;
    varying vec2 vUv;
    float rand(vec2 co) { return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec2 uv = vUv;
      float f2 = fear * fear;
      // heat-shimmer wobble with fear
      uv += f2 * 0.0035 * vec2(sin(uv.y * 38.0 + time * 5.0), cos(uv.x * 31.0 + time * 4.3));
      // horizontal tear glitch
      if (glitch > 0.0) {
        float band = step(0.92 - glitch * 0.3, rand(vec2(floor(uv.y * 40.0), floor(time * 24.0))));
        uv.x += band * (rand(vec2(time, uv.y)) - 0.5) * 0.08 * glitch;
      }
      vec2 dir = uv - 0.5;
      float d = length(dir);
      float ca = 0.0012 + fear * 0.006 + glitch * 0.01;
      vec3 col;
      col.r = texture2D(tDiffuse, uv + dir * ca).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - dir * ca).b;
      // speed: the edges of the view smear toward the centre
      if (speed > 0.01) {
        float m = smoothstep(0.18, 0.62, d) * speed;
        vec3 acc = col;
        for (int i = 1; i <= 5; i++) acc += texture2D(tDiffuse, uv - dir * (float(i) * 0.016 * m)).rgb;
        col = mix(col, acc / 6.0, clamp(m * 1.6, 0.0, 1.0));
      }
      // red pressure at the edges when it is close
      float edge = smoothstep(0.25, 0.8, d);
      col = mix(col, col * vec3(1.25, 0.55, 0.55) + vec3(0.05, 0.0, 0.0) * edge, f2 * 0.6 * edge + f2 * 0.15);
      // film grain
      float n = rand(uv * res + fract(time * 13.37)) - 0.5;
      col += n * (0.035 + fear * 0.06) * grain;
      // scanlines (very faint)
      col *= 0.985 + 0.015 * sin(uv.y * res.y * 1.2 + time * 3.0);
      // vignette (pulses with the heartbeat when afraid)
      float pulse = 1.0 + fear * 0.25 * (0.5 + 0.5 * sin(time * (6.0 + fear * 8.0)));
      col *= smoothstep(0.95, 0.2, d * (1.0 + fear * 0.45) * pulse);
      col = mix(col, flashColor, flash);
      col *= 1.0 - blackout;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export class Post {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.composer = new EffectComposer(renderer);
    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);
    this.fx = new ShaderPass(HorrorShader);
    this.composer.addPass(this.fx);
    this.composer.addPass(new OutputPass());
    this.u = this.fx.uniforms;
  }
  setSize(w, h, pr) {
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.u.res.value.set(w * pr, h * pr);
  }
  render(dt) {
    this.u.time.value += dt;
    this.composer.render(dt);
  }
}
