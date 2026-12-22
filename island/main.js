// Integration layer: owns renderer, camera, physics loop. Each module is built to CONTRACTS.md.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { PROJECTS, OWNER } from './src/projects.js';
import { createWorld } from './src/world.js';
import { createCar } from './src/car.js';
import { createBuildings } from './src/buildings.js';
import { createUI } from './src/ui.js';
import { createAudio } from './src/audio.js';
import { createGuide } from './src/guide.js';

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5)); // see adaptQuality
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 1000);

// Neon glow: only bright emissive surfaces bloom (threshold), everything else stays crisp.
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const isSmall = Math.min(window.innerWidth, window.innerHeight) < 600;
const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.5, 0.4, 0.9);
if (isSmall) bloom.resolution.set(window.innerWidth / 2, window.innerHeight / 2);
composer.addPass(bloom);
composer.addPass(new OutputPass());

const physicsWorld = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });
physicsWorld.broadphase = new CANNON.SAPBroadphase(physicsWorld);
physicsWorld.allowSleep = true;
physicsWorld.defaultContactMaterial.friction = 0.3;

const ui = createUI({ owner: OWNER, projects: PROJECTS });
const audio = createAudio();
const world = createWorld({ scene, physicsWorld, projects: PROJECTS, renderer });
const car = createCar({ scene, physicsWorld, spawn: world.spawnPoint });
const buildings = createBuildings({ scene, physicsWorld, projects: PROJECTS });
for (const b of physicsWorld.bodies) b.aabbNeedsUpdate = true; // see world.js: refresh cached bounds before the first ray test

const guide = createGuide({ scene, projects: PROJECTS, buildings, ui, audio });

ui.onReset(() => car.reset());
ui.onFirstInteraction(() => audio.start());
ui.onToggleMute((muted) => audio.setMuted(muted));

car.chassisBody.addEventListener('collide', (e) => {
  const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
  if (v > 2) audio.bump(Math.min(1, v / 12));
});

// Chase camera
const camOffset = new THREE.Vector3(0, 6.5, 13);
const camTarget = new THREE.Vector3();
const desired = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
let camInit = false;
function updateCamera(dt) {
  const p = car.mesh.position;
  tmpQ.copy(car.mesh.quaternion);
  // yaw-only heading so the camera doesn't roll with the car
  const e = new THREE.Euler().setFromQuaternion(tmpQ, 'YXZ');
  const yawQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, e.y, 0));
  const speedPull = Math.min(1, Math.abs(car.speed) / 25);
  desired.copy(camOffset).multiplyScalar(1 + speedPull * 0.35).applyQuaternion(yawQ).add(p);
  if (!camInit) { camera.position.copy(desired); camInit = true; }
  camera.position.lerp(desired, 1 - Math.exp(-dt * 4));
  camTarget.lerp(new THREE.Vector3(p.x, p.y + 1.2, p.z), 1 - Math.exp(-dt * 10));
  camera.lookAt(camTarget);
  camera.fov = 55 + speedPull * 10;
  camera.updateProjectionMatrix();
}

// Slow machine? Drop resolution step by step, then shadows, until driving is smooth.
const QUALITY = [Math.min(window.devicePixelRatio, 1.5), 1.25, 1, 0.8].filter((v, i, l) => i === 0 || v < l[0]);
let qLevel = 0, qTime = 0, qFrames = 0;
function adaptQuality(rawDt) {
  if (document.hidden || !document.hasFocus() || rawDt > 0.5) { qTime = qFrames = 0; return; }
  qTime += rawDt; qFrames++;
  if (qTime < 1.5) return;
  const fps = qFrames / qTime;
  qTime = qFrames = 0;
  if (fps > 42) return;
  if (qLevel < QUALITY.length - 1) {
    qLevel++;
    renderer.setPixelRatio(QUALITY[qLevel]);
    composer.setPixelRatio(QUALITY[qLevel]);
  } else if (renderer.shadowMap.enabled) {
    renderer.shadowMap.enabled = false;
    scene.traverse((o) => { if (o.isLight) o.castShadow = false; if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
  }
}

let activeId = null;
const clock = new THREE.Clock();
let elapsed = 0;
function frame() {
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.1);
  adaptQuality(rawDt);
  elapsed += dt;
  const input = ui.getInput();
  car.update(dt, input);
  physicsWorld.step(1 / 60, dt, 3);
  car.sync();
  world.update(dt, elapsed, car.mesh.position);
  const active = buildings.update(dt, elapsed, car.mesh.position);
  const id = active ? active.id : null;
  if (id !== activeId) {
    activeId = id;
    guide.padChanged(active);
    ui.showProject(active);
    if (active) audio.chime();
  }
  // Fell off the world / flipped for too long -> respawn
  if (car.mesh.position.y < -10) car.reset();
  audio.update(car.speed, input.forward);
  const e = new THREE.Euler().setFromQuaternion(car.mesh.quaternion, 'YXZ');
  ui.update({ carPosition: car.mesh.position, carHeading: e.y, speed: car.speed, buildings: buildings.list, islandRadius: world.islandRadius });
  guide.update(dt, elapsed, car, e.y);
  updateCamera(dt);
  composer.render(dt);
  requestAnimationFrame(frame);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
});

// Debug hook for testing
window.__island = { guide, car, buildings, world, ui, scene, camera, bloom, renderer, composer, get quality() { return { pixelRatio: QUALITY[qLevel], shadows: renderer.shadowMap.enabled }; } };

ui.hideLoader();
requestAnimationFrame(frame);
