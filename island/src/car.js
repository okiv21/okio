// The player's toy car: CANNON.RaycastVehicle physics + a chunky low-poly visual.
// Contract: see CONTRACTS.md "src/car.js". main.js calls update() before the physics
// step and sync() after it. The car faces -Z in its local frame.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// ---------------------------------------------------------------------------
// Tuning (all SI units). Exported so it can be tweaked from the console / tests.
// ---------------------------------------------------------------------------
export const CAR_TUNING = {
  mass: 150,
  chassisHalf: [0.9, 0.35, 1.8],       // physics box half extents (1.8 W x 0.7 H x 3.6 L)
  chassisShapeOffsetY: 0.3,             // box sits above the body origin -> low centre of mass
  wheelRadius: 0.45,
  wheelHalfTrack: 0.85,                 // x offset of wheel connection points
  wheelBase: 1.2,                       // z offset (front at -wheelBase, rear at +wheelBase)
  wheelConnectionY: 0.0,
  suspensionRestLength: 0.35,
  suspensionStiffness: 38,
  dampingRelaxation: 2.6,
  dampingCompression: 4.4,
  maxSuspensionForce: 100000,
  maxSuspensionTravel: 0.3,
  rollInfluence: 0.01,                  // tiny = strong anti-roll, very hard to flip
  frictionSlip: 3.2,
  handbrakeRearSlip: 1.6,               // rear grip while handbraking -> slide
  maxEngineForce: 520,
  boostMultiplier: 1.6,
  topSpeed: 25,
  boostTopSpeed: 35,
  reverseTopSpeed: 10,
  brakeForce: 8,
  handbrakeForce: 4,
  handbrakeFrontBrake: 4,               // fronts still bite so Space also stops the car
  maxSteerSlow: 0.6,                    // rad at standstill
  maxSteerFast: 0.16,                   // rad at top speed
  steerSpeed: 6,                        // how fast the wheels turn toward the target (1/s)
  maxYawRate: 2.6,                      // rad/s cap on spin while driving
  maxYawRateDrift: 2.0,                 // rad/s cap while handbrake-sliding
  downforce: 9,                         // N per (m/s), pushes the car into the ground
  linearDamping: 0.05,
  angularDamping: 0.45,
  selfLevel: 22,                        // rad/s^2 pulling the car upright once it tips past ~25 deg
  rightAfter: 0.9,                      // s upside-down / on side before auto-righting
  rightDuration: 0.6,                   // s of the righting animation
  pinnedAfter: 0.5,                     // s of throttle without movement before the slide-around assist
  assistTime: 0.6,                      // s each assist lasts
  assistSpeed: 6,                       // m/s along the obstacle
};

/**
 * Physics-only construction (no THREE). Separate so it can be unit-tested in node.
 * Returns { chassisBody, vehicle, frontIdx, rearIdx }.
 */
export function createCarPhysics(physicsWorld, spawn, T = CAR_TUNING) {
  const chassisBody = new CANNON.Body({ mass: T.mass });
  const [hx, hy, hz] = T.chassisHalf;
  chassisBody.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)), new CANNON.Vec3(0, T.chassisShapeOffsetY, 0));
  // A small cabin box so the roof also collides when upside down.
  chassisBody.addShape(new CANNON.Box(new CANNON.Vec3(0.65, 0.25, 0.8)), new CANNON.Vec3(0, T.chassisShapeOffsetY + hy + 0.25, 0.15));
  chassisBody.position.set(spawn.x, (spawn.y || 0) + 1.0, spawn.z);
  chassisBody.linearDamping = T.linearDamping;
  chassisBody.angularDamping = T.angularDamping;
  chassisBody.allowSleep = false;

  const vehicle = new CANNON.RaycastVehicle({
    chassisBody,
    indexRightAxis: 0,
    indexUpAxis: 1,
    indexForwardAxis: 2,
  });

  const base = {
    radius: T.wheelRadius,
    directionLocal: new CANNON.Vec3(0, -1, 0),
    axleLocal: new CANNON.Vec3(-1, 0, 0),
    suspensionStiffness: T.suspensionStiffness,
    suspensionRestLength: T.suspensionRestLength,
    frictionSlip: T.frictionSlip,
    dampingRelaxation: T.dampingRelaxation,
    dampingCompression: T.dampingCompression,
    maxSuspensionForce: T.maxSuspensionForce,
    rollInfluence: T.rollInfluence,
    maxSuspensionTravel: T.maxSuspensionTravel,
    customSlidingRotationalSpeed: -30,
    useCustomSlidingRotationalSpeed: true,
  };
  const y = T.wheelConnectionY, x = T.wheelHalfTrack, z = T.wheelBase;
  // 0: front-left, 1: front-right, 2: rear-left, 3: rear-right (front = -Z)
  const points = [[-x, y, -z], [x, y, -z], [-x, y, z], [x, y, z]];
  for (const [px, py, pz] of points) {
    vehicle.addWheel({ ...base, chassisConnectionPointLocal: new CANNON.Vec3(px, py, pz) });
  }
  vehicle.addToWorld(physicsWorld);
  return { chassisBody, vehicle, frontIdx: [0, 1], rearIdx: [2, 3] };
}

/**
 * Driving logic (no THREE). Returns a controller with update(dt, input), reset(), speed.
 */
export function createCarController({ chassisBody, vehicle, frontIdx, rearIdx }, spawn, T = CAR_TUNING) {
  const fwd = new CANNON.Vec3();
  const up = new CANNON.Vec3();
  const localFwd = new CANNON.Vec3(0, 0, -1);
  const localUp = new CANNON.Vec3(0, 1, 0);
  const down = new CANNON.Vec3();
  let steer = 0;
  let upsideTime = 0;
  let righting = null; // { t, fromQ, toQ, fromY }
  let pinned = 0;        // s spent on the throttle without moving
  let assist = null;     // { t, x, z } slide direction while freeing the car
  const travel = new CANNON.Vec3(), away = new CANNON.Vec3();
  const state = { stuck: false, speed: 0, steer: 0, braking: false, handbrake: false, boosting: false, throttle: 0 };

  function computeSpeed() {
    chassisBody.quaternion.vmult(localFwd, fwd);
    return chassisBody.velocity.dot(fwd);
  }

  function yawOf(q) {
    // heading angle around Y of the local -Z axis
    q.vmult(localFwd, fwd);
    return Math.atan2(-fwd.x, -fwd.z);
  }

  /** Slide the car around whatever it is pressed against, so holding the throttle always gets you out. */
  function freeIfPinned(dt, forward, steerIn, brake) {
    const v = chassisBody.velocity;
    const pushing = Math.abs(forward) > 0.2 && !brake;
    if (!pushing) { pinned = 0; assist = null; state.stuck = false; return; }
    pinned = Math.hypot(v.x, v.z) < 1 ? pinned + dt : Math.max(0, pinned - dt * 2);
    state.stuck = pinned > 2;
    chassisBody.quaternion.vmult(localFwd, travel);
    travel.scale(Math.sign(forward), travel); travel.y = 0; travel.normalize();
    if (!assist && pinned > T.pinnedAfter) {
      away.set(0, 0, 0);
      for (const c of chassisBody.world.contacts) {
        const sign = c.bi === chassisBody ? -1 : c.bj === chassisBody ? 1 : 0;
        if (sign && Math.abs(c.ni.y) < 0.7) { away.x += sign * c.ni.x; away.z += sign * c.ni.z; }
      }
      if (away.length() > 0.01) {
        away.normalize();
        // Of the two ways along the surface, take the one closest to where the driver is heading / steering.
        let tx = -away.z, tz = away.x;
        const side = tx * (travel.x - travel.z * steerIn * 0.8) + tz * (travel.z + travel.x * steerIn * 0.8);
        if (side < 0) { tx = -tx; tz = -tz; }
        assist = { t: T.assistTime, x: tx + away.x * 0.5, z: tz + away.z * 0.5 };
      } else {
        v.y = Math.max(v.y, 2.5); // hung up on something underneath: hop back off it
        assist = { t: T.assistTime, x: -travel.x, z: -travel.z, back: true };
      }
    }
    if (assist) {
      assist.t -= dt;
      const k = Math.min(1, dt * 10), len = Math.hypot(assist.x, assist.z) || 1;
      v.x += (assist.x / len * T.assistSpeed - v.x) * k;
      v.z += (assist.z / len * T.assistSpeed - v.z) * k;
      if (!assist.back) {
        const ang = Math.atan2(travel.z * assist.x - travel.x * assist.z, travel.x * assist.x + travel.z * assist.z);
        chassisBody.angularVelocity.y += (Math.max(-2.5, Math.min(2.5, ang * 4)) - chassisBody.angularVelocity.y) * k;
      }
      if (assist.t <= 0) { assist = null; pinned = 0; }
    }
  }

  function update(dt, input = {}) {
    const forward = Math.max(-1, Math.min(1, input.forward || 0));
    const steerIn = Math.max(-1, Math.min(1, input.steer || 0));
    const brake = !!input.brake;
    const boost = !!input.boost && forward > 0;
    const speed = computeSpeed();
    state.speed = speed;
    const absV = Math.abs(speed);

    // --- auto-righting -------------------------------------------------------
    if (righting) {
      righting.t += dt / T.rightDuration;
      const k = Math.min(1, righting.t);
      const e = k * k * (3 - 2 * k);
      righting.fromQ.slerp(righting.toQ, e, chassisBody.quaternion);
      chassisBody.position.y = righting.fromY + (righting.targetY - righting.fromY) * e;
      chassisBody.velocity.set(0, 0, 0);
      chassisBody.angularVelocity.set(0, 0, 0);
      if (k >= 1) righting = null;
      for (let i = 0; i < 4; i++) vehicle.applyEngineForce(0, i);
      return;
    }
    chassisBody.quaternion.vmult(localUp, up);
    if (up.y < 0.9) {
      // up x worldUp = the axis that rotates the car back onto its wheels
      const av = chassisBody.angularVelocity, k = T.selfLevel * dt;
      av.x += -up.z * k; av.z += up.x * k;
    }
    if (up.y < 0.35) upsideTime += dt; else upsideTime = 0;
    if (upsideTime > T.rightAfter) {
      upsideTime = 0;
      const yaw = yawOf(chassisBody.quaternion);
      const toQ = new CANNON.Quaternion();
      toQ.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), yaw);
      righting = {
        t: 0,
        fromQ: chassisBody.quaternion.clone(),
        toQ,
        fromY: chassisBody.position.y,
        targetY: Math.max(chassisBody.position.y, 0) + 1.2,
      };
      return;
    }

    freeIfPinned(dt, forward, steerIn, brake);

    // --- steering: speed sensitive, smoothed ---------------------------------
    const f = Math.min(1, absV / T.topSpeed);
    const maxSteer = T.maxSteerSlow + (T.maxSteerFast - T.maxSteerSlow) * f;
    const target = steerIn * maxSteer;
    steer += (target - steer) * Math.min(1, dt * T.steerSpeed);
    // positive input.steer = turn right; cannon steering is positive = left for this setup
    for (const i of frontIdx) vehicle.setSteeringValue(-steer, i);
    state.steer = steer;

    // --- engine / brakes ----------------------------------------------------
    let engine = 0;
    let wheelBrake = 0;
    let handbrake = false;
    const top = boost ? T.boostTopSpeed : T.topSpeed;
    const opposing = forward !== 0 && Math.sign(forward) !== Math.sign(speed) && absV > 1.0;

    if (brake) {
      if (absV > 3) handbrake = true; else wheelBrake = T.brakeForce;
    } else if (opposing) {
      wheelBrake = T.brakeForce * Math.abs(forward);
    } else if (forward > 0) {
      const limit = Math.max(0, 1 - Math.pow(Math.max(0, speed) / top, 4));
      engine = T.maxEngineForce * forward * (boost ? T.boostMultiplier : 1) * limit;
    } else if (forward < 0) {
      const limit = Math.max(0, 1 - Math.pow(Math.max(0, -speed) / T.reverseTopSpeed, 3));
      engine = T.maxEngineForce * 0.6 * forward * limit;
    } else if (absV < 0.6) {
      wheelBrake = 1.5; // hold still on no input
    } else {
      wheelBrake = 0.25; // light engine braking when coasting
    }

    // With this wheel/axle setup a positive cannon engine force drives toward local -Z (our forward).
    const force = engine;
    for (const i of rearIdx) vehicle.applyEngineForce(force, i);
    for (const i of frontIdx) vehicle.applyEngineForce(force * 0.4, i);

    for (const i of frontIdx) vehicle.setBrake(handbrake ? T.handbrakeFrontBrake : wheelBrake, i);
    for (const i of rearIdx) vehicle.setBrake(handbrake ? T.handbrakeForce : wheelBrake, i);
    for (const i of rearIdx) vehicle.wheelInfos[i].frictionSlip = handbrake ? T.handbrakeRearSlip : T.frictionSlip;
    if (handbrake) for (const i of rearIdx) vehicle.applyEngineForce(0, i);

    // Keep slides controllable: cap yaw rate (tighter while handbraking).
    const maxYaw = handbrake ? T.maxYawRateDrift : T.maxYawRate;
    const av = chassisBody.angularVelocity;
    if (av.y > maxYaw) av.y += (maxYaw - av.y) * 0.5;
    else if (av.y < -maxYaw) av.y += (-maxYaw - av.y) * 0.5;

    // --- downforce (only when wheels touch) ---------------------------------
    let contacts = 0;
    for (const w of vehicle.wheelInfos) if (w.isInContact) contacts++;
    if (contacts > 0) {
      down.set(-up.x, -up.y, -up.z);
      down.scale(T.downforce * absV, down);
      chassisBody.applyForce(down);
    }

    state.braking = wheelBrake > 0.5 || handbrake || opposing;
    state.handbrake = handbrake;
    state.boosting = boost;
    state.throttle = forward;
  }

  function reset() {
    righting = null;
    upsideTime = 0;
    pinned = 0; assist = null; state.stuck = false;
    steer = 0;
    chassisBody.position.set(spawn.x, (spawn.y || 0) + 1.0, spawn.z);
    chassisBody.quaternion.set(0, 0, 0, 1);
    chassisBody.velocity.set(0, 0, 0);
    chassisBody.angularVelocity.set(0, 0, 0);
    chassisBody.force.set(0, 0, 0);
    chassisBody.torque.set(0, 0, 0);
    for (let i = 0; i < 4; i++) {
      vehicle.applyEngineForce(0, i);
      vehicle.setBrake(0, i);
      vehicle.setSteeringValue(0, i);
    }
  }

  return { update, reset, state, computeSpeed, get speed() { return computeSpeed(); } };
}

// ---------------------------------------------------------------------------
// Visuals
// ---------------------------------------------------------------------------
function mat(color, extra = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.8, flatShading: true, ...extra });
}

function neon(color, intensity) {
  return new THREE.MeshStandardMaterial({ color: '#05060a', emissive: color, emissiveIntensity: intensity, roughness: 0.4 });
}

function buildVisual(T) {
  const root = new THREE.Group();
  root.name = 'car';
  const body = new THREE.Group(); // gets a little squash/lean for juice
  root.add(body);

  // Dark glossy shell; neon parts are emissive so the lead's bloom picks them out.
  const paint = new THREE.MeshStandardMaterial({ color: '#1b2238', roughness: 0.3, metalness: 0.55, flatShading: true });
  const dark = mat('#0d111d', { roughness: 0.9 });
  const trim = mat('#2a3350', { roughness: 0.5, metalness: 0.4 });
  const glass = new THREE.MeshStandardMaterial({ color: '#0a1a2a', emissive: '#00e5ff', emissiveIntensity: 0.12, roughness: 0.15, metalness: 0.3 });
  const stripMat = neon('#00e5ff', 2.2);
  const headMat = neon('#d9fbff', 2.6);
  const tailMat = neon('#ff2bd6', 1.4);
  const rimMat = neon('#00e5ff', 2.0);
  const glowMat = new THREE.MeshBasicMaterial({
    color: '#00e5ff', transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending,
  });

  const shadow = (m) => { m.castShadow = true; m.receiveShadow = true; return m; };
  const baseY = T.chassisShapeOffsetY;

  // Main chunky body
  const hull = shadow(new THREE.Mesh(new RoundedBoxGeometry(1.8, 0.75, 3.6, 3, 0.28), paint));
  hull.position.y = baseY + 0.02;
  body.add(hull);

  // Cabin: tinted glass with a faint cyan HUD tint, dark roof with a neon roof line
  const cabin = shadow(new THREE.Mesh(new RoundedBoxGeometry(1.4, 0.62, 1.75, 3, 0.22), glass));
  cabin.position.set(0, baseY + 0.62, 0.2);
  body.add(cabin);
  const roof = shadow(new THREE.Mesh(new RoundedBoxGeometry(1.5, 0.16, 1.85, 2, 0.07), paint));
  roof.position.set(0, baseY + 0.95, 0.2);
  body.add(roof);
  const roofLine = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.03, 1.7), stripMat);
  roofLine.position.set(0, baseY + 1.04, 0.2);
  body.add(roofLine);

  // Neon side strips (+ a bonnet chevron line)
  const sideGeo = new THREE.BoxGeometry(0.03, 0.06, 3.0);
  for (const sx of [-0.915, 0.915]) {
    const s = new THREE.Mesh(sideGeo, stripMat);
    s.position.set(sx, baseY + 0.12, 0);
    body.add(s);
  }
  const bonnet = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.025, 0.05), stripMat);
  bonnet.position.set(0, baseY + 0.4, -1.45);
  body.add(bonnet);

  // Bumpers
  const bumperGeo = new RoundedBoxGeometry(1.86, 0.2, 0.26, 2, 0.08);
  const fb = shadow(new THREE.Mesh(bumperGeo, trim)); fb.position.set(0, baseY - 0.22, -1.78); body.add(fb);
  const rb = shadow(new THREE.Mesh(bumperGeo, trim)); rb.position.set(0, baseY - 0.22, 1.78); body.add(rb);

  // Headlights: round white-cyan eyes with neon rims
  const headGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.08, 12);
  headGeo.rotateX(Math.PI / 2);
  for (const sx of [-0.55, 0.55]) {
    const h = new THREE.Mesh(headGeo, headMat);
    h.position.set(sx, baseY + 0.12, -1.81);
    body.add(h);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.03, 6, 14), stripMat);
    rim.position.copy(h.position); rim.position.z -= 0.03;
    body.add(rim);
  }
  // Tail light: one magenta bar across the back
  const tail = new THREE.Mesh(new RoundedBoxGeometry(1.5, 0.12, 0.06, 2, 0.03), tailMat);
  tail.position.set(0, baseY + 0.15, 1.81);
  body.add(tail);
  // Grille: dark slot with a thin cyan line
  const grille = new THREE.Mesh(new RoundedBoxGeometry(0.7, 0.12, 0.05, 2, 0.04), dark);
  grille.position.set(0, baseY - 0.02, -1.81);
  body.add(grille);
  const grilleLine = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.02, 0.02), stripMat);
  grilleLine.position.set(0, baseY - 0.02, -1.84);
  body.add(grilleLine);

  // Antenna with a glowing lime tip
  const antenna = new THREE.Group();
  antenna.position.set(-0.55, baseY + 1.0, 0.9);
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.9, 5), trim);
  rod.position.y = 0.45;
  antenna.add(rod);
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), neon('#b6ff3b', 2.4));
  ball.position.y = 0.92;
  antenna.add(ball);
  body.add(antenna);

  // Underglow: additive soft disc just above the ground (attached to root, not the leaning body)
  const c = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  let glowTex = null;
  if (c) {
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.45)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    glowTex = new THREE.CanvasTexture(c);
    glowMat.map = glowTex;
  }
  const underglow = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 5.0), glowMat);
  underglow.rotation.x = -Math.PI / 2;
  underglow.renderOrder = 2;
  root.add(underglow);
  const glowLight = new THREE.PointLight('#00e5ff', 6, 6, 2);
  glowLight.position.set(0, -0.2, 0);
  root.add(glowLight);

  // Wheels: pivot (steer, suspension) -> spinner (roll). Dark tyres, glowing rim rings.
  const tyreGeo = new THREE.CylinderGeometry(T.wheelRadius, T.wheelRadius, 0.42, 16);
  tyreGeo.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(T.wheelRadius * 0.55, T.wheelRadius * 0.55, 0.44, 10);
  hubGeo.rotateZ(Math.PI / 2);
  const ringGeo = new THREE.TorusGeometry(T.wheelRadius * 0.62, 0.035, 6, 20);
  ringGeo.rotateY(Math.PI / 2);
  const spokeGeo = new THREE.BoxGeometry(0.45, 0.05, T.wheelRadius * 0.9);
  const wheels = [];
  for (let i = 0; i < 4; i++) {
    const pivot = new THREE.Group();
    const spinner = new THREE.Group();
    pivot.add(spinner);
    const tyre = shadow(new THREE.Mesh(tyreGeo, dark));
    const hub = new THREE.Mesh(hubGeo, trim);
    const spoke = new THREE.Mesh(spokeGeo, rimMat); // makes the spin visible
    const ringOut = new THREE.Mesh(ringGeo, rimMat); ringOut.position.x = 0.215;
    const ringIn = new THREE.Mesh(ringGeo, rimMat); ringIn.position.x = -0.215;
    spinner.add(tyre, hub, spoke, ringOut, ringIn);
    root.add(pivot);
    wheels.push({ pivot, spinner });
  }

  return { root, body, wheels, antenna, headMat, tailMat, stripMat, glowMat, glowLight, underglow };
}

// ---------------------------------------------------------------------------
// Public factory (CONTRACTS.md)
// ---------------------------------------------------------------------------
export function createCar({ scene, physicsWorld, spawn }) {
  const T = CAR_TUNING;
  const sp = spawn ? { x: spawn.x, y: spawn.y, z: spawn.z } : { x: 0, y: 0, z: 0 };
  const phys = createCarPhysics(physicsWorld, sp, T);
  const ctl = createCarController(phys, sp, T);
  const { chassisBody, vehicle } = phys;
  const vis = buildVisual(T);
  scene.add(vis.root);

  // Antenna spring state (driven by chassis acceleration in local space)
  const prevVel = new CANNON.Vec3();
  const acc = new CANNON.Vec3();
  const accLocal = new CANNON.Vec3();
  const invQ = new CANNON.Quaternion();
  const ant = { x: 0, z: 0, vx: 0, vz: 0 };
  let lean = 0, pitch = 0;
  let lastDt = 1 / 60;
  const wheelSpin = [0, 0, 0, 0];
  const UP_LOCAL = new CANNON.Vec3(0, 1, 0);

  function update(dt, input) {
    lastDt = dt || 1 / 60;
    ctl.update(dt, input);
  }

  function sync() {
    vis.root.position.set(chassisBody.position.x, chassisBody.position.y, chassisBody.position.z);
    vis.root.quaternion.set(chassisBody.quaternion.x, chassisBody.quaternion.y, chassisBody.quaternion.z, chassisBody.quaternion.w);

    // wheels in chassis-local space. Spin is integrated from forward speed (cannon's own
    // wheel rotation flips sign while slipping, which looks wrong on screen).
    const v = ctl.speed;
    const dtS = Math.max(1e-3, lastDt);
    for (let i = 0; i < 4; i++) {
      const locked = ctl.state.handbrake && i >= 2;
      const inAir = !vehicle.wheelInfos[i].isInContact;
      const spinRate = inAir ? ctl.state.throttle * 25 : v / T.wheelRadius;
      if (!locked) wheelSpin[i] -= spinRate * dtS;
    }
    for (let i = 0; i < 4; i++) {
      const w = vehicle.wheelInfos[i];
      const p = w.chassisConnectionPointLocal;
      const { pivot, spinner } = vis.wheels[i];
      pivot.position.set(p.x, p.y - w.suspensionLength, p.z);
      pivot.rotation.y = w.steering;
      spinner.rotation.x = wheelSpin[i];
    }

    // juice: antenna wobble + slight body lean from local acceleration
    const dt = Math.max(1e-3, lastDt);
    chassisBody.velocity.vsub(prevVel, acc);
    acc.scale(1 / dt, acc);
    prevVel.copy(chassisBody.velocity);
    chassisBody.quaternion.conjugate(invQ);
    invQ.vmult(acc, accLocal);
    const ax = Math.max(-30, Math.min(30, accLocal.x));
    const az = Math.max(-30, Math.min(30, accLocal.z));
    const k = 120, c = 6;
    ant.vx += (-k * ant.x - c * ant.vx - ax * 0.6) * dt;
    ant.vz += (-k * ant.z - c * ant.vz - az * 0.6) * dt;
    ant.x += ant.vx * dt; ant.z += ant.vz * dt;
    ant.x = Math.max(-0.6, Math.min(0.6, ant.x));
    ant.z = Math.max(-0.6, Math.min(0.6, ant.z));
    vis.antenna.rotation.z = ant.x * 0.9;
    vis.antenna.rotation.x = -ant.z * 0.9;
    lean += ((-ax * 0.004) - lean) * Math.min(1, dt * 8);
    pitch += ((az * 0.003) - pitch) * Math.min(1, dt * 8);
    vis.body.rotation.z = Math.max(-0.08, Math.min(0.08, lean));
    vis.body.rotation.x = Math.max(-0.06, Math.min(0.06, pitch));

    // lights
    // lights: brake -> tail bar flares; boost -> strips + underglow pump
    const st = ctl.state;
    const lerpK = Math.min(1, dt * 10);
    vis.tailMat.emissiveIntensity += ((st.braking ? 3.2 : 1.4) - vis.tailMat.emissiveIntensity) * lerpK;
    vis.headMat.emissiveIntensity = st.boosting ? 3.2 : 2.6;
    vis.stripMat.emissiveIntensity += ((st.boosting ? 3.4 : 2.2) - vis.stripMat.emissiveIntensity) * lerpK;
    vis.glowMat.opacity += ((st.boosting ? 0.85 : 0.55) - vis.glowMat.opacity) * lerpK;
    vis.glowLight.intensity = st.boosting ? 10 : 6;
    // keep the underglow flat on the ground even when the car pitches/rolls or jumps
    const h = Math.max(0.05, chassisBody.position.y - 0.03);
    vis.underglow.position.set(0, -h + 0.03, 0);
    vis.underglow.visible = h < 2.5 && chassisBody.quaternion.vmult(UP_LOCAL).y > 0.5;
  }

  function reset() {
    ctl.reset();
    prevVel.set(0, 0, 0);
    ant.x = ant.z = ant.vx = ant.vz = 0;
    sync();
  }

  sync();

  return {
    chassisBody,
    vehicle,
    mesh: vis.root,
    state: ctl.state,
    update,
    sync,
    reset,
    get speed() { return ctl.speed; },
  };
}
