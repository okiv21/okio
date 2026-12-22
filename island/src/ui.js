// HUD, loader/intro, project card, projects menu, minimap, speedo, keyboard + touch input.
// Contract: CONTRACTS.md -> "src/ui.js + src/ui.css".
// Input convention: forward +1 = accelerate, -1 = reverse; steer +1 = RIGHT (D / ArrowRight), -1 = LEFT.

const SVG_SPEAKER_ON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 8.5a4.5 4.5 0 0 1 0 7M18.5 6a8 8 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const SVG_SPEAKER_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16.5 9.5l5 5M21.5 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v; // only used with static strings from this file
    else if (k === 'style') node.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) {
    if (c == null || c === false) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

function linkEl(label, href, cls) {
  const isMail = href.startsWith('mailto:');
  return el('a', {
    class: cls, href,
    target: isMail ? null : '_blank',
    rel: isMail ? null : 'noopener noreferrer',
  }, [label, isMail ? '' : el('span', { class: 'ui-ext', 'aria-hidden': 'true', text: ' ↗' })]);
}

// Readable text colour on top of an accent background.
function textOn(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum > 0.6 ? '#14161f' : '#ffffff';
}

const KEYMAP = {
  KeyW: 'up', ArrowUp: 'up',
  KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'brake',
  ShiftLeft: 'boost', ShiftRight: 'boost',
};

export function createUI({ owner, projects }) {
  const root = document.getElementById('ui-root') || document.body.appendChild(el('div', { id: 'ui-root' }));
  root.classList.add('ui');

  const resetCbs = [];
  const firstCbs = [];
  const muteCbs = [];
  const guideCbs = [];
  let guideNote = '';
  let mapTarget = null; // { x, z, color }
  let started = false;
  let loaded = false;
  let muted = false;

  // ---------- Loader / intro (shown instantly, terminal style) ----------
  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const controls = [
    [['W', 'A', 'S', 'D'], 'drive (or arrow keys)'],
    [['Space'], 'handbrake'],
    [['Shift'], 'boost'],
    [['R'], 'reset car'],
    [['G'], 'ask Byte, your guide'],
    [['M'], 'mute sound'],
  ];
  const controlsList = el('ul', { class: 'ui-controls', 'aria-label': 'Controls' }, controls.map(([keys, label]) =>
    el('li', {}, [el('span', { class: 'ui-keys' }, keys.map((k) => el('kbd', { text: k }))), el('span', { class: 'ui-ctrl-label', text: '-- ' + label })])));
  const touchHelp = el('p', { class: 'ui-touch-help', text: '-- joystick bottom-left to drive, brake + boost bottom-right' });

  const startBtn = el('button', { class: 'ui-start', type: 'button' }, ['$ start --drive', el('span', { class: 'ui-cursor', 'aria-hidden': 'true', text: '_' })]);
  const log = el('div', { class: 'ui-log', role: 'status', 'aria-live': 'polite' });
  const introBody = el('div', { class: 'ui-intro-body' }, [
    el('p', { class: 'ui-tagline' }, [el('span', { class: 'ui-prompt', text: '# ' }), owner.tagline]),
    el('p', { class: 'ui-intro-hint', text: '> drive onto the glowing pad in front of each building to open that project' }),
    controlsList, touchHelp, startBtn,
  ]);
  const loader = el('div', { class: 'ui-loader', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Welcome' }, [
    el('div', { class: 'ui-loader-card ui-glass ui-term' }, [
      el('div', { class: 'ui-term-bar', 'aria-hidden': 'true' }, [
        el('span', { class: 'ui-term-dots' }, [el('i'), el('i'), el('i')]),
        el('span', { class: 'ui-term-title', text: (owner.short || 'oki').toLowerCase() + '@island: ~' }),
      ]),
      el('div', { class: 'ui-term-body' }, [
        el('h1', { class: 'ui-loader-name' }, [el('span', { class: 'ui-prompt', text: '> ' }), owner.name]),
        el('p', { class: 'ui-loader-title', text: '// ' + owner.title + (owner.location ? ' · ' + owner.location : '') }),
        log,
        introBody,
        el('a', { class: 'ui-classic-big', href: owner.links.classic, rel: 'noopener' }, ['Prefer a regular page? ', el('strong', { text: 'Classic portfolio ↗' })]),
      ]),
    ]),
  ]);
  root.appendChild(loader);

  // Typewriter boot log. Lines queue up; each is typed char by char, then " ok" is appended.
  const bootLines = [
    ['$ boot island --owner ' + (owner.short || 'oki').toLowerCase(), ''],
    ['> loading models…', 'ok'],
    ['> compiling shaders…', 'ok'],
    ['> spawning car…', 'ok'],
  ];
  const typeQueue = [];
  let typing = false;
  let typeDone = null;
  const logCursor = el('span', { class: 'ui-cursor', 'aria-hidden': 'true', text: '_' });
  function typeLine(text, suffix) { typeQueue.push([text, suffix]); if (!typing) pumpType(); }
  function pumpType() {
    const next = typeQueue.shift();
    if (!next) { typing = false; if (typeDone) { const f = typeDone; typeDone = null; f(); } return; }
    typing = true;
    const [text, suffix] = next;
    const line = el('div', { class: 'ui-log-line' + (text.startsWith('$') ? ' ui-log-cmd' : '') });
    const span = el('span');
    line.appendChild(span);
    line.appendChild(logCursor);
    log.appendChild(line);
    if (reduceMotion) { span.textContent = text; finish(); return; }
    let i = 0;
    const step = () => {
      i = Math.min(text.length, i + 2);
      span.textContent = text.slice(0, i);
      if (i < text.length) setTimeout(step, 16); else setTimeout(finish, 90);
    };
    step();
    function finish() {
      if (suffix) line.insertBefore(el('span', { class: 'ui-ok', text: ' ' + suffix }), logCursor);
      pumpType();
    }
  }
  for (const [t, s] of bootLines) typeLine(t, s);
  function whenTyped(cb) { if (!typing && !typeQueue.length) cb(); else typeDone = cb; }

  function dismissIntro(e) {
    if (!loaded || started) return;
    if (e && e.target && e.target.closest && e.target.closest('a')) return; // let the classic link navigate
    started = true;
    loader.classList.add('ui-hidden');
    setTimeout(() => loader.remove(), 600);
    hud.classList.remove('ui-hidden');
    for (const cb of firstCbs) { try { cb(); } catch (err) { console.error(err); } }
  }
  loader.addEventListener('pointerdown', (e) => { if (e.target.closest('a')) return; e.preventDefault(); dismissIntro(e); });
  startBtn.addEventListener('click', dismissIntro);

  // ---------- HUD ----------
  const muteBtn = el('button', { class: 'ui-icon-btn', type: 'button', 'aria-label': 'Mute sound', 'aria-pressed': 'false', title: 'Mute (M)', html: SVG_SPEAKER_ON });
  const resetBtn = el('button', { class: 'ui-icon-btn ui-reset-btn', type: 'button', 'aria-label': 'Reset car', title: 'Reset car (R)', text: '↺' });
  const menuBtn = el('button', { class: 'ui-btn', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'ui-menu', text: '$ ls projects' });
  const menu = el('div', { class: 'ui-menu ui-glass ui-hidden', id: 'ui-menu', role: 'menu', 'aria-label': 'Projects' },
    projects.map((p) => el('button', {
      class: 'ui-menu-item', type: 'button', role: 'menuitem',
      onclick: () => { closeMenu(); openCard(p, 'menu'); },
          style: `--accent:${p.color}`,
    }, [el('span', { class: 'ui-dot' }), el('span', { class: 'ui-menu-name', text: p.name }), el('span', { class: 'ui-menu-sub', text: '-- ' + p.subtitle })])));

  const brand = el('div', { class: 'ui-brand ui-glass' }, [
    el('div', { class: 'ui-brand-text' }, [
      el('strong', { class: 'ui-brand-name' }, [el('span', { class: 'ui-prompt', text: '> ' }), owner.name]),
      el('span', { class: 'ui-brand-title', text: '// ' + owner.title }),
    ]),
    el('div', { class: 'ui-brand-actions' }, [
      linkEl('Classic portfolio', owner.links.classic, 'ui-btn ui-btn-ghost ui-btn-classic'),
      menuBtn, muteBtn, resetBtn,
    ]),
    menu,
  ]);

  const minimap = el('canvas', { class: 'ui-minimap', width: 160, height: 160, 'aria-label': 'Minimap', role: 'img' });
  const speedVal = el('span', { class: 'ui-speed-val', text: '000' });
  const speedo = el('div', { class: 'ui-speedo ui-glass', 'aria-hidden': 'true' }, [el('span', { class: 'ui-speed-unit', text: 'spd' }), speedVal, el('span', { class: 'ui-speed-unit', text: 'km/h' })]);
  const mapWrap = el('div', { class: 'ui-map-wrap ui-glass' }, [minimap]);

  // Card
  const card = el('section', { class: 'ui-card ui-glass', 'aria-live': 'polite', 'aria-hidden': 'true' });

  // Touch controls
  const joyKnob = el('div', { class: 'ui-joy-knob' });
  const joy = el('div', { class: 'ui-joy', 'aria-hidden': 'true' }, [joyKnob]);
  const brakeBtn = el('button', { class: 'ui-touch-btn ui-touch-brake', type: 'button', 'aria-label': 'Brake', text: 'BRAKE' });
  const boostBtn = el('button', { class: 'ui-touch-btn ui-touch-boost', type: 'button', 'aria-label': 'Boost', text: 'BOOST' });
  const touchUI = el('div', { class: 'ui-touch' }, [joy, el('div', { class: 'ui-touch-right' }, [boostBtn, brakeBtn])]);

  const hud = el('div', { class: 'ui-hud ui-hidden' }, [brand, mapWrap, speedo, card, touchUI]);
  root.appendChild(hud);

  // ---------- Mute / reset ----------
  function setMuted(m) {
    muted = m;
    muteBtn.innerHTML = muted ? SVG_SPEAKER_OFF : SVG_SPEAKER_ON;
    muteBtn.setAttribute('aria-pressed', String(muted));
    muteBtn.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
    for (const cb of muteCbs) cb(muted);
  }
  function doReset() { for (const cb of resetCbs) cb(); }
  muteBtn.addEventListener('click', () => { setMuted(!muted); muteBtn.blur(); });
  resetBtn.addEventListener('click', () => { doReset(); resetBtn.blur(); });

  // ---------- Menu ----------
  function openMenu() { menu.classList.remove('ui-hidden'); menuBtn.setAttribute('aria-expanded', 'true'); const f = menu.querySelector('button'); if (f) f.focus(); }
  function closeMenu() { menu.classList.add('ui-hidden'); menuBtn.setAttribute('aria-expanded', 'false'); }
  menuBtn.addEventListener('click', () => (menu.classList.contains('ui-hidden') ? openMenu() : closeMenu()));
  document.addEventListener('pointerdown', (e) => { if (!menu.classList.contains('ui-hidden') && !brand.contains(e.target)) closeMenu(); });

  // ---------- Card ----------
  let cardSource = null; // 'world' | 'menu' | null
  let cardId = null;
  let cardFrom = null;
  function renderCard(p) {
    card.innerHTML = '';
    const accent = p.color || '#ffffff';
    card.style.setProperty('--accent', accent);
    card.style.setProperty('--accent-ink', textOn(accent));
    const isContact = p.id === 'contact';
    card.classList.toggle('ui-card-contact', isContact);

    const closeBtn = el('button', { class: 'ui-card-close', type: 'button', 'aria-label': 'Close project card (Esc)', title: 'Close (Esc)', text: '×', onclick: () => hideCard() });
    const head = el('header', { class: 'ui-card-head' }, [
      el('p', { class: 'ui-card-cmd', 'aria-hidden': 'true' }, [`$ open project --id ${p.id}`, el('span', { class: 'ui-cursor', text: '_' })]),
      el('span', { class: 'ui-badge', text: `[ ${p.badge} ]` }),
      el('h2', { class: 'ui-card-name', text: p.name }),
      el('p', { class: 'ui-card-sub' }, [el('span', { class: 'ui-prompt', text: '> ' }), p.subtitle]),
    ]);
    const links = el('div', { class: 'ui-card-links' }, (p.links || []).map(([label, href], i) =>
      linkEl('→ ' + label.toLowerCase(), href, 'ui-link-btn' + (i === 0 || isContact ? ' ui-link-primary' : ''))));
    const parts = [closeBtn, head];
    if (isContact) parts.push(links);
    if (cardSource === 'world' && guideNote) parts.push(el('p', { class: 'ui-card-note' }, [el('b', { text: 'Byte: ' }), guideNote]));
    parts.push(el('p', { class: 'ui-card-summary', text: p.summary }));
    if (p.stats && p.stats.length) {
      parts.push(el('dl', { class: 'ui-stats' }, p.stats.map(([v, l]) => el('div', { class: 'ui-stat' }, [
        el('dt', {}, [el('span', { class: 'ui-stat-k', 'aria-hidden': 'true', text: 'result -- ' }), v]),
        el('dd', { text: l }),
      ]))));
    }
    if (p.stack && p.stack.length) {
      parts.push(el('ul', { class: 'ui-chips', 'aria-label': 'Tech stack' }, p.stack.map((s) => el('li', { text: s }))));
    }
    if (!isContact) parts.push(links);
    if (cardSource === 'menu') links.appendChild(el('button', { class: 'ui-link-btn', type: 'button', text: 'Take me there', onclick: () => { hideCard(); for (const cb of guideCbs) cb(p.id); } }));
    for (const c of parts) card.appendChild(c);
  }
  function openCard(p, source) {
    cardSource = source;
    if (cardId !== p.id || source === 'menu' || cardFrom !== source || !card.classList.contains('ui-open')) {
      renderCard(p);
      cardFrom = source;
      cardId = p.id;
      card.scrollTop = 0;
    }
    card.classList.add('ui-open');
    card.setAttribute('aria-hidden', 'false');
  }
  function hideCard() {
    card.classList.remove('ui-open');
    card.setAttribute('aria-hidden', 'true');
    cardSource = null;
    if (card.contains(document.activeElement)) document.activeElement.blur();
  }
  // main.js calls this only when the active pad changes, so a card closed with Esc/x
  // stays closed until the car leaves (null) and enters a pad again.
  function showProject(p) {
    if (!p) { if (cardSource === 'world') hideCard(); return; }
    openCard(p, 'world');
  }

  // ---------- Keyboard ----------
  const keys = { up: false, down: false, left: false, right: false, brake: false, boost: false };
  function isTyping(t) { return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)); }
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    if (!started) {
      if (loaded && e.key !== 'Tab' && e.key !== 'Shift' && !(e.key === 'Enter' && e.target.closest && e.target.closest('a'))) dismissIntro();
      return;
    }
    if (e.code === 'Escape') {
      if (!menu.classList.contains('ui-hidden')) { closeMenu(); menuBtn.focus(); } else hideCard();
      return;
    }
    const k = KEYMAP[e.code];
    if (k) {
      keys[k] = true;
      // Stop page scroll and stop Space from "clicking" a focused button.
      if (e.code === 'Space' || e.code.startsWith('Arrow')) {
        if (!(e.code.startsWith('Arrow') && menu.contains(e.target))) e.preventDefault();
      }
      if (e.code === 'Space' && document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      return;
    }
    if (e.repeat) return;
    if (e.code === 'KeyR') doReset();
    else if (e.code === 'KeyM') setMuted(!muted);
  });
  window.addEventListener('keyup', (e) => { const k = KEYMAP[e.code]; if (k) keys[k] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

  // Arrow-key navigation inside the menu
  menu.addEventListener('keydown', (e) => {
    if (e.code !== 'ArrowDown' && e.code !== 'ArrowUp') return;
    const items = [...menu.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    const n = items[(i + (e.code === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
    if (n) n.focus();
    e.stopPropagation();
    e.preventDefault();
  });

  // ---------- Touch ----------
  const touch = { x: 0, y: 0, brake: false, boost: false };
  let joyPointer = null;
  let joyCenter = { x: 0, y: 0 };
  let touchEnabled = false;
  function enableTouch() {
    if (touchEnabled) return;
    touchEnabled = true;
    root.classList.add('ui-is-touch');
  }
  if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) enableTouch();
  else if ('ontouchstart' in window && navigator.maxTouchPoints > 0 && !window.matchMedia('(pointer: fine)').matches) enableTouch();
  window.addEventListener('touchstart', enableTouch, { passive: true, once: true });

  const JOY_R = 50;
  function joyMove(e) {
    let dx = e.clientX - joyCenter.x;
    let dy = e.clientY - joyCenter.y;
    const len = Math.hypot(dx, dy);
    if (len > JOY_R) { dx *= JOY_R / len; dy *= JOY_R / len; }
    joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
    const dead = 0.12;
    const nx = dx / JOY_R, ny = -dy / JOY_R;
    touch.x = Math.abs(nx) < dead ? 0 : nx;
    touch.y = Math.abs(ny) < dead ? 0 : ny;
  }
  joy.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    joyPointer = e.pointerId;
    joy.setPointerCapture(e.pointerId);
    const r = joy.getBoundingClientRect();
    joyCenter = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    joy.classList.add('ui-active');
    joyMove(e);
  });
  joy.addEventListener('pointermove', (e) => { if (e.pointerId === joyPointer) joyMove(e); });
  const joyEnd = (e) => {
    if (e.pointerId !== joyPointer) return;
    joyPointer = null;
    touch.x = 0; touch.y = 0;
    joyKnob.style.transform = '';
    joy.classList.remove('ui-active');
  };
  joy.addEventListener('pointerup', joyEnd);
  joy.addEventListener('pointercancel', joyEnd);

  function holdButton(btn, prop) {
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); btn.setPointerCapture(e.pointerId); touch[prop] = true; btn.classList.add('ui-active'); });
    const up = () => { touch[prop] = false; btn.classList.remove('ui-active'); };
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  holdButton(brakeBtn, 'brake');
  holdButton(boostBtn, 'boost');

  // ---------- Input ----------
  const out = { forward: 0, steer: 0, brake: false, boost: false };
  function getInput() {
    if (!started) { out.forward = 0; out.steer = 0; out.brake = false; out.boost = false; return out; }
    const kf = (keys.up ? 1 : 0) - (keys.down ? 1 : 0);
    const ks = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    out.forward = Math.max(-1, Math.min(1, kf + touch.y));
    out.steer = Math.max(-1, Math.min(1, ks + touch.x));
    out.brake = keys.brake || touch.brake;
    out.boost = keys.boost || touch.boost;
    return out;
  }

  // ---------- Minimap ----------
  const ctx = minimap.getContext('2d');
  const MAP_CSS = 160;
  let dpr = 0;
  let staticLayer = null;
  let staticKey = '';
  function setupCanvas() {
    const d = Math.min(window.devicePixelRatio || 1, 2);
    if (d === dpr) return;
    dpr = d;
    minimap.width = MAP_CSS * dpr;
    minimap.height = MAP_CSS * dpr;
    staticKey = '';
  }
  function worldToMap(x, z, scale) { return [MAP_CSS / 2 + x * scale, MAP_CSS / 2 + z * scale]; }
  const RADAR = '#00e5ff';
  function buildStatic(buildings, islandRadius) {
    const c = document.createElement('canvas');
    c.width = MAP_CSS * dpr; c.height = MAP_CSS * dpr;
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    const R = islandRadius || 110;
    const scale = (MAP_CSS / 2 - 6) / (R + 15);
    const cx = MAP_CSS / 2, cy = MAP_CSS / 2;
    const half = MAP_CSS / 2;
    // radar face
    const bg = g.createRadialGradient(cx, cy, 0, cx, cy, half);
    bg.addColorStop(0, 'rgba(6, 30, 40, 0.95)');
    bg.addColorStop(1, 'rgba(3, 8, 16, 0.95)');
    g.fillStyle = bg;
    g.beginPath(); g.arc(cx, cy, half, 0, Math.PI * 2); g.fill();
    // range rings + crosshair
    g.strokeStyle = 'rgba(0, 229, 255, 0.18)';
    g.lineWidth = 1;
    for (const f of [0.25, 0.5, 0.75]) { g.beginPath(); g.arc(cx, cy, half * f, 0, Math.PI * 2); g.stroke(); }
    g.beginPath(); g.moveTo(cx, 4); g.lineTo(cx, MAP_CSS - 4); g.moveTo(4, cy); g.lineTo(MAP_CSS - 4, cy); g.stroke();
    // island: filled faintly, neon shoreline
    g.fillStyle = 'rgba(0, 229, 255, 0.07)';
    g.beginPath(); g.arc(cx, cy, R * scale, 0, Math.PI * 2); g.fill();
    g.strokeStyle = RADAR;
    g.lineWidth = 1.5;
    g.shadowColor = RADAR; g.shadowBlur = 6;
    g.beginPath(); g.arc(cx, cy, R * scale, 0, Math.PI * 2); g.stroke();
    g.shadowBlur = 0;
    // dashed paths from spawn to each pad
    g.strokeStyle = 'rgba(0, 229, 255, 0.35)';
    g.setLineDash([3, 3]);
    g.lineWidth = 1;
    for (const b of buildings) {
      const pp = b.padPosition || b.position;
      const [px, py] = worldToMap(pp.x, pp.z, scale);
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(px, py); g.stroke();
    }
    g.setLineDash([]);
    // building blips (square, glowing)
    for (const b of buildings) {
      const [bx, by] = worldToMap(b.position.x, b.position.z, scale);
      g.shadowColor = b.color; g.shadowBlur = 8;
      g.fillStyle = b.color;
      g.fillRect(bx - 3.5, by - 3.5, 7, 7);
    }
    g.shadowBlur = 0;
    // N marker
    g.fillStyle = 'rgba(0, 229, 255, 0.8)';
    g.font = '600 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    g.textAlign = 'center'; g.textBaseline = 'top';
    g.fillText('N', cx, 6);
    staticLayer = { canvas: c, scale };
  }
  function drawMinimap(carPosition, carHeading, buildings, islandRadius) {
    setupCanvas();
    const key = `${buildings.length}|${islandRadius}|${dpr}`;
    if (key !== staticKey) { buildStatic(buildings, islandRadius); staticKey = key; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, minimap.width, minimap.height);
    ctx.drawImage(staticLayer.canvas, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const half = MAP_CSS / 2;
    // rotating sweep
    if (!reduceMotion) {
      const a = (performance.now() / 1000) * 1.6;
      ctx.save();
      ctx.translate(half, half);
      ctx.rotate(a);
      const sweep = ctx.createLinearGradient(0, 0, half, 0);
      sweep.addColorStop(0, 'rgba(0, 229, 255, 0.0)');
      sweep.addColorStop(1, 'rgba(0, 229, 255, 0.28)');
      ctx.fillStyle = sweep;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, half, -0.5, 0); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.7)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(half, 0); ctx.stroke();
      ctx.restore();
    }
    if (mapTarget) {
      const [tx, ty] = worldToMap(mapTarget.x, mapTarget.z, staticLayer.scale);
      const [px, py] = worldToMap(carPosition.x, carPosition.z, staticLayer.scale);
      const pulse = reduceMotion ? 0.5 : (performance.now() / 900) % 1;
      ctx.strokeStyle = '#b6ff3b'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.globalAlpha = 1 - pulse;
      ctx.beginPath(); ctx.arc(tx, ty, 4 + pulse * 9, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    const [x, y] = worldToMap(carPosition.x, carPosition.z, staticLayer.scale);
    ctx.save();
    ctx.translate(x, y);
    // Heading 0 = car faces -Z = up on the map; yaw is CCW from above, canvas rotate is CW.
    ctx.rotate(-carHeading);
    ctx.shadowColor = '#b6ff3b'; ctx.shadowBlur = 8;
    ctx.fillStyle = '#b6ff3b';
    ctx.beginPath();
    ctx.moveTo(0, -7); ctx.lineTo(5, 5); ctx.lineTo(0, 2.5); ctx.lineTo(-5, 5); ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  let lastSpeed = -1;
  function update({ carPosition, carHeading = 0, speed = 0, buildings = [], islandRadius = 110 } = {}) {
    if (carPosition) drawMinimap(carPosition, carHeading, buildings, islandRadius);
    const kmh = Math.round(Math.abs(speed) * 3.6);
    if (kmh !== lastSpeed) { speedVal.textContent = String(kmh).padStart(3, '0'); lastSpeed = kmh; }
  }

  function hideLoader() {
    if (loaded) return;
    // Don't keep anyone waiting on the animation: whatever is still queued finishes fast.
    whenTyped(() => {
      typeLine('> island ready', 'ok');
      whenTyped(() => {
        loaded = true;
        logCursor.remove();
        loader.classList.add('ui-ready');
        startBtn.focus({ preventScroll: true });
      });
    });
  }

  return {
    getInput,
    showProject,
    update,
    hideLoader,
    onReset(cb) { resetCbs.push(cb); },
    onFirstInteraction(cb) { if (started) cb(); else firstCbs.push(cb); },
    onToggleMute(cb) { muteCbs.push(cb); },
    onGuideTo(cb) { guideCbs.push(cb); },
    setGuideNote(text) { guideNote = text; },
    setTarget(t) { mapTarget = t; },
    isCardOpen() { return card.classList.contains('ui-open'); },
  };
}
