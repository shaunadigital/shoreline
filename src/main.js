import './style.css';
import * as THREE from 'three';
import { trimShadows, warmUp } from './perf.js'; // first, so its faster matrix update covers every object
import RAPIER from './rapier.js';
import { buildTerrain, buildWater, heightAt, updateCaustics, updateWaterLight, addWaterGlow } from './terrain.js';
import { updatePuddles } from './puddles.js';
import { Fireflies } from './fireflies.js';
import { Skids } from './skids.js';
import { Atmosphere } from './atmosphere.js';
import { StringLights } from './lights.js';
import { CarFx } from './carfx.js';
import { Garage } from './garage.js';
import { Wildlife } from './wildlife.js';
import { Dirt } from './dirt.js';
import { TreeAssist, TreeBumps } from './assist.js';
import { Vehicle, loadVehicleModel, updateCarLamps, CAR_LAMPS } from './vehicle.js';
import { World } from './world.js';
import { Bowling, ShellHunt } from './games.js';
import { loadGLB } from './models.js';
import { Extras } from './extras.js';
import { Effects } from './fx.js';
import { Circuit } from './track.js';
import { Flora } from './flora.js';
import { buildPaths, buildBridges } from './paths.js';
import { TRACK, PATHS, BRIDGES } from './plan.js';
import { Litter } from './litter.js';
import { Drift, GroundConfetti } from './drift.js';
import { Weather } from './weather.js';
import { Surf } from './surf.js';
import { Secrets } from './secrets.js';
import { DayCycle } from './daycycle.js';
import { sound } from './audio.js';
import { Opening, patchScene, DARK } from './reveal.js';
import { landSD, trackDist, pathDist, TRACK_W, CURB_W, PATH_W } from './plan.js';
import { Post } from './post.js';
import { Grass } from './grass.js';
import { applyShading, setSeeThrough, SHADE } from './shading.js';
import { SPAWN, LANDING_GRASS, BOWLING, WELCOME_SIGN, SHELL_SIGN, ZONE_SIGNS, VILLAGE_TORCHES, LANDING_TORCHES } from './layout.js';

// ---------- UI helpers ----------
const $ = (s) => document.querySelector(s);
const ui = {
  setStat(key, value, sub) {
    // Sounds for counts that go up: a coin, or pins knocked over
    const prev = ui.prevStats?.[key];
    (ui.prevStats ||= {})[key] = value;
    if (prev !== undefined && prev !== value) {
      const n = parseInt(value, 10), p = parseInt(prev, 10);
      if (key === 'treasure' && n > p) sound.play('coin');
      if (key === 'bowling' && n > p) sound.play('pins', { amount: (n - p) / 10 });
    }
    let el = $(`[data-stat="${key}"]`);
    if (!el) {
      const label = { treasure: '🪙 Treasure', goals: '⚽ Soccer', golf: '⛳ Golf', race: '🏁 Race', secrets: '🔍 Secrets' }[key] || key;
      el = document.createElement('div');
      el.className = 'stat'; el.dataset.stat = key;
      el.innerHTML = `<b>${label}</b><span class="v"></span><span class="s"></span>`;
      $('.stats').appendChild(el);
    }
    el.querySelector('.v').textContent = value;
    el.querySelector('.s').textContent = sub;
  },
  race(text) {
    const el = $('#race');
    el.textContent = text || '';
    el.classList.toggle('show', !!text);
  },
  toast(title, body, ms = 2800) {
    sound.onToast(title);
    const t = $('#toast');
    t.querySelector('strong').textContent = title;
    t.querySelector('span').textContent = body;
    t.classList.remove('show');
    void t.offsetWidth;
    t.classList.add('show');
    clearTimeout(ui._t);
    ui._t = setTimeout(() => t.classList.remove('show'), ms);
  },
};

// Shared between the loader and the game
const game = { ready: false, started: false, begin: () => {} };

async function start() {
  // Loading progress: the models count for most of it, then the build steps
  let loaded = 0;
  const TOTAL = 39;
  const counted = (p) => p.then((v) => { loaded++; setProgress(0.05 + 0.75 * (loaded / TOTAL)); return v; });
  // Start every model download at once, while the physics engine and fonts load (they used to come in three waves)
  const extraNames = {
    lighthouse: 'lighthouse', pier: 'pier', beachSet: 'beach-set', surfRack: 'surf-rack', fruitCart: 'fruit-cart', dynamite: 'dynamite-crate', coconuts: 'coconut-bombs', fireworks: 'firework-barrel', chest: 'treasure-chest', goal: 'soccer-goal', golf: 'golf-hole', arch: 'race-arch', coin: 'gold-doubloon',
    poinciana: 'tree-poinciana', jacaranda: 'tree-jacaranda', plumeria: 'tree-plumeria', goldenShower: 'tree-golden-shower', hibiscus: 'bush-hibiscus', monstera: 'bush-monstera',
    crab: 'beach-crab', rooster: 'wild-rooster', seabird: 'flying-seabird', turtle: 'sea-turtle', dolphin: 'leaping-dolphin', butterfly: 'sunny-butterfly', // wildlife (2026-11-12)
  };
  const baseModelsP = Promise.all(['palm', 'tiki-pin', 'tiki-hut', 'sailboat', 'tiki-torch', 'shell-conch', 'shell-scallop', 'shell-cowrie', 'signpost', 'rock-1', 'rock-2', 'rock-3', 'rock-4'].map((n) => counted(loadGLB(`./models/${n}.glb`))));
  const carModelP = counted(loadVehicleModel('./models/offroader.glb'));
  const extraModelsP = Promise.all(Object.entries(extraNames).map(async ([k, f]) => [k, await counted(loadGLB(`./models/${f}.glb`))]));
  await RAPIER.init();
  try { await Promise.all([document.fonts.load('64px "Shrikhand"'), document.fonts.load('600 34px "DM Sans"')]); } catch { /* fallback fonts are fine */ }

  const renderer = new THREE.WebGLRenderer({ antialias: true, canvas: $('#scene') });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Colors are shaded by hand (see shading.js), so no tone mapping on top
  renderer.toneMapping = THREE.NoToneMapping;

  const scene = new THREE.Scene();
  const HORIZON = new THREE.Color('#ffd9b0');
  scene.fog = new THREE.Fog(HORIZON, 70, 190);

  // Sky dome: deep blue overhead into a warm golden horizon
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(400, 24, 12),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { top: { value: new THREE.Color('#3fa9f5') }, mid: { value: new THREE.Color('#9fd8ff') }, bottom: { value: HORIZON } },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform vec3 top; uniform vec3 mid; uniform vec3 bottom; varying vec3 vP;
        void main(){ float h = normalize(vP).y; vec3 c = mix(bottom, mid, smoothstep(-0.02, 0.18, h)); c = mix(c, top, smoothstep(0.18, 0.7, h)); gl_FragColor = vec4(c,1.0);
        #include <colorspace_fragment>
        }`,
    })
  );
  scene.add(sky);

  // Camera framing taken from the reference site, scaled to our car (2.85 long against its 3.25): a narrow
  // 25 degree lens, 41 degrees above the ground, looking in diagonally, pulling back as you speed up and further
  // on tall phone screens. The distance was set by matching the car's size on screen side by side with the
  // live reference (its car takes about 150 of 960 pixels): 27 units by default, wheel zoom from 13 to 40.
  const CAR_RATIO = 2.85 / 3.25;
  const CAM = { fov: 25, phi: Math.PI * 0.27, theta: Math.PI * 0.25, min: 15 * CAR_RATIO, max: 40, tallOffset: 9 * CAR_RATIO, idealRatio: 16 / 9, baseRatio: 0.5, speedAmplitude: -0.4, speedEdge: [5, 40] };
  const camera = new THREE.PerspectiveCamera(CAM.fov, window.innerWidth / window.innerHeight, 0.5, 900);

  scene.add(new THREE.HemisphereLight('#bfe6ff', '#f2c48a', 1.1));
  const sun = new THREE.DirectionalLight('#fff0d6', 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -30; sc.right = 30; sc.top = 30; sc.bottom = -30; sc.near = 1; sc.far = 140;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);
  const SUN_OFFSET = new THREE.Vector3(-30, 50, 25);

  // Physics
  const world = new RAPIER.World({ x: 0, y: -20, z: 0 });

  const [palmModel, pinModel, hutModel, boatModel, torchModel, conchModel, scallopModel, cowrieModel, signModel, ...rockModels] = await baseModelsP;
  setProgress(0.82);
  buildTerrain(scene, world);
  const water = buildWater(scene);
  const surf = new Surf(scene, water); // waves running up the beach
  buildPaths(scene);
  const island = new World(scene, world, { palm: palmModel, hut: hutModel, boat: boatModel, torch: torchModel, sign: signModel, rocks: rockModels.filter(Boolean) });
  const bowling = new Bowling(scene, world, island, ui, pinModel, BOWLING);
  island.sign('Welcome to Shoreline', WELCOME_SIGN[0], WELCOME_SIGN[1], 0.1, 'Follow the sand paths');
  island.sign('Shell Hunt', SHELL_SIGN[0], SHELL_SIGN[1], 0.25, 'Find all 8 by the water');
  for (const [text, x, z] of ZONE_SIGNS) island.sign(text, x, z, 0.1);
  for (const [x, z] of [...VILLAGE_TORCHES, ...LANDING_TORCHES]) island.torch(x, z);

  const spawn = new THREE.Vector3(SPAWN.x, heightAt(SPAWN.x, SPAWN.z), SPAWN.z);
  const carModel = await carModelP;
  const car = new Vehicle(scene, world, spawn, carModel);
  // Dirt on the car (dirt.js): it climbs from the bottom of the tires to the top of the car
  const dirt = new Dirt();
  {
    car.group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(car.pose).applyMatrix4(car.group.matrixWorld.clone().invert());
    const r = car.fit ? car.fit.radius : 0.5, attach = car.wheelPts[0][1];
    dirt.setRange(attach - 0.22 - r, box.max.y);
  }
  // Tree dodge (assist.js): bends the car's path round trunks it is about to hit
  const assist = new TreeAssist(island.trees, car.fit ? car.fit.halfWidth + 0.15 : 0.9);
  let boostFx = 0; // the boost speed blur, eased in and out
  const carScreen = new THREE.Vector3(), carScreenUV = new THREE.Vector2();
  car.reset(spawn, SPAWN.yaw);

  // Props and mini games in their zones
  const fx = new Effects(scene);
  fx.sound = (name, opts) => sound.play(name, opts);
  ui.celebrate = (pos) => fx.celebrate(pos || car.position, 4);
  const extraModels = Object.fromEntries(await extraModelsP);
  const extras = new Extras({ scene, world, island, ui, fx, car, models: extraModels });
  const circuit = new Circuit({ scene, world, island, ui, fx, car, arch: extraModels.arch });
  buildBridges(scene, island, extraModels.pier);
  const flora = new Flora(scene, world, island, extraModels);
  flora.onRustle = () => sound.play('rustle');
  // Each tree and bush gathers a grass patch round it
  const plants = [
    ...flora.groups.flatMap((g) => g.spots.map((sp) => [sp.x, sp.z, g.bush ? 1.4 : 2.6])),
    ...LANDING_GRASS, // hand-placed patches so the first view isn't a bare sand plaza
  ];
  setProgress(0.9);
  const grass = new Grass(scene, renderer, { small: Math.min(innerWidth, innerHeight) < 600, plants });
  new Litter(scene, flora.litterSpots, { small: Math.min(innerWidth, innerHeight) < 600 }); // fallen leaves and petals
  const drift = new Drift(scene, { small: Math.min(innerWidth, innerHeight) < 600 }); // loose ones round the car that move
  fx.groundConfetti = new GroundConfetti(scene); // landed confetti that the wind blows along
  const shells = new ShellHunt(scene, ui, 8, { conch: conchModel, scallop: scallopModel, cowrie: cowrieModel }, (x, z) => island.isOpen(x, z, 0.5));
  const secrets = new Secrets({ scene, world, island, ui, fx, sound, pinModel, scallopModel }); // hidden things to find
  const garage = new Garage({ car, secrets, ui }); // paint and stickers earned from secrets, a lap and a strike
  applyShading(scene);
  const dayCycle = new DayCycle({ scene, sky, water });
  dayCycle.build();
  const weather = new Weather(scene, sky, sound);
  const post = new Post(renderer, scene, camera);

  // ---------- Input ----------
  const keys = new Set();
  const touch = { left: false, right: false, gas: false, rev: false, jump: false, brake: false, boost: false };
  addEventListener('keydown', (e) => {
    keys.add(e.code);
    if (e.code === 'KeyR') car.rightUp();
    if (e.code === 'KeyM') { sound.toggleMute(); updateSoundButton(); }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ControlLeft'].includes(e.code)) e.preventDefault();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  const has = (...c) => c.some((k) => keys.has(k));
  const idle = { throttle: 0, steer: 0, brake: false, jump: false, boost: false };
  const readInput = () => (!game.started ? idle : {
    throttle: (has('KeyW', 'ArrowUp') || touch.gas || touch.boost ? 1 : 0) - (has('KeyS', 'ArrowDown') || touch.rev ? 1 : 0), // the touch boost button is gas plus boost, so one thumb can hold it
    steer: (has('KeyA', 'ArrowLeft') || touch.left ? 1 : 0) - (has('KeyD', 'ArrowRight') || touch.right ? 1 : 0),
    brake: has('KeyB', 'ControlLeft', 'ControlRight') || touch.brake,
    jump: has('Space') || touch.jump,
    boost: has('ShiftLeft', 'ShiftRight') || touch.boost,
  });
  // Any key (or a click or tap on the intro) starts the game once it has loaded
  addEventListener('keydown', (e) => { if (!game.started && game.ready && !e.metaKey && !e.ctrlKey) game.begin(); });
  document.querySelectorAll('[data-touch]').forEach((b) => {
    const k = b.dataset.touch;
    const on = (e) => { e.preventDefault(); touch[k] = true; b.classList.add('on'); };
    const off = (e) => { e.preventDefault(); touch[k] = false; b.classList.remove('on'); };
    b.addEventListener('pointerdown', on);
    b.addEventListener('pointerup', off);
    b.addEventListener('pointerleave', off);
    b.addEventListener('pointercancel', off);
  });
  $('#reset').addEventListener('click', () => car.rightUp());
  // Sound: the speaker buttons (start screen and HUD) mute and unmute in one click (and M); the sliders
  // set effects volume. Music is off (Shauna, 2026-11-04), so there is one volume. The start screen got
  // its own mute and volume the same day.
  const soundBtns = [...document.querySelectorAll('.sound-toggle')], volBtn = $('#volume'), panel = $('#sound-panel'), volSliders = [...document.querySelectorAll('.vol-sfx')];
  const updateSoundButton = () => {
    const quiet = sound.muted || sound.sfx === 0;
    for (const b of soundBtns) {
      b.textContent = quiet ? '🔇' : '🔊';
      b.title = quiet ? 'Unmute (M)' : 'Mute (M)';
      b.setAttribute('aria-label', quiet ? 'Unmute' : 'Mute');
      b.classList.toggle('on', quiet);
    }
    for (const el of volSliders) el.value = Math.round(sound.sfx * 100);
  };
  updateSoundButton();
  const helpBtn = $('#help'), helpPanel = $('#help-panel');
  const openPanel = (open) => { panel.hidden = !open; volBtn.setAttribute('aria-expanded', String(open)); };
  // "?" shows the controls once the start screen's key line is gone (UX review, 2026-10-30)
  const openHelp = (open) => { helpPanel.hidden = !open; helpBtn.setAttribute('aria-expanded', String(open)); };
  helpBtn.addEventListener('click', (e) => { e.stopPropagation(); openPanel(false); openHelp(helpPanel.hidden); helpBtn.blur(); });
  helpPanel.addEventListener('pointerdown', (e) => e.stopPropagation());
  addEventListener('pointerdown', () => openHelp(false));
  for (const b of soundBtns) b.addEventListener('click', () => {
    if (sound.muted || sound.sfx > 0) sound.toggleMute();
    else sound.setVolume({ sfx: 0.8, muted: false }); // slider was at zero: unmute to a normal level
    updateSoundButton(); b.blur();
  });
  volBtn.addEventListener('click', (e) => { e.stopPropagation(); openHelp(false); openPanel(panel.hidden); volBtn.blur(); });
  panel.addEventListener('pointerdown', (e) => e.stopPropagation());
  addEventListener('pointerdown', () => openPanel(false));
  for (const el of volSliders) {
    el.addEventListener('input', () => { sound.setVolume({ sfx: el.value / 100, muted: false }); updateSoundButton(); });
    el.addEventListener('change', () => el.blur());
  }

  let zoomBase = CAM.baseRatio, zoomSmoothed = CAM.baseRatio;
  const tallness = () => Math.max(1, CAM.idealRatio / (innerWidth / innerHeight)) - 1;
  const radiusMax = () => CAM.max + tallness() * CAM.tallOffset;
  // Drag on the scene to swing the camera around the car; it eases back after you let go
  let orbit = 0, orbitPitch = 0, dragging = null, sinceDrag = 99;
  const canvas = $('#scene');
  canvas.addEventListener('pointerdown', (e) => { dragging = { x: e.clientX, y: e.clientY, o: orbit, p: orbitPitch }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    orbit = dragging.o - (e.clientX - dragging.x) * 0.008;
    orbitPitch = THREE.MathUtils.clamp(dragging.p - (e.clientY - dragging.y) * 0.004, -0.6, 0.45);
    sinceDrag = 0;
  });
  const endDrag = () => { dragging = null; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  addEventListener('wheel', (e) => { zoomBase = THREE.MathUtils.clamp(zoomBase - Math.sign(e.deltaY) * 0.05, 0, 1); }, { passive: true });

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    grass.fit(grassRadius());
    post.resize();
  });

  // ---------- Loop ----------
  const camTarget = new THREE.Vector3().copy(spawn);
  const camOffset = (radius, pitch = 0, yaw = 0) => new THREE.Vector3().setFromSphericalCoords(radius, THREE.MathUtils.clamp(CAM.phi - pitch, 0.15, 1.4), CAM.theta + yaw);
  camera.position.copy(spawn).add(camOffset(THREE.MathUtils.lerp(CAM.min, radiusMax(), 1 - zoomSmoothed)));
  camera.lookAt(spawn);
  // The opening: only a lit circle around the car until the player starts, then the island spreads out
  const opening = new Opening(scene, spawn, 9.5, camOffset(1));
  patchScene(scene);
  setProgress(0.95);
  game.begin = () => {
    if (game.started) return;
    game.started = true;
    sound.start(); // browsers allow sound only after a click or key
    sound.play('reveal');
    opening.go();
    dayCycle.start();
    $('#intro').classList.add('gone');
    $('#hud').classList.add('show');
  };
  const clock = new THREE.Clock();
  const STEP = 1 / 60;
  let acc = 0;
  let upsideTimer = 0;
  let elapsed = 0;
  let dustTimer = 0;
  const debug = { holdCamera: false, stats: null };
  // ?debug in the address shows a performance panel (frame rate, CPU and GPU time per frame)
  if (new URLSearchParams(location.search).has('debug')) {
    import('stats-gl').then(({ default: Stats }) => {
      const stats = new Stats({ trackGPU: true, horizontal: false });
      stats.init(renderer);
      stats.dom.style.cssText += ';top:auto;bottom:90px;left:12px;z-index:50';
      document.body.appendChild(stats.dom);
      debug.stats = stats;
    });
  }
  // The grass patch covers what the camera sees: its centre is the middle of the patch of ground in view,
  // its size (set on resize) is what the view covers when fully zoomed out
  const ndc = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const groundHits = (cam) => ndc.map(([x, y]) => {
    const d = new THREE.Vector3(x, y, 0.5).unproject(cam).sub(cam.position).normalize();
    const t = d.y < -0.05 ? (0.8 - cam.position.y) / d.y : 80;
    return cam.position.clone().addScaledVector(d, Math.min(t, 80));
  });
  const grassCenter = () => groundHits(camera).reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(0.25);
  const grassRadius = () => {
    const cam = camera.clone();
    cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix();
    // The view at full speed from the default zoom (zooming out further than that shows the patch edge fading)
    cam.position.copy(camOffset(THREE.MathUtils.lerp(CAM.min, radiusMax(), 1 - (CAM.baseRatio + CAM.speedAmplitude))));
    cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    const hits = groundHits(cam), c = hits.reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(0.25);
    return Math.max(...hits.map((p) => Math.hypot(p.x - c.x, p.z - c.z)));
  };
  grass.fit(grassRadius());

  let wasInWater = false, wasGrounded = true, airTime = 0, lastSpeed = 0;
  // Session 9 looks: trees that shake when bumped, skid marks and tire tracks, fireflies, glowing water
  const bumps = new TreeBumps(island.trees, 1.45, (car.fit ? car.fit.halfWidth : 0.7) + 0.2);
  const skids = new Skids(scene);
  const fireflies = new Fireflies(scene, [...island.trees.map(([x, z]) => [x, z]), ...flora.bushClumps.map((b) => [b.x, b.z])]);
  let glowTimer = 0;
  // Session 10 looks and car extras: clouds, sun rays, blowing sand, heat shimmer (atmosphere.js), string
  // lights between the torches (lights.js), headlight pools, horn, drips, sand spray, exhaust flame (carfx.js)
  const atmosphere = new Atmosphere(scene, island.trees);
  const stringLights = new StringLights(scene, island.torchSpots);
  const carFx = new CarFx(scene, car, fx, sound);
  const wildlife = new Wildlife(scene, extraModels, { fx, sound, plants: [...island.trees.map(([x, z]) => [x, z]), ...flora.bushClumps.map((b) => [b.x, b.z])] });
  // Capture mode (`?capture`, 2026-11-12, for the trailer): no animation loop of its own; a script calls
  // __shoreline.captureFrame(seconds, input) to advance exactly one frame of that length with that input, so
  // a slow headless browser still records smooth 30 fps footage.
  const CAPTURE = new URLSearchParams(location.search).has('capture');
  let captureDt = 0, captureInput = null, captureDraw = true;
  const next = () => { if (!CAPTURE) requestAnimationFrame(frame); };
  function frame() {
    const dt = CAPTURE ? captureDt : Math.min(clock.getDelta(), 0.1) * (fx.slow > 0 ? 0.35 : 1); // slow motion right after a close blast
    elapsed += dt;
    acc += dt;
    const input = CAPTURE && captureInput ? { throttle: 0, steer: 0, brake: false, boost: false, jump: false, ...captureInput } : readInput();
    car.steerInput = input.steer;
    while (acc >= STEP) {
      car.update(STEP, input);
      assist.step(car, STEP);
      world.step();
      acc -= STEP;
    }
    car.sync();
    car.updatePose(dt);
    island.update(elapsed, dt);
    bowling.update(dt);
    shells.update(elapsed, car.position);
    extras.update(dt, elapsed);
    circuit.update(dt, elapsed);
    flora.update(elapsed, car.position);
    grass.update(dt, elapsed, grassCenter(), car.position, car.wheels, car.grounded);
    grass.uniforms.uBlast.value.copy(fx.blastAt);
    { const lv = car.body.linvel(), c = { x: car.position.x, z: car.position.z, vx: lv.x, vz: lv.z, speed: Math.hypot(lv.x, lv.z) }; drift.update(dt, c, fx.blastAt, elapsed); fx.groundConfetti.update(dt, c, fx.blastAt, elapsed); }
    dustTimer += dt;
    // What the wheels are on, and how much the car is sliding sideways (also used by the sound)
    const surface = trackDist(car.position.x, car.position.z) < TRACK_W / 2 + CURB_W ? 'road' : landSD(car.position.x, car.position.z) < 4.2 || pathDist(car.position.x, car.position.z) < PATH_W / 2 ? 'sand' : 'dirt';
    const slip = (() => { const lv = car.body.linvel(); const side = new THREE.Vector3(0, 0, 1).applyQuaternion(car.group.quaternion); return lv.x * side.x + lv.z * side.z; })();
    // Dust (2026-11-01): pale sand on sand, brown on dirt and grass, tire smoke on the road only when sliding;
    // the front wheels join in on hard turns and drifts
    const sliding = car.drifting || Math.abs(slip) > 2.5;
    const kick = surface === 'road' ? sliding : Math.abs(car.speed) > 7 || sliding;
    if (car.grounded && dustTimer > 0.06 && kick && Math.abs(car.speed) > 3) {
      dustTimer = 0;
      const color = surface === 'road' ? '#ece6e2' : surface === 'sand' ? '#efd9ab' : '#b98d64';
      const size = (car.drifting ? 1.4 : 1) * (surface === 'road' ? 1.3 : 1);
      for (const w of [car.wheels[2], car.wheels[3]]) fx.dust(w.position.clone().add(new THREE.Vector3(0, -0.25, 0)), size, color);
      if (sliding) for (const w of [car.wheels[0], car.wheels[1]]) fx.dust(w.position.clone().add(new THREE.Vector3(0, -0.25, 0)), size * 0.7, color);
    }
    // Pools: wheels in the water throw spray and the water drags the car back a little
    const inWater = car.grounded && heightAt(car.position.x, car.position.z) < -0.2;
    if (inWater) {
      const v = car.body.linvel(), drag = Math.exp(-dt * 0.9);
      car.body.setLinvel({ x: v.x * drag, y: v.y, z: v.z * drag }, true);
      if (Math.abs(car.speed) > 2 && dustTimer > 0.05) {
        dustTimer = 0;
        const amt = Math.min(1.6, Math.abs(car.speed) / 8);
        for (const w of car.wheels) fx.splash(w.position.clone().add(new THREE.Vector3(0, -0.2, 0)), amt);
      }
    }
    // Surf: spray while the car drives in a wave, and a burst when a wave runs into it
    const sw = surf.at(car.position.x, car.position.z, elapsed);
    if (sw && car.grounded && sw.d < sw.edge + 0.3) {
      const v = Math.abs(car.speed);
      if (v > 3 && dustTimer > 0.05) { dustTimer = 0; for (const w of car.wheels) fx.splash(w.position.clone().add(new THREE.Vector3(0, -0.2, 0)), Math.min(1.6, v / 7)); }
      const wave = Math.floor(elapsed / 7);
      if (sw.rising && sw.edge > sw.d - 0.2 && surf.lastHit !== wave) {
        surf.lastHit = wave;
        for (let k = 0; k < 3; k++) fx.splash(car.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2, 0, (Math.random() - 0.5) * 2)), 1.4);
        sound.play('splash', { amount: 0.6 });
        secrets.waveHit(Math.abs(car.speed), car.position.clone());
      }
    }
    // A tree the car bumps shakes, drops leaves and knocks (flora.js, world.js, drift.js)
    for (const hit of bumps.check(car, elapsed)) {
      const [tx, tz, , spot] = hit.tree;
      if (spot) {
        Object.assign(spot, { hitAt: elapsed, hitAmt: Math.min(1, 0.35 + hit.speed / 14), hitDir: hit.dir });
        if (spot.clumps) flora.hitTrees.push(spot);
      }
      drift.shower(tx, tz, heightAt(tx, tz) + 5.5, Math.round(10 + Math.min(30, hit.speed * 2)));
      sound.play('tree', { amount: Math.min(1.4, hit.speed / 9) });
    }
    // Skid marks on the road, tire tracks on sand and earth (skids.js)
    skids.update(elapsed, car, { surface, sliding, braking: !!input.brake || (input.throttle < 0 && car.speed > 6), inWater, radius: car.fit ? car.fit.radius : 0.4 });
    carFx.update(dt, { night: dayCycle.state.night, input, surface, inWater, boosting: !!input.boost && input.throttle > 0, sliding });
    // At night the water glows where the car drives through it (terrain.js)
    glowTimer -= dt;
    if (inWater && Math.abs(car.speed) > 1.5 && dayCycle.state.night > 0.4 && glowTimer <= 0) { glowTimer = 0.22; addWaterGlow(car.position.x, car.position.z, elapsed); }
    secrets.update(dt, car.position, Math.abs(car.speed));
    // Sound: the car and the island around it
    if (car.justJumped) sound.play('jump');
    if (inWater && !wasInWater && Math.abs(car.speed) > 3) sound.play('splash', { amount: Math.min(1.2, Math.abs(car.speed) / 10) });
    wasInWater = inWater;
    dirt.update(dt, {
      carMatrix: car.group.matrixWorld, surface, speed: car.speed, grounded: car.grounded, drifting: car.drifting, inWater,
      landed: car.grounded && !wasGrounded && airTime > 0.35, rain: weather.rain,
    });
    if (car.grounded && !wasGrounded && airTime > 0.35) sound.play('land', { amount: Math.min(1.3, airTime) });
    airTime = car.grounded ? 0 : airTime + dt;
    wasGrounded = car.grounded;
    const dv = lastSpeed - Math.abs(car.speed);
    if (dv > 4 * Math.max(dt * 60, 1) && car.grounded) { // a sudden stop: hit something; a tree trunk close by gets the wooden knock
      const onTree = island.trees.some(([x, z, r]) => Math.hypot(x - car.position.x, z - car.position.z) < r + 2.4);
      if (!onTree) sound.play('hit', { amount: Math.min(1.4, dv / 8) }); // trees knock through the bump check above
    }
    lastSpeed = Math.abs(car.speed);
    sound.update(dt, {
      speed: car.speed, throttle: Math.abs(input.throttle), boost: input.boost && input.throttle > 0, grounded: car.grounded, drifting: car.drifting, inWater,
      coast: landSD(car.position.x, car.position.z), night: dayCycle.state.night, x: car.position.x, z: car.position.z,
      surface, slip,
      torch: Math.min(99, ...[...VILLAGE_TORCHES, ...LANDING_TORCHES].map(([x, z]) => Math.hypot(x - car.position.x, z - car.position.z))),
    });
    if (car.justJumped) { car.justJumped = false; fx.dust(car.position.clone().add(new THREE.Vector3(0, -0.6, 0)), 2); }
    fx.update(dt);
    water.material.uniforms.uTime.value = elapsed;
    updateCaustics(elapsed, SHADE.uLightColor.value, dayCycle.state.night, weather.rain);
    updateWaterLight(elapsed, SUN_OFFSET, SHADE.uLightColor.value, dayCycle.state.night, weather.rain);
    updatePuddles(elapsed, weather.wet, weather.rain, sky.material.uniforms.mid.value);
    fireflies.update(dt, elapsed, car.position, dayCycle.state.night, weather.rain);
    atmosphere.update(dt, elapsed, { carPos: car.position, sunOffset: SUN_OFFSET, night: dayCycle.state.night, golden: dayCycle.state.golden, rain: weather.rain, wet: weather.wet });
    stringLights.update(elapsed, dayCycle.state.night);
    wildlife.update(dt, elapsed, { car, night: dayCycle.state.night, rain: weather.rain, honkedAt: carFx.honkedAt });

    // Safety nets: fell in the sea, or stuck on the roof
    if (car.position.y < -1.3) {
      car.reset(spawn, SPAWN.yaw);
      ui.toast('Splash!', 'Towed back to the landing.', 1800);
    }
    upsideTimer = car.isUpsideDown() ? upsideTimer + dt : 0;
    if (upsideTimer > 6) { car.rightUp(); upsideTimer = 0; } // last resort; the car normally rights itself within a second or two

    // Camera follows with a little look-ahead (automated checks can hold it still)
    dayCycle.update(dt, camera);
    weather.update(dt, camera, car.position, dayCycle.state.night);
    opening.setTint(dayCycle.state.reveal, dayCycle.state.night);
    const darkness = opening.update(dt, elapsed);
    if (darkness > 0) { // the dark sea around the lit circle
      for (const k of ['top', 'mid', 'bottom']) sky.material.uniforms[k].value.lerp(DARK, darkness);
      scene.fog.color.lerp(DARK, darkness);
    }
    updateCarLamps(dayCycle.state.night);
    if (debug.holdCamera) { if (captureDraw) post.render(scene, camera, dayCycle.state.night); debug.stats?.update(); next(); return; }
    const v = car.body.linvel();
    const lead = new THREE.Vector3(v.x, 0, v.z).multiplyScalar(0.25);
    camTarget.lerp(new THREE.Vector3().copy(car.position).add(lead), 1 - Math.exp(-dt * 8)); // tighter follow for the narrow lens
    sinceDrag += dt;
    if (!dragging && sinceDrag > 2.5) { orbit *= Math.exp(-dt * 1.5); orbitPitch *= Math.exp(-dt * 1.5); }
    const sp = THREE.MathUtils.smoothstep(Math.abs(car.speed), CAM.speedEdge[0], CAM.speedEdge[1]);
    zoomSmoothed = THREE.MathUtils.lerp(zoomSmoothed, zoomBase + CAM.speedAmplitude * sp, Math.min(1, dt * 10));
    const radius = THREE.MathUtils.lerp(CAM.min, radiusMax(), 1 - zoomSmoothed);
    const want = camTarget.clone().add(camOffset(radius, orbitPitch, orbit));
    camera.position.lerp(want, 1 - Math.exp(-dt * 5));
    camera.lookAt(camTarget);
    if (fx.shake > 0) { // camera kick from explosions
      const k = fx.shake * fx.shake * 0.35;
      camera.position.add(new THREE.Vector3((Math.random() - 0.5) * k, (Math.random() - 0.5) * k, (Math.random() - 0.5) * k));
      camera.rotateZ((Math.random() - 0.5) * k * 0.12);
    }
    sun.position.copy(camTarget).add(SUN_OFFSET);
    sun.target.position.copy(camTarget);

    setSeeThrough(car.position, camera, renderer);
    $('#speed').textContent = Math.round(Math.abs(car.speed) * 3.6);
    // Boost speed blur (post.js): eases in with the boost, stronger the faster the car goes
    const boosting = input.boost && input.throttle > 0 ? THREE.MathUtils.smoothstep(Math.abs(car.speed), 6, 24) : 0;
    boostFx += (boosting - boostFx) * Math.min(1, dt * (boosting > boostFx ? 4 : 2.5));
    carScreen.copy(car.position).project(camera);
    carScreenUV.set(carScreen.x * 0.5 + 0.5, carScreen.y * 0.5 + 0.5);
    post.setSpeed(boostFx, carScreenUV, elapsed);
    if (captureDraw) post.render(scene, camera, dayCycle.state.night);
    debug.stats?.update();
    next();
  }
  // Speed (perf.js, 2026-12-10): no shadows from tiny parts, and every shader built before Play
  trimShadows(scene);
  await warmUp({ renderer, scene, camera, fx, target: post.composer?.readBuffer ?? null });
  setProgress(1);
  if (CAPTURE) captureDt = 1 / 30;
  frame();
  const captureFrame = (seconds, input, draw = true) => { captureDt = seconds; captureInput = input; captureDraw = draw; frame(); captureDraw = true; }; // draw false: advance without drawing (warm-ups)
  // Debug hook: run the simulation synchronously (used for automated checks)
  const simulate = (seconds, input) => {
    for (let i = 0; i < seconds / STEP; i++) {
      car.steerInput = input?.steer || 0;
      car.update(STEP, { throttle: 0, steer: 0, brake: false, boost: false, ...input });
      assist.step(car, STEP);
      world.step();
      car.sync();
      bowling.update(STEP);
      elapsed += STEP;
      shells.update(elapsed, car.position);
      extras.update(STEP, elapsed);
      circuit.update(STEP, elapsed);
      fx.update(STEP);
    }
  };
  window.__shoreline = { RAPIER, car, world, camera, simulate, island, shells, extras, circuit, flora, bowling, grass, renderer, scene, spawn, debug, plan: { TRACK, PATHS, BRIDGES }, ui, sound, fx, drift, weather, surf, secrets, carLamps: CAR_LAMPS, dayCycle, SHADE, dirt, post, assist, skids, fireflies, bumps, water, atmosphere, stringLights, carFx, garage, wildlife, captureFrame, setZoom: (z) => { zoomBase = z; } };
}

// Loading screen: a ring that fills as the island loads
function setProgress(p) {
  const ring = $('#load-ring'), pct = $('#load-pct');
  if (ring) ring.style.strokeDashoffset = String(326.7 * (1 - Math.min(1, p)));
  if (pct) pct.textContent = `${Math.round(Math.min(1, p) * 100)}%`;
}

$('#intro').addEventListener('pointerdown', (e) => { if (game.ready && !e.target.closest('a, .intro-sound')) game.begin(); });

start().then(() => {
  game.ready = true;
  $('#intro').classList.remove('loading');
  $('#intro').classList.add('ready');
  $('#play').disabled = false;
}).catch((err) => {
  console.error(err);
  $('#load-pct').textContent = 'Could not load. Try refreshing.';
});
