import React, { useEffect, useState } from 'react';
import {
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { pickProfileAvatarImage } from '../lib/avatarHelper';
import { matchEmployeeByName } from '../lib/clockIn';
import { stitch } from '../theme/stitchTokens';

interface TrackerOnboardingModalProps {
  visible: boolean;
  initialName: string;
  initialAvatarUrl: string | null;
  isFirstRun: boolean;
  onComplete: (params: {
    trackerName: string;
    avatarUrl: string | null;
    requestLocation: boolean;
  }) => Promise<void> | void;
  onSkip: () => void;
}

export const TrackerOnboardingModal: React.FC<TrackerOnboardingModalProps> = ({
  visible,
  initialName,
  initialAvatarUrl,
  isFirstRun,
  onComplete,
  onSkip,
}) => {
  const [nameDraft, setNameDraft] = useState(initialName || '');
  const [avatarDraft, setAvatarDraft] = useState<string | null>(initialAvatarUrl);
  const [picking, setPicking] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (visible) {
      setNameDraft(initialName === 'MY-PHONE' ? '' : initialName || '');
      setAvatarDraft(initialAvatarUrl);
    }
  }, [visible, initialName, initialAvatarUrl]);

  const handlePickPhoto = async () => {
    setPicking(true);
    try {
      const picked = await pickProfileAvatarImage();
      if (picked) {
        setAvatarDraft(picked.dataUrl);
      }
    } finally {
      setPicking(false);
    }
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      const finalName = nameDraft.trim() || initialName || 'MY-PHONE';
      await onComplete({
        trackerName: finalName,
        avatarUrl: avatarDraft,
        requestLocation: true,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const matchedEmployee = matchEmployeeByName(nameDraft);

  const initials =
    (nameDraft.trim() || initialName || 'ME')
      .replace(/[^a-zA-Z0-9 ]/g, '')
      .trim()
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'ME';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onSkip}>
      <View style={styles.backdrop}>
        <ScrollView
          contentContainerStyle={styles.scrollCenter}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.card}>
            <View style={styles.badgeRow}>
              <Text style={styles.badge}>SPATIAL UDP 3D · TRACKER SETUP</Text>
              {!isFirstRun && (
                <Pressable style={styles.closeBtn} onPress={onSkip}>
                  <Text style={styles.closeBtnText}>✕</Text>
                </Pressable>
              )}
            </View>

            <Text style={styles.heading}>
              {isFirstRun ? 'Set Up Your Live 3D Tracker' : 'Edit Your Tracker Profile'}
            </Text>
            <Text style={styles.sub}>
              Enter your tracker name and upload a profile picture to display right next to your
              tracker point in the 3D map, then allow location access to start tracking.
            </Text>

            {/* Circular Profile Picture Uploader */}
            <View style={styles.avatarSection}>
              <Pressable style={styles.avatarCircle} onPress={handlePickPhoto} disabled={picking}>
                {avatarDraft ? (
                  <Image source={{ uri: avatarDraft }} style={styles.avatarImg} />
                ) : (
                  <View style={styles.avatarPlaceholder}>
                    <Text style={styles.avatarInitials}>{initials}</Text>
                    <Text style={styles.avatarCamHint}>📷</Text>
                  </View>
                )}
              </Pressable>

              <View style={styles.avatarBtnCol}>
                <Pressable
                  style={styles.uploadPhotoBtn}
                  onPress={handlePickPhoto}
                  disabled={picking}
                >
                  <Text style={styles.uploadPhotoBtnText}>
                    {picking
                      ? 'Opening Photos...'
                      : avatarDraft
                        ? '📷 Change Profile Picture'
                        : '📷 Upload Profile Picture'}
                  </Text>
                </Pressable>
                {avatarDraft ? (
                  <Pressable onPress={() => setAvatarDraft(null)}>
                    <Text style={styles.removePhotoText}>Remove photo</Text>
                  </Pressable>
                ) : (
                  <Text style={styles.avatarNote}>
                    Appears on the left of your 3D tracker tag &amp; profile
                  </Text>
                )}
              </View>
            </View>

            {/* Tracker Name Field */}
            <Text style={styles.label}>EMPLOYEE / TRACKER NAME</Text>
            <TextInput
              style={styles.input}
              value={nameDraft}
              onChangeText={setNameDraft}
              placeholder="e.g. Gino Zappia, Ong, Danny, Captain Vram..."
              placeholderTextColor={stitch.colors.outline}
              autoFocus={Platform.OS === 'web'}
              maxLength={28}
            />
            {matchedEmployee ? (
              <Text
                style={{
                  color: stitch.colors.success,
                  fontSize: 11,
                  fontWeight: '700',
                  marginTop: -10,
                  marginBottom: 14,
                }}
              >
                ✓ Matched Employee Clock-In Roster: {matchedEmployee.name} (GPS will auto clock-in on site)
              </Text>
            ) : null}

            {/* Location + Save CTA */}
            <Pressable
              style={[styles.primaryBtn, submitting && styles.btnDisabled]}
              onPress={handleSubmit}
              disabled={submitting}
            >
              <Text style={styles.primaryBtnText}>
                {submitting
                  ? 'STARTING LIVE TRACKER...'
                  : isFirstRun
                    ? '📍 ALLOW LOCATION & START TRACKING'
                    : 'SAVE TRACKER PROFILE'}
              </Text>
            </Pressable>

            <Pressable style={styles.skipBtn} onPress={onSkip} disabled={submitting}>
              <Text style={styles.skipBtnText}>
                {isFirstRun ? 'Skip setup for now' : 'Cancel'}
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 8, 15, 0.84)',
    justifyContent: 'center',
  },
  scrollCenter: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  card: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: stitch.colors.surfaceLow,
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: stitch.colors.outlineVariant,
    padding: 20,
  },
  badgeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  badge: {
    backgroundColor: 'rgba(250, 204, 21, 0.16)',
    color: stitch.colors.primaryContainer,
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: stitch.colors.surfaceContainer,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: {
    color: stitch.colors.onSurface,
    fontSize: 13,
    fontWeight: '800',
  },
  heading: {
    color: stitch.colors.onSurface,
    fontSize: 21,
    fontWeight: '900',
    marginBottom: 6,
  },
  sub: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 18,
  },
  avatarSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: stitch.colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 12,
    marginBottom: 16,
  },
  avatarCircle: {
    width: 74,
    height: 74,
    borderRadius: 37,
    borderWidth: 2.5,
    borderColor: stitch.colors.primaryContainer,
    overflow: 'hidden',
    backgroundColor: stitch.colors.surfaceContainer,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImg: {
    width: '100%',
    height: '100%',
  },
  avatarPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitials: {
    color: stitch.colors.onSurface,
    fontSize: 20,
    fontWeight: '900',
  },
  avatarCamHint: {
    fontSize: 13,
    marginTop: 1,
  },
  avatarBtnCol: {
    flex: 1,
    gap: 6,
  },
  uploadPhotoBtn: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  uploadPhotoBtnText: {
    color: stitch.colors.secondary,
    fontSize: 12,
    fontWeight: '900',
  },
  avatarNote: {
    color: stitch.colors.outline,
    fontSize: 11,
    lineHeight: 15,
  },
  removePhotoText: {
    color: stitch.colors.error,
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'center',
  },
  label: {
    color: stitch.colors.primary,
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.7,
    marginBottom: 6,
  },
  input: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderWidth: 1.5,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: 12,
    color: stitch.colors.onSurface,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 16,
  },
  primaryBtn: {
    backgroundColor: stitch.colors.primaryContainer,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  btnDisabled: {
    opacity: 0.65,
  },
  primaryBtnText: {
    color: stitch.colors.onPrimaryContainer,
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  skipBtn: {
    alignItems: 'center',
    paddingVertical: 10,
    marginTop: 6,
  },
  skipBtnText: {
    color: stitch.colors.outline,
    fontSize: 12,
    fontWeight: '700',
  },
});
