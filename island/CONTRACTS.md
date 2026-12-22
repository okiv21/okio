# Module contracts (read this before touching any file)

Static site, no build step. ES modules loaded via the import map in `index.html`:
`import * as THREE from 'three'`, `import * as CANNON from 'cannon-es'`, addons via `'three/addons/...'`.
Three r170, cannon-es 0.20. `main.js` wires everything; read it to see exactly how your module is called.
`src/projects.js` holds all content (PROJECTS, OWNER). Never hard-code project text elsewhere.

## World units and layout
- 1 unit = 1 metre. Y is up. Gravity -9.82. Physics stepped at fixed 1/60 by main.js.
- Island: flat drivable ground at y = 0, radius **110** (`islandRadius`). Beach slopes visually from r=110 to r=125 down to sea level y = -1.5. Ocean beyond.
- Spawn: (0, 0, 0), car faces **-Z**.
- Building footprints: centred on each project's `position: [x, z]`, max 16 x 16 m. Keep r < 10 m around every project position and its pad clear of trees/props.
- Pad for each project: a 4 m-radius circle at `position + normalize(-position) * 12` (i.e. 12 m from the building, toward the island centre). Contact hut at [0, 40] works the same way.
- Keep a 10 m clear zone around spawn.

## Visual style (shared) — TECHY (overrides earlier warm style)
Original low-poly, flat-shaded, **dusk/night techno-island**: deep navy-violet sky gradient (#0b1026 → #2a1b4d near horizon) with stars, a low magenta/cyan sunset glow, dark ground (#141a2e grass-equivalent, subtle cyan grid lines across the plateau), roads as dark strips with glowing cyan (#00e5ff) edge lines and dashed centre, sea dark teal with glowing foam/wireframe shimmer, sand -> dark slate beach with a neon shoreline line. Accents: cyan #00e5ff, magenta #ff2bd6, lime #b6ff3b, plus each project's own `color` used as emissive neon. Buildings: dark bodies (#1b2238/#232c48) with emissive accent trims, circuit-board line patterns (canvas textures or thin emissive strips), holographic translucent signs (additive blending, slight flicker/scanline). Car: dark body with neon underglow + light strips. Use `UnrealBloomPass` (three/addons/postprocessing) is NOT available to you — the lead adds bloom in main.js, so just make emissive surfaces bright (emissiveIntensity 1.5–3) and keep non-glowing surfaces dark so bloom picks out neon only. Lighting: dim moonlight DirectionalLight (bluish, still casts shadows), low hemisphere, building/pad point lights sparingly (max ~10 total). UI: terminal aesthetic — monospace (ui-monospace, SF Mono, Menlo, Consolas), prompts like `$ open project --id forgeai`, blinking cursor `_`, cyan/green on near-black glass panels, thin 1px neon borders, subtle scanlines. Performance target: 60 fps on a mid laptop; keep draw calls low (merge or instance repeated geometry).

## src/world.js  (agent: WORLD)
`export function createWorld({ scene, physicsWorld, projects, renderer })` → `{ update(dt, t, carPosition), spawnPoint: THREE.Vector3, islandRadius: 110 }`
Owns: sky/background + fog, sun (DirectionalLight with shadow camera that follows the car via `update`), hemisphere light, ground mesh, beach, animated ocean, physics ground (`CANNON.Plane`), invisible boundary wall ring at r=112 (static boxes), trees/rocks (instanced), dynamic knock-over props (crates, traffic cones, a ramp or two) with physics bodies synced in `update`, roads/paths from spawn to each pad (flat decals at y=0.01), and big terrain lettering near spawn reading `OKI` + `ML / AI ENGINEER` (flat meshes or canvas texture on the ground, readable from the chase camera, placed ahead of spawn around z = -15..-25 but not blocking the road to ForgeAI — lettering is flat so it's fine to drive over).

## src/car.js  (agent: CAR)
`export function createCar({ scene, physicsWorld, spawn })` → object with:
- `chassisBody: CANNON.Body`
- `mesh: THREE.Object3D` (whole car visual; position/quaternion = chassis)
- `update(dt, input)` — apply forces BEFORE the physics step. `input = { forward: -1..1, steer: -1..1, brake: bool, boost: bool }` (forward<0 = reverse).
- `sync()` — copy physics → visuals AFTER the step (chassis + 4 wheel meshes, steering, spin).
- `reset()` — put car back at spawn upright, zero velocity.
- `get speed()` — signed forward speed in m/s.
Use `CANNON.RaycastVehicle`. Arcade feel: snappy acceleration, top speed ~25 m/s (~35 with boost), stable (low centre of mass, anti-roll, no easy flips), speed-sensitive steering, handbrake slide on brake while moving. Auto-righting: if upside down / on side for > 1.5 s, gently flip upright. Cute original toy-car look (chunky body, round wheels, headlights). Chassis roughly 1.8 W x 0.8 H x 3.6 L.

## src/buildings.js  (agent: BUILDINGS)
`export function createBuildings({ scene, physicsWorld, projects })` → `{ update(dt, t, carPosition) → project|null, list: [{ id, name, color, position: THREE.Vector3, padPosition: THREE.Vector3 }] }`
For each project, a distinct low-poly building chosen by `style` (factory, lab, office, tower, hq, dome, school, lighthouse, hive, hut) using the project's accent colour, a static physics body (boxes) matching the footprint, a 3D floating name sign (canvas texture sprite/plane), and a glowing pad (ring that pulses; brightens when car is on it). Little animations sell it: ForgeAI 11 chimneys puffing, Mood2Market ticker light strip, lighthouse beam rotating, Jarvis dome pulsing like a voice wave, BusyLab rooftop bar chart bobbing. `update` returns the project object (from projects.js) whose pad the car is within (distance in XZ < 4), else null.

## src/ui.js + src/ui.css  (agent: UI)
`export function createUI({ owner, projects })` mounts into `#ui-root` and returns:
- `getInput()` → `{ forward, steer, brake, boost }` merged from keyboard (WASD/arrows, Space = brake, Shift = boost, R = reset) and a touch joystick + brake/boost buttons shown only on touch devices.
- `showProject(project|null)` — slide-up card: badge, name, subtitle, summary, stats grid, stack chips, link buttons (open in new tab). `null` hides it. Contact project shows links prominently.
- `update({ carPosition, carHeading, speed, buildings, islandRadius })` — minimap (canvas, top-right: island disc, building dots in their colours, car arrow) and a small speedo.
- `hideLoader()` — loader is shown immediately on createUI (name, title, "Loading island…"), then fades to a "Click / tap to start" intro with controls help; first click/tap/key dismisses it.
- `onReset(cb)`, `onFirstInteraction(cb)`, `onToggleMute(cb(muted))` (M key + speaker button).
- Always-visible top-left: owner name + title, and a "Classic portfolio ↗" link (owner.links.classic). A "Projects" list button that lists all projects (clicking one just shows its card).
Clean modern style that complements the 3D (glassy dark panels, rounded, Inter/system font). Accessible: buttons are real `<button>`/`<a>`, focus visible, card closable with Esc.

## src/audio.js  (agent: UI, same agent)
`export function createAudio()` → `{ start(), update(speed, throttle), bump(intensity 0..1), chime(), setMuted(bool) }`
Pure Web Audio API, no files: engine = oscillators (saw + square through lowpass) with pitch/gain from speed and throttle; bump = short filtered noise burst; chime = soft two-note bell. All no-ops before `start()`. Quiet by default (master gain ~0.15).

## src/guide.js
`createGuide({ scene, projects, buildings, ui, audio })` returns `{ update(dt, t, car, heading), padChanged(project|null), guideTo(id), startTour() }`.
Uses `ui.setTarget({x,z,color}|null)`, `ui.setGuideNote(text)`, `ui.isCardOpen()`, `ui.onGuideTo(cb)`, `audio.blip()` and `car.state.stuck`.

## Rules for every agent
- Only edit your own files. Don't edit main.js, index.html, projects.js or CONTRACTS.md; if the contract can't work, say so in your final report with the exact change you need.
- Check syntax with `node --check <file>` (ES module syntax ok). Don't start servers; integration testing is done by the lead.
- Final report: what you built, any deviations, anything the lead must know to integrate.
