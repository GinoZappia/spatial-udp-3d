export const PATROLS_STORAGE_KEY = '@spatial_profile_patrols_v1';

export interface ActivePatrolSession {
  targetId: string;
  callsign: string;
  startedAtMs: number;
  distanceM: number;
  elevationGainM: number;
  startAltM: number;
  minAltM: number;
  maxAltM: number;
  lastLat: number;
  lastLon: number;
  lastAltM: number;
  startLat: number;
  startLon: number;
  pointCount: number;
}

export function formatPatrolDuration(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(rem).padStart(2, '0')}s`;
  }
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

export function formatPatrolDistance(meters: number): string {
  const m = Math.max(0, meters || 0);
  if (m >= 1000) {
    const km = m / 1000;
    const mi = m / 1609.344;
    return `${km.toFixed(2)} km (${mi.toFixed(2)} mi)`;
  }
  const ft = m * 3.28084;
  return `${m.toFixed(1)} m (${Math.round(ft)} ft)`;
}

export function formatPatrolElevation(gainM: number, changeM: number): string {
  const g = Math.max(0, gainM || 0);
  const sign = changeM >= 0 ? '+' : '';
  return `+${g.toFixed(1)}m gain · Δ ${sign}${changeM.toFixed(1)}m`;
}
