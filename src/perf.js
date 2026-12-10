import * as THREE from 'three';

// Speed helpers (2026-12-10, session 11).
//
// 1. Matrices: three.js rebuilds every object's position matrix every frame, moving or not. The island has
//    about 1,900 objects and most never move, so updateMatrix now remembers the position, rotation and scale
//    it last built from and skips the work when none of them changed. Anything that moves still updates the
//    same frame, so nothing needs marking by hand.
// 2. Shadows: tiny parts (crab eyes, legs, butterfly wings, small trims) each cost a draw in the shadow pass
//    but their shadows are too small to see from the game camera. trimShadows turns those off.
// 3. Warm-up: the first explosion, confetti, rain shower or nightfall used to build new shaders on the spot,
//    which stalls a frame. warmUp builds them all behind the loading screen.

// ---------- 1. Skip unchanged matrices ----------
const composeMatrix = THREE.Object3D.prototype.updateMatrix;
THREE.Object3D.prototype.updateMatrix = function updateMatrix() {
  const p = this.position, q = this.quaternion, s = this.scale;
  let c = this._trs;
  if (c && c[0] === p.x && c[1] === p.y && c[2] === p.z && c[3] === q.x && c[4] === q.y && c[5] === q.z && c[6] === q.w
    && c[7] === s.x && c[8] === s.y && c[9] === s.z) return;
  if (!c) c = this._trs = new Float64Array(10);
  c[0] = p.x; c[1] = p.y; c[2] = p.z; c[3] = q.x; c[4] = q.y; c[5] = q.z; c[6] = q.w; c[7] = s.x; c[8] = s.y; c[9] = s.z;
  composeMatrix.call(this);
};

// ---------- 2. No shadows from tiny parts ----------
const MIN_SHADOW_RADIUS = 0.3; // world units; the car is about 2.85 long
export function trimShadows(scene) {
  scene.updateMatrixWorld(true);
  const s = new THREE.Vector3();
  let off = 0;
  scene.traverse((o) => {
    if (!o.isMesh || !o.castShadow || o.isInstancedMesh || o.userData.keepShadow) return;
    if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
    o.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), s);
    if (o.geometry.boundingSphere.radius * Math.max(s.x, s.y, s.z) < MIN_SHADOW_RADIUS) { o.castShadow = false; off++; }
  });
  return off;
}

// ---------- 3. Build shaders behind the loading screen ----------
// Shows every hidden object for one compile (night glows, rain, beams and the rest only appear later), then
// plays each effect once out of sight and clears it away.
// target: the buffer the game really draws into (the finishing passes' buffer), because three.js builds a
// different shader for a buffer than for the screen.
export async function warmUp({ renderer, scene, camera, fx, target = null }) {
  const prevTarget = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  const hidden = [];
  scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
  try { await renderer.compileAsync(scene, camera); } catch { renderer.compile(scene, camera); }
  for (const o of hidden) o.visible = false;

  // Effects make their materials when they happen; set some off where the camera can see them, step them
  // through their life (fireworks burst partway), compile as they go, then remove every trace
  // The effects' objects are taken out of the scene but their materials are kept (warmKeep), not disposed:
  // three.js deletes a shader once no material uses it, which would undo the warm-up.
  const { sound, groundConfetti } = fx;
  fx.sound = null;
  fx.groundConfetti = null; // confetti that lands would stay on the ground
  const before = new Set(scene.children);
  const disposeMaterial = THREE.Material.prototype.dispose;
  THREE.Material.prototype.dispose = function keep() { warmKeep.push(this); }; // effects that end mid warm-up
  const at = camera.position.clone().add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(20));
  fx.boom(at.clone(), 1);
  fx.confetti(at.clone(), 20);
  fx.firework(at.clone(), 6);
  fx.dust(at.clone());
  fx.splash(at.clone());
  for (let i = 0; i < 12; i++) {
    fx.update(0.25);
    renderer.compile(scene, camera);
  }
  for (const o of [...scene.children]) {
    if (before.has(o)) continue;
    o.traverse((m) => { if (m.material) warmKeep.push(m.material); });
    scene.remove(o);
  }
  THREE.Material.prototype.dispose = disposeMaterial;
  fx.items = [];
  fx.shake = 0; fx.slow = 0; fx.blastAt.set(0, 0, 0, 0);
  Object.assign(fx, { sound, groundConfetti });
  renderer.setRenderTarget(prevTarget);
}
const warmKeep = [];
