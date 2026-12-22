// WORLD: sky, stars, moonlight, island ground with neon grid, beach, animated ocean,
// physics ground + boundary, roads (generated from the projects array), instanced
// scenery (dark trees with glowing tips, data pylons, rocks, crystals), knock-over
// props (data crates, neon cones), a jump ramp, and the OKI ground lettering.
// Contract: CONTRACTS.md "src/world.js (agent: WORLD)" + "Visual style (shared) — TECHY".
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { OWNER } from './projects.js';

const ISLAND_R = 110;
const WALL_R = 112;
const SEA_LEVEL = -1.5;
const SHORE_R = 125;
const ROAD_W = 5.2;
const PAD_OFFSET = 12; // pad = position + normalize(-position) * 12 (CONTRACTS.md)
const UP = [0, 1, 0];

const NEON = {
  cyan: new THREE.Color('#00e5ff'),
  magenta: new THREE.Color('#ff2bd6'),
  lime: new THREE.Color('#b6ff3b'),
  white: new THREE.Color('#e8fbff'),
};

// ---------------------------------------------------------------- utilities
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash2(x, z) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return (a + (b - a) * sx) * (1 - sz) + (c + (d - c) * sx) * sz;
}
function fbm(x, z) {
  return vnoise(x, z) * 0.6 + vnoise(x * 2.1 + 5.2, z * 2.1 - 1.3) * 0.3 + vnoise(x * 4.3 + 9, z * 4.3 + 3) * 0.1;
}
function groundHeight(r) {
  if (r <= ISLAND_R) return 0;
  if (r <= SHORE_R) { const t = (r - ISLAND_R) / (SHORE_R - ISLAND_R); return SEA_LEVEL * t * t; }
  return SEA_LEVEL - (r - SHORE_R) * 0.2;
}

// Deterministic per-position jitter so shared vertices stay welded.
function jitter(geo, amt, seed = 1) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const kx = Math.round(x * 1000), ky = Math.round(y * 1000), kz = Math.round(z * 1000);
    p.setXYZ(i,
      x + (hash2(kx * 3 + seed, ky * 5 + kz * 11) - 0.5) * amt,
      y + (hash2(ky * 7 + seed, kz * 3 + kx * 13) - 0.5) * amt,
      z + (hash2(kz * 5 + seed, kx * 7 + ky * 17) - 0.5) * amt);
  }
  return geo;
}
// Primitive -> non-indexed geometry with `color` + `glow` attributes (glow: 0 none,
// 0..9 steady emissive strength, >=10 pulsing with strength glow-10).
function prep(geo, color, glow = 0) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const n = g.attributes.position.count;
  const c = new THREE.Color(color);
  const col = new Float32Array(n * 3), gl = new Float32Array(n);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; gl[i] = glow; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('glow', new THREE.BufferAttribute(gl, 1));
  return g;
}
function merge(list) {
  const g = mergeGeometries(list, false);
  g.computeVertexNormals();
  return g;
}

// Triangle soup builder with auto-winding against a hint direction.
class GB {
  constructor() { this.p = []; this.c = []; this.g = []; }
  tri(a, b, c, col, glow = 0, hint = UP) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * hint[0] + ny * hint[1] + nz * hint[2] < 0) { const t = b; b = c; c = t; }
    for (const v of [a, b, c]) { this.p.push(v[0], v[1], v[2]); this.c.push(col.r, col.g, col.b); this.g.push(glow); }
  }
  quad(a, b, c, d, col, glow = 0, hint = UP) { this.tri(a, b, c, col, glow, hint); this.tri(a, c, d, col, glow, hint); }
  disc(cx, cz, r0, r1, y, col, seg = 32, glow = 0) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const o0 = [cx + Math.cos(a0) * r1, y, cz + Math.sin(a0) * r1], o1 = [cx + Math.cos(a1) * r1, y, cz + Math.sin(a1) * r1];
      if (r0 <= 0) this.tri([cx, y, cz], o0, o1, col, glow);
      else this.quad([cx + Math.cos(a0) * r0, y, cz + Math.sin(a0) * r0], o0, o1, [cx + Math.cos(a1) * r0, y, cz + Math.sin(a1) * r0], col, glow);
    }
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('glow', new THREE.Float32BufferAttribute(this.g, 1));
    g.computeVertexNormals();
    return g;
  }
}

// ---------------------------------------------------------------- main
export function createWorld({ scene, physicsWorld, projects, renderer }) {
  const rand = mulberry32(20261221);
  const uTime = { value: 0 };
  const maxAniso = renderer && renderer.capabilities ? renderer.capabilities.getMaxAnisotropy() : 4;

  // Shared flat-shaded vertex-colour material with per-vertex emissive `glow`.
  const neonMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.8, metalness: 0.1 });
  neonMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute float glow;
varying float vGlow;
uniform float uTime;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 ipos = instanceMatrix[3].xyz;
#else
  vec3 ipos = vec3(0.0);
#endif
  if (glow >= 10.0) {
    float ph = 0.5 + 0.5 * sin(uTime * 2.4 + ipos.x * 0.71 + ipos.z * 1.37);
    vGlow = (glow - 10.0) * (0.25 + 0.75 * ph * ph * ph);
  } else {
    vGlow = glow;
  }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vGlow;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
#ifdef USE_COLOR
  totalEmissiveRadiance += vColor.rgb * vGlow;
#endif`);
  };

  // ------------------------------------------------------------ sky + stars + fog
  const fogColor = new THREE.Color('#1c1540');
  scene.fog = new THREE.Fog(fogColor, 120, 520);
  scene.background = fogColor.clone();

  const moonDir = new THREE.Vector3(0.45, 0.72, 0.52).normalize();   // light comes from here
  const glowDir = new THREE.Vector3(-0.35, 0, -1).normalize();      // afterglow on the horizon, ahead of spawn
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      uTop: { value: new THREE.Color('#0b1026') },
      uHorizon: { value: new THREE.Color('#2a1b4d') },
      uFog: { value: fogColor },
      uMagenta: { value: new THREE.Color('#ff2bd6') },
      uCyan: { value: new THREE.Color('#00e5ff') },
      uMoonDir: { value: moonDir },
      uGlowDir: { value: glowDir },
      uTime,
    },
    vertexShader: `varying vec3 vDir;
void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 uTop, uHorizon, uFog, uMagenta, uCyan, uMoonDir, uGlowDir; uniform float uTime;
varying vec3 vDir;
void main(){
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = mix(uHorizon, uTop, pow(smoothstep(0.0, 0.6, h), 0.6));
  col = mix(col, uFog, 1.0 - smoothstep(-0.02, 0.06, h));
  // magenta afterglow concentrated toward uGlowDir, cyan rim right at the horizon
  vec2 az = normalize(d.xz + 1e-5);
  float side = pow(max(dot(az, normalize(uGlowDir.xz)), 0.0), 2.0);
  float band = exp(-abs(h - 0.02) * 14.0);
  col += uMagenta * band * (0.10 + 0.32 * side);
  col += uCyan * exp(-abs(h - 0.004) * 140.0) * (0.10 + 0.35 * side);
  // moon
  float m = max(dot(d, uMoonDir), 0.0);
  col += vec3(0.55, 0.65, 1.0) * (pow(m, 40.0) * 0.12 + smoothstep(0.9990, 0.9994, m) * 1.6);
  gl_FragColor = vec4(col, 1.0);
}`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), skyMat);
  sky.frustumCulled = false; sky.renderOrder = -10;
  scene.add(sky);

  {
    const n = 1500, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    const tints = [new THREE.Color('#ffffff'), new THREE.Color('#9feeff'), new THREE.Color('#ffb3f0')];
    for (let i = 0; i < n; i++) {
      const y = 0.08 + Math.pow(rand(), 0.7) * 0.92, a = rand() * Math.PI * 2, s = Math.sqrt(1 - y * y);
      pos.set([Math.cos(a) * s * 850, y * 850, Math.sin(a) * s * 850], i * 3);
      const t = tints[(rand() * 3) | 0], b = 0.35 + rand() * rand() * 1.6;
      col.set([t.r * b, t.g * b, t.b * b], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const stars = new THREE.Points(g, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, fog: false, depthWrite: false }));
    stars.frustumCulled = false; stars.renderOrder = -9;
    scene.add(stars);
  }

  // ------------------------------------------------------------ lights
  const hemi = new THREE.HemisphereLight('#4b5fa8', '#0b0e1a', 0.7);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#9db8ff', 1.5); // "sun" per contract = moonlight
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const SH = 50;
  Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 10, far: 280 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  sun.position.copy(moonDir).multiplyScalar(130);
  scene.add(sun, sun.target);
  const lu = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), moonDir).normalize();
  const lv = new THREE.Vector3().crossVectors(moonDir, lu).normalize();
  const texel = (SH * 2) / 2048;
  const snapped = new THREE.Vector3();

  // ------------------------------------------------------------ layout: pads + roads (from projects)
  const sites = projects.map((p) => {
    const pos = new THREE.Vector2(p.position[0], p.position[1]);
    const pad = pos.clone().add(pos.clone().multiplyScalar(-1).normalize().multiplyScalar(PAD_OFFSET));
    return { p, pos, pad };
  });
  const BUILD_CLEAR = 13; // building footprint <= 16x16 -> half-diagonal 11.3
  const PAD_CLEAR = 6;

  function segDist(px, pz, ax, az, bx, bz) {
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    let t = ((px - ax) * dx + (pz - az) * dz) / l2;
    t = Math.max(0, Math.min(1, t));
    return { d: Math.hypot(px - (ax + dx * t), pz - (az + dz * t)), t };
  }
  function route(self) {
    const blockers = [];
    for (const s of sites) if (s !== self) blockers.push({ c: s.pos, r: BUILD_CLEAR });
    for (const s of sites) if (s !== self) blockers.push({ c: s.pad, r: PAD_CLEAR });
    const pts = [new THREE.Vector2(0, 0), self.pad.clone()];
    for (let iter = 0; iter < 10; iter++) {
      let changed = false;
      for (let k = 0; k < pts.length - 1 && !changed; k++) {
        const a = pts[k], b = pts[k + 1];
        for (const bl of blockers) {
          const { d, t } = segDist(bl.c.x, bl.c.y, a.x, a.y, b.x, b.y);
          if (d >= bl.r || t <= 0.001 || t >= 0.999) continue;
          const dir = b.clone().sub(a).normalize();
          const n = new THREE.Vector2(-dir.y, dir.x);
          const lateral = bl.c.clone().sub(a).dot(n);
          const side = lateral > 0 ? -1 : 1;
          const base = bl.c.clone().addScaledVector(n, side * (bl.r + 3));
          const w1 = base.clone().addScaledVector(dir, -bl.r * 0.7);
          const w2 = base.clone().addScaledVector(dir, bl.r * 0.7);
          pts.splice(k + 1, 0, w1, w2);
          changed = true;
          break;
        }
      }
      if (!changed) break;
    }
    const curve = new THREE.CatmullRomCurve3(pts.map((v) => new THREE.Vector3(v.x, 0, v.y)), false, 'centripetal');
    const len = curve.getLength();
    const sp = curve.getSpacedPoints(Math.max(2, Math.ceil(len / 0.75)));
    return { site: self, pts: sp.map((v) => new THREE.Vector2(v.x, v.z)), len };
  }
  const roads = sites.map(route);
  const roadSamples = [];
  for (const r of roads) for (let i = 0; i < r.pts.length; i += 2) roadSamples.push(r.pts[i]);
  function distToRoads(x, z) {
    let m = Infinity;
    for (const p of roadSamples) { const d = (p.x - x) ** 2 + (p.y - z) ** 2; if (d < m) m = d; }
    return Math.sqrt(m);
  }
  const LETTER = { x0: -14, x1: 14, z0: -27, z1: -12 };
  function inLettering(x, z, m = 0) { return x > LETTER.x0 - m && x < LETTER.x1 + m && z > LETTER.z0 - m && z < LETTER.z1 + m; }
  const propZones = []; // {x,z,r}
  function blocked(x, z, rad, { roadM = 2.5, allowLetters = false } = {}) {
    const r = Math.hypot(x, z);
    if (r < 11 + rad) return true;
    if (!allowLetters && inLettering(x, z, rad)) return true;
    for (const s of sites) {
      if (Math.hypot(x - s.pos.x, z - s.pos.y) < BUILD_CLEAR + rad) return true;
      if (Math.hypot(x - s.pad.x, z - s.pad.y) < PAD_CLEAR + rad) return true;
    }
    if (distToRoads(x, z) < ROAD_W / 2 + roadM + rad) return true;
    for (const p of propZones) if (Math.hypot(x - p.x, z - p.z) < p.r + rad) return true;
    return false;
  }
  function findSpot(x, z, rad, opts) {
    for (let ring = 0; ring <= 12; ring++) {
      const steps = ring === 0 ? 1 : ring * 8;
      for (let s = 0; s < steps; s++) {
        const a = (s / steps) * Math.PI * 2, px = x + Math.cos(a) * ring * 1.5, pz = z + Math.sin(a) * ring * 1.5;
        if (Math.hypot(px, pz) < 95 - rad && !blocked(px, pz, rad, opts)) return new THREE.Vector2(px, pz);
      }
    }
    console.warn('[world] no clear spot near', x, z);
    return null;
  }

  // ------------------------------------------------------------ ground (one mesh)
  {
    const gb = new GB();
    const radii = [];
    for (let r = 3.2; r < ISLAND_R - 1; r += 3.4) radii.push(r);
    radii.push(ISLAND_R, 112.5, 115, 118, 121, 124, 127, 131, 137, 146, 160);
    const N = 128, step = (Math.PI * 2) / N;
    const rings = radii.map((r, i) => {
      const ring = [];
      for (let j = 0; j < N; j++) {
        const jr = r === ISLAND_R ? 0 : (hash2(i * 131, j * 17) - 0.5) * (r > ISLAND_R ? 0.8 : 1.6);
        const a = j * step + (i % 2) * step * 0.5 + (hash2(i * 7, j * 29) - 0.5) * step * 0.5;
        const rr = r + jr;
        const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
        ring.push([x, groundHeight(Math.hypot(x, z)), z]);
      }
      return ring;
    });
    const cGrass = [new THREE.Color('#141a2e'), new THREE.Color('#10162a'), new THREE.Color('#1a1f3a')];
    const cSand = new THREE.Color('#262c42'), cWet = new THREE.Color('#1c2133'), cDeep = new THREE.Color('#121626');
    const tmp = new THREE.Color();
    const faceColor = (a, b, c) => {
      const x = (a[0] + b[0] + c[0]) / 3, z = (a[2] + b[2] + c[2]) / 3, r = Math.hypot(x, z);
      const ang = Math.atan2(z, x);
      const edge = 104 + (vnoise(Math.cos(ang) * 4 + 10, Math.sin(ang) * 4 + 10) - 0.5) * 5;
      const jit = 0.9 + hash2(Math.round(x * 10), Math.round(z * 10)) * 0.2;
      if (r < edge) {
        const n = fbm(x * 0.035, z * 0.035);
        tmp.copy(cGrass[0]).lerp(n > 0.5 ? cGrass[2] : cGrass[1], Math.abs(n - 0.5) * 2);
      } else if (r < 121) tmp.copy(cSand);
      else if (r < 126) tmp.copy(cWet);
      else tmp.copy(cDeep);
      return tmp.clone().multiplyScalar(jit);
    };
    const tri = (a, b, c) => gb.tri(a, b, c, faceColor(a, b, c));
    const center = [0, 0, 0];
    for (let j = 0; j < N; j++) tri(center, rings[0][j], rings[0][(j + 1) % N]);
    for (let i = 0; i < rings.length - 1; i++) {
      for (let j = 0; j < N; j++) {
        const j1 = (j + 1) % N;
        const a = rings[i][j], b = rings[i][j1], c = rings[i + 1][j], d = rings[i + 1][j1];
        if (i % 2 === 0) { tri(a, c, d); tri(a, d, b); } else { tri(a, c, b); tri(b, c, d); }
      }
    }
    const groundMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95, metalness: 0.05 });
    groundMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uTime;
      shader.uniforms.uGrid = { value: NEON.cyan };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWP;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWP;\nuniform float uTime;\nuniform vec3 uGrid;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  vec2 gp = vWP.xz / 6.0;
  vec2 gg = abs(fract(gp - 0.5) - 0.5) / max(fwidth(gp), vec2(1e-4));
  float line = 1.0 - min(min(gg.x, gg.y), 1.0);
  float r = length(vWP.xz);
  float fade = 1.0 - smoothstep(97.0, 103.0, r);
  float camFade = 1.0 - smoothstep(55.0, 150.0, length(vWP - cameraPosition));
  float pulse = 0.5 + 0.5 * sin(r * 0.22 - uTime * 1.6);
  totalEmissiveRadiance += uGrid * line * fade * camFade * (0.07 + 0.22 * pulse * pulse * pulse);
}`);
    };
    const ground = new THREE.Mesh(gb.build(), groundMat);
    ground.receiveShadow = true;
    ground.name = 'ground';
    scene.add(ground);
  }

  // ------------------------------------------------------------ ocean (one mesh, shader waves)
  {
    const gb = new GB();
    const radii = [];
    for (let r = 100; r < 860; r *= 1.055) radii.push(r);
    const N = 160, step = (Math.PI * 2) / N;
    const rings = radii.map((r, i) => {
      const ring = [];
      for (let j = 0; j < N; j++) {
        const a = j * step + (i % 2) * step * 0.5 + (hash2(i * 3, j * 11) - 0.5) * step * 0.4;
        const rr = r * (1 + (hash2(i * 13, j * 5) - 0.5) * 0.03);
        ring.push([Math.cos(a) * rr, 0, Math.sin(a) * rr]);
      }
      return ring;
    });
    const w = new THREE.Color(1, 1, 1);
    for (let i = 0; i < rings.length - 1; i++) {
      for (let j = 0; j < N; j++) {
        const j1 = (j + 1) % N;
        const a = rings[i][j], b = rings[i][j1], c = rings[i + 1][j], d = rings[i + 1][j1];
        gb.tri(a, c, d, w); gb.tri(a, d, b, w);
      }
    }
    const oceanMat = new THREE.MeshStandardMaterial({ color: '#0a3a46', flatShading: true, roughness: 0.25, metalness: 0.2 });
    const U = { uDeep: { value: new THREE.Color('#031820') }, uShallow: { value: new THREE.Color('#0b4f5c') }, uFoam: { value: NEON.cyan } };
    oceanMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uTime;
      Object.assign(shader.uniforms, U);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
uniform float uTime; varying float vH; varying vec3 vWP;
float waveH(vec2 p){
  return 0.20*sin(p.x*0.11 + uTime*1.05) + 0.15*sin(p.y*0.13 + uTime*0.85 + 1.3)
       + 0.09*sin((p.x+p.y)*0.27 + uTime*1.9) + 0.05*sin((p.x-p.y)*0.5 + uTime*2.6);
}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
  float wh = waveH(position.xz);
  transformed.y += wh; vH = wh;`)
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform float uTime; uniform vec3 uDeep, uShallow, uFoam; varying float vH; varying vec3 vWP;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
  float vR = length(vWP.xz);
  float sh = 1.0 - smoothstep(${SHORE_R}.0, 190.0, vR);
  diffuseColor.rgb = mix(uDeep, uShallow, sh);`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  float vR = length(vWP.xz);
  float wob = sin(vWP.x * 0.31 + uTime * 1.3) + cos(vWP.z * 0.27 - uTime * 1.1);
  float foam = 1.0 - smoothstep(${SHORE_R}.4, 127.0 + wob * 0.5, vR);
  float crest = smoothstep(0.30, 0.46, vH);
  vec2 gp = vWP.xz / 9.0 + vec2(uTime * 0.05, uTime * 0.02);
  vec2 gg = abs(fract(gp - 0.5) - 0.5) / max(fwidth(gp), vec2(1e-4));
  float gl = (1.0 - min(min(gg.x, gg.y), 1.0)) * (0.5 + 0.5 * sin(uTime * 0.9 + vWP.x * 0.05 + vWP.z * 0.07));
  float camFade = 1.0 - smoothstep(60.0, 260.0, length(vWP - cameraPosition));
  totalEmissiveRadiance += uFoam * (foam * 2.4 + crest * 0.25 + gl * 0.10 * camFade);
}`);
    };
    const ocean = new THREE.Mesh(gb.build(), oceanMat);
    ocean.position.y = SEA_LEVEL;
    ocean.name = 'ocean';
    scene.add(ocean);
  }

  // ------------------------------------------------------------ physics ground + boundary wall
  const groundBody = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Plane() });
  groundBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  physicsWorld.addBody(groundBody);
  {
    const SEG = 64, segLen = (2 * Math.PI * (WALL_R + 0.5)) / SEG;
    for (let i = 0; i < SEG; i++) {
      const a = (i / SEG) * Math.PI * 2;
      const b = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Box(new CANNON.Vec3(segLen / 2 + 0.3, 3, 0.5)) });
      b.position.set(Math.cos(a) * (WALL_R + 0.5), 2, Math.sin(a) * (WALL_R + 0.5));
      b.quaternion.setFromEuler(0, -a + Math.PI / 2, 0);
      physicsWorld.addBody(b);
    }
  }

  // ------------------------------------------------------------ roads: dark base + glowing lines
  {
    const base = new GB(), glow = new GB();
    const cBase = new THREE.Color('#0b1020'), cPlaza = new THREE.Color('#0e1428'), cPlaza2 = new THREE.Color('#121a33');
    const cEdge = NEON.cyan.clone().multiplyScalar(2.2);
    const cDash = NEON.white.clone().multiplyScalar(1.6);
    const cMag = NEON.magenta.clone().multiplyScalar(2.0);
    const Y_BASE = 0.02, Y_PLAZA = 0.035, Y_LINE = 0.05;

    // ribbon along points at lateral offset, between distances [d0, d1]
    function ribbon(gb, pts, cum, width, offset, y, col, d0 = 0, d1 = Infinity, dash = null) {
      const half = width / 2;
      const L = [], R = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        let tx = b.x - a.x, tz = b.y - a.y; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
        const nx = -tz, nz = tx;
        const cx = pts[i].x + nx * offset, cz = pts[i].y + nz * offset;
        L.push([cx + nx * half, y, cz + nz * half]);
        R.push([cx - nx * half, y, cz - nz * half]);
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const dm = (cum[i] + cum[i + 1]) / 2;
        if (dm < d0 || dm > d1) continue;
        if (dash && (dm - d0) % dash[1] > dash[0]) continue;
        gb.quad(L[i], R[i], R[i + 1], L[i + 1], col);
      }
    }
    for (const rd of roads) {
      const cum = [0];
      for (let i = 1; i < rd.pts.length; i++) cum.push(cum[i - 1] + rd.pts[i].distanceTo(rd.pts[i - 1]));
      const total = cum[cum.length - 1];
      ribbon(base, rd.pts, cum, ROAD_W, 0, Y_BASE, cBase);
      ribbon(glow, rd.pts, cum, 0.16, ROAD_W / 2 - 0.25, Y_LINE, cEdge, 11.8, total - 4.2);
      ribbon(glow, rd.pts, cum, 0.16, -(ROAD_W / 2 - 0.25), Y_LINE, cEdge, 11.8, total - 4.2);
      ribbon(glow, rd.pts, cum, 0.22, 0, Y_LINE, cDash, 13, total - 5.5, [2, 5]);
      const end = rd.pts[rd.pts.length - 1];
      base.disc(end.x, end.y, 0, ROAD_W / 2, Y_BASE, cBase, 20);
    }
    // spawn plaza
    for (let i = 0; i < 24; i++) {
      const a0 = (i / 24) * Math.PI * 2, a1 = ((i + 1) / 24) * Math.PI * 2;
      const c = i % 2 ? cPlaza : cPlaza2;
      base.tri([0, Y_PLAZA, 0], [Math.cos(a0) * 11.5, Y_PLAZA, Math.sin(a0) * 11.5], [Math.cos(a1) * 11.5, Y_PLAZA, Math.sin(a1) * 11.5], c);
    }
    glow.disc(0, 0, 11.2, 11.45, Y_LINE, cEdge, 64);
    glow.disc(0, 0, 7.0, 7.12, Y_LINE, cMag, 64);
    glow.disc(0, 0, 2.0, 2.18, Y_LINE, cEdge, 32);
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), px = -s * 0.07, pz = c * 0.07;
      const r0 = 8.6, r1 = i % 3 === 0 ? 10.7 : 9.9;
      glow.quad([c * r0 + px, Y_LINE, s * r0 + pz], [c * r1 + px, Y_LINE, s * r1 + pz], [c * r1 - px, Y_LINE, s * r1 - pz], [c * r0 - px, Y_LINE, s * r0 - pz], cEdge);
    }
    // neon line at the drivable edge (r = 110) — the "shoreline" boundary
    glow.disc(0, 0, ISLAND_R + 0.2, ISLAND_R + 0.45, 0.015, NEON.cyan.clone().multiplyScalar(1.6), 256);

    const baseMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.6, metalness: 0.2, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const baseMesh = new THREE.Mesh(base.build(), baseMat);
    baseMesh.receiveShadow = true;
    baseMesh.name = 'roads';
    scene.add(baseMesh);
    const glowMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const glowMesh = new THREE.Mesh(glow.build(), glowMat);
    glowMesh.name = 'road-glow';
    scene.add(glowMesh);
  }

  // ------------------------------------------------------------ ground lettering (canvas)
  {
    const cv = document.createElement('canvas');
    cv.width = 2048; cv.height = 1024;
    const ctx = cv.getContext('2d');
    const mono = 'ui-monospace, "SF Mono", Menlo, Consolas, "Courier New", monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const big = (OWNER && OWNER.short) || 'OKI';
    const sub = ((OWNER && OWNER.title) || 'ML / AI Engineer').toUpperCase();
    ctx.font = `800 520px ${mono}`;
    try { ctx.letterSpacing = '60px'; } catch (e) { /* older browsers */ }
    ctx.shadowColor = '#00e5ff'; ctx.shadowBlur = 50;
    ctx.fillStyle = '#00e5ff';
    ctx.fillText(big, 1024, 400);
    ctx.shadowBlur = 0; ctx.fillStyle = '#7ff3ff';
    ctx.fillText(big, 1024, 400);
    // magenta divider + corner brackets
    ctx.shadowColor = '#ff2bd6'; ctx.shadowBlur = 30; ctx.fillStyle = '#ff2bd6';
    ctx.fillRect(624, 700, 800, 18);
    ctx.lineWidth = 14; ctx.strokeStyle = '#00e5ff'; ctx.shadowColor = '#00e5ff';
    const br = (x, y, dx, dy) => { ctx.beginPath(); ctx.moveTo(x + dx * 110, y); ctx.lineTo(x, y); ctx.lineTo(x, y + dy * 110); ctx.stroke(); };
    br(170, 90, 1, 1); br(1878, 90, -1, 1); br(170, 960, 1, -1); br(1878, 960, -1, -1);
    try { ctx.letterSpacing = '18px'; } catch (e) { /* */ }
    let fs = 150;
    ctx.font = `700 ${fs}px ${mono}`;
    while (ctx.measureText(sub).width > 1600 && fs > 60) { fs -= 6; ctx.font = `700 ${fs}px ${mono}`; }
    ctx.shadowColor = '#00e5ff'; ctx.shadowBlur = 28; ctx.fillStyle = '#9ff6ff';
    ctx.fillText(sub, 1024, 850);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, color: new THREE.Color(1.25, 1.25, 1.25), polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
    const w = LETTER.x1 - LETTER.x0 - 2, h = w / 2; // 26 x 13 m
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, h).rotateX(-Math.PI / 2), mat);
    plane.position.set(0, 0.07, (LETTER.z0 + LETTER.z1) / 2);
    plane.renderOrder = 2;
    plane.name = 'lettering';
    scene.add(plane);
  }

  // ------------------------------------------------------------ instancing helper
  const dummy = new THREE.Object3D();
  function instanced(geo, items, { cast = true, receive = true, dynamic = false } = {}) {
    const mesh = new THREE.InstancedMesh(geo, neonMat, Math.max(1, items.length));
    mesh.count = items.length;
    if (dynamic) mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    items.forEach((it, i) => {
      dummy.position.set(it.x, it.y || 0, it.z);
      dummy.rotation.set(it.rx || 0, it.ry || 0, it.rz || 0);
      const s = it.s || 1;
      dummy.scale.set(it.sx || s, it.sy || s, it.sz || s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (it.color) mesh.setColorAt(i, it.color);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = cast; mesh.receiveShadow = receive;
    mesh.computeBoundingSphere();
    scene.add(mesh);
    return mesh;
  }
  function staticBox(x, y, z, hx, hy, hz, ry = 0) {
    const b = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Box(new CANNON.Vec3(hx, hy, hz)) });
    b.position.set(x, y, z);
    if (ry) b.quaternion.setFromEuler(0, ry, 0);
    physicsWorld.addBody(b);
    return b;
  }

  // ------------------------------------------------------------ props: ramp, crate stacks, cone rows
  // Placed first so scenery avoids them. Positions are anchors nudged to the nearest clear spot.
  const dynamicProps = []; // { body, mesh, index, synced }
  const ramps = [];
  let landing = null; // clear landing area beyond the ramp (no trees; a crate stack sits in it)
  {
    const rampAnchor = findSpot(Math.cos(0.46) * 25, Math.sin(0.46) * 25, 6.5, { roadM: 3 });
    if (rampAnchor) {
      const L = 9, H = 1.3, W = 4.4, T = 1.7, w = W / 2;
      const phi = Math.atan2(rampAnchor.y, rampAnchor.x);
      const cx = rampAnchor.x - Math.cos(phi) * L / 2, cz = rampAnchor.y - Math.sin(phi) * L / 2; // low end
      const gb = new GB();
      const dark = new THREE.Color('#1b2238'), top = new THREE.Color('#232c48');
      const edge = NEON.cyan.clone(), chev = NEON.lime.clone();
      const yAt = (x) => (x / L) * H;
      const topN = [-Math.sin(Math.atan2(H, L)), Math.cos(Math.atan2(H, L)), 0];
      const strips = [[-w, -w + 0.3, edge, 2.2], [-w + 0.3, w - 0.3, top, 0], [w - 0.3, w, edge, 2.2]];
      for (const [z0, z1, c, g] of strips) gb.quad([0, 0, z0], [0, 0, z1], [L, H, z1], [L, H, z0], c, g, topN);
      for (const s of [-1, 1]) gb.tri([0, 0, s * w], [L, H, s * w], [L, 0, s * w], dark, 0, [0, 0, s]);
      gb.quad([L, H, -w], [L, H, w], [L, 0, w], [L, 0, -w], dark, 0, [1, 0, 0]);
      gb.quad([L - 0.02, H - 0.08, -w], [L - 0.02, H - 0.08, w], [L - 0.02, H - 0.25, w], [L - 0.02, H - 0.25, -w], edge, 2.2, [1, 0, 0]);
      for (const u of [0.22, 0.44, 0.66, 0.88]) {
        const x = u * L;
        for (const s of [-1, 1]) {
          const p = (xx, zz) => [xx, yAt(xx) + 0.03, zz];
          gb.quad(p(x - 0.8, s * 1.2), p(x, 0), p(x + 0.4, 0), p(x - 0.4, s * 1.2), chev, 2.0, topN);
        }
      }
      const mesh = new THREE.Mesh(gb.build(), neonMat);
      mesh.position.set(cx, 0, cz);
      mesh.rotation.y = -phi;
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.name = 'ramp';
      scene.add(mesh);
      // physics: tilted box whose top face matches the ramp surface
      const theta = Math.atan2(H, L), Lp = Math.hypot(L, H);
      const local = new THREE.Vector3(L / 2 + Math.sin(theta) * T / 2, H / 2 - Math.cos(theta) * T / 2, 0);
      const qYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -phi);
      const qTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), theta);
      const q = qYaw.clone().multiply(qTilt);
      local.applyQuaternion(qYaw).add(new THREE.Vector3(cx, 0, cz));
      const body = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Box(new CANNON.Vec3(Lp / 2, T / 2, w)) });
      body.position.set(local.x, local.y, local.z);
      body.quaternion.set(q.x, q.y, q.z, q.w);
      physicsWorld.addBody(body);
      ramps.push({ mesh, body });
      propZones.push({ x: rampAnchor.x, z: rampAnchor.y, r: 6.5 });
      // keep the landing zone free of trees (props may still go there)
      landing = { x: rampAnchor.x + Math.cos(phi) * 14, z: rampAnchor.y + Math.sin(phi) * 14, r: 8 };
    }
  }

  // data crates
  const crateGeo = (() => {
    const parts = [prep(new THREE.BoxGeometry(0.94, 0.94, 0.94), '#3a4466', 0)];
    const e = 0.47, t = 0.1;
    for (const a of [-e, e]) for (const b of [-e, e]) {
      parts.push(prep(new THREE.BoxGeometry(1.0, t, t).translate(0, a, b), '#ffffff', 2.2));
      parts.push(prep(new THREE.BoxGeometry(t, 1.0, t).translate(a, 0, b), '#ffffff', 2.2));
      parts.push(prep(new THREE.BoxGeometry(t, t, 1.0).translate(a, b, 0), '#ffffff', 2.2));
    }
    // small status light on two faces
    parts.push(prep(new THREE.BoxGeometry(0.3, 0.08, 0.02).translate(0, 0.2, 0.48), '#ffffff', 12.5));
    parts.push(prep(new THREE.BoxGeometry(0.3, 0.08, 0.02).translate(0, 0.2, -0.48), '#ffffff', 12.5));
    return merge(parts);
  })();
  const crateItems = [], crateBodies = [];
  {
    const anchors = [[39, 20], [-23, 12], [18, -38], [-18, -38], [7, 18]];
    const tints = [NEON.cyan, NEON.magenta, NEON.lime];
    anchors.forEach(([ax, az], si) => {
      const spot = si === 0 && landing ? findSpot(landing.x, landing.z, 2.5) : findSpot(ax, az, 2.5);
      if (!spot) return;
      propZones.push({ x: spot.x, z: spot.y, r: 3 });
      const yaw = rand() * Math.PI;
      const fx = Math.cos(yaw), fz = -Math.sin(yaw);
      const layout = [[-1.02, 0], [0, 0], [1.02, 0], [-0.51, 1], [0.51, 1], [0, 2]];
      layout.forEach(([u, level]) => {
        const x = spot.x + fx * u, z = spot.y + fz * u, y = 0.5 + level * 1.0 + 0.002;
        const body = new CANNON.Body({ mass: 3, shape: new CANNON.Box(new CANNON.Vec3(0.5, 0.5, 0.5)), linearDamping: 0.05, angularDamping: 0.15 });
        body.position.set(x, y, z);
        body.quaternion.setFromEuler(0, yaw, 0);
        body.allowSleep = true; body.sleepSpeedLimit = 0.25; body.sleepTimeLimit = 0.6;
        physicsWorld.addBody(body);
        body.sleep();
        crateBodies.push(body);
        crateItems.push({ x, y, z, ry: yaw, color: tints[(si + level) % 3] });
      });
    });
  }
  if (landing) propZones.push(landing);
  const crateMesh = instanced(crateGeo, crateItems, { dynamic: true });
  crateBodies.forEach((body, i) => dynamicProps.push({ body, mesh: crateMesh, index: i, synced: false }));

  // neon cones
  const CONE_HY = 0.4;
  const coneGeo = (() => {
    const g = merge([
      prep(new THREE.BoxGeometry(0.6, 0.08, 0.6).translate(0, 0.04, 0), '#141a2e', 0),
      prep(new THREE.ConeGeometry(0.26, 0.72, 8).translate(0, 0.44, 0), '#ff2bd6', 1.4),
      prep(new THREE.CylinderGeometry(0.142, 0.17, 0.1, 8).translate(0, 0.40, 0), '#e8fbff', 2.6),
    ]);
    g.translate(0, -CONE_HY, 0);
    return g;
  })();
  const coneItems = [], coneBodies = [];
  {
    // two short slalom rows near spawn, each laid radially from an anchor angle
    const rows = [{ ang: Math.PI * 1.09, r0: 14, n: 7 }, { ang: Math.PI * 0.83, r0: 14, n: 6 }];
    for (const row of rows) {
      const len = (row.n - 1) * 2.4;
      const mid = row.r0 + len / 2;
      const spot = findSpot(Math.cos(row.ang) * mid, Math.sin(row.ang) * mid, len / 2 + 0.5, { roadM: 1 });
      if (!spot) continue;
      propZones.push({ x: spot.x, z: spot.y, r: len / 2 + 1 });
      const dir = spot.clone().normalize();
      const nrm = new THREE.Vector2(-dir.y, dir.x);
      for (let i = 0; i < row.n; i++) {
        const u = -len / 2 + i * 2.4, side = (i % 2 ? 1 : -1) * 0.6;
        const x = spot.x + dir.x * u + nrm.x * side, z = spot.y + dir.y * u + nrm.y * side;
        const body = new CANNON.Body({ mass: 0.6, shape: new CANNON.Box(new CANNON.Vec3(0.3, CONE_HY, 0.3)), linearDamping: 0.1, angularDamping: 0.2 });
        body.position.set(x, CONE_HY + 0.002, z);
        body.allowSleep = true; body.sleepSpeedLimit = 0.25; body.sleepTimeLimit = 0.6;
        physicsWorld.addBody(body);
        body.sleep();
        coneBodies.push(body);
        coneItems.push({ x, y: CONE_HY, z });
      }
    }
  }
  const coneMesh = instanced(coneGeo, coneItems, { dynamic: true });
  coneBodies.forEach((body, i) => dynamicProps.push({ body, mesh: coneMesh, index: i, synced: false }));

  // ------------------------------------------------------------ scenery geometry
  const pineGeo = merge([
    prep(new THREE.CylinderGeometry(0.14, 0.22, 1.2, 5).translate(0, 0.6, 0), '#241d2e'),
    prep(jitter(new THREE.ConeGeometry(1.5, 1.9, 7), 0.15, 3).translate(0, 1.9, 0), '#15302f'),
    prep(jitter(new THREE.ConeGeometry(1.1, 1.6, 7), 0.12, 4).translate(0, 2.9, 0), '#193836'),
    prep(jitter(new THREE.ConeGeometry(0.72, 1.3, 7), 0.1, 5).translate(0, 3.8, 0), '#1d403d'),
    prep(new THREE.OctahedronGeometry(0.2, 0).translate(0, 4.75, 0), '#00e5ff', 12.4),
  ]);
  const roundGeo = (() => {
    const parts = [
      prep(new THREE.CylinderGeometry(0.16, 0.26, 1.8, 6).translate(0, 0.9, 0), '#241d2e'),
      prep(jitter(new THREE.IcosahedronGeometry(1.35, 0), 0.35, 1).scale(1, 0.85, 1).translate(0, 2.5, 0), '#2a2347'),
      prep(jitter(new THREE.IcosahedronGeometry(0.9, 0), 0.25, 2).translate(0.45, 3.35, 0.2), '#30295a'),
    ];
    const fr = [[1.15, 2.7, 0.3], [-0.9, 2.3, 0.8], [0.2, 2.2, -1.15], [0.6, 3.9, 0.5], [-0.5, 3.0, -0.8]];
    for (const [x, y, z] of fr) parts.push(prep(new THREE.OctahedronGeometry(0.13, 0).translate(x, y, z), '#ff2bd6', 2.4));
    return merge(parts);
  })();
  const palmGeo = (() => {
    const parts = [];
    let x = 0, y = 0;
    for (let i = 0; i < 5; i++) {
      const g = new THREE.CylinderGeometry(0.15 - i * 0.012, 0.2 - i * 0.012, 0.95, 6).rotateZ(-0.07 * i).translate(x, y + 0.45, 0);
      parts.push(prep(g, i % 2 ? '#2a2433' : '#332b3e'));
      x += Math.sin(0.07 * i) * 0.9; y += Math.cos(0.07 * i) * 0.88;
    }
    for (let k = 0; k < 7; k++) {
      const g = new THREE.ConeGeometry(0.42, 2.7, 4);
      g.rotateZ(-Math.PI / 2); g.translate(1.35, 0, 0); g.scale(1, 0.22, 1);
      g.rotateZ(-0.45 + (k % 2) * 0.15); g.rotateY((k / 7) * Math.PI * 2 + 0.3); g.translate(x, y + 0.1, 0);
      parts.push(prep(g, k % 2 ? '#163a35' : '#1a443e'));
    }
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2;
      parts.push(prep(new THREE.IcosahedronGeometry(0.16, 0).translate(x + Math.cos(a) * 0.25, y - 0.15, Math.sin(a) * 0.25), '#b6ff3b', 2.0));
    }
    return merge(parts);
  })();
  const pylonGeo = merge([
    prep(new THREE.BoxGeometry(1.1, 0.3, 1.1).translate(0, 0.15, 0), '#1b2238'),
    prep(new THREE.CylinderGeometry(0.1, 0.2, 7, 6).translate(0, 3.6, 0), '#232c48'),
    prep(new THREE.TorusGeometry(0.42, 0.05, 4, 12).rotateX(Math.PI / 2).translate(0, 3.2, 0), '#00e5ff', 2.2),
    prep(new THREE.TorusGeometry(0.34, 0.05, 4, 12).rotateX(Math.PI / 2).translate(0, 5.0, 0), '#00e5ff', 2.2),
    prep(new THREE.BoxGeometry(1.8, 0.08, 0.08).translate(0, 6.3, 0), '#232c48'),
    prep(new THREE.BoxGeometry(0.08, 0.08, 1.2).translate(0, 5.7, 0), '#232c48'),
    prep(new THREE.BoxGeometry(0.12, 0.12, 0.12).translate(0.9, 6.3, 0), '#b6ff3b', 2.0),
    prep(new THREE.BoxGeometry(0.12, 0.12, 0.12).translate(-0.9, 6.3, 0), '#b6ff3b', 2.0),
    prep(new THREE.OctahedronGeometry(0.24, 0).translate(0, 7.35, 0), '#ff2bd6', 13.5),
  ]);
  const rockGeo = merge([prep(jitter(new THREE.DodecahedronGeometry(1, 0), 0.35, 7).scale(1, 0.65, 1), '#1c2032')]);
  const crystalGeo = (() => {
    const parts = [];
    const spec = [[0, 0, 0, 1.6, 0], [0.45, 0, 0.2, 1.0, 0.35], [-0.35, 0, 0.3, 0.9, -0.4], [0.1, 0, -0.45, 1.2, 0.25]];
    for (const [x, , z, h, tilt] of spec) {
      const prism = merge([
        prep(new THREE.CylinderGeometry(0.18, 0.2, h, 6).translate(0, h / 2, 0), '#ffffff', 1.5),
        prep(new THREE.ConeGeometry(0.18, 0.35, 6).translate(0, h + 0.175, 0), '#ffffff', 2.6),
      ]);
      prism.rotateZ(tilt); prism.rotateY(x * 3); prism.translate(x, 0, z);
      parts.push(prism);
    }
    parts.push(prep(jitter(new THREE.DodecahedronGeometry(0.55, 0), 0.2, 9).scale(1.3, 0.45, 1.3), '#1c2032'));
    return merge(parts.map((p) => { p.deleteAttribute('normal'); return p; }));
  })();

  // ------------------------------------------------------------ scatter scenery (respecting clear zones)
  const placed = [];
  function farFromPlaced(x, z, d) { for (const p of placed) if ((p.x - x) ** 2 + (p.z - z) ** 2 < d * d) return false; return true; }
  function scatter(count, { rMin, rMax, rad, spacing, roadM = 2, cluster = true, tries = 40 }) {
    const out = [];
    for (let k = 0; k < count * tries && out.length < count; k++) {
      const r = Math.sqrt(rMin * rMin + rand() * (rMax * rMax - rMin * rMin)), a = rand() * Math.PI * 2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (cluster && fbm(x * 0.03 + 20, z * 0.03 - 7) < 0.42 && rand() > 0.2) continue;
      if (blocked(x, z, rad, { roadM }) || !farFromPlaced(x, z, spacing)) continue;
      placed.push({ x, z });
      out.push({ x, z });
    }
    return out;
  }
  const treeScale = () => 0.8 + rand() * 0.6;
  const shade = () => { const v = 0.85 + rand() * 0.3; return new THREE.Color(v, v, v); };

  const pylons = scatter(16, { rMin: 18, rMax: 96, rad: 1, spacing: 18, roadM: 1, cluster: false }).map((p) => ({ ...p, ry: rand() * 6.28, s: 0.9 + rand() * 0.3 }));
  const crystalTints = [NEON.magenta, NEON.cyan, NEON.lime];
  const crystals = scatter(16, { rMin: 16, rMax: 100, rad: 1.2, spacing: 12, cluster: false }).map((p, i) => ({ ...p, ry: rand() * 6.28, s: 0.9 + rand() * 0.8, color: crystalTints[i % 3] }));
  const pines = scatter(110, { rMin: 14, rMax: 100, rad: 1.2, spacing: 2.6 }).map((p) => ({ ...p, ry: rand() * 6.28, s: treeScale(), color: shade() }));
  const rounds = scatter(90, { rMin: 14, rMax: 100, rad: 1.3, spacing: 3 }).map((p) => ({ ...p, ry: rand() * 6.28, s: treeScale(), color: shade() }));
  const palms = scatter(34, { rMin: 103.5, rMax: 108.5, rad: 1, spacing: 5, cluster: false }).map((p) => ({ ...p, ry: rand() * 6.28, s: 0.9 + rand() * 0.4 }));
  const rocks = scatter(45, { rMin: 14, rMax: 104, rad: 1.2, spacing: 2.5, cluster: false }).map((p) => ({ ...p, y: 0.05, ry: rand() * 6.28, rx: (rand() - 0.5) * 0.3, sx: 0.6 + rand() * 1.4, sy: 0.6 + rand() * 1.0, sz: 0.6 + rand() * 1.4, color: shade() }));
  // decorative rocks in the shallows (outside the wall; visual only)
  for (let i = 0; i < 26; i++) {
    const r = 114 + rand() * 26, a = rand() * Math.PI * 2, s = 0.8 + rand() * 2.2;
    rocks.push({ x: Math.cos(a) * r, z: Math.sin(a) * r, y: groundHeight(r) + 0.1, ry: rand() * 6.28, sx: s, sy: s * (0.6 + rand() * 0.6), sz: s * (0.8 + rand() * 0.5), color: shade(), noBody: true });
  }

  // Trees have no collision body: they bend away from the car and spring back, so going off-road never traps anyone.
  const bendy = [
    { mesh: instanced(pineGeo, pines, { dynamic: true }), items: pines },
    { mesh: instanced(roundGeo, rounds, { dynamic: true }), items: rounds },
    { mesh: instanced(palmGeo, palms, { dynamic: true }), items: palms },
  ];
  for (const b of bendy) for (const it of b.items) { it.bend = 0; it.vel = 0; it.ax = 1; it.az = 0; }
  const bendAxis = new THREE.Vector3(), bendQ = new THREE.Quaternion(), baseQ = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0);
  const BEND_R = 2.6, BEND_MAX = 1.25;
  function updateTrees(dt, car) {
    const h = Math.min(dt, 1 / 30);
    for (const { mesh, items } of bendy) {
      let dirty = false;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const dx = it.x - car.x, dz = it.z - car.z, d2 = dx * dx + dz * dz;
        const near = d2 < BEND_R * BEND_R && car.y < 3;
        if (!near && it.bend === 0) continue;
        let target = 0;
        if (near) {
          const d = Math.sqrt(d2);
          // Fix the fall direction at first touch; re-aiming every frame makes a tree spin as the car passes over it.
          if (it.bend < 0.05 && d > 0.01) { it.ax = dz / d; it.az = -dx / d; }
          target = BEND_MAX * Math.min(1, (BEND_R - d) / 1.1);
        }
        it.vel += ((target - it.bend) * (near ? 260 : 60) - it.vel * (near ? 28 : 7)) * h;
        it.bend += it.vel * h;
        if (!near && Math.abs(it.bend) < 0.004 && Math.abs(it.vel) < 0.02) { it.bend = 0; it.vel = 0; }
        bendQ.setFromAxisAngle(bendAxis.set(it.ax, 0, it.az), it.bend);
        dummy.position.set(it.x, 0, it.z);
        dummy.quaternion.copy(bendQ).multiply(baseQ.setFromAxisAngle(UP, it.ry));
        dummy.scale.setScalar(it.s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        dirty = true;
      }
      if (dirty) mesh.instanceMatrix.needsUpdate = true;
    }
  }
  instanced(pylonGeo, pylons);
  instanced(rockGeo, rocks);
  instanced(crystalGeo, crystals);

  for (const t of pylons) staticBox(t.x, 1.5, t.z, 0.55, 1.5, 0.55, t.ry);
  for (const t of crystals) staticBox(t.x, 0.6, t.z, 0.6 * t.s, 0.6, 0.6 * t.s);
  for (const r of rocks) {
    if (r.noBody || Math.max(r.sx, r.sz) < 0.8) continue;
    const b = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Sphere(0.75 * Math.max(r.sx, r.sz) * 0.8) });
    b.position.set(r.x, -0.1, r.z);
    physicsWorld.addBody(b);
  }

  // cannon-es caches each body's bounding box at construction. Bodies rotated or moved after that keep a
  // stale box, and wheel rays then skip them (the ground vanished for z > 0, so the car sat on its belly).
  for (const b of physicsWorld.bodies) b.aabbNeedsUpdate = true;

  // ------------------------------------------------------------ update
  const SLEEPING = CANNON.Body.SLEEPING ?? 2;
  const spawnPoint = new THREE.Vector3(0, 0, 0);
  function update(dt, t, carPosition) {
    uTime.value = t;
    // moonlight shadow camera follows the car, snapped to shadow texels to avoid shimmer
    if (carPosition) {
      const a = Math.round(carPosition.dot(lu) / texel) * texel;
      const b = Math.round(carPosition.dot(lv) / texel) * texel;
      const c = carPosition.dot(moonDir);
      snapped.copy(lu).multiplyScalar(a).addScaledVector(lv, b).addScaledVector(moonDir, c);
      sun.target.position.copy(snapped);
      sun.position.copy(snapped).addScaledVector(moonDir, 130);
      sun.target.updateMatrixWorld();
      updateTrees(dt, carPosition);
    }
    // sync knock-over props
    let dirtyCrate = false, dirtyCone = false;
    for (const p of dynamicProps) {
      const sleeping = p.body.sleepState === SLEEPING;
      if (sleeping && p.synced) continue;
      dummy.position.copy(p.body.position);
      dummy.quaternion.copy(p.body.quaternion);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      p.mesh.setMatrixAt(p.index, dummy.matrix);
      p.synced = sleeping;
      if (p.mesh === crateMesh) dirtyCrate = true; else dirtyCone = true;
    }
    if (dirtyCrate) { crateMesh.instanceMatrix.needsUpdate = true; crateMesh.computeBoundingSphere(); }
    if (dirtyCone) { coneMesh.instanceMatrix.needsUpdate = true; coneMesh.computeBoundingSphere(); }
  }

  return {
    update,
    spawnPoint,
    islandRadius: ISLAND_R,
    // extras for integration / debugging
    groundBody,
    sun,
    roads: roads.map((r) => ({ id: r.site.p.id, points: r.pts, length: r.len })),
    pads: sites.map((s) => ({ id: s.p.id, x: s.pad.x, z: s.pad.y })),
  };
}
