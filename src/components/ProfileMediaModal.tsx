import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useVideoPlayer, VideoView } from 'expo-video';
import type { TargetState } from '../lib/geo';
import {
  claimUnownedGpsProfile,
  deleteProfileMediaItem,
  deleteProfilePatrol,
  fetchGpsProfile,
  fetchProfileMedia,
  fetchProfilePatrols,
  type GpsProfileRow,
  isSupabaseConfigured,
  type ProfileMediaRow,
  type ProfilePatrolRow,
  supabase,
  uploadProfileAvatar,
  uploadProfileMediaItem,
  upsertOwnGpsProfile,
} from '../lib/supabase';
import {
  type ActivePatrolSession,
  formatPatrolDistance,
  formatPatrolDuration,
  formatPatrolElevation,
} from '../lib/patrol';
import { pickProfileAvatarImage } from '../lib/avatarHelper';
import { stitch } from '../theme/stitchTokens';

interface ProfileMediaModalProps {
  visible: boolean;
  target: TargetState | null;
  myUserId: string | null;
  myTargetId: string;
  anonymousDisabled: boolean;
  isLocked: boolean;
  isSolo: boolean;
  avatarUrl?: string | null;
  localMediaItems?: ProfileMediaRow[];
  localPatrolItems?: ProfilePatrolRow[];
  activePatrol?: ActivePatrolSession | null;
  onClose: () => void;
  onToggleLock: (targetId: string) => void;
  onToggleSolo: (targetId: string) => void;
  onTogglePatrolTracking?: (target: TargetState) => void;
  onLocalPatrolDeleted?: (targetId: string, patrolId: string) => void;
  onCallsignUpdated?: (newCallsign: string) => void;
  onAvatarUpdated?: (targetId: string, newAvatarUrl: string) => void;
  onMediaCountChanged?: (targetId: string, count: number) => void;
  onLocalMediaAdded?: (targetId: string, items: ProfileMediaRow[]) => void;
  onLocalMediaDeleted?: (targetId: string, itemId: string) => void;
  onRetryAuth?: () => Promise<string | null>;
}

const SCREEN_W = Dimensions.get('window').width;
const TILE_SIZE = Math.floor((SCREEN_W - 56) / 3);

const FullscreenVideoPlayer: React.FC<{ uri: string }> = ({ uri }) => {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
    p.play();
  });

  return (
    <VideoView
      player={player}
      style={styles.lightboxVideo}
      nativeControls
      contentFit="contain"
      surfaceType="textureView"
    />
  );
};

export const ProfileMediaModal: React.FC<ProfileMediaModalProps> = ({
  visible,
  target,
  myUserId,
  myTargetId,
  anonymousDisabled,
  isLocked,
  isSolo,
  avatarUrl,
  localMediaItems = [],
  localPatrolItems = [],
  activePatrol = null,
  onClose,
  onToggleLock,
  onToggleSolo,
  onTogglePatrolTracking,
  onLocalPatrolDeleted,
  onCallsignUpdated,
  onAvatarUpdated,
  onMediaCountChanged,
  onLocalMediaAdded,
  onLocalMediaDeleted,
  onRetryAuth,
}) => {
  const [profile, setProfile] = useState<GpsProfileRow | null>(null);
  const [media, setMedia] = useState<ProfileMediaRow[]>([]);
  const [patrols, setPatrols] = useState<ProfilePatrolRow[]>([]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const [caption, setCaption] = useState('');
  const [bioDraft, setBioDraft] = useState('');
  const [callsignDraft, setCallsignDraft] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  const isLocalOwnTarget = Boolean(target && target.id === myTargetId);
  const isDbOwner = Boolean(profile && myUserId && profile.owner_user_id === myUserId);
  const isOwner = isDbOwner || isLocalOwnTarget;
  const canClaimProfile = Boolean(
    target &&
      !profile &&
      !isLocalOwnTarget &&
      target.source !== 'sim' &&
      myUserId &&
      isSupabaseConfigured
  );

  const loadData = useCallback(async () => {
    if (!target) {
      setProfile(null);
      setMedia([]);
      setPatrols([]);
      return;
    }
    if (!isSupabaseConfigured) {
      setProfile(null);
      setMedia(localMediaItems);
      setPatrols(localPatrolItems);
      onMediaCountChanged?.(target.id, localMediaItems.length);
      return;
    }
    setLoading(true);
    try {
      const [profRes, mediaRes, patrolRes] = await Promise.all([
        fetchGpsProfile(target.id),
        fetchProfileMedia(target.id),
        fetchProfilePatrols(target.id),
      ]);
      setProfile(profRes.data);
      const merged =
        mediaRes.data.length > 0 || localMediaItems.length === 0
          ? mediaRes.data
          : localMediaItems;
      setMedia(merged);

      const seenPatrolIds = new Set<string>();
      const mergedPatrols: ProfilePatrolRow[] = [];
      for (const p of [...localPatrolItems, ...patrolRes.data]) {
        if (seenPatrolIds.has(p.id)) continue;
        seenPatrolIds.add(p.id);
        mergedPatrols.push(p);
      }
      mergedPatrols.sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );
      setPatrols(mergedPatrols);

      setBioDraft(profRes.data?.bio ?? '');
      setCallsignDraft(profRes.data?.callsign ?? target.callsign);
      if (profRes.data?.avatar_url) {
        onAvatarUpdated?.(target.id, profRes.data.avatar_url);
      }
      onMediaCountChanged?.(target.id, merged.length);
    } finally {
      setLoading(false);
    }
  }, [target?.id, localMediaItems, localPatrolItems]);

  const isTrackingThisTarget = Boolean(
    target && activePatrol && activePatrol.targetId === target.id
  );

  useEffect(() => {
    if (!visible || !isTrackingThisTarget) return;
    setNowTick(Date.now());
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [visible, isTrackingThisTarget]);

  useEffect(() => {
    if (!visible || !target) return;
    setLightboxIdx(null);
    setCaption('');
    setCallsignDraft(target.callsign);
    loadData();
  }, [visible, target?.id, loadData]);

  // Realtime sync so anyone viewing a GPS profile immediately sees newly uploaded photos/videos
  useEffect(() => {
    if (!visible || !target || !supabase) return;
    const channel = supabase
      .channel(`profile-media-${target.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'profile_media',
          filter: `target_id=eq.${target.id}`,
        },
        () => {
          loadData();
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'profile_patrols',
          filter: `target_id=eq.${target.id}`,
        },
        () => {
          loadData();
        }
      )
      .subscribe();

    return () => {
      supabase?.removeChannel(channel);
    };
  }, [visible, target?.id, loadData]);

  const ensureOwnerReady = async (): Promise<string | null> => {
    if (!target) return null;
    let activeUid = myUserId;
    if (!activeUid && onRetryAuth) {
      activeUid = await onRetryAuth();
    }
    if (!activeUid) {
      Alert.alert(
        'Device Identity Needed',
        anonymousDisabled
          ? 'Enable Anonymous Sign-Ins in Supabase Dashboard (Authentication → Providers → Anonymous) so this phone can prove ownership and upload photos/videos.'
          : 'Could not authenticate this device with Supabase. Check your network connection and Supabase settings.'
      );
      return null;
    }

    // Ensure gps_profiles row exists for this owner before uploading (required by RLS)
    if (!profile) {
      const res = await upsertOwnGpsProfile({
        targetId: target.id,
        ownerUserId: activeUid,
        callsign: callsignDraft.trim() || target.callsign,
        bio: bioDraft.trim(),
        lat: target.lat,
        lon: target.lon,
        alt: target.alt,
        floor: target.floor,
      });
      if (res.error) {
        Alert.alert('Profile Ownership Error', res.error);
        return null;
      }
      if (res.data) setProfile(res.data);
    }
    return activeUid;
  };

  const uploadAssets = async (assets: ImagePicker.ImagePickerAsset[]) => {
    if (!target || assets.length === 0) return;

    // Local browser/device fallback when Supabase is not configured so uploads work immediately
    if (!isSupabaseConfigured) {
      const now = new Date().toISOString();
      const created: ProfileMediaRow[] = assets.map((asset, idx) => {
        const isVideo =
          asset.type === 'video' || (asset.mimeType ?? '').toLowerCase().startsWith('video/');
        return {
          id: `local-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          target_id: target.id,
          owner_user_id: myUserId || 'local-owner',
          media_type: isVideo ? 'video' : 'photo',
          storage_path: 'local',
          public_url: asset.uri,
          caption: caption.trim(),
          mime_type: asset.mimeType ?? (isVideo ? 'video/mp4' : 'image/jpeg'),
          file_size_bytes: asset.fileSize ?? null,
          captured_lat: target.lat,
          captured_lon: target.lon,
          captured_alt: target.alt,
          captured_floor: target.floor,
          created_at: now,
        };
      });
      onLocalMediaAdded?.(target.id, created);
      setMedia((prev) => {
        const next = [...created, ...prev];
        onMediaCountChanged?.(target.id, next.length);
        return next;
      });
      setCaption('');
      return;
    }

    const activeUid = await ensureOwnerReady();
    if (!activeUid) return;

    setUploading(true);
    let successCount = 0;
    const failures: string[] = [];

    try {
      for (let i = 0; i < assets.length; i++) {
        const asset = assets[i];
        setUploadProgress(`Uploading ${i + 1} of ${assets.length}...`);
        const isVideo =
          asset.type === 'video' || (asset.mimeType ?? '').toLowerCase().startsWith('video/');

        const res = await uploadProfileMediaItem({
          targetId: target.id,
          ownerUserId: activeUid,
          uri: asset.uri,
          mediaType: isVideo ? 'video' : 'photo',
          mimeType: asset.mimeType,
          fileName: asset.fileName,
          caption,
          lat: target.lat,
          lon: target.lon,
          alt: target.alt,
          floor: target.floor,
        });

        if (res.error) {
          failures.push(res.error);
        } else {
          successCount++;
        }
      }

      if (successCount > 0) {
        setCaption('');
        await loadData();
      }
      if (failures.length > 0) {
        Alert.alert(
          'Some Uploads Failed',
          `Uploaded ${successCount}/${assets.length}. Error: ${failures[0]}`
        );
      }
    } finally {
      setUploading(false);
      setUploadProgress('');
    }
  };

  const handlePickLibrarySeries = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert(
        'Photo Library Permission',
        'Please allow photo library access so you can upload a series of photos or videos to your GPS profile.'
      );
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images', 'videos'],
      allowsMultipleSelection: true,
      orderedSelection: true,
      selectionLimit: 12,
      quality: 0.85,
      videoMaxDuration: 120,
    });

    if (result.canceled || !result.assets || result.assets.length === 0) return;
    await uploadAssets(result.assets);
  };

  const handleCaptureCamera = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert(
        'Camera Permission',
        'Please allow camera access to record field photos or videos for your GPS profile.'
      );
      return;
    }

    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images', 'videos'],
      quality: 0.85,
      videoMaxDuration: 60,
    });

    if (result.canceled || !result.assets || result.assets.length === 0) return;
    await uploadAssets(result.assets);
  };

  const handleClaimProfile = async () => {
    if (!target || !myUserId) return;
    setSavingProfile(true);
    const res = await claimUnownedGpsProfile({
      targetId: target.id,
      ownerUserId: myUserId,
      callsign: target.callsign,
      lat: target.lat,
      lon: target.lon,
      alt: target.alt,
      floor: target.floor,
    });
    setSavingProfile(false);
    if (res.error) {
      Alert.alert('Could Not Claim Profile', res.error);
    } else if (res.data) {
      setProfile(res.data);
      Alert.alert(
        'Profile Claimed',
        `This phone now owns ${target.callsign}. You can upload photos and videos directly to this GPS profile.`
      );
    }
  };

  const handleSaveProfileMeta = async () => {
    if (!target) return;
    const cleanCallsign = callsignDraft.trim() || target.callsign;

    if (!isSupabaseConfigured) {
      if (isLocalOwnTarget && onCallsignUpdated) {
        onCallsignUpdated(cleanCallsign);
      }
      return;
    }

    const activeUid = await ensureOwnerReady();
    if (!activeUid) return;

    setSavingProfile(true);
    const res = await upsertOwnGpsProfile({
      targetId: target.id,
      ownerUserId: activeUid,
      callsign: cleanCallsign,
      bio: bioDraft.trim(),
      avatarUrl: avatarUrl ?? profile?.avatar_url ?? undefined,
      lat: target.lat,
      lon: target.lon,
      alt: target.alt,
      floor: target.floor,
    });
    setSavingProfile(false);
    if (res.error) {
      Alert.alert('Save Failed', res.error);
    } else if (res.data) {
      setProfile(res.data);
      if (isLocalOwnTarget && onCallsignUpdated) {
        onCallsignUpdated(cleanCallsign);
      }
    }
  };

  const handleChangeAvatar = async () => {
    if (!target || !isOwner) return;
    const picked = await pickProfileAvatarImage();
    if (!picked) return;

    // Immediately show cropped data URL in 3D view & profile header
    onAvatarUpdated?.(target.id, picked.dataUrl);

    if (isSupabaseConfigured) {
      const activeUid = await ensureOwnerReady();
      if (activeUid) {
        const uploaded = await uploadProfileAvatar({
          targetId: target.id,
          ownerUserId: activeUid,
          uri: picked.uri,
          mimeType: picked.mimeType,
        });
        const finalUrl = uploaded.publicUrl || picked.dataUrl;
        onAvatarUpdated?.(target.id, finalUrl);
        await upsertOwnGpsProfile({
          targetId: target.id,
          ownerUserId: activeUid,
          callsign: callsignDraft.trim() || target.callsign,
          bio: bioDraft.trim(),
          avatarUrl: finalUrl,
          lat: target.lat,
          lon: target.lon,
          alt: target.alt,
          floor: target.floor,
        });
      }
    }
  };

  const handleDeleteMedia = (item: ProfileMediaRow) => {
    const runDelete = async () => {
      if (item.storage_path === 'local' || !isSupabaseConfigured) {
        onLocalMediaDeleted?.(item.target_id, item.id);
        setLightboxIdx(null);
        setMedia((prev) => {
          const next = prev.filter((m) => m.id !== item.id);
          onMediaCountChanged?.(item.target_id, next.length);
          return next;
        });
        return;
      }
      const { error } = await deleteProfileMediaItem(item);
      if (error) {
        if (Platform.OS === 'web') window.alert(error);
        else Alert.alert('Delete Failed', error);
      } else {
        setLightboxIdx(null);
        await loadData();
      }
    };

    if (Platform.OS === 'web') {
      if (window.confirm('Remove this item from your GPS profile gallery?')) {
        runDelete();
      }
      return;
    }

    Alert.alert('Delete Media', 'Remove this item from your GPS profile gallery?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: runDelete },
    ]);
  };

  const handleDeletePatrol = async (patrol: ProfilePatrolRow) => {
    const runDelete = async () => {
      onLocalPatrolDeleted?.(patrol.target_id, patrol.id);
      setPatrols((prev) => prev.filter((p) => p.id !== patrol.id));
      if (isSupabaseConfigured && !patrol.id.startsWith('local-patrol-')) {
        await deleteProfilePatrol(patrol.id);
      }
    };
    if (Platform.OS === 'web') {
      if (window.confirm('Delete this logged patrol?')) {
        runDelete();
      }
      return;
    }
    Alert.alert('Delete Patrol', 'Delete this logged patrol?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: runDelete },
    ]);
  };

  if (!target) return null;

  const activeLightboxItem =
    lightboxIdx !== null && media[lightboxIdx] ? media[lightboxIdx] : null;

  const displayAvatar = avatarUrl || target.avatarUrl || profile?.avatar_url || null;
  const displayInitials =
    (profile?.callsign || target.callsign || 'TR')
      .replace(/[^a-zA-Z0-9 ]/g, '')
      .trim()
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'TR';

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={styles.sheet}>
          {/* Sheet Header */}
          <View style={styles.sheetHeader}>
            <View style={styles.titleBlock}>
              <Pressable
                style={[styles.profileAvatarWrap, { borderColor: target.color }]}
                onPress={isOwner ? handleChangeAvatar : undefined}
                disabled={!isOwner}
              >
                {displayAvatar ? (
                  <Image source={{ uri: displayAvatar }} style={styles.profileAvatarImg} />
                ) : (
                  <Text style={styles.profileAvatarInitials}>{displayInitials}</Text>
                )}
                {isOwner && (
                  <View style={styles.avatarEditBadge}>
                    <Text style={styles.avatarEditBadgeText}>📷</Text>
                  </View>
                )}
              </Pressable>
              <View style={{ flex: 1 }}>
                <View style={styles.titleRow}>
                  <Text style={styles.sheetTitle} numberOfLines={1}>
                    {profile?.callsign || target.callsign}
                  </Text>
                  <View style={[styles.roleBadge, isOwner ? styles.roleBadgeOwner : styles.roleBadgeViewer]}>
                    <Text
                      style={[
                        styles.roleBadgeText,
                        isOwner ? styles.roleBadgeTextOwner : styles.roleBadgeTextViewer,
                      ]}
                    >
                      {isOwner ? 'MY PHONE · OWNER' : 'VIEW ONLY'}
                    </Text>
                  </View>
                </View>
                <Text style={styles.targetIdSub}>
                  ID: {target.id} · {target.source.toUpperCase()}
                </Text>
              </View>
            </View>

            <View style={styles.headerBtns}>
              <Pressable
                style={[styles.miniBtn, { borderColor: stitch.colors.secondary }]}
                onPress={onClose}
              >
                <Text style={[styles.miniBtnText, { color: stitch.colors.secondary }]}>
                  ⌄ HIDE
                </Text>
              </Pressable>
              <Pressable
                style={[styles.miniBtn, isSolo && styles.miniBtnGold]}
                onPress={() => onToggleSolo(target.id)}
              >
                <Text style={[styles.miniBtnText, isSolo && styles.miniBtnTextGold]}>
                  {isSolo ? '★ SOLO' : 'SOLO'}
                </Text>
              </Pressable>
              <Pressable
                style={[styles.miniBtn, isLocked && styles.miniBtnGold]}
                onPress={() => onToggleLock(target.id)}
              >
                <Text style={[styles.miniBtnText, isLocked && styles.miniBtnTextGold]}>
                  {isLocked ? '◎ LOCKED' : 'LOCK'}
                </Text>
              </Pressable>
              <Pressable style={styles.closeBtn} onPress={onClose}>
                <Text style={styles.closeBtnText}>✕</Text>
              </Pressable>
            </View>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {/* Live GPS Telemetry Readout */}
            <View style={styles.telemetryStrip}>
              <View style={styles.telemetryCell}>
                <Text style={styles.telKey}>GPS COORDS</Text>
                <Text style={styles.telVal}>
                  {target.lat.toFixed(5)}, {target.lon.toFixed(5)}
                </Text>
              </View>
              <View style={styles.telemetryCell}>
                <Text style={styles.telKey}>FLOOR / ELEV</Text>
                <Text style={styles.telValGold}>
                  F{target.floor} · {target.alt.toFixed(1)}m
                </Text>
              </View>
              <View style={styles.telemetryCell}>
                <Text style={styles.telKey}>3D POS (m)</Text>
                <Text style={styles.telValCyan}>
                  {target.x.toFixed(1)}, {target.y.toFixed(1)}, {target.z.toFixed(1)}
                </Text>
              </View>
            </View>

            {/* Live Drone / Camera Video Feed (when profile streams a video URL) */}
            {Boolean(target.videoStreamUrl) && (
              <View style={styles.liveVideoCard}>
                <View style={styles.galleryHeader}>
                  <Text style={styles.sectionTitle}>● LIVE CAMERA FEED</Text>
                  <Text style={styles.patrolCountHint}>DRONE STREAM</Text>
                </View>
                {Platform.OS === 'web' ? (
                  React.createElement('img', {
                    src: target.videoStreamUrl,
                    alt: `${target.callsign} Live Feed`,
                    style: {
                      width: '100%',
                      height: 200,
                      objectFit: 'cover',
                      borderRadius: 10,
                      backgroundColor: '#090D16',
                    },
                  })
                ) : (
                  <Image
                    source={{ uri: target.videoStreamUrl! }}
                    style={styles.liveVideoImg}
                    resizeMode="cover"
                  />
                )}
              </View>
            )}

            {/* Patrol Movement & Elevation Tracker Toggle */}
            <View
              style={[
                styles.patrolToggleCard,
                isTrackingThisTarget && styles.patrolToggleCardActive,
              ]}
            >
              <View style={styles.patrolToggleHeader}>
                <View style={{ flex: 1 }}>
                  <View style={styles.titleRow}>
                    <Text style={styles.patrolToggleTitle}>
                      {isTrackingThisTarget
                        ? '● RECORDING PATROL'
                        : 'PATROL MOVEMENT & ELEVATION TRACKER'}
                    </Text>
                  </View>
                  <Text style={styles.patrolToggleSub}>
                    {isTrackingThisTarget
                      ? 'Turn OFF when done to log total time, distance & elevation as a new Patrol.'
                      : 'Toggle ON to track movement distance, elevation & total time.'}
                  </Text>
                </View>
                <Switch
                  value={isTrackingThisTarget}
                  onValueChange={() => onTogglePatrolTracking?.(target)}
                  trackColor={{
                    false: stitch.colors.surfaceHigh,
                    true: stitch.colors.success,
                  }}
                />
              </View>

              {isTrackingThisTarget && activePatrol && (
                <View style={styles.patrolLiveRow}>
                  <View style={styles.patrolLiveCell}>
                    <Text style={styles.telKey}>ELAPSED TIME</Text>
                    <Text style={styles.telValGold}>
                      {formatPatrolDuration((nowTick - activePatrol.startedAtMs) / 1000)}
                    </Text>
                  </View>
                  <View style={styles.patrolLiveCell}>
                    <Text style={styles.telKey}>DISTANCE</Text>
                    <Text style={styles.telValCyan}>
                      {formatPatrolDistance(activePatrol.distanceM)}
                    </Text>
                  </View>
                  <View style={styles.patrolLiveCell}>
                    <Text style={styles.telKey}>ELEVATION</Text>
                    <Text style={styles.telVal}>
                      {formatPatrolElevation(
                        activePatrol.elevationGainM,
                        activePatrol.lastAltM - activePatrol.startAltM
                      )}
                    </Text>
                  </View>
                </View>
              )}
            </View>

            {/* Anonymous Auth Setup Notice (only if disabled in Supabase Dashboard) */}
            {anonymousDisabled && (
              <View style={styles.warnBanner}>
                <Text style={styles.warnTitle}>ENABLE ANONYMOUS SIGN-INS IN SUPABASE</Text>
                <Text style={styles.warnBody}>
                  Turn on Anonymous Sign-Ins in Supabase Dashboard (Authentication → Providers →
                  Anonymous) so each phone automatically proves ownership for uploads.
                </Text>
              </View>
            )}

            {/* Claim Banner for Unowned Live Hardware Profiles (e.g. SensaGram phone streams) */}
            {canClaimProfile && (
              <View style={styles.claimCard}>
                <Text style={styles.claimText}>
                  Are you holding this phone ({target.callsign})? Claim this GPS profile to unlock
                  owner-only photo &amp; video uploads.
                </Text>
                <Pressable
                  style={styles.claimBtn}
                  onPress={handleClaimProfile}
                  disabled={savingProfile}
                >
                  <Text style={styles.claimBtnText}>
                    {savingProfile ? 'CLAIMING...' : 'CLAIM THIS PHONE PROFILE'}
                  </Text>
                </Pressable>
              </View>
            )}

            {/* Owner Profile Editor & Multi-Photo/Video Upload Panel */}
            {isOwner ? (
              <View style={styles.ownerPanel}>
                <Text style={styles.sectionTitle}>YOUR PHONE PROFILE &amp; FIELD UPLOADS</Text>

                <View style={styles.inlineRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fieldLabel}>CALLSIGN</Text>
                    <TextInput
                      style={styles.input}
                      value={callsignDraft}
                      onChangeText={setCallsignDraft}
                      placeholder="MY-PHONE"
                      placeholderTextColor={stitch.colors.outline}
                    />
                  </View>
                  <View style={{ flex: 1.4 }}>
                    <Text style={styles.fieldLabel}>FIELD NOTE / BIO</Text>
                    <TextInput
                      style={styles.input}
                      value={bioDraft}
                      onChangeText={setBioDraft}
                      placeholder="e.g. North entrance sweep"
                      placeholderTextColor={stitch.colors.outline}
                    />
                  </View>
                  <Pressable
                    style={styles.saveMetaBtn}
                    onPress={handleSaveProfileMeta}
                    disabled={savingProfile}
                  >
                    <Text style={styles.saveMetaText}>{savingProfile ? '...' : 'SAVE'}</Text>
                  </Pressable>
                </View>

                <Text style={styles.fieldLabel}>BATCH CAPTION (OPTIONAL FOR NEXT UPLOAD)</Text>
                <TextInput
                  style={styles.input}
                  value={caption}
                  onChangeText={setCaption}
                  placeholder="Describe these photos or videos (auto-tagged with GPS & floor)"
                  placeholderTextColor={stitch.colors.outline}
                />

                <View style={styles.uploadBtnRow}>
                  <Pressable
                    style={[styles.uploadPrimaryBtn, uploading && styles.btnDisabled]}
                    onPress={handlePickLibrarySeries}
                    disabled={uploading}
                  >
                    <Text style={styles.uploadPrimaryText}>
                      {uploading ? uploadProgress : '+ UPLOAD PHOTOS / VIDEOS'}
                    </Text>
                  </Pressable>
                  <Pressable
                    style={[styles.uploadSecondaryBtn, uploading && styles.btnDisabled]}
                    onPress={handleCaptureCamera}
                    disabled={uploading}
                  >
                    <Text style={styles.uploadSecondaryText}>📷 CAMERA</Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={styles.viewerNotice}>
                <Text style={styles.viewerNoticeText}>
                  {profile?.bio ? `${profile.bio} · ` : ''}
                  Only the person holding {profile?.callsign || target.callsign}&apos;s phone can
                  upload new photos or videos to this profile.
                </Text>
              </View>
            )}

            {/* Side-by-Side Columns: Photos & Videos alongside Patrols */}
            <View style={styles.columnsWrap}>
              {/* Column 1: Photos & Videos */}
              <View style={styles.columnBox}>
                <View style={styles.galleryHeader}>
                  <Text style={styles.sectionTitle}>
                    PHOTOS &amp; VIDEOS ({media.length})
                  </Text>
                  <Pressable onPress={loadData}>
                    <Text style={styles.refreshLink}>REFRESH</Text>
                  </Pressable>
                </View>

                {loading ? (
                  <View style={styles.centerBox}>
                    <ActivityIndicator color={stitch.colors.primaryContainer} />
                    <Text style={styles.emptyText}>Loading media...</Text>
                  </View>
                ) : media.length === 0 ? (
                  <View style={styles.centerBox}>
                    <Text style={styles.emptyText}>
                      {isOwner
                        ? 'No photos or videos uploaded yet. Tap "+ UPLOAD PHOTOS / VIDEOS" above.'
                        : 'No photos or videos uploaded to this profile yet.'}
                    </Text>
                  </View>
                ) : (
                  <View style={styles.grid}>
                    {media.map((item, idx) => (
                      <Pressable
                        key={item.id}
                        style={styles.gridTile}
                        onPress={() => setLightboxIdx(idx)}
                      >
                        {item.media_type === 'photo' ? (
                          <Image source={{ uri: item.public_url }} style={styles.thumbImg} />
                        ) : (
                          <View style={styles.videoThumb}>
                            <Text style={styles.videoPlayIcon}>▶</Text>
                            <Text style={styles.videoLabel}>VIDEO</Text>
                          </View>
                        )}
                        <View style={styles.tileBadge}>
                          <Text style={styles.tileBadgeText}>
                            {item.captured_floor
                              ? `F${item.captured_floor}`
                              : item.media_type === 'video'
                                ? 'VID'
                                : 'IMG'}
                          </Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>

              {/* Column 2: Logged Patrols */}
              <View style={styles.columnBox}>
                <View style={styles.galleryHeader}>
                  <Text style={styles.sectionTitle}>
                    PATROLS ({patrols.length})
                  </Text>
                  <Text style={styles.patrolCountHint}>TIME · DIST · ELEV</Text>
                </View>

                {patrols.length === 0 ? (
                  <View style={styles.centerBox}>
                    <Text style={styles.emptyText}>
                      No patrols logged yet. Flip the Patrol Tracker toggle above ON while moving,
                      then turn it OFF to save a patrol.
                    </Text>
                  </View>
                ) : (
                  <View style={styles.patrolList}>
                    {patrols.map((p, idx) => (
                      <View key={p.id} style={styles.patrolCard}>
                        <View style={styles.patrolCardTop}>
                          <Text style={styles.patrolCardTitle}>
                            Patrol #{patrols.length - idx}
                          </Text>
                          <View style={styles.patrolCardTopRight}>
                            <Text style={styles.patrolCardDate}>
                              {new Date(p.ended_at || p.created_at).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </Text>
                            {isOwner && (
                              <Pressable
                                style={styles.patrolDeleteBtn}
                                onPress={() => handleDeletePatrol(p)}
                              >
                                <Text style={styles.patrolDeleteText}>✕</Text>
                              </Pressable>
                            )}
                          </View>
                        </View>
                        <View style={styles.patrolStatsRow}>
                          <View style={styles.patrolStatCell}>
                            <Text style={styles.telKey}>TIME</Text>
                            <Text style={styles.telValGold}>
                              {formatPatrolDuration(p.duration_sec)}
                            </Text>
                          </View>
                          <View style={styles.patrolStatCell}>
                            <Text style={styles.telKey}>DISTANCE</Text>
                            <Text style={styles.telValCyan}>
                              {formatPatrolDistance(p.distance_m)}
                            </Text>
                          </View>
                        </View>
                        <View style={styles.patrolElevRow}>
                          <Text style={styles.telKey}>ELEVATION: </Text>
                          <Text style={styles.patrolElevVal}>
                            {formatPatrolElevation(p.elevation_gain_m, p.elevation_change_m)}
                            {p.min_alt_m !== null && p.max_alt_m !== null
                              ? ` (${p.min_alt_m.toFixed(1)}m–${p.max_alt_m.toFixed(1)}m)`
                              : ''}
                          </Text>
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            </View>
          </ScrollView>
        </View>
      </View>

      {/* Fullscreen Lightbox for Photo & Native Video Playback */}
      <Modal
        visible={activeLightboxItem !== null}
        animationType="fade"
        transparent
        onRequestClose={() => setLightboxIdx(null)}
      >
        {activeLightboxItem && (
          <View style={styles.lightboxBackdrop}>
            <View style={styles.lightboxTopBar}>
              <Text style={styles.lightboxCounter}>
                {(lightboxIdx ?? 0) + 1} / {media.length} ·{' '}
                {activeLightboxItem.media_type.toUpperCase()}
              </Text>
              <View style={styles.headerBtns}>
                {isOwner && (
                  <Pressable
                    style={styles.deleteBtn}
                    onPress={() => handleDeleteMedia(activeLightboxItem)}
                  >
                    <Text style={styles.deleteBtnText}>DELETE</Text>
                  </Pressable>
                )}
                <Pressable style={styles.closeBtn} onPress={() => setLightboxIdx(null)}>
                  <Text style={styles.closeBtnText}>✕</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.lightboxStage}>
              {activeLightboxItem.media_type === 'photo' ? (
                <Image
                  source={{ uri: activeLightboxItem.public_url }}
                  style={styles.lightboxImg}
                  resizeMode="contain"
                />
              ) : (
                <FullscreenVideoPlayer uri={activeLightboxItem.public_url} />
              )}
            </View>

            <View style={styles.lightboxFooter}>
              {Boolean(activeLightboxItem.caption) && (
                <Text style={styles.lightboxCaption}>{activeLightboxItem.caption}</Text>
              )}
              <Text style={styles.lightboxMeta}>
                {new Date(activeLightboxItem.created_at).toLocaleString()}
                {activeLightboxItem.captured_lat !== null &&
                activeLightboxItem.captured_lon !== null
                  ? ` · ${activeLightboxItem.captured_lat.toFixed(5)}, ${activeLightboxItem.captured_lon.toFixed(5)}`
                  : ''}
                {activeLightboxItem.captured_floor
                  ? ` · F${activeLightboxItem.captured_floor}`
                  : ''}
              </Text>

              {media.length > 1 && (
                <View style={styles.navRow}>
                  <Pressable
                    style={styles.navBtn}
                    onPress={() =>
                      setLightboxIdx((i) =>
                        i === null ? 0 : (i - 1 + media.length) % media.length
                      )
                    }
                  >
                    <Text style={styles.navBtnText}>◀ PREV</Text>
                  </Pressable>
                  <Pressable
                    style={styles.navBtn}
                    onPress={() =>
                      setLightboxIdx((i) => (i === null ? 0 : (i + 1) % media.length))
                    }
                  >
                    <Text style={styles.navBtnText}>NEXT ▶</Text>
                  </Pressable>
                </View>
              )}
            </View>
          </View>
        )}
      </Modal>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 8, 15, 0.78)',
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '86%',
    backgroundColor: stitch.colors.surfaceLow,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    overflow: 'hidden',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: stitch.colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: stitch.colors.outlineVariant,
  },
  titleBlock: { flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: 8 },
  profileAvatarWrap: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 2.5,
    backgroundColor: stitch.colors.surfaceContainer,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    position: 'relative',
    overflow: 'hidden',
  },
  profileAvatarImg: {
    width: '100%',
    height: '100%',
  },
  profileAvatarInitials: {
    color: stitch.colors.onSurface,
    fontSize: 15,
    fontWeight: '900',
  },
  avatarEditBadge: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(9, 13, 22, 0.72)',
    alignItems: 'center',
    paddingVertical: 1,
  },
  avatarEditBadgeText: { fontSize: 9 },
  targetDot: { width: 12, height: 12, borderRadius: 6, marginRight: 10 },
  titleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  sheetTitle: { color: stitch.colors.onSurface, fontSize: 16, fontWeight: '800', letterSpacing: 0.5 },
  targetIdSub: { color: stitch.colors.outline, fontSize: 10, fontFamily: 'monospace', marginTop: 2 },
  roleBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, borderWidth: 1 },
  roleBadgeOwner: {
    backgroundColor: 'rgba(250, 204, 21, 0.16)',
    borderColor: stitch.colors.primaryContainer,
  },
  roleBadgeViewer: {
    backgroundColor: stitch.colors.surfaceHigh,
    borderColor: stitch.colors.outlineVariant,
  },
  roleBadgeText: { fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  roleBadgeTextOwner: { color: stitch.colors.primaryContainer },
  roleBadgeTextViewer: { color: stitch.colors.onSurfaceVariant },
  headerBtns: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  miniBtn: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: stitch.colors.surfaceHigh,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
  },
  miniBtnGold: {
    backgroundColor: 'rgba(250, 204, 21, 0.18)',
    borderColor: stitch.colors.primaryContainer,
  },
  miniBtnText: { color: stitch.colors.onSurface, fontSize: 10, fontWeight: '800' },
  miniBtnTextGold: { color: stitch.colors.primaryContainer },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: stitch.colors.surfaceHigh,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: { color: stitch.colors.onSurface, fontSize: 14, fontWeight: '700' },

  body: { flexGrow: 0 },
  bodyContent: { padding: 16, paddingBottom: 32, gap: 12 },

  telemetryStrip: {
    flexDirection: 'row',
    backgroundColor: stitch.colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 10,
    gap: 8,
  },
  telemetryCell: { flex: 1 },
  telKey: { color: stitch.colors.outline, fontSize: 9, fontWeight: '700', letterSpacing: 0.6 },
  telVal: { color: stitch.colors.onSurface, fontSize: 11, fontFamily: 'monospace', marginTop: 2 },
  telValGold: {
    color: stitch.colors.primaryContainer,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '700',
    marginTop: 2,
  },
  telValCyan: {
    color: stitch.colors.secondary,
    fontSize: 11,
    fontFamily: 'monospace',
    marginTop: 2,
  },

  warnBanner: {
    backgroundColor: 'rgba(249, 115, 22, 0.14)',
    borderWidth: 1,
    borderColor: '#F97316',
    borderRadius: 12,
    padding: 12,
  },
  warnTitle: { color: '#FDBA74', fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  warnBody: { color: stitch.colors.onSurface, fontSize: 12, marginTop: 4, lineHeight: 17 },

  claimCard: {
    backgroundColor: 'rgba(123, 208, 255, 0.1)',
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  claimText: { color: stitch.colors.onSurface, fontSize: 12, lineHeight: 17 },
  claimBtn: {
    backgroundColor: stitch.colors.secondary,
    borderRadius: 9,
    paddingVertical: 10,
    alignItems: 'center',
  },
  claimBtnText: { color: '#090D16', fontSize: 12, fontWeight: '900', letterSpacing: 0.5 },

  ownerPanel: {
    backgroundColor: stitch.colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 12,
    gap: 8,
  },
  sectionTitle: {
    color: stitch.colors.secondary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  inlineRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  fieldLabel: {
    color: stitch.colors.outline,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.6,
    marginBottom: 4,
  },
  input: {
    backgroundColor: stitch.colors.background,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: stitch.colors.onSurface,
    fontSize: 12,
  },
  saveMetaBtn: {
    backgroundColor: stitch.colors.surfaceHigh,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  saveMetaText: { color: stitch.colors.secondary, fontSize: 11, fontWeight: '800' },

  uploadBtnRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  uploadPrimaryBtn: {
    flex: 1,
    backgroundColor: stitch.colors.primaryContainer,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  uploadPrimaryText: { color: '#090D16', fontSize: 12, fontWeight: '900', letterSpacing: 0.4 },
  uploadSecondaryBtn: {
    backgroundColor: stitch.colors.surfaceHigh,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  uploadSecondaryText: { color: stitch.colors.onSurface, fontSize: 12, fontWeight: '800' },
  btnDisabled: { opacity: 0.55 },

  viewerNotice: {
    backgroundColor: stitch.colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 12,
  },
  viewerNoticeText: { color: stitch.colors.onSurfaceVariant, fontSize: 12, lineHeight: 17 },

  galleryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    marginBottom: 8,
  },
  refreshLink: { color: stitch.colors.primaryContainer, fontSize: 11, fontWeight: '800' },

  patrolToggleCard: {
    backgroundColor: stitch.colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 12,
    gap: 10,
  },
  liveVideoCard: {
    backgroundColor: stitch.colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
    padding: 10,
  },
  liveVideoImg: {
    width: '100%',
    height: 200,
    borderRadius: 10,
    backgroundColor: '#090D16',
  },
  patrolToggleCardActive: {
    borderColor: stitch.colors.success,
    backgroundColor: 'rgba(20, 83, 45, 0.22)',
  },
  patrolToggleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  patrolToggleTitle: {
    color: stitch.colors.primaryContainer,
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  patrolToggleSub: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    marginTop: 3,
    lineHeight: 16,
  },
  patrolLiveRow: {
    flexDirection: 'row',
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.08)',
    paddingTop: 8,
  },
  patrolLiveCell: {
    flex: 1,
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: 8,
    padding: 7,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
  },
  columnsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    alignItems: 'flex-start',
  },
  columnBox: {
    flex: 1,
    minWidth: 250,
  },
  patrolCountHint: {
    color: stitch.colors.outline,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  patrolList: {
    gap: 8,
  },
  patrolCard: {
    backgroundColor: stitch.colors.surface,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 10,
    gap: 6,
  },
  patrolCardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  patrolCardTopRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  patrolCardTitle: {
    color: stitch.colors.onSurface,
    fontSize: 12,
    fontWeight: '800',
  },
  patrolCardDate: {
    color: stitch.colors.outline,
    fontSize: 10,
    fontFamily: 'monospace',
  },
  patrolDeleteBtn: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
  },
  patrolDeleteText: {
    color: '#FCA5A5',
    fontSize: 10,
    fontWeight: '800',
  },
  patrolStatsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  patrolStatCell: {
    flex: 1,
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: 6,
    padding: 6,
    borderWidth: 1,
    borderColor: '#1E2534',
  },
  patrolElevRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  patrolElevVal: {
    color: stitch.colors.onSurface,
    fontSize: 10,
    fontFamily: 'monospace',
  },

  centerBox: {
    backgroundColor: stitch.colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  emptyText: { color: stitch.colors.onSurfaceVariant, fontSize: 12, textAlign: 'center', lineHeight: 18 },

  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  gridTile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: stitch.colors.surfaceHigh,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
  },
  thumbImg: { width: '100%', height: '100%' },
  videoThumb: {
    flex: 1,
    backgroundColor: '#111A2C',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  videoPlayIcon: { color: stitch.colors.primaryContainer, fontSize: 24 },
  videoLabel: { color: stitch.colors.secondary, fontSize: 10, fontWeight: '800', letterSpacing: 0.8 },
  tileBadge: {
    position: 'absolute',
    right: 5,
    bottom: 5,
    backgroundColor: 'rgba(9, 13, 22, 0.82)',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  tileBadgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800', fontFamily: 'monospace' },

  lightboxBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(4, 7, 13, 0.96)',
    justifyContent: 'space-between',
    paddingVertical: 40,
    paddingHorizontal: 16,
  },
  lightboxTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  lightboxCounter: { color: stitch.colors.onSurface, fontSize: 12, fontWeight: '800', fontFamily: 'monospace' },
  deleteBtn: {
    backgroundColor: 'rgba(239, 68, 68, 0.2)',
    borderWidth: 1,
    borderColor: '#EF4444',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  deleteBtnText: { color: '#FCA5A5', fontSize: 11, fontWeight: '800' },
  lightboxStage: { flex: 1, justifyContent: 'center', alignItems: 'center', marginVertical: 14 },
  lightboxImg: { width: '100%', height: '100%' },
  lightboxVideo: { width: '100%', height: '100%' },
  lightboxFooter: { gap: 8 },
  lightboxCaption: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
  lightboxMeta: { color: stitch.colors.onSurfaceVariant, fontSize: 11, fontFamily: 'monospace' },
  navRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  navBtn: {
    flex: 1,
    backgroundColor: stitch.colors.surfaceHigh,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  navBtnText: { color: stitch.colors.onSurface, fontSize: 12, fontWeight: '800' },
});
