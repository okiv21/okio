// Byte: the island's guide. A hovering robot that flies ahead of the car, points at the next stop,
// tells the story behind each project, and helps when someone is idle, lost or stuck.
// What Byte says lives in projects.js (GUIDE, and each project's `story`).
import * as THREE from 'three';
import { GUIDE } from './projects.js';

const PORTRAIT = `
<svg viewBox="0 0 120 120" aria-hidden="true">
  <path d="M60 24V11" stroke="#7ff3ff" stroke-width="3" stroke-linecap="round"/>
  <circle class="g-tip" cx="60" cy="9" r="5" fill="#b6ff3b"/>
  <rect x="7" y="50" width="12" height="24" rx="6" fill="#2a3350"/><rect x="101" y="50" width="12" height="24" rx="6" fill="#2a3350"/>
  <rect x="17" y="24" width="86" height="72" rx="28" fill="#e9f7fb"/>
  <path d="M17 66v2a28 28 0 0 0 28 28h30a28 28 0 0 0 28-28v-2c-8 12-24 18-43 18s-35-6-43-18z" fill="#b9d6e2"/>
  <rect x="27" y="36" width="66" height="42" rx="19" fill="#0a1222"/>
  <g class="g-eyes" fill="#00e5ff"><rect x="40" y="47" width="10" height="15" rx="5"/><rect x="70" y="47" width="10" height="15" rx="5"/></g>
  <rect class="g-mouth" x="53" y="67" width="14" height="4" rx="2" fill="#00e5ff"/>
  <path d="M46 100h28l-6 11H52z" fill="#2a3350"/><path d="M53 114h14" stroke="#00e5ff" stroke-width="4" stroke-linecap="round"/>
</svg>`;

function buildRobot() {
  const g = new THREE.Group();
  g.name = 'byte';
  const shell = new THREE.MeshStandardMaterial({ color: '#dcecf2', emissive: '#8fb4c2', emissiveIntensity: 0.55, roughness: 0.35 });
  const dark = new THREE.MeshStandardMaterial({ color: '#0a1222', roughness: 0.3 });
  const glow = (c, k) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), toneMapped: false });
  const add = (geo, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); g.add(o); return o; };
  // Faces +Z, so lookAt(point) turns the face toward that point.
  add(new THREE.SphereGeometry(0.62, 20, 14), shell).scale.set(1.12, 0.9, 0.95);
  add(new THREE.SphereGeometry(0.5, 18, 12), dark, 0, 0.03, 0.22).scale.set(1, 0.68, 0.86);
  const eyeGeo = new THREE.CapsuleGeometry(0.06, 0.1, 4, 8), eyeMat = glow('#00e5ff', 2.2);
  const eyes = [add(eyeGeo, eyeMat, -0.17, 0.05, 0.63), add(eyeGeo, eyeMat, 0.17, 0.05, 0.63)];
  const ear = new THREE.CylinderGeometry(0.17, 0.17, 0.12, 14).rotateZ(Math.PI / 2);
  add(ear, dark, -0.71); add(ear, dark, 0.71);
  add(new THREE.CylinderGeometry(0.02, 0.02, 0.3, 6), dark, 0, 0.68, 0);
  add(new THREE.SphereGeometry(0.075, 10, 8), glow('#b6ff3b', 2.4), 0, 0.86, 0);
  const jet = add(new THREE.ConeGeometry(0.2, 0.55, 12, 1, true).rotateX(Math.PI),
    new THREE.MeshBasicMaterial({ color: '#00e5ff', transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }), 0, -0.8, 0);
  return { group: g, eyes, jet };
}

/** Chevrons on the ground between car and target. */
function buildTrail(scene, n = 7) {
  const s = new THREE.Shape();
  s.moveTo(0, 0.75); s.lineTo(0.75, -0.1); s.lineTo(0.75, -0.6); s.lineTo(0, 0.2); s.lineTo(-0.75, -0.6); s.lineTo(-0.75, -0.1); s.closePath();
  const geo = new THREE.ShapeGeometry(s).rotateX(-Math.PI / 2); // tip points to -Z
  const list = [];
  for (let i = 0; i < n; i++) {
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#b6ff3b', transparent: true, depthWrite: false, toneMapped: false }));
    m.renderOrder = 4; m.visible = false;
    scene.add(m); list.push(m);
  }
  return list;
}

function buildBeacon(scene) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color('#fff') }, t: { value: 0 } },
    vertexShader: 'varying float h; void main(){ h = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 color; uniform float t; varying float h; void main(){ float b = 0.75 + 0.25 * sin(h * 40.0 - t * 5.0); gl_FragColor = vec4(color * 1.3, pow(1.0 - h, 1.6) * 0.38 * b); }',
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  });
  const m = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 46, 24, 1, true).translate(0, 23, 0), mat);
  m.visible = false;
  scene.add(m);
  return m;
}

export function createGuide({ scene, projects, buildings, ui, audio }) {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const spot = new Map(buildings.list.map((b) => [b.id, b]));
  const tour = GUIDE.tour.filter((id) => byId.has(id) && spot.has(id));
  const visited = new Set();
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------------------------------------------------------------- dialogue box
  const box = document.createElement('section');
  box.className = 'g-box ui-glass g-off';
  box.setAttribute('aria-label', 'Byte, your guide');
  box.innerHTML = `<div class="g-face">${PORTRAIT}</div>
    <div class="g-main"><p class="g-name">Byte <span>island guide</span></p><p class="g-text"></p><p class="g-sr" aria-live="polite"></p><div class="g-actions"></div></div>`;
  const chip = document.createElement('button');
  chip.type = 'button'; chip.className = 'g-chip ui-glass g-off';
  document.getElementById('ui-root').append(box, chip);
  const textEl = box.querySelector('.g-text'), srEl = box.querySelector('.g-sr'), actEl = box.querySelector('.g-actions');

  let full = '', shown = 0, talking = false, hold = 0, onDone = null, actions = [];
  /** say(text, { actions: [[label, fn]], stay, then }) - without actions the line closes itself after a readable pause. */
  function say(text, { actions: acts = [], stay = false, then = null } = {}) {
    full = text; shown = reduce ? text.length : 0; talking = true;
    actions = acts; onDone = then;
    hold = stay || acts.length ? Infinity : 2.2 + text.length * 0.05;
    textEl.textContent = reduce ? text : '';
    srEl.textContent = text;
    actEl.replaceChildren(...acts.map(([label, fn], i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ui-btn' + (i === 0 ? ' g-primary' : ''); b.textContent = label;
      b.addEventListener('click', () => { b.blur(); fn(); });
      return b;
    }));
    box.classList.remove('g-off');
    box.classList.add('g-talk');
  }
  function hush() { box.classList.add('g-off'); talking = false; full = ''; hold = 0; const f = onDone; onDone = null; if (f) f(); }
  const isTalking = () => full !== '';
  box.querySelector('.g-face').addEventListener('click', () => { shown = full.length; });

  // ---------------------------------------------------------------- where to go
  let target = null;   // project id
  let touring = false;
  function setTarget(id) {
    target = id;
    const b = id && spot.get(id);
    beacon.visible = !!b;
    if (b) { beacon.position.set(b.padPosition.x, 0, b.padPosition.z); beacon.material.uniforms.color.value.set(b.color); }
    ui.setTarget(b ? { x: b.padPosition.x, z: b.padPosition.z, color: b.color } : null);
    best = Infinity; lost = 0;
  }
  const nextStop = () => tour.find((id) => !visited.has(id)) || null;
  function goNext(prefix = '') {
    const id = nextStop();
    if (!id) {
      touring = false; setTarget(null);
      say(GUIDE.finished, { actions: [['Got it', hush]] });
      return;
    }
    setTarget(id);
    say(prefix + (byId.get(id).lead || `Next stop: ${byId.get(id).name}.`));
  }
  function startTour() { touring = true; goNext(); }
  function freeRoam() { touring = false; setTarget(null); say(GUIDE.freeRoam); }
  function guideTo(id) {
    if (!spot.has(id)) return;
    setTarget(id);
    say(`${byId.get(id).name}? Good pick. Follow me.`);
  }

  function intro(i = 0) {
    const last = i === GUIDE.intro.length - 1;
    say(GUIDE.intro[i], {
      actions: last ? [['Show me around', startTour], ["I'll explore", freeRoam]] : [['Next', () => intro(i + 1)], ['Skip', freeRoam]],
    });
  }

  chip.addEventListener('click', () => { chip.blur(); ask(); });
  function ask() {
    const next = nextStop();
    say(target ? `We're heading to ${byId.get(target).name}. Follow the green arrows.` : GUIDE.ask, {
      actions: [
        ...(next && !(touring && target) ? [[visited.size ? 'Continue the tour' : 'Show me around', startTour]] : []),
        ...(target ? [['Stop guiding', freeRoam]] : []),
        ['Close', hush],
      ],
    });
  }
  window.addEventListener('keydown', (e) => {
    if (!live || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.code === 'KeyG') { if (isTalking()) hush(); else ask(); }
    else if (e.code === 'Enter' && actions.length && isTalking() && !(e.target.closest && e.target.closest('button,a'))) {
      if (shown < full.length) shown = full.length; else actions[0][1]();
    }
  });

  // ---------------------------------------------------------------- 3D
  const bot = buildRobot();
  bot.group.visible = false;
  scene.add(bot.group);
  const trail = buildTrail(scene);
  const beacon = buildBeacon(scene);
  const want = new THREE.Vector3(), look = new THREE.Vector3(), dir = new THREE.Vector3(), prevLook = new THREE.Vector3();

  let live = false, idle = 0, best = Infinity, lost = 0, stuckFor = 0, lastActive = null, cool = 0, blip = 0, snapped = false;
  ui.onFirstInteraction(() => { live = true; bot.group.visible = true; setTimeout(() => intro(0), 700); });
  ui.onGuideTo(guideTo);

  /** The active pad changed (project or null). */
  function padChanged(p) {
    if (p) {
      lastActive = p.id;
      visited.add(p.id);
      idle = 0;
      ui.setGuideNote(p.story || '');
      if (target === p.id) { target = null; beacon.visible = false; ui.setTarget(null); }
      if (isTalking()) { onDone = null; hush(); }
    } else if (lastActive) {
      const was = lastActive; lastActive = null;
      if (touring) goNext(GUIDE.praise[visited.size % GUIDE.praise.length] + ' ');
      else if (was !== 'contact' && !target) say(GUIDE.wander);
    }
  }

  function update(dt, t, car, heading) {
    if (!live) return;
    const p = car.mesh.position, b = target && spot.get(target);
    cool -= dt;

    // --- talk
    if (isTalking()) {
      if (shown < full.length) {
        const before = Math.floor(shown);
        shown = Math.min(full.length, shown + dt * 46);
        if (Math.floor(shown) !== before) {
          textEl.textContent = full.slice(0, Math.floor(shown));
          if ((blip += Math.floor(shown) - before) > 3) { blip = 0; audio.blip(); }
        }
      } else {
        if (textEl.textContent !== full) textEl.textContent = full;
        if (talking) { talking = false; box.classList.remove('g-talk'); }
        hold -= dt;
        if (hold <= 0) hush();
      }
    }
    const cardOpen = ui.isCardOpen();
    box.classList.toggle('g-under', cardOpen);
    chip.classList.toggle('g-off', isTalking() || cardOpen);
    const dist = b ? Math.hypot(b.padPosition.x - p.x, b.padPosition.z - p.z) : 0;
    const label = b ? `${byId.get(target).name} · ${Math.round(dist)} m` : 'Ask Byte';
    if (chip.textContent !== label) chip.textContent = label;

    // --- notice when someone needs help
    idle = Math.abs(car.speed) < 0.5 && !lastActive ? idle + dt : 0;
    stuckFor = car.state && car.state.stuck ? stuckFor + dt : 0;
    if (!isTalking() && !cardOpen && cool <= 0) {
      if (stuckFor > 1.5) { say(GUIDE.stuck); cool = 15; }
      else if (idle > 14) { if (target) say(GUIDE.idleTarget.replace('{name}', byId.get(target).name)); else ask(); idle = 0; cool = 25; }
      else if (b) {
        if (dist < best) { best = dist; lost = 0; } else if (dist > best + 14) lost += dt;
        if (lost > 5) { say(GUIDE.lost.replace('{name}', byId.get(target).name)); lost = 0; best = dist; cool = 20; }
      }
    }

    // --- fly: lead the way when there is a target, otherwise hover by the car's shoulder
    if (b && dist > 5) {
      dir.set(b.padPosition.x - p.x, 0, b.padPosition.z - p.z).normalize();
      const lead = Math.min(8, dist);
      want.set(p.x + dir.x * lead, 2.9, p.z + dir.z * lead);
      look.copy(want).addScaledVector(dir, 10);
      if (isTalking() || Math.abs(car.speed) < 1) look.set(p.x, 1.5, p.z).lerp(want, -0.2); // turn round to face you
    } else {
      const s = Math.sin(heading), c = Math.cos(heading);
      want.set(p.x + c * 3 - s * 3.4, 2.7, p.z - s * 3 - c * 3.4);
      look.set(p.x + s * 9, 4, p.z + c * 9);
    }
    if (!reduce) want.y += Math.sin(t * 2.4) * 0.16;
    if (!snapped) { bot.group.position.copy(want); prevLook.copy(look); snapped = true; }
    bot.group.position.lerp(want, 1 - Math.exp(-dt * 5));
    prevLook.lerp(look, 1 - Math.exp(-dt * 7));
    bot.group.lookAt(prevLook);
    const blink = (t % 3.6) < 0.12 ? 0.12 : 1;
    for (const e of bot.eyes) e.scale.y = blink;
    bot.jet.scale.y = 0.85 + Math.sin(t * 30) * 0.15;

    // --- arrows on the ground
    const showTrail = b && dist > 7;
    for (let i = 0; i < trail.length; i++) {
      const m = trail[i];
      m.visible = !!showTrail;
      if (!showTrail) continue;
      const flow = reduce ? 0 : (t * 3.2) % 3;
      const d = 4 + i * 3 + flow;
      if (d > dist - 3) { m.visible = false; continue; }
      m.position.set(p.x + dir.x * d, 0.13, p.z + dir.z * d);
      m.rotation.y = Math.atan2(-dir.x, -dir.z);
      m.material.opacity = 0.9 * Math.min(1, (d - 3) / 3) * (1 - (i + flow / 3) / (trail.length + 0.5));
    }
    beacon.material.uniforms.t.value = t;
  }

  return { update, padChanged, guideTo, startTour, get target() { return target; }, get visited() { return visited; } };
}
