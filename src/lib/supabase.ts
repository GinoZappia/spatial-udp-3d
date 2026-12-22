import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { GeoOrigin, TargetState } from './geo';

const SUPABASE_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://bwfoveqhywwphbyqahgh.supabase.co';
const SUPABASE_ANON_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
  'sb_publishable_3oZ4P1PHCeuMsl3rHdmP5Q_jE4shWZ2';
const LOCAL_DEVICE_ID_KEY = '@spatial_udp_local_device_id';
export const PROFILE_MEDIA_BUCKET = 'profile-media';

export const isSupabaseConfigured =
  Boolean(SUPABASE_URL) &&
  Boolean(SUPABASE_ANON_KEY) &&
  !SUPABASE_URL.includes('YOUR_PROJECT_ID');

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        storage: AsyncStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
      },
    })
  : null;

export interface DeviceIdentity {
  userId: string | null;
  targetId: string;
  anonymousDisabled: boolean;
  error: string | null;
}

export interface GpsProfileRow {
  target_id: string;
  owner_user_id: string;
  callsign: string;
  bio: string;
  avatar_url: string | null;
  last_lat: number | null;
  last_lon: number | null;
  last_alt: number | null;
  last_floor: number | null;
  updated_at: string;
  created_at: string;
}

export interface ProfileMediaRow {
  id: string;
  target_id: string;
  owner_user_id: string;
  media_type: 'photo' | 'video';
  storage_path: string;
  public_url: string;
  caption: string;
  mime_type: string | null;
  file_size_bytes: number | null;
  captured_lat: number | null;
  captured_lon: number | null;
  captured_alt: number | null;
  captured_floor: number | null;
  created_at: string;
}

export interface ProfilePatrolRow {
  id: string;
  target_id: string;
  owner_user_id: string;
  callsign: string;
  started_at: string;
  ended_at: string;
  duration_sec: number;
  distance_m: number;
  elevation_gain_m: number;
  elevation_change_m: number;
  min_alt_m: number | null;
  max_alt_m: number | null;
  point_count: number;
  start_lat: number | null;
  start_lon: number | null;
  end_lat: number | null;
  end_lon: number | null;
  created_at: string;
}

async function getOrCreateLocalDeviceTargetId(): Promise<string> {
  try {
    const existing = await AsyncStorage.getItem(LOCAL_DEVICE_ID_KEY);
    if (existing) return existing;
    const generated = `phone-${Math.random().toString(36).slice(2, 10)}`;
    await AsyncStorage.setItem(LOCAL_DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return 'phone-local';
  }
}

/**
 * Ensures this physical phone has a persistent Supabase Auth identity
 * (via Anonymous Sign-In) so Postgres & Storage RLS strictly enforce
 * owner-only photo/video uploads per GPS profile.
 */
export async function ensureDeviceIdentity(): Promise<DeviceIdentity> {
  const fallbackTargetId = await getOrCreateLocalDeviceTargetId();

  if (!supabase) {
    return {
      userId: null,
      targetId: fallbackTargetId,
      anonymousDisabled: false,
      error: 'Supabase not configured',
    };
  }

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const existingUser = sessionData?.session?.user;
    if (existingUser?.id) {
      return {
        userId: existingUser.id,
        targetId: `phone-${existingUser.id.slice(0, 8)}`,
        anonymousDisabled: false,
        error: null,
      };
    }

    const { data, error } = await supabase.auth.signInAnonymously();
    if (error || !data.user) {
      const msg = error?.message ?? 'Could not create anonymous device session';
      const isDisabled =
        msg.toLowerCase().includes('anonymous') ||
        (error as { code?: string } | null)?.code === 'anonymous_provider_disabled';
      return {
        userId: null,
        targetId: fallbackTargetId,
        anonymousDisabled: isDisabled,
        error: msg,
      };
    }

    return {
      userId: data.user.id,
      targetId: `phone-${data.user.id.slice(0, 8)}`,
      anonymousDisabled: false,
      error: null,
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Auth initialization failed';
    return {
      userId: null,
      targetId: fallbackTargetId,
      anonymousDisabled: false,
      error: msg,
    };
  }
}

export async function upsertOwnGpsProfile(params: {
  targetId: string;
  ownerUserId: string;
  callsign: string;
  bio?: string;
  avatarUrl?: string | null;
  lat?: number;
  lon?: number;
  alt?: number;
  floor?: number;
}) {
  if (!supabase) return { data: null, error: 'Supabase not configured' };

  const row: Record<string, unknown> = {
    target_id: params.targetId,
    owner_user_id: params.ownerUserId,
    callsign: params.callsign || 'MY-PHONE',
    updated_at: new Date().toISOString(),
  };
  if (typeof params.bio === 'string') row.bio = params.bio;
  if (typeof params.avatarUrl === 'string') row.avatar_url = params.avatarUrl;
  if (typeof params.lat === 'number') row.last_lat = params.lat;
  if (typeof params.lon === 'number') row.last_lon = params.lon;
  if (typeof params.alt === 'number') row.last_alt = params.alt;
  if (typeof params.floor === 'number') row.last_floor = params.floor;

  const { data, error } = await supabase
    .from('gps_profiles')
    .upsert(row, { onConflict: 'target_id' })
    .select()
    .single();

  return { data: (data as GpsProfileRow | null) ?? null, error: error?.message ?? null };
}

export async function claimUnownedGpsProfile(params: {
  targetId: string;
  ownerUserId: string;
  callsign: string;
  lat?: number;
  lon?: number;
  alt?: number;
  floor?: number;
}) {
  if (!supabase) return { data: null, error: 'Supabase not configured' };

  const { data, error } = await supabase
    .from('gps_profiles')
    .insert({
      target_id: params.targetId,
      owner_user_id: params.ownerUserId,
      callsign: params.callsign,
      last_lat: params.lat ?? null,
      last_lon: params.lon ?? null,
      last_alt: params.alt ?? null,
      last_floor: params.floor ?? null,
    })
    .select()
    .single();

  return { data: (data as GpsProfileRow | null) ?? null, error: error?.message ?? null };
}

export async function fetchGpsProfile(targetId: string) {
  if (!supabase) return { data: null, error: 'Supabase not configured' };
  const { data, error } = await supabase
    .from('gps_profiles')
    .select('*')
    .eq('target_id', targetId)
    .maybeSingle();
  return { data: (data as GpsProfileRow | null) ?? null, error: error?.message ?? null };
}

export async function fetchProfileMedia(targetId: string) {
  if (!supabase) return { data: [] as ProfileMediaRow[], error: 'Supabase not configured' };
  const { data, error } = await supabase
    .from('profile_media')
    .select('*')
    .eq('target_id', targetId)
    .order('created_at', { ascending: false });
  return { data: (data as ProfileMediaRow[] | null) ?? [], error: error?.message ?? null };
}

export async function fetchAllMediaCounts(): Promise<Record<string, number>> {
  if (!supabase) return {};
  const { data, error } = await supabase.from('profile_media').select('target_id');
  if (error || !data) return {};
  const counts: Record<string, number> = {};
  for (const row of data as Array<{ target_id: string }>) {
    counts[row.target_id] = (counts[row.target_id] || 0) + 1;
  }
  return counts;
}

export async function fetchAllProfileAvatars(): Promise<Record<string, string>> {
  if (!supabase) return {};
  const { data, error } = await supabase
    .from('gps_profiles')
    .select('target_id, avatar_url')
    .not('avatar_url', 'is', null);
  if (error || !data) return {};
  const avatars: Record<string, string> = {};
  for (const row of data as Array<{ target_id: string; avatar_url: string | null }>) {
    if (row.avatar_url) avatars[row.target_id] = row.avatar_url;
  }
  return avatars;
}

export async function fetchActiveGpsProfiles(maxAgeMinutes = 120): Promise<GpsProfileRow[]> {
  if (!supabase) return [];
  const cutoff = new Date(Date.now() - maxAgeMinutes * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('gps_profiles')
    .select('*')
    .not('last_lat', 'is', null)
    .not('last_lon', 'is', null)
    .gte('updated_at', cutoff)
    .order('updated_at', { ascending: false })
    .limit(50);
  if (error || !data) return [];
  return data as GpsProfileRow[];
}

export async function fetchProfilePatrols(targetId: string) {
  if (!supabase) return { data: [] as ProfilePatrolRow[], error: 'Supabase not configured' };
  const { data, error } = await supabase
    .from('profile_patrols')
    .select('*')
    .eq('target_id', targetId)
    .order('created_at', { ascending: false });
  return { data: (data as ProfilePatrolRow[] | null) ?? [], error: error?.message ?? null };
}

export async function insertProfilePatrol(params: {
  targetId: string;
  ownerUserId: string;
  callsign: string;
  startedAt: string;
  endedAt: string;
  durationSec: number;
  distanceM: number;
  elevationGainM: number;
  elevationChangeM: number;
  minAltM: number | null;
  maxAltM: number | null;
  pointCount: number;
  startLat: number | null;
  startLon: number | null;
  endLat: number | null;
  endLon: number | null;
}) {
  if (!supabase) return { data: null, error: 'Supabase not configured' };
  const { data, error } = await supabase
    .from('profile_patrols')
    .insert({
      target_id: params.targetId,
      owner_user_id: params.ownerUserId,
      callsign: params.callsign,
      started_at: params.startedAt,
      ended_at: params.endedAt,
      duration_sec: Math.max(0, Math.round(params.durationSec)),
      distance_m: Number(params.distanceM.toFixed(2)),
      elevation_gain_m: Number(params.elevationGainM.toFixed(2)),
      elevation_change_m: Number(params.elevationChangeM.toFixed(2)),
      min_alt_m: params.minAltM !== null ? Number(params.minAltM.toFixed(2)) : null,
      max_alt_m: params.maxAltM !== null ? Number(params.maxAltM.toFixed(2)) : null,
      point_count: params.pointCount,
      start_lat: params.startLat,
      start_lon: params.startLon,
      end_lat: params.endLat,
      end_lon: params.endLon,
    })
    .select()
    .single();
  return { data: (data as ProfilePatrolRow | null) ?? null, error: error?.message ?? null };
}

export async function deleteProfilePatrol(patrolId: string) {
  if (!supabase) return { error: 'Supabase not configured' };
  const { error } = await supabase.from('profile_patrols').delete().eq('id', patrolId);
  return { error: error?.message ?? null };
}

export async function uploadProfileAvatar(params: {
  targetId: string;
  ownerUserId: string;
  uri: string;
  mimeType?: string | null;
}) {
  if (!supabase) return { publicUrl: null, error: 'Supabase not configured' };

  try {
    const response = await fetch(params.uri);
    const arrayBuffer = await response.arrayBuffer();
    const contentType = params.mimeType || 'image/jpeg';
    const ext = contentType.includes('png')
      ? 'png'
      : contentType.includes('webp')
        ? 'webp'
        : 'jpg';
    const sanitizedTarget = params.targetId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const storagePath = `${params.ownerUserId}/${sanitizedTarget}/avatar-${Date.now()}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from(PROFILE_MEDIA_BUCKET)
      .upload(storagePath, arrayBuffer, {
        contentType,
        upsert: true,
      });

    if (uploadError) {
      return { publicUrl: null, error: uploadError.message };
    }

    const { data: urlData } = supabase.storage
      .from(PROFILE_MEDIA_BUCKET)
      .getPublicUrl(storagePath);

    return { publicUrl: urlData.publicUrl, error: null };
  } catch (e: unknown) {
    return {
      publicUrl: null,
      error: e instanceof Error ? e.message : 'Avatar upload failed',
    };
  }
}

export async function uploadProfileMediaItem(params: {
  targetId: string;
  ownerUserId: string;
  uri: string;
  mediaType: 'photo' | 'video';
  mimeType?: string | null;
  fileName?: string | null;
  caption?: string;
  lat?: number;
  lon?: number;
  alt?: number;
  floor?: number;
}) {
  if (!supabase) return { data: null, error: 'Supabase not configured' };

  const defaultExt = params.mediaType === 'video' ? 'mp4' : 'jpg';
  const rawName = params.fileName || params.uri.split('?')[0] || '';
  const matchedExt = rawName.split('.').pop()?.toLowerCase();
  const safeExt =
    matchedExt && /^[a-z0-9]{2,5}$/.test(matchedExt) ? matchedExt : defaultExt;

  const contentType =
    params.mimeType ||
    (params.mediaType === 'video'
      ? safeExt === 'mov'
        ? 'video/quicktime'
        : 'video/mp4'
      : safeExt === 'png'
        ? 'image/png'
        : safeExt === 'webp'
          ? 'image/webp'
          : 'image/jpeg');

  const response = await fetch(params.uri);
  const arrayBuffer = await response.arrayBuffer();
  const byteLength = arrayBuffer.byteLength;

  if (byteLength > 52428800) {
    return { data: null, error: 'File exceeds the 50 MB upload limit.' };
  }

  const sanitizedTarget = params.targetId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const randomSuffix = Math.random().toString(36).slice(2, 8);
  const storagePath = `${params.ownerUserId}/${sanitizedTarget}/${Date.now()}-${randomSuffix}.${safeExt}`;

  const { error: uploadError } = await supabase.storage
    .from(PROFILE_MEDIA_BUCKET)
    .upload(storagePath, arrayBuffer, {
      contentType,
      upsert: false,
    });

  if (uploadError) {
    return { data: null, error: uploadError.message };
  }

  const { data: urlData } = supabase.storage
    .from(PROFILE_MEDIA_BUCKET)
    .getPublicUrl(storagePath);

  const { data: inserted, error: dbError } = await supabase
    .from('profile_media')
    .insert({
      target_id: params.targetId,
      owner_user_id: params.ownerUserId,
      media_type: params.mediaType,
      storage_path: storagePath,
      public_url: urlData.publicUrl,
      caption: params.caption?.trim() || '',
      mime_type: contentType,
      file_size_bytes: byteLength,
      captured_lat: params.lat ?? null,
      captured_lon: params.lon ?? null,
      captured_alt: params.alt ?? null,
      captured_floor: params.floor ?? null,
    })
    .select()
    .single();

  if (dbError) {
    // Clean up orphaned storage file if DB RLS/insert failed
    await supabase.storage.from(PROFILE_MEDIA_BUCKET).remove([storagePath]);
    return { data: null, error: dbError.message };
  }

  return { data: inserted as ProfileMediaRow, error: null };
}

export async function deleteProfileMediaItem(item: ProfileMediaRow) {
  if (!supabase) return { error: 'Supabase not configured' };

  const { error: dbError } = await supabase
    .from('profile_media')
    .delete()
    .eq('id', item.id);

  if (dbError) return { error: dbError.message };

  await supabase.storage.from(PROFILE_MEDIA_BUCKET).remove([item.storage_path]);
  return { error: null };
}

export async function saveSiteOrigin(name: string, origin: GeoOrigin) {
  if (!supabase) {
    return {
      error:
        'Supabase not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY in .env.',
    };
  }
  const { data, error } = await supabase
    .from('sites')
    .insert({
      name,
      origin_lat: origin.lat,
      origin_lon: origin.lon,
      origin_alt: origin.alt,
      floor_height_m: origin.floorHeightM,
      floors: origin.floors,
    })
    .select()
    .single();
  return { data, error: error?.message ?? null };
}

export async function createTrackingSession(title: string, unrealTarget: string) {
  if (!supabase) return { sessionId: null, error: 'Supabase not configured' };
  const { data, error } = await supabase
    .from('telemetry_sessions')
    .insert({ title, unreal_target: unrealTarget })
    .select('id')
    .single();
  return { sessionId: data?.id ?? null, error: error?.message ?? null };
}

export async function logTrackPoints(sessionId: string, targets: TargetState[]) {
  if (!supabase || !sessionId || targets.length === 0) return { error: null };
  const rows = targets.map((t) => ({
    session_id: sessionId,
    target_id: t.id,
    callsign: t.callsign,
    lat: t.lat,
    lon: t.lon,
    alt: t.alt,
    rel_alt: t.relAlt,
    x_m: t.x,
    y_m: t.y,
    z_m: t.z,
    floor: t.floor,
    heading: t.heading,
    speed: t.speed,
    source: t.source,
  }));
  const { error } = await supabase.from('track_points').insert(rows);
  return { error: error?.message ?? null };
}
