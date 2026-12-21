export interface GpsPoint {
  lat: number;
  lon: number;
  label?: string;
}

/**
 * 4-corner GPS perimeter defining the on-site clock-in zone.
 * Ordered clockwise: NW -> NE -> SE -> SW.
 */
export const CLOCK_IN_PERIMETER: GpsPoint[] = [
  { lat: 34.06966, lon: -118.124495, label: 'Corner 1 (NW)' },
  { lat: 34.069704, lon: -118.123129, label: 'Corner 2 (NE)' },
  { lat: 34.067322, lon: -118.123027, label: 'Corner 3 (SE)' },
  { lat: 34.067371, lon: -118.124441, label: 'Corner 4 (SW)' },
];

export interface EmployeeRosterEntry {
  id: string;
  name: string;
  role: string;
}

export const EMPLOYEE_ROSTER: EmployeeRosterEntry[] = [
  { id: 'emp-gino-zappia', name: 'Gino Zappia', role: 'Security Solutions Lead' },
  { id: 'emp-ong', name: 'Ong', role: 'Field Security Officer' },
  { id: 'emp-danny', name: 'Danny', role: 'Field Security Officer' },
  { id: 'emp-omar', name: 'Omar', role: 'Field Security Officer' },
  { id: 'emp-artur', name: 'Artur', role: 'Field Security Officer' },
  { id: 'emp-captain-vram', name: 'Captain Vram', role: 'Site Captain' },
  { id: 'emp-tegran', name: 'Tegran', role: 'Field Security Officer' },
  { id: 'emp-oscar-rocha', name: 'Oscar Rocha', role: 'Field Security Officer' },
  { id: 'emp-jesus', name: 'Jesus', role: 'Field Security Officer' },
  { id: 'emp-ernestina-romero', name: 'Ernestina Romero', role: 'Field Security Officer' },
];

export type ClockInStatus = 'clocked_in' | 'clocked_out' | 'off_site';

export interface EmployeeClockRecord {
  employeeId: string;
  name: string;
  status: ClockInStatus;
  onLocation: boolean;
  clockInAt: number | null;
  clockOutAt: number | null;
  lastLat: number | null;
  lastLon: number | null;
  lastUpdatedAt: number | null;
  distanceToPerimeterM: number | null;
}

export interface ClockInLogEntry {
  id: string;
  employeeId: string;
  employeeName: string;
  action: 'clock_in' | 'clock_out' | 'left_perimeter';
  timestamp: number;
  lat: number | null;
  lon: number | null;
  note: string;
}

export const CLOCK_IN_RECORDS_STORAGE = '@spatial_employee_clockin_records_v1';
export const CLOCK_IN_LOGS_STORAGE = '@spatial_employee_clockin_logs_v1';

const EARTH_RADIUS_M = 6378137;

export function normalizeEmployeeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Matches a signed-in user's name against the official employee clock-in roster.
 * Supports exact case-insensitive match (ignoring extra whitespace).
 */
export function matchEmployeeByName(inputName: string): EmployeeRosterEntry | null {
  const normalized = normalizeEmployeeName(inputName);
  if (!normalized) return null;
  return (
    EMPLOYEE_ROSTER.find((emp) => normalizeEmployeeName(emp.name) === normalized) ?? null
  );
}

/**
 * Ray-casting point-in-polygon test in WGS84 (lat = y, lon = x).
 * Returns true if (lat, lon) lies inside or on the boundary of the polygon.
 */
export function isPointInPerimeter(
  lat: number,
  lon: number,
  polygon: GpsPoint[] = CLOCK_IN_PERIMETER
): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || polygon.length < 3) {
    return false;
  }

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lon;
    const yi = polygon[i].lat;
    const xj = polygon[j].lon;
    const yj = polygon[j].lat;

    // Check if point lies directly on segment (xi, yi) -> (xj, yj)
    const cross = (lon - xi) * (yj - yi) - (lat - yi) * (xj - xi);
    if (Math.abs(cross) < 1e-11) {
      const minX = Math.min(xi, xj) - 1e-9;
      const maxX = Math.max(xi, xj) + 1e-9;
      const minY = Math.min(yi, yj) - 1e-9;
      const maxY = Math.max(yi, yj) + 1e-9;
      if (lon >= minX && lon <= maxX && lat >= minY && lat <= maxY) {
        return true;
      }
    }

    const intersect =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + Number.EPSILON) + xi;
    if (intersect) inside = !inside;
  }

  return inside;
}

export function getPerimeterCentroid(polygon: GpsPoint[] = CLOCK_IN_PERIMETER): GpsPoint {
  const sum = polygon.reduce(
    (acc, pt) => ({ lat: acc.lat + pt.lat, lon: acc.lon + pt.lon }),
    { lat: 0, lon: 0 }
  );
  return {
    lat: sum.lat / polygon.length,
    lon: sum.lon / polygon.length,
  };
}

export function haversineDistanceM(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Returns 0 if the point is inside the perimeter; otherwise returns the
 * approximate shortest distance in meters to the polygon edges.
 */
export function distanceToPerimeterMeters(
  lat: number,
  lon: number,
  polygon: GpsPoint[] = CLOCK_IN_PERIMETER
): number {
  if (isPointInPerimeter(lat, lon, polygon)) return 0;
  const ref = getPerimeterCentroid(polygon);
  const cosLat = Math.cos((ref.lat * Math.PI) / 180);
  const toMeters = (pLat: number, pLon: number) => ({
    x: ((pLon - ref.lon) * Math.PI * EARTH_RADIUS_M * cosLat) / 180,
    y: ((pLat - ref.lat) * Math.PI * EARTH_RADIUS_M) / 180,
  });

  const p = toMeters(lat, lon);
  let minDist = Infinity;

  for (let i = 0; i < polygon.length; i++) {
    const a = toMeters(polygon[i].lat, polygon[i].lon);
    const b = toMeters(polygon[(i + 1) % polygon.length].lat, polygon[(i + 1) % polygon.length].lon);
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abLenSq = abx * abx + aby * aby;
    const t = abLenSq > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / abLenSq)) : 0;
    const cx = a.x + t * abx;
    const cy = a.y + t * aby;
    const dist = Math.hypot(p.x - cx, p.y - cy);
    if (dist < minDist) minDist = dist;
  }

  return Number.isFinite(minDist) ? Math.round(minDist) : 0;
}

export function createInitialClockRecords(): Record<string, EmployeeClockRecord> {
  const records: Record<string, EmployeeClockRecord> = {};
  for (const emp of EMPLOYEE_ROSTER) {
    records[emp.id] = {
      employeeId: emp.id,
      name: emp.name,
      status: 'off_site',
      onLocation: false,
      clockInAt: null,
      clockOutAt: null,
      lastLat: null,
      lastLon: null,
      lastUpdatedAt: null,
      distanceToPerimeterM: null,
    };
  }
  return records;
}
