// ═══════════════════════════════════════════════════════════════
//  RULETWIN — Premium Frontend
//  Three.js hero + Judge Mode cinematic + full API logic
// ═══════════════════════════════════════════════════════════════

import * as THREE from 'three';

// ── Config ──────────────────────────────────────────────────────
const apiBase = String(window.RULETWIN_CONFIG?.apiBase || '').replace(/\/$/, '');
const websocketBase = String(window.RULETWIN_CONFIG?.websocketBase || '');

const sampleApplicant = {
  applicant_id: 'LIVE-DEMO-001',
  age: 24,
  country: 'Ghana',
  region: 'Greater Accra',
  status: 'recent_graduate',
  monthly_household_income_usd: 280,
  has_portfolio: true,
  experience_months: 3,
  prior_program_winner: false,
  identity_verified: true,
  application_complete: true,
  recommendation_count: 1,
  consent_to_processing: true,
};

const state = {
  sessionToken: '',
  bootstrap: null,
  compare: null,
  policyKey: 'broken',
  policyDoc: null,
  revision: 1,
  nodePositions: new Map(),
  selectedNode: 'region',
  undo: [],
  redo: [],
  socket: null,
  reconnectAttempts: 0,
  pollingTimer: null,
  activeRunId: null,
  activeRunToken: null,
  currentSection: 'hero',
  currentView: 'builder',
};

const byId = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];



// ═══════════════════════════════════════════════════════════════
//  CUSTOM CURSOR
// ═══════════════════════════════════════════════════════════════
function initCustomCursor() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cursor = byId('cursor');
  const dot = byId('cursor-dot');
  const ring = byId('cursor-ring');
  if (!cursor) return;

  let mx = 0, my = 0, rx = 0, ry = 0;

  document.addEventListener('mousemove', (e) => {
    mx = e.clientX; my = e.clientY;
    dot.style.left = mx + 'px';
    dot.style.top = my + 'px';
  });

  function animateRing() {
    rx += (mx - rx) * 0.12;
    ry += (my - ry) * 0.12;
    ring.style.left = rx + 'px';
    ring.style.top = ry + 'px';
    requestAnimationFrame(animateRing);
  }
  animateRing();

  document.addEventListener('mouseover', (e) => {
    const el = e.target;
    if (el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SELECT') {
      document.body.classList.add('cursor-hover');
    }
  });
  document.addEventListener('mouseout', () => document.body.classList.remove('cursor-hover'));
  document.addEventListener('mousedown', () => document.body.classList.add('cursor-click'));
  document.addEventListener('mouseup', () => document.body.classList.remove('cursor-click'));
}

// ═══════════════════════════════════════════════════════════════
//  THREE.JS HERO — "The Policy Crystal"
//  A living network of policy rule nodes with flowing particles
// ═══════════════════════════════════════════════════════════════
let heroScene, heroCamera, heroRenderer, heroAnimId;
let heroNodes = [], heroEdges = [], heroParticles = [];
let mouse3D = { x: 0, y: 0 };
let heroGroup, particleSystem;

let heroRaycaster, heroPointer;
let heroBaseGeometry, heroInstancedMesh;
let dummy = new THREE.Object3D();
let v3 = new THREE.Vector3();
let hoverPoint = new THREE.Vector3(999, 999, 999);

function initHeroCanvas() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = byId('hero-canvas');
  if (!canvas) return;

  const container = canvas.parentElement;

  heroScene = new THREE.Scene();
  // Camera centered for the right-side visual container
  heroCamera = new THREE.PerspectiveCamera(50, container.clientWidth / container.clientHeight, 0.1, 500);
  heroCamera.position.set(0, 0, 15);

  // Solid cream/beige background — NOT transparent, matches hero section
  heroRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  heroRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  heroRenderer.setSize(container.clientWidth, container.clientHeight);
  heroRenderer.setClearColor(0xfdfbf7, 1); // matches new --hero-bg (lighter cream)

  // Rich multi-point lighting for visibility
  heroScene.add(new THREE.AmbientLight(0xffffff, 1.2));
  const dirLight = new THREE.DirectionalLight(0xffe0e8, 1.5);
  dirLight.position.set(5, 10, 12);
  heroScene.add(dirLight);
  const magentaLight = new THREE.PointLight(0x8b0000, 8, 40); // Deep rich magenta light
  magentaLight.position.set(0, 0, 8);
  heroScene.add(magentaLight);
  const fillLight = new THREE.PointLight(0x5c0000, 3, 25);
  fillLight.position.set(10, -5, 5);
  heroScene.add(fillLight);

  heroGroup = new THREE.Group();
  // Position is 0,0,0 because the canvas container is already on the right
  heroGroup.position.set(0, 0, 0);
  heroScene.add(heroGroup);

  buildPolicyCrystal();
  buildParticleSystem();
  animateHero();

  // Mouse parallax
  document.addEventListener('mousemove', (e) => {
    mouse3D.x = (e.clientX / window.innerWidth - 0.5) * 2;
    mouse3D.y = -(e.clientY / window.innerHeight - 0.5) * 2;
  });

  // Resize based on container, not window
  window.addEventListener('resize', () => {
    const w = container.clientWidth, h = container.clientHeight;
    heroCamera.aspect = w / h;
    heroCamera.updateProjectionMatrix();
    heroRenderer.setSize(w, h);
  });

  // Scroll fade
  window.addEventListener('scroll', () => {
    const hero = byId('hero');
    if (!hero) return;
    const rect = hero.getBoundingClientRect();
    const progress = Math.max(0, Math.min(1, -rect.top / rect.height));
    if (canvas) canvas.style.opacity = String(Math.max(0, 1 - progress * 1.5));
  }, { passive: true });
}

function buildPolicyCrystal() {
  heroBaseGeometry = new THREE.IcosahedronGeometry(7.5, 3); // High detail, radius 7.5

  const posAttribute = heroBaseGeometry.attributes.position;
  const vertexCount = posAttribute.count;

  // 1. Instanced Mesh for Nodes (Deep Red/Burgundy)
  const nodeGeo = new THREE.SphereGeometry(0.06, 8, 8);
  const nodeMat = new THREE.MeshStandardMaterial({
    color: 0x8b0000,       // Deep red
    emissive: 0x8b0000,    // Rich magenta/red glow
    emissiveIntensity: 0.8,
    roughness: 0.2,
    metalness: 0.4,
  });

  heroInstancedMesh = new THREE.InstancedMesh(nodeGeo, nodeMat, vertexCount);
  heroGroup.add(heroInstancedMesh);

  // 2. Wireframe for edges
  const wireGeo = new THREE.WireframeGeometry(heroBaseGeometry);
  const wireMat = new THREE.LineBasicMaterial({
    color: 0x8b0000,
    transparent: true,
    opacity: 0.18,
    linewidth: 1,
  });
  heroEdges = [new THREE.LineSegments(wireGeo, wireMat)];
  heroGroup.add(heroEdges[0]);

  // 3. Invisible sphere for perfect mouse raycasting
  heroRaycaster = new THREE.Raycaster();
  heroPointer = new THREE.Vector2(-999, -999);
  const hitGeo = new THREE.SphereGeometry(7.5, 32, 32);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  const hitMesh = new THREE.Mesh(hitGeo, hitMat);
  hitMesh.name = "hitMesh";
  heroGroup.add(hitMesh);

  // Store original positions for breathing
  heroBaseGeometry.userData.originalPositions = new Float32Array(posAttribute.array);

  // Bind accurate raycaster mouse move
  document.addEventListener('mousemove', (e) => {
    const canvas = byId('hero-canvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    heroPointer.x = (x / rect.width) * 2 - 1;
    heroPointer.y = -(y / rect.height) * 2 + 1;
  });
}

function buildParticleSystem() {
  // Minimalist: Removing chaotic particles in favor of the clean, massive interactive sphere.
  heroParticles = null;
}

let heroTime = 0;
function animateHero() {
  heroAnimId = requestAnimationFrame(animateHero);
  heroTime += 0.015;

  // Slow majestic drift + slight mouse parallax
  const targetRotY = mouse3D.x * 0.12 + heroTime * 0.0025; 
  heroGroup.rotation.y += (targetRotY - heroGroup.rotation.y) * 0.04;
  heroGroup.rotation.x += (-mouse3D.y * 0.08 - heroGroup.rotation.x) * 0.04;

  // Interactivity check
  heroRaycaster.setFromCamera(heroPointer, heroCamera);
  const hitMesh = heroGroup.children.find(c => c.name === "hitMesh");
  if (hitMesh) {
    const intersects = heroRaycaster.intersectObject(hitMesh);
    if (intersects.length > 0) {
      hoverPoint.copy(intersects[0].point);
      heroGroup.worldToLocal(hoverPoint);
    } else {
      hoverPoint.set(999, 999, 999); // off screen
    }
  }

  // Update geometry (breathing + hover repulse/scale)
  const posAttr = heroBaseGeometry.attributes.position;
  const origPos = heroBaseGeometry.userData.originalPositions;
  
  for (let i = 0; i < posAttr.count; i++) {
    const ox = origPos[i * 3];
    const oy = origPos[i * 3 + 1];
    const oz = origPos[i * 3 + 2];
    
    // Complex organic noise based on position and time
    const noise = Math.sin(ox * 1.5 + heroTime) * Math.cos(oy * 1.5 + heroTime) * 0.06;
    const nx = ox + ox * noise;
    const ny = oy + oy * noise;
    const nz = oz + oz * noise;
    
    posAttr.setXYZ(i, nx, ny, nz);
    
    v3.set(nx, ny, nz);
    const dist = v3.distanceTo(hoverPoint);
    
    let scale = 1.0;
    // Interactive swell when hovered
    if (dist < 3.0) {
      scale = 1.0 + Math.pow((3.0 - dist) * 0.8, 2); // scales up smoothly and significantly
      
      // Pull nodes slightly towards the mouse for a magnetic feel
      v3.lerp(hoverPoint, (3.0 - dist) * 0.15);
      posAttr.setXYZ(i, v3.x, v3.y, v3.z);
    }
    
    dummy.position.copy(v3);
    dummy.scale.setScalar(scale);
    dummy.updateMatrix();
    heroInstancedMesh.setMatrixAt(i, dummy.matrix);
  }
  
  posAttr.needsUpdate = true;
  heroInstancedMesh.instanceMatrix.needsUpdate = true;

  // Subtle wireframe pulse
  if (heroEdges[0]) heroEdges[0].material.opacity = 0.15 + Math.sin(heroTime * 1.2) * 0.05;

  heroRenderer.render(heroScene, heroCamera);
}

// ═══════════════════════════════════════════════════════════════
//  SECTION NAVIGATION (Hero ↔ Dashboard)
// ═══════════════════════════════════════════════════════════════
function initSectionNavigation() {
  // Top nav buttons
  all('.tnav').forEach((btn) => {
    btn.addEventListener('click', () => switchSection(btn.dataset.section));
  });
  // Hero buttons
  const heroDash = byId('hero-dashboard');
  if (heroDash) heroDash.addEventListener('click', () => switchSection('dashboard'));

  // Judge Mode
  const judgeTrigger = byId('judge-trigger');
  if (judgeTrigger) judgeTrigger.addEventListener('click', launchJudgeMode);
  const judgeSkip = byId('judge-skip');
  if (judgeSkip) judgeSkip.addEventListener('click', exitJudgeMode);
  const judgeExplore = byId('judge-explore');
  if (judgeExplore) judgeExplore.addEventListener('click', () => { exitJudgeMode(); switchSection('dashboard'); });

  // ESC exits Judge Mode
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') exitJudgeMode();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undoPolicy(); }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); redoPolicy(); }
  });
}

function switchSection(section) {
  state.currentSection = section;
  const hero = byId('hero');
  const dashboard = byId('dashboard');
  const topbar = byId('topbar');
  all('.tnav').forEach((b) => b.classList.toggle('active', b.dataset.section === section));

  if (section === 'hero') {
    hero.hidden = false;
    dashboard.hidden = true;
    if (topbar) topbar.classList.add('on-hero');
    hero.style.opacity = '0';
    requestAnimationFrame(() => { hero.style.transition = 'opacity 400ms ease'; hero.style.opacity = '1'; });
  } else {
    hero.hidden = true;
    dashboard.hidden = false;
    if (topbar) topbar.classList.remove('on-hero');
    dashboard.style.opacity = '0';
    requestAnimationFrame(() => { dashboard.style.transition = 'opacity 350ms ease'; dashboard.style.opacity = '1'; });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

function bindTopbarScroll() {
  window.addEventListener('scroll', () => {
    const topbar = byId('topbar');
    if (topbar) topbar.classList.toggle('scrolled', window.scrollY > 20);
  }, { passive: true });
}

// ═══════════════════════════════════════════════════════════════
//  JUDGE MODE — 30-SECOND CINEMATIC
// ═══════════════════════════════════════════════════════════════

// Data for Judge Mode Network (Deep Red Theme)
const CRYSTAL_NODES = [
  { id: 0,  pos: [ 0,   4.5, 0],   color: 0x8b0000, size: 1.3,  type: 'input'     }, 
  { id: 1,  pos: [-3.5, 1.5, 0.5], color: 0x5c0000, size: 0.85, type: 'condition' }, 
  { id: 2,  pos: [ 3.5, 1.5, 0.5], color: 0x5c0000, size: 0.85, type: 'condition' }, 
  { id: 3,  pos: [-2.8,-0.5,-0.5], color: 0xd32f2f, size: 1.0,  type: 'danger'    }, 
  { id: 4,  pos: [ 2.8,-0.5,-0.5], color: 0x5c0000, size: 0.85, type: 'condition' }, 
  { id: 5,  pos: [-4.5,-3.0, 0],   color: 0x5c0000, size: 0.70, type: 'condition' }, 
  { id: 6,  pos: [ 4.5,-3.0, 0],   color: 0x5c0000, size: 0.70, type: 'condition' }, 
  { id: 7,  pos: [ 0,  -5.5, 0.5], color: 0x8b0000, size: 1.4,  type: 'outcome'   }, 
  { id: 8,  pos: [-1.5, 3.2,-1.5], color: 0x5c0000, size: 0.60, type: 'condition' }, 
  { id: 9,  pos: [ 1.5, 3.2,-1.5], color: 0x5c0000, size: 0.60, type: 'condition' }, 
  { id: 10, pos: [ 0,   0.8, 1.8], color: 0x5c0000, size: 0.68, type: 'condition' }, 
  { id: 11, pos: [-1.2,-2.5,-2.0], color: 0x5c0000, size: 0.60, type: 'condition' }, 
];

const CRYSTAL_EDGES = [
  [0,1],[0,2],[0,8],[0,9],[0,10],
  [1,3],[2,4],[8,3],[9,4],[10,11],
  [3,5],[4,6],[5,7],[6,7],[11,7],
  [1,10],[2,10],[3,4],
];
let judgeScene, judgeCamera, judgeRenderer, judgeAnimId;
let judgeRunning = false, judgeTimer = null;
let jNodes = [], jEdges = [], jParticleSystem, jGroup;
let jTime = 0, jScene = 0;
const JUDGE_DURATION = 32000; // ms

function launchJudgeMode() {
  const overlay = byId('judge-mode');
  if (!overlay) return;
  overlay.hidden = false;
  requestAnimationFrame(() => overlay.classList.add('active'));
  judgeRunning = true;
  initJudgeScene();
  runJudgeCinematic();
}

function exitJudgeMode() {
  if (!judgeRunning) return;
  judgeRunning = false;
  clearTimeout(judgeTimer);
  const overlay = byId('judge-mode');
  if (!overlay) return;
  overlay.classList.remove('active');
  setTimeout(() => {
    overlay.hidden = true;
    cleanupJudgeScene();
    resetJudgeUI();
  }, 400);
}

function cleanupJudgeScene() {
  if (judgeAnimId) cancelAnimationFrame(judgeAnimId);
  if (judgeRenderer) { judgeRenderer.dispose(); judgeRenderer = null; }
  judgeScene = judgeCamera = jGroup = null;
  jNodes = []; jEdges = []; jParticleSystem = null;
}

function resetJudgeUI() {
  setJudgeText('');
  const stats = byId('judge-stats');
  const cta = byId('judge-cta');
  if (stats) stats.hidden = true;
  if (cta) cta.hidden = true;
  setJudgeProgress(0);
}

function initJudgeScene() {
  const canvas = byId('judge-canvas');
  if (!canvas) return;

  judgeScene = new THREE.Scene();
  judgeCamera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 500);
  judgeCamera.position.set(0, 0, 28);

  judgeRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  judgeRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  judgeRenderer.setSize(window.innerWidth, window.innerHeight);
  judgeRenderer.setClearColor(0xfdfbf7, 1);

  judgeScene.add(new THREE.AmbientLight(0xffffff, 1.2));
  const pointA = new THREE.PointLight(0x8b0000, 8, 40);
  pointA.position.set(-6, 6, 8);
  judgeScene.add(pointA);
  const pointB = new THREE.PointLight(0x5c0000, 3, 30);
  pointB.position.set(8, -4, 5);
  judgeScene.add(pointB);

  jGroup = new THREE.Group();
  judgeScene.add(jGroup);
  jGroup.scale.setScalar(0.01); // starts tiny — grows in scene 1

  buildJudgeNetwork();
  buildJudgeParticles();
  animateJudge();

  window.addEventListener('resize', onJudgeResize);
}

function onJudgeResize() {
  if (!judgeCamera || !judgeRenderer) return;
  const w = window.innerWidth, h = window.innerHeight;
  judgeCamera.aspect = w / h;
  judgeCamera.updateProjectionMatrix();
  judgeRenderer.setSize(w, h);
}

function buildJudgeNetwork() {
  const sphereGeo = new THREE.SphereGeometry(1, 20, 20);
  jNodes = CRYSTAL_NODES.map((nd) => {
    const col = new THREE.Color(nd.color);
    const mat = new THREE.MeshStandardMaterial({
      color: col, emissive: col,
      emissiveIntensity: nd.type === 'outcome' ? 0.8 : 0.4,
      roughness: 0.3, metalness: 0.15,
      transparent: true, opacity: 0,
    });
    const mesh = new THREE.Mesh(sphereGeo, mat);
    mesh.scale.setScalar(nd.size);
    mesh.position.set(...nd.pos);
    mesh.userData = { ...nd, originalColor: col.clone(), phase: Math.random() * Math.PI * 2 };
    jGroup.add(mesh);
    return mesh;
  });

  jEdges = CRYSTAL_EDGES.map(([a, b]) => {
    const pa = new THREE.Vector3(...CRYSTAL_NODES[a].pos);
    const pb = new THREE.Vector3(...CRYSTAL_NODES[b].pos);
    const dir = pb.clone().sub(pa);
    const len = dir.length();
    const mid = pa.clone().add(pb).multiplyScalar(0.5);
    const geo = new THREE.CylinderGeometry(0.02, 0.02, len, 8, 1);
    const mat = new THREE.MeshBasicMaterial({ color: 0x6b3a4a, transparent: true, opacity: 0 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(mid);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0), dir.normalize());
    mesh.userData = { from: a, to: b };
    jGroup.add(mesh);
    return mesh;
  });
}

function buildJudgeParticles() {
  const count = 300;
  const positions = new Float32Array(count * 3);
  const colors    = new Float32Array(count * 3);
  const sizes     = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const theta = Math.random() * Math.PI * 2;
    const r = 6 + Math.random() * 6;
    positions[i*3  ] = Math.cos(theta) * r;
    positions[i*3+1] = (Math.random() - 0.5) * 12;
    positions[i*3+2] = Math.sin(theta) * r * 0.5;
    colors[i*3  ] = 0.9; colors[i*3+1] = 0.85; colors[i*3+2] = 0.8;
    sizes[i] = 0.05 + Math.random() * 0.1;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('size', new THREE.BufferAttribute(sizes, 1));

  const mat = new THREE.PointsMaterial({
    vertexColors: true, sizeAttenuation: true, size: 0.1,
    transparent: true, opacity: 0, depthWrite: false,
  });
  jParticleSystem = new THREE.Points(geo, mat);
  jParticleSystem.userData = { positions, originalPositions: positions.slice() };
  jGroup.add(jParticleSystem);
}

// ── Judge scene timing ──────────────────────────────────────────
function lerp(a, b, t) { return a + (b - a) * t; }
function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
function clampT(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function animateJudge() {
  judgeAnimId = requestAnimationFrame(animateJudge);
  if (!judgeScene || !judgeCamera || !judgeRenderer) return;
  jTime += 0.012;

  // Slow group rotation
  if (jGroup) jGroup.rotation.y += 0.003;

  // Node breathing
  jNodes.forEach((mesh) => {
    const { phase } = mesh.userData;
    const pulse = 1 + Math.sin(jTime * 1.4 + phase) * 0.05;
    mesh.scale.setScalar(mesh.userData.size * pulse);
  });

  // Particle drift
  if (jParticleSystem) {
    const pos = jParticleSystem.userData.positions;
    for (let i = 0; i < 300; i++) {
      pos[i*3+1] -= 0.008;
      if (pos[i*3+1] < -6) pos[i*3+1] = 6;
    }
    jParticleSystem.geometry.attributes.position.needsUpdate = true;
  }

  judgeRenderer.render(judgeScene, judgeCamera);
}

// ── The 8 Scenes ────────────────────────────────────────────────
async function runJudgeCinematic() {
  const TOTAL = JUDGE_DURATION;
  const start = Date.now();

  function progress() {
    const p = Math.min(1, (Date.now() - start) / TOTAL);
    setJudgeProgress(p * 100);
  }

  function wait(ms) {
    return new Promise((res) => {
      if (!judgeRunning) return res();
      judgeTimer = setTimeout(res, ms);
    });
  }

  // Scene 1 — Introduction (0–5s)
  // Fade in the object
  await fadeInJudgeObject(1400);
  await wait(200);
  setJudgeText('One misplaced policy rule…');
  await wait(2200);
  setJudgeText('…can silently exclude thousands.');
  await wait(2000);
  setJudgeText('');
  progress();

  // Scene 2 — The broken branch (5–10s)
  await wait(400);
  flashDangerNode(3); // Region node goes red
  flashHotEdges([0,1]); // those edges glow red
  setJudgeText('Everything looked correct.');
  await wait(2000);
  setJudgeText('But one rule broke everything.');
  // Fade out 5 non-Nigerian nodes
  await fadeOutNodes([3,5,6,11,10], 1000);
  await wait(1800);
  setJudgeText('');
  progress();

  // Scene 3 — Compiler activates (10–14s)
  await wait(300);
  await restoreNodes([3,5,6,11,10]);
  setJudgeText('Compiling…');
  await animateCompilerLabels();
  setJudgeText('');
  progress();

  // Scene 4 — Simulation (14–21s)
  showJudgeStats(15, null);
  await wait(300);
  setJudgeText('15 applicants eligible…');
  await wait(800);
  await animateParticlesFlowing(false); // broken — few reach outcome
  setJudgeText('300 applicants. Five countries. One broken rule.');
  await wait(2000);
  setJudgeText('');
  progress();

  // Scene 5 — Policy correction (21–24s)
  await wait(300);
  setJudgeText('Correcting the scope…');
  await healDangerNode(3);
  await reroute();
  await wait(1400);
  setJudgeText('');
  progress();

  // Scene 6 — Fixed simulation (24–28s)
  setJudgeText('Re-running simulation…');
  await animateParticlesFlowing(true); // fixed — many reach outcome
  showJudgeStats(85, 70);
  await wait(1200);
  setJudgeText('85 eligible. 70 decisions changed.');
  await wait(2000);
  setJudgeText('');
  progress();

  // Scene 7 — Decision trace (28–30s)
  await wait(300);
  setJudgeText('Every decision. Deterministic. Explainable.');
  await illuminatePath([0,1,3,5,7]);
  await wait(1600);
  setJudgeText('');
  progress();

  // Scene 8 — Finale
  await wait(400);
  hideJudgeStats();
  await zoomOutJudge();
  showJudgeCTA();
  setJudgeProgress(100);
}

function setJudgeText(text) {
  const el = byId('judge-text');
  if (!el) return;
  if (!text) { el.style.opacity = '0'; el.textContent = ''; return; }
  el.textContent = text;
  el.style.transition = 'opacity 500ms ease';
  el.style.opacity = '0';
  requestAnimationFrame(() => { el.style.opacity = '1'; });
}

function setJudgeProgress(pct) {
  const fill = byId('judge-progress-fill');
  if (fill) fill.style.width = pct + '%';
}

function showJudgeStats(eligible, changed) {
  const el = byId('judge-stats');
  const n1 = byId('jstat-n1');
  const n2 = byId('jstat-n2');
  if (!el) return;
  if (n1) n1.textContent = eligible !== null ? String(eligible) : '—';
  if (n2) n2.textContent = changed !== null ? '+' + changed : '—';
  el.hidden = false;
  el.style.opacity = '0';
  el.style.transition = 'opacity 600ms ease';
  requestAnimationFrame(() => { el.style.opacity = '1'; });
}

function hideJudgeStats() {
  const el = byId('judge-stats');
  if (el) { el.style.opacity = '0'; setTimeout(() => { el.hidden = true; }, 500); }
}

function showJudgeCTA() {
  const el = byId('judge-cta');
  if (!el) return;
  el.hidden = false;
  el.style.opacity = '0';
  el.style.transition = 'opacity 1000ms ease';
  requestAnimationFrame(() => { el.style.opacity = '1'; });
}

// Three.js scene manipulation helpers
function fadeInJudgeObject(durationMs) {
  return new Promise((res) => {
    if (!jGroup) return res();
    const start = Date.now();
    function tick() {
      const t = easeOut(Math.min(1, (Date.now() - start) / durationMs));
      if (jGroup) jGroup.scale.setScalar(t * 1.0);
      jNodes.forEach((m) => { m.material.opacity = t * 0.9; });
      jEdges.forEach((m) => { m.material.opacity = t * 0.3; });
      if (jParticleSystem) jParticleSystem.material.opacity = t * 0.5;
      if (t < 1) requestAnimationFrame(tick);
      else res();
    }
    requestAnimationFrame(tick);
  });
}

function flashDangerNode(idx) {
  const m = jNodes[idx];
  if (!m) return;
  const red = new THREE.Color(0xe05252);
  m.material.color.set(red);
  m.material.emissive.set(red);
  m.material.emissiveIntensity = 0.7;
  // Also make connected edges red
  jEdges.forEach((edge) => {
    if (edge.userData.from === idx || edge.userData.to === idx) {
      edge.material.color.set(0xe05252);
      edge.material.opacity = 0.7;
    }
  });
}

function flashHotEdges(edgeIndices) {
  edgeIndices.forEach((i) => {
    if (jEdges[i]) {
      jEdges[i].material.color.set(0xe05252);
      jEdges[i].material.opacity = 0.8;
    }
  });
}

function fadeOutNodes(indices, durationMs) {
  return new Promise((res) => {
    const start = Date.now();
    function tick() {
      const t = Math.min(1, (Date.now() - start) / durationMs);
      indices.forEach((i) => {
        if (jNodes[i]) jNodes[i].material.opacity = 0.9 * (1 - t);
      });
      if (t < 1) requestAnimationFrame(tick);
      else res();
    }
    requestAnimationFrame(tick);
  });
}

function restoreNodes(indices) {
  return new Promise((res) => {
    const start = Date.now();
    function tick() {
      const t = easeOut(Math.min(1, (Date.now() - start) / 600));
      indices.forEach((i) => {
        if (jNodes[i]) jNodes[i].material.opacity = t * 0.9;
      });
      if (t < 1) requestAnimationFrame(tick);
      else res();
    }
    requestAnimationFrame(tick);
  });
}

function animateCompilerLabels() {
  return new Promise((res) => {
    const labels = ['Compile', 'Analyze', 'Detect', 'Coverage', 'Warnings'];
    let i = 0;
    function next() {
      if (i >= labels.length || !judgeRunning) { res(); return; }
      setJudgeText(labels[i]);
      // Flash corresponding nodes
      const nodeIdx = i % jNodes.length;
      if (jNodes[nodeIdx]) {
        jNodes[nodeIdx].material.emissiveIntensity = 0.9;
        setTimeout(() => { if (jNodes[nodeIdx]) jNodes[nodeIdx].material.emissiveIntensity = 0.08; }, 300);
      }
      i++;
      setTimeout(next, 700);
    }
    next();
    setTimeout(res, labels.length * 700 + 200);
  });
}

function animateParticlesFlowing(fixed) {
  return new Promise((res) => {
    if (!jParticleSystem) { res(); return; }
    const pos = jParticleSystem.userData.positions;
    const orig = jParticleSystem.userData.originalPositions;
    const count = 300;
    const survivorFraction = fixed ? 0.85 : 0.15;

    const start = Date.now();
    function tick() {
      const t = Math.min(1, (Date.now() - start) / 2500);
      for (let i = 0; i < count; i++) {
        const survived = i / count < survivorFraction;
        if (survived) {
          // Flow toward the outcome node (bottom)
          const target = new THREE.Vector3(...CRYSTAL_NODES[7].pos);
          pos[i*3  ] = lerp(orig[i*3  ], target.x + (Math.random()-0.5)*3, easeOut(t));
          pos[i*3+1] = lerp(orig[i*3+1], target.y + (Math.random()-0.5)*2, easeOut(t));
          pos[i*3+2] = lerp(orig[i*3+2], target.z, easeOut(t));
        } else {
          // Fade out to sides
          pos[i*3  ] = lerp(orig[i*3  ], orig[i*3  ] * 2.5, easeOut(t));
          pos[i*3+1] = lerp(orig[i*3+1], orig[i*3+1] - 8, easeOut(t));
        }
      }
      jParticleSystem.geometry.attributes.position.needsUpdate = true;
      if (t < 1) requestAnimationFrame(tick);
      else res();
    }
    requestAnimationFrame(tick);
  });
}

function healDangerNode(idx) {
  return new Promise((res) => {
    const m = jNodes[idx];
    if (!m) { res(); return; }
    const target = new THREE.Color(0x4caf85);
    const start = Date.now();
    function tick() {
      const t = easeOut(Math.min(1, (Date.now() - start) / 800));
      m.material.color.lerp(target, t * 0.08);
      m.material.emissive.lerp(target, t * 0.08);
      m.material.emissiveIntensity = lerp(0.7, 0.3, t);
      jEdges.forEach((edge) => {
        if (edge.userData.from === idx || edge.userData.to === idx) {
          const edgeTarget = new THREE.Color(0x4caf85);
          edge.material.color.lerp(edgeTarget, t * 0.05);
          edge.material.opacity = lerp(0.7, 0.45, t);
        }
      });
      if (t < 1) requestAnimationFrame(tick);
      else res();
    }
    requestAnimationFrame(tick);
  });
}

function reroute() {
  return new Promise((res) => {
    // Animate a new edge appearing (index 5 = Nigeria branch)
    const start = Date.now();
    function tick() {
      const t = easeOut(Math.min(1, (Date.now() - start) / 1000));
      if (jEdges[3]) jEdges[3].material.opacity = t * 0.55;
      if (t < 1) requestAnimationFrame(tick);
      else res();
    }
    requestAnimationFrame(tick);
  });
}

function illuminatePath(nodeIndices) {
  return new Promise((res) => {
    const start = Date.now();
    let step = 0;
    function nextStep() {
      if (step >= nodeIndices.length || !judgeRunning) { res(); return; }
      const m = jNodes[nodeIndices[step]];
      if (m) {
        const glow = new THREE.Color(0xf2ebe4);
        m.material.color.set(glow);
        m.material.emissive.set(glow);
        m.material.emissiveIntensity = 0.9;
        setTimeout(() => {
          if (m) { m.material.emissiveIntensity = 0.2; }
        }, 300);
      }
      step++;
      setTimeout(nextStep, 350);
    }
    nextStep();
    setTimeout(res, nodeIndices.length * 350 + 400);
  });
}

function zoomOutJudge() {
  return new Promise((res) => {
    if (!judgeCamera) { res(); return; }
    const startZ = judgeCamera.position.z;
    const targetZ = 36;
    const start = Date.now();
    function tick() {
      const t = easeOut(Math.min(1, (Date.now() - start) / 1200));
      if (judgeCamera) judgeCamera.position.z = lerp(startZ, targetZ, t);
      if (t < 1) requestAnimationFrame(tick);
      else res();
    }
    requestAnimationFrame(tick);
  });
}

// ═══════════════════════════════════════════════════════════════
//  SIDEBAR NAVIGATION
// ═══════════════════════════════════════════════════════════════
function bindSidebarNavigation() {
  all('.snav').forEach((btn) => {
    btn.addEventListener('click', () => showView(btn.dataset.view));
  });
}

function showView(id) {
  state.currentView = id;
  all('.snav').forEach((btn) => {
    const selected = btn.dataset.view === id;
    btn.classList.toggle('active', selected);
    if (selected) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  all('.view').forEach((view) => {
    const selected = view.id === id;
    view.classList.toggle('active', selected);
    view.hidden = !selected;
  });
  byId(id)?.focus({ preventScroll: true });
}

// ═══════════════════════════════════════════════════════════════
//  POLICY & GRAPH LOGIC (all original logic preserved)
// ═══════════════════════════════════════════════════════════════
function selectPolicy(key, { preserveHistory = true } = {}) {
  if (preserveHistory && state.policyDoc) pushUndo();
  state.policyKey = key;
  const record = state.bootstrap.policies[key];
  state.policyDoc = structuredClone(stripRuntimePolicyFields(record));
  state.revision = Number(record.revision || 1);
  state.redo = [];
  state.selectedNode = 'region';
  byId('scopeSelect').value = key === 'broken' ? 'global' : 'nigeria';
  updatePolicyHeader();
  renderGraph();
}

function stripRuntimePolicyFields(record) {
  const copy = structuredClone(record);
  delete copy.hash;
  delete copy.revision;
  delete copy.compile;
  return copy;
}

function updatePolicyHeader() {
  const fixed = state.policyDoc.version === '2-fixed';
  const published = state.bootstrap.published.some(
    (policy) => policy.version === state.policyDoc.version && policy.status === 'published',
  );
  byId('version').textContent = `${fixed ? 'v2' : 'v1'} · ${published ? 'Published' : fixed ? 'Corrected draft' : 'Draft'}`;
  byId('policyTitle').textContent = `${fixed ? 'Corrected policy' : 'Broken policy'} · ${fixed ? 'v2' : 'v1'}`;
  const dot = byId('policyIndicator');
  if (dot) dot.className = `status-dot ${fixed ? 'good' : 'danger'}`;
  const hash = state.bootstrap.policies[state.policyKey].hash;
  byId('hash').textContent = `hash ${hash.slice(0, 10)}…`;
}

function pushUndo() {
  state.undo.push(structuredClone(state.policyDoc));
  if (state.undo.length > 30) state.undo.shift();
}

function undoPolicy() {
  if (!state.undo.length) return toast('Nothing to undo.');
  state.redo.push(structuredClone(state.policyDoc));
  state.policyDoc = state.undo.pop();
  renderGraph();
  toast('Policy edit undone.');
}

function redoPolicy() {
  if (!state.redo.length) return toast('Nothing to redo.');
  state.undo.push(structuredClone(state.policyDoc));
  state.policyDoc = state.redo.pop();
  renderGraph();
  toast('Policy edit restored.');
}

function graphProjection() {
  const corrected = isCorrectedScope(state.policyDoc);
  const nodes = corrected
    ? [
        node('countries', 'INPUT', 'Target countries', '6 West African countries', 38, 58),
        node('branch', 'SCOPE', 'Country = Nigeria?', 'Conditional branch', 314, 58, 'good'),
        node('region', 'CONDITION', 'Pilot region', 'Nigeria branch only', 606, 24, 'good'),
        node('skip', 'ELSE', 'Other countries', 'Skip pilot-region rule', 606, 140),
        node('age', 'CONDITION', 'Age range', '18–30 inclusive', 86, 290),
        node('income', 'CONDITION', 'Income threshold', '≤ $350 / month', 374, 290),
        node('evidence', 'EVIDENCE', 'Portfolio or experience', 'Portfolio OR 6+ months', 662, 290),
        node('decision', 'OUTCOME', 'Eligible', 'All requirements pass', 662, 450),
      ]
    : [
        node('countries', 'INPUT', 'Target countries', '6 West African countries', 64, 68),
        node('region', 'CONDITION', 'Pilot region', 'Lagos · Abuja · Kano', 366, 68, 'danger'),
        node('age', 'CONDITION', 'Age range', '18–30 inclusive', 64, 246),
        node('income', 'CONDITION', 'Income threshold', '≤ $350 / month', 366, 246),
        node('evidence', 'EVIDENCE', 'Portfolio or experience', 'Portfolio OR 6+ months', 668, 246),
        node('decision', 'OUTCOME', 'Eligible', 'All requirements pass', 668, 418),
      ];

  const edges = corrected
    ? [
        edge('countries', 'branch'),
        edge('branch', 'region'),
        edge('branch', 'skip'),
        edge('region', 'age'),
        edge('skip', 'age'),
        edge('age', 'income'),
        edge('income', 'evidence'),
        edge('evidence', 'decision'),
      ]
    : [
        edge('countries', 'region', 'hot'),
        edge('region', 'age', 'hot'),
        edge('age', 'income'),
        edge('income', 'evidence'),
        edge('evidence', 'decision'),
      ];
  return { nodes, edges };
}

function node(id, kind, title, value, x, y, status = '') {
  const saved = state.nodePositions.get(`${state.policyDoc.version}:${id}`);
  return { id, kind, title, value, x: saved?.x ?? x, y: saved?.y ?? y, status };
}

function edge(from, to, status = '') {
  return { from, to, status };
}

function renderGraph() {
  const svg = byId('graph');
  const { nodes, edges } = graphProjection();
  const map = new Map(nodes.map((item) => [item.id, item]));
  const fragment = document.createDocumentFragment();

  edges.forEach((item) => {
    const from = map.get(item.from);
    const to = map.get(item.to);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const x1 = from.x + 212;
    const y1 = from.y + 43;
    const x2 = to.x;
    const y2 = to.y + 43;
    const midpoint = (x1 + x2) / 2;
    path.setAttribute('d', `M${x1} ${y1} C${midpoint} ${y1}, ${midpoint} ${y2}, ${x2} ${y2}`);
    path.setAttribute('class', `edge ${item.status}`.trim());
    path.dataset.from = item.from;
    path.dataset.to = item.to;
    fragment.append(path);
  });

  nodes.forEach((item) => fragment.append(createSvgNode(item)));
  svg.replaceChildren(fragment);
  byId('conditionCount').textContent = `${countExpressions(state.policyDoc.logic)} expressions`;
}

function createSvgNode(item) {
  const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  const selected = state.selectedNode === item.id;
  group.setAttribute('class', `node ${item.status} ${selected ? 'selected' : ''}`.trim());
  group.setAttribute('transform', `translate(${item.x}, ${item.y})`);
  group.setAttribute('tabindex', '0');
  group.setAttribute('role', 'button');
  group.setAttribute('aria-label', `${item.title}: ${item.value}. Drag to move; press Enter to configure.`);
  group.dataset.nodeId = item.id;

  const rect = svgElement('rect', { width: 212, height: 86, rx: 14 });
  const leftPort = svgElement('circle', { class: 'port', cx: 0, cy: 43, r: 5 });
  const rightPort = svgElement('circle', { class: 'port', cx: 212, cy: 43, r: 5 });
  const kind = svgText(item.kind, 16, 22, 'kind');
  const title = svgText(item.title, 16, 47, 'title');
  const value = svgText(item.value, 16, 68, 'value');
  group.append(rect, leftPort, rightPort, kind, title, value);

  group.addEventListener('click', () => selectGraphNode(item.id));
  group.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectGraphNode(item.id);
    }
    const delta = event.shiftKey ? 10 : 2;
    const movements = { ArrowLeft: [-delta, 0], ArrowRight: [delta, 0], ArrowUp: [0, -delta], ArrowDown: [0, delta] };
    if (movements[event.key]) {
      event.preventDefault();
      moveNode(item.id, movements[event.key][0], movements[event.key][1]);
    }
  });
  makeDraggable(group, item);
  return group;
}

function svgElement(name, attributes) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
  return element;
}

function svgText(text, x, y, className) {
  const element = svgElement('text', { x, y, class: className });
  element.textContent = text;
  return element;
}

function makeDraggable(group, item) {
  let start;
  group.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    group.setPointerCapture(event.pointerId);
    start = { pointerX: event.clientX, pointerY: event.clientY, x: item.x, y: item.y };
  });
  group.addEventListener('pointermove', (event) => {
    if (!start || !group.hasPointerCapture(event.pointerId)) return;
    const svg = byId('graph');
    const scaleX = svg.viewBox.baseVal.width / svg.getBoundingClientRect().width;
    const scaleY = svg.viewBox.baseVal.height / svg.getBoundingClientRect().height;
    const x = clamp(start.x + (event.clientX - start.pointerX) * scaleX, 0, 758);
    const y = clamp(start.y + (event.clientY - start.pointerY) * scaleY, 0, 482);
    state.nodePositions.set(`${state.policyDoc.version}:${item.id}`, { x, y });
    renderGraph();
  });
  const finish = () => { start = null; };
  group.addEventListener('pointerup', finish);
  group.addEventListener('pointercancel', finish);
}

function moveNode(id, deltaX, deltaY) {
  const current = graphProjection().nodes.find((item) => item.id === id);
  if (!current) return;
  state.nodePositions.set(`${state.policyDoc.version}:${id}`, {
    x: clamp(current.x + deltaX, 0, 758),
    y: clamp(current.y + deltaY, 0, 482),
  });
  renderGraph();
  requestAnimationFrame(() => byId('graph').querySelector(`[data-node-id="${id}"]`)?.focus());
}

function selectGraphNode(id) {
  state.selectedNode = id;
  renderGraph();
  if (id === 'region') {
    byId('scopeSelect').value = isCorrectedScope(state.policyDoc) ? 'nigeria' : 'global';
    activateInspectorPanel('configurePanel');
  } else {
    activateInspectorPanel('findingsPanel');
    toast(`${graphProjection().nodes.find((item) => item.id === id)?.title || 'Node'} selected.`);
  }
}

function activateInspectorPanel(panelId) {
  const tab = all('.itab').find((item) => item.dataset.panel === panelId);
  tab?.click();
}

// ═══════════════════════════════════════════════════════════════
//  ACTIONS & BINDINGS
// ═══════════════════════════════════════════════════════════════
function bindActions() {
  byId('compile').addEventListener('click', compileCurrentPolicy);
  byId('run').addEventListener('click', startSimulation);
  byId('startRun').addEventListener('click', startSimulation);
  byId('fix').addEventListener('click', applyCorrectScope);
  byId('applyScope').addEventListener('click', applyScopeFromInspector);
  byId('publish').addEventListener('click', publishCorrectedPolicy);
  byId('evaluate').addEventListener('click', evaluateSample);
  byId('webhook').addEventListener('click', replayWebhook);
  byId('immutable').addEventListener('click', testImmutability);
  byId('reset').addEventListener('click', resetDemo);
  byId('datasetFile').addEventListener('change', uploadDataset);
}

function bindInspectorTabs() {
  all('.itab').forEach((button) => {
    button.addEventListener('click', () => {
      all('.itab').forEach((tab) => {
        const selected = tab === button;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-selected', String(selected));
      });
      all('.itab-panel').forEach((panel) => {
        const selected = panel.id === button.dataset.panel;
        panel.classList.toggle('active', selected);
        panel.hidden = !selected;
      });
    });
  });
}

async function applyScopeFromInspector() {
  if (byId('scopeSelect').value === 'nigeria') await applyCorrectScope();
  else selectPolicy('broken');
}

async function applyCorrectScope() {
  try {
    setButtonBusy(byId('fix'), true, 'Applying…');
    selectPolicy('fixed');
    const published = state.bootstrap.published.some(
      (policy) => policy.version === '2-fixed' && policy.status === 'published',
    );
    if (!published) {
      const result = await saveCurrentDraft();
      state.revision = result.revision;
      state.bootstrap.policies.fixed.hash = result.hash;
      state.bootstrap.policies.fixed.revision = result.revision;
    }
    updatePolicyHeader();
    await compileCurrentPolicy();
    showView('compare');
    toast('Pilot-region rule scoped to Nigerian applicants.');
  } catch (error) {
    showError(error);
  } finally {
    setButtonBusy(byId('fix'), false);
  }
}

async function saveCurrentDraft() {
  return request(`/api/policies/${encodeURIComponent(state.policyDoc.version)}`, {
    method: 'PUT',
    body: { policy: state.policyDoc, expectedRevision: state.revision },
  });
}

async function compileCurrentPolicy() {
  try {
    setButtonBusy(byId('compile'), true, 'Compiling…');
    const result = await request('/api/compile', { method: 'POST', body: { policy: state.policyDoc } });
    renderFindings(result);
    toast(result.findings.length ? `${result.findings.length} policy risks found.` : 'Policy compiled with no findings.');
    return result;
  } catch (error) {
    showError(error);
    return null;
  } finally {
    setButtonBusy(byId('compile'), false);
  }
}

function renderFindings(result) {
  const container = byId('findings');
  container.replaceChildren();
  if (!result.findings.length) {
    container.className = 'empty-state';
    container.append(
      create('div', { text: '✓', className: 'empty-icon' }),
      create('h2', { text: 'Publishable policy' }),
      create('p', { text: 'No structural, typing, explanation, or coverage findings remain.' }),
    );
    return;
  }
  container.className = 'findings-list';
  result.findings.forEach((finding) => {
    const article = create('article', { className: `finding ${finding.severity}` });
    article.append(
      create('code', { text: finding.code }),
      create('h2', { text: finding.message }),
      create('p', { text: finding.remediation || 'Review the highlighted policy path.' }),
    );
    if (finding.path) article.append(create('small', { text: `Path: ${finding.path}` }));
    if (finding.code === 'ATTRIBUTE_COVERAGE_MISMATCH' || finding.code === 'UNSCOPED_GEOGRAPHIC_CONSTRAINT') {
      const button = create('button', { text: 'Scope to Nigeria', className: 'btn-secondary btn-full' });
      button.type = 'button';
      button.style.marginTop = '12px';
      button.addEventListener('click', applyCorrectScope);
      article.append(button);
    }
    container.append(article);
  });
}

function populateDatasets() {
  const select = byId('datasetSelect');
  select.replaceChildren();
  state.bootstrap.datasets.forEach((dataset) => {
    const option = create('option', { text: `${dataset.name} · ${dataset.row_count} rows` });
    option.value = dataset.id;
    select.append(option);
  });
}

async function uploadDataset(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    byId('datasetMessage').textContent = `Validating ${file.name}…`;
    const csv = await file.text();
    const dataset = await request('/api/datasets', {
      method: 'POST',
      raw: csv,
      headers: { 'content-type': 'text/csv', 'x-file-name': file.name },
    });
    const existing = state.bootstrap.datasets.find((item) => item.id === dataset.id);
    if (!existing) state.bootstrap.datasets.unshift(dataset);
    populateDatasets();
    byId('datasetSelect').value = dataset.id;
    byId('datasetMessage').textContent = `${dataset.name}: ${dataset.row_count} validated rows · ${dataset.checksum.slice(0, 10)}…`;
    toast(dataset.duplicate ? 'Existing immutable dataset snapshot selected.' : 'Dataset snapshot uploaded and locked.');
  } catch (error) {
    byId('datasetMessage').textContent = error.message;
    showError(error);
  } finally {
    event.target.value = '';
  }
}

async function startSimulation() {
  try {
    switchSection('dashboard');
    showView('simulation');
    closeRealtime();
    resetRunUi();
    const datasetId = byId('datasetSelect').value;
    const idempotencyKey = `demo-${state.policyDoc.version}-${datasetId}-${crypto.randomUUID()}`;
    setButtonBusy(byId('startRun'), true, 'Queueing…');
    const run = await request('/api/simulations', {
      method: 'POST',
      body: {
        version: state.policyDoc.version,
        datasetId,
        idempotencyKey,
        injectFailure: true,
      },
    });
    state.activeRunId = run.id;
    state.activeRunToken = run.realtimeToken;
    byId('runId').textContent = run.id;
    createShardCards(run.shard_count || 4);
    connectRealtime(run.id, run.realtimeToken);
  } catch (error) {
    byId('runStatus').textContent = 'Failed to start';
    showError(error);
  } finally {
    setButtonBusy(byId('startRun'), false);
  }
}

function resetRunUi() {
  byId('runStatus').textContent = 'Queueing';
  byId('runId').textContent = 'Creating run…';
  byId('events').textContent = 'Waiting for the durable worker queue.';
  byId('eligible').textContent = '—';
  byId('rate').textContent = 'Processing has not started';
  byId('retries').textContent = '0';
  byId('duplicates').textContent = '0';
  byId('realtime').textContent = 'Connecting';
  updateProgress(0, 300, 0);
}

function createShardCards(count) {
  const container = byId('shards');
  container.replaceChildren();
  for (let index = 0; index < count; index += 1) {
    const card = create('div', { className: 'shard' });
    card.id = `shard-${index}`;
    card.append(create('b', { text: `Shard ${index + 1}` }), create('span', { text: 'queued' }));
    container.append(card);
  }
}

function connectRealtime(runId, token) {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const origin = websocketBase || `${protocol}//${location.host}`;
  const url = `${origin.replace(/\/$/, '')}/ws?runId=${encodeURIComponent(runId)}&token=${encodeURIComponent(token)}`;
  state.socket = new WebSocket(url);
  state.socket.addEventListener('open', () => {
    state.reconnectAttempts = 0;
    byId('realtime').textContent = 'Connected';
    stopPolling();
  });
  state.socket.addEventListener('message', (message) => {
    try { handleRunEvent(JSON.parse(message.data)); }
    catch (error) { appendRunEvent('realtime.invalid-message', error.message); }
  });
  state.socket.addEventListener('error', () => { byId('realtime').textContent = 'Fallback polling'; });
  state.socket.addEventListener('close', () => {
    if (!state.activeRunId || byId('runStatus').textContent === 'Completed') return;
    byId('realtime').textContent = 'Reconnecting';
    startPolling();
    if (state.reconnectAttempts < 2) {
      state.reconnectAttempts += 1;
      setTimeout(() => connectRealtime(runId, token), 600 * state.reconnectAttempts);
    }
  });
}

function handleRunEvent(event) {
  if (event.type === 'run.snapshot') { renderRunSnapshot(event.run); return; }
  appendRunEvent(event.type, event.reason || event.error || '');
  if (event.type === 'run.started') byId('runStatus').textContent = 'Running';
  if (event.type === 'shard.started') updateShard(event.shard, 'active', 'running');
  if (event.type === 'shard.retrying') {
    updateShard(event.shard, 'retry', 'retrying safely');
    byId('retries').textContent = String(event.retryCount || Number(byId('retries').textContent) + 1);
  }
  if (event.type === 'shard.progress') updateProgress(event.processed, event.total, event.eligible);
  if (event.type === 'shard.completed') updateShard(event.shard, 'complete', 'complete');
  if (event.type === 'run.aggregating') byId('runStatus').textContent = 'Aggregating';
  if (event.type === 'run.failed') {
    byId('runStatus').textContent = 'Failed';
    showError(new Error(event.message || 'Simulation failed.'));
  }
  if (event.type === 'run.completed') {
    renderRunSnapshot(event.summary);
    byId('runStatus').textContent = 'Completed';
    byId('realtime').textContent = 'Complete';
    stopPolling();
    toast(`Simulation complete: ${event.summary.eligible_count} eligible.`);
  }
}

function renderRunSnapshot(run) {
  const total = Number(run.total_rows || 300);
  updateProgress(Number(run.processed_rows || 0), total, Number(run.eligible_count || 0));
  byId('runStatus').textContent = titleCase(run.status || 'queued');
  byId('retries').textContent = String(run.retry_count || 0);
  byId('duplicates').textContent = String(run.duplicate_results || 0);
  (run.jobs || []).forEach((job) => updateShard(job.shard_index, shardClass(job.status), job.status));
}

function startPolling() {
  stopPolling();
  state.pollingTimer = setInterval(async () => {
    try {
      const run = await request(`/api/simulations/${encodeURIComponent(state.activeRunId)}`);
      renderRunSnapshot(run);
      if (['completed', 'failed', 'cancelled'].includes(run.status)) stopPolling();
    } catch (error) {
      appendRunEvent('poll.failed', error.message);
    }
  }, 800);
}

function stopPolling() {
  if (state.pollingTimer) clearInterval(state.pollingTimer);
  state.pollingTimer = null;
}

function closeRealtime() {
  stopPolling();
  state.socket?.close();
  state.socket = null;
}

function appendRunEvent(type, detail = '') {
  const line = create('div');
  line.append(
    create('time', { text: new Date().toLocaleTimeString() }),
    create('span', { text: type.replaceAll('.', ' · ') }),
  );
  if (detail) line.append(create('small', { text: detail }));
  byId('events').prepend(line);
}

function updateProgress(processed, total, eligible) {
  const safeTotal = Math.max(1, Number(total || 1));
  const percentage = clamp(Math.round((Number(processed || 0) / safeTotal) * 100), 0, 100);
  byId('pct').textContent = `${percentage}%`;
  byId('rows').textContent = `${processed} / ${total}`;
  byId('progressRing').style.strokeDashoffset = String(314 - (314 * percentage) / 100);
  byId('eligible').textContent = String(eligible);
  byId('rate').textContent = processed
    ? `${((Number(eligible) / Number(processed)) * 100).toFixed(1)}% of processed applicants`
    : 'Processing has not started';
}

function updateShard(index, statusClass, text) {
  const card = byId(`shard-${index}`);
  if (!card) return;
  card.className = `shard ${statusClass}`.trim();
  card.querySelector('span').textContent = text;
}

function shardClass(status) {
  if (status === 'completed') return 'complete';
  if (status === 'retrying') return 'retry';
  if (status === 'running') return 'active';
  if (status === 'failed') return 'failed';
  return '';
}

function renderCountryComparison() {
  const brokenCountries = state.bootstrap.benchmark.broken.countries;
  const fixedMap = new Map(state.bootstrap.benchmark.fixed.countries.map((row) => [row.country, row]));
  const container = byId('countries');
  container.replaceChildren();
  brokenCountries.forEach((left) => {
    const right = fixedMap.get(left.country);
    const leftRate = left.population ? Math.round((left.eligible / left.population) * 100) : 0;
    const rightRate = right?.population ? Math.round((right.eligible / right.population) * 100) : 0;
    const row = create('div', { className: 'country-row' });
    const nameEl = create('span', { text: left.country, className: 'country-name' });
    const barsEl = create('div', { className: 'country-bars' });
    const bar1 = create('div', { className: 'country-bar v1' });
    bar1.style.width = `${Math.max(4, leftRate * 1.2)}px`;
    bar1.title = `v1: ${left.eligible} eligible (${leftRate}%)`;
    const bar2 = create('div', { className: 'country-bar v2' });
    bar2.style.width = `${Math.max(4, rightRate * 1.2)}px`;
    bar2.title = `v2: ${right?.eligible ?? 0} eligible (${rightRate}%)`;
    barsEl.append(bar1, bar2);
    const pct = create('span', { text: `${left.eligible}→${right?.eligible ?? 0}`, className: 'country-pct' });
    row.append(nameEl, barsEl, pct);
    container.append(row);
  });
}

function renderChangedApplicants() {
  const changed = state.compare.changed.slice(0, 14);
  const container = byId('changed');
  container.replaceChildren();
  changed.forEach((item, index) => {
    const button = create('button', { text: item.applicantId, className: `chip ${index === 0 ? 'active' : ''}` });
    button.type = 'button';
    button.addEventListener('click', () => loadTrace(item.applicantId, button));
    container.append(button);
  });
  if (changed[0]) loadTrace(changed[0].applicantId, container.firstElementChild);
}

async function loadTrace(applicantId, button) {
  try {
    all('#changed button').forEach((item) => item.classList.remove('active'));
    button?.classList.add('active');
    byId('traceId').textContent = applicantId;
    const [left, right] = await Promise.all([
      request(`/api/traces/seed-broken/${encodeURIComponent(applicantId)}`),
      request(`/api/traces/seed-fixed/${encodeURIComponent(applicantId)}`),
    ]);
    const grid = create('div', { className: 'trace-columns' });
    grid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:16px;';
    grid.append(renderTraceColumn('v1 · Broken', left), renderTraceColumn('v2 · Corrected', right));
    byId('trace').replaceChildren(grid);
  } catch (error) {
    showError(error);
  }
}

function renderTraceColumn(label, trace) {
  const column = create('section');
  column.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
  const heading = create('h3', { text: `${label} · ${trace.decision}` });
  heading.style.cssText = 'font-size:12px;font-weight:700;color:var(--text-secondary);margin-bottom:8px;';
  column.append(heading);
  trace.trace
    .filter((step) => ['condition', 'branch-condition'].includes(step.type))
    .slice(0, 14)
    .forEach((step) => {
      const failed = step.pass === false;
      const text = step.type === 'branch-condition'
        ? `${step.field}: ${step.matched ? 'Nigeria' : 'not Nigeria'} → branch selected`
        : `${step.field}: ${failed ? 'fail' : 'pass'}${step.reason ? ` · ${step.reason}` : ''}`;
      const stepEl = create('div', { text });
      stepEl.style.cssText = `padding:5px 8px;border-radius:6px;font-size:11px;border:1px solid ${failed ? 'rgba(224,82,82,0.3)' : 'rgba(76,175,133,0.2)'};background:${failed ? 'rgba(224,82,82,0.08)' : 'rgba(76,175,133,0.06)'};color:var(--text-muted);`;
      column.append(stepEl);
    });
  const meta = create('small', { text: `Trace ${trace.traceHash.slice(0, 12)}… · ${trace.referenceSnapshot}` });
  meta.style.cssText = 'font-size:10px;color:var(--text-faint);margin-top:8px;font-family:var(--font-mono);';
  column.append(meta);
  return column;
}

async function publishCorrectedPolicy() {
  if (state.policyDoc.version !== '2-fixed' || !isCorrectedScope(state.policyDoc)) {
    showView('builder');
    switchSection('dashboard');
    toast('Correct the region scope before publishing.');
    await compileCurrentPolicy();
    return;
  }
  try {
    setButtonBusy(byId('publish'), true, 'Publishing…');
    let record = state.bootstrap.published.find((policy) => policy.version === '2-fixed');
    if (!record || record.status !== 'published') {
      const saved = await saveCurrentDraft().catch((error) => { throw error; });
      state.revision = saved.revision;
      state.bootstrap.policies.fixed.hash = saved.hash;
      const published = await request('/api/publish', {
        method: 'POST',
        body: { version: '2-fixed', hash: saved.hash },
      });
      record = { version: '2-fixed', status: published.status, hash: published.hash };
      state.bootstrap.published = state.bootstrap.published.filter((item) => item.version !== '2-fixed');
      state.bootstrap.published.push(record);
      
      // Update cURL snippets with the actual returned production routes!
      if (published.endpoint && byId('curl-evaluate')) {
        byId('curl-evaluate').textContent = `curl -X POST ${published.endpoint} \\
  -H "Authorization: Bearer <token>" \\
  -d '{"applicant": ...}'`;
      }
      if (published.webhookEndpoint && byId('curl-webhook')) {
        byId('curl-webhook').textContent = `curl -X POST ${published.webhookEndpoint} \\
  -H "x-ruletwin-signature: <hmac>" \\
  -d '{"event": ...}'`;
      }
    }
    
    // Explicitly re-fetch audit logs to show the new 'policy.published' event immediately
    const auditRes = await request('/api/audit');
    state.auditEvents = auditRes.events || [];
    renderAudit(state.auditEvents);

    updatePolicyHeader();
    toast(`Published immutable ${record.hash.slice(0, 10)}…`);
  } catch (error) {
    if (error.code === 'POLICY_REVISION_CONFLICT') {
      toast('The draft changed. Reload the workspace before publishing.');
    } else {
      showError(error);
    }
  } finally {
    setButtonBusy(byId('publish'), false);
  }
}

async function evaluateSample() {
  try {
    setButtonBusy(byId('evaluate'), true, 'Evaluating…');
    const result = await request('/api/demo/evaluate', { method: 'POST', body: { applicant: sampleApplicant } });
    byId('responseStatus').textContent = `200 · ${result.decision}`;
    byId('response').textContent = JSON.stringify(
      { decision: result.decision, reasons: result.reasons, policyVersion: result.policyVersion, policyHash: result.policyHash, traceHash: result.traceHash },
      null, 2,
    );
  } catch (error) {
    if (error.code === 'POLICY_NOT_PUBLISHED') toast('Publish the corrected policy first.');
    showApiError(error);
  } finally {
    setButtonBusy(byId('evaluate'), false);
  }
}

async function replayWebhook() {
  try {
    setButtonBusy(byId('webhook'), true, 'Replaying…');
    const result = await request('/api/demo/webhook-replay', { method: 'POST', body: { applicant: sampleApplicant } });
    byId('responseStatus').textContent = '200 · duplicate suppressed';
    byId('response').textContent = JSON.stringify(result, null, 2);
  } catch (error) {
    if (error.code === 'POLICY_NOT_PUBLISHED') toast('Publish the corrected policy first.');
    showApiError(error);
  } finally {
    setButtonBusy(byId('webhook'), false);
  }
}

async function testImmutability() {
  try {
    await request('/api/published/2-fixed/edit', { method: 'POST', body: {} });
    byId('reliabilityText').textContent = 'Unexpected: mutation was accepted.';
  } catch (error) {
    byId('reliabilityText').textContent = `${error.code}: ${error.message}`;
    toast('Published-version immutability enforced by the backend.');
  }
}

async function resetDemo() {
  if (!window.confirm('Reset the seeded policies, runs, datasets, and audit log?')) return;
  try {
    setButtonBusy(byId('reset'), true, 'Resetting…');
    await request('/api/reset', { method: 'POST', body: {} });
    closeRealtime();
    location.reload();
  } catch (error) {
    showError(error);
    setButtonBusy(byId('reset'), false);
  }
}

function renderExecutionEvidence(architecture) {
  const compliance = byId('compliance');
  compliance.replaceChildren();
  const cards = [
    { title: 'Runnable local reference', status: architecture.compliance.localReferenceImplemented ? 'implemented' : 'missing', detail: 'Compiler, persistence, jobs, WebSocket, API, webhook, audit and UI run locally.' },
    { title: 'Sub0 backend', status: architecture.compliance.sub0BackendDeployed ? 'verified' : 'integration required', detail: 'Account-specific Sub0 model/policy/API deployment is not included or claimed.' },
    { title: 'LingoQL deployment', status: architecture.compliance.lingoqlDeploymentVerified ? 'verified' : 'integration required', detail: 'The target topology is documented; account deployment must be completed and evidenced.' },
  ];
  cards.forEach((item) => {
    const card = create('article', { className: 'compliance-card' });
    card.append(
      create('h3', { text: item.title }),
      create('span', { text: item.status, className: item.status.includes('required') ? 'fail' : 'pass' }),
      create('p', { text: item.detail }),
    );
    card.querySelector('p').style.cssText = 'font-size:11.5px;color:var(--text-muted);margin-top:6px;line-height:1.55;';
    compliance.append(card);
  });

  const services = byId('services');
  services.replaceChildren();
  architecture.services.forEach((service) => {
    const card = create('article', { className: 'service-card' });
    card.append(
      create('b', { text: service.name }),
      create('span', { text: service.role }),
    );
    services.append(card);
  });
}

function renderAudit(events) {
  const container = byId('audit');
  container.replaceChildren();
  events.slice(0, 12).forEach((event) => {
    const row = create('div', { className: 'audit-row' });
    row.append(
      create('time', { text: new Date(event.created_at).toLocaleTimeString() }),
      create('span', { text: `${event.resource} · ${event.resource_id}` }),
      create('code', { text: event.type }),
    );
    container.append(row);
  });
  if (!events.length) {
    const p = create('p', { text: 'No audit events yet.' });
    p.style.color = 'var(--text-faint)';
    container.append(p);
  }
}

// ═══════════════════════════════════════════════════════════════
//  HTTP + UTILITIES
// ═══════════════════════════════════════════════════════════════
async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.auth !== false && state.sessionToken) headers.set('authorization', `Bearer ${state.sessionToken}`);
  let body;
  if (Object.hasOwn(options, 'raw')) {
    body = options.raw;
  } else if (Object.hasOwn(options, 'body')) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${apiBase}${path}`, { method: options.method || 'GET', headers, body });
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) {
    const error = new Error(payload?.error?.message || payload?.message || `Request failed with ${response.status}.`);
    error.code = payload?.error?.code || `HTTP_${response.status}`;
    error.details = payload?.error?.details;
    error.correlationId = payload?.correlationId;
    throw error;
  }
  return payload;
}

function create(tag, { text = '', className = '', attributes = {} } = {}) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== '') element.textContent = String(text);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
  return element;
}

function setButtonBusy(button, busy, busyLabel = 'Working…') {
  if (!button) return;
  if (busy) {
    button.dataset.originalLabel = button.textContent;
    button.textContent = busyLabel;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.originalLabel || button.textContent;
    button.disabled = false;
  }
}

function showApiError(error) {
  byId('responseStatus').textContent = error.code || 'Request failed';
  byId('response').textContent = JSON.stringify(
    { error: error.message, code: error.code, correlationId: error.correlationId },
    null, 2,
  );
  showError(error);
}

function showError(error) {
  toast(`${error.code ? `${error.code}: ` : ''}${error.message}`);
}

function showFatal(error) {
  const main = byId('main-content');
  if (!main) return;
  const section = create('section');
  section.style.cssText = 'padding:80px 40px;text-align:center;';
  const heading = create('h1', { text: 'RuleTwin could not load.' });
  heading.style.cssText = 'font-family:var(--font-display);font-size:32px;margin-bottom:16px;';
  const msg = create('p', { text: error.message });
  msg.style.cssText = 'color:var(--text-muted);margin-bottom:24px;';
  const retry = create('button', { text: 'Reload application', className: 'btn-primary' });
  retry.addEventListener('click', () => location.reload());
  section.append(heading, msg, retry);
  main.replaceChildren(section);
}

// Premium toast system
function toast(message, type = '') {
  const container = byId('toast');
  if (!container) return;
  const el = create('div', { text: message, className: `toast ${type}` });
  container.append(el);
  setTimeout(() => {
    el.classList.add('removing');
    setTimeout(() => el.remove(), 200);
  }, 3800);
}

function isCorrectedScope(policy) {
  return Boolean(policy.logic?.all?.some((expression) => expression?.if?.field === 'country' && expression?.then?.field === 'region'));
}

function countExpressions(expression) {
  if (!expression || typeof expression !== 'object') return 0;
  if (Array.isArray(expression.all)) return 1 + expression.all.reduce((sum, child) => sum + countExpressions(child), 0);
  if (Array.isArray(expression.any)) return 1 + expression.any.reduce((sum, child) => sum + countExpressions(child), 0);
  if ('if' in expression) return 1 + countExpressions(expression.if) + countExpressions(expression.then) + countExpressions(expression.else);
  return 1;
}

function titleCase(value) {
  return String(value).replaceAll('_', ' ').replace(/\b\w/g, (character) => character.toUpperCase());
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

// ═══════════════════════════════════════════════════════════════
//  BOOT
// ═══════════════════════════════════════════════════════════════
initCustomCursor();
initHeroCanvas();
initSectionNavigation();
bindTopbarScroll();

// Hero is default — set topbar context immediately
const _topbar = document.getElementById('topbar');
if (_topbar) _topbar.classList.add('on-hero');

await initialise();

async function initialise() {
  try {
    const session = await request('/api/session', { method: 'POST', auth: false, body: {} });
    state.sessionToken = session.token;
    state.bootstrap = await request('/api/bootstrap');
    state.compare = await request('/api/compare');
    
    // Explicitly fetch missing backend APIs to connect them to the frontend UI
    state.architecture = await request('/api/architecture/status');
    const auditRes = await request('/api/audit');
    state.auditEvents = auditRes.events || [];

    selectPolicy('broken', { preserveHistory: false });
    bindSidebarNavigation();
    bindActions();
    bindInspectorTabs();
    populateDatasets();
    renderCountryComparison();
    renderChangedApplicants();
    
    // Pass explicitly fetched data instead of relying on bootstrap payload
    renderExecutionEvidence(state.architecture);
    renderAudit(state.auditEvents);
    
    // Set default cURL snippet display if already published
    const published = state.bootstrap.published.find((p) => p.version === '2-fixed');
    if (published && published.status === 'published') {
      if (byId('curl-evaluate')) {
        byId('curl-evaluate').textContent = `curl -X POST /api/v1/evaluate/eligibility-v2 \\
  -H "Authorization: Bearer <token>" \\
  -d '{"applicant": ...}'`;
      }
      if (byId('curl-webhook')) {
        byId('curl-webhook').textContent = `curl -X POST /api/v1/webhooks/eligibility-v2 \\
  -H "x-ruletwin-signature: <hmac>" \\
  -d '{"event": ...}'`;
      }
    }

    byId('request').textContent = JSON.stringify(sampleApplicant, null, 2);
  } catch (error) {
    showFatal(error);
  }
}
