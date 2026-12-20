import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { isSupabaseConfigured, supabase } from './supabase';

export const HOSPITAL_FLOORS = [1, 2, 3, 4] as const;
export const ROOMS_PER_FLOOR = 30;
export const DEFAULT_HOSTED_APP_URL = 'https://ginozappia.github.io/spatial-udp-3d/';

const STORAGE_ROOMS_KEY = '@hospital_access_rooms_v1';
const STORAGE_EVENTS_KEY = '@hospital_access_events_v1';
const STORAGE_RELAY_KEY = '@hospital_access_relay_config_v1';

// Unambiguous Crockford-like alphabet (no 0/O/1/I/L) for easy wall-placard reading
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface HospitalRoom {
  roomNumber: string; // e.g. '101'..'130', '201'..'230', '301'..'330', '401'..'430'
  floor: number; // 1 | 2 | 3 | 4
  verificationCode: string; // 6-char room placard code (e.g. 'K7M4Q2')
  occupied: boolean;
  patientLabel: string;
  passcode: string | null; // 6-digit numeric PIN chosen by the patient
  checkedInAt: string | null;
  lastUnlockAt: string | null;
  unlockCount: number;
  updatedAt: string;
}

export type HospitalEventType =
  | 'check_in'
  | 'passcode_updated'
  | 'door_unlock'
  | 'access_denied'
  | 'discharged'
  | 'code_rotated'
  | 'manual_relay';

export interface HospitalAccessEvent {
  id: string;
  timestamp: string;
  type: HospitalEventType;
  roomNumber: string;
  floor: number;
  actorLabel: string;
  doorId: string;
  detail: string;
  relayTriggered: boolean;
}

export interface RelayHardwareConfig {
  doorName: string;
  doorId: string;
  pulseDurationSec: number; // momentary dry-contact hold time (1..10s)
  relayPin: string; // hardware reference label (e.g. '5V COM/NO · GPIO17')
  webhookUrl: string; // optional ESP32 / Raspberry Pi / Shelly HTTP trigger URL
  authHeader: string; // optional Bearer token / shared secret for hardware endpoint
}

export interface InitialHospitalLink {
  mode: 'master' | 'patient' | 'visitor';
  roomNumber: string;
  verificationCode: string;
  doorId: string;
  isStandaloneLink: boolean;
}

export const DEFAULT_RELAY_CONFIG: RelayHardwareConfig = {
  doorName: 'Main Waiting Room Access Door',
  doorId: 'WAITING-ROOM-1',
  pulseDurationSec: 3,
  relayPin: '5V Dry Contact (COM / NO)',
  webhookUrl: '',
  authHeader: '',
};

export function normalizeRoomNumber(input: string): string {
  return input.replace(/[^0-9]/g, '').trim();
}

export function normalizeVerificationCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .trim();
}

export function formatVerificationCode(code: string): string {
  const clean = normalizeVerificationCode(code);
  if (clean.length === 6) {
    return `${clean.slice(0, 3)}-${clean.slice(3)}`;
  }
  return clean;
}

/**
 * Deterministic initial verification code per room number so printed QR placards
 * verify cleanly across devices even before Supabase cloud sync is enabled.
 * Staff can rotate a room's code to a random new one at any time on discharge.
 */
export function deriveDefaultRoomCode(roomNumber: string): string {
  let hash = 2166136261;
  const seed = `GZSS-HOSP-RM-${roomNumber}-V1`;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  let out = '';
  for (let i = 0; i < 6; i++) {
    hash = Math.imul(hash ^ (hash >>> 13), 1597334677) >>> 0;
    out += CODE_ALPHABET[hash % CODE_ALPHABET.length];
  }
  return out;
}

export function generateRandomRoomCode(): string {
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

/**
 * Generates 4 floors x 30 rooms per floor = 120 rooms (101–130, 201–230, 301–330, 401–430).
 */
export function generateDefaultHospitalRooms(): HospitalRoom[] {
  const now = new Date().toISOString();
  const rooms: HospitalRoom[] = [];
  for (const floor of HOSPITAL_FLOORS) {
    for (let idx = 1; idx <= ROOMS_PER_FLOOR; idx++) {
      const roomNumber = `${floor}${String(idx).padStart(2, '0')}`;
      rooms.push({
        roomNumber,
        floor,
        verificationCode: deriveDefaultRoomCode(roomNumber),
        occupied: false,
        patientLabel: '',
        passcode: null,
        checkedInAt: null,
        lastUnlockAt: null,
        unlockCount: 0,
        updatedAt: now,
      });
    }
  }
  return rooms;
}

export function getAppBaseUrl(): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
    const { origin, pathname } = window.location;
    if (origin && origin !== 'null' && !origin.startsWith('file:')) {
      const cleanPath = pathname.endsWith('/') ? pathname : `${pathname}/`;
      return `${origin}${cleanPath}`;
    }
  }
  return DEFAULT_HOSTED_APP_URL;
}

export function buildPatientRoomUrl(roomNumber: string, verificationCode: string): string {
  const base = getAppBaseUrl();
  const cleanRoom = encodeURIComponent(normalizeRoomNumber(roomNumber));
  const cleanCode = encodeURIComponent(normalizeVerificationCode(verificationCode));
  return `${base}?mode=patient&room=${cleanRoom}&code=${cleanCode}`;
}

export function buildVisitorDoorUrl(doorId: string = DEFAULT_RELAY_CONFIG.doorId): string {
  const base = getAppBaseUrl();
  return `${base}?mode=visitor&door=${encodeURIComponent(doorId || DEFAULT_RELAY_CONFIG.doorId)}`;
}

export function parseInitialHospitalLink(): InitialHospitalLink {
  const fallback: InitialHospitalLink = {
    mode: 'master',
    roomNumber: '',
    verificationCode: '',
    doorId: DEFAULT_RELAY_CONFIG.doorId,
    isStandaloneLink: false,
  };

  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    return fallback;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    const rawMode = (params.get('mode') || params.get('portal') || '').toLowerCase();
    if (rawMode === 'patient' || rawMode === 'checkin' || rawMode === 'room') {
      return {
        mode: 'patient',
        roomNumber: normalizeRoomNumber(params.get('room') || ''),
        verificationCode: normalizeVerificationCode(params.get('code') || params.get('token') || ''),
        doorId: DEFAULT_RELAY_CONFIG.doorId,
        isStandaloneLink: true,
      };
    }
    if (rawMode === 'visitor' || rawMode === 'relative' || rawMode === 'door') {
      return {
        mode: 'visitor',
        roomNumber: normalizeRoomNumber(params.get('room') || ''),
        verificationCode: '',
        doorId: (params.get('door') || DEFAULT_RELAY_CONFIG.doorId).trim(),
        isStandaloneLink: true,
      };
    }
  } catch {
    // ignore malformed URL params
  }

  return fallback;
}

export function verifyRoomPlacard(
  rooms: HospitalRoom[],
  roomNumberInput: string,
  codeInput: string
): { valid: boolean; room: HospitalRoom | null; error: string | null } {
  const cleanRoom = normalizeRoomNumber(roomNumberInput);
  const cleanCode = normalizeVerificationCode(codeInput);

  if (!cleanRoom) {
    return { valid: false, room: null, error: 'Please enter your room number (e.g. 112, 212, 312, 412).' };
  }

  const room = rooms.find((r) => r.roomNumber === cleanRoom) ?? null;
  if (!room) {
    return {
      valid: false,
      room: null,
      error: `Room ${cleanRoom} was not found. Valid rooms are 101–130, 201–230, 301–330, and 401–430.`,
    };
  }

  if (!cleanCode) {
    return {
      valid: false,
      room,
      error: 'Please scan your room QR code or enter the 6-character Room Verification Code from the wall placard.',
    };
  }

  if (normalizeVerificationCode(room.verificationCode) !== cleanCode) {
    return {
      valid: false,
      room,
      error: `Verification code does not match Room ${cleanRoom}. Check the printed QR placard inside your room.`,
    };
  }

  return { valid: true, room, error: null };
}

export function validateSixDigitPasscode(pin: string): string | null {
  const clean = pin.replace(/[^0-9]/g, '');
  if (clean.length !== 6) {
    return 'Passcode must be exactly 6 digits (0–9).';
  }
  return null;
}

// ============================================================================
// Local Storage Persistence
// ============================================================================

export async function loadHospitalStateLocal(): Promise<{
  rooms: HospitalRoom[];
  events: HospitalAccessEvent[];
  relayConfig: RelayHardwareConfig;
}> {
  const defaults = generateDefaultHospitalRooms();
  let rooms = defaults;
  let events: HospitalAccessEvent[] = [];
  let relayConfig: RelayHardwareConfig = { ...DEFAULT_RELAY_CONFIG };

  try {
    const rawRooms = await AsyncStorage.getItem(STORAGE_ROOMS_KEY);
    if (rawRooms) {
      const parsed = JSON.parse(rawRooms) as HospitalRoom[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        const byNum = new Map(parsed.map((r) => [r.roomNumber, r]));
        rooms = defaults.map((def) => byNum.get(def.roomNumber) ?? def);
      }
    }
  } catch {
    // keep defaults
  }

  try {
    const rawEvents = await AsyncStorage.getItem(STORAGE_EVENTS_KEY);
    if (rawEvents) {
      const parsed = JSON.parse(rawEvents) as HospitalAccessEvent[];
      if (Array.isArray(parsed)) events = parsed.slice(0, 250);
    }
  } catch {
    // keep empty
  }

  try {
    const rawRelay = await AsyncStorage.getItem(STORAGE_RELAY_KEY);
    if (rawRelay) {
      const parsed = JSON.parse(rawRelay) as Partial<RelayHardwareConfig>;
      relayConfig = { ...DEFAULT_RELAY_CONFIG, ...parsed };
    }
  } catch {
    // keep default
  }

  return { rooms, events, relayConfig };
}

export async function saveHospitalRoomsLocal(rooms: HospitalRoom[]): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_ROOMS_KEY, JSON.stringify(rooms));
  } catch {
    // ignore storage errors
  }
}

export async function saveHospitalEventsLocal(events: HospitalAccessEvent[]): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_EVENTS_KEY, JSON.stringify(events.slice(0, 250)));
  } catch {
    // ignore storage errors
  }
}

export async function saveRelayConfigLocal(config: RelayHardwareConfig): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_RELAY_KEY, JSON.stringify(config));
  } catch {
    // ignore storage errors
  }
}

// ============================================================================
// Optional Supabase Cloud Sync (Enables Cross-Device Phone -> Waiting Room)
// ============================================================================

interface SupabaseHospitalRoomRow {
  room_number: string;
  floor: number;
  verification_code: string;
  occupied: boolean;
  patient_label: string;
  passcode: string | null;
  checked_in_at: string | null;
  last_unlock_at: string | null;
  unlock_count: number;
  updated_at: string;
}

interface SupabaseHospitalEventRow {
  id: string;
  created_at: string;
  event_type: HospitalEventType;
  room_number: string;
  floor: number;
  actor_label: string;
  door_id: string;
  detail: string;
  relay_triggered: boolean;
}

export function mapSupabaseRoomRow(row: SupabaseHospitalRoomRow): HospitalRoom {
  return {
    roomNumber: row.room_number,
    floor: row.floor,
    verificationCode: row.verification_code,
    occupied: Boolean(row.occupied),
    patientLabel: row.patient_label || '',
    passcode: row.passcode ?? null,
    checkedInAt: row.checked_in_at ?? null,
    lastUnlockAt: row.last_unlock_at ?? null,
    unlockCount: Number(row.unlock_count) || 0,
    updatedAt: row.updated_at || new Date().toISOString(),
  };
}

export function mapSupabaseEventRow(row: SupabaseHospitalEventRow): HospitalAccessEvent {
  return {
    id: row.id,
    timestamp: row.created_at,
    type: row.event_type,
    roomNumber: row.room_number,
    floor: row.floor,
    actorLabel: row.actor_label || '',
    doorId: row.door_id || DEFAULT_RELAY_CONFIG.doorId,
    detail: row.detail || '',
    relayTriggered: Boolean(row.relay_triggered),
  };
}

export async function fetchHospitalStateFromSupabase(): Promise<{
  synced: boolean;
  rooms: HospitalRoom[] | null;
  events: HospitalAccessEvent[] | null;
  error: string | null;
}> {
  if (!isSupabaseConfigured || !supabase) {
    return { synced: false, rooms: null, events: null, error: null };
  }

  try {
    const [roomsRes, eventsRes] = await Promise.all([
      supabase.from('hospital_rooms').select('*').order('room_number', { ascending: true }),
      supabase
        .from('hospital_access_events')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(150),
    ]);

    if (roomsRes.error || eventsRes.error) {
      return {
        synced: false,
        rooms: null,
        events: null,
        error: roomsRes.error?.message || eventsRes.error?.message || 'Supabase table unavailable',
      };
    }

    const defaults = generateDefaultHospitalRooms();
    const remoteRows = (roomsRes.data as SupabaseHospitalRoomRow[] | null) ?? [];
    const byNum = new Map(remoteRows.map((r) => [r.room_number, mapSupabaseRoomRow(r)]));
    const mergedRooms = defaults.map((def) => byNum.get(def.roomNumber) ?? def);
    const mappedEvents = ((eventsRes.data as SupabaseHospitalEventRow[] | null) ?? []).map(
      mapSupabaseEventRow
    );

    return { synced: true, rooms: mergedRooms, events: mappedEvents, error: null };
  } catch (e: unknown) {
    return {
      synced: false,
      rooms: null,
      events: null,
      error: e instanceof Error ? e.message : 'Supabase sync failed',
    };
  }
}

export async function syncRoomToSupabase(room: HospitalRoom): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  try {
    await supabase.from('hospital_rooms').upsert(
      {
        room_number: room.roomNumber,
        floor: room.floor,
        verification_code: room.verificationCode,
        occupied: room.occupied,
        patient_label: room.patientLabel,
        passcode: room.passcode,
        checked_in_at: room.checkedInAt,
        last_unlock_at: room.lastUnlockAt,
        unlock_count: room.unlockCount,
        updated_at: room.updatedAt,
      },
      { onConflict: 'room_number' }
    );
  } catch {
    // non-fatal; local state remains intact
  }
}

export async function syncEventToSupabase(ev: HospitalAccessEvent): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  try {
    await supabase.from('hospital_access_events').insert({
      event_type: ev.type,
      room_number: ev.roomNumber,
      floor: ev.floor,
      actor_label: ev.actorLabel,
      door_id: ev.doorId,
      detail: ev.detail,
      relay_triggered: ev.relayTriggered,
    });
  } catch {
    // non-fatal
  }
}

// ============================================================================
// 5V Dry Contact Relay Dispatch (Hardware Webhook + Supabase Relay Queue)
// ============================================================================

export async function dispatchRelayHardwareTrigger(params: {
  config: RelayHardwareConfig;
  roomNumber: string;
  actorLabel: string;
  reason: 'visitor_passcode' | 'staff_manual_test';
}): Promise<{
  webhookSent: boolean;
  webhookResult: string;
  supabaseQueued: boolean;
}> {
  const { config, roomNumber, actorLabel, reason } = params;
  const durationMs = Math.max(1, Math.min(10, config.pulseDurationSec || 3)) * 1000;
  const payload = {
    action: 'PULSE_DRY_CONTACT',
    voltage: '5V',
    contactType: 'NO_COM',
    relayPin: config.relayPin,
    doorId: config.doorId,
    doorName: config.doorName,
    roomNumber,
    actorLabel,
    reason,
    durationMs,
    triggeredAt: new Date().toISOString(),
  };

  let supabaseQueued = false;
  if (isSupabaseConfigured && supabase) {
    try {
      const { error } = await supabase.from('hospital_relay_commands').insert({
        door_id: config.doorId,
        room_number: roomNumber,
        action: 'PULSE_5V_DRY_CONTACT',
        duration_ms: durationMs,
        status: 'queued',
        requested_by: actorLabel || reason,
      });
      if (!error) supabaseQueued = true;
    } catch {
      // ignore if table not yet created
    }
  }

  let webhookSent = false;
  let webhookResult = 'Software relay energized (no hardware webhook URL configured yet)';

  const cleanUrl = (config.webhookUrl || '').trim();
  if (cleanUrl) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (config.authHeader.trim()) {
        headers.Authorization = config.authHeader.trim();
      }
      const res = await fetch(cleanUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      webhookSent = res.ok;
      webhookResult = res.ok
        ? `Hardware webhook HTTP ${res.status} OK`
        : `Hardware webhook HTTP ${res.status}`;
    } catch (e: unknown) {
      webhookResult = `Hardware webhook unreachable (${e instanceof Error ? e.message : 'network error'}) — software relay still fired`;
    }
  }

  return { webhookSent, webhookResult, supabaseQueued };
}
