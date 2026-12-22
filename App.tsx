import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { Barometer } from 'expo-sensors';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';

import { type Map3DMode, type Map3DStatus, type Nav3DMode, Scene3D } from './src/components/Scene3D';
import { ProfileMediaModal } from './src/components/ProfileMediaModal';
import { TrackerOnboardingModal } from './src/components/TrackerOnboardingModal';
import { HospitalAccessApp } from './src/components/HospitalAccessApp';
import { EmployeeClockInTab } from './src/components/EmployeeClockInTab';
import { parseInitialHospitalLink } from './src/lib/hospitalAccess';
import {
  CLOCK_IN_LOGS_STORAGE,
  CLOCK_IN_RECORDS_STORAGE,
  type ClockInLogEntry,
  createInitialClockRecords,
  distanceToPerimeterMeters,
  type EmployeeClockRecord,
  haversineDistanceM,
  isPointInPerimeter,
  matchEmployeeByName,
} from './src/lib/clockIn';
import {
  type ActivePatrolSession,
  formatPatrolDistance,
  PATROLS_STORAGE_KEY,
} from './src/lib/patrol';
import {
  DEFAULT_ORIGIN,
  GeoOrigin,
  pickTargetColor,
  pressureHpaToAltitudeM,
  TargetState,
  wgs84ToLocal3D,
} from './src/lib/geo';
import {
  createTrackingSession,
  ensureDeviceIdentity,
  fetchActiveGpsProfiles,
  fetchAllMediaCounts,
  fetchAllProfileAvatars,
  type GpsProfileRow,
  insertProfilePatrol,
  isSupabaseConfigured,
  logTrackPoints,
  type ProfileMediaRow,
  type ProfilePatrolRow,
  saveSiteOrigin,
  supabase,
  uploadProfileAvatar,
  upsertOwnGpsProfile,
} from './src/lib/supabase';
import { stitch } from './src/theme/stitchTokens';

type AppProgram = 'udp' | 'hospital' | 'clockin';
type Tab = 'view3d' | 'udp' | 'cloud';

interface SavedSiteRow {
  id: string;
  name: string;
  origin_lat: number;
  origin_lon: number;
  origin_alt: number;
}

const EARTH_RADIUS_M = 6378137;
const GOOGLE_KEY_STORAGE = '@spatial_google_maps_api_key';
const TRACKER_PROFILE_STORAGE = '@spatial_tracker_profile_v1';

function MainApp() {
  const initialHospitalLink = useMemo(() => parseInitialHospitalLink(), []);
  const [program, setProgram] = useState<AppProgram>(
    initialHospitalLink.isStandaloneLink ? 'hospital' : 'udp'
  );
  const [hospitalStandalone, setHospitalStandalone] = useState<boolean>(
    initialHospitalLink.isStandaloneLink
  );
  const [tab, setTab] = useState<Tab>('view3d');
  const [origin, setOrigin] = useState<GeoOrigin>(DEFAULT_ORIGIN);
  const originAnchoredRef = useRef(false);

  // 3D Viewer HUD state
  const [activeFloor, setActiveFloor] = useState<number | null>(null);
  const [xrayMode, setXrayMode] = useState(false);
  const [mapMode, setMapMode] = useState<Map3DMode>('google3d');
  const [navMode, setNavMode] = useState<Nav3DMode>('pan');
  const [hudCollapsed, setHudCollapsed] = useState(false);
  const [googleMapsApiKey, setGoogleMapsApiKey] = useState(
    process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || ''
  );
  const [googleKeyDraft, setGoogleKeyDraft] = useState(
    process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || ''
  );
  const [googleKeyTestMsg, setGoogleKeyTestMsg] = useState<string | null>(null);
  const [googleKeyTesting, setGoogleKeyTesting] = useState(false);
  const [mapStatus, setMapStatus] = useState<Map3DStatus | null>(null);
  const [customGlbBase64, setCustomGlbBase64] = useState<string | null>(null);
  const [customModelName, setCustomModelName] = useState<string | null>(null);

  // Per-Phone Identity (Supabase Anonymous Auth + RLS) & Clickable GPS Profile Media State
  const [myUserId, setMyUserId] = useState<string | null>(null);
  const [myTargetId, setMyTargetId] = useState<string>('phone-local');
  const [anonymousDisabled, setAnonymousDisabled] = useState(false);
  const [lockedTargetId, setLockedTargetId] = useState<string | null>('phone-local');
  const [soloTargetId, setSoloTargetId] = useState<string | null>(null);
  const [hiddenTargetIds, setHiddenTargetIds] = useState<Record<string, boolean>>({});
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [mediaCounts, setMediaCounts] = useState<Record<string, number>>({});
  const [myAvatarUrl, setMyAvatarUrl] = useState<string | null>(null);
  const [profileAvatars, setProfileAvatars] = useState<Record<string, string>>({});
  const [localMediaByTarget, setLocalMediaByTarget] = useState<Record<string, ProfileMediaRow[]>>({});
  const [localPatrolsByTarget, setLocalPatrolsByTarget] = useState<
    Record<string, ProfilePatrolRow[]>
  >({});
  const [activePatrol, setActivePatrol] = useState<ActivePatrolSession | null>(null);
  const [hasCompletedOnboarding, setHasCompletedOnboarding] = useState(false);
  const [showOnboardingModal, setShowOnboardingModal] = useState(false);
  const [locationApprovedToStart, setLocationApprovedToStart] = useState(false);
  const myTargetIdRef = useRef<string>('phone-local');
  myTargetIdRef.current = myTargetId;

  // Targets & UDP/Unreal bridge state
  const [targets, setTargets] = useState<TargetState[]>([]);
  const [simEnabled, setSimEnabled] = useState(true);
  const [bridgeUrl, setBridgeUrl] = useState(
    process.env.EXPO_PUBLIC_BRIDGE_WS_URL || 'ws://192.168.12.190:8082'
  );
  const [bridgeStatus, setBridgeStatus] = useState<'disconnected' | 'connecting' | 'connected'>(
    'disconnected'
  );
  const [unrealHost, setUnrealHost] = useState('127.0.0.1');
  const [unrealPort, setUnrealPort] = useState('7777');
  const [packetCount, setPacketCount] = useState(0);

  // Live Phone GPS + Barometer Beacon (auto-enabled so your phone's GPS appears immediately!)
  const [beaconActive, setBeaconActive] = useState(true);
  const [beaconCallsign, setBeaconCallsign] = useState('MY-PHONE');
  const [gpsStatus, setGpsStatus] = useState<'acquiring' | 'locked' | 'denied'>('acquiring');
  const [liveGpsCoords, setLiveGpsCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [clockRecords, setClockRecords] = useState<Record<string, EmployeeClockRecord>>(() =>
    createInitialClockRecords()
  );
  const [clockLogs, setClockLogs] = useState<ClockInLogEntry[]>([]);
  const [baroPressure, setBaroPressure] = useState<number | null>(null);
  const basePressureRef = useRef<number | null>(null);
  const baroRef = useRef<number | null>(null);
  const originRef = useRef<GeoOrigin>(origin);
  originRef.current = origin;

  // Supabase cloud sync state
  const [cloudLogging, setCloudLogging] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [savedSites, setSavedSites] = useState<SavedSiteRow[]>([]);
  const [cloudStatusMsg, setCloudStatusMsg] = useState(
    isSupabaseConfigured
      ? 'Supabase Connected · Ready to sync 3D tracks'
      : 'Add EXPO_PUBLIC_SUPABASE_URL & ANON_KEY in .env'
  );

  const wsRef = useRef<WebSocket | null>(null);
  const simMapRef = useRef<Map<string, TargetState>>(new Map());
  const realtimeChannelRef = useRef<ReturnType<NonNullable<typeof supabase>['channel']> | null>(
    null
  );
  const lastBroadcastMsRef = useRef(0);
  const lastProfileDbSyncMsRef = useRef(0);
  const myUserIdRef = useRef<string | null>(null);
  myUserIdRef.current = myUserId;
  const myAvatarUrlRef = useRef<string | null>(null);
  myAvatarUrlRef.current = myAvatarUrl;

  // Enrich every tracker with latest avatar URL & callsign
  const enrichedTargets = useMemo(() => {
    return targets.map((t) => {
      const isMe = t.id === myTargetId;
      const avatarUrl =
        (isMe && myAvatarUrl ? myAvatarUrl : null) ||
        profileAvatars[t.id] ||
        t.avatarUrl ||
        null;
      return {
        ...t,
        callsign: isMe ? beaconCallsign || t.callsign : t.callsign,
        avatarUrl,
      };
    });
  }, [targets, myTargetId, myAvatarUrl, profileAvatars, beaconCallsign]);

  // Targets currently visible in the 3D scene (honors Solo mode and per-tracker Eye toggle)
  const visibleTargetsForScene = useMemo(() => {
    if (soloTargetId) {
      return enrichedTargets.filter((t) => t.id === soloTargetId);
    }
    return enrichedTargets.filter((t) => !hiddenTargetIds[t.id]);
  }, [enrichedTargets, soloTargetId, hiddenTargetIds]);

  const soloTarget = useMemo(() => {
    if (!soloTargetId) return null;
    return enrichedTargets.find((t) => t.id === soloTargetId) ?? null;
  }, [soloTargetId, enrichedTargets]);

  // Identify primary phone GPS target for the on-screen visualization HUD
  const primaryPhoneTarget = useMemo(() => {
    const sensa = enrichedTargets.find((t) => t.source === 'sensagram');
    const localPhone = enrichedTargets.find((t) => t.id === myTargetId);
    return sensa ?? localPhone ?? enrichedTargets[0] ?? null;
  }, [enrichedTargets, myTargetId]);

  const selectedProfileTarget = useMemo(() => {
    if (!selectedProfileId) return null;
    return enrichedTargets.find((t) => t.id === selectedProfileId) ?? null;
  }, [selectedProfileId, enrichedTargets]);

  // 0. Initialize Per-Phone Supabase Anonymous Identity, Google Maps API Key & Media Counts
  const initDeviceIdentity = async (): Promise<string | null> => {
    const identity = await ensureDeviceIdentity();
    setMyUserId(identity.userId);
    setAnonymousDisabled(identity.anonymousDisabled);
    setMyTargetId((prevId) => {
      if (prevId !== identity.targetId) {
        setTargets((prevTargets) => {
          const seen = new Set<string>();
          const deduped: TargetState[] = [];
          for (const t of prevTargets) {
            const nextId = t.id === prevId ? identity.targetId : t.id;
            if (seen.has(nextId)) continue;
            seen.add(nextId);
            deduped.push(nextId === t.id ? t : { ...t, id: nextId });
          }
          return deduped;
        });
        setLockedTargetId((prevLocked) => (prevLocked === prevId ? identity.targetId : prevLocked));
      }
      return identity.targetId;
    });
    if (identity.userId) {
      await upsertOwnGpsProfile({
        targetId: identity.targetId,
        ownerUserId: identity.userId,
        callsign: beaconCallsign || 'MY-PHONE',
        avatarUrl: myAvatarUrl ?? undefined,
      });
    }
    return identity.userId;
  };

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.title = 'Gino Zappia Security Solutions Spatial UDP 3D';
    }
    initDeviceIdentity();
    (async () => {
      try {
        const storedKey = await AsyncStorage.getItem(GOOGLE_KEY_STORAGE);
        if (storedKey && !process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY) {
          setGoogleMapsApiKey(storedKey);
          setGoogleKeyDraft(storedKey);
        }
      } catch {}

      try {
        const storedPatrols = await AsyncStorage.getItem(PATROLS_STORAGE_KEY);
        if (storedPatrols) {
          setLocalPatrolsByTarget(JSON.parse(storedPatrols) as Record<string, ProfilePatrolRow[]>);
        }
      } catch {}

      try {
        const storedClockRecords = await AsyncStorage.getItem(CLOCK_IN_RECORDS_STORAGE);
        if (storedClockRecords) {
          const parsed = JSON.parse(storedClockRecords) as Record<string, EmployeeClockRecord>;
          setClockRecords((prev) => ({ ...prev, ...parsed }));
        }
        const storedClockLogs = await AsyncStorage.getItem(CLOCK_IN_LOGS_STORAGE);
        if (storedClockLogs) {
          setClockLogs(JSON.parse(storedClockLogs) as ClockInLogEntry[]);
        }
      } catch {}

      try {
        const rawProfile = await AsyncStorage.getItem(TRACKER_PROFILE_STORAGE);
        if (rawProfile) {
          const saved = JSON.parse(rawProfile) as {
            name?: string;
            avatarUrl?: string | null;
            onboarded?: boolean;
          };
          if (saved.name) setBeaconCallsign(saved.name);
          if (saved.avatarUrl) setMyAvatarUrl(saved.avatarUrl);
          if (saved.onboarded) {
            setHasCompletedOnboarding(true);
            setLocationApprovedToStart(true);
            return;
          }
        }
      } catch {}

      // First visit to Spatial UDP 3D -> prompt for Location + Tracker Name + Profile Pic
      if (!initialHospitalLink.isStandaloneLink) {
        setShowOnboardingModal(true);
      } else {
        setLocationApprovedToStart(true);
      }
    })();

    fetchAllMediaCounts().then(setMediaCounts).catch(() => {});
    fetchAllProfileAvatars().then((av) => {
      setProfileAvatars((prev) => ({ ...av, ...prev }));
    }).catch(() => {});

    // Merge remote logged-in user row into live 3D targets
    const mergeRemoteProfile = (row: GpsProfileRow) => {
      if (!row.target_id || row.target_id === myTargetIdRef.current) return;
      if (typeof row.last_lat !== 'number' || typeof row.last_lon !== 'number') return;
      const o = originRef.current;
      const alt = typeof row.last_alt === 'number' ? row.last_alt : o.alt + 1.4;
      const relAlt = Math.max(0.6, alt - o.alt);
      const local = wgs84ToLocal3D(row.last_lat, row.last_lon, alt, o, relAlt);
      setTargets((prev) => {
        const existing = prev.find((t) => t.id === row.target_id);
        const trail = existing
          ? [...existing.trail.slice(-119), { x: local.x, y: local.y, z: local.z }]
          : [{ x: local.x, y: local.y, z: local.z }];
        const nextTarget: TargetState = {
          id: row.target_id,
          callsign: row.callsign || row.target_id,
          color: existing?.color || pickTargetColor(row.target_id),
          avatarUrl: row.avatar_url || existing?.avatarUrl || null,
          lat: row.last_lat!,
          lon: row.last_lon!,
          alt,
          relAlt: Number(relAlt.toFixed(2)),
          x: local.x,
          y: local.y,
          z: local.z,
          ueX: local.ueX,
          ueY: local.ueY,
          ueZ: local.ueZ,
          floor: row.last_floor || local.floor,
          heading: existing?.heading ?? 0,
          speed: existing?.speed ?? 0,
          source: 'udp',
          updatedAt: new Date(row.updated_at).getTime() || Date.now(),
          trail,
        };
        return [...prev.filter((t) => t.id !== row.target_id), nextTarget];
      });
    };

    fetchActiveGpsProfiles(120)
      .then((rows) => {
        for (const r of rows) mergeRemoteProfile(r);
      })
      .catch(() => {});

    if (!supabase) return;
    const ch = supabase
      .channel('all-profile-media-counts')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profile_media' },
        () => {
          fetchAllMediaCounts().then(setMediaCounts).catch(() => {});
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'gps_profiles' },
        (payload) => {
          fetchAllProfileAvatars().then((av) => {
            setProfileAvatars((prev) => ({ ...prev, ...av }));
          }).catch(() => {});
          if (payload.new && typeof payload.new === 'object') {
            mergeRemoteProfile(payload.new as GpsProfileRow);
          }
        }
      )
      .subscribe();

    const liveCh = supabase
      .channel('live-spatial-trackers', {
        config: { broadcast: { self: false } },
      })
      .on('broadcast', { event: 'telemetry' }, ({ payload }) => {
        if (!payload || typeof payload !== 'object') return;
        const p = payload as {
          id?: string;
          callsign?: string;
          avatarUrl?: string | null;
          lat?: number;
          lon?: number;
          alt?: number;
          relAlt?: number;
          heading?: number;
          speed?: number;
          pressureHpa?: number;
          videoStreamUrl?: string | null;
          updatedAt?: number;
        };
        if (!p.id || p.id === myTargetIdRef.current) return;
        if (typeof p.lat !== 'number' || typeof p.lon !== 'number') return;
        const o = originRef.current;
        const alt = typeof p.alt === 'number' ? p.alt : o.alt + 1.4;
        const relAlt = typeof p.relAlt === 'number' ? p.relAlt : Math.max(0.6, alt - o.alt);
        const local = wgs84ToLocal3D(p.lat, p.lon, alt, o, relAlt);
        setPacketCount((c) => c + 1);
        setTargets((prev) => {
          const existing = prev.find((t) => t.id === p.id);
          const trail = existing
            ? [...existing.trail.slice(-119), { x: local.x, y: local.y, z: local.z }]
            : [{ x: local.x, y: local.y, z: local.z }];
          const nextTarget: TargetState = {
            id: p.id!,
            callsign: p.callsign || existing?.callsign || p.id!,
            color: existing?.color || pickTargetColor(p.id!),
            avatarUrl: p.avatarUrl ?? existing?.avatarUrl ?? null,
            videoStreamUrl: p.videoStreamUrl ?? existing?.videoStreamUrl ?? null,
            lat: p.lat!,
            lon: p.lon!,
            alt,
            relAlt: Number(relAlt.toFixed(2)),
            x: local.x,
            y: local.y,
            z: local.z,
            ueX: local.ueX,
            ueY: local.ueY,
            ueZ: local.ueZ,
            floor: local.floor,
            heading: typeof p.heading === 'number' ? p.heading : existing?.heading ?? 0,
            speed: typeof p.speed === 'number' ? p.speed : existing?.speed ?? 0,
            pressureHpa: p.pressureHpa,
            source: 'udp',
            updatedAt: p.updatedAt || Date.now(),
            trail,
          };
          return [...prev.filter((t) => t.id !== p.id), nextTarget];
        });
      })
      .subscribe();
    realtimeChannelRef.current = liveCh;

    return () => {
      supabase?.removeChannel(ch);
      supabase?.removeChannel(liveCh);
      realtimeChannelRef.current = null;
    };
  }, []);

  const persistLocalTrackerProfile = async (name: string, avatar: string | null) => {
    try {
      await AsyncStorage.setItem(
        TRACKER_PROFILE_STORAGE,
        JSON.stringify({ name, avatarUrl: avatar, onboarded: true })
      );
    } catch {}
  };

  const handleCompleteOnboarding = async (params: {
    trackerName: string;
    avatarUrl: string | null;
    requestLocation: boolean;
  }) => {
    const cleanName = params.trackerName.trim() || 'MY-PHONE';
    setBeaconCallsign(cleanName);
    setMyAvatarUrl(params.avatarUrl);
    if (params.avatarUrl) {
      setProfileAvatars((prev) => ({ ...prev, [myTargetIdRef.current]: params.avatarUrl! }));
    }
    setTargets((prev) =>
      prev.map((t) =>
        t.id === myTargetIdRef.current
          ? { ...t, callsign: cleanName, avatarUrl: params.avatarUrl }
          : t
      )
    );
    await persistLocalTrackerProfile(cleanName, params.avatarUrl);
    setHasCompletedOnboarding(true);
    setShowOnboardingModal(false);
    setLocationApprovedToStart(true);

    if (isSupabaseConfigured && myUserId) {
      let cloudAvatar = params.avatarUrl;
      if (params.avatarUrl && params.avatarUrl.startsWith('data:')) {
        const up = await uploadProfileAvatar({
          targetId: myTargetIdRef.current,
          ownerUserId: myUserId,
          uri: params.avatarUrl,
          mimeType: 'image/jpeg',
        });
        if (up.publicUrl) {
          cloudAvatar = up.publicUrl;
          setMyAvatarUrl(up.publicUrl);
          setProfileAvatars((prev) => ({ ...prev, [myTargetIdRef.current]: up.publicUrl! }));
        }
      }
      await upsertOwnGpsProfile({
        targetId: myTargetIdRef.current,
        ownerUserId: myUserId,
        callsign: cleanName,
        avatarUrl: cloudAvatar ?? undefined,
      });
    }
  };

  const handleSkipOnboarding = () => {
    setShowOnboardingModal(false);
    setLocationApprovedToStart(true);
    if (!hasCompletedOnboarding) {
      setHasCompletedOnboarding(true);
      persistLocalTrackerProfile(beaconCallsign || 'MY-PHONE', myAvatarUrl);
    }
  };

  const handleSelectTrackerAndSolo = (tid: string) => {
    setHiddenTargetIds((prev) => {
      if (!prev[tid]) return prev;
      const next = { ...prev };
      delete next[tid];
      return next;
    });
    setSoloTargetId(tid);
    setLockedTargetId(tid);
    setSelectedProfileId(tid);
  };

  const handleDeselectTarget = () => {
    setSoloTargetId(null);
    setLockedTargetId(null);
    setSelectedProfileId(null);
  };

  const handleUnlockCamera = () => {
    setLockedTargetId(null);
  };

  const handleTogglePatrolTracking = async (target: TargetState) => {
    // Stop & log patrol if currently recording this target
    if (activePatrol && activePatrol.targetId === target.id) {
      const endedMs = Date.now();
      const durationSec = Math.max(1, Math.round((endedMs - activePatrol.startedAtMs) / 1000));
      const elevationChangeM = activePatrol.lastAltM - activePatrol.startAltM;
      const startedIso = new Date(activePatrol.startedAtMs).toISOString();
      const endedIso = new Date(endedMs).toISOString();
      const localId = `local-patrol-${endedMs}-${Math.random().toString(36).slice(2, 6)}`;

      const localRow: ProfilePatrolRow = {
        id: localId,
        target_id: target.id,
        owner_user_id: myUserIdRef.current || 'local-owner',
        callsign: target.callsign,
        started_at: startedIso,
        ended_at: endedIso,
        duration_sec: durationSec,
        distance_m: Number(activePatrol.distanceM.toFixed(2)),
        elevation_gain_m: Number(activePatrol.elevationGainM.toFixed(2)),
        elevation_change_m: Number(elevationChangeM.toFixed(2)),
        min_alt_m: Number(activePatrol.minAltM.toFixed(2)),
        max_alt_m: Number(activePatrol.maxAltM.toFixed(2)),
        point_count: activePatrol.pointCount,
        start_lat: activePatrol.startLat,
        start_lon: activePatrol.startLon,
        end_lat: activePatrol.lastLat,
        end_lon: activePatrol.lastLon,
        created_at: endedIso,
      };

      setActivePatrol(null);

      setLocalPatrolsByTarget((prev) => {
        const nextList = [localRow, ...(prev[target.id] ?? [])];
        const nextMap = { ...prev, [target.id]: nextList };
        AsyncStorage.setItem(PATROLS_STORAGE_KEY, JSON.stringify(nextMap)).catch(() => {});
        return nextMap;
      });

      if (isSupabaseConfigured && myUserIdRef.current) {
        const { data: savedRow } = await insertProfilePatrol({
          targetId: target.id,
          ownerUserId: myUserIdRef.current,
          callsign: target.callsign,
          startedAt: startedIso,
          endedAt: endedIso,
          durationSec,
          distanceM: activePatrol.distanceM,
          elevationGainM: activePatrol.elevationGainM,
          elevationChangeM,
          minAltM: activePatrol.minAltM,
          maxAltM: activePatrol.maxAltM,
          pointCount: activePatrol.pointCount,
          startLat: activePatrol.startLat,
          startLon: activePatrol.startLon,
          endLat: activePatrol.lastLat,
          endLon: activePatrol.lastLon,
        });
        if (savedRow) {
          setLocalPatrolsByTarget((prev) => {
            const nextList = (prev[target.id] ?? []).map((p) => (p.id === localId ? savedRow : p));
            const nextMap = { ...prev, [target.id]: nextList };
            AsyncStorage.setItem(PATROLS_STORAGE_KEY, JSON.stringify(nextMap)).catch(() => {});
            return nextMap;
          });
        }
      }
      return;
    }

    // Start new patrol session for this profile
    setActivePatrol({
      targetId: target.id,
      callsign: target.callsign,
      startedAtMs: Date.now(),
      distanceM: 0,
      elevationGainM: 0,
      startAltM: target.alt,
      minAltM: target.alt,
      maxAltM: target.alt,
      lastLat: target.lat,
      lastLon: target.lon,
      lastAltM: target.alt,
      startLat: target.lat,
      startLon: target.lon,
      pointCount: 1,
    });
  };

  // Accumulate live movement distance & elevation while a patrol is active
  useEffect(() => {
    if (!activePatrol) return;
    const tracked = enrichedTargets.find((t) => t.id === activePatrol.targetId);
    if (!tracked) return;

    const hDist = haversineDistanceM(
      activePatrol.lastLat,
      activePatrol.lastLon,
      tracked.lat,
      tracked.lon
    );
    const dAlt = tracked.alt - activePatrol.lastAltM;
    const movedHoriz = hDist >= 0.4 && hDist <= 500;
    const movedVert = Math.abs(dAlt) >= 0.25 && Math.abs(dAlt) <= 50;

    if (!movedHoriz && !movedVert) return;

    const stepDist = movedHoriz ? Math.hypot(hDist, movedVert ? dAlt : 0) : Math.abs(dAlt);
    const gainDelta = dAlt > 0.25 && dAlt <= 50 ? dAlt : 0;

    setActivePatrol((prev) => {
      if (!prev || prev.targetId !== tracked.id) return prev;
      return {
        ...prev,
        distanceM: prev.distanceM + stepDist,
        elevationGainM: prev.elevationGainM + gainDelta,
        minAltM: Math.min(prev.minAltM, tracked.alt),
        maxAltM: Math.max(prev.maxAltM, tracked.alt),
        lastLat: tracked.lat,
        lastLon: tracked.lon,
        lastAltM: tracked.alt,
        pointCount: prev.pointCount + 1,
      };
    });
  }, [enrichedTargets, activePatrol?.targetId]);

  const handleEmployeeSignInNameChange = (name: string) => {
    const clean = name.trim() || 'MY-PHONE';
    setBeaconCallsign(clean);
    persistLocalTrackerProfile(clean, myAvatarUrl);
    setTargets((prev) =>
      prev.map((t) => (t.id === myTargetIdRef.current ? { ...t, callsign: clean } : t))
    );
  };

  const handleRecheckClockInGps = async () => {
    setLocationApprovedToStart(true);
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') {
      setGpsStatus('denied');
      Alert.alert(
        'Location Required',
        'Please allow GPS access so the app can verify whether you are inside the clock-in perimeter.'
      );
      return;
    }
    try {
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.BestForNavigation,
      });
      setGpsStatus('locked');
      setLiveGpsCoords({
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
      });
    } catch {
      Alert.alert('GPS Error', 'Could not fetch current GPS coordinates. Try again.');
    }
  };

  const handleManualClockOut = (employeeId: string) => {
    const now = Date.now();
    setClockRecords((prev) => {
      const existing = prev[employeeId];
      if (!existing) return prev;
      const next = {
        ...prev,
        [employeeId]: {
          ...existing,
          status: 'clocked_out' as const,
          clockOutAt: now,
          lastUpdatedAt: now,
        },
      };
      AsyncStorage.setItem(CLOCK_IN_RECORDS_STORAGE, JSON.stringify(next)).catch(() => {});
      return next;
    });
    setClockLogs((prev) => {
      const empName = clockRecords[employeeId]?.name || employeeId;
      const entry: ClockInLogEntry = {
        id: `log-${now}-${Math.random().toString(36).slice(2, 6)}`,
        employeeId,
        employeeName: empName,
        action: 'clock_out',
        timestamp: now,
        lat: liveGpsCoords?.lat ?? null,
        lon: liveGpsCoords?.lon ?? null,
        note: 'Clocked out manually.',
      };
      const next = [entry, ...prev].slice(0, 100);
      AsyncStorage.setItem(CLOCK_IN_LOGS_STORAGE, JSON.stringify(next)).catch(() => {});
      return next;
    });
  };

  // Automatically evaluate GPS perimeter clock-in whenever signed-in name or live GPS updates
  useEffect(() => {
    const matchedEmp = matchEmployeeByName(beaconCallsign);
    if (!matchedEmp || !liveGpsCoords) return;

    const { lat, lon } = liveGpsCoords;
    const inside = isPointInPerimeter(lat, lon);
    const distM = distanceToPerimeterMeters(lat, lon);
    const now = Date.now();

    setClockRecords((prev) => {
      const existing = prev[matchedEmp.id] ?? {
        employeeId: matchedEmp.id,
        name: matchedEmp.name,
        status: 'off_site' as const,
        onLocation: false,
        clockInAt: null,
        clockOutAt: null,
        lastLat: null,
        lastLon: null,
        lastUpdatedAt: null,
        distanceToPerimeterM: null,
      };

      const shouldAutoClockIn = inside && existing.status !== 'clocked_in';
      const justLeftPerimeter = !inside && existing.onLocation && existing.status === 'clocked_in';

      const updated: EmployeeClockRecord = {
        ...existing,
        onLocation: inside,
        status: shouldAutoClockIn ? 'clocked_in' : existing.status,
        clockInAt: shouldAutoClockIn ? now : existing.clockInAt,
        clockOutAt: shouldAutoClockIn ? null : existing.clockOutAt,
        lastLat: lat,
        lastLon: lon,
        lastUpdatedAt: now,
        distanceToPerimeterM: distM,
      };

      const next = { ...prev, [matchedEmp.id]: updated };
      AsyncStorage.setItem(CLOCK_IN_RECORDS_STORAGE, JSON.stringify(next)).catch(() => {});

      if (shouldAutoClockIn) {
        const entry: ClockInLogEntry = {
          id: `log-${now}-${Math.random().toString(36).slice(2, 6)}`,
          employeeId: matchedEmp.id,
          employeeName: matchedEmp.name,
          action: 'clock_in',
          timestamp: now,
          lat,
          lon,
          note: `Auto clocked in on location (${lat.toFixed(5)}, ${lon.toFixed(5)})`,
        };
        setClockLogs((prevLogs) => {
          const nextLogs = [entry, ...prevLogs].slice(0, 100);
          AsyncStorage.setItem(CLOCK_IN_LOGS_STORAGE, JSON.stringify(nextLogs)).catch(() => {});
          return nextLogs;
        });
      } else if (justLeftPerimeter) {
        const entry: ClockInLogEntry = {
          id: `log-${now}-${Math.random().toString(36).slice(2, 6)}`,
          employeeId: matchedEmp.id,
          employeeName: matchedEmp.name,
          action: 'left_perimeter',
          timestamp: now,
          lat,
          lon,
          note: `Moved outside site perimeter (${distM}m away)`,
        };
        setClockLogs((prevLogs) => {
          const nextLogs = [entry, ...prevLogs].slice(0, 100);
          AsyncStorage.setItem(CLOCK_IN_LOGS_STORAGE, JSON.stringify(nextLogs)).catch(() => {});
          return nextLogs;
        });
      }

      return next;
    });
  }, [beaconCallsign, liveGpsCoords]);

  const handleToggleTrackerVisibility = (tid: string) => {
    setHiddenTargetIds((prev) => {
      const nextHidden = !prev[tid];
      if (nextHidden && soloTargetId === tid) {
        setSoloTargetId(null);
      }
      return { ...prev, [tid]: nextHidden };
    });
  };

  const handleSaveGoogleApiKey = async () => {
    const clean = googleKeyDraft.trim();
    if (!clean) {
      setGoogleMapsApiKey('');
      setGoogleKeyTestMsg('Cleared — using free Esri Satellite + Textured OSM 3D.');
      try {
        await AsyncStorage.removeItem(GOOGLE_KEY_STORAGE);
      } catch {}
      setMapMode('osm3d');
      setTab('view3d');
      return;
    }

    setGoogleKeyTesting(true);
    setGoogleKeyTestMsg('Testing key against Google Photorealistic 3D Tiles API...');
    try {
      const testRes = await fetch(
        `https://tile.googleapis.com/v1/3dtiles/root.json?key=${encodeURIComponent(clean)}`
      );
      if (!testRes.ok) {
        let errDetail = `HTTP ${testRes.status}`;
        try {
          const errJson = await testRes.json();
          errDetail = errJson?.error?.message || errDetail;
        } catch {}
        setGoogleKeyTestMsg(`Error (${testRes.status}): ${errDetail}`);
        setGoogleKeyTesting(false);
        return;
      }
      setGoogleMapsApiKey(clean);
      try {
        await AsyncStorage.setItem(GOOGLE_KEY_STORAGE, clean);
      } catch {}
      setGoogleKeyTestMsg('Verified! Streaming Google Photorealistic 3D Tiles...');
      setMapMode('google3d');
      setTab('view3d');
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Network error';
      setGoogleKeyTestMsg(`Network error testing key: ${msg}`);
    } finally {
      setGoogleKeyTesting(false);
    }
  };

  // 1. Live Phone GPS + Barometer Tracking (shows directly inside the 3D visualization!)
  useEffect(() => {
    if (!beaconActive) return;
    let locSub: Location.LocationSubscription | null = null;
    let baroSub: { remove: () => void } | null = null;
    let cancelled = false;

    (async () => {
      // Seed own profile immediately on web/desktop so YOU can click & upload right away even without GPS hardware
      if (Platform.OS === 'web') {
        const o = originRef.current;
        const ownId = myTargetIdRef.current;
        const local = wgs84ToLocal3D(o.lat, o.lon, o.alt + 1.6, o, 1.6);
        setTargets((prev) => {
          if (prev.some((t) => t.id === ownId)) return prev;
          return [
            {
              id: ownId,
              callsign: beaconCallsign || 'MY-PHONE',
              color: stitch.colors.primaryContainer,
              lat: o.lat,
              lon: o.lon,
              alt: o.alt + 1.6,
              relAlt: 1.6,
              x: local.x,
              y: local.y,
              z: local.z,
              ueX: local.ueX,
              ueY: local.ueY,
              ueZ: local.ueZ,
              floor: local.floor,
              heading: 0,
              speed: 0,
              source: 'beacon',
              updatedAt: Date.now(),
              trail: [{ x: local.x, y: local.y, z: local.z }],
            },
            ...prev,
          ];
        });
      }

      // Wait for user onboarding confirmation before prompting browser/OS location permission
      if (!locationApprovedToStart) return;

      const { status } = await Location.requestForegroundPermissionsAsync();
      if (cancelled) return;
      if (status !== 'granted') {
        setGpsStatus('denied');
        return;
      }

      try {
        const baroAvailable = await Barometer.isAvailableAsync();
        if (baroAvailable && !cancelled) {
          Barometer.setUpdateInterval(400);
          baroSub = Barometer.addListener(({ pressure }) => {
            if (basePressureRef.current === null) basePressureRef.current = pressure;
            baroRef.current = pressure;
            setBaroPressure(pressure);
          });
        }
      } catch {
        // Barometer unavailable on desktop browsers
      }

      locSub = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.BestForNavigation,
          timeInterval: 400,
          distanceInterval: 0.25,
        },
        (loc) => {
          if (cancelled) return;
          setGpsStatus('locked');
          const { latitude, longitude, altitude, heading, speed, accuracy } = loc.coords;
          setLiveGpsCoords({ lat: latitude, lon: longitude });

          // Auto-anchor the 3D building origin onto your real phone GPS on first fix
          let activeOrigin = originRef.current;
          if (!originAnchoredRef.current) {
            originAnchoredRef.current = true;
            activeOrigin = {
              ...activeOrigin,
              lat: Number(latitude.toFixed(6)),
              lon: Number(longitude.toFixed(6)),
              alt: Number((altitude ?? 0).toFixed(1)),
            };
            originRef.current = activeOrigin;
            setOrigin(activeOrigin);
          }

          const currentBaro = baroRef.current;
          const relAlt =
            currentBaro !== null && basePressureRef.current !== null
              ? pressureHpaToAltitudeM(currentBaro) -
                pressureHpaToAltitudeM(basePressureRef.current) +
                1.4
              : Math.max(0.6, (altitude ?? activeOrigin.alt) - activeOrigin.alt + 1.4);

          const ownId = myTargetIdRef.current;
          const payload = {
            id: ownId,
            callsign: beaconCallsign || 'MY-PHONE',
            lat: latitude,
            lon: longitude,
            alt: altitude ?? activeOrigin.alt,
            relAlt: Number(relAlt.toFixed(2)),
            pressureHpa: currentBaro ?? undefined,
            heading: heading && heading >= 0 ? heading : 0,
            speed: speed && speed >= 0 ? speed : 0,
            accuracy: accuracy ?? undefined,
            source: 'beacon' as const,
          };

          // Stream live GPS/barometer through the UDP bridge -> Unreal Engine!
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: 'beacon', payload }));
          }

          const local = wgs84ToLocal3D(
            latitude,
            longitude,
            payload.alt,
            activeOrigin,
            payload.relAlt
          );

          // Broadcast live GPS/elevation/3D position to all other logged-in users via Supabase Realtime
          const nowMs = Date.now();
          if (realtimeChannelRef.current && nowMs - lastBroadcastMsRef.current >= 500) {
            lastBroadcastMsRef.current = nowMs;
            realtimeChannelRef.current
              .send({
                type: 'broadcast',
                event: 'telemetry',
                payload: {
                  ...payload,
                  avatarUrl: myAvatarUrlRef.current,
                  updatedAt: nowMs,
                },
              })
              .catch(() => {});
          }
          if (
            isSupabaseConfigured &&
            myUserIdRef.current &&
            nowMs - lastProfileDbSyncMsRef.current >= 2500
          ) {
            lastProfileDbSyncMsRef.current = nowMs;
            upsertOwnGpsProfile({
              targetId: ownId,
              ownerUserId: myUserIdRef.current,
              callsign: payload.callsign,
              avatarUrl: myAvatarUrlRef.current ?? undefined,
              lat: latitude,
              lon: longitude,
              alt: payload.alt,
              floor: local.floor,
            }).catch(() => {});
          }

          setTargets((prev) => {
            const existing = prev.find((t) => t.id === ownId);
            const trail = existing
              ? [...existing.trail.slice(-119), { x: local.x, y: local.y, z: local.z }]
              : [{ x: local.x, y: local.y, z: local.z }];
            const updated: TargetState = {
              ...payload,
              color: stitch.colors.primaryContainer, // Phosphor Gold for your live phone!
              x: local.x,
              y: local.y,
              z: local.z,
              ueX: local.ueX,
              ueY: local.ueY,
              ueZ: local.ueZ,
              floor: local.floor,
              updatedAt: Date.now(),
              trail,
            };
            return [updated, ...prev.filter((t) => t.id !== ownId)];
          });
          setPacketCount((c) => c + 1);
        }
      );
    })();

    return () => {
      cancelled = true;
      locSub?.remove();
      baroSub?.remove();
    };
  }, [beaconActive, beaconCallsign, locationApprovedToStart]);

  // 2. Built-in Multi-Floor 3D Companion Simulator (weaves around your real GPS origin)
  useEffect(() => {
    if (!simEnabled) {
      setTargets((prev) => prev.filter((p) => p.source !== 'sim'));
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => {
      const o = originRef.current;
      const mToLat = (m: number) => o.lat + (m / EARTH_RADIUS_M) * (180 / Math.PI);
      const mToLon = (m: number) =>
        o.lon + (m / (EARTH_RADIUS_M * Math.cos((o.lat * Math.PI) / 180))) * (180 / Math.PI);
      const t = (Date.now() - start) / 1000;

      const defs = [
        {
          id: 'sim-alpha',
          callsign: 'ALPHA-1',
          color: stitch.colors.secondary,
          e: Math.sin(t * 0.45) * 10.5,
          n: Math.cos(t * 0.35) * 6.5,
          u: ((Math.sin(t * 0.16) + 1) / 2) * 11.8 + 1.0,
          h: (t * 40) % 360,
          s: 1.5,
        },
        {
          id: 'sim-bravo',
          callsign: 'BRAVO-2',
          color: '#F97316',
          e: Math.cos(t * 0.28) * 18.5,
          n: Math.sin(t * 0.28) * 13.0,
          u: 1.2 + Math.max(0, Math.sin(t * 0.25)) * 4.2,
          h: (t * 25 + 90) % 360,
          s: 2.1,
        },
        {
          id: 'sim-charlie',
          callsign: 'CHARLIE-3',
          color: '#A855F7',
          e: Math.sin(t * 0.5 + 1.3) * 8.5,
          n: Math.sin(t * 0.26) * 5.5,
          u: 8.2 + Math.sin(t * 0.2) * 3.4,
          h: (t * 48 + 180) % 360,
          s: 1.2,
        },
      ];

      const nextSims: TargetState[] = defs.map((d) => {
        const lat = mToLat(d.n);
        const lon = mToLon(d.e);
        const alt = o.alt + d.u;
        const local = wgs84ToLocal3D(lat, lon, alt, o, d.u);
        const prev = simMapRef.current.get(d.id);
        const trail = prev
          ? [...prev.trail.slice(-89), { x: local.x, y: local.y, z: local.z }]
          : [{ x: local.x, y: local.y, z: local.z }];
        const state: TargetState = {
          id: d.id,
          callsign: d.callsign,
          color: d.color || pickTargetColor(d.id),
          lat,
          lon,
          alt,
          relAlt: Number(d.u.toFixed(2)),
          x: local.x,
          y: local.y,
          z: local.z,
          ueX: local.ueX,
          ueY: local.ueY,
          ueZ: local.ueZ,
          floor: local.floor,
          heading: d.h,
          speed: d.s,
          source: 'sim',
          updatedAt: Date.now(),
          trail,
        };
        simMapRef.current.set(d.id, state);
        return state;
      });

      setTargets((prev) => [...prev.filter((p) => p.source !== 'sim'), ...nextSims]);
      setPacketCount((c) => c + defs.length);
    }, 240);

    return () => clearInterval(timer);
  }, [simEnabled]);

  // 3. Connect to Local SensaGram + Unreal Engine UDP Bridge
  const connectBridge = (silent = false) => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    const targetUrl = bridgeUrl.trim();
    const isHttpsWeb =
      Platform.OS === 'web' &&
      typeof window !== 'undefined' &&
      window.location?.protocol === 'https:';
    if (isHttpsWeb && targetUrl.toLowerCase().startsWith('ws://')) {
      setBridgeStatus('disconnected');
      if (!silent) {
        Alert.alert(
          'HTTPS Mixed Content Blocked',
          'Browsers block insecure ws:// bridge connections from an HTTPS page (such as GitHub Pages). Use a wss:// tunnel URL, or run locally at http://localhost:8081 for local LAN ws:// bridges.'
        );
      }
      return;
    }
    setBridgeStatus('connecting');
    try {
      const ws = new WebSocket(targetUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        setBridgeStatus('connected');
        ws.send(
          JSON.stringify({
            type: 'config',
            unrealHost: unrealHost.trim(),
            unrealPort: Number(unrealPort) || 7777,
          })
        );
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.origin) {
            originAnchoredRef.current = true;
            setOrigin(msg.origin);
          }
          if (msg.type === 'snapshot' && Array.isArray(msg.targets)) {
            setTargets((prev) => {
              const localPhone = prev.filter((t) => t.id === myTargetIdRef.current);
              const incomingIds = new Set(msg.targets.map((x: TargetState) => x.id));
              return [...localPhone.filter((t) => !incomingIds.has(t.id)), ...msg.targets];
            });
          } else if (msg.type === 'target' && msg.target) {
            setPacketCount(msg.totalPackets ?? ((c) => c + 1));
            setTargets((prev) => [
              ...prev.filter((t) => t.id !== msg.target.id),
              msg.target,
            ]);
          }
        } catch {}
      };

      ws.onerror = () => setBridgeStatus('disconnected');
      ws.onclose = () => setBridgeStatus('disconnected');
    } catch {
      setBridgeStatus('disconnected');
      if (!silent) {
        Alert.alert('Bridge Error', 'Could not open WebSocket to ' + bridgeUrl);
      }
    }
  };

  const disconnectBridge = () => {
    wsRef.current?.close();
    wsRef.current = null;
    setBridgeStatus('disconnected');
  };

  // Auto-connect to PC bridge on launch (silently falls back if bridge isn't running)
  useEffect(() => {
    connectBridge(true);
    return () => {
      wsRef.current?.close();
    };
  }, []);

  // 4. Load Saved Sites from Supabase
  const refreshSavedSites = async () => {
    if (!supabase) return;
    const { data } = await supabase
      .from('sites')
      .select('id, name, origin_lat, origin_lon, origin_alt')
      .order('created_at', { ascending: false })
      .limit(5);
    if (data) setSavedSites(data as SavedSiteRow[]);
  };

  useEffect(() => {
    refreshSavedSites();
  }, []);

  // 5. Periodic Supabase Cloud Track Sync
  useEffect(() => {
    if (!cloudLogging || !sessionId) return;
    const timer = setInterval(async () => {
      if (targets.length === 0) return;
      const { error } = await logTrackPoints(sessionId, targets);
      if (error) setCloudStatusMsg('Sync error: ' + error);
      else setCloudStatusMsg(`Synced ${targets.length} targets · ${new Date().toLocaleTimeString()}`);
    }, 2500);
    return () => clearInterval(timer);
  }, [cloudLogging, sessionId, targets]);

  const handleRecenterOriginToPhone = async () => {
    const phone = primaryPhoneTarget;
    if (phone && phone.source !== 'sim') {
      const nextOrigin: GeoOrigin = {
        ...origin,
        lat: Number(phone.lat.toFixed(6)),
        lon: Number(phone.lon.toFixed(6)),
        alt: Number(phone.alt.toFixed(1)),
      };
      originAnchoredRef.current = true;
      setOrigin(nextOrigin);
      basePressureRef.current = baroRef.current;
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'config', origin: nextOrigin }));
      }
      Alert.alert('Origin Anchored', `Building (0,0,0) locked to ${nextOrigin.lat}, ${nextOrigin.lon}`);
      return;
    }
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Location Required', 'Grant GPS access to anchor the 3D building origin.');
      return;
    }
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    const nextOrigin: GeoOrigin = {
      ...origin,
      lat: Number(pos.coords.latitude.toFixed(6)),
      lon: Number(pos.coords.longitude.toFixed(6)),
      alt: Number((pos.coords.altitude ?? 0).toFixed(1)),
    };
    originAnchoredRef.current = true;
    setOrigin(nextOrigin);
    basePressureRef.current = baroRef.current;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'config', origin: nextOrigin }));
    }
  };

  const handleImportGlb = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['model/gltf-binary', 'application/octet-stream', '*/*'],
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const file = result.assets[0];
      const base64 = await FileSystem.readAsStringAsync(file.uri, {
        encoding: FileSystem.EncodingType.Base64,
      });
      setCustomGlbBase64(base64);
      setCustomModelName(file.name);
      setTab('view3d');
    } catch (e: any) {
      Alert.alert('Import Failed', e?.message ?? 'Could not read selected .glb file');
    }
  };

  const handleToggleCloudSync = async (enabled: boolean) => {
    if (!enabled) {
      setCloudLogging(false);
      setSessionId(null);
      setCloudStatusMsg('Supabase Connected · Recording paused');
      return;
    }
    const { sessionId: newId, error } = await createTrackingSession(
      `Field Session ${new Date().toLocaleTimeString()}`,
      `${unrealHost}:${unrealPort}`
    );
    if (error || !newId) {
      setCloudStatusMsg('Failed: ' + error);
      return;
    }
    setSessionId(newId);
    setCloudLogging(true);
    setCloudStatusMsg(`Recording live session (${newId.slice(0, 8)}...)`);
  };

  const handleSaveOriginCloud = async () => {
    const { error } = await saveSiteOrigin(
      `Site ${origin.lat.toFixed(4)}, ${origin.lon.toFixed(4)}`,
      origin
    );
    if (error) {
      Alert.alert('Supabase Error', error);
    } else {
      Alert.alert('Saved to Supabase', 'Building GPS origin saved to cloud.');
      refreshSavedSites();
    }
  };

  const liveJsonPreview = useMemo(() => {
    const t = primaryPhoneTarget;
    if (!t) return '// Waiting for GPS / SensaGram UDP packet...';
    return JSON.stringify(
      {
        protocol: 'spatial-udp-v1',
        id: t.id,
        callsign: t.callsign,
        lat: Number(t.lat.toFixed(6)),
        lon: Number(t.lon.toFixed(6)),
        alt: Number(t.alt.toFixed(2)),
        relAlt: t.relAlt,
        x: Number(t.x.toFixed(2)),
        y: Number(t.y.toFixed(2)),
        z: Number(t.z.toFixed(2)),
        ueX: Math.round(t.ueX),
        ueY: Math.round(t.ueY),
        ueZ: Math.round(t.ueZ),
        floor: t.floor,
        heading: Number(t.heading.toFixed(1)),
        speed: Number(t.speed.toFixed(2)),
        source: t.source,
      },
      null,
      2
    );
  }, [primaryPhoneTarget]);

  if (program === 'hospital' && hospitalStandalone) {
    return (
      <SafeAreaView style={styles.safe}>
        <StatusBar style="light" />
        <HospitalAccessApp
          initialLink={initialHospitalLink}
          standaloneMode
          onExitStandalone={() => setHospitalStandalone(false)}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="light" />

      {/* Top-Level Program Switcher Bar */}
      <View style={styles.programSwitcherBar}>
        <Pressable
          style={[styles.programTab, program === 'udp' && styles.programTabActive]}
          onPress={() => setProgram('udp')}
        >
          <Text
            style={[styles.programTabText, program === 'udp' && styles.programTabTextActive]}
            numberOfLines={1}
          >
            🛰️ SPATIAL UDP 3D
          </Text>
        </Pressable>
        <Pressable
          style={[styles.programTab, program === 'hospital' && styles.programTabActive]}
          onPress={() => setProgram('hospital')}
        >
          <Text
            style={[styles.programTabText, program === 'hospital' && styles.programTabTextActive]}
            numberOfLines={1}
          >
            🏥 HOSPITAL ACCESS
          </Text>
        </Pressable>
        <Pressable
          style={[styles.programTab, program === 'clockin' && styles.programTabActive]}
          onPress={() => setProgram('clockin')}
        >
          <Text
            style={[styles.programTabText, program === 'clockin' && styles.programTabTextActive]}
            numberOfLines={1}
          >
            ⏱️ CLOCK-IN
          </Text>
        </Pressable>
      </View>

      {program === 'hospital' ? (
        <HospitalAccessApp initialLink={initialHospitalLink} standaloneMode={false} />
      ) : program === 'clockin' ? (
        <EmployeeClockInTab
          signedInName={beaconCallsign}
          gpsStatus={gpsStatus}
          currentLat={liveGpsCoords?.lat ?? null}
          currentLon={liveGpsCoords?.lon ?? null}
          isOnLocation={
            liveGpsCoords !== null && isPointInPerimeter(liveGpsCoords.lat, liveGpsCoords.lon)
          }
          distanceToPerimeterM={
            liveGpsCoords !== null
              ? distanceToPerimeterMeters(liveGpsCoords.lat, liveGpsCoords.lon)
              : null
          }
          records={clockRecords}
          logs={clockLogs}
          onSignInNameChange={handleEmployeeSignInNameChange}
          onRecheckGps={handleRecheckClockInGps}
          onManualClockOut={handleManualClockOut}
        />
      ) : (
        <>
      {/* Top Tactical HUD Bar (Stitch Design System) */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <Text style={styles.title} numberOfLines={2}>
            Gino Zappia Security Solutions Spatial UDP 3D
          </Text>
          <View style={styles.badgeRow}>
            <View
              style={[
                styles.statusDot,
                {
                  backgroundColor:
                    bridgeStatus === 'connected'
                      ? stitch.colors.success
                      : gpsStatus === 'locked'
                        ? stitch.colors.primaryContainer
                        : stitch.colors.secondary,
                },
              ]}
            />
            <Text style={styles.subtitle}>
              {targets.length} TARGETS ·{' '}
              {bridgeStatus === 'connected' ? 'BRIDGE LIVE' : gpsStatus === 'locked' ? 'GPS LOCK' : 'SIM'} ·{' '}
              {packetCount} PKTS
            </Text>
          </View>
        </View>

        <View style={styles.headerActions}>
          <Pressable
            style={styles.headerAvatarBtn}
            onPress={() => setShowOnboardingModal(true)}
          >
            {myAvatarUrl ? (
              <Image source={{ uri: myAvatarUrl }} style={styles.headerAvatarImg} />
            ) : (
              <Text style={styles.headerAvatarPlaceholder}>👤</Text>
            )}
            <Text style={styles.pillText} numberOfLines={1}>
              {beaconCallsign || 'ME'}
            </Text>
          </Pressable>
          <Pressable
            style={[styles.pillBtn, xrayMode && styles.pillBtnGold]}
            onPress={() => setXrayMode((v) => !v)}
          >
            <Text style={[styles.pillText, xrayMode && styles.pillTextGold]}>
              {xrayMode ? 'X-RAY' : 'SOLID'}
            </Text>
          </Pressable>
          <Pressable style={styles.pillBtn} onPress={handleImportGlb}>
            <Text style={styles.pillText}>{customModelName ? 'GLB ✓' : '+ GLB'}</Text>
          </Pressable>
        </View>
      </View>

      {/* TAB 1: 3D VIEWER WITH LIVE ON-SCREEN PHONE GPS TELEMETRY HUD */}
      {tab === 'view3d' && (
        <View style={styles.flex1}>
          <Scene3D
            targets={visibleTargetsForScene}
            origin={origin}
            activeFloor={activeFloor}
            xrayMode={xrayMode}
            lockedTargetId={lockedTargetId}
            customGlbBase64={customGlbBase64}
            mapMode={mapMode}
            navMode={navMode}
            googleMapsApiKey={googleMapsApiKey}
            mediaCounts={mediaCounts}
            myTargetId={myTargetId}
            onSelectTarget={handleSelectTrackerAndSolo}
            onDeselectTarget={handleDeselectTarget}
            onUnlockCamera={handleUnlockCamera}
            onMapStatusChange={setMapStatus}
          />

          {/* Floating Live Phone GPS Telemetry Overlay + 3D Map Layer Switcher */}
          {hudCollapsed ? (
            <Pressable style={styles.hudRestoreBtn} onPress={() => setHudCollapsed(false)}>
              <Text style={styles.hudRestoreBtnText}>▼ SHOW HUD</Text>
            </Pressable>
          ) : (
          <View style={styles.gpsOverlayCard}>
            <View style={styles.gpsOverlayHeader}>
              <View style={styles.gpsTitleRow}>
                <View
                  style={[
                    styles.statusDot,
                    {
                      backgroundColor:
                        primaryPhoneTarget && primaryPhoneTarget.source !== 'sim'
                          ? stitch.colors.success
                          : stitch.colors.warning,
                    },
                  ]}
                />
                <Text style={styles.gpsOverlayTitle} numberOfLines={1}>
                  {primaryPhoneTarget?.source === 'sensagram'
                    ? `SENSAGRAM LIVE · ${primaryPhoneTarget.callsign}`
                    : gpsStatus === 'locked'
                      ? `MY PHONE GPS · ${beaconCallsign}`
                      : gpsStatus === 'denied'
                        ? 'GPS PERMISSION NEEDED'
                        : 'ACQUIRING PHONE GPS...'}
                </Text>
              </View>
              <View style={styles.overlayHeaderBtns}>
                {primaryPhoneTarget && (
                  <Pressable
                    style={styles.myMediaBtn}
                    onPress={() => handleSelectTrackerAndSolo(primaryPhoneTarget.id)}
                  >
                    <Text style={styles.myMediaBtnText}>
                      📷 {mediaCounts[primaryPhoneTarget.id] || 0}
                    </Text>
                  </Pressable>
                )}
                <Pressable style={styles.recenterBtn} onPress={handleRecenterOriginToPhone}>
                  <Text style={styles.recenterText}>ANCHOR</Text>
                </Pressable>
                <Pressable style={styles.hudHideBtn} onPress={() => setHudCollapsed(true)}>
                  <Text style={styles.hudHideBtnText}>▲</Text>
                </Pressable>
              </View>
            </View>

            {/* 3D Map Layer Switcher (Google 3D Tiles | OSM 3D | Cutaway) */}
            <View style={styles.mapModeRow}>
              {(
                [
                  { id: 'google3d', label: googleMapsApiKey ? 'GOOGLE 3D' : 'GOOGLE / OSM' },
                  { id: 'osm3d', label: 'OSM 3D' },
                  { id: 'cutaway', label: 'CUTAWAY' },
                ] as Array<{ id: Map3DMode; label: string }>
              ).map((m) => {
                const active = mapMode === m.id && !customGlbBase64;
                return (
                  <Pressable
                    key={m.id}
                    style={[styles.mapModeBtn, active && styles.mapModeBtnActive]}
                    onPress={() => {
                      setCustomGlbBase64(null);
                      setCustomModelName(null);
                      setMapMode(m.id);
                    }}
                  >
                    <Text style={[styles.mapModeText, active && styles.mapModeTextActive]}>
                      {m.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {mapStatus?.state === 'fallback' && mapMode === 'google3d' && (
              <Pressable onPress={() => setTab('udp')}>
                <Text style={styles.mapFallbackNote} numberOfLines={1}>
                  ⚡ OSM 3D fallback active · Tap to add Google Maps API key
                </Text>
              </Pressable>
            )}

            {enrichedTargets.length > 0 ? (
              <View style={styles.liveUsersWrap}>
                <View style={styles.liveUsersHeader}>
                  <Text style={styles.gpsKey}>
                    LIVE STREAMING USERS ({enrichedTargets.length}) · GPS · ELEV · 3D POS
                  </Text>
                  {activePatrol && (
                    <Text style={styles.patrolHudBadge}>
                      ● PATROL {formatPatrolDistance(activePatrol.distanceM)}
                    </Text>
                  )}
                </View>
                <ScrollView
                  style={styles.liveUsersScroll}
                  nestedScrollEnabled
                  showsVerticalScrollIndicator={false}
                >
                  {enrichedTargets.map((u) => {
                    const isMe = u.id === myTargetId;
                    const isPatrolling = activePatrol?.targetId === u.id;
                    return (
                      <Pressable
                        key={u.id}
                        style={[
                          styles.liveUserRow,
                          isMe && styles.liveUserRowMe,
                          isPatrolling && styles.liveUserRowPatrol,
                        ]}
                        onPress={() => handleSelectTrackerAndSolo(u.id)}
                      >
                        <View style={styles.liveUserTop}>
                          <View style={styles.liveUserNameWrap}>
                            <View style={[styles.statusDot, { backgroundColor: u.color }]} />
                            <Text style={styles.liveUserName} numberOfLines={1}>
                              {u.callsign}
                            </Text>
                            {isMe && (
                              <View style={styles.ownPill}>
                                <Text style={styles.ownPillText}>YOU</Text>
                              </View>
                            )}
                            {isPatrolling && (
                              <View style={styles.patrolMiniPill}>
                                <Text style={styles.patrolMiniPillText}>PATROL</Text>
                              </View>
                            )}
                          </View>
                          <Text style={styles.liveUserElev}>
                            F{u.floor} · {u.alt.toFixed(1)}m
                          </Text>
                        </View>
                        <Text style={styles.liveUserTelemetry} numberOfLines={1}>
                          GPS {u.lat.toFixed(5)}, {u.lon.toFixed(5)} · 3D ({u.x.toFixed(1)},{' '}
                          {u.y.toFixed(1)}, {u.z.toFixed(1)})
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
            ) : (
              <Text style={styles.gpsEmpty}>
                Waiting for GPS fix or live streaming users...
              </Text>
            )}
          </View>
          )}

          {/* Floating Vertical Floor-Slicer Control + 3D Orbit / Move Toggle */}
          <View style={styles.floorBar}>
            {[null, 1, 2, 3, 4].map((fl) => {
              const selected = activeFloor === fl;
              return (
                <Pressable
                  key={String(fl)}
                  style={[styles.floorBtn, selected && styles.floorBtnActive]}
                  onPress={() => setActiveFloor(fl)}
                >
                  <Text style={[styles.floorBtnText, selected && styles.floorBtnTextActive]}>
                    {fl === null ? 'ALL' : `F${fl}`}
                  </Text>
                </Pressable>
              );
            })}
            <View style={styles.floorBarDivider} />
            <Pressable
              style={[
                styles.orbitToggleBtn,
                navMode === 'orbit' && styles.orbitToggleBtnActive,
              ]}
              accessibilityLabel={
                navMode === 'orbit'
                  ? 'Switch to one-click drag move mode'
                  : 'Switch to orbit around current location'
              }
              onPress={() => setNavMode((m) => (m === 'orbit' ? 'pan' : 'orbit'))}
            >
              <Text
                style={[
                  styles.orbitToggleIcon,
                  navMode === 'orbit' && styles.orbitToggleTextActive,
                ]}
              >
                ⟳
              </Text>
              <Text
                style={[
                  styles.orbitToggleLabel,
                  navMode === 'orbit' && styles.orbitToggleTextActive,
                ]}
              >
                {navMode === 'orbit' ? 'ORBIT' : 'MOVE'}
              </Text>
            </Pressable>
          </View>

          {/* Floating Solo Banner (lets user keep watching selected tracker with details hidden, or tap off / Show All) */}
          {soloTarget && (
            <View style={styles.soloBanner}>
              <Text style={styles.soloBannerText} numberOfLines={1}>
                ★ WATCHING: {soloTarget.callsign}
              </Text>
              {!selectedProfileId && (
                <Pressable
                  style={styles.soloDetailsBtn}
                  onPress={() => setSelectedProfileId(soloTarget.id)}
                >
                  <Text style={styles.soloDetailsBtnText}>DETAILS</Text>
                </Pressable>
              )}
              <Pressable
                style={styles.soloExitBtn}
                onPress={handleDeselectTarget}
              >
                <Text style={styles.soloExitBtnText}>SHOW ALL</Text>
              </Pressable>
            </View>
          )}

          {/* Bottom Horizontal Clickable GPS Profile & Media Cards with Per-Tracker Eye Toggle */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.targetStrip}
            contentContainerStyle={styles.targetStripContent}
          >
            {enrichedTargets.map((t) => {
              const locked = lockedTargetId === t.id;
              const isSoloed = soloTargetId === t.id;
              const isHidden = Boolean(hiddenTargetIds[t.id]) || (soloTargetId !== null && !isSoloed);
              const isManuallyHidden = Boolean(hiddenTargetIds[t.id]);
              const isMe = t.id === myTargetId;
              const count = mediaCounts[t.id] || 0;
              return (
                <View
                  key={t.id}
                  style={[
                    styles.targetCard,
                    (locked || isSoloed) && styles.targetCardLocked,
                    isHidden && styles.targetCardHidden,
                    {
                      borderColor: isSoloed
                        ? stitch.colors.primaryContainer
                        : isMe
                          ? stitch.colors.primaryContainer
                          : locked
                            ? stitch.colors.secondary
                            : stitch.colors.outlineVariant,
                    },
                  ]}
                >
                  <Pressable
                    style={styles.targetCardMain}
                    onPress={() => handleSelectTrackerAndSolo(t.id)}
                  >
                    {t.avatarUrl ? (
                      <Image
                        source={{ uri: t.avatarUrl }}
                        style={[styles.cardAvatarImg, { borderColor: t.color }]}
                      />
                    ) : (
                      <View style={[styles.dot, { backgroundColor: t.color }]} />
                    )}
                    <View>
                      <View style={styles.targetTitleRow}>
                        <Text style={styles.targetName}>
                          {t.callsign} {isSoloed ? '★' : locked ? '◎' : ''}
                        </Text>
                        {isMe && (
                          <View style={styles.ownPill}>
                            <Text style={styles.ownPillText}>YOU</Text>
                          </View>
                        )}
                        <View style={styles.mediaCountPill}>
                          <Text style={styles.mediaCountText}>📷 {count}</Text>
                        </View>
                      </View>
                      <Text style={styles.targetMeta}>
                        F{t.floor} · {t.y.toFixed(1)}m ·{' '}
                        {isManuallyHidden
                          ? 'HIDDEN'
                          : isSoloed
                            ? 'SOLO ACTIVE'
                            : isMe
                              ? 'TAP PROFILE'
                              : 'TAP SOLO'}
                      </Text>
                    </View>
                  </Pressable>

                  {/* Per-Tracker Eye Visibility Toggle */}
                  <Pressable
                    style={[
                      styles.eyeBtn,
                      isManuallyHidden && styles.eyeBtnHidden,
                    ]}
                    accessibilityLabel={
                      isManuallyHidden
                        ? `Show ${t.callsign} tracker tag`
                        : `Hide ${t.callsign} tracker tag`
                    }
                    onPress={() => handleToggleTrackerVisibility(t.id)}
                  >
                    <Text
                      style={[
                        styles.eyeBtnIcon,
                        isManuallyHidden && styles.eyeBtnIconHidden,
                      ]}
                    >
                      👁
                    </Text>
                    {isManuallyHidden && <View style={styles.eyeSlash} />}
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* TAB 2: UDP / SENSAGRAM / UNREAL ENGINE BRIDGE */}
      {tab === 'udp' && (
        <ScrollView style={styles.panel} contentContainerStyle={styles.panelContent}>
          <View style={styles.card}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.cardTitle}>SENSAGRAM &amp; UNREAL UDP BRIDGE</Text>
              <View
                style={[
                  styles.statusBadge,
                  bridgeStatus === 'connected' ? styles.badgeSuccess : styles.badgeNeutral,
                ]}
              >
                <Text
                  style={[
                    styles.statusBadgeText,
                    bridgeStatus === 'connected' && { color: stitch.colors.onSuccessContainer },
                  ]}
                >
                  {bridgeStatus === 'connected' ? 'BRIDGE LIVE' : 'OFFLINE'}
                </Text>
              </View>
            </View>
            <Text style={styles.helpText}>
              SensaGram phone settings: Remote Address 192.168.12.190 · Port 8080 · Sampling 20,000 µs
              (50 Hz). Bridge forwards full 50 Hz Unreal cm UDP packets to {unrealHost}:{unrealPort}.
            </Text>

            <Text style={styles.label}>Bridge WebSocket URL (PC LAN IP)</Text>
            <TextInput
              style={styles.input}
              value={bridgeUrl}
              onChangeText={setBridgeUrl}
              autoCapitalize="none"
              placeholder="ws://192.168.12.190:8082"
              placeholderTextColor={stitch.colors.outline}
            />

            <View style={styles.row}>
              <View style={styles.flex1}>
                <Text style={styles.label}>Unreal Engine Host IP</Text>
                <TextInput
                  style={styles.input}
                  value={unrealHost}
                  onChangeText={setUnrealHost}
                  autoCapitalize="none"
                />
              </View>
              <View style={{ width: 104 }}>
                <Text style={styles.label}>UE UDP Port</Text>
                <TextInput
                  style={styles.input}
                  value={unrealPort}
                  onChangeText={setUnrealPort}
                  keyboardType="numeric"
                />
              </View>
            </View>

            <Pressable
              style={styles.primaryBtn}
              onPress={bridgeStatus === 'connected' ? disconnectBridge : () => connectBridge(false)}
            >
              <Text style={styles.primaryBtnText}>
                {bridgeStatus === 'connected' ? 'DISCONNECT BRIDGE' : 'CONNECT TO UDP BRIDGE'}
              </Text>
            </Pressable>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>PHONE GPS + BAROMETER BEACON</Text>
            <Text style={styles.label}>Device Callsign</Text>
            <TextInput
              style={styles.input}
              value={beaconCallsign}
              onChangeText={setBeaconCallsign}
              autoCapitalize="characters"
            />
            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>
                Live Phone GPS + Barometer ({baroPressure ? `${baroPressure.toFixed(1)} hPa` : gpsStatus})
              </Text>
              <Switch
                value={beaconActive}
                onValueChange={setBeaconActive}
                trackColor={{ false: stitch.colors.surfaceHigh, true: stitch.colors.primaryContainer }}
              />
            </View>
            <View style={[styles.switchRow, { borderBottomWidth: 0 }]}>
              <Text style={styles.switchLabel}>Show 3D Companion Simulator Targets</Text>
              <Switch
                value={simEnabled}
                onValueChange={setSimEnabled}
                trackColor={{ false: stitch.colors.surfaceHigh, true: stitch.colors.secondaryContainer }}
              />
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.cardTitle}>GOOGLE PHOTOREALISTIC 3D TILES</Text>
              <View
                style={[
                  styles.statusBadge,
                  googleMapsApiKey ? styles.badgeSuccess : styles.badgeNeutral,
                ]}
              >
                <Text
                  style={[
                    styles.statusBadgeText,
                    googleMapsApiKey ? { color: stitch.colors.onSuccessContainer } : undefined,
                  ]}
                >
                  {googleMapsApiKey ? 'KEY SET' : 'OSM FALLBACK'}
                </Text>
              </View>
            </View>
            <Text style={styles.helpText}>
              Stream real-world Google Maps 3D buildings, trees, and terrain live around your GPS
              origin. Enable &quot;Map Tiles API&quot; in Google Cloud Console and paste your key
              below (or set EXPO_PUBLIC_GOOGLE_MAPS_API_KEY in .env). Leave blank to use free
              OpenStreetMap 3D buildings.
            </Text>
            <Text style={styles.label}>Google Maps API Key (Map Tiles API)</Text>
            <TextInput
              style={styles.input}
              value={googleKeyDraft}
              onChangeText={setGoogleKeyDraft}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="AIzaSy..."
              placeholderTextColor={stitch.colors.outline}
            />
            <Pressable
              style={[styles.primaryBtn, googleKeyTesting && { opacity: 0.6 }]}
              onPress={handleSaveGoogleApiKey}
              disabled={googleKeyTesting}
            >
              <Text style={styles.primaryBtnText}>
                {googleKeyTesting
                  ? 'TESTING GOOGLE 3D TILES API...'
                  : googleKeyDraft.trim()
                    ? 'TEST, SAVE & STREAM GOOGLE 3D'
                    : 'USE FREE OSM 3D FALLBACK'}
              </Text>
            </Pressable>
            {googleKeyTestMsg && (
              <Text
                style={[
                  styles.helpText,
                  {
                    marginTop: 8,
                    color: googleKeyTestMsg.startsWith('Verified')
                      ? stitch.colors.success
                      : googleKeyTestMsg.startsWith('Error')
                        ? '#FCA5A5'
                        : stitch.colors.secondary,
                  },
                ]}
              >
                {googleKeyTestMsg}
              </Text>
            )}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>BUILDING 3D GPS ORIGIN ANCHOR</Text>
            <Text style={styles.monoReadout}>
              LAT {origin.lat.toFixed(6)} · LON {origin.lon.toFixed(6)} · ALT {origin.alt.toFixed(1)}m ·
              FLR {origin.floorHeightM}m
            </Text>
            <Pressable style={styles.secondaryBtn} onPress={handleRecenterOriginToPhone}>
              <Text style={styles.secondaryBtnText}>Anchor to Current GPS</Text>
            </Pressable>
            {customModelName && (
              <Pressable
                style={[styles.secondaryBtn, { marginTop: 8 }]}
                onPress={() => {
                  setCustomGlbBase64(null);
                  setCustomModelName(null);
                }}
              >
                <Text style={styles.secondaryBtnText}>Reset to Built-In 4-Story Building</Text>
              </Pressable>
            )}
          </View>
        </ScrollView>
      )}

      {/* TAB 3: SUPABASE CLOUD SYNC & LIVE PACKET INSPECTOR */}
      {tab === 'cloud' && (
        <ScrollView style={styles.panel} contentContainerStyle={styles.panelContent}>
          <View style={styles.card}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.cardTitle}>SUPABASE CLOUD SYNC</Text>
              <View
                style={[
                  styles.statusBadge,
                  isSupabaseConfigured ? styles.badgeSuccess : styles.badgeNeutral,
                ]}
              >
                <Text
                  style={[
                    styles.statusBadgeText,
                    isSupabaseConfigured && { color: stitch.colors.onSuccessContainer },
                  ]}
                >
                  {isSupabaseConfigured ? 'CONNECTED' : 'NOT SET'}
                </Text>
              </View>
            </View>
            <Text style={styles.helpText}>{cloudStatusMsg}</Text>

            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>Log Live 3D Track Points</Text>
              <Switch
                value={cloudLogging}
                onValueChange={handleToggleCloudSync}
                trackColor={{ false: stitch.colors.surfaceHigh, true: stitch.colors.success }}
              />
            </View>

            <Pressable style={styles.primaryBtn} onPress={handleSaveOriginCloud}>
              <Text style={styles.primaryBtnText}>SAVE BUILDING ORIGIN</Text>
            </Pressable>
          </View>

          {savedSites.length > 0 && (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>SAVED BUILDING SITES ({savedSites.length})</Text>
              {savedSites.map((s) => (
                <Pressable
                  key={s.id}
                  style={styles.siteRow}
                  onPress={() => {
                    originAnchoredRef.current = true;
                    setOrigin({
                      ...origin,
                      lat: s.origin_lat,
                      lon: s.origin_lon,
                      alt: s.origin_alt,
                    });
                    setTab('view3d');
                  }}
                >
                  <Text style={styles.siteName}>{s.name}</Text>
                  <Text style={styles.siteCoords}>
                    {s.origin_lat.toFixed(5)}, {s.origin_lon.toFixed(5)} · {s.origin_alt}m
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          <View style={styles.card}>
            <Text style={styles.cardTitle}>LIVE UNREAL UDP JSON PACKET</Text>
            <View style={styles.codeBox}>
              <Text style={styles.codeText}>{liveJsonPreview}</Text>
            </View>
          </View>
        </ScrollView>
      )}

      {/* Clickable GPS Profile & Owner-Only Photo/Video Media Modal */}
      <ProfileMediaModal
        visible={selectedProfileTarget !== null}
        target={selectedProfileTarget}
        myUserId={myUserId}
        myTargetId={myTargetId}
        anonymousDisabled={anonymousDisabled}
        isLocked={Boolean(selectedProfileTarget && lockedTargetId === selectedProfileTarget.id)}
        isSolo={Boolean(selectedProfileTarget && soloTargetId === selectedProfileTarget.id)}
        avatarUrl={selectedProfileTarget?.avatarUrl ?? null}
        localMediaItems={
          selectedProfileTarget ? localMediaByTarget[selectedProfileTarget.id] ?? [] : []
        }
        localPatrolItems={
          selectedProfileTarget ? localPatrolsByTarget[selectedProfileTarget.id] ?? [] : []
        }
        activePatrol={activePatrol}
        onClose={() => setSelectedProfileId(null)}
        onToggleLock={(tid) => setLockedTargetId((prev) => (prev === tid ? null : tid))}
        onToggleSolo={(tid) => setSoloTargetId((prev) => (prev === tid ? null : tid))}
        onTogglePatrolTracking={handleTogglePatrolTracking}
        onLocalPatrolDeleted={(tid, patrolId) => {
          setLocalPatrolsByTarget((prev) => {
            const nextList = (prev[tid] ?? []).filter((p) => p.id !== patrolId);
            const nextMap = { ...prev, [tid]: nextList };
            AsyncStorage.setItem(PATROLS_STORAGE_KEY, JSON.stringify(nextMap)).catch(() => {});
            return nextMap;
          });
        }}
        onCallsignUpdated={(next) => {
          setBeaconCallsign(next);
          persistLocalTrackerProfile(next, myAvatarUrl);
        }}
        onAvatarUpdated={(tid, nextAvatar) => {
          setProfileAvatars((prev) => ({ ...prev, [tid]: nextAvatar }));
          if (tid === myTargetId) {
            setMyAvatarUrl(nextAvatar);
            persistLocalTrackerProfile(beaconCallsign || 'MY-PHONE', nextAvatar);
          }
        }}
        onMediaCountChanged={(tid, count) =>
          setMediaCounts((prev) => ({ ...prev, [tid]: count }))
        }
        onLocalMediaAdded={(tid, items) => {
          setLocalMediaByTarget((prev) => {
            const nextList = [...items, ...(prev[tid] ?? [])];
            setMediaCounts((c) => ({ ...c, [tid]: nextList.length }));
            return { ...prev, [tid]: nextList };
          });
        }}
        onLocalMediaDeleted={(tid, itemId) => {
          setLocalMediaByTarget((prev) => {
            const nextList = (prev[tid] ?? []).filter((m) => m.id !== itemId);
            setMediaCounts((c) => ({ ...c, [tid]: nextList.length }));
            return { ...prev, [tid]: nextList };
          });
        }}
        onRetryAuth={initDeviceIdentity}
      />

      {/* First-Login Location + Tracker Name + Profile Picture Setup Modal */}
      <TrackerOnboardingModal
        visible={showOnboardingModal && program === 'udp'}
        initialName={beaconCallsign}
        initialAvatarUrl={myAvatarUrl}
        isFirstRun={!hasCompletedOnboarding}
        onComplete={handleCompleteOnboarding}
        onSkip={handleSkipOnboarding}
      />

      {/* Bottom Tactical Tab Bar */}
      <View style={styles.tabBar}>
        {[
          { key: 'view3d' as Tab, label: '3D Viewer' },
          { key: 'udp' as Tab, label: 'UDP / Unreal' },
          { key: 'cloud' as Tab, label: 'Supabase' },
        ].map((item) => {
          const active = tab === item.key;
          return (
            <Pressable
              key={item.key}
              style={[styles.tabBtn, active && styles.tabBtnActive]}
              onPress={() => setTab(item.key)}
            >
              <Text style={[styles.tabText, active && styles.tabTextActive]}>{item.label}</Text>
            </Pressable>
          );
        })}
      </View>
        </>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <MainApp />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: stitch.colors.background },
  flex1: { flex: 1 },
  programSwitcherBar: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: stitch.colors.surfaceLowest,
    borderBottomWidth: 1,
    borderBottomColor: stitch.colors.outlineVariant,
  },
  programTab: {
    flex: 1,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    alignItems: 'center',
    justifyContent: 'center',
  },
  programTabActive: {
    backgroundColor: stitch.colors.primaryContainer,
    borderColor: stitch.colors.primaryContainer,
  },
  programTabText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  programTabTextActive: {
    color: stitch.colors.onPrimaryContainer,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: stitch.colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: stitch.colors.outlineVariant,
  },
  headerLeft: { flex: 1, paddingRight: 8 },
  title: {
    color: stitch.colors.onSurface,
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.5,
    flexShrink: 1,
  },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  subtitle: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.5,
  },
  headerActions: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  headerAvatarBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    maxWidth: 132,
    paddingLeft: 5,
    paddingRight: 10,
    borderRadius: stitch.radius.full,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.primaryContainer,
  },
  headerAvatarImg: {
    width: 24,
    height: 24,
    borderRadius: 12,
  },
  headerAvatarPlaceholder: {
    fontSize: 13,
  },
  pillBtn: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: stitch.radius.full,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pillBtnGold: {
    backgroundColor: stitch.colors.primaryContainer,
    borderColor: stitch.colors.primaryContainer,
  },
  pillText: { color: stitch.colors.onSurface, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  pillTextGold: { color: stitch.colors.onPrimaryContainer },

  // Live Phone GPS Overlay inside the 3D Visualization
  gpsOverlayCard: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 68,
    backgroundColor: 'rgba(20, 25, 35, 0.90)',
    borderRadius: stitch.radius.md,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 10,
  },
  gpsOverlayHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  gpsTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  gpsOverlayTitle: {
    color: stitch.colors.onSurface,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  recenterBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: stitch.radius.full,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
  },
  recenterText: { color: stitch.colors.secondary, fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  overlayHeaderBtns: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  myMediaBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: stitch.radius.full,
    backgroundColor: 'rgba(250, 204, 21, 0.16)',
    borderWidth: 1,
    borderColor: stitch.colors.primaryContainer,
  },
  myMediaBtnText: {
    color: stitch.colors.primaryContainer,
    fontSize: 9,
    fontWeight: '800',
    fontFamily: 'monospace',
  },
  mapModeRow: {
    flexDirection: 'row',
    gap: 4,
    marginBottom: 6,
  },
  mapModeBtn: {
    flex: 1,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: stitch.colors.surfaceLowest,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    alignItems: 'center',
  },
  mapModeBtnActive: {
    backgroundColor: 'rgba(123, 208, 255, 0.18)',
    borderColor: stitch.colors.secondary,
  },
  mapModeText: {
    color: stitch.colors.outline,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  mapModeTextActive: {
    color: stitch.colors.secondary,
  },
  mapFallbackNote: {
    color: stitch.colors.primaryContainer,
    fontSize: 9,
    fontFamily: 'monospace',
    marginBottom: 6,
  },
  targetTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  ownPill: {
    backgroundColor: stitch.colors.primaryContainer,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  ownPillText: { color: '#090D16', fontSize: 8, fontWeight: '900', letterSpacing: 0.4 },
  mediaCountPill: {
    backgroundColor: 'rgba(123, 208, 255, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(123, 208, 255, 0.4)',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  mediaCountText: { color: stitch.colors.secondary, fontSize: 9, fontWeight: '700' },
  gpsGrid: { gap: 5 },
  gpsCell: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: '#1E2534',
  },
  gpsMiniRow: { flexDirection: 'row', gap: 5 },
  gpsMiniCell: {
    flex: 1,
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: '#1E2534',
  },
  gpsKey: { color: stitch.colors.outline, fontSize: 8, fontWeight: '700', letterSpacing: 0.6 },
  gpsVal: {
    color: stitch.colors.onSurface,
    fontSize: 11,
    fontWeight: '600',
    fontFamily: 'monospace',
    marginTop: 1,
  },
  gpsValGold: {
    color: stitch.colors.primaryContainer,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: 'monospace',
    marginTop: 1,
  },
  gpsValCyan: {
    color: stitch.colors.secondary,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: 'monospace',
    marginTop: 1,
  },
  liveUsersWrap: {
    gap: 5,
  },
  liveUsersHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  patrolHudBadge: {
    color: stitch.colors.success,
    fontSize: 9,
    fontWeight: '900',
    fontFamily: 'monospace',
  },
  liveUsersScroll: {
    maxHeight: 158,
  },
  liveUserRow: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: '#1E2534',
    marginBottom: 4,
  },
  liveUserRowMe: {
    borderColor: 'rgba(250, 204, 21, 0.5)',
  },
  liveUserRowPatrol: {
    borderColor: stitch.colors.success,
    backgroundColor: 'rgba(20, 83, 45, 0.22)',
  },
  liveUserTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 6,
  },
  liveUserNameWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flex: 1,
  },
  liveUserName: {
    color: stitch.colors.onSurface,
    fontSize: 11,
    fontWeight: '800',
    flexShrink: 1,
  },
  liveUserElev: {
    color: stitch.colors.primaryContainer,
    fontSize: 10,
    fontWeight: '800',
    fontFamily: 'monospace',
  },
  liveUserTelemetry: {
    color: stitch.colors.secondary,
    fontSize: 10,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  patrolMiniPill: {
    backgroundColor: stitch.colors.successContainer,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  patrolMiniPillText: {
    color: stitch.colors.onSuccessContainer,
    fontSize: 8,
    fontWeight: '900',
  },
  gpsEmpty: { color: stitch.colors.onSurfaceVariant, fontSize: 11, fontFamily: 'monospace' },

  // Vertical Floor Slicer
  floorBar: {
    position: 'absolute',
    right: 12,
    top: 12,
    backgroundColor: 'rgba(20, 25, 35, 0.92)',
    borderRadius: stitch.radius.md,
    padding: 4,
    gap: 4,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
  },
  floorBtn: {
    minWidth: 42,
    minHeight: 36,
    borderRadius: stitch.radius.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floorBtnActive: { backgroundColor: stitch.colors.primaryContainer },
  floorBtnText: { color: stitch.colors.onSurfaceVariant, fontSize: 11, fontWeight: '800' },
  floorBtnTextActive: { color: stitch.colors.onPrimaryContainer },
  floorBarDivider: {
    height: 1,
    backgroundColor: stitch.colors.outlineVariant,
    marginVertical: 2,
  },
  orbitToggleBtn: {
    minWidth: 42,
    minHeight: 44,
    borderRadius: stitch.radius.default,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
    paddingVertical: 3,
  },
  orbitToggleBtnActive: {
    backgroundColor: stitch.colors.primaryContainer,
    borderColor: stitch.colors.primaryContainer,
  },
  orbitToggleIcon: {
    color: stitch.colors.secondary,
    fontSize: 16,
    fontWeight: '900',
    lineHeight: 18,
  },
  orbitToggleLabel: {
    color: stitch.colors.secondary,
    fontSize: 8,
    fontWeight: '900',
    letterSpacing: 0.4,
    marginTop: 1,
  },
  orbitToggleTextActive: {
    color: stitch.colors.onPrimaryContainer,
  },
  hudRestoreBtn: {
    position: 'absolute',
    top: 12,
    left: 12,
    backgroundColor: 'rgba(20, 25, 35, 0.92)',
    borderRadius: stitch.radius.full,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  hudRestoreBtnText: {
    color: stitch.colors.secondary,
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  hudHideBtn: {
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: stitch.radius.full,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
  },
  hudHideBtnText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 9,
    fontWeight: '900',
  },
  soloDetailsBtn: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
    borderRadius: stitch.radius.full,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  soloDetailsBtnText: {
    color: stitch.colors.secondary,
    fontSize: 10,
    fontWeight: '900',
  },

  // Solo Mode Floating Banner
  soloBanner: {
    position: 'absolute',
    bottom: 84,
    left: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(20, 25, 35, 0.94)',
    borderWidth: 1.5,
    borderColor: stitch.colors.primaryContainer,
    borderRadius: stitch.radius.full,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 5,
    zIndex: 25,
  },
  soloBannerText: {
    color: stitch.colors.primaryContainer,
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.5,
    maxWidth: 190,
  },
  soloExitBtn: {
    backgroundColor: stitch.colors.primaryContainer,
    borderRadius: stitch.radius.full,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  soloExitBtnText: {
    color: stitch.colors.onPrimaryContainer,
    fontSize: 10,
    fontWeight: '900',
  },

  // Bottom Target Cards
  targetStrip: { position: 'absolute', bottom: 12, left: 0, right: 0, maxHeight: 72 },
  targetStripContent: { paddingHorizontal: 12, gap: 8 },
  targetCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 10,
    paddingRight: 8,
    paddingVertical: 8,
    borderRadius: stitch.radius.md,
    backgroundColor: 'rgba(20, 25, 35, 0.92)',
    borderWidth: 1.5,
  },
  targetCardMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  targetCardLocked: { backgroundColor: 'rgba(28, 33, 46, 0.96)' },
  targetCardHidden: { opacity: 0.52 },
  cardAvatarImg: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1.8,
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  eyeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(123, 208, 255, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(123, 208, 255, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 4,
    position: 'relative',
  },
  eyeBtnHidden: {
    backgroundColor: 'rgba(147, 0, 10, 0.35)',
    borderColor: stitch.colors.error,
  },
  eyeBtnIcon: {
    fontSize: 14,
  },
  eyeBtnIconHidden: {
    opacity: 0.6,
  },
  eyeSlash: {
    position: 'absolute',
    width: 20,
    height: 2,
    backgroundColor: stitch.colors.error,
    transform: [{ rotate: '-45deg' }],
    borderRadius: 1,
  },
  targetName: { color: stitch.colors.onSurface, fontSize: 12, fontWeight: '800', letterSpacing: 0.4 },
  targetMeta: {
    color: stitch.colors.secondary,
    fontSize: 10,
    fontFamily: 'monospace',
    marginTop: 2,
  },

  // Settings / Cloud Panels
  panel: { flex: 1, backgroundColor: stitch.colors.background },
  panelContent: { padding: 16, paddingBottom: 40, gap: 14 },
  card: {
    backgroundColor: stitch.colors.surfaceLow,
    borderRadius: stitch.radius.md,
    padding: 14,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  cardTitle: {
    color: stitch.colors.primaryContainer,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: stitch.radius.full,
  },
  badgeSuccess: { backgroundColor: stitch.colors.successContainer },
  badgeNeutral: { backgroundColor: stitch.colors.surfaceHigh },
  statusBadgeText: { color: stitch.colors.onSurfaceVariant, fontSize: 10, fontWeight: '800' },
  label: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
    marginTop: 10,
  },
  helpText: { color: stitch.colors.onSurfaceVariant, fontSize: 12, lineHeight: 18 },
  monoReadout: {
    color: stitch.colors.secondary,
    fontFamily: 'monospace',
    fontSize: 12,
    marginVertical: 8,
  },
  input: {
    minHeight: 44,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: stitch.radius.default,
    paddingHorizontal: 12,
    color: stitch.colors.onSurface,
    fontSize: 13,
    fontFamily: 'monospace',
  },
  row: { flexDirection: 'row', gap: 10, marginTop: 4 },
  primaryBtn: {
    minHeight: 46,
    backgroundColor: stitch.colors.primaryContainer,
    borderRadius: stitch.radius.default,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 12,
  },
  primaryBtnText: {
    color: stitch.colors.onPrimaryContainer,
    fontWeight: '800',
    fontSize: 13,
    letterSpacing: 0.6,
  },
  secondaryBtn: {
    minHeight: 44,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
    borderRadius: stitch.radius.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { color: stitch.colors.secondary, fontWeight: '700', fontSize: 13 },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: stitch.colors.outlineVariant,
  },
  switchLabel: { color: stitch.colors.onSurface, fontSize: 13, flex: 1, paddingRight: 10 },
  siteRow: {
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: stitch.colors.outlineVariant,
  },
  siteName: { color: stitch.colors.onSurface, fontSize: 13, fontWeight: '700' },
  siteCoords: { color: stitch.colors.secondary, fontSize: 11, fontFamily: 'monospace', marginTop: 2 },
  codeBox: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    padding: 12,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    marginTop: 8,
  },
  codeText: { color: stitch.colors.secondary, fontFamily: 'monospace', fontSize: 11, lineHeight: 17 },

  // Bottom Navigation
  tabBar: {
    flexDirection: 'row',
    backgroundColor: stitch.colors.surface,
    borderTopWidth: 1,
    borderTopColor: stitch.colors.outlineVariant,
    paddingVertical: 8,
    paddingHorizontal: 10,
    gap: 8,
  },
  tabBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: stitch.radius.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBtnActive: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.primaryContainer,
  },
  tabText: { color: stitch.colors.outline, fontSize: 12, fontWeight: '700' },
  tabTextActive: { color: stitch.colors.primaryContainer },
});
