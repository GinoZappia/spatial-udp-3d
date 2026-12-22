export interface GeoOrigin {
  lat: number;
  lon: number;
  alt: number;
  floorHeightM: number;
  floors: number;
  seaLevelPressureHpa: number;
}

export interface TargetPoint3D {
  x: number; // East (meters)
  y: number; // Up (meters) — Three.js Y-up
  z: number; // South (meters) — Three.js Z points South (+North = -Z)
}

export interface TargetState {
  id: string;
  callsign: string;
  color: string;
  avatarUrl?: string | null;
  videoStreamUrl?: string | null;
  lat: number;
  lon: number;
  alt: number;
  relAlt: number;
  x: number; // East meters
  y: number; // Up meters (height above origin)
  z: number; // South meters (-North)
  ueX: number; // Unreal X (cm, East)
  ueY: number; // Unreal Y (cm, South)
  ueZ: number; // Unreal Z (cm, Up)
  floor: number;
  heading: number; // degrees 0..360
  speed: number; // m/s
  pressureHpa?: number;
  accuracy?: number;
  source: 'sensagram' | 'beacon' | 'sim' | 'udp';
  updatedAt: number;
  trail: TargetPoint3D[];
}

export const DEFAULT_ORIGIN: GeoOrigin = {
  lat: Number(process.env.EXPO_PUBLIC_ORIGIN_LAT) || 37.422,
  lon: Number(process.env.EXPO_PUBLIC_ORIGIN_LON) || -122.0841,
  alt: Number(process.env.EXPO_PUBLIC_ORIGIN_ALT) || 10.0,
  floorHeightM: 3.6,
  floors: 4,
  seaLevelPressureHpa: 1013.25,
};

const EARTH_RADIUS_M = 6378137;

/**
 * Converts WGS84 (lat, lon, alt) to local Three.js meters (x=East, y=Up, z=South)
 * and Unreal Engine centimeters (ueX=East, ueY=South, ueZ=Up).
 */
export function wgs84ToLocal3D(
  lat: number,
  lon: number,
  alt: number,
  origin: GeoOrigin,
  relAltOverride?: number
) {
  const dLatRad = ((lat - origin.lat) * Math.PI) / 180;
  const dLonRad = ((lon - origin.lon) * Math.PI) / 180;
  const meanLatRad = ((origin.lat * Math.PI) / 180);

  const eastM = dLonRad * EARTH_RADIUS_M * Math.cos(meanLatRad);
  const northM = dLatRad * EARTH_RADIUS_M;
  const upM = typeof relAltOverride === 'number' ? relAltOverride : alt - origin.alt;

  // Three.js is right-handed Y-up: +X East, +Y Up, -Z North (+Z South)
  const x = eastM;
  const y = upM;
  const z = -northM;

  // Unreal Engine is left-handed Z-up in centimeters
  const ueX = eastM * 100;
  const ueY = -northM * 100;
  const ueZ = upM * 100;

  const floor = Math.max(
    1,
    Math.min(origin.floors, Math.floor(Math.max(0, upM) / origin.floorHeightM) + 1)
  );

  return { x, y, z, ueX, ueY, ueZ, floor };
}

/**
 * Converts ambient barometric pressure (hPa) to altitude in meters using the
 * International Barometric Formula.
 */
export function pressureHpaToAltitudeM(
  pressureHpa: number,
  referenceHpa: number = 1013.25
): number {
  if (!Number.isFinite(pressureHpa) || pressureHpa <= 0) return 0;
  return 44330 * (1 - Math.pow(pressureHpa / referenceHpa, 0.190294957));
}

export const TARGET_PALETTE = [
  '#38BDF8',
  '#F97316',
  '#A855F7',
  '#22C55E',
  '#EC4899',
  '#EAB308',
];

export function pickTargetColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return TARGET_PALETTE[Math.abs(hash) % TARGET_PALETTE.length];
}
