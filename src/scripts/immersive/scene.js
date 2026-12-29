import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { compactLayoutQuery, logoPaths } from './scene-config.js';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

function plate(size, depth, material) {
  const r = size * .23, half = size / 2, shape = new THREE.Shape();
  shape.moveTo(-half + r, -half);
  shape.lineTo(half - r, -half);
  shape.quadraticCurveTo(half, -half, half, -half + r);
  shape.lineTo(half, half - r);
  shape.quadraticCurveTo(half, half, half - r, half);
  shape.lineTo(-half + r, half);
  shape.quadraticCurveTo(-half, half, -half, half - r);
  shape.lineTo(-half, -half + r);
  shape.quadraticCurveTo(-half, -half, -half + r, -half);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelSize: .018, bevelThickness: .018,
    bevelSegments: 3, curveSegments: 16,
  });
  geometry.translate(0, 0, -depth / 2);
  return new THREE.Mesh(geometry, material);
}

function glow(color, size) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, color);
  gradient.addColorStop(.24, color + '88');
  gradient.addColorStop(1, color + '00');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({
    map, transparent: true, opacity: .5, depthWrite: false,
    blending: THREE.AdditiveBlending, toneMapped: false,
  }));
}

export function createPillScene({ onChapter, onMotionChange, onPartsChange }) {
  const stage = document.querySelector('.visual-stage');
  const experience = document.querySelector('.experience');
  const host = document.querySelector('#scene');
  const pins = [...document.querySelectorAll('.module-pin')];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const fallback = document.querySelector('.scene-fallback');
  const handsImage = fallback.querySelector('img').getAttribute('src');
  const controls = ['#toggle-parts', '#toggle-motion', '#explore-parts'].map(s => document.querySelector(s));
  let paused = reduced.matches, contextLost = false, assetFailed = false;
  let visible = true, frameId = 0, lastTime = 0, clock = 0;
  let width = 1, height = 1, compact = false, progress = 0;
  let manual = null, expansion = 0, lastExpanded = null, lastChapter = -1, selected = -1;

  function setFallback(active) {
    fallback.hidden = !active;
    host.hidden = active;
    document.documentElement.classList.toggle('no-webgl', active);
    controls.forEach(button => { button.disabled = active; });
    if (active) onMotionChange(true);
  }
  function updateChapter() {
    const chapter = progress < .24 ? 0 : progress < .69 ? 1 : 2;
    if (chapter !== lastChapter) { lastChapter = chapter; onChapter(chapter); }
  }
  function updateProgress() {
    const rect = experience.getBoundingClientRect();
    progress = clamp(-rect.top / Math.max(1, experience.offsetHeight - innerHeight));
    updateChapter();
    schedule();
  }
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  } catch {
    setFallback(true);
    updateProgress();
    addEventListener('scroll', updateProgress, { passive: true });
    return { isPaused: () => true, setPalette() {}, toggleMotion: () => true, toggleParts: () => false, focusModule() {} };
  }
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.setClearColor(0, 0);
  host.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, .1, 60);
  camera.position.z = 11.3;
  let environment;
  function refreshEnvironment() {
    environment?.dispose();
    const room = new RoomEnvironment(), generator = new THREE.PMREMGenerator(renderer);
    environment = generator.fromScene(room, .04);
    scene.environment = environment.texture;
    room.dispose();
    generator.dispose();
  }
  refreshEnvironment();
  scene.add(new THREE.HemisphereLight('#abcfff', '#080a15', .8));
  const key = new THREE.DirectionalLight('#e5eeff', 2.5);
  key.position.set(-3, 5, 6);
  scene.add(key);
  const rim = new THREE.DirectionalLight('#547dff', 2.1);
  rim.position.set(4, 2, -2);
  scene.add(rim);

  const assembly = new THREE.Group();
  scene.add(assembly);
  const pointer = { x: 0, y: 0 };
  const hands = new THREE.Group();
  assembly.add(hands);
  const handsTexture = new THREE.TextureLoader().load(handsImage, () => { if (!contextLost) { setFallback(false); onMotionChange(paused); } schedule(); }, undefined, () => {
    assetFailed = true;
    fallback.querySelector('img').hidden = true;
    setFallback(true);
    if (frameId) cancelAnimationFrame(frameId);
    frameId = 0;
  });
  handsTexture.colorSpace = THREE.SRGBColorSpace;
  const photo = new THREE.Mesh(new THREE.PlaneGeometry(5.65, 2.825), new THREE.MeshBasicMaterial({
    map: handsTexture, transparent: true, depthWrite: false, toneMapped: false,
  }));
  photo.position.set(0, -.62, .05);
  photo.renderOrder = 1;
  hands.add(photo);

  const chrome = new THREE.MeshPhysicalMaterial({ color: '#596c98', metalness: 1, roughness: .23, clearcoat: 1 });
  const obsidian = new THREE.MeshPhysicalMaterial({ color: '#050917', metalness: .25, roughness: .28, clearcoat: .5, envMapIntensity: .3 });
  const blue = new THREE.MeshPhysicalMaterial({ color: '#3567ff', metalness: .15, roughness: .26, clearcoat: .45, envMapIntensity: .22, emissive: '#193d9d', emissiveIntensity: .28 });
  const cyan = new THREE.MeshPhysicalMaterial({ color: '#02bce8', metalness: .15, roughness: .26, clearcoat: .45, envMapIntensity: .22, emissive: '#08658c', emissiveIntensity: .2 });
  const logo = new THREE.Group();
  logo.position.set(0, .63, .28);
  assembly.add(logo);
  const back = plate(1.63, .16, chrome);
  const face = plate(1.53, .07, obsidian);
  face.position.z = .12;
  logo.add(back, face);
  const glyphs = [];
  for (let i = 0; i < logoPaths.length; i++) {
    const parsed = new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${logoPaths[i]}"/></svg>`);
    const group = new THREE.Group();
    for (const path of parsed.paths) for (const shape of path.toShapes(true)) {
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: 8, bevelEnabled: true, bevelSize: 1.3, bevelThickness: 1.3, bevelSegments: 3, curveSegments: 16,
      });
      geometry.translate(-96, -96, -4);
      geometry.scale(.0093, .0093, .0093);
      const mesh = new THREE.Mesh(geometry, i === 0 ? cyan : blue);
      mesh.rotation.x = Math.PI;
      group.add(mesh);
    }
    group.position.z = .22;
    logo.add(group);
    glyphs.push(group);
  }

  const pills = [], halos = [];
  const colors = ['#147bff', '#f32b58'];
  for (let i = 0; i < 2; i++) {
    const group = new THREE.Group();
    const material = new THREE.MeshPhysicalMaterial({
      color: i === 0 ? '#0649cd' : '#b7052c', metalness: .15, roughness: .19, clearcoat: .45,
      clearcoatRoughness: .08, emissive: colors[i], emissiveIntensity: .12,
      envMapIntensity: .25,
    });
    group.add(new THREE.Mesh(new THREE.CapsuleGeometry(.145, .34, 8, 24), material));
    const seam = new THREE.Mesh(new THREE.TorusGeometry(.146, .006, 6, 32), new THREE.MeshPhysicalMaterial({
      color: colors[i], metalness: .7, roughness: .15,
    }));
    seam.rotation.x = Math.PI / 2;
    group.add(seam);
    const halo = glow(colors[i], 1.25);
    halo.position.z = -.1;
    group.add(halo);
    const light = new THREE.PointLight(colors[i], .7, 3, 2);
    light.position.z = .5;
    group.add(light);
    assembly.add(group);
    pills.push(group);
    halos.push(halo);
  }
  const aura = glow('#517cff', 3.2);
  aura.position.set(0, .54, -.4);
  assembly.add(aura);
  const arcs = new THREE.Group();
  assembly.add(arcs);
  for (let i = 0; i < 2; i++) {
    const direction = i === 0 ? -1 : 1;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(direction * 2.6, -.95, -.25),
      new THREE.Vector3(direction * 1.9, .8, -.5),
      new THREE.Vector3(direction * .4, 1.75, -.4),
      new THREE.Vector3(-direction * 1.7, .85, -.6),
    ]);
    arcs.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 90, .007, 5, false), new THREE.MeshBasicMaterial({
      color: colors[i], transparent: true, opacity: .27,
    })));
  }
  const dustPositions = new Float32Array(150);
  for (let i = 0; i < 50; i++) {
    const a = i * 2.399963;
    dustPositions.set([Math.sin(a) * (1.3 + i % 4 * .42), Math.cos(a) * (1.5 + i % 5 * .13), -.7 - i % 3 * .15], i * 3);
  }
  const dustGeometry = new THREE.BufferGeometry();
  dustGeometry.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
  const dust = new THREE.Points(dustGeometry, new THREE.PointsMaterial({
    color: '#9ab9ff', size: .013, transparent: true, opacity: .37,
  }));
  assembly.add(dust);
  const projected = new THREE.Vector3();
  const targets = [pills[0], pills[1], logo];

  function targetExpansion() {
    return manual === null ? smooth(.1, .43, progress) * (1 - smooth(.72, .98, progress)) : manual ? 1 : 0;
  }
  function schedule() {
    if (renderer && !frameId && visible && !document.hidden && !contextLost && !assetFailed) frameId = requestAnimationFrame(draw);
  }
  function draw(time) {
    frameId = 0;
    const dt = Math.min(.05, (time - (lastTime || time)) / 1000);
    lastTime = time;
    if (!paused) clock += dt;
    const target = targetExpansion();
    expansion = paused ? target : THREE.MathUtils.damp(expansion, target, 6, dt);
    if (lastExpanded !== (target > .5)) { lastExpanded = target > .5; onPartsChange(lastExpanded); }
    const span = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.position.z;
    assembly.position.set(compact ? 0 : span * camera.aspect * .23, compact ? -span * .25 : .03, 0);
    assembly.scale.setScalar(compact ? Math.min(.59, width / 650) : width < 1050 ? .8 : 1);
    assembly.rotation.set(paused ? 0 : pointer.y * .018, paused ? 0 : pointer.x * .025, 0);
    hands.position.y = paused ? 0 : Math.sin(clock * .6) * .022;
    logo.position.y = .63 + expansion * .18 + (paused ? 0 : Math.sin(clock * .85) * .06);
    logo.rotation.set(-.04, -.2 + progress * .65 + (paused ? 0 : pointer.x * .1), -.035);
    back.position.z = -expansion * .14;
    face.position.z = .12 + expansion * .09;
    glyphs.forEach((g, i) => { g.position.z = .22 + expansion * (.25 + i * .06); });
    pills.forEach((pill, i) => {
      const direction = i === 0 ? -1 : 1;
      pill.position.set(direction * (1.21 + expansion * .36), -.2 + expansion * .23 + (paused ? 0 : Math.sin(clock * 1.1 + i * 1.9) * .085), .47);
      pill.rotation.set(.22, paused ? .1 : clock * .28 + i, direction * -.7 + expansion * direction * .15);
      halos[i].material.opacity = (selected === i ? .8 : .4) + (paused ? 0 : Math.sin(clock * 1.4 + i) * .05);
    });
    aura.material.opacity = selected === 2 ? .65 : .4;
    arcs.rotation.z = paused ? 0 : Math.sin(clock * .2) * .025;
    dust.rotation.y = paused ? 0 : clock * .015;
    renderer.render(scene, camera);
    targets.forEach((object, i) => {
      object.getWorldPosition(projected);
      projected.y += (i === 2 ? 1.3 : .78) * assembly.scale.x;
      projected.project(camera);
      const pinWidth = pins[i].offsetWidth || 100;
      const x = clamp((projected.x * .5 + .5) * width - pinWidth / 2, 12, Math.max(12, width - pinWidth - 12));
      const y = clamp((-projected.y * .5 + .5) * height, 85, height - 125);
      pins[i].style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
      pins[i].style.opacity = '1';
    });
    if (!paused) schedule();
  }
  function resize() {
    width = Math.max(1, stage.clientWidth);
    height = Math.max(1, stage.clientHeight);
    compact = matchMedia(compactLayoutQuery).matches;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.fov = compact ? 35 : 32;
    camera.position.z = compact ? 11.8 : 11.3;
    camera.updateProjectionMatrix();
    updateProgress();
  }
  const observer = new IntersectionObserver(entries => {
    visible = entries[0].isIntersecting;
    lastTime = 0;
    if (visible) schedule();
    else if (frameId) { cancelAnimationFrame(frameId); frameId = 0; }
  }, { rootMargin: '80px' });
  observer.observe(stage);
  addEventListener('resize', resize, { passive: true });
  addEventListener('scroll', updateProgress, { passive: true });
  experience.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || paused) return;
    pointer.x = (event.clientX / width - .5) * 2;
    pointer.y = (event.clientY / height - .5) * 2;
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    lastTime = 0;
    if (!document.hidden) schedule();
    else if (frameId) { cancelAnimationFrame(frameId); frameId = 0; }
  });
  renderer.domElement.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    contextLost = true;
    setFallback(true);
    if (frameId) cancelAnimationFrame(frameId);
    frameId = 0;
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    refreshEnvironment();
    setFallback(assetFailed);
    onMotionChange(paused);
    resize();
  });
  reduced.addEventListener('change', () => {
    paused = reduced.matches;
    onMotionChange(paused);
    schedule();
  });
  resize();
  return {
    isPaused: () => paused,
    toggleMotion() { paused = !paused; onMotionChange(paused); schedule(); return paused; },
    toggleParts() { manual = targetExpansion() < .5; onPartsChange(manual); schedule(); return manual; },
    expandParts() { manual = true; onPartsChange(true); schedule(); },
    focusModule(index) { selected = index; schedule(); },
    setPalette(name) {
      rim.color.set(({ blue: '#537fff', cyan: '#a35bff', amber: '#ff3762' })[name] || '#537fff');
      schedule();
    },
  };
}
