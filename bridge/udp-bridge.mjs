#!/usr/bin/env node
/**
 * Spatial UDP Tracker — SensaGram (Port 8080) + Unreal Engine (Port 7777) + Live 3D Web Dashboard (Port 8082)
 *
 * Pure Node.js (zero external dependencies) server that:
 *  1. Listens on UDP port 8080 for SensaGram packets (android.location, android.sensor.pressure,
 *     android.sensor.orientation, android.sensor.rotation_vector) and custom beacon/CSV packets.
 *  2. Auto-anchors the 3D building origin (0,0,0) on the first live GPS fix so your real phone
 *     immediately appears inside the 3D building and terrain!
 *  3. Forwards full-rate (up to 50 Hz) fused 3D target JSON packets (with Unreal cm ueX/ueY/ueZ)
 *     over UDP to Unreal Engine (default 127.0.0.1:7777).
 *  4. Serves a Stitch-styled live 3D Terrain & Cutaway Building Visualization with your Phone's
 *     Live GPS HUD directly at http://localhost:8082/ AND relays live WebSocket updates on ws://0.0.0.0:8082.
 */

import dgram from 'node:dgram';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const clean = arg.replace(/^--/, '');
    const [k, v] = clean.split('=');
    return [k, v === undefined ? true : v];
  })
);

const UDP_LISTEN_PORT = Number(args['udp-port'] ?? 8080);
const WS_PORT = Number(args['ws-port'] ?? 8082); // 8082 keeps 8081 free for Expo Metro
const WS_BROADCAST_MIN_MS = Number(args['ws-throttle-ms'] ?? 60);
let unrealHost = String(args['unreal-host'] ?? '127.0.0.1');
let unrealPort = Number(args['unreal-port'] ?? 7777);
const SIMULATE = Boolean(args['simulate']);

const origin = {
  lat: Number(args['origin-lat'] ?? 37.422),
  lon: Number(args['origin-lon'] ?? -122.0841),
  alt: Number(args['origin-alt'] ?? 10.0),
  floorHeightM: Number(args['floor-height'] ?? 3.6),
  floors: Number(args['floors'] ?? 4),
  seaLevelPressureHpa: 1013.25,
};
let originAutoLocked = Boolean(args['origin-lat']);

const EARTH_RADIUS_M = 6378137;
const PALETTE = ['#FACC15', '#7BD0FF', '#4ADE80', '#F97316', '#A855F7', '#EC4899'];

function pickColor(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

function pressureToAltM(hpa, refHpa = 1013.25) {
  if (!Number.isFinite(hpa) || hpa <= 0) return 0;
  return 44330 * (1 - Math.pow(hpa / refHpa, 0.190294957));
}

function wgs84ToLocal3D(lat, lon, alt, relAltOverride) {
  const dLat = ((lat - origin.lat) * Math.PI) / 180;
  const dLon = ((lon - origin.lon) * Math.PI) / 180;
  const meanLat = (origin.lat * Math.PI) / 180;
  const east = dLon * EARTH_RADIUS_M * Math.cos(meanLat);
  const north = dLat * EARTH_RADIUS_M;
  const up = typeof relAltOverride === 'number' ? relAltOverride : alt - origin.alt;

  return {
    x: Number(east.toFixed(3)),
    y: Number(up.toFixed(3)),
    z: Number((-north).toFixed(3)),
    ueX: Number((east * 100).toFixed(1)),
    ueY: Number((-north * 100).toFixed(1)),
    ueZ: Number((up * 100).toFixed(1)),
    floor: Math.max(
      1,
      Math.min(origin.floors, Math.floor(Math.max(0, up) / origin.floorHeightM) + 1)
    ),
  };
}

const targets = new Map();
const lastWsBroadcastById = new Map();
let totalPackets = 0;
let lastRawBroadcast = 0;
let lastSenderIp = '';
let lastRawSample = '';
let lastSensorTypes = new Set();

// ---------------------------------------------------------------------------
// Live 3D Visualization Dashboard HTML (served at http://localhost:8082/)
// ---------------------------------------------------------------------------
function getDashboardHtml(lanIp) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Spatial UDP 3D — Live Phone GPS Visualization</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: #090D16; color: #DFE2EF; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
  #canvas-wrap { position: fixed; inset: 0; }
  #labels { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }
  .tag {
    position: absolute; transform: translate(-50%, -140%);
    padding: 5px 9px; border-radius: 8px; font-size: 12px; font-weight: 800;
    color: #DFE2EF; background: rgba(20, 25, 35, 0.92); border: 1.5px solid #FACC15;
    white-space: nowrap; font-variant-numeric: tabular-nums; box-shadow: 0 4px 16px rgba(0,0,0,0.6);
  }
  .tag .sub { color: #B8C0D2; font-family: monospace; font-weight: 500; margin-left: 6px; font-size: 11px; }
  .tag .gps { display: block; color: #7BD0FF; font-family: monospace; font-size: 10px; margin-top: 2px; font-weight: 600; }

  .hud-top {
    position: fixed; top: 14px; left: 14px; width: 370px; max-width: calc(100vw - 90px);
    background: rgba(20, 25, 35, 0.92); border: 1px solid #323846; border-radius: 12px; padding: 14px;
    backdrop-filter: blur(8px); z-index: 10;
  }
  .hud-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .brand { font-size: 15px; font-weight: 800; letter-spacing: 1px; color: #DFE2EF; }
  .pill { font-size: 10px; font-weight: 800; padding: 3px 9px; border-radius: 999px; letter-spacing: 0.6px; }
  .pill-live { background: #14532D; color: #DCFCE7; }
  .pill-wait { background: #252B3A; color: #FACC15; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .cell { background: #0A0E17; border: 1px solid #252B3A; border-radius: 8px; padding: 8px 10px; }
  .cell.full { grid-column: span 2; }
  .k { font-size: 9px; font-weight: 700; color: #8D909D; letter-spacing: 0.7px; text-transform: uppercase; }
  .v { font-family: monospace; font-size: 13px; font-weight: 700; margin-top: 3px; font-variant-numeric: tabular-nums; }
  .gold { color: #FACC15; }
  .cyan { color: #7BD0FF; }
  .green { color: #4ADE80; }
  .hint { margin-top: 10px; font-size: 11px; color: #B8C0D2; line-height: 1.45; border-top: 1px solid #252B3A; padding-top: 8px; }
  .hint code { color: #FACC15; font-family: monospace; }
  .btn-row { display: flex; gap: 8px; margin-top: 10px; }
  .btn {
    flex: 1; padding: 8px 10px; border-radius: 8px; border: 1px solid #323846;
    background: #1C212E; color: #DFE2EF; font-size: 11px; font-weight: 700; cursor: pointer;
  }
  .btn.gold-btn { background: #FACC15; color: #231B00; border-color: #FACC15; }

  .floors {
    position: fixed; right: 14px; top: 14px; display: flex; flex-direction: column; gap: 6px;
    background: rgba(20, 25, 35, 0.92); border: 1px solid #323846; border-radius: 12px; padding: 6px; z-index: 10;
  }
  .fbtn {
    width: 44px; height: 38px; border-radius: 8px; border: none; background: transparent;
    color: #B8C0D2; font-weight: 800; font-size: 12px; cursor: pointer;
  }
  .fbtn.active { background: #FACC15; color: #231B00; }

  .targets-bar {
    position: fixed; left: 14px; right: 14px; bottom: 14px; display: flex; gap: 10px;
    overflow-x: auto; z-index: 10; pointer-events: auto;
  }
  .tcard {
    background: rgba(20, 25, 35, 0.92); border: 1.5px solid #323846; border-radius: 12px;
    padding: 10px 14px; min-width: 240px; cursor: pointer;
  }
  .tcard.locked { border-color: #FACC15; background: rgba(28, 33, 46, 0.96); }
  .tname { font-size: 13px; font-weight: 800; display: flex; align-items: center; gap: 7px; }
  .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
  .tmeta { font-family: monospace; font-size: 11px; color: #7BD0FF; margin-top: 3px; }
</style>
</head>
<body>
<div id="canvas-wrap"></div>
<div id="labels"></div>

<div class="hud-top">
  <div class="hud-head">
    <div class="brand">SPATIAL UDP 3D · LIVE GPS</div>
    <div id="status-pill" class="pill pill-wait">LISTENING :${UDP_LISTEN_PORT}</div>
  </div>
  <div class="grid">
    <div class="cell full">
      <div class="k">PHONE GPS (LAT, LON)</div>
      <div id="gps-latlon" class="v gold">Waiting for SensaGram UDP packet...</div>
    </div>
    <div class="cell">
      <div class="k">ALTITUDE / FLOOR</div>
      <div id="gps-alt" class="v gold">—</div>
    </div>
    <div class="cell">
      <div class="k">BAROMETER / HEADING</div>
      <div id="gps-baro" class="v cyan">—</div>
    </div>
    <div class="cell">
      <div class="k">LOCAL 3D METERS (X, Y, Z)</div>
      <div id="gps-local" class="v">—</div>
    </div>
    <div class="cell">
      <div class="k">UNREAL ENGINE (cm)</div>
      <div id="gps-unreal" class="v cyan">—</div>
    </div>
    <div class="cell">
      <div class="k">PACKETS RECEIVED</div>
      <div id="pkt-count" class="v green">0</div>
    </div>
    <div class="cell">
      <div class="k">UNREAL FORWARD</div>
      <div id="ue-target" class="v">${unrealHost}:${unrealPort}</div>
    </div>
  </div>
  <div class="btn-row">
    <button id="btn-recenter" class="btn gold-btn">Anchor Origin Here</button>
    <button id="btn-xray" class="btn">X-Ray: ON</button>
  </div>
  <div class="hint">
    In <b>SensaGram</b> set Remote Address to <code>${lanIp}</code>, Port <code>${UDP_LISTEN_PORT}</code>,
    enable <b>GPS/Location</b> + <b>Pressure</b>, and start streaming.
    <div id="raw-debug" style="margin-top:6px;color:#7BD0FF;font-family:monospace;font-size:10px;word-break:break-all;"></div>
  </div>
</div>

<div class="floors">
  <button class="fbtn active" data-floor="all">ALL</button>
  <button class="fbtn" data-floor="1">F1</button>
  <button class="fbtn" data-floor="2">F2</button>
  <button class="fbtn" data-floor="3">F3</button>
  <button class="fbtn" data-floor="4">F4</button>
</div>

<div id="targets-bar" class="targets-bar"></div>

<script type="importmap">
{
  "imports": {
    "three": "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/"
  }
}
</script>
<script type="module">
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const wrap = document.getElementById('canvas-wrap');
const labelsEl = document.getElementById('labels');
const targetsBar = document.getElementById('targets-bar');

const scene = new THREE.Scene();
scene.background = new THREE.Color('#090D16');
scene.fog = new THREE.FogExp2('#090D16', 0.008);

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.2, 600);
camera.position.set(27, 21, 29);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
wrap.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.49;
controls.target.set(0, 5.2, 0);

scene.add(new THREE.AmbientLight('#8AB4F8', 0.65));
const dl = new THREE.DirectionalLight('#DFE2EF', 1.2); dl.position.set(28, 46, 22); scene.add(dl);
const rl = new THREE.DirectionalLight('#7BD0FF', 0.65); rl.position.set(-30, 18, -24); scene.add(rl);

// Terrain
const tGeo = new THREE.PlaneGeometry(140, 140, 64, 64);
tGeo.rotateX(-Math.PI / 2);
const pos = tGeo.attributes.position;
for (let i = 0; i < pos.count; i++) {
  const x = pos.getX(i), z = pos.getZ(i);
  const padDist = Math.max(0, Math.abs(x) - 16, Math.abs(z) - 12);
  const blend = Math.min(1, padDist / 16);
  pos.setY(i, (Math.sin(x * 0.085) * Math.cos(z * 0.075) * 4.4 + Math.sin((x + z) * 0.04) * 3.1) * blend - 0.08);
}
tGeo.computeVertexNormals();
scene.add(new THREE.Mesh(tGeo, new THREE.MeshStandardMaterial({ color: '#0F1726', roughness: 0.92, flatShading: true })));
const wire = new THREE.Mesh(tGeo, new THREE.MeshBasicMaterial({ color: '#1E3A5F', wireframe: true, transparent: true, opacity: 0.36 }));
wire.position.y = 0.03; scene.add(wire);
scene.add(new THREE.GridHelper(120, 40, '#00A6E0', '#141923'));

// 4-story cutaway building
const FLOOR_H = 3.6, BLDG_W = 24, BLDG_D = 16;
const floorGroups = [], edgeMats = [];
for (let f = 0; f < 4; f++) {
  const fg = new THREE.Group(), yBase = f * FLOOR_H;
  const slab = new THREE.Mesh(new THREE.BoxGeometry(BLDG_W, 0.22, BLDG_D), new THREE.MeshStandardMaterial({ color: '#1C212E', transparent: true, opacity: 0.5 }));
  slab.position.y = yBase + 0.11; fg.add(slab);
  const em = new THREE.LineBasicMaterial({ color: '#7BD0FF', transparent: true, opacity: 0.52 });
  edgeMats.push(em);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(BLDG_W, FLOOR_H, BLDG_D)), em);
  edges.position.y = yBase + FLOOR_H / 2; fg.add(edges);
  const wMat = new THREE.MeshPhysicalMaterial({ color: '#7BD0FF', transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false });
  const fb = new THREE.PlaneGeometry(BLDG_W, FLOOR_H - 0.25);
  const fw = new THREE.Mesh(fb, wMat); fw.position.set(0, yBase + FLOOR_H / 2, BLDG_D / 2); fg.add(fw);
  const bw = new THREE.Mesh(fb, wMat); bw.position.set(0, yBase + FLOOR_H / 2, -BLDG_D / 2); fg.add(bw);
  const sg = new THREE.PlaneGeometry(BLDG_D, FLOOR_H - 0.25);
  const lw = new THREE.Mesh(sg, wMat); lw.rotation.y = Math.PI / 2; lw.position.set(-BLDG_W / 2, yBase + FLOOR_H / 2, 0); fg.add(lw);
  const rw = new THREE.Mesh(sg, wMat); rw.rotation.y = Math.PI / 2; rw.position.set(BLDG_W / 2, yBase + FLOOR_H / 2, 0); fg.add(rw);
  const shaft = new THREE.Mesh(new THREE.BoxGeometry(3.4, FLOOR_H, 3.4), new THREE.MeshBasicMaterial({ color: '#00A6E0', wireframe: true, transparent: true, opacity: 0.38 }));
  shaft.position.set(0, yBase + FLOOR_H / 2, 0); fg.add(shaft);
  scene.add(fg); floorGroups.push(fg);
}

let activeFloor = null, xray = true, lockedId = null;
const stateMap = new Map(), meshes = new Map();

function applyBuilding() {
  floorGroups.forEach((fg, idx) => {
    const fl = idx + 1;
    edgeMats[idx].color.set(activeFloor === fl ? '#FACC15' : '#7BD0FF');
    fg.traverse((o) => {
      if (!o.material) return;
      if (activeFloor !== null && fl > activeFloor) o.material.opacity = 0.04;
      else if (activeFloor !== null && fl === activeFloor) o.material.opacity = xray ? 0.24 : 0.48;
      else o.material.opacity = xray ? 0.14 : 0.34;
    });
  });
}

document.querySelectorAll('.fbtn').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('.fbtn').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    activeFloor = b.dataset.floor === 'all' ? null : Number(b.dataset.floor);
    applyBuilding();
  });
});

document.getElementById('btn-xray').addEventListener('click', (e) => {
  xray = !xray;
  e.target.textContent = xray ? 'X-Ray: ON' : 'X-Ray: OFF';
  applyBuilding();
});

function upsertVisual(t) {
  stateMap.set(t.id, t);
  let item = meshes.get(t.id);
  if (!item) {
    const col = new THREE.Color(t.color || '#FACC15');
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.SphereGeometry(0.6, 20, 20), new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.95 })));
    const halo = new THREE.Mesh(new THREE.RingGeometry(0.85, 1.18, 28), new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.88 }));
    halo.rotation.x = -Math.PI / 2; root.add(halo);
    scene.add(root);
    const drop = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]), new THREE.LineDashedMaterial({ color: col, dashSize: 0.35, gapSize: 0.25 }));
    scene.add(drop);
    const trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.9 }));
    scene.add(trail);
    const label = document.createElement('div');
    label.className = 'tag'; label.style.borderColor = t.color || '#FACC15';
    labelsEl.appendChild(label);
    item = { root, halo, drop, trail, label };
    meshes.set(t.id, item);
  }
  const x = Math.max(-65, Math.min(65, t.x || 0));
  const y = Math.max(0.45, Math.min(40, t.y || 1.2));
  const z = Math.max(-65, Math.min(65, t.z || 0));
  item.root.position.set(x, y, z);
  const dp = item.drop.geometry.attributes.position;
  dp.setXYZ(0, x, 0.05, z); dp.setXYZ(1, x, y, z); dp.needsUpdate = true; item.drop.computeLineDistances();
  if (Array.isArray(t.trail) && t.trail.length > 1) {
    item.trail.geometry.dispose();
    item.trail.geometry = new THREE.BufferGeometry().setFromPoints(t.trail.map((p) => new THREE.Vector3(Math.max(-65, Math.min(65, p.x)), Math.max(0.35, Math.min(40, p.y)), Math.max(-65, Math.min(65, p.z)))));
  }
  item.label.innerHTML = t.callsign + '<span class="sub">F' + t.floor + ' · ' + y.toFixed(1) + 'm</span><span class="gps">' + t.lat.toFixed(6) + ', ' + t.lon.toFixed(6) + '</span>';
  renderHud();
}

function renderHud() {
  const all = Array.from(stateMap.values());
  const primary = (lockedId && stateMap.get(lockedId)) || all.find((t) => t.source === 'sensagram') || all.find((t) => t.source === 'beacon') || all[0];
  if (primary) {
    const pill = document.getElementById('status-pill');
    pill.textContent = primary.source.toUpperCase() + ' LIVE';
    pill.className = 'pill pill-live';
    document.getElementById('gps-latlon').textContent = primary.lat.toFixed(6) + ', ' + primary.lon.toFixed(6);
    document.getElementById('gps-alt').textContent = primary.alt.toFixed(1) + 'm · Floor F' + primary.floor;
    document.getElementById('gps-baro').textContent = (primary.pressureHpa ? primary.pressureHpa.toFixed(1) + ' hPa' : 'GPS') + ' · ' + Math.round(primary.heading || 0) + '°';
    document.getElementById('gps-local').textContent = primary.x.toFixed(1) + ', ' + primary.y.toFixed(1) + ', ' + primary.z.toFixed(1);
    document.getElementById('gps-unreal').textContent = Math.round(primary.ueX) + ', ' + Math.round(primary.ueY) + ', ' + Math.round(primary.ueZ);
  }
  targetsBar.innerHTML = all.map((t) =>
    '<div class="tcard ' + (lockedId === t.id ? 'locked' : '') + '" data-id="' + t.id + '">' +
      '<div class="tname"><span class="dot" style="background:' + (t.color || '#FACC15') + '"></span>' + t.callsign + (lockedId === t.id ? ' ◎' : '') + '</div>' +
      '<div class="tmeta">F' + t.floor + ' · ' + t.lat.toFixed(5) + ', ' + t.lon.toFixed(5) + '</div>' +
    '</div>'
  ).join('');
  targetsBar.querySelectorAll('.tcard').forEach((c) => {
    c.addEventListener('click', () => { lockedId = lockedId === c.dataset.id ? null : c.dataset.id; renderHud(); });
  });
}

const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
ws.onmessage = (ev) => {
  try {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'snapshot') (msg.targets || []).forEach(upsertVisual);
    if (msg.type === 'target' && msg.target) {
      document.getElementById('pkt-count').textContent = String(msg.totalPackets || 0);
      upsertVisual(msg.target);
    }
    if (msg.type === 'raw_stats') {
      document.getElementById('pkt-count').textContent = String(msg.totalPackets || 0);
      const dbg = document.getElementById('raw-debug');
      if (dbg) dbg.textContent = 'RX ' + msg.lastSender + ': ' + (msg.lastRaw || '').slice(0, 140);
    }
  } catch {}
};

document.getElementById('btn-recenter').addEventListener('click', () => {
  const all = Array.from(stateMap.values());
  const p = (lockedId && stateMap.get(lockedId)) || all[0];
  if (p && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'config', origin: { lat: p.lat, lon: p.lon, alt: p.alt } }));
  }
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const proj = new THREE.Vector3(), clock = new THREE.Clock();
(function animate() {
  requestAnimationFrame(animate);
  const el = clock.getElapsedTime();
  if (lockedId && meshes.has(lockedId)) controls.target.lerp(meshes.get(lockedId).root.position, 0.08);
  controls.update();
  for (const [, item] of meshes.entries()) {
    item.halo.scale.setScalar(1 + Math.sin(el * 4.2) * 0.22);
    proj.copy(item.root.position); proj.y += 1.05; proj.project(camera);
    if (proj.z > 1) item.label.style.display = 'none';
    else {
      item.label.style.display = 'block';
      item.label.style.left = (proj.x * 0.5 + 0.5) * window.innerWidth + 'px';
      item.label.style.top = (-proj.y * 0.5 + 0.5) * window.innerHeight + 'px';
    }
  }
  renderer.render(scene, camera);
})();
</script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency RFC 6455 WebSocket Server
// ---------------------------------------------------------------------------
const wsClients = new Set();

function encodeWsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeWsFrames(buffer, onText) {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const byte1 = buffer[offset];
    const byte2 = buffer[offset + 1];
    const opcode = byte1 & 0x0f;
    const masked = (byte2 & 0x80) !== 0;
    let payloadLen = byte2 & 0x7f;
    let headerLen = 2;

    if (payloadLen === 126) {
      if (offset + 4 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (payloadLen === 127) {
      if (offset + 10 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(offset + 2));
      headerLen = 10;
    }

    const maskLen = masked ? 4 : 0;
    const frameLen = headerLen + maskLen + payloadLen;
    if (offset + frameLen > buffer.length) break;

    if (opcode === 0x08) return { remaining: Buffer.alloc(0), closed: true };

    if (opcode === 0x01) {
      const payload = Buffer.alloc(payloadLen);
      const dataStart = offset + headerLen + maskLen;
      if (masked) {
        const mask = buffer.subarray(offset + headerLen, offset + headerLen + 4);
        for (let i = 0; i < payloadLen; i++) payload[i] = buffer[dataStart + i] ^ mask[i % 4];
      } else {
        buffer.copy(payload, 0, dataStart, dataStart + payloadLen);
      }
      onText(payload.toString('utf8'));
    }
    offset += frameLen;
  }
  return { remaining: buffer.subarray(offset), closed: false };
}

function broadcastWs(obj) {
  if (wsClients.size === 0) return;
  const frame = encodeWsFrame(JSON.stringify(obj));
  for (const socket of wsClients) {
    if (!socket.destroyed) socket.write(frame);
  }
}

function getLanIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(nets)) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  return ips;
}

const httpServer = http.createServer((req, res) => {
  if (req.url === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        service: 'spatial-udp-bridge',
        udpListenPort: UDP_LISTEN_PORT,
        wsPort: WS_PORT,
        unrealTarget: `${unrealHost}:${unrealPort}`,
        origin,
        originAutoLocked,
        activeTargets: targets.size,
        totalPackets,
        seenSensors: Array.from(lastSensorTypes),
      })
    );
    return;
  }
  const lanIp = getLanIps()[0] || '192.168.12.190';
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(getDashboardHtml(lanIp));
});

httpServer.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n')
  );

  wsClients.add(socket);
  socket.write(
    encodeWsFrame(
      JSON.stringify({
        type: 'snapshot',
        origin,
        unrealTarget: { host: unrealHost, port: unrealPort },
        targets: Array.from(targets.values()),
      })
    )
  );

  let pending = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    const res = decodeWsFrames(pending, (msg) => handleWsIncoming(msg));
    pending = res.remaining;
    if (res.closed) {
      wsClients.delete(socket);
      socket.end();
    }
  });

  const cleanup = () => wsClients.delete(socket);
  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

// ---------------------------------------------------------------------------
// UDP Receiver (SensaGram Port 8080 + Beacon) + Unreal Engine Forwarder
// ---------------------------------------------------------------------------
const udpServer = dgram.createSocket('udp4');
const unrealForwardSocket = dgram.createSocket('udp4');

function forwardToUnreal(target) {
  const payload = JSON.stringify({
    protocol: 'spatial-udp-v1',
    id: target.id,
    callsign: target.callsign,
    lat: target.lat,
    lon: target.lon,
    alt: target.alt,
    relAlt: target.relAlt,
    x: target.x,
    y: target.y,
    z: target.z,
    ueX: target.ueX,
    ueY: target.ueY,
    ueZ: target.ueZ,
    floor: target.floor,
    heading: target.heading,
    speed: target.speed,
    source: target.source,
    timestamp: target.updatedAt,
  });
  const buf = Buffer.from(payload, 'utf8');
  unrealForwardSocket.send(buf, 0, buf.length, unrealPort, unrealHost, () => {});
}

function upsertTarget(id, patch) {
  // Auto-anchor building origin on the very first real GPS fix!
  if (
    !originAutoLocked &&
    patch.source !== 'sim' &&
    typeof patch.lat === 'number' &&
    typeof patch.lon === 'number' &&
    Math.abs(patch.lat) > 0.0001
  ) {
    originAutoLocked = true;
    origin.lat = Number(patch.lat.toFixed(6));
    origin.lon = Number(patch.lon.toFixed(6));
    if (typeof patch.alt === 'number') origin.alt = Number(patch.alt.toFixed(1));
    console.log(`[ORIGIN AUTO-LOCKED] Anchored 3D building to live GPS: ${origin.lat}, ${origin.lon}, ${origin.alt}m`);
  }

  const existing = targets.get(id) ?? {
    id,
    callsign: patch.callsign || `UNIT-${id.slice(-4).toUpperCase()}`,
    color: patch.source === 'sensagram' ? '#FACC15' : pickColor(id),
    lat: origin.lat,
    lon: origin.lon,
    alt: origin.alt,
    relAlt: 1.4,
    x: 0,
    y: 1.4,
    z: 0,
    ueX: 0,
    ueY: 0,
    ueZ: 140,
    floor: 1,
    heading: 0,
    speed: 0,
    pressureHpa: undefined,
    basePressureHpa: undefined,
    accuracy: undefined,
    source: patch.source || 'udp',
    updatedAt: Date.now(),
    trail: [],
  };

  const merged = { ...existing, ...patch, updatedAt: Date.now() };

  let relAlt = merged.relAlt;
  if (typeof merged.pressureHpa === 'number') {
    if (typeof merged.basePressureHpa !== 'number') {
      merged.basePressureHpa = merged.pressureHpa;
    }
    const baroDeltaM =
      pressureToAltM(merged.pressureHpa, origin.seaLevelPressureHpa) -
      pressureToAltM(merged.basePressureHpa, origin.seaLevelPressureHpa);
    relAlt = Number((baroDeltaM + 1.4).toFixed(2));
  } else if (typeof patch.relAlt === 'number') {
    relAlt = patch.relAlt;
  } else if (typeof patch.alt === 'number') {
    relAlt = Number((patch.alt - origin.alt + 1.4).toFixed(2));
  }
  merged.relAlt = relAlt;

  const local = wgs84ToLocal3D(merged.lat, merged.lon, merged.alt, merged.relAlt);
  merged.x = local.x;
  merged.y = local.y;
  merged.z = local.z;
  merged.ueX = local.ueX;
  merged.ueY = local.ueY;
  merged.ueZ = local.ueZ;
  merged.floor = local.floor;

  const last = merged.trail[merged.trail.length - 1];
  if (!last || Math.hypot(last.x - merged.x, last.y - merged.y, last.z - merged.z) > 0.3) {
    merged.trail = [...merged.trail.slice(-119), { x: merged.x, y: merged.y, z: merged.z }];
  }

  targets.set(id, merged);
  forwardToUnreal(merged);

  const now = Date.now();
  const lastSent = lastWsBroadcastById.get(id) ?? 0;
  if (now - lastSent >= WS_BROADCAST_MIN_MS) {
    lastWsBroadcastById.set(id, now);
    broadcastWs({ type: 'target', target: merged, origin, totalPackets });
  }
}

function ingestTelemetryPacket(packet, senderKey) {
  totalPackets += 1;
  const sensorType = typeof packet.type === 'string' ? packet.type.toLowerCase() : '';
  if (sensorType) lastSensorTypes.add(sensorType);

  if (
    sensorType.includes('location') ||
    sensorType.includes('gps') ||
    (typeof packet.latitude === 'number' && typeof packet.longitude === 'number')
  ) {
    const id = String(packet.id || packet.deviceId || `sg-${senderKey}`);
    upsertTarget(id, {
      callsign: packet.callsign || `PHONE-${senderKey.split('.').pop()}`,
      lat: Number(packet.latitude ?? packet.lat),
      lon: Number(packet.longitude ?? packet.lon),
      alt: Number(packet.altitude ?? packet.alt ?? origin.alt),
      speed: Number(packet.speed ?? 0),
      heading: typeof packet.bearing === 'number' ? packet.bearing : Number(packet.heading ?? 0),
      accuracy: typeof packet.accuracy === 'number' ? packet.accuracy : undefined,
      source: 'sensagram',
    });
    return;
  }

  if (sensorType.includes('pressure') && Array.isArray(packet.values) && packet.values.length > 0) {
    const id = String(packet.id || packet.deviceId || `sg-${senderKey}`);
    upsertTarget(id, {
      callsign: packet.callsign || `PHONE-${senderKey.split('.').pop()}`,
      pressureHpa: Number(packet.values[0]),
      source: 'sensagram',
    });
    return;
  }

  if (
    (sensorType.includes('orientation') || sensorType.includes('rotation_vector')) &&
    Array.isArray(packet.values) &&
    packet.values.length >= 1
  ) {
    const id = String(packet.id || packet.deviceId || `sg-${senderKey}`);
    let headingDeg = Number(packet.values[0]);
    if (sensorType.includes('rotation_vector') && packet.values.length >= 3) {
      const [qx, qy, qz, qw = Math.sqrt(Math.max(0, 1 - qx * qx - qy * qy - qz * qz))] =
        packet.values;
      const siny = 2 * (qw * qz + qx * qy);
      const cosy = 1 - 2 * (qy * qy + qz * qz);
      headingDeg = ((Math.atan2(siny, cosy) * 180) / Math.PI + 360) % 360;
    }
    const existing = targets.get(id);
    if (existing) upsertTarget(id, { heading: Number(headingDeg.toFixed(1)), source: 'sensagram' });
    return;
  }

  if (typeof packet.lat === 'number' && typeof packet.lon === 'number') {
    const id = String(packet.id || packet.deviceId || `beacon-${senderKey}`);
    upsertTarget(id, {
      callsign: packet.callsign || `BEACON-${id.slice(-3).toUpperCase()}`,
      lat: Number(packet.lat),
      lon: Number(packet.lon),
      alt: Number(packet.alt ?? origin.alt),
      relAlt: typeof packet.relAlt === 'number' ? packet.relAlt : undefined,
      pressureHpa: typeof packet.pressureHpa === 'number' ? packet.pressureHpa : undefined,
      heading: Number(packet.heading ?? 0),
      speed: Number(packet.speed ?? 0),
      accuracy: typeof packet.accuracy === 'number' ? packet.accuracy : undefined,
      source: packet.source || 'beacon',
    });
  }
}

function handleWsIncoming(raw) {
  try {
    const msg = JSON.parse(raw);
    if (msg.type === 'beacon' && msg.payload) {
      ingestTelemetryPacket(msg.payload, msg.payload.id || 'mobile-ws');
    } else if (msg.type === 'config') {
      if (msg.origin) {
        Object.assign(origin, msg.origin);
        originAutoLocked = true;
      }
      if (msg.unrealHost) unrealHost = String(msg.unrealHost);
      if (msg.unrealPort) unrealPort = Number(msg.unrealPort);
      broadcastWs({
        type: 'config_ack',
        origin,
        unrealTarget: { host: unrealHost, port: unrealPort },
      });
    }
  } catch {}
}

udpServer.on('message', (msg, rinfo) => {
  const text = msg.toString('utf8').trim();
  if (!text) return;
  lastSenderIp = rinfo.address;
  lastRawSample = text;
  if (totalPackets < 5) {
    console.log(`[UDP RAW #${totalPackets + 1}] from ${rinfo.address}:${rinfo.port} -> ${text.slice(0, 220)}`);
  }
  try {
    ingestTelemetryPacket(JSON.parse(text), rinfo.address);
  } catch {
    totalPackets += 1;
    const parts = text.split(',').map((s) => s.trim());
    if (parts.length >= 4 && !Number.isNaN(Number(parts[1]))) {
      ingestTelemetryPacket(
        {
          id: parts[0] || `csv-${rinfo.address}`,
          lat: Number(parts[1]),
          lon: Number(parts[2]),
          alt: Number(parts[3]),
          heading: Number(parts[4] ?? 0),
        },
        rinfo.address
      );
    }
  }
  const now = Date.now();
  if (now - lastRawBroadcast >= 250) {
    lastRawBroadcast = now;
    broadcastWs({
      type: 'raw_stats',
      totalPackets,
      lastSender: lastSenderIp,
      lastRaw: lastRawSample.slice(0, 200),
      seenSensors: Array.from(lastSensorTypes),
    });
  }
});

function startSimulator() {
  const start = Date.now();
  setInterval(() => {
    const mToLat = (m) => origin.lat + (m / EARTH_RADIUS_M) * (180 / Math.PI);
    const mToLon = (m) =>
      origin.lon +
      (m / (EARTH_RADIUS_M * Math.cos((origin.lat * Math.PI) / 180))) * (180 / Math.PI);
    const t = (Date.now() - start) / 1000;
    const sims = [
      { id: 'sim-alpha', callsign: 'ALPHA-1', e: Math.sin(t * 0.45) * 11, n: Math.cos(t * 0.35) * 7, u: ((Math.sin(t * 0.14) + 1) / 2) * 12.2 + 1.0, h: (t * 40) % 360, s: 1.6 },
      { id: 'sim-bravo', callsign: 'BRAVO-2', e: Math.cos(t * 0.3) * 20, n: Math.sin(t * 0.3) * 14, u: 1.2 + Math.max(0, Math.sin(t * 0.25)) * 3.8, h: (t * 28 + 90) % 360, s: 2.1 },
      { id: 'sim-charlie', callsign: 'CHARLIE-3', e: Math.sin(t * 0.55 + 1.4) * 9, n: Math.sin(t * 0.28) * 6, u: 8.4 + Math.sin(t * 0.2) * 3.6, h: (t * 50 + 180) % 360, s: 1.3 },
    ];
    for (const s of sims) {
      upsertTarget(s.id, {
        callsign: s.callsign,
        lat: mToLat(s.n),
        lon: mToLon(s.e),
        alt: origin.alt + s.u,
        relAlt: Number(s.u.toFixed(2)),
        heading: Number(s.h.toFixed(1)),
        speed: s.s,
        source: 'sim',
      });
    }
  }, 180);
}

udpServer.bind(UDP_LISTEN_PORT, '0.0.0.0', () => {
  httpServer.listen(WS_PORT, '0.0.0.0', () => {
    const ips = getLanIps();
    console.log('\n=======================================================');
    console.log(' Spatial UDP 3D — SensaGram & Unreal Engine Bridge');
    console.log('=======================================================');
    console.log(` SensaGram UDP Receiver       : 0.0.0.0:${UDP_LISTEN_PORT}`);
    console.log(` Live 3D Web Dashboard (PC)   : http://localhost:${WS_PORT}`);
    console.log(` WebSocket Relay (Expo Go)    : ws://${ips[0] || 'localhost'}:${WS_PORT}`);
    console.log(` Unreal Engine UDP Forward    : ${unrealHost}:${unrealPort}`);
    if (ips.length > 0) {
      console.log('\n Point SensaGram on your phone to:');
      for (const ip of ips) {
        console.log(`   -> Remote Address: ${ip}   Remote Port: ${UDP_LISTEN_PORT}`);
      }
    }
    if (SIMULATE) {
      console.log('\n [SIMULATOR ACTIVE] Streaming 3 multi-floor 3D targets...');
      startSimulator();
    }
    console.log('=======================================================\n');
  });
});
