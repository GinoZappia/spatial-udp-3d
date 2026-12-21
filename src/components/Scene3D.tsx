import React, { useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import {
  WebView as RNWebView,
  type WebViewMessageEvent,
  type WebViewProps,
} from 'react-native-webview';
import type { GeoOrigin, TargetState } from '../lib/geo';
import { stitch } from '../theme/stitchTokens';

export type Map3DMode = 'google3d' | 'osm3d' | 'cutaway';
export type Nav3DMode = 'pan' | 'orbit';

export interface Map3DStatus {
  mode: Map3DMode;
  activeLayer: 'google3d' | 'osm3d' | 'cutaway' | 'glb';
  state: 'ready' | 'loading' | 'fallback' | 'error';
  detail: string;
}

interface WebViewHandle {
  postMessage: (data: string) => void;
}

const WebView = RNWebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.Ref<WebViewHandle> }
>;

interface Scene3DProps {
  targets: TargetState[];
  origin: GeoOrigin;
  activeFloor: number | null;
  xrayMode: boolean;
  lockedTargetId: string | null;
  customGlbBase64: string | null;
  mapMode: Map3DMode;
  navMode: Nav3DMode;
  googleMapsApiKey: string;
  mediaCounts: Record<string, number>;
  myTargetId: string | null;
  onSelectTarget?: (targetId: string) => void;
  onDeselectTarget?: () => void;
  onUnlockCamera?: () => void;
  onMapStatusChange?: (status: Map3DStatus) => void;
}

const SCENE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body, #canvas-wrap {
    width: 100%; height: 100%; overflow: hidden;
    background: #090D16;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    touch-action: none;
  }
  #labels { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
  .tag {
    position: absolute;
    transform: translate(-50%, -142%);
    padding: 5px 9px 5px 6px;
    border-radius: 12px;
    font-size: 11px;
    font-weight: 700;
    color: #DFE2EF;
    background: rgba(16, 21, 32, 0.94);
    border: 1.5px solid #7BD0FF;
    white-space: nowrap;
    letter-spacing: 0.4px;
    font-variant-numeric: tabular-nums;
    box-shadow: 0 3px 14px rgba(0,0,0,0.68);
    pointer-events: auto;
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .tag:hover { border-color: #FACC15; background: rgba(24, 32, 48, 0.98); }
  .tag:active { transform: translate(-50%, -142%) scale(0.95); }
  .tag-avatar-slot {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    flex-shrink: 0;
    overflow: hidden;
    border: 2px solid #FACC15;
    background: #1C212E;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 2px 8px rgba(0,0,0,0.55);
  }
  .tag-avatar-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .tag-avatar-initials {
    font-size: 11px;
    font-weight: 900;
    color: #DFE2EF;
    letter-spacing: 0.5px;
  }
  .tag-body {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .tag .row1 { display: flex; align-items: center; gap: 5px; }
  .tag .sub { color: #B8C0D2; font-weight: 500; font-size: 10px; font-family: monospace; }
  .tag .own {
    background: #FACC15; color: #090D16; font-size: 8px; font-weight: 900;
    padding: 1px 4px; border-radius: 4px; letter-spacing: 0.5px;
  }
  .tag .media-badge {
    background: rgba(123, 208, 255, 0.22); color: #7BD0FF;
    border: 1px solid rgba(123, 208, 255, 0.5);
    font-size: 9px; font-weight: 700; padding: 1px 5px; border-radius: 5px;
  }
  .tag .gps { display: block; color: #7BD0FF; font-family: monospace; font-size: 9px; margin-top: 2px; font-weight: 500; }
  #compass {
    position: absolute; left: 12px; bottom: 86px;
    color: #DFE2EF; font-size: 10px; font-family: monospace;
    background: rgba(16, 21, 32, 0.86);
    border: 1px solid #323846;
    padding: 5px 9px; border-radius: 8px;
    pointer-events: none; letter-spacing: 0.4px;
    max-width: calc(100% - 140px);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  #map-attrib {
    position: absolute; right: 12px; bottom: 86px;
    background: rgba(16, 21, 32, 0.88);
    border: 1px solid #323846;
    border-radius: 8px;
    padding: 5px 9px;
    color: #DFE2EF;
    font-size: 10px;
    pointer-events: auto;
    cursor: pointer;
    z-index: 20;
    max-width: 240px;
  }
  #map-attrib .g-logo { font-weight: 800; letter-spacing: 0.3px; color: #FFFFFF; }
  #map-attrib .g-src { color: #8D909D; font-size: 9px; margin-left: 5px; text-decoration: underline; }
  #map-attrib-detail {
    display: none;
    margin-top: 4px;
    color: #B8C0D2;
    font-size: 9px;
    line-height: 1.35;
    word-break: break-word;
  }
</style>
</head>
<body>
<div id="canvas-wrap"></div>
<div id="labels"></div>
<div id="compass">N ▲ · LOADING TEXTURED 3D SATELLITE MAP...</div>
<div id="map-attrib" title="Map Imagery & 3D Data Attributions">
  <span class="g-logo" id="attrib-brand">Esri · OSM</span><span class="g-src">Data Sources</span>
  <div id="map-attrib-detail">Satellite imagery © Esri, Maxar, Earthstar Geographics · 3D buildings © OpenStreetMap contributors</div>
</div>

<script type="importmap">
{
  "imports": {
    "three": "https://esm.sh/three@0.170.0",
    "three/addons/": "https://esm.sh/three@0.170.0/examples/jsm/",
    "3d-tiles-renderer": "https://esm.sh/3d-tiles-renderer@0.4.18?deps=three@0.170.0",
    "3d-tiles-renderer/plugins": "https://esm.sh/3d-tiles-renderer@0.4.18/plugins?deps=three@0.170.0"
  }
}
</script>
<script type="module">
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

const wrap = document.getElementById('canvas-wrap');
const labelsEl = document.getElementById('labels');
const compassEl = document.getElementById('compass');
const mapAttribEl = document.getElementById('map-attrib');
const attribBrandEl = document.getElementById('attrib-brand');
const mapAttribDetailEl = document.getElementById('map-attrib-detail');

mapAttribEl.addEventListener('click', () => {
  const open = mapAttribDetailEl.style.display === 'block';
  mapAttribDetailEl.style.display = open ? 'none' : 'block';
});

function postToHost(payload) {
  const str = JSON.stringify(payload);
  try {
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
      window.ReactNativeWebView.postMessage(str);
    } else if (window.parent && window.parent !== window) {
      window.parent.postMessage(str, '*');
    }
  } catch {}
}

const scene = new THREE.Scene();
scene.background = new THREE.Color('#0B1324');
scene.fog = new THREE.FogExp2('#0B1324', 0.0011);

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.5, 50000);
camera.position.set(55, 38, 68);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
wrap.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.49;
controls.minDistance = 6;
controls.maxDistance = 850;
controls.screenSpacePanning = false;
controls.panSpeed = 1.15;
controls.target.set(0, 6, 0);

let currentNavMode = 'pan';
function applyNavMode(mode) {
  currentNavMode = mode === 'orbit' ? 'orbit' : 'pan';
  if (currentNavMode === 'orbit') {
    controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
    controls.touches.ONE = THREE.TOUCH.ROTATE;
    controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
    renderer.domElement.style.cursor = 'crosshair';
  } else {
    controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
    controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
    controls.touches.ONE = THREE.TOUCH.PAN;
    controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
    renderer.domElement.style.cursor = 'grab';
  }
}
applyNavMode('pan');

// Natural daylight + crisp sky hemisphere lighting so satellite & 3D building textures look rich
const hemiLight = new THREE.HemisphereLight('#DCEBFF', '#2B3A4E', 1.15);
scene.add(hemiLight);
const sunLight = new THREE.DirectionalLight('#FFF6E5', 1.55);
sunLight.position.set(110, 180, 95);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(1024, 1024);
sunLight.shadow.camera.left = -220;
sunLight.shadow.camera.right = 220;
sunLight.shadow.camera.top = 220;
sunLight.shadow.camera.bottom = -220;
scene.add(sunLight);
const rimLight = new THREE.DirectionalLight('#7BD0FF', 0.45);
rimLight.position.set(-90, 50, -85);
scene.add(rimLight);

// ============================================================================
// Procedural High-Detail Architectural Building Textures (Facade + Roof)
// ============================================================================
function createBuildingFacadeTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Concrete / architectural stone base
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle concrete panel grain
  for (let y = 0; y < 256; y += 32) {
    ctx.fillStyle = y % 64 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(0, y, 256, 32);
    // Floor slab ledge
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(0, y, 256, 5);
    ctx.fillStyle = '#64748B';
    ctx.fillRect(0, y + 5, 256, 2);
  }

  // Architectural glass curtain wall windows (4 floors x 8 bays)
  for (let row = 0; row < 4; row++) {
    const wy = row * 64 + 12;
    for (let col = 0; col < 8; col++) {
      const wx = col * 32 + 4;
      const hash = ((row * 17 + col * 31) * 13) % 10;
      const grad = ctx.createLinearGradient(wx, wy, wx, wy + 42);
      if (hash < 2) {
        // Warm lit interior office window
        grad.addColorStop(0, '#FDE68A');
        grad.addColorStop(0.5, '#D97706');
        grad.addColorStop(1, '#78350F');
      } else if (hash < 5) {
        // Reflective cool sky-blue glass
        grad.addColorStop(0, '#BAE6FD');
        grad.addColorStop(0.45, '#38BDF8');
        grad.addColorStop(1, '#1E3A5F');
      } else {
        // Deep tinted architectural glass
        grad.addColorStop(0, '#475569');
        grad.addColorStop(0.5, '#1E293B');
        grad.addColorStop(1, '#0F172A');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(wx, wy, 24, 42);

      // Specular glass reflection streak
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(wx + 2, wy + 2, 5, 38);

      // Mullion frame
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1;
      ctx.strokeRect(wx, wy, 24, 42);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  // Scale texture repeats cleanly to real-world meters (each tile ~16m wide x 14.4m tall)
  tex.repeat.set(0.08, 0.08);
  return tex;
}

function createBuildingRoofTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Gravel / membrane commercial roof base
  ctx.fillStyle = '#475569';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle roof tar & membrane seams
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 256; i += 32) {
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }

  // Noise speckles for gravel texture
  for (let i = 0; i < 1200; i++) {
    const x = (i * 73) % 256;
    const y = (i * 139) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(15,23,42,0.16)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Stylized rooftop HVAC / skylight equipment units
  ctx.fillStyle = '#64748B';
  ctx.fillRect(42, 42, 34, 24);
  ctx.strokeStyle = '#94A3B8';
  ctx.strokeRect(42, 42, 34, 24);
  ctx.fillStyle = '#334155';
  ctx.fillRect(150, 130, 44, 30);
  ctx.strokeRect(150, 130, 44, 30);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.repeat.set(0.06, 0.06);
  return tex;
}

const facadeTexture = createBuildingFacadeTexture();
const roofTexture = createBuildingRoofTexture();

function createResidentialFacadeTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // Warm architectural stucco / concrete facade
  ctx.fillStyle = '#CBD5E1';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle horizontal siding / floor bands
  for (let y = 0; y < 256; y += 64) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.12)';
    ctx.fillRect(0, y, 256, 5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.fillRect(0, y + 5, 256, 2);
  }

  // Residential framed windows (4 rows x 6 cols)
  for (let row = 0; row < 4; row++) {
    const wy = row * 64 + 14;
    for (let col = 0; col < 6; col++) {
      const wx = col * 42 + 9;
      const hash = (row * 11 + col * 7) % 5;
      const grad = ctx.createLinearGradient(wx, wy, wx, wy + 36);
      if (hash === 0) {
        grad.addColorStop(0, '#FEF08A');
        grad.addColorStop(1, '#B45309');
      } else {
        grad.addColorStop(0, '#7DD3FC');
        grad.addColorStop(0.5, '#1E3A5F');
        grad.addColorStop(1, '#0F172A');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(wx, wy, 24, 36);

      // White window sill & trim
      ctx.strokeStyle = '#F8FAFC';
      ctx.lineWidth = 2;
      ctx.strokeRect(wx, wy, 24, 36);
      ctx.fillStyle = '#E2E8F0';
      ctx.fillRect(wx - 2, wy + 36, 28, 3);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.repeat.set(0.09, 0.09);
  return tex;
}

function createWarmRoofTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#6B5B4D';
  ctx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y += 16) {
    ctx.fillStyle = y % 32 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.14)';
    ctx.fillRect(0, y, 256, 14);
  }
  for (let i = 0; i < 900; i++) {
    const x = (i * 83) % 256;
    const y = (i * 151) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.12)';
    ctx.fillRect(x, y, 2, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.repeat.set(0.08, 0.08);
  return tex;
}

const residentialFacadeTexture = createResidentialFacadeTexture();
const warmRoofTexture = createWarmRoofTexture();

// ============================================================================
// 1. High-Resolution Esri World Imagery Satellite Ground Tiles (5x5 Grid)
// ============================================================================
const satelliteGroup = new THREE.Group();
scene.add(satelliteGroup);
let satLoadedOriginKey = '';
const textureLoader = new THREE.TextureLoader();
textureLoader.setCrossOrigin('anonymous');

function lonLatToTileXY(latDeg, lonDeg, zoom) {
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lonDeg + 180) / 360) * n);
  const latRad = (latDeg * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { x, y };
}

function tileXYToLonLat(tx, ty, zoom) {
  const n = Math.pow(2, zoom);
  const lon = (tx / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lat, lon };
}

function latLonToLocalXZ(lat, lon, origin) {
  const EARTH_R = 6378137;
  const dLat = ((lat - origin.lat) * Math.PI) / 180;
  const dLon = ((lon - origin.lon) * Math.PI) / 180;
  const meanLat = (origin.lat * Math.PI) / 180;
  return {
    x: dLon * EARTH_R * Math.cos(meanLat),
    z: -(dLat * EARTH_R),
  };
}

function clearSatelliteTiles() {
  while (satelliteGroup.children.length > 0) {
    const m = satelliteGroup.children[0];
    satelliteGroup.remove(m);
    if (m.geometry) m.geometry.dispose();
    if (m.material) {
      if (m.material.map) m.material.map.dispose();
      m.material.dispose();
    }
  }
  satLoadedOriginKey = '';
}

function loadSatelliteGround(origin) {
  const key = origin.lat.toFixed(4) + ',' + origin.lon.toFixed(4);
  satelliteGroup.visible = true;
  if (satLoadedOriginKey === key && satelliteGroup.children.length > 0) return;

  clearSatelliteTiles();
  satLoadedOriginKey = key;

  const zoom = 18;
  const center = lonLatToTileXY(origin.lat, origin.lon, zoom);
  const radius = 2; // 5x5 high-res tiles (~600m x 600m real satellite coverage)

  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      const tx = center.x + dx;
      const ty = center.y + dy;

      const nw = tileXYToLonLat(tx, ty, zoom);
      const se = tileXYToLonLat(tx + 1, ty + 1, zoom);
      const pNW = latLonToLocalXZ(nw.lat, nw.lon, origin);
      const pSE = latLonToLocalXZ(se.lat, se.lon, origin);

      const widthM = Math.abs(pSE.x - pNW.x);
      const depthM = Math.abs(pSE.z - pNW.z);
      const centerX = (pNW.x + pSE.x) / 2;
      const centerZ = (pNW.z + pSE.z) / 2;

      const tileUrl =
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/' +
        zoom + '/' + ty + '/' + tx;

      const mat = new THREE.MeshStandardMaterial({
        color: '#1E293B',
        roughness: 0.92,
        metalness: 0.04,
      });

      const planeGeo = new THREE.PlaneGeometry(widthM + 0.15, depthM + 0.15);
      planeGeo.rotateX(-Math.PI / 2);
      const tileMesh = new THREE.Mesh(planeGeo, mat);
      tileMesh.position.set(centerX, -0.04, centerZ);
      tileMesh.receiveShadow = true;
      satelliteGroup.add(tileMesh);

      textureLoader.load(
        tileUrl,
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 4;
          mat.color.set('#FFFFFF');
          mat.map = tex;
          mat.needsUpdate = true;
        },
        undefined,
        () => {
          // Keep clean dark ground fallback if a tile fails
        }
      );
    }
  }
}

// ============================================================================
// 2. Cutaway Terrain + Subtle Tactical Reference Ring
// ============================================================================
function buildTerrain() {
  const group = new THREE.Group();
  const geo = new THREE.PlaneGeometry(360, 360, 64, 64);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const padDist = Math.max(0, Math.abs(x) - 24, Math.abs(z) - 20);
    const blend = Math.min(1, padDist / 24);
    const hill =
      (Math.sin(x * 0.045) * Math.cos(z * 0.04) * 3.8 +
        Math.sin((x + z) * 0.025) * 2.4) *
      blend;
    pos.setY(i, hill - 0.16);
  }
  geo.computeVertexNormals();

  group.add(
    new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color: '#0D1524',
        roughness: 0.92,
        metalness: 0.1,
        flatShading: true,
      })
    )
  );

  const wire = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      color: '#1E3A5F',
      wireframe: true,
      transparent: true,
      opacity: 0.25,
    })
  );
  wire.position.y = 0.03;
  group.add(wire);
  return group;
}
const terrainGroup = buildTerrain();
scene.add(terrainGroup);

const tacticalGround = new THREE.Group();
const grid = new THREE.GridHelper(240, 48, '#00A6E0', '#162033');
grid.position.y = 0.04;
grid.material.transparent = true;
grid.material.opacity = 0.22;
tacticalGround.add(grid);

const originRing = new THREE.Mesh(
  new THREE.RingGeometry(1.1, 1.5, 32),
  new THREE.MeshBasicMaterial({ color: '#FACC15', side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
);
originRing.rotation.x = -Math.PI / 2;
originRing.position.y = 0.12;
tacticalGround.add(originRing);
scene.add(tacticalGround);

// ============================================================================
// 3. Multi-Story Cutaway 3D Building (4 floors x 3.6m)
// ============================================================================
const FLOOR_COUNT = 4;
const FLOOR_H = 3.6;
const BLDG_W = 24;
const BLDG_D = 16;

const buildingGroup = new THREE.Group();
const floorGroups = [];
const floorEdgeMaterials = [];

for (let f = 0; f < FLOOR_COUNT; f++) {
  const fg = new THREE.Group();
  const yBase = f * FLOOR_H;

  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(BLDG_W, 0.22, BLDG_D),
    new THREE.MeshStandardMaterial({ color: '#1C212E', transparent: true, opacity: 0.55, roughness: 0.7 })
  );
  slab.position.y = yBase + 0.11;
  fg.add(slab);

  const edgeMat = new THREE.LineBasicMaterial({ color: '#7BD0FF', transparent: true, opacity: 0.62 });
  floorEdgeMaterials.push(edgeMat);
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(BLDG_W, FLOOR_H, BLDG_D)),
    edgeMat
  );
  edges.position.y = yBase + FLOOR_H / 2;
  fg.add(edges);

  const wallMat = new THREE.MeshPhysicalMaterial({
    color: '#7BD0FF',
    transparent: true,
    opacity: 0.12,
    roughness: 0.2,
    metalness: 0.1,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const fbGeo = new THREE.PlaneGeometry(BLDG_W, FLOOR_H - 0.25);
  const frontWall = new THREE.Mesh(fbGeo, wallMat);
  frontWall.position.set(0, yBase + FLOOR_H / 2, BLDG_D / 2);
  fg.add(frontWall);

  const backWall = new THREE.Mesh(fbGeo, wallMat);
  backWall.position.set(0, yBase + FLOOR_H / 2, -BLDG_D / 2);
  fg.add(backWall);

  const sideGeo = new THREE.PlaneGeometry(BLDG_D, FLOOR_H - 0.25);
  const leftWall = new THREE.Mesh(sideGeo, wallMat);
  leftWall.rotation.y = Math.PI / 2;
  leftWall.position.set(-BLDG_W / 2, yBase + FLOOR_H / 2, 0);
  fg.add(leftWall);

  const rightWall = new THREE.Mesh(sideGeo, wallMat);
  rightWall.rotation.y = Math.PI / 2;
  rightWall.position.set(BLDG_W / 2, yBase + FLOOR_H / 2, 0);
  fg.add(rightWall);

  const partMat = new THREE.MeshStandardMaterial({
    color: '#323846',
    transparent: true,
    opacity: 0.26,
    depthWrite: false,
  });
  const p1 = new THREE.Mesh(new THREE.BoxGeometry(0.18, FLOOR_H - 0.3, BLDG_D * 0.68), partMat);
  p1.position.set(-4, yBase + FLOOR_H / 2, -1.5);
  fg.add(p1);

  const p2 = new THREE.Mesh(new THREE.BoxGeometry(BLDG_W * 0.45, FLOOR_H - 0.3, 0.18), partMat);
  p2.position.set(4.5, yBase + FLOOR_H / 2, 1.2);
  fg.add(p2);

  const shaft = new THREE.Mesh(
    new THREE.BoxGeometry(3.4, FLOOR_H, 3.4),
    new THREE.MeshBasicMaterial({ color: '#00A6E0', wireframe: true, transparent: true, opacity: 0.4 })
  );
  shaft.position.set(0, yBase + FLOOR_H / 2, 0);
  fg.add(shaft);

  buildingGroup.add(fg);
  floorGroups.push(fg);
}

const roof = new THREE.Mesh(
  new THREE.BoxGeometry(BLDG_W + 0.4, 0.24, BLDG_D + 0.4),
  new THREE.MeshStandardMaterial({ color: '#1C212E', transparent: true, opacity: 0.45 })
);
roof.position.y = FLOOR_COUNT * FLOOR_H + 0.12;
buildingGroup.add(roof);

const heliRing = new THREE.Mesh(
  new THREE.RingGeometry(2.6, 3.0, 32),
  new THREE.MeshBasicMaterial({ color: '#FACC15', side: THREE.DoubleSide, transparent: true, opacity: 0.78 })
);
heliRing.rotation.x = -Math.PI / 2;
heliRing.position.y = FLOOR_COUNT * FLOOR_H + 0.28;
buildingGroup.add(heliRing);

scene.add(buildingGroup);

// ============================================================================
// 4. Google Photorealistic 3D Tiles Layer (WGS84 ECEF -> Three.js ENU + Auto-Ground Snap)
// ============================================================================
const googleTilesContainer = new THREE.Group();
scene.add(googleTilesContainer);
let tilesRenderer = null;
let googleTilesKey = '';
let googleOriginKey = '';
let googleGroundSnapped = false;
let tilesModulePromise = null;
let currentXrayMode = false;
let currentActiveFloor = null;
let currentMapMode = 'google3d';
let currentGoogleApiKey = '';
let currentOrigin = { lat: 37.422, lon: -122.0841, alt: 10 };
let customModelGroup = null;
let mapInitialized = false;
const groundRaycaster = new THREE.Raycaster();
const targetGroundCache = new Map();
let lastGroundResampleTime = 0;

function sampleSurfaceYAt(x, z) {
  if (!tilesRenderer || !tilesRenderer.group.visible) return null;
  groundRaycaster.set(new THREE.Vector3(x, 4000, z), new THREE.Vector3(0, -1, 0));
  groundRaycaster.far = 8000;
  const hits = groundRaycaster.intersectObject(tilesRenderer.group, true);
  if (hits.length > 0) {
    const y = hits[0].point.y;
    if (Number.isFinite(y) && Math.abs(y) < 4000) return y;
  }
  return null;
}

function snapGoogleTilesToGround() {
  if (!tilesRenderer || !tilesRenderer.group.visible) return;
  scene.updateMatrixWorld(true);
  // Sample a 5-point cross around (0,0) and pick the lowest valid surface hit so we snap
  // to street/ground level rather than a tall building rooftop at (0,0).
  const offsets = [
    [0, 0],
    [14, 0],
    [-14, 0],
    [0, 14],
    [0, -14],
  ];
  let bestGroundY = null;
  for (const [ox, oz] of offsets) {
    const y = sampleSurfaceYAt(ox, oz);
    if (y !== null && (bestGroundY === null || y < bestGroundY)) {
      bestGroundY = y;
    }
  }
  if (bestGroundY !== null) {
    googleTilesContainer.position.y -= bestGroundY;
    googleTilesContainer.updateMatrixWorld(true);
    googleGroundSnapped = true;
    // Invalidate per-target ground cache so every marker immediately re-snaps to the updated container height
    targetGroundCache.clear();
  }
}

function getTargetGroundY(id, x, z, forceRefresh = false) {
  if (!tilesRenderer || !tilesRenderer.group.visible) return 0;
  const cached = targetGroundCache.get(id);
  const now = performance.now();
  if (
    !forceRefresh &&
    cached &&
    Math.hypot(cached.x - x, cached.z - z) < 1.2 &&
    now - cached.at < 900
  ) {
    return cached.y;
  }
  scene.updateMatrixWorld(true);
  const sampled = sampleSurfaceYAt(x, z);
  if (sampled !== null) {
    targetGroundCache.set(id, { x, z, y: sampled, at: now });
    return sampled;
  }
  return cached ? cached.y : 0;
}

function computeEcefToLocalMatrix(latDeg, lonDeg, altM) {
  const a = 6378137.0;
  const e2 = 0.00669437999014;
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);

  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const x0 = (N + altM) * cosLat * cosLon;
  const y0 = (N + altM) * cosLat * sinLon;
  const z0 = (N * (1 - e2) + altM) * sinLat;

  const east = new THREE.Vector3(-sinLon, cosLon, 0);
  const up = new THREE.Vector3(cosLat * cosLon, cosLat * sinLon, sinLat);
  const south = new THREE.Vector3(sinLat * cosLon, sinLat * sinLon, -cosLat);
  const originEcef = new THREE.Vector3(x0, y0, z0);

  const localToEcef = new THREE.Matrix4().makeBasis(east, up, south);
  localToEcef.setPosition(originEcef);
  return localToEcef.clone().invert();
}

function applyTilesXrayMaterial(root, xray) {
  if (!root) return;
  root.traverse((child) => {
    if (!child.isMesh || !child.material) return;
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    mats.forEach((m) => {
      m.transparent = xray;
      m.opacity = xray ? 0.56 : 1.0;
      m.depthWrite = !xray;
      m.needsUpdate = true;
    });
  });
}

function disposeGoogleTiles() {
  if (tilesRenderer) {
    try {
      googleTilesContainer.remove(tilesRenderer.group);
      tilesRenderer.dispose();
    } catch {}
    tilesRenderer = null;
  }
  googleTilesContainer.position.set(0, 0, 0);
  googleGroundSnapped = false;
  googleTilesKey = '';
  googleOriginKey = '';
}

function setAttribution(brand, detail) {
  attribBrandEl.textContent = brand;
  mapAttribDetailEl.textContent = detail;
}

function refreshGoogleAttributions() {
  if (!tilesRenderer || typeof tilesRenderer.getAttributions !== 'function') return;
  const attrs = [];
  tilesRenderer.getAttributions(attrs);
  const text = attrs
    .map((a) => (typeof a === 'string' ? a : a?.value || ''))
    .filter(Boolean)
    .join(' · ');
  setAttribution(
    'Google',
    text || '© Google · Photorealistic 3D Tiles streamed via Google Maps Platform Map Tiles API'
  );
}

async function activateGoogle3DTiles(origin, apiKey) {
  const key = (apiKey || '').trim();
  const originSig = origin.lat.toFixed(5) + ',' + origin.lon.toFixed(5) + ',' + Math.round(origin.alt || 0);

  if (!key) {
    disposeGoogleTiles();
    compassEl.textContent = 'N ▲ · SATELLITE + 3D TEXTURED OSM BUILDINGS (NO GOOGLE KEY)';
    postToHost({
      type: 'mapStatus',
      mode: 'google3d',
      activeLayer: 'osm3d',
      state: 'fallback',
      detail: 'Showing Esri Satellite + Textured 3D OSM Buildings (add Google Maps key for Google 3D Tiles)',
    });
    await activateOsm3D(origin, true);
    return;
  }

  if (tilesRenderer && googleTilesKey === key && googleOriginKey === originSig) {
    tilesRenderer.group.visible = true;
    satelliteGroup.visible = false;
    applyTilesXrayMaterial(tilesRenderer.group, currentXrayMode);
    refreshGoogleAttributions();
    return;
  }

  disposeGoogleTiles();
  clearOsm3D();
  // Keep satellite ground visible while Google 3D tiles stream in so viewport is never blank
  loadSatelliteGround(origin);
  compassEl.textContent = 'N ▲ · STREAMING GOOGLE PHOTOREALISTIC 3D TILES...';
  postToHost({
    type: 'mapStatus',
    mode: 'google3d',
    activeLayer: 'google3d',
    state: 'loading',
    detail: 'Streaming Google Photorealistic 3D Tiles...',
  });

  try {
    if (!tilesModulePromise) {
      tilesModulePromise = Promise.all([
        import('3d-tiles-renderer'),
        import('3d-tiles-renderer/plugins'),
      ]);
    }
    const [{ TilesRenderer }, plugins] = await tilesModulePromise;
    const { GoogleCloudAuthPlugin, GLTFExtensionsPlugin } = plugins;

    const renderer3d = new TilesRenderer('https://tile.googleapis.com/v1/3dtiles/root.json');
    if (GoogleCloudAuthPlugin) {
      renderer3d.registerPlugin(
        new GoogleCloudAuthPlugin({
          apiToken: key,
          autoRefreshToken: true,
          useRecommendedSettings: false,
        })
      );
    }
    if (GLTFExtensionsPlugin) {
      const dracoLoader = new DRACOLoader();
      dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
      renderer3d.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader }));
    }

    renderer3d.errorTarget = 8;
    renderer3d.maxDepth = 20;
    // Decompose ECEF->Local ENU into position/quaternion/scale (same pattern as ReorientationPlugin)
    // so Three.js matrixAutoUpdate stays enabled and frustum culling works accurately.
    const ecefToLocal = computeEcefToLocalMatrix(origin.lat, origin.lon, origin.alt || 0);
    ecefToLocal.decompose(
      renderer3d.group.position,
      renderer3d.group.quaternion,
      renderer3d.group.scale
    );
    renderer3d.group.updateMatrixWorld(true);

    renderer3d.setCamera(camera);
    renderer3d.setResolutionFromRenderer(camera, renderer);

    let tilesLoadedOnce = false;
    let loadCount = 0;
    renderer3d.addEventListener('load-model', (ev) => {
      loadCount++;
      if (ev && ev.scene) {
        applyTilesXrayMaterial(ev.scene, currentXrayMode);
      }
      // Snap Google's ellipsoidal elevation to y=0 on initial loads and refine as higher-LOD street tiles arrive
      if (!googleGroundSnapped || loadCount === 4 || loadCount === 12 || loadCount === 25 || loadCount === 50) {
        snapGoogleTilesToGround();
      } else if (loadCount % 10 === 0) {
        targetGroundCache.clear();
      }
      if (!tilesLoadedOnce) {
        tilesLoadedOnce = true;
        satelliteGroup.visible = false;
        terrainGroup.visible = false;
        grid.visible = false;
        scene.fog.density = 0.00025;
        compassEl.textContent = 'N ▲ · GOOGLE PHOTOREALISTIC 3D TILES LIVE · CLICK PROFILE';
        postToHost({
          type: 'mapStatus',
          mode: 'google3d',
          activeLayer: 'google3d',
          state: 'ready',
          detail: 'Google Photorealistic 3D Tiles streaming live (buildings, trees & terrain)',
        });
      }
      refreshGoogleAttributions();
    });

    renderer3d.addEventListener('load-error', async (ev) => {
      if (tilesLoadedOnce) return;
      const errMsg = ev?.error?.message || 'Google Map Tiles API error (check key, Map Tiles API & billing)';
      disposeGoogleTiles();
      compassEl.textContent = 'N ▲ · GOOGLE TILES ERROR — SHOWING SATELLITE + OSM 3D';
      postToHost({
        type: 'mapStatus',
        mode: 'google3d',
        activeLayer: 'osm3d',
        state: 'fallback',
        detail: errMsg + ' · Showing Esri Satellite + Textured OSM 3D',
      });
      await activateOsm3D(origin, true);
    });

    googleTilesContainer.add(renderer3d.group);
    tilesRenderer = renderer3d;
    googleTilesKey = key;
    googleOriginKey = originSig;
    refreshGoogleAttributions();
  } catch (err) {
    disposeGoogleTiles();
    compassEl.textContent = 'N ▲ · SATELLITE + TEXTURED OSM 3D FALLBACK';
    postToHost({
      type: 'mapStatus',
      mode: 'google3d',
      activeLayer: 'osm3d',
      state: 'fallback',
      detail: (err?.message || 'Tiles loader error') + ' · Showing Esri Satellite + Textured OSM 3D',
    });
    await activateOsm3D(origin, true);
  }
}

// ============================================================================
// 5. Free Real-World Textured 3D Buildings (OSM Overpass + Satellite Ground)
// ============================================================================
const osmGroup = new THREE.Group();
scene.add(osmGroup);
let osmLoadedOriginKey = '';
let osmBuildingMaterials = [];
let osmEdgeLines = [];
let osmFetching = false;

function clearOsm3D() {
  while (osmGroup.children.length > 0) {
    const c = osmGroup.children[0];
    osmGroup.remove(c);
    if (c.geometry) c.geometry.dispose();
    if (c.material) {
      if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
      else c.material.dispose();
    }
  }
  osmBuildingMaterials = [];
  osmEdgeLines = [];
  osmLoadedOriginKey = '';
}

function applyOsmStyle(xray) {
  osmBuildingMaterials.forEach((m) => {
    m.transparent = xray;
    m.opacity = xray ? 0.52 : 0.96;
    m.depthWrite = !xray;
    m.needsUpdate = true;
  });
  osmEdgeLines.forEach((l) => {
    l.material.opacity = xray ? 0.65 : 0.25;
  });
}

async function activateOsm3D(origin, isFallback = false) {
  const originKey = origin.lat.toFixed(4) + ',' + origin.lon.toFixed(4);
  osmGroup.visible = true;
  terrainGroup.visible = false;
  loadSatelliteGround(origin);
  setAttribution(
    'Esri · OSM Buildings',
    'Satellite imagery © Esri, Maxar, Earthstar Geographics · 3D buildings © OpenStreetMap / OSM Buildings'
  );

  if (osmLoadedOriginKey === originKey && osmBuildingMaterials.length > 0) {
    applyOsmStyle(currentXrayMode);
    if (!isFallback) {
      compassEl.textContent = 'N ▲ · SATELLITE + 3D TEXTURED BUILDINGS · CLICK ANY PROFILE';
      postToHost({
        type: 'mapStatus',
        mode: 'osm3d',
        activeLayer: 'osm3d',
        state: 'ready',
        detail: 'Esri Satellite Imagery + Textured 3D Buildings loaded',
      });
    }
    return;
  }
  if (osmFetching) return;
  osmFetching = true;
  clearOsm3D();

  compassEl.textContent = 'N ▲ · LOADING REAL-WORLD 3D BUILDINGS...';

  // Fetch fast CORS-enabled OSM Buildings GeoJSON z15 tiles (center + nearest neighbor if close to border)
  const z = 15;
  const nTiles = Math.pow(2, z);
  const fx = ((origin.lon + 180) / 360) * nTiles;
  const latRad = (origin.lat * Math.PI) / 180;
  const fy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * nTiles;
  const cx = Math.floor(fx);
  const cy = Math.floor(fy);
  const fracX = fx - cx;
  const fracY = fy - cy;

  const tileCoords = [[cx, cy]];
  if (fracX < 0.3) tileCoords.push([cx - 1, cy]);
  else if (fracX > 0.7) tileCoords.push([cx + 1, cy]);
  if (fracY < 0.3) tileCoords.push([cx, cy - 1]);
  else if (fracY > 0.7) tileCoords.push([cx, cy + 1]);

  const rawBuildings = [];

  try {
    const responses = await Promise.all(
      tileCoords.map(([tx, ty]) =>
        fetch('https://data.osmbuildings.org/0.2/59fcc2e8/tile/' + z + '/' + tx + '/' + ty + '.json')
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)
      )
    );

    for (const geojson of responses) {
      if (!geojson || !Array.isArray(geojson.features)) continue;
      for (const feat of geojson.features) {
        const geom = feat?.geometry;
        if (!geom || !geom.coordinates) continue;
        const rings =
          geom.type === 'Polygon'
            ? [geom.coordinates[0]]
            : geom.type === 'MultiPolygon'
              ? geom.coordinates.map((p) => p[0])
              : [];
        for (const ring of rings) {
          if (!Array.isArray(ring) || ring.length < 3) continue;
          const pts = [];
          let sumX = 0;
          let sumZ = 0;
          for (const coord of ring) {
            if (!Array.isArray(coord) || coord.length < 2) continue;
            const p = latLonToLocalXZ(Number(coord[1]), Number(coord[0]), origin);
            pts.push(p);
            sumX += p.x;
            sumZ += p.z;
          }
          if (pts.length < 3) continue;
          const avgX = sumX / pts.length;
          const avgZ = sumZ / pts.length;
          const dist = Math.hypot(avgX, avgZ);
          if (dist > 280) continue;

          const props = feat.properties || {};
          let heightM = Number(props.height);
          if (!Number.isFinite(heightM) || heightM < 3) {
            const lvls = Number(props.levels);
            heightM = Number.isFinite(lvls) && lvls >= 1 ? lvls * 3.6 : 8.5;
          }
          heightM = Math.max(4.5, Math.min(260, heightM));
          const bType = String(props.type || '').toLowerCase();
          const isRes =
            bType.includes('res') || bType.includes('house') || bType.includes('apart') || heightM < 9;

          rawBuildings.push({ pts, dist, heightM, isRes });
        }
      }
    }
  } catch {}

  // Secondary fallback to official OpenStreetMap API v0.6 if OSM Buildings returned 0 features
  if (rawBuildings.length === 0) {
    try {
      const bbox =
        (origin.lon - 0.0022).toFixed(6) + ',' +
        (origin.lat - 0.0018).toFixed(6) + ',' +
        (origin.lon + 0.0022).toFixed(6) + ',' +
        (origin.lat + 0.0018).toFixed(6);
      const res = await fetch('https://api.openstreetmap.org/api/0.6/map.json?bbox=' + bbox);
      if (res.ok) {
        const osmData = await res.json();
        const nodeMap = new Map();
        for (const el of osmData.elements || []) {
          if (el.type === 'node') nodeMap.set(el.id, { lat: el.lat, lon: el.lon });
        }
        for (const el of osmData.elements || []) {
          if (el.type !== 'way' || !el.tags?.building || !Array.isArray(el.nodes)) continue;
          const pts = [];
          let sumX = 0;
          let sumZ = 0;
          for (const nid of el.nodes) {
            const n = nodeMap.get(nid);
            if (!n) continue;
            const p = latLonToLocalXZ(n.lat, n.lon, origin);
            pts.push(p);
            sumX += p.x;
            sumZ += p.z;
          }
          if (pts.length < 3) continue;
          const dist = Math.hypot(sumX / pts.length, sumZ / pts.length);
          if (dist > 280) continue;
          let heightM = parseFloat(String(el.tags.height || ''));
          if (!Number.isFinite(heightM) || heightM < 3) {
            const lvls = parseFloat(String(el.tags['building:levels'] || ''));
            heightM = Number.isFinite(lvls) && lvls >= 1 ? lvls * 3.6 : 9.0;
          }
          rawBuildings.push({ pts, dist, heightM: Math.max(4.5, Math.min(260, heightM)), isRes: heightM < 10 });
        }
      }
    } catch {}
  }

  osmFetching = false;

  if (rawBuildings.length === 0) {
    compassEl.textContent = 'N ▲ · SATELLITE IMAGERY LIVE · NO MAPPED 3D BUILDINGS HERE';
    postToHost({
      type: 'mapStatus',
      mode: currentMapMode,
      activeLayer: 'osm3d',
      state: 'fallback',
      detail: 'Esri Satellite imagery live (no 3D building footprints mapped at this GPS coordinate)',
    });
    return;
  }

  // Sort by distance to GPS origin and keep the 260 closest real 3D buildings for smooth 60 FPS
  rawBuildings.sort((a, b) => a.dist - b.dist);
  const selected = rawBuildings.slice(0, 260);

  const commRoofMat = new THREE.MeshStandardMaterial({
    map: roofTexture,
    color: '#CBD5E1',
    roughness: 0.85,
    metalness: 0.08,
    transparent: currentXrayMode,
    opacity: currentXrayMode ? 0.5 : 0.98,
    depthWrite: !currentXrayMode,
  });
  const commWallMat = new THREE.MeshStandardMaterial({
    map: facadeTexture,
    color: '#F1F5F9',
    roughness: 0.42,
    metalness: 0.25,
    transparent: currentXrayMode,
    opacity: currentXrayMode ? 0.5 : 0.98,
    depthWrite: !currentXrayMode,
  });

  const resRoofMat = new THREE.MeshStandardMaterial({
    map: warmRoofTexture,
    color: '#D6C7B7',
    roughness: 0.9,
    metalness: 0.04,
    transparent: currentXrayMode,
    opacity: currentXrayMode ? 0.5 : 0.98,
    depthWrite: !currentXrayMode,
  });
  const resWallMat = new THREE.MeshStandardMaterial({
    map: residentialFacadeTexture,
    color: '#F8FAFC',
    roughness: 0.65,
    metalness: 0.08,
    transparent: currentXrayMode,
    opacity: currentXrayMode ? 0.5 : 0.98,
    depthWrite: !currentXrayMode,
  });

  osmBuildingMaterials.push(commRoofMat, commWallMat, resRoofMat, resWallMat);

  const edgeMat = new THREE.LineBasicMaterial({
    color: '#7BD0FF',
    transparent: true,
    opacity: currentXrayMode ? 0.62 : 0.22,
  });

  let bldgCount = 0;
  for (const b of selected) {
    try {
      const shape = new THREE.Shape();
      shape.moveTo(b.pts[0].x, -b.pts[0].z);
      for (let i = 1; i < b.pts.length; i++) {
        shape.lineTo(b.pts[i].x, -b.pts[i].z);
      }

      const geo = new THREE.ExtrudeGeometry(shape, { depth: b.heightM, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      geo.computeVertexNormals();

      const mesh = new THREE.Mesh(
        geo,
        b.isRes ? [resRoofMat, resWallMat] : [commRoofMat, commWallMat]
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      osmGroup.add(mesh);

      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 26), edgeMat);
      osmGroup.add(edges);
      osmEdgeLines.push(edges);
      bldgCount++;
    } catch {}
  }

  osmLoadedOriginKey = originKey;

  compassEl.textContent =
    'N ▲ · SATELLITE + ' + bldgCount + ' TEXTURED 3D BUILDINGS LIVE · CLICK PROFILE';
  postToHost({
    type: 'mapStatus',
    mode: currentMapMode,
    activeLayer: 'osm3d',
    state: isFallback ? 'fallback' : 'ready',
    detail: 'Esri Satellite + ' + bldgCount + ' real-world textured 3D buildings loaded',
  });
}

async function syncMapLayer() {
  if (customModelGroup) {
    buildingGroup.visible = false;
    osmGroup.visible = false;
    satelliteGroup.visible = true;
    loadSatelliteGround(currentOrigin);
    terrainGroup.visible = false;
    tacticalGround.visible = true;
    if (tilesRenderer) tilesRenderer.group.visible = false;
    compassEl.textContent = 'N ▲ · CUSTOM .GLB BUILDING + SATELLITE GROUND · CLICK PROFILE';
    return;
  }

  if (currentMapMode === 'cutaway') {
    disposeGoogleTiles();
    osmGroup.visible = false;
    satelliteGroup.visible = true;
    loadSatelliteGround(currentOrigin);
    terrainGroup.visible = false;
    tacticalGround.visible = true;
    grid.visible = true;
    buildingGroup.visible = true;
    compassEl.textContent = 'N ▲ · 4-STORY CUTAWAY + SATELLITE GROUND · CLICK ANY PROFILE';
    postToHost({
      type: 'mapStatus',
      mode: 'cutaway',
      activeLayer: 'cutaway',
      state: 'ready',
      detail: '4-story indoor floor cutaway on satellite ground active',
    });
  } else if (currentMapMode === 'osm3d') {
    disposeGoogleTiles();
    buildingGroup.visible = false;
    tacticalGround.visible = true;
    grid.visible = true;
    await activateOsm3D(currentOrigin, false);
  } else {
    buildingGroup.visible = false;
    terrainGroup.visible = false;
    tacticalGround.visible = true;
    grid.visible = false;
    await activateGoogle3DTiles(currentOrigin, currentGoogleApiKey);
  }
}

// 6. Custom .GLB loader
const gltfLoader = new GLTFLoader();

function loadCustomGlb(base64) {
  if (customModelGroup) {
    scene.remove(customModelGroup);
    customModelGroup = null;
  }
  if (!base64) {
    syncMapLayer();
    return;
  }
  try {
    const binStr = atob(base64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    gltfLoader.parse(
      bytes.buffer,
      '',
      (gltf) => {
        customModelGroup = gltf.scene;
        const box = new THREE.Box3().setFromObject(customModelGroup);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const maxDim = Math.max(size.x, size.y, size.z) || 1;
        const scale = 26 / maxDim;
        customModelGroup.scale.setScalar(scale);
        customModelGroup.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
        customModelGroup.traverse((child) => {
          if (child.isMesh && child.material) {
            child.material.transparent = true;
            child.material.opacity = 0.65;
          }
        });
        scene.add(customModelGroup);
        syncMapLayer();
      },
      () => {
        compassEl.textContent = 'FAILED TO PARSE .GLB MODEL';
      }
    );
  } catch {
    compassEl.textContent = 'INVALID .GLB FILE';
  }
}

// 7. Live 3D Targets (Clickable Orbs + Clickable Profile Labels!)
const targetMeshes = new Map();
let lockedTargetId = null;
let myTargetId = null;
let mediaCounts = {};

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function getOrCreateTargetVisual(t) {
  let item = targetMeshes.get(t.id);
  if (item) return item;

  const hex = t.color || '#FACC15';
  const color = new THREE.Color(hex);
  const root = new THREE.Group();
  root.userData.targetId = t.id;

  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(0.9, 22, 22),
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 1.0,
      roughness: 0.2,
    })
  );
  sphere.userData.targetId = t.id;
  root.add(sphere);

  const hitMesh = new THREE.Mesh(
    new THREE.SphereGeometry(2.6, 12, 12),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitMesh.userData.targetId = t.id;
  root.add(hitMesh);

  const halo = new THREE.Mesh(
    new THREE.RingGeometry(1.15, 1.7, 28),
    new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.92 })
  );
  halo.rotation.x = -Math.PI / 2;
  scene.add(halo);

  const cone = new THREE.Mesh(
    new THREE.ConeGeometry(0.45, 1.35, 12),
    new THREE.MeshBasicMaterial({ color: '#FFFFFF' })
  );
  cone.rotation.x = Math.PI / 2;
  cone.position.z = -1.4;
  const headingPivot = new THREE.Group();
  headingPivot.add(cone);
  root.add(headingPivot);

  scene.add(root);

  const dropGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 1, 0),
  ]);
  const dropLine = new THREE.Line(
    dropGeo,
    new THREE.LineDashedMaterial({ color, dashSize: 0.45, gapSize: 0.28, transparent: true, opacity: 0.85 })
  );
  scene.add(dropLine);

  const trailLine = new THREE.Line(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 })
  );
  scene.add(trailLine);

  const label = document.createElement('div');
  label.className = 'tag';
  label.style.borderColor = hex;

  const avatarSlot = document.createElement('div');
  avatarSlot.className = 'tag-avatar-slot';
  avatarSlot.style.borderColor = hex;

  const bodySlot = document.createElement('div');
  bodySlot.className = 'tag-body';

  label.appendChild(avatarSlot);
  label.appendChild(bodySlot);

  label.addEventListener('click', (ev) => {
    ev.stopPropagation();
    postToHost({ type: 'selectProfile', targetId: t.id });
  });
  labelsEl.appendChild(label);

  item = {
    root,
    sphere,
    hitMesh,
    halo,
    headingPivot,
    dropLine,
    trailLine,
    label,
    avatarSlot,
    bodySlot,
    lastAvatarSig: null,
  };
  targetMeshes.set(t.id, item);
  return item;
}

const raycaster = new THREE.Raycaster();
const pointerDownPos = { x: 0, y: 0 };
let pointerIsDown = false;
let unlockedDuringPan = false;

renderer.domElement.addEventListener('pointerdown', (e) => {
  pointerDownPos.x = e.clientX;
  pointerDownPos.y = e.clientY;
  pointerIsDown = true;
  unlockedDuringPan = false;
  if (currentNavMode === 'pan') {
    renderer.domElement.style.cursor = 'grabbing';
  }
});

renderer.domElement.addEventListener('pointermove', (e) => {
  if (!pointerIsDown || unlockedDuringPan) return;
  if (currentNavMode === 'pan' && lockedTargetId) {
    const dx = e.clientX - pointerDownPos.x;
    const dy = e.clientY - pointerDownPos.y;
    if (Math.hypot(dx, dy) > 12) {
      unlockedDuringPan = true;
      lockedTargetId = null;
      postToHost({ type: 'unlockCamera' });
    }
  }
});

renderer.domElement.addEventListener('pointerup', (e) => {
  pointerIsDown = false;
  renderer.domElement.style.cursor = currentNavMode === 'orbit' ? 'crosshair' : 'grab';
  const dx = e.clientX - pointerDownPos.x;
  const dy = e.clientY - pointerDownPos.y;
  if (Math.hypot(dx, dy) > 10) return;

  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);

  const pickables = [];
  for (const [, item] of targetMeshes.entries()) {
    pickables.push(item.hitMesh, item.sphere);
  }
  const hits = raycaster.intersectObjects(pickables, false);
  if (hits.length > 0) {
    const tid = hits[0].object?.userData?.targetId;
    if (tid) {
      postToHost({ type: 'selectProfile', targetId: tid });
    }
  } else {
    postToHost({ type: 'deselectTarget' });
  }
});

function applyBuildingStyle(activeFloor, xrayMode) {
  currentActiveFloor = activeFloor;
  currentXrayMode = xrayMode;

  floorGroups.forEach((fg, idx) => {
    const floorNum = idx + 1;
    const edgeMat = floorEdgeMaterials[idx];
    if (edgeMat) {
      edgeMat.color.set(activeFloor === floorNum ? '#FACC15' : '#7BD0FF');
    }
    fg.traverse((obj) => {
      if (!obj.material) return;
      if (activeFloor !== null && floorNum > activeFloor) {
        obj.material.opacity = 0.04;
      } else if (activeFloor !== null && floorNum === activeFloor) {
        obj.material.opacity = xrayMode ? 0.25 : 0.48;
      } else {
        obj.material.opacity = xrayMode ? 0.14 : 0.34;
      }
    });
  });
  roof.visible = activeFloor === null;
  heliRing.visible = activeFloor === null;

  if (tilesRenderer) {
    applyTilesXrayMaterial(tilesRenderer.group, xrayMode);
  }
  applyOsmStyle(xrayMode);
}

function updateTargets(targets) {
  const list = targets || [];
  const activeIds = new Set(list.map((t) => t.id));

  for (const [id, item] of targetMeshes.entries()) {
    if (!activeIds.has(id)) {
      scene.remove(item.root);
      scene.remove(item.halo);
      scene.remove(item.dropLine);
      scene.remove(item.trailLine);
      item.label.remove();
      targetMeshes.delete(id);
      targetGroundCache.delete(id);
    }
  }

  const maxRange = currentMapMode === 'cutaway' ? 75 : 400;
  const usingGoogle3D = Boolean(tilesRenderer && tilesRenderer.group.visible);

  for (const t of list) {
    const item = getOrCreateTargetVisual(t);
    const rawX = Number(t.x) || 0;
    const rawZ = Number(t.z) || 0;
    const x = Math.max(-maxRange, Math.min(maxRange, rawX));
    const relY = Math.max(0.6, Math.min(120, Number(t.y) || 1.4));
    const z = Math.max(-maxRange, Math.min(maxRange, rawZ));

    // Align directly to Google 3D surface elevation at this exact (x, z) so targets never float above the ground!
    const groundY = usingGoogle3D ? getTargetGroundY(t.id, x, z) : 0;
    const clampedAboveGround = usingGoogle3D ? Math.max(1.2, relY) : relY;
    const worldY = groundY + clampedAboveGround;

    item.lastPos = { x, z, relY };
    item.root.position.set(x, worldY, z);
    item.halo.position.set(x, groundY + 0.18, z);
    item.headingPivot.rotation.y = -((Number(t.heading) || 0) * Math.PI) / 180;

    const dp = item.dropLine.geometry.attributes.position;
    dp.setXYZ(0, x, groundY + 0.08, z);
    dp.setXYZ(1, x, worldY, z);
    dp.needsUpdate = true;
    item.dropLine.computeLineDistances();

    if (Array.isArray(t.trail) && t.trail.length > 1) {
      const pts = t.trail.map((p) => {
        const px = Math.max(-maxRange, Math.min(maxRange, p.x));
        const pz = Math.max(-maxRange, Math.min(maxRange, p.z));
        const py = Math.max(0.45, Math.min(120, p.y));
        return new THREE.Vector3(px, groundY + (usingGoogle3D ? Math.max(0.6, py) : py), pz);
      });
      item.trailLine.geometry.dispose();
      item.trailLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    }

    const latStr = typeof t.lat === 'number' ? t.lat.toFixed(5) : '—';
    const lonStr = typeof t.lon === 'number' ? t.lon.toFixed(5) : '—';
    const count = Number(mediaCounts[t.id] || 0);
    const isMe = myTargetId && t.id === myTargetId;
    const avatarUrl = typeof t.avatarUrl === 'string' && t.avatarUrl.trim() ? t.avatarUrl.trim() : '';
    const initials = (t.callsign || 'TR')
      .replace(/[^a-zA-Z0-9 ]/g, '')
      .trim()
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'TR';
    const avatarSig = avatarUrl + '|' + initials + '|' + (t.color || '');

    if (item.lastAvatarSig !== avatarSig) {
      item.lastAvatarSig = avatarSig;
      item.avatarSlot.style.borderColor = t.color || '#7BD0FF';
      if (avatarUrl) {
        item.avatarSlot.innerHTML = '';
        const imgEl = document.createElement('img');
        imgEl.className = 'tag-avatar-img';
        imgEl.src = avatarUrl;
        imgEl.alt = t.callsign || 'Tracker';
        item.avatarSlot.appendChild(imgEl);
      } else {
        item.avatarSlot.innerHTML =
          '<span class="tag-avatar-initials">' + escapeHtml(initials) + '</span>';
      }
    }

    item.bodySlot.innerHTML =
      '<div class="row1">' +
      '<span>' + escapeHtml(t.callsign) + '</span>' +
      (isMe ? '<span class="own">YOU</span>' : '') +
      '<span class="sub">F' + t.floor + ' · ' + relY.toFixed(1) + 'm</span>' +
      (count > 0 ? '<span class="media-badge">📷 ' + count + '</span>' : '') +
      '</div>' +
      '<span class="gps">' + latStr + ', ' + lonStr + ' · TAP PROFILE &amp; SOLO</span>';
  }
}

function handleMessage(raw) {
  try {
    const msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'state') {
      lockedTargetId = msg.lockedTargetId || null;
      myTargetId = msg.myTargetId || null;
      mediaCounts = msg.mediaCounts || {};
      if (msg.navMode) applyNavMode(msg.navMode);
      applyBuildingStyle(msg.activeFloor ?? null, Boolean(msg.xrayMode));
      updateTargets(msg.targets || []);
    } else if (msg.type === 'mapConfig') {
      const nextMode = msg.mapMode || 'google3d';
      const nextKey = msg.googleMapsApiKey || '';
      const nextOrigin = msg.origin || currentOrigin;
      const originChanged =
        Math.abs(nextOrigin.lat - currentOrigin.lat) > 0.0001 ||
        Math.abs(nextOrigin.lon - currentOrigin.lon) > 0.0001 ||
        Math.abs((nextOrigin.alt || 0) - (currentOrigin.alt || 0)) > 2;
      const modeChanged = nextMode !== currentMapMode || nextKey !== currentGoogleApiKey;
      currentMapMode = nextMode;
      currentGoogleApiKey = nextKey;
      currentOrigin = nextOrigin;
      if (!mapInitialized || modeChanged || originChanged) {
        mapInitialized = true;
        syncMapLayer();
      }
    } else if (msg.type === 'glb') {
      loadCustomGlb(msg.base64 || null);
    }
  } catch {}
}

window.addEventListener('message', (e) => handleMessage(e.data));
document.addEventListener('message', (e) => handleMessage(e.data));

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (tilesRenderer) {
    tilesRenderer.setResolutionFromRenderer(camera, renderer);
  }
});

const projVec = new THREE.Vector3();
const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);
  const elapsed = clock.getElapsedTime();

  if (lockedTargetId && targetMeshes.has(lockedTargetId)) {
    controls.target.lerp(targetMeshes.get(lockedTargetId).root.position, 0.08);
  }
  controls.update();

  if (tilesRenderer && tilesRenderer.group.visible) {
    camera.updateMatrixWorld();
    googleTilesContainer.updateMatrixWorld(true);
    tilesRenderer.setCamera(camera);
    tilesRenderer.setResolutionFromRenderer(camera, renderer);
    tilesRenderer.update();

    // Periodically re-align stationary targets as higher-LOD Google 3D street meshes stream in
    const nowMs = performance.now();
    if (nowMs - lastGroundResampleTime > 1200) {
      lastGroundResampleTime = nowMs;
      for (const [id, item] of targetMeshes.entries()) {
        if (!item.lastPos) continue;
        const { x, z, relY } = item.lastPos;
        const groundY = getTargetGroundY(id, x, z, true);
        const worldY = groundY + Math.max(1.2, relY);
        item.root.position.y = worldY;
        item.halo.position.set(x, groundY + 0.18, z);
        const dp = item.dropLine.geometry.attributes.position;
        dp.setXYZ(0, x, groundY + 0.08, z);
        dp.setXYZ(1, x, worldY, z);
        dp.needsUpdate = true;
        item.dropLine.computeLineDistances();
      }
      // Also keep the yellow origin ring flush with Google 3D ground at (0, 0)
      const originGroundY = sampleSurfaceYAt(0, 0);
      if (originGroundY !== null) {
        originRing.position.y = originGroundY + 0.2;
      }
    }
  }

  for (const [, item] of targetMeshes.entries()) {
    const pulse = 1 + Math.sin(elapsed * 4.2) * 0.22;
    item.halo.scale.setScalar(pulse);

    projVec.copy(item.root.position);
    projVec.y += 1.5;
    projVec.project(camera);

    if (projVec.z > 1) {
      item.label.style.display = 'none';
    } else {
      item.label.style.display = 'block';
      item.label.style.left = (projVec.x * 0.5 + 0.5) * window.innerWidth + 'px';
      item.label.style.top = (-projVec.y * 0.5 + 0.5) * window.innerHeight + 'px';
    }
  }

  renderer.render(scene, camera);
}
animate();

// Load satellite + textured 3D buildings immediately around default origin even before first host message
loadSatelliteGround(currentOrigin);
postToHost({ type: 'ready' });
</script>
</body>
</html>`;

export const Scene3D: React.FC<Scene3DProps> = ({
  targets,
  origin,
  activeFloor,
  xrayMode,
  lockedTargetId,
  customGlbBase64,
  mapMode,
  navMode,
  googleMapsApiKey,
  mediaCounts,
  myTargetId,
  onSelectTarget,
  onDeselectTarget,
  onUnlockCamera,
  onMapStatusChange,
}) => {
  const webViewRef = useRef<WebViewHandle | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const latestRef = useRef({
    targets,
    origin,
    activeFloor,
    xrayMode,
    lockedTargetId,
    customGlbBase64,
    mapMode,
    navMode,
    googleMapsApiKey,
    mediaCounts,
    myTargetId,
    onSelectTarget,
    onDeselectTarget,
    onUnlockCamera,
    onMapStatusChange,
  });
  latestRef.current = {
    targets,
    origin,
    activeFloor,
    xrayMode,
    lockedTargetId,
    customGlbBase64,
    mapMode,
    navMode,
    googleMapsApiKey,
    mediaCounts,
    myTargetId,
    onSelectTarget,
    onDeselectTarget,
    onUnlockCamera,
    onMapStatusChange,
  };
  const source = useMemo(() => ({ html: SCENE_HTML }), []);

  const postToScene = (payload: unknown) => {
    const data = JSON.stringify(payload);
    if (Platform.OS === 'web') {
      iframeRef.current?.contentWindow?.postMessage(data, '*');
    } else {
      webViewRef.current?.postMessage(data);
    }
  };

  const sendState = () => {
    const s = latestRef.current;
    postToScene({
      type: 'state',
      targets: s.targets,
      activeFloor: s.activeFloor,
      xrayMode: s.xrayMode,
      lockedTargetId: s.lockedTargetId,
      navMode: s.navMode,
      mediaCounts: s.mediaCounts,
      myTargetId: s.myTargetId,
    });
  };

  const sendMapConfig = () => {
    const s = latestRef.current;
    postToScene({
      type: 'mapConfig',
      mapMode: s.mapMode,
      googleMapsApiKey: s.googleMapsApiKey,
      origin: s.origin,
    });
  };

  const handleIncomingRaw = (raw: string) => {
    try {
      const msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ready') {
        sendMapConfig();
        sendState();
        if (latestRef.current.customGlbBase64) {
          postToScene({ type: 'glb', base64: latestRef.current.customGlbBase64 });
        }
      } else if (msg.type === 'selectProfile' && typeof msg.targetId === 'string') {
        latestRef.current.onSelectTarget?.(msg.targetId);
      } else if (msg.type === 'deselectTarget') {
        latestRef.current.onDeselectTarget?.();
      } else if (msg.type === 'unlockCamera') {
        latestRef.current.onUnlockCamera?.();
      } else if (msg.type === 'mapStatus') {
        latestRef.current.onMapStatusChange?.({
          mode: msg.mode,
          activeLayer: msg.activeLayer,
          state: msg.state,
          detail: msg.detail,
        });
      }
    } catch {
      // ignore malformed messages
    }
  };

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onWinMsg = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      handleIncomingRaw(ev.data);
    };
    window.addEventListener('message', onWinMsg);
    return () => window.removeEventListener('message', onWinMsg);
  }, []);

  useEffect(() => {
    sendState();
  }, [targets, activeFloor, xrayMode, lockedTargetId, navMode, mediaCounts, myTargetId]);

  useEffect(() => {
    sendMapConfig();
  }, [mapMode, googleMapsApiKey, origin.lat, origin.lon, origin.alt]);

  useEffect(() => {
    postToScene({ type: 'glb', base64: customGlbBase64 });
  }, [customGlbBase64]);

  const handleWebViewMessage = (event: WebViewMessageEvent) => {
    handleIncomingRaw(event.nativeEvent.data);
  };

  if (Platform.OS === 'web') {
    return (
      <View style={styles.container}>
        {React.createElement('iframe', {
          ref: iframeRef,
          srcDoc: SCENE_HTML,
          title: 'Spatial 3D Map Viewport',
          style: {
            width: '100%',
            height: '100%',
            border: 'none',
            display: 'block',
            backgroundColor: stitch.colors.background,
          },
        })}
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <WebView
        ref={webViewRef}
        source={source}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        onMessage={handleWebViewMessage}
        style={styles.webview}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: stitch.colors.background },
  webview: { flex: 1, backgroundColor: stitch.colors.background },
});
