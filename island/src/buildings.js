// Buildings: one low-poly TECHY landmark per project, each with a static physics body,
// a holographic name sign and a neon hex pad. Built to CONTRACTS.md (agent: BUILDINGS).
//
// Look: dark circuit-board bodies, bright emissive neon trims in each project's accent
// colour (bright enough for the lead's bloom pass, threshold ~0.82), everything else dark.
//
// Conventions inside every builder: local +Z is the building's FRONT, rotated to face the
// island centre (toward its pad). Footprints stay within ~7.5 m of the origin toward the
// front so the pad (12 m out, radius 4) stays clear.
//
// Draw calls: static parts of each building are merged into one mesh per material
// (Builder); repeated animated parts use InstancedMesh. Point lights capped at 6 in total.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const C = {
  body: '#1b2238', body2: '#232c48', deep: '#0e1222', metal: '#3b4566',
  cyan: '#00e5ff', magenta: '#ff2bd6', lime: '#b6ff3b', white: '#fdfdfd',
  green: '#4dff88', red: '#ff3b6b', gold: '#ffc94d',
};
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const SANS = 'Inter, "Segoe UI", system-ui, -apple-system, sans-serif';
const PAD_OFFSET = 12;
const PAD_RADIUS = 4;
const MAX_LIGHTS = 6;

// ---------------------------------------------------------------- materials
const matCache = new Map();
function stdMat(color, o = {}) {
  const key = 's' + color + JSON.stringify(o);
  if (!o.unique && matCache.has(key)) return matCache.get(key);
  const m = new THREE.MeshStandardMaterial({
    color, flatShading: true,
    roughness: o.roughness ?? 0.75, metalness: o.metalness ?? 0.15,
    transparent: !!o.transparent, opacity: o.opacity ?? 1,
  });
  if (o.emissive) { m.emissive = new THREE.Color(o.emissive); m.emissiveIntensity = o.emissiveIntensity ?? 1; }
  if (o.transparent) m.depthWrite = false;
  if (o.side !== undefined) m.side = o.side;
  if (!o.unique) matCache.set(key, m);
  return m;
}
/** Unlit neon: colour scaled above 1 so bloom picks it up. */
function neon(hex, k = 2.2, o = {}) {
  const key = 'n' + hex + k + JSON.stringify(o);
  if (!o.unique && matCache.has(key)) return matCache.get(key);
  const transparent = o.opacity !== undefined || !!o.additive;
  const m = new THREE.MeshBasicMaterial({
    color: new THREE.Color(hex).multiplyScalar(k), toneMapped: false, transparent,
    opacity: o.opacity ?? 1, depthWrite: !transparent, side: o.side ?? THREE.FrontSide,
    blending: o.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  if (!o.unique) matCache.set(key, m);
  return m;
}
function shade(hex, f) {
  const c = new THREE.Color(hex);
  c.lerp(new THREE.Color(f < 0 ? '#000000' : '#ffffff'), Math.abs(f));
  return '#' + c.getHexString();
}

// Circuit-board texture pair: dark base with grey traces (map) + white traces (emissiveMap).
let _circuit = null;
function circuitTextures() {
  if (_circuit) return _circuit;
  const S = 256;
  const base = document.createElement('canvas'); base.width = base.height = S;
  const glow = document.createElement('canvas'); glow.width = glow.height = S;
  const gb = base.getContext('2d'), gg = glow.getContext('2d');
  gb.fillStyle = C.body; gb.fillRect(0, 0, S, S);
  gg.fillStyle = '#000'; gg.fillRect(0, 0, S, S);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const paths = [];
  for (let i = 0; i < 26; i++) {
    let x = Math.round(rnd() * 16) * 16, y = Math.round(rnd() * 16) * 16;
    const pts = [[x, y]];
    for (let s = 0; s < 3; s++) {
      const len = (1 + Math.floor(rnd() * 4)) * 16, d = Math.floor(rnd() * 4);
      if (d === 0) x += len; else if (d === 1) y += len; else if (d === 2) { x += len; y += len; } else { x += len; y -= len; }
      pts.push([x, y]);
    }
    paths.push(pts);
  }
  for (const [g, col, w] of [[gb, '#3a4670', 3], [gg, '#ffffff', 2]]) {
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = w; g.lineJoin = 'round';
    for (const pts of paths) {
      g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
      for (const [x, y] of [pts[0], pts[pts.length - 1]]) { g.beginPath(); g.arc(x, y, w + 2, 0, Math.PI * 2); g.fill(); }
    }
  }
  const mk = (cv) => { const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; return t; };
  _circuit = { map: mk(base), emissiveMap: mk(glow) };
  _circuit.map.colorSpace = THREE.SRGBColorSpace;
  return _circuit;
}
/** Dark body with glowing circuit traces in the accent colour. */
function circuitMat(accent, intensity = 1.6) {
  const key = 'c' + accent + intensity;
  if (matCache.has(key)) return matCache.get(key);
  const { map, emissiveMap } = circuitTextures();
  const m = new THREE.MeshStandardMaterial({
    map, emissiveMap, emissive: new THREE.Color(accent), emissiveIntensity: intensity,
    roughness: 0.7, metalness: 0.2, flatShading: true,
  });
  matCache.set(key, m);
  return m;
}
const darkMat = () => stdMat(C.body2);
const deepMat = () => stdMat(C.deep, { roughness: 0.5 });
const metalMat = () => stdMat(C.metal, { roughness: 0.45, metalness: 0.5 });
const glassMat = (accent) => stdMat(shade(accent, -0.6), { transparent: true, opacity: 0.45, roughness: 0.1, metalness: 0.3, emissive: accent, emissiveIntensity: 0.35 });
const windowMat = (accent) => neon(shade(accent, 0.35), 1.5);

// ---------------------------------------------------------------- geometry helpers
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const _p = new THREE.Vector3(), _s = new THREE.Vector3();
function xform(geo, p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) {
  _q.setFromEuler(_e.set(r[0], r[1], r[2]));
  _m4.compose(_p.set(p[0], p[1], p[2]), _q, _s.set(s[0], s[1], s[2]));
  geo.applyMatrix4(_m4);
  return geo;
}
/** Collects static geometry and merges it into one mesh per material. */
class Builder {
  constructor() { this.byMat = new Map(); }
  add(geo, material, p, r, s) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    xform(g, p, r, s);
    if (!this.byMat.has(material)) this.byMat.set(material, []);
    this.byMat.get(material).push(g);
    return this;
  }
  build(parent, { cast = true, receive = true } = {}) {
    for (const [material, geos] of this.byMat) {
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (geos.length > 1) geos.forEach((g) => g.dispose());
      const mesh = new THREE.Mesh(merged, material);
      const glowing = material.isMeshBasicMaterial || material.transparent;
      mesh.castShadow = cast && !glowing;
      mesh.receiveShadow = receive && !glowing;
      parent.add(mesh);
    }
    this.byMat.clear();
  }
}
function addMesh(parent, geo, material, p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1], cast = false) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(p[0], p[1], p[2]); m.rotation.set(r[0], r[1], r[2]); m.scale.set(s[0], s[1], s[2]);
  m.castShadow = cast;
  parent.add(m);
  return m;
}
function instanced(geo, material, count, cast = false) {
  const im = new THREE.InstancedMesh(geo, material, count);
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  im.frustumCulled = false; // instances move; avoid stale bounds
  im.castShadow = cast;
  return im;
}
const Box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const Cyl = (rt, rb, h, seg = 10, open = false) => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open);
function prism(halfW, height, depth) { // triangular prism, ridge along Z, base y=0, z 0..depth
  const s = new THREE.Shape();
  s.moveTo(-halfW, 0); s.lineTo(halfW, 0); s.lineTo(0, height); s.closePath();
  return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false });
}
/** Neon outline of a box: 4 vertical corner strips + top and bottom perimeter. */
function edges(b, mat, w, h, d, cx, y0, cz, th = 0.12) {
  const hw = w / 2, hd = d / 2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.add(Box(th, h, th), mat, [cx + sx * hw, y0 + h / 2, cz + sz * hd]);
  for (const y of [y0 + h, y0 + th / 2]) {
    for (const sz of [-1, 1]) b.add(Box(w + th, th, th), mat, [cx, y, cz + sz * hd]);
    for (const sx of [-1, 1]) b.add(Box(th, th, d + th), mat, [cx + sx * hw, y, cz]);
  }
}
function checkGeometry(depth = 0.32) {
  const ck = new THREE.Shape();
  ck.moveTo(-1.1, 0.2); ck.lineTo(-0.4, -0.6); ck.lineTo(1.15, 0.95); ck.lineTo(0.9, 1.2);
  ck.lineTo(-0.4, -0.1); ck.lineTo(-0.85, 0.45); ck.closePath();
  return new THREE.ExtrudeGeometry(ck, { depth, bevelEnabled: false }).translate(0, -0.3, -depth / 2);
}
const dummy = new THREE.Object3D();

let lightsUsed = 0;
function addLight(parent, color, p, intensity = 60, distance = 24) {
  if (lightsUsed >= MAX_LIGHTS) return null;
  lightsUsed++;
  const l = new THREE.PointLight(color, intensity, distance, 2);
  l.position.set(p[0], p[1], p[2]);
  l.castShadow = false;
  parent.add(l);
  return l;
}

// ---------------------------------------------------------------- canvas helpers
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function canvasTex(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
function fitFont(ctx, text, weight, size, maxW, family = SANS) {
  let s = size;
  do { ctx.font = `${weight} ${s}px ${family}`; s -= 4; } while (ctx.measureText(text).width > maxW && s > 20);
}
function scanlines(g, W, H, step = 6, alpha = 0.45) {
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = `rgba(0,0,0,${alpha})`;
  for (let y = 0; y < H; y += step) g.fillRect(0, y, W, step / 2);
  g.restore();
}

// ---------------------------------------------------------------- holo sign + pad
function makeLabel(project) {
  const W = 1024, H = 256, col = project.color;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const rgb = new THREE.Color(col);
  const rgba = (a) => `rgba(${Math.round(rgb.r * 255)},${Math.round(rgb.g * 255)},${Math.round(rgb.b * 255)},${a})`;
  // panel
  roundRectPath(g, 16, 16, W - 32, H - 32, 18);
  g.fillStyle = rgba(0.16); g.fill();
  g.lineWidth = 4; g.strokeStyle = rgba(0.85); g.stroke();
  // corner brackets
  g.lineWidth = 10; g.strokeStyle = col;
  for (const [x, y, dx, dy] of [[8, 8, 1, 1], [W - 8, 8, -1, 1], [8, H - 8, 1, -1], [W - 8, H - 8, -1, -1]]) {
    g.beginPath(); g.moveTo(x, y + dy * 56); g.lineTo(x, y); g.lineTo(x + dx * 56, y); g.stroke();
  }
  // text with glow
  g.shadowColor = col; g.shadowBlur = 24;
  g.fillStyle = '#ffffff';
  fitFont(g, project.name, 800, 104, W - 120);
  g.textBaseline = 'alphabetic';
  g.fillText(project.name, 60, 136);
  g.shadowBlur = 10;
  g.fillStyle = rgba(1);
  const sub = `> ${project.subtitle || project.id}`;
  fitFont(g, sub, 600, 42, W - 130, MONO);
  g.fillText(sub, 62, 200);
  scanlines(g, W, H);
  const mat = new THREE.SpriteMaterial({
    map: canvasTex(c), transparent: true, depthWrite: false, toneMapped: false,
    blending: THREE.AdditiveBlending, color: new THREE.Color(1.6, 1.6, 1.6),
  });
  const sprite = new THREE.Sprite(mat);
  sprite.renderOrder = 10;
  return sprite;
}

let _hexTex = null;
function hexGridTexture() {
  if (_hexTex) return _hexTex;
  const S = 512, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  const r = 28, w = Math.sqrt(3) * r;
  g.strokeStyle = '#ffffff'; g.lineWidth = 3;
  for (let row = -1; row < S / (1.5 * r) + 1; row++) {
    for (let col = -1; col < S / w + 1; col++) {
      const cx = col * w + (row % 2 ? w / 2 : 0), cy = row * 1.5 * r;
      g.beginPath();
      for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + (k * Math.PI) / 3; const x = cx + r * 0.9 * Math.cos(a), y = cy + r * 0.9 * Math.sin(a); k ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.closePath(); g.stroke();
    }
  }
  // radial fade so the grid dissolves toward the ring
  g.globalCompositeOperation = 'destination-in';
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(0,0,0,0.9)'); grad.addColorStop(0.75, 'rgba(0,0,0,0.5)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad; g.fillRect(0, 0, S, S);
  _hexTex = new THREE.CanvasTexture(c);
  return _hexTex;
}
let _columnAlpha = null;
function columnAlpha() {
  if (_columnAlpha) return _columnAlpha;
  const c = document.createElement('canvas'); c.width = 4; c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, '#000'); grad.addColorStop(1, '#fff');
  g.fillStyle = grad; g.fillRect(0, 0, 4, 64);
  _columnAlpha = new THREE.CanvasTexture(c);
  return _columnAlpha;
}
function makePad(colorHex) {
  const group = new THREE.Group();
  const flat = (geo, mat, y, order = 2) => { const m = new THREE.Mesh(geo, mat); m.rotation.x = -Math.PI / 2; m.position.y = y; m.renderOrder = order; group.add(m); return m; };
  const mk = (k, opacity, extra = {}) => new THREE.MeshBasicMaterial({
    color: new THREE.Color(colorHex).multiplyScalar(k), transparent: true, opacity, toneMapped: false,
    depthWrite: false, blending: THREE.AdditiveBlending, ...extra,
  });
  const gridMat = mk(1.2, 0.5, { map: hexGridTexture() });
  const ringMat = mk(2.4, 0.7), innerMat = mk(2, 0.5), rippleMat = mk(2, 0), tickMat = mk(2.2, 0.8);
  const grid = flat(new THREE.CircleGeometry(PAD_RADIUS - 0.4, 6, Math.PI / 6), gridMat, 0);
  const ring = flat(new THREE.RingGeometry(PAD_RADIUS - 0.35, PAD_RADIUS, 6, 1, Math.PI / 6), ringMat, 0.005);
  const inner = flat(new THREE.RingGeometry(1.9, 2.05, 6, 1, 0), innerMat, 0.006);
  const ripple = flat(new THREE.RingGeometry(PAD_RADIUS - 0.12, PAD_RADIUS, 6, 1, Math.PI / 6), rippleMat, 0.007);
  // rotating tick marks around the ring
  const tb = new Builder();
  for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2; tb.add(new THREE.PlaneGeometry(0.12, 0.45), tickMat, [Math.sin(a) * (PAD_RADIUS + 0.45), Math.cos(a) * (PAD_RADIUS + 0.45), 0], [0, 0, -a]); }
  const ticks = new THREE.Group(); ticks.rotation.x = -Math.PI / 2; ticks.position.y = 0.008; group.add(ticks);
  tb.build(ticks, { cast: false, receive: false });
  ticks.children.forEach((m) => { m.renderOrder = 2; });
  const columnMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(colorHex).multiplyScalar(1.5), transparent: true, opacity: 0, alphaMap: columnAlpha(),
    side: THREE.DoubleSide, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending,
  });
  const column = new THREE.Mesh(Cyl(PAD_RADIUS, PAD_RADIUS, 1, 6, true).translate(0, 0.5, 0), columnMat);
  column.rotation.y = Math.PI / 6 + Math.PI / 2; // match hexagon orientation of the ring
  column.visible = false;
  group.add(column);
  return { group, gridMat, ringMat, innerMat, rippleMat, tickMat, grid, ring, inner, ripple, ticks, column, columnMat, rip: 0 };
}
function animatePad(pad, dt, t, act, idx) {
  const pulse = 0.5 + 0.5 * Math.sin(t * 2.4 + idx * 0.8);
  pad.ringMat.opacity = THREE.MathUtils.lerp(0.45 + 0.3 * pulse, 1, act);
  pad.gridMat.opacity = 0.25 + 0.15 * pulse + 0.5 * act;
  pad.innerMat.opacity = 0.3 + 0.6 * act;
  pad.tickMat.opacity = 0.35 + 0.6 * act;
  const s = 1 + 0.02 * pulse + 0.04 * act;
  pad.ring.scale.set(s, s, 1);
  pad.inner.rotation.z = -t * 0.8;
  pad.ticks.rotation.z = t * (0.3 + act * 1.2);
  pad.rip = (pad.rip + dt * (0.6 + act * 0.6)) % 1;
  const rs = 1 + pad.rip * 0.45;
  pad.ripple.scale.set(rs, rs, 1);
  pad.rippleMat.opacity = (1 - pad.rip) * (0.15 + 0.8 * act);
  pad.column.visible = act > 0.01;
  pad.columnMat.opacity = 0.5 * act;
  pad.column.scale.y = 0.6 + 2.4 * act;
}

// ---------------------------------------------------------------- styles
// Each style: (ctx) => { label: [x,y,z] local anchor }.
// ctx = { b, group, project, accentHex, anim, shapes }

/** ForgeAI: factory; 11 chimneys (one per agent) fire glowing particles in sequence; conveyor ships code crates. */
function buildFactory(ctx) {
  const { b, group, accentHex: A, anim, shapes } = ctx;
  const body = circuitMat(A), dark = darkMat(), deep = deepMat(), metal = metalMat();
  const trim = neon(A, 2.4), win = windowMat(A);

  b.add(Box(12.6, 0.4, 8.6), deep, [0, 0.2, -1]);
  b.add(Box(12, 5.6, 8), body, [0, 3.2, -1]);
  edges(b, trim, 12, 5.6, 8, 0, 0.4, -1);
  b.add(Box(12.15, 0.12, 8.15), trim, [0, 1.0, -1]);
  const d = 8 / 3;
  const tooth = new THREE.Shape();
  tooth.moveTo(0, 0); tooth.lineTo(d, 0); tooth.lineTo(0, 1.8); tooth.closePath();
  for (let i = 0; i < 3; i++) {
    b.add(new THREE.ExtrudeGeometry(tooth, { depth: 12, bevelEnabled: false }), dark, [6, 6.0, -5 + i * d], [0, -Math.PI / 2, 0]);
    b.add(Box(11.6, 1.4, 0.06), win, [0, 6.8, -5 + i * d - 0.04]);
  }
  for (const sx of [-1, 1]) for (const z of [-4, -2, 0, 2]) b.add(Box(0.08, 1.6, 1.0), win, [sx * 6.03, 3.3, z]);
  for (const x of [-3.9, 3.9]) b.add(Box(2.2, 0.25, 0.08), trim, [x, 3.2, 3.03]);
  b.add(Box(3, 2.8, 0.2), deep, [0, 1.8, 3.05]);
  b.add(Box(3.4, 0.14, 0.3), trim, [0, 3.3, 3.1]);

  const tops = [];
  for (let i = 0; i < 11; i++) {
    const x = -5.5 + i * 1.1, h = 2.6 + ((i * 7) % 3) * 0.5, z = -3.6 + (i % 2) * 0.5;
    b.add(Cyl(0.28, 0.34, h, 6), dark, [x, 6 + h / 2, z]);
    b.add(Cyl(0.355, 0.355, 0.1, 6), trim, [x, 6 + h * 0.55, z]);
    tops.push(new THREE.Vector3(x, 6 + h, z));
  }
  const caps = instanced(Cyl(0.33, 0.33, 0.14, 6), new THREE.MeshBasicMaterial({ toneMapped: false }), 11);
  const cDim = new THREE.Color(A).multiplyScalar(0.35), cLit = new THREE.Color(shade(A, 0.4)).multiplyScalar(3);
  tops.forEach((p, i) => { dummy.position.set(p.x, p.y + 0.05, p.z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix(); caps.setMatrixAt(i, dummy.matrix); caps.setColorAt(i, cDim); });
  group.add(caps);
  const PUFFS = 4;
  const smoke = instanced(new THREE.OctahedronGeometry(0.32, 0), neon(A, 2.2, { opacity: 0.85, additive: true, unique: true }), 11 * PUFFS);
  group.add(smoke);

  // conveyor
  b.add(Box(2.2, 0.3, 4.4), dark, [0, 0.95, 5.2]);
  b.add(Box(1.9, 0.06, 4.4), deep, [0, 1.12, 5.2]);
  for (const sx of [-1, 1]) {
    b.add(Box(0.08, 0.08, 4.4), trim, [sx * 1.05, 1.22, 5.2]);
    for (const z of [3.5, 6.9]) b.add(Box(0.2, 0.8, 0.2), metal, [sx * 0.9, 0.4, z]);
  }
  const CRATES = 4;
  const crates = instanced(Box(0.75, 0.75, 0.75), stdMat('#ffffff', { unique: true, emissive: '#ffffff', emissiveIntensity: 0.0 }), CRATES, true);
  for (let k = 0; k < CRATES; k++) crates.setColorAt(k, new THREE.Color(k % 2 ? C.body2 : A));
  group.add(crates);
  const crateGlow = instanced(Box(0.8, 0.06, 0.8), new THREE.MeshBasicMaterial({ color: new THREE.Color(C.cyan).multiplyScalar(2.2), toneMapped: false }), CRATES);
  group.add(crateGlow);

  // gear
  const gear = new THREE.Group(); gear.position.set(0, 4.6, 3.15); group.add(gear);
  const gb = new Builder();
  gb.add(Cyl(0.95, 0.95, 0.3, 12), dark, [0, 0, 0], [Math.PI / 2, 0, 0]);
  gb.add(new THREE.TorusGeometry(0.95, 0.06, 4, 24), trim, [0, 0, 0.16]);
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; gb.add(Box(0.4, 0.45, 0.3), trim, [Math.sin(a) * 1.05, Math.cos(a) * 1.05, 0], [0, 0, -a]); }
  gb.add(Cyl(0.32, 0.32, 0.42, 6), neon(C.cyan, 2.2), [0, 0, 0], [Math.PI / 2, 0, 0]);
  gb.build(gear, { receive: false });

  addLight(group, A, [0, 10, -2], 50, 22);

  let clock = 0;
  anim.push((dt, t, act) => {
    clock += dt * (1 + act * 0.8);
    const active = Math.floor(clock * 1.6) % 11; // agents run in sequence
    for (let i = 0; i < 11; i++) caps.setColorAt(i, i === active ? cLit : cDim);
    caps.instanceColor.needsUpdate = true;
    let n = 0;
    for (let i = 0; i < 11; i++) {
      const top = tops[i], boost = i === active ? 1.5 : 1;
      for (let k = 0; k < PUFFS; k++) {
        const ph = (clock * 0.38 + k / PUFFS + i * 0.091) % 1;
        dummy.position.set(top.x + ph * 1.4, top.y + 0.25 + ph * 3.4, top.z + ph * 0.4);
        dummy.scale.setScalar(Math.max(0.001, Math.sin(ph * Math.PI) * (0.5 + 0.7 * (1 - ph)) * boost));
        dummy.rotation.set(ph * 4 + i, ph * 3 + k, 0);
        dummy.updateMatrix(); smoke.setMatrixAt(n++, dummy.matrix);
      }
    }
    smoke.instanceMatrix.needsUpdate = true;
    for (let k = 0; k < CRATES; k++) {
      const ph = (clock * 0.22 + k / CRATES) % 1;
      const s = Math.max(0.001, Math.min(1, ph * 8, (1 - ph) * 8));
      dummy.position.set(0, 1.53, 3.2 + ph * 4.0); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(s);
      dummy.updateMatrix(); crates.setMatrixAt(k, dummy.matrix);
      dummy.position.y = 1.53 + 0.39 * s; dummy.updateMatrix(); crateGlow.setMatrixAt(k, dummy.matrix);
    }
    crates.instanceMatrix.needsUpdate = true;
    crateGlow.instanceMatrix.needsUpdate = true;
    gear.rotation.z = -clock * 0.9;
  });

  shapes.push({ half: [6.3, 3.6, 4.3], offset: [0, 3.6, -1] }, { half: [1.1, 0.65, 2.2], offset: [0, 0.65, 5.2] });
  return { label: [0, 8.8, 4.6] };
}

/** OPTIEDGE: lab with bubbling neon test tubes and a spinning "verified" checkmark beacon. */
function buildLab(ctx) {
  const { b, group, accentHex: A, anim, shapes } = ctx;
  const body = circuitMat(A), dark = darkMat(), deep = deepMat(), metal = metalMat();
  const trim = neon(A, 2.4), win = windowMat(A);

  b.add(Box(10, 4.5, 8), body, [0, 2.25, 0]);
  edges(b, trim, 10, 4.5, 8, 0, 0, 0);
  b.add(Box(10.12, 0.14, 8.12), trim, [0, 3.8, 0]);
  b.add(Box(10.6, 0.4, 8.6), dark, [0, 4.7, 0]);
  b.add(Box(10.7, 0.1, 8.7), neon(C.cyan, 2), [0, 4.92, 0]);
  b.add(Box(2, 2.6, 0.15), deep, [0, 1.3, 4.05]);
  b.add(Box(2.3, 0.12, 0.2), trim, [0, 2.7, 4.1]);
  for (const x of [-3, 3]) b.add(Box(3, 1.0, 0.08), win, [x, 2.6, 4.03]);
  for (const sx of [-1, 1]) for (const z of [-2.2, 0.8]) b.add(Box(0.08, 1.0, 2), win, [sx * 5.03, 2.6, z]);

  const tubeX = [-2.4, -1.2, 0, 1.2, 2.4], base = 5.3, tubeH = 2.6, rz = 1.2;
  b.add(Box(6.4, 0.4, 1.4), dark, [0, 5.1, rz]);
  b.add(Box(6.45, 0.08, 1.45), trim, [0, 5.3, rz]);
  for (const sx of [-1, 1]) b.add(Box(0.15, 2.3, 1.2), metal, [sx * 3.1, 6.25, rz]);
  b.add(Box(6.4, 0.15, 0.15), metal, [0, 7.3, rz + 0.5]);
  b.add(Box(6.4, 0.15, 0.15), metal, [0, 7.3, rz - 0.5]);
  for (const x of tubeX) {
    b.add(Cyl(0.4, 0.4, tubeH, 10, true), glassMat(A), [x, base + tubeH / 2, rz]);
    b.add(Cyl(0.46, 0.46, 0.12, 10), metal, [x, base + tubeH, rz]);
  }
  const liquid = instanced(Cyl(0.33, 0.33, 1, 10).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ toneMapped: false }), 5);
  [A, C.green, C.cyan, C.magenta, C.lime].forEach((c, i) => liquid.setColorAt(i, new THREE.Color(c).multiplyScalar(1.8)));
  group.add(liquid);
  const BPT = 3;
  const bubbles = instanced(new THREE.IcosahedronGeometry(0.09, 0), neon('#ffffff', 2.5), 5 * BPT);
  group.add(bubbles);

  b.add(Cyl(0.1, 0.14, 3.2, 6), metal, [3.6, 6.5, -2.6]);
  const beacon = new THREE.Group(); beacon.position.set(3.6, 8.9, -2.6); group.add(beacon);
  addMesh(beacon, checkGeometry(), neon(C.green, 2.6));
  const halo = addMesh(beacon, new THREE.TorusGeometry(1.45, 0.06, 4, 40), neon(C.green, 2, { opacity: 0.7, additive: true }));

  anim.push((dt, t, act) => {
    const sp = 1 + act;
    for (let i = 0; i < 5; i++) {
      const level = 0.9 + 1.4 * (0.5 + 0.5 * Math.sin(t * 1.1 * sp + i * 1.3));
      dummy.position.set(tubeX[i], base + 0.05, rz); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, level, 1);
      dummy.updateMatrix(); liquid.setMatrixAt(i, dummy.matrix);
      for (let j = 0; j < BPT; j++) {
        const ph = (t * 0.6 * sp + j / BPT + i * 0.17) % 1;
        dummy.position.set(tubeX[i] + Math.sin(t * 5 + j + i) * 0.12, base + 0.15 + ph * level, rz + Math.cos(t * 4 + j) * 0.1);
        dummy.scale.setScalar(ph < 0.92 ? 0.7 + ph * 0.6 : 0.001);
        dummy.updateMatrix(); bubbles.setMatrixAt(i * BPT + j, dummy.matrix);
      }
    }
    liquid.instanceMatrix.needsUpdate = true;
    bubbles.instanceMatrix.needsUpdate = true;
    beacon.rotation.y = t * 1.2;
    beacon.scale.setScalar(1 + 0.08 * Math.sin(t * 4) + 0.15 * act);
    halo.scale.setScalar(1 + 0.15 * (0.5 + 0.5 * Math.sin(t * 4)));
  });

  shapes.push({ half: [5.3, 2.6, 4.3], offset: [0, 2.6, 0] });
  return { label: [0, 8.4, 5.4] };
}

/** BusyLab: office block with a neon rooftop bar chart whose bars bob. */
function buildOffice(ctx) {
  const { b, group, accentHex: A, anim, shapes } = ctx;
  const body = circuitMat(A), dark = darkMat(), deep = deepMat();
  const trim = neon(A, 2.4), win = windowMat(A);

  b.add(Box(10, 9, 8), body, [0, 4.5, 0]);
  edges(b, trim, 10, 9, 8, 0, 0, 0);
  for (const y of [3.1, 6.1]) b.add(Box(10.12, 0.12, 8.12), trim, [0, y, 0]);
  b.add(Box(10.4, 0.5, 8.4), dark, [0, 9.25, 0]);
  for (const y of [1.7, 4.6, 7.6]) {
    for (const x of [-3.6, -1.8, 0, 1.8, 3.6]) {
      if (y < 3 && Math.abs(x) < 1) continue;
      b.add(Box(1.2, 1.3, 0.08), (x + y) % 3.6 < 1.8 ? win : glassMat(A), [x, y, 4.03]);
    }
    for (const sx of [-1, 1]) for (const z of [-2.6, -0.9, 0.9, 2.6]) b.add(Box(0.08, 1.3, 1.2), win, [sx * 5.03, y, z]);
  }
  b.add(Box(2, 2.4, 0.15), deep, [0, 1.2, 4.05]);
  b.add(Box(3.2, 0.25, 1.6), dark, [0, 2.7, 4.8]);
  b.add(Box(3.25, 0.08, 1.65), trim, [0, 2.6, 4.8]);
  b.add(Box(0.12, 4.4, 0.12), neon(C.cyan, 2), [-4.4, 11.7, 0]);
  b.add(Box(8.9, 0.12, 0.12), neon(C.cyan, 2), [0, 9.56, 0.75]);
  for (let y = 10.5; y < 14; y += 1) b.add(Box(8.6, 0.03, 0.03), neon(C.cyan, 1.2), [0.1, y, -0.6]); // grid lines

  const bx = [-3.2, -1.6, 0, 1.6, 3.2], bh = [1.2, 1.9, 1.6, 2.7, 3.5];
  const bars = instanced(Box(1.1, 1, 1.1).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, opacity: 0.9 }), 5);
  bx.forEach((_, i) => bars.setColorAt(i, new THREE.Color(i === 4 ? C.lime : A).multiplyScalar(1.3 + i * 0.2)));
  group.add(bars);

  anim.push((dt, t, act) => {
    for (let i = 0; i < 5; i++) {
      const h = bh[i] * (1 + (0.16 + 0.12 * act) * Math.sin(t * 2 + i * 0.9));
      dummy.position.set(bx[i], 9.5, 0); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, h, 1);
      dummy.updateMatrix(); bars.setMatrixAt(i, dummy.matrix);
    }
    bars.instanceMatrix.needsUpdate = true;
  });

  shapes.push({ half: [5.2, 4.7, 4.2], offset: [0, 4.7, 0] });
  return { label: [0, 7.6, 5.4] };
}

/** Mood2Market: tall tower with a scrolling neon ticker strip and a rotating green up-arrow. */
function buildTower(ctx) {
  const { b, group, project, accentHex: A, anim, shapes } = ctx;
  const body = circuitMat(A), dark = darkMat(), deep = deepMat();
  const trim = neon(A, 2.4), band = glassMat(A);

  b.add(Box(9, 1.6, 9), dark, [0, 0.8, 0]);
  b.add(Box(9.15, 0.1, 9.15), trim, [0, 1.6, 0]);
  b.add(Box(6, 24, 6), body, [0, 13.6, 0]);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.add(Box(0.22, 24.4, 0.22), trim, [sx * 3.02, 13.8, sz * 3.02]);
  for (let k = 0; k < 8; k++) { const y = 3.6 + k * 2.8; if (Math.abs(y - 18.6) < 1.6) continue; b.add(Box(6.1, 0.9, 6.1), band, [0, y, 0]); }
  b.add(Box(6.8, 0.7, 6.8), dark, [0, 25.95, 0]);
  b.add(Box(6.9, 0.1, 6.9), trim, [0, 26.3, 0]);
  b.add(Box(1.8, 2.2, 0.15), deep, [0, 2.7, 3.05]);
  const ch = [0.8, 1.1, 0.7, 1.4, 1.9];
  for (let i = 0; i < 5; i++) {
    const x = -3.4 + i * 1.7, y = 1.95 + i * 0.25 + ch[i] / 2;
    b.add(Box(0.06, ch[i] + 0.6, 0.06), neon('#ffffff', 1.2), [x, y, 3.8]);
    b.add(Box(0.5, ch[i], 0.5), neon(i === 2 ? C.red : C.green, 2), [x, y, 3.8]);
  }

  // ticker strip built from project content
  const items = [project.name.toUpperCase(), ...project.stats.map(([v, l]) => `\u25B2 ${v} ${l}`), ...project.stack];
  const SEP = '   //   ';
  const H = 128;
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = `700 72px ${MONO}`;
  const segW = Math.ceil(probe.measureText(items.join(SEP) + SEP).width);
  const reps = Math.max(1, Math.round(2048 / segW));
  const c = document.createElement('canvas'); c.width = segW * reps; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#05070f'; g.fillRect(0, 0, c.width, H);
  g.font = `700 72px ${MONO}`; g.textBaseline = 'middle';
  for (let r = 0; r < reps; r++) {
    let x = r * segW;
    items.forEach((it, i) => {
      g.fillStyle = i === 0 ? A : it.startsWith('\u25B2') ? C.green : C.cyan;
      g.fillText(it, x, H / 2 + 4);
      x += g.measureText(it).width;
      g.fillStyle = '#4a5280'; g.fillText(SEP, x, H / 2 + 4);
      x += g.measureText(SEP).width;
    });
  }
  scanlines(g, c.width, H, 6, 0.35);
  const tex = canvasTex(c);
  tex.wrapS = THREE.RepeatWrapping;
  const tickerGeo = Cyl(3.1 * Math.SQRT2 + 0.07, 3.1 * Math.SQRT2 + 0.07, 1.5, 4, true).rotateY(Math.PI / 4);
  addMesh(group, tickerGeo, new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, color: new THREE.Color(1.8, 1.8, 1.8) }), [0, 18.6, 0]);
  b.add(Box(6.5, 0.1, 6.5), trim, [0, 17.8, 0]);
  b.add(Box(6.5, 0.1, 6.5), trim, [0, 19.4, 0]);

  const arrow = new THREE.Group(); arrow.position.set(0, 27.0, 0); group.add(arrow);
  const as = new THREE.Shape();
  as.moveTo(-0.5, 0); as.lineTo(0.5, 0); as.lineTo(0.5, 1.6); as.lineTo(1.2, 1.6); as.lineTo(0, 3); as.lineTo(-1.2, 1.6); as.lineTo(-0.5, 1.6); as.closePath();
  addMesh(arrow, new THREE.ExtrudeGeometry(as, { depth: 0.5, bevelEnabled: false }).translate(0, 0, -0.25), neon(C.green, 2.6));

  addLight(group, A, [0, 4, 6], 40, 18);

  anim.push((dt, t, act) => {
    tex.offset.x = (tex.offset.x + dt * (0.035 + 0.04 * act)) % 1;
    arrow.rotation.y = t * 1.1;
    arrow.position.y = 27.0 + Math.sin(t * 1.8) * 0.35 + act * 0.6;
  });

  shapes.push({ half: [4.5, 0.8, 4.5], offset: [0, 0.8, 0] }, { half: [3.2, 12.2, 3.2], offset: [0, 13.6, 0] });
  return { label: [0, 8.2, 5.6] };
}

/** HiredAI: glass HQ with a giant rotating briefcase and a "matching" scan ring. */
function buildHQ(ctx) {
  const { b, group, accentHex: A, anim, shapes } = ctx;
  const body = circuitMat(A), dark = darkMat(), deep = deepMat(), metal = metalMat();
  const trim = neon(A, 2.4), glass = glassMat(A);

  b.add(Box(14, 7, 9), body, [0, 3.5, -0.5]);
  edges(b, trim, 14, 7, 9, 0, 0, -0.5);
  b.add(Box(14.4, 0.6, 9.4), dark, [0, 7.3, -0.5]);
  b.add(Box(14.5, 0.1, 9.5), trim, [0, 7.65, -0.5]);
  b.add(Box(12, 5, 0.1), glass, [0, 3.2, 4.05]);
  for (let x = -6; x <= 6; x += 2) b.add(Box(0.08, 5, 0.1), neon(A, 1.4), [x, 3.2, 4.12]);
  b.add(Box(12, 0.08, 0.1), neon(A, 1.4), [0, 3.2, 4.12]);
  for (const sx of [-1, 1]) for (const z of [-3.5, -1, 1.5]) b.add(Box(0.08, 4, 1.8), glass, [sx * 7.03, 3.4, z]);
  b.add(Box(2.4, 2.6, 0.12), deep, [0, 1.3, 4.18]);
  b.add(Box(5, 0.3, 2.2), dark, [0, 2.9, 5.1]);
  b.add(Box(5.05, 0.08, 2.25), neon(C.cyan, 2.2), [0, 2.75, 5.1]);
  for (const sx of [-1, 1]) b.add(Box(0.25, 2.75, 0.25), metal, [sx * 2.2, 1.4, 6.0]);
  b.add(Cyl(1.8, 2.2, 0.9, 6), dark, [0, 8.05, -0.5]);
  b.add(Cyl(1.85, 1.85, 0.08, 6), trim, [0, 8.5, -0.5]);

  const brief = new THREE.Group(); brief.position.set(0, 10.6, -0.5); group.add(brief);
  const bb = new Builder();
  bb.add(Box(4.2, 2.8, 1.3), dark, [0, 0, 0]);
  edges(bb, trim, 4.2, 2.8, 1.3, 0, -1.4, 0, 0.1);
  bb.add(Box(4.26, 0.1, 1.36), trim, [0, 0.5, 0]);
  bb.add(new THREE.TorusGeometry(0.65, 0.14, 6, 12, Math.PI), trim, [0, 1.4, 0]);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) bb.add(Box(0.42, 0.3, 0.12), neon(C.gold, 2.2), [sx * 1.3, 0.5, sz * 0.7]);
  bb.build(brief, { receive: false });
  const scan = addMesh(group, new THREE.TorusGeometry(3.3, 0.06, 4, 48), neon(C.cyan, 2.4), [0, 10.6, -0.5]);

  anim.push((dt, t, act) => {
    brief.rotation.y = t * (0.6 + act * 0.8);
    brief.rotation.z = Math.sin(t * 1.3) * 0.06;
    brief.position.y = 10.6 + Math.sin(t * 1.5) * 0.25;
    scan.rotation.x = Math.PI / 2 + Math.sin(t * 0.9) * 0.6;
    scan.rotation.y = t * 0.7;
    scan.position.y = brief.position.y;
    scan.scale.setScalar(1 + 0.05 * Math.sin(t * 3) + 0.1 * act);
  });

  shapes.push({ half: [7.2, 3.7, 4.7], offset: [0, 3.7, -0.5] });
  return { label: [0, 8.9, 6.0] };
}

/** Jarvis: dome that pulses like a voice, ringed by waveform bars, sound rings from its antenna. */
function buildDome(ctx) {
  const { b, group, accentHex: A, anim, shapes } = ctx;
  const dark = darkMat(), deep = deepMat(), metal = metalMat(), trim = neon(A, 2.4);
  const domeMat = stdMat(C.body, { emissive: A, emissiveIntensity: 0.3, roughness: 0.5, unique: true });

  b.add(Cyl(6.3, 6.6, 0.8, 20), dark, [0, 0.4, 0]);
  b.add(new THREE.TorusGeometry(6.35, 0.08, 4, 40), trim, [0, 0.82, 0], [Math.PI / 2, 0, 0]);
  b.add(new THREE.SphereGeometry(6, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2), domeMat, [0, 0.8, 0]);
  const wire = new THREE.LineBasicMaterial({ color: new THREE.Color(A).multiplyScalar(1.6), toneMapped: false, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
  const wireDome = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.SphereGeometry(6.05, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2)), wire);
  wireDome.position.y = 0.8;
  group.add(wireDome);
  b.add(Box(3.0, 3.4, 1.2), dark, [0, 1.7, 5.7]);
  edges(b, trim, 3.0, 3.4, 1.2, 0, 0, 5.7, 0.1);
  b.add(Box(2.2, 2.8, 0.1), deep, [0, 1.4, 6.32]);
  b.add(Cyl(0.1, 0.14, 2, 6), metal, [0, 7.7, 0]);
  const orb = addMesh(group, new THREE.IcosahedronGeometry(0.45, 1), neon(shade(A, 0.4), 3), [0, 8.9, 0]);

  const N = 36, R = 7.0, angles = [];
  for (let i = 0; i < N; i++) { const a = (i / N) * Math.PI * 2; if (a < 0.3 || a > Math.PI * 2 - 0.3) continue; angles.push(a); }
  const bars = instanced(Box(0.4, 1, 0.4).translate(0, 0.5, 0), new THREE.MeshBasicMaterial({ toneMapped: false }), angles.length);
  angles.forEach((a, i) => bars.setColorAt(i, new THREE.Color(A).lerp(new THREE.Color(C.cyan), 0.5 + 0.5 * Math.sin(i * 0.35)).multiplyScalar(2)));
  group.add(bars);

  const rings = [];
  for (let k = 0; k < 3; k++) rings.push(addMesh(group, new THREE.TorusGeometry(1, 0.05, 4, 32), neon(A, 2.4, { opacity: 0, additive: true, unique: true }), [0, 8.9, 0], [Math.PI / 2, 0, 0]));
  addLight(group, A, [0, 9.5, 0], 60, 22);

  anim.push((dt, t, act) => {
    const env = 0.35 + 0.65 * Math.abs(Math.sin(t * 2.1) * Math.sin(t * 0.7 + 0.5)) * (1 + 0.4 * act);
    domeMat.emissiveIntensity = 0.15 + 0.8 * env;
    wire.opacity = 0.3 + 0.5 * env;
    orb.scale.setScalar(1 + 0.45 * env);
    angles.forEach((a, i) => {
      const h = 0.4 + env * (0.6 + 2.2 * Math.abs(Math.sin(t * 6 + i * 0.8) * Math.cos(t * 2.3 + i * 0.37)));
      dummy.position.set(Math.sin(a) * R, 0, Math.cos(a) * R); dummy.rotation.set(0, a, 0); dummy.scale.set(1, h, 1);
      dummy.updateMatrix(); bars.setMatrixAt(i, dummy.matrix);
    });
    bars.instanceMatrix.needsUpdate = true;
    rings.forEach((r, k) => {
      const ph = (t * 0.5 + k / 3) % 1, s = 0.6 + ph * 3.5;
      r.scale.set(s, s, s);
      r.position.y = 8.9 + ph * 1.2;
      r.material.opacity = (1 - ph) * 0.9 * Math.min(1, 0.3 + env);
    });
  });

  shapes.push({ type: 'cyl', r: 7.4, h: 6, offset: [0, 3, 0] });
  return { label: [0, 9.0, 6.4] };
}

/** Clarify Me: schoolhouse with a neon video screen (play button + progress bar) and a floating question bubble. */
function buildSchool(ctx) {
  const { b, group, accentHex: A, anim, shapes } = ctx;
  const body = circuitMat(A), dark = darkMat(), deep = deepMat(), metal = metalMat();
  const trim = neon(A, 2.4), win = windowMat(A);

  b.add(Box(10, 5, 7), body, [0, 2.5, 0]);
  edges(b, trim, 10, 5, 7, 0, 0, 0);
  b.add(prism(5.6, 3, 7.8), dark, [0, 5, -3.9]);
  // neon roof edges (gable outline, front and back)
  const slope = Math.atan2(3, 5.6), len = Math.hypot(5.6, 3);
  for (const z of [3.92, -3.92]) for (const sx of [-1, 1]) b.add(Box(len, 0.12, 0.12), trim, [sx * 2.8, 6.5, z], [0, 0, -sx * slope]);
  b.add(Box(0.12, 0.12, 7.8), trim, [0, 8.0, 0]);
  b.add(Cyl(0.5, 0.5, 0.1, 6), win, [0, 6.2, 3.92], [Math.PI / 2, 0, 0]);
  b.add(Box(1.5, 2.4, 1.5), dark, [0, 8.4, -1.8]);
  edges(b, trim, 1.5, 2.4, 1.5, 0, 7.2, -1.8, 0.08);
  b.add(new THREE.ConeGeometry(1.3, 1.4, 4), dark, [0, 10.3, -1.8], [0, Math.PI / 4, 0]);
  b.add(new THREE.SphereGeometry(0.2, 6, 4), neon(C.cyan, 2.5), [0, 11.1, -1.8]);
  b.add(Box(1.4, 2.4, 0.12), deep, [-3.4, 1.4, 3.55]);
  b.add(Box(1.6, 0.1, 0.16), trim, [-3.4, 2.65, 3.58]);
  b.add(Box(1.6, 1.0, 0.08), win, [3.4, 2.4, 3.53]);
  for (const sx of [-1, 1]) for (const z of [-1.8, 1.2]) b.add(Box(0.08, 1.0, 1.6), win, [sx * 5.03, 2.6, z]);
  b.add(Box(4.2, 2.6, 0.25), deep, [0, 3.1, 3.62]);
  edges(b, neon(C.cyan, 2), 4.2, 2.6, 0.26, 0, 1.8, 3.62, 0.07);
  b.add(new THREE.PlaneGeometry(3.8, 2.2), neon(shade(A, -0.55), 1.0), [0, 3.1, 3.76]);
  b.add(Box(3.4, 0.08, 0.02), stdMat('#3a4060'), [0, 2.2, 3.78]);
  const play = new THREE.Group(); play.position.set(0, 3.25, 3.8); group.add(play);
  addMesh(play, Cyl(0.7, 0.7, 0.06, 20), neon(A, 2.2), [0, 0, 0], [Math.PI / 2, 0, 0]);
  const tri = new THREE.Shape(); tri.moveTo(-0.22, -0.34); tri.lineTo(0.38, 0); tri.lineTo(-0.22, 0.34); tri.closePath();
  addMesh(play, new THREE.ShapeGeometry(tri), neon('#ffffff', 2.5), [0.03, 0, 0.04]);
  const prog = addMesh(group, Box(1, 0.08, 0.03).translate(0.5, 0, 0), neon(C.cyan, 2.5), [-1.7, 2.2, 3.8], [0, 0, 0], [0.01, 1, 1]);
  b.add(Cyl(0.07, 0.07, 6, 6), metal, [5.8, 3, 3]);
  const flag = new THREE.Group(); flag.position.set(5.8, 5.5, 3); group.add(flag);
  addMesh(flag, new THREE.PlaneGeometry(1.6, 1).translate(0.8, 0, 0), neon(A, 1.8, { side: THREE.DoubleSide, opacity: 0.85, additive: true }));
  // holographic question bubble
  const qc = document.createElement('canvas'); qc.width = qc.height = 256;
  const qg = qc.getContext('2d');
  qg.strokeStyle = A; qg.lineWidth = 12; qg.fillStyle = 'rgba(255,255,255,0.12)';
  qg.beginPath(); qg.arc(128, 116, 96, 0, Math.PI * 2); qg.fill(); qg.stroke();
  qg.beginPath(); qg.moveTo(84, 196); qg.lineTo(64, 248); qg.lineTo(132, 210); qg.fillStyle = A; qg.fill();
  qg.fillStyle = '#ffffff'; qg.shadowColor = A; qg.shadowBlur = 20;
  qg.font = `900 150px ${MONO}`; qg.textAlign = 'center'; qg.textBaseline = 'middle';
  qg.fillText('?', 128, 124);
  scanlines(qg, 256, 256, 6, 0.4);
  const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: canvasTex(qc), transparent: true, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending, color: new THREE.Color(1.5, 1.5, 1.5) }));
  bubble.scale.set(1.8, 1.8, 1); bubble.position.set(-3.4, 9.6, 1.5); group.add(bubble);

  anim.push((dt, t, act) => {
    play.scale.setScalar(1 + 0.1 * Math.sin(t * 3.2) + 0.15 * act);
    prog.scale.x = Math.max(0.01, 3.4 * ((t * 0.12) % 1));
    flag.rotation.y = Math.sin(t * 3) * 0.35;
    bubble.position.y = 9.6 + Math.sin(t * 1.7) * 0.3;
  });

  shapes.push({ half: [5.2, 4, 3.7], offset: [0, 4, 0] }, { half: [0.15, 3, 0.15], offset: [5.8, 3, 3] });
  return { label: [0, 9.6, 5.0] };
}

/** Flood Risk Mapper: neon-striped lighthouse, rotating beam, radar-scan flood rings across the ground. */
function buildLighthouse(ctx) {
  const { b, group, accentHex: A, anim, shapes } = ctx;
  const dark = darkMat(), deep = deepMat(), body = circuitMat(A), trim = neon(A, 2.4), win = windowMat(A);

  b.add(new THREE.CircleGeometry(7.4, 6), stdMat('#0b2a3a', { roughness: 0.2, metalness: 0.4, emissive: A, emissiveIntensity: 0.12 }), [0, 0.02, 0], [-Math.PI / 2, 0, 0]);
  b.add(Cyl(5.5, 6.2, 1.2, 6), dark, [0, 0.6, 0]);
  b.add(new THREE.TorusGeometry(5.55, 0.08, 4, 6), trim, [0, 1.22, 0], [Math.PI / 2, 0, Math.PI / 6]);
  const seg = 6, segH = 2.5, rBot = 2.6, rTop = 1.5;
  for (let k = 0; k < seg; k++) {
    const rb = rBot + (rTop - rBot) * (k / seg), rt = rBot + (rTop - rBot) * ((k + 1) / seg);
    const y0 = 1.2 + segH * k;
    b.add(Cyl(rt, rb, segH, 12), k % 2 ? dark : body, [0, y0 + segH / 2, 0]);
    b.add(Cyl(rt + 0.05, rt + 0.05, 0.12, 12), k % 2 ? neon(C.cyan, 2.2) : trim, [0, y0 + segH, 0]);
  }
  b.add(Box(1.1, 1.9, 0.6), deep, [0, 2.15, 2.4]);
  for (const y of [6.5, 11.5]) b.add(Box(0.6, 0.8, 0.2), win, [0, y, 2.15 - (y - 1.2) * 0.07]);
  b.add(Cyl(2.3, 2.3, 0.3, 12), dark, [0, 16.35, 0]);
  b.add(new THREE.TorusGeometry(2.2, 0.05, 4, 24), trim, [0, 17.0, 0], [Math.PI / 2, 0, 0]);
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; b.add(Box(0.08, 0.6, 0.08), dark, [Math.sin(a) * 2.2, 16.75, Math.cos(a) * 2.2]); }
  b.add(Cyl(1.2, 1.2, 1.8, 10, true), glassMat(A), [0, 17.4, 0]);
  b.add(new THREE.ConeGeometry(1.7, 1.6, 12), dark, [0, 19.1, 0]);
  b.add(new THREE.SphereGeometry(0.22, 8, 6), neon(C.magenta, 2.5), [0, 20.0, 0]);
  b.add(Box(2.6, 2.2, 2.4), body, [3.2, 2.3, -2]);
  edges(b, trim, 2.6, 2.2, 2.4, 3.2, 1.2, -2, 0.08);
  b.add(prism(1.6, 1.1, 2.6), dark, [3.2, 3.4, -3.3]);
  b.add(Box(0.8, 0.5, 0.08), win, [3.2, 2.5, -0.78]);

  const lamp = addMesh(group, new THREE.IcosahedronGeometry(0.6, 1), neon('#e8fbff', 3), [0, 17.4, 0]);
  const pivot = new THREE.Group(); pivot.position.set(0, 17.4, 0); group.add(pivot);
  const beamGeo = new THREE.ConeGeometry(2.4, 20, 16, 1, true).translate(0, -10, 0);
  const beamMat = neon(shade(A, 0.5), 1.0, { opacity: 0.2, additive: true, side: THREE.DoubleSide });
  addMesh(pivot, beamGeo, beamMat, [0, 0, 0], [0, 0, Math.PI / 2 + 0.06]);
  addMesh(pivot, beamGeo, beamMat, [0, 0, 0], [0, 0, -Math.PI / 2 - 0.06]);
  addLight(group, shade(A, 0.4), [0, 17.4, 0], 120, 34);

  const waves = [];
  for (let k = 0; k < 3; k++) {
    const m = addMesh(group, new THREE.RingGeometry(0.95, 1, 6, 1, Math.PI / 6), neon(k % 2 ? A : C.cyan, 2, { opacity: 0, additive: true, unique: true }), [0, 0.06, 0], [-Math.PI / 2, 0, 0]);
    m.renderOrder = 3;
    waves.push(m);
  }

  anim.push((dt, t, act) => {
    pivot.rotation.y = t * (0.9 + act * 0.8);
    lamp.scale.setScalar(1 + 0.12 * Math.sin(t * 5));
    waves.forEach((w, k) => {
      const ph = (t * 0.25 + k / 3) % 1, s = 6.4 + ph * 3.0;
      w.scale.set(s, s, 1);
      w.material.opacity = Math.sin(ph * Math.PI) * 0.8;
    });
  });

  shapes.push({ type: 'cyl', r: 6.2, h: 3, offset: [0, 1.5, 0] }, { type: 'cyl', r: 2.6, h: 17, offset: [0, 8.5, 0] });
  return { label: [0, 8.4, 6.6] };
}

/** SwarmCode: honeycomb hive of hex cells, drone agents orbiting it, "re-verified" checkmark beacon on top. */
function buildHive(ctx) {
  const { b, group, accentHex: A, anim, shapes } = ctx;
  const body = circuitMat(A), dark = darkMat(), deep = deepMat(), metal = metalMat();
  const trim = neon(A, 2.4);
  const HEX = 6;

  // tiered hex hive (skep-like silhouette)
  b.add(Cyl(6.0, 6.4, 0.8, HEX), dark, [0, 0.4, 0], [0, Math.PI / 6, 0]);
  const tiers = [[5.2, 5.4, 2.6], [4.4, 5.0, 2.4], [3.2, 4.2, 2.2], [1.6, 3.0, 1.6]];
  let y = 0.8;
  tiers.forEach(([rt, rb, h], i) => {
    b.add(Cyl(rt, rb, h, HEX), i % 2 ? dark : body, [0, y + h / 2, 0], [0, Math.PI / 6, 0]);
    b.add(Cyl(rt + 0.06, rt + 0.06, 0.12, HEX), i % 2 ? neon(C.cyan, 2) : trim, [0, y + h, 0], [0, Math.PI / 6, 0]);
    y += h;
  });
  const top = y; // ~9.6
  // hex entrance
  b.add(Cyl(1.3, 1.3, 1.2, HEX), deep, [0, 1.9, 4.9], [Math.PI / 2, 0, 0]);
  b.add(new THREE.TorusGeometry(1.35, 0.08, 4, HEX), trim, [0, 1.9, 5.5], [0, 0, Math.PI / 6]);

  // honeycomb cells on the facade: instanced hex tiles that flicker as "tasks" light up
  const cells = [];
  const cr = 0.42, cw = Math.sqrt(3) * cr;
  for (let row = 0; row < 7; row++) {
    for (let col = -4; col <= 4; col++) {
      const cx = col * cw + (row % 2 ? cw / 2 : 0), cy = 3.4 + row * cr * 1.5;
      // follow the tapered front face: compute face distance from tier radius at this height
      let ty = 0.8, r = 5.4;
      for (const [rt, rb, h] of tiers) { if (cy <= ty + h) { r = rb + (rt - rb) * ((cy - ty) / h); break; } ty += h; }
      const apothem = r * Math.cos(Math.PI / 6);
      const half = apothem * Math.tan(Math.PI / 6) - 0.25;
      if (Math.abs(cx) > half || cy > 8.8) continue;
      cells.push([cx, cy, apothem + 0.1]);
    }
  }
  const cellMesh = instanced(new THREE.CircleGeometry(cr * 0.85, 6), new THREE.MeshBasicMaterial({ toneMapped: false }), cells.length);
  const dim = new THREE.Color(A).multiplyScalar(0.25), lit = new THREE.Color(shade(A, 0.3)).multiplyScalar(2.6), ok = new THREE.Color(C.green).multiplyScalar(2.2);
  cells.forEach(([cx, cy, cz], i) => {
    dummy.position.set(cx, cy, cz); dummy.rotation.set(0, 0, Math.PI / 6); dummy.scale.setScalar(1); dummy.updateMatrix();
    cellMesh.setMatrixAt(i, dummy.matrix); cellMesh.setColorAt(i, dim);
  });
  group.add(cellMesh);

  // antenna + checkmark beacon (every claim re-verified)
  b.add(Cyl(0.1, 0.14, 1.6, 6), metal, [0, top + 0.8, 0]);
  const beacon = new THREE.Group(); beacon.position.set(0, top + 2.6, 0); group.add(beacon);
  addMesh(beacon, checkGeometry(), neon(C.green, 2.6));
  const halo = addMesh(beacon, new THREE.TorusGeometry(1.45, 0.06, 4, HEX), neon(C.green, 2, { opacity: 0.7, additive: true }), [0, 0, 0], [0, 0, Math.PI / 6]);

  // drone agents
  const DRONES = 8;
  const drones = instanced(new THREE.OctahedronGeometry(0.32, 0), new THREE.MeshBasicMaterial({ toneMapped: false }), DRONES);
  const wings = instanced(Box(0.9, 0.04, 0.22), neon('#ffffff', 1.6, { opacity: 0.8, additive: true }), DRONES);
  const roles = [A, C.cyan, C.magenta, C.lime];
  for (let i = 0; i < DRONES; i++) drones.setColorAt(i, new THREE.Color(roles[i % 4]).multiplyScalar(2.4));
  group.add(drones, wings);
  const orbits = Array.from({ length: DRONES }, (_, i) => ({
    r: 6.6 + (i % 3) * 0.6, h: 3 + (i % 4) * 1.6, sp: (0.5 + (i % 3) * 0.18) * (i % 2 ? 1 : -1), ph: (i / DRONES) * Math.PI * 2, tilt: 0.25 * Math.sin(i * 1.7),
  }));
  addLight(group, A, [0, top + 1.5, 3], 60, 22);

  let cellClock = 0;
  anim.push((dt, t, act) => {
    // cells: a few light up as "work in progress", then flash green when "verified"
    cellClock += dt * (1 + act);
    for (let i = 0; i < cells.length; i++) {
      const ph = (cellClock * 0.35 + (i * 0.618) % 1) % 1;
      cellMesh.setColorAt(i, ph > 0.9 ? ok : ph > 0.7 ? lit : dim);
    }
    cellMesh.instanceColor.needsUpdate = true;
    for (let i = 0; i < DRONES; i++) {
      const o = orbits[i], a = o.ph + t * o.sp * (1 + act * 0.6);
      const x = Math.cos(a) * o.r, z = Math.sin(a) * o.r;
      const yy = o.h + Math.sin(t * 2 + i) * 0.4 + Math.sin(a) * o.tilt * 3;
      dummy.position.set(x, yy, z);
      dummy.rotation.set(0, -a + (o.sp > 0 ? 0 : Math.PI), Math.sin(t * 9 + i) * 0.2);
      dummy.scale.setScalar(1);
      dummy.updateMatrix(); drones.setMatrixAt(i, dummy.matrix);
      dummy.rotation.y += Math.sin(t * 40 + i) * 0.25; // wing buzz
      dummy.updateMatrix(); wings.setMatrixAt(i, dummy.matrix);
    }
    drones.instanceMatrix.needsUpdate = true;
    wings.instanceMatrix.needsUpdate = true;
    beacon.rotation.y = t * 1.2;
    beacon.scale.setScalar(1 + 0.08 * Math.sin(t * 4) + 0.15 * act);
    halo.scale.setScalar(1 + 0.15 * (0.5 + 0.5 * Math.sin(t * 4)));
  });

  shapes.push({ type: 'cyl', r: 6.2, h: 6, offset: [0, 3, 0] }, { type: 'cyl', r: 4.4, h: 5, offset: [0, 7, 0] });
  return { label: [0, 9.0, 6.9] };
}

/** Contact: terminal-kiosk hut with a mailbox (flag waving, envelope floating) and an "open to roles" neon sign. */
function buildHut(ctx) {
  const { b, group, project, accentHex: A, anim, shapes } = ctx;
  const body = circuitMat(C.cyan), dark = darkMat(), deep = deepMat();
  const trim = neon(C.cyan, 2.4), white = neon(A, 2), win = windowMat(C.cyan);

  b.add(Box(6, 0.3, 5), dark, [0, 0.15, 0]);
  b.add(Box(6.05, 0.06, 5.05), trim, [0, 0.3, 0]);
  b.add(Box(4.6, 2.8, 3.6), body, [0, 1.7, -0.3]);
  edges(b, trim, 4.6, 2.8, 3.6, 0, 0.3, -0.3, 0.1);
  b.add(new THREE.ConeGeometry(4, 2.2, 4), dark, [0, 4.2, -0.3], [0, Math.PI / 4, 0]);
  // neon roof hips
  const hipLen = Math.hypot(4, 2.2), hipTilt = Math.atan2(4, 2.2);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i / 4) * Math.PI * 2; // toward the pyramid's corners
    const hip = Box(0.08, hipLen, 0.08);
    hip.rotateX(-hipTilt).rotateY(a); // top leans in toward the apex
    b.add(hip, white, [Math.sin(a) * 2, 4.2, -0.3 + Math.cos(a) * 2]);
  }
  b.add(Box(1.2, 2.0, 0.12), deep, [-0.6, 1.3, 1.52]);
  b.add(Box(1.3, 0.08, 0.14), white, [-0.6, 2.35, 1.54]);
  b.add(Box(1.1, 0.8, 0.08), win, [1.2, 2.0, 1.52]);
  // mailbox
  const mx = 2.7, mz = 2.4;
  b.add(Box(0.2, 1.2, 0.2), stdMat(C.metal), [mx, 0.6, mz]);
  b.add(Box(0.6, 0.5, 1.0), dark, [mx, 1.45, mz]);
  b.add(new THREE.CylinderGeometry(0.3, 0.3, 1.0, 8, 1, false, Math.PI / 2, Math.PI), dark, [mx, 1.7, mz], [Math.PI / 2, 0, 0]);
  b.add(Box(0.62, 0.06, 1.02), trim, [mx, 1.2, mz]);
  const flag = new THREE.Group(); flag.position.set(mx + 0.33, 1.5, mz - 0.2); group.add(flag);
  addMesh(flag, Box(0.05, 0.8, 0.08).translate(0, 0.4, 0), neon(C.magenta, 2.4));
  addMesh(flag, Box(0.05, 0.3, 0.4).translate(0, 0.65, 0.2), neon(C.magenta, 2.4));
  const env = new THREE.Group(); env.position.set(mx, 2.9, mz); group.add(env);
  addMesh(env, Box(1.2, 0.8, 0.06), stdMat(C.body2, { emissive: '#ffffff', emissiveIntensity: 0.2 }));
  const eb = new Builder();
  edges(eb, white, 1.2, 0.8, 0.07, 0, -0.4, 0, 0.05);
  for (const sx of [-1, 1]) eb.add(Box(0.72, 0.05, 0.08), neon(C.magenta, 2.4), [sx * 0.29, 0.17, 0.01], [0, 0, sx * 0.55]);
  eb.build(env, { cast: false, receive: false });

  // holographic neon sign
  const text = (project.badge || 'Open to roles').toUpperCase();
  const c = document.createElement('canvas'); c.width = 1024; c.height = 320;
  const g = c.getContext('2d');
  g.fillStyle = '#05070f'; g.fillRect(0, 0, 1024, 320);
  g.strokeStyle = C.cyan; g.lineWidth = 8; g.strokeRect(14, 14, 996, 292);
  g.beginPath(); g.arc(80, 160, 24, 0, Math.PI * 2); g.fillStyle = C.green; g.shadowColor = C.green; g.shadowBlur = 24; g.fill();
  g.fillStyle = '#e8fbff'; g.shadowColor = C.cyan; g.shadowBlur = 22; g.textBaseline = 'middle';
  fitFont(g, text, 800, 100, 840, MONO);
  g.fillText(text, 126, 166);
  scanlines(g, 1024, 320, 6, 0.3);
  for (const x of [-4.6, -1.8]) b.add(Box(0.14, 1.9, 0.14), stdMat(C.metal), [x, 0.95, 2.9]);
  b.add(Box(3.8, 1.3, 0.12), dark, [-3.2, 1.75, 2.86]);
  const signMat = new THREE.MeshBasicMaterial({ map: canvasTex(c), toneMapped: false, color: new THREE.Color(1.6, 1.6, 1.6) });
  addMesh(group, new THREE.PlaneGeometry(3.6, 1.125), signMat, [-3.2, 1.75, 2.93]);

  anim.push((dt, t, act) => {
    flag.rotation.x = -Math.PI / 2 * (0.5 + 0.5 * Math.sin(t * 2.2));
    env.position.y = 2.9 + Math.sin(t * 1.8) * 0.2 + act * 0.4;
    env.rotation.y = Math.sin(t * 0.9) * 0.6 + t * act;
    const flick = Math.sin(t * 37) > 0.97 ? 0.6 : 1; // neon flicker
    signMat.color.setScalar((1.4 + 0.2 * Math.sin(t * 2.5) + 0.4 * act) * flick);
  });

  shapes.push(
    { half: [2.4, 1.6, 1.9], offset: [0, 1.6, -0.3] },
    { half: [0.35, 0.9, 0.55], offset: [mx, 0.9, mz] },
    { half: [1.9, 1.2, 0.15], offset: [-3.2, 1.2, 2.9] },
  );
  return { label: [0, 6.4, 3.6] };
}

const STYLES = {
  factory: buildFactory, lab: buildLab, office: buildOffice, tower: buildTower, hq: buildHQ,
  dome: buildDome, school: buildSchool, lighthouse: buildLighthouse, hive: buildHive, hut: buildHut,
};

// ---------------------------------------------------------------- main
export function createBuildings({ scene, physicsWorld, projects }) {
  const root = new THREE.Group();
  root.name = 'buildings';
  scene.add(root);
  const entries = [];
  const list = [];

  projects.forEach((project, idx) => {
    const [x, z] = project.position;
    const pos = new THREE.Vector3(x, 0, z);
    const len = Math.hypot(x, z) || 1;
    const dir = new THREE.Vector3(-x / len, 0, -z / len);
    const padPos = pos.clone().addScaledVector(dir, PAD_OFFSET);
    const yaw = Math.atan2(dir.x, dir.z); // local +Z -> toward island centre

    const group = new THREE.Group();
    group.name = `building-${project.id}`;
    group.position.copy(pos);
    group.rotation.y = yaw;
    root.add(group);

    const ctx = { b: new Builder(), group, project, accentHex: project.color, anim: [], shapes: [] };
    const info = (STYLES[project.style] || buildOffice)(ctx);
    ctx.b.build(group);

    const body = new CANNON.Body({ mass: 0, type: CANNON.Body.STATIC });
    for (const s of ctx.shapes) {
      const shape = s.type === 'cyl' ? new CANNON.Cylinder(s.r, s.r, s.h, 12) : new CANNON.Box(new CANNON.Vec3(s.half[0], s.half[1], s.half[2]));
      body.addShape(shape, new CANNON.Vec3(s.offset[0], s.offset[1], s.offset[2]));
    }
    body.position.set(x, 0, z);
    body.quaternion.setFromEuler(0, yaw, 0);
    physicsWorld.addBody(body);

    const label = makeLabel(project);
    const la = new THREE.Vector3(...info.label).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(pos);
    label.position.copy(la);
    const labelW = 9, labelH = 2.25;
    label.scale.set(labelW, labelH, 1);
    root.add(label);

    const pad = makePad(project.color);
    pad.group.position.set(padPos.x, 0.04, padPos.z);
    pad.group.rotation.y = yaw;
    root.add(pad.group);

    entries.push({ project, idx, padPos, anim: ctx.anim, pad, label, labelBaseY: la.y, labelW, labelH, act: 0, body, group });
    list.push({ id: project.id, name: project.name, color: project.color, position: pos.clone(), padPosition: padPos.clone() });
  });

  function update(dt, t, carPosition) {
    let best = null, bestD = Infinity;
    if (carPosition) {
      for (const e of entries) {
        const d = Math.hypot(carPosition.x - e.padPos.x, carPosition.z - e.padPos.z);
        if (d < PAD_RADIUS && d < bestD) { best = e; bestD = d; }
      }
    }
    const k = Math.min(1, dt * 6);
    for (const e of entries) {
      e.act += ((e === best ? 1 : 0) - e.act) * k;
      for (const f of e.anim) f(dt, t, e.act);
      animatePad(e.pad, dt, t, e.act, e.idx);
      // holo sign: bob, slight flicker, occasional glitch
      e.label.position.y = e.labelBaseY + Math.sin(t * 1.4 + e.idx * 0.9) * 0.25 + e.act * 0.4;
      const glitch = Math.sin(t * 23.7 + e.idx * 5.1) > 0.985;
      e.label.material.opacity = (glitch ? 0.45 : 0.85 + 0.08 * Math.sin(t * 13 + e.idx)) + 0.1 * e.act;
      const s = 1 + 0.12 * e.act;
      e.label.scale.set(e.labelW * s * (glitch ? 1.03 : 1), e.labelH * s, 1);
    }
    return best ? best.project : null;
  }

  return { update, list, group: root };
}
