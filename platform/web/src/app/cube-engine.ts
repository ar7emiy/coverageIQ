// ============================================================================
// The 3x3x3 cube logo (splash + loader) — ported from the POC's
// createCubeEngine(). Differences:
//   * three.js and GSAP are bundled (npm), not loaded from a CDN, so the app
//     has no external runtime dependency (POC limitation: "THREE is not
//     defined" made the Enter button dead when cdnjs was blocked).
//   * If WebGL is unavailable the engine degrades to a no-op whose
//     animations resolve immediately — the app still works.
//   * dispose() stops the render loop.
// ============================================================================
import * as THREE from 'three';
import { gsap } from 'gsap';

export interface CubeEngine {
  setStaticAssembled(): void;
  shrinkAway(duration: number): Promise<void>;
  playForward(): Promise<void>;
  playReverseCompressed(dataPromise: Promise<unknown>): Promise<void>;
  dispose(): void;
}

const noopEngine: CubeEngine = {
  setStaticAssembled() {},
  shrinkAway: async () => {},
  playForward: async () => {},
  playReverseCompressed: async p => {
    await p.catch(() => undefined);
  },
  dispose() {},
};

export function createCubeEngine(canvas: HTMLCanvasElement): CubeEngine {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    return noopEngine;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  // Match the POC's three.js r128 look: no color management, linear output,
  // and (below) light intensities scaled by π for the physical lighting model.
  THREE.ColorManagement.enabled = false;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.z = 15;
  scene.add(new THREE.AmbientLight(0xffffff, 0.85 * Math.PI));
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.1 * Math.PI);
  dirLight.position.set(5, 10, 7);
  scene.add(dirLight);

  const REST_ROTATION = { x: 0.22, y: 0.5, z: 0 };
  const logoGroup = new THREE.Group();
  logoGroup.rotation.set(REST_ROTATION.x, REST_ROTATION.y, REST_ROTATION.z);
  logoGroup.scale.set(0.001, 0.001, 0.001);
  scene.add(logoGroup);

  const NAVY = 0x00263e, LIGHT_BLUE = 0xa4c8e1, GREEN_A = 0x70c113, GREEN_B = 0xa3e14b;
  const clusterCoords = [[1, 0, 0], [1, 0, 1], [1, 1, 0], [1, 1, 1]];
  const accentCoords: Record<string, number> = { '-1,1,1': GREEN_A, '0,-1,-1': GREEN_B };
  const isCluster = (x: number, y: number, z: number) => clusterCoords.some(c => c[0] === x && c[1] === y && c[2] === z);
  const pickDominant = () => (Math.random() < 0.55 ? NAVY : LIGHT_BLUE);

  const cubes: THREE.Mesh[] = [];
  const cubeSize = 0.8, gap = 0.2;
  const geometry = new THREE.BoxGeometry(cubeSize, cubeSize, cubeSize);
  const wireGeo = new THREE.EdgesGeometry(geometry);
  const wireMat = new THREE.LineBasicMaterial({ color: 0xd4af37 });
  for (let x = -1; x <= 1; x++) {
    for (let y = -1; y <= 1; y++) {
      for (let z = -1; z <= 1; z++) {
        const key = `${x},${y},${z}`;
        const color = isCluster(x, y, z) ? LIGHT_BLUE : accentCoords[key] ?? pickDominant();
        const cube = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.1 }));
        cube.add(new THREE.LineSegments(wireGeo, wireMat));
        cube.userData['home'] = new THREE.Vector3(x * (cubeSize + gap), y * (cubeSize + gap), z * (cubeSize + gap));
        cube.userData['gridCoord'] = [x, y, z];
        cube.position.copy(cube.userData['home']);
        cube.scale.set(0.001, 0.001, 0.001);
        logoGroup.add(cube);
        cubes.push(cube);
      }
    }
  }
  const outlineCube = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2.8, 2.8, 2.8)), new THREE.LineBasicMaterial({ color: 0xd4af37 }));
  outlineCube.scale.set(0.001, 0.001, 0.001);
  logoGroup.add(outlineCube);

  const home = (c: THREE.Object3D) => c.userData['home'] as THREE.Vector3;

  let lastW = 0, lastH = 0;
  const resize = () => {
    const rect = canvas.parentElement?.getBoundingClientRect();
    if (!rect || rect.width < 2 || rect.height < 2 || (rect.width === lastW && rect.height === lastH)) return;
    lastW = rect.width;
    lastH = rect.height;
    renderer.setSize(rect.width, rect.height, false);
    camera.aspect = rect.width / rect.height;
    camera.updateProjectionMatrix();
  };
  resize();
  window.addEventListener('resize', resize);

  let running = true;
  const loop = () => {
    if (!running) return;
    requestAnimationFrame(loop);
    resize();
    renderer.render(scene, camera);
  };
  loop();

  const explodeTarget = (cube: THREE.Object3D) => {
    const h = home(cube);
    const len = Math.hypot(h.x, h.y, h.z);
    const dist = 8 + Math.random() * 2.5;
    if (len < 0.001) return { x: 0, y: 0, z: dist };
    return { x: h.x + (h.x / len) * dist, y: h.y + (h.y / len) * dist, z: h.z + (h.z / len) * dist };
  };

  const timeline = (build: (tl: gsap.core.Timeline) => void) =>
    new Promise<void>(resolve => {
      const tl = gsap.timeline({ onComplete: () => resolve() });
      build(tl);
    });

  let idleActive = false;
  const startIdleLoop = () => {
    idleActive = true;
    const idleStart = performance.now();
    const tick = () => {
      if (!idleActive) return;
      const t = (performance.now() - idleStart) / 1000;
      logoGroup.rotation.y = REST_ROTATION.y + t * 0.35;
      for (const c of cubes) {
        const [gx, gy, gz] = c.userData['gridCoord'] as number[];
        const wave = 1 + Math.sin(t * 2.2 + (gx + gy + gz) * 0.9) * 0.07;
        c.scale.set(wave, wave, wave);
      }
      requestAnimationFrame(tick);
    };
    tick();
  };
  const stopIdleLoop = () => {
    idleActive = false;
    cubes.forEach(c => c.scale.set(1, 1, 1));
    gsap.set(logoGroup.rotation, REST_ROTATION);
  };

  return {
    setStaticAssembled() {
      gsap.set(logoGroup.rotation, REST_ROTATION);
      gsap.set(logoGroup.scale, { x: 1, y: 1, z: 1 });
      gsap.set(outlineCube.scale, { x: 0.001, y: 0.001, z: 0.001 });
      for (const c of cubes) {
        gsap.set(c.position, { x: home(c).x, y: home(c).y, z: home(c).z });
        gsap.set(c.scale, { x: 1, y: 1, z: 1 });
      }
    },

    shrinkAway(duration) {
      return new Promise(resolve => {
        gsap.to(logoGroup.scale, { x: 0.001, y: 0.001, z: 0.001, duration, ease: 'power2.in', onComplete: () => resolve() });
      });
    },

    // One-time boot sequence (populate, spin, explode) — ~2 s.
    playForward() {
      gsap.set(logoGroup.rotation, REST_ROTATION);
      gsap.set(logoGroup.scale, { x: 0.001, y: 0.001, z: 0.001 });
      gsap.set(outlineCube.scale, { x: 0.001, y: 0.001, z: 0.001 });
      for (const c of cubes) {
        gsap.set(c.position, { x: home(c).x, y: home(c).y, z: home(c).z });
        gsap.set(c.scale, { x: 0.001, y: 0.001, z: 0.001 });
      }
      return timeline(tl => {
        tl.to(logoGroup.scale, { x: 1, y: 1, z: 1, duration: 0.01 }, 0);
        tl.fromTo(outlineCube.scale, { x: 0.001, y: 0.001, z: 0.001 }, { x: 1, y: 1, z: 1, duration: 0.25, ease: 'power2.out' }, 0);
        tl.addLabel('populate', 0.15);
        cubes.slice().sort(() => Math.random() - 0.5).forEach((cube, i) => {
          tl.to(cube.scale, { x: 1, y: 1, z: 1, duration: 0.18, ease: 'back.out(2.2)' }, `populate+=${i * 0.006}`);
        });
        tl.addLabel('settle', 'populate+=0.25');
        tl.to(outlineCube.scale, { x: 0.001, y: 0.001, z: 0.001, duration: 0.18, ease: 'power2.in' }, 'settle');
        tl.to(logoGroup.rotation, { y: `+=${Math.PI * 2}`, duration: 0.5, ease: 'power2.out' }, 'settle+=0.05');
        tl.addLabel('hold', 'settle+=0.55');
        tl.addLabel('disassemble', 'hold+=0.25');
        for (const cube of cubes) {
          const t = explodeTarget(cube);
          tl.to(cube.position, { ...t, duration: 0.7, ease: 'power2.in' }, 'disassemble');
        }
      });
    },

    // Loader: converge -> (idle wave while data is pending) -> dissolve.
    async playReverseCompressed(dataPromise) {
      const CONVERGE = 0.9, HOLD = 0.25, DISSOLVE = 1.0;
      gsap.set(logoGroup.rotation, REST_ROTATION);
      gsap.set(logoGroup.scale, { x: 1, y: 1, z: 1 });
      gsap.set(outlineCube.scale, { x: 0.001, y: 0.001, z: 0.001 });
      for (const cube of cubes) {
        gsap.set(cube.position, explodeTarget(cube));
        gsap.set(cube.scale, { x: 1, y: 1, z: 1 });
      }
      await timeline(tl => {
        for (const cube of cubes) tl.to(cube.position, { x: home(cube).x, y: home(cube).y, z: home(cube).z, duration: CONVERGE, ease: 'power2.out' }, 0);
      });
      let ready = false;
      const settled = dataPromise.then(() => (ready = true), () => (ready = true));
      await new Promise(r => setTimeout(r, HOLD * 1000));
      if (!ready) {
        startIdleLoop();
        await settled;
        stopIdleLoop();
      }
      await timeline(tl => {
        for (const cube of cubes) tl.to(cube.scale, { x: 0.001, y: 0.001, z: 0.001, duration: DISSOLVE, ease: 'power2.in' }, 0);
      });
    },

    dispose() {
      running = false;
      idleActive = false;
      window.removeEventListener('resize', resize);
      renderer.dispose();
    },
  };
}
