import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  CLOCK_IN_PERIMETER,
  type ClockInLogEntry,
  EMPLOYEE_ROSTER,
  type EmployeeClockRecord,
  matchEmployeeByName,
} from '../lib/clockIn';
import { stitch } from '../theme/stitchTokens';

interface EmployeeClockInTabProps {
  signedInName: string;
  gpsStatus: 'acquiring' | 'locked' | 'denied';
  currentLat: number | null;
  currentLon: number | null;
  isOnLocation: boolean;
  distanceToPerimeterM: number | null;
  records: Record<string, EmployeeClockRecord>;
  logs: ClockInLogEntry[];
  onSignInNameChange: (name: string) => void;
  onRecheckGps: () => void;
  onManualClockOut: (employeeId: string) => void;
}

function formatDistance(meters: number | null): string {
  if (meters === null || !Number.isFinite(meters)) return '—';
  if (meters === 0) return '0m (INSIDE)';
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km away`;
  return `${Math.round(meters)} m away`;
}

function formatTime(ts: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'EM'
  );
}

export const EmployeeClockInTab: React.FC<EmployeeClockInTabProps> = ({
  signedInName,
  gpsStatus,
  currentLat,
  currentLon,
  isOnLocation,
  distanceToPerimeterM,
  records,
  logs,
  onSignInNameChange,
  onRecheckGps,
  onManualClockOut,
}) => {
  const [nameDraft, setNameDraft] = useState(
    signedInName === 'MY-PHONE' ? '' : signedInName
  );
  const [editingName, setEditingName] = useState(false);

  const matchedEmployee = useMemo(
    () => matchEmployeeByName(signedInName),
    [signedInName]
  );
  const matchedRecord = matchedEmployee ? records[matchedEmployee.id] : null;

  const clockedInCount = useMemo(
    () =>
      EMPLOYEE_ROSTER.filter((e) => records[e.id]?.status === 'clocked_in').length,
    [records]
  );

  const handleApplyName = () => {
    const clean = nameDraft.trim();
    if (!clean) return;
    onSignInNameChange(clean);
    setEditingName(false);
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Top Status & Employee Sign-In Card */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.cardTitle}>EMPLOYEE GPS CLOCK-IN</Text>
          <View
            style={[
              styles.statusPill,
              matchedEmployee && isOnLocation
                ? styles.pillSuccess
                : matchedEmployee
                  ? styles.pillWarn
                  : styles.pillNeutral,
            ]}
          >
            <Text
              style={[
                styles.statusPillText,
                matchedEmployee && isOnLocation
                  ? styles.pillSuccessText
                  : matchedEmployee
                    ? styles.pillWarnText
                    : styles.pillNeutralText,
              ]}
            >
              {matchedEmployee
                ? isOnLocation
                  ? 'ON LOCATION · CLOCKED IN'
                  : 'OFF LOCATION'
                : 'NOT MATCHED'}
            </Text>
          </View>
        </View>

        {/* Signed-In Identity Row */}
        <View style={styles.identityBox}>
          <View style={styles.identityRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.metaLabel}>SIGNED IN AS</Text>
              <Text style={styles.signedInName}>
                {signedInName && signedInName !== 'MY-PHONE'
                  ? signedInName
                  : 'No employee name entered'}
              </Text>
              <Text style={styles.matchSub}>
                {matchedEmployee
                  ? `✓ Matched Roster Profile: ${matchedEmployee.name} (${matchedEmployee.role})`
                  : 'Enter your exact roster name below to enable automatic GPS geofence clock-in.'}
              </Text>
            </View>
            <Pressable
              style={styles.switchNameBtn}
              onPress={() => {
                setNameDraft(signedInName === 'MY-PHONE' ? '' : signedInName);
                setEditingName((v) => !v);
              }}
            >
              <Text style={styles.switchNameBtnText}>
                {editingName ? 'CANCEL' : 'SIGN IN / EDIT'}
              </Text>
            </Pressable>
          </View>

          {(editingName || !matchedEmployee) && (
            <View style={styles.signInRow}>
              <TextInput
                style={styles.input}
                value={nameDraft}
                onChangeText={setNameDraft}
                placeholder="Enter full name (e.g. Gino Zappia, Ong, Danny...)"
                placeholderTextColor={stitch.colors.outline}
                onSubmitEditing={handleApplyName}
              />
              <Pressable style={styles.applyBtn} onPress={handleApplyName}>
                <Text style={styles.applyBtnText}>SIGN IN</Text>
              </Pressable>
            </View>
          )}
        </View>

        {/* Live GPS Geofence Evaluation */}
        <View style={styles.gpsGrid}>
          <View style={styles.gpsCell}>
            <Text style={styles.metaLabel}>LIVE GPS STATUS</Text>
            <Text
              style={[
                styles.monoVal,
                gpsStatus === 'locked'
                  ? { color: stitch.colors.success }
                  : gpsStatus === 'denied'
                    ? { color: stitch.colors.error }
                    : { color: stitch.colors.warning },
              ]}
            >
              {gpsStatus === 'locked'
                ? 'GPS LOCKED'
                : gpsStatus === 'denied'
                  ? 'GPS PERMISSION DENIED'
                  : 'ACQUIRING GPS...'}
            </Text>
          </View>
          <View style={styles.gpsCell}>
            <Text style={styles.metaLabel}>PERIMETER CHECK</Text>
            <Text
              style={[
                styles.monoVal,
                isOnLocation
                  ? { color: stitch.colors.success }
                  : { color: stitch.colors.warning },
              ]}
            >
              {currentLat !== null && currentLon !== null
                ? isOnLocation
                  ? 'INSIDE ZONE'
                  : formatDistance(distanceToPerimeterM)
                : 'WAITING FOR FIX'}
            </Text>
          </View>
        </View>

        <View style={styles.coordsBar}>
          <Text style={styles.coordsText}>
            CURRENT GPS:{' '}
            {currentLat !== null && currentLon !== null
              ? `${currentLat.toFixed(6)}, ${currentLon.toFixed(6)}`
              : 'Waiting for location fix...'}
          </Text>
        </View>

        <View style={styles.actionRow}>
          <Pressable style={styles.recheckBtn} onPress={onRecheckGps}>
            <Text style={styles.recheckBtnText}>📍 CHECK GPS LOCATION</Text>
          </Pressable>
          {matchedEmployee && matchedRecord?.status === 'clocked_in' && (
            <Pressable
              style={styles.clockOutBtn}
              onPress={() => onManualClockOut(matchedEmployee.id)}
            >
              <Text style={styles.clockOutBtnText}>CLOCK OUT</Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* 4-Point GPS Perimeter Zone Card */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.cardTitle}>SITE GEOFENCE PERIMETER (4 GPS POINTS)</Text>
          <Text style={styles.countBadge}>
            {clockedInCount} / {EMPLOYEE_ROSTER.length} ON SITE
          </Text>
        </View>
        <View style={styles.perimeterGrid}>
          {CLOCK_IN_PERIMETER.map((pt, idx) => (
            <View key={idx} style={styles.perimeterCell}>
              <Text style={styles.cornerLabel}>{pt.label || `Point ${idx + 1}`}</Text>
              <Text style={styles.cornerCoords}>
                {pt.lat.toFixed(6)}, {pt.lon.toFixed(6)}
              </Text>
            </View>
          ))}
        </View>
        <Text style={styles.helpText}>
          Employees are automatically clocked in when their signed-in name matches the roster below
          and their live GPS falls inside this 4-point perimeter.
        </Text>
      </View>

      {/* 10 Employee Clock-In Profiles */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.cardTitle}>
            EMPLOYEE CLOCK-IN PROFILES ({EMPLOYEE_ROSTER.length})
          </Text>
          <Text style={styles.subHint}>AUTO-MATCHED ON SIGN-IN</Text>
        </View>

        <View style={styles.rosterList}>
          {EMPLOYEE_ROSTER.map((emp) => {
            const rec = records[emp.id];
            const isMe = matchedEmployee?.id === emp.id;
            const isClockedIn = rec?.status === 'clocked_in';
            const isClockedOut = rec?.status === 'clocked_out';

            return (
              <View
                key={emp.id}
                style={[
                  styles.empCard,
                  isMe && styles.empCardMe,
                  isClockedIn && styles.empCardClockedIn,
                ]}
              >
                <View style={styles.empTopRow}>
                  <View
                    style={[
                      styles.avatarCircle,
                      isClockedIn
                        ? styles.avatarClockedIn
                        : isMe
                          ? styles.avatarMe
                          : undefined,
                    ]}
                  >
                    <Text style={styles.avatarText}>{getInitials(emp.name)}</Text>
                  </View>

                  <View style={{ flex: 1 }}>
                    <View style={styles.empNameRow}>
                      <Text style={styles.empName}>{emp.name}</Text>
                      {isMe && (
                        <View style={styles.youBadge}>
                          <Text style={styles.youBadgeText}>YOU</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.empRole}>{emp.role}</Text>
                  </View>

                  <View
                    style={[
                      styles.empStatusBadge,
                      isClockedIn
                        ? styles.pillSuccess
                        : isClockedOut
                          ? styles.pillNeutral
                          : styles.pillWarn,
                    ]}
                  >
                    <Text
                      style={[
                        styles.empStatusText,
                        isClockedIn
                          ? styles.pillSuccessText
                          : isClockedOut
                            ? styles.pillNeutralText
                            : styles.pillWarnText,
                      ]}
                    >
                      {isClockedIn
                        ? 'CLOCKED IN'
                        : isClockedOut
                          ? 'CLOCKED OUT'
                          : 'OFF LOCATION'}
                    </Text>
                  </View>
                </View>

                <View style={styles.empMetaRow}>
                  <Text style={styles.empMetaText}>
                    IN: {formatTime(rec?.clockInAt ?? null)}
                    {rec?.clockOutAt ? ` · OUT: ${formatTime(rec.clockOutAt)}` : ''}
                  </Text>
                  <Text style={styles.empMetaCoords}>
                    {rec?.lastLat !== null && rec?.lastLon !== null
                      ? `${rec.lastLat.toFixed(5)}, ${rec.lastLon.toFixed(5)}`
                      : 'No GPS check yet'}
                  </Text>
                </View>

                {!isMe && (
                  <Pressable
                    style={styles.quickSignInLink}
                    onPress={() => onSignInNameChange(emp.name)}
                  >
                    <Text style={styles.quickSignInText}>Sign in as {emp.name}</Text>
                  </Pressable>
                )}
              </View>
            );
          })}
        </View>
      </View>

      {/* Activity Log */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>CLOCK-IN ACTIVITY LOG ({logs.length})</Text>
        {logs.length === 0 ? (
          <Text style={[styles.helpText, { marginTop: 8 }]}>
            No clock-in events recorded yet. Sign in with an employee name and enter the GPS
            perimeter to clock in automatically.
          </Text>
        ) : (
          <View style={styles.logList}>
            {logs.slice(0, 20).map((entry) => (
              <View key={entry.id} style={styles.logRow}>
                <View style={styles.logHeader}>
                  <Text style={styles.logName}>{entry.employeeName}</Text>
                  <Text style={styles.logTime}>{formatTime(entry.timestamp)}</Text>
                </View>
                <Text style={styles.logNote}>{entry.note}</Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: stitch.colors.background,
  },
  content: {
    padding: 14,
    paddingBottom: 40,
    gap: 14,
  },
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
    gap: 8,
    marginBottom: 10,
  },
  cardTitle: {
    color: stitch.colors.primaryContainer,
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 0.7,
    flexShrink: 1,
  },
  subHint: {
    color: stitch.colors.outline,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  countBadge: {
    color: stitch.colors.secondary,
    fontSize: 11,
    fontWeight: '800',
    fontFamily: 'monospace',
  },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: stitch.radius.full,
  },
  statusPillText: {
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  pillSuccess: {
    backgroundColor: stitch.colors.successContainer,
    borderWidth: 1,
    borderColor: stitch.colors.success,
  },
  pillSuccessText: {
    color: stitch.colors.onSuccessContainer,
  },
  pillWarn: {
    backgroundColor: 'rgba(251, 191, 36, 0.16)',
    borderWidth: 1,
    borderColor: stitch.colors.warning,
  },
  pillWarnText: {
    color: stitch.colors.warning,
  },
  pillNeutral: {
    backgroundColor: stitch.colors.surfaceHigh,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
  },
  pillNeutralText: {
    color: stitch.colors.onSurfaceVariant,
  },
  identityBox: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 12,
    marginBottom: 10,
  },
  identityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  metaLabel: {
    color: stitch.colors.outline,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  signedInName: {
    color: stitch.colors.onSurface,
    fontSize: 17,
    fontWeight: '900',
    marginTop: 2,
  },
  matchSub: {
    color: stitch.colors.secondary,
    fontSize: 11,
    marginTop: 3,
    lineHeight: 16,
  },
  switchNameBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: stitch.radius.default,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
  },
  switchNameBtnText: {
    color: stitch.colors.secondary,
    fontSize: 10,
    fontWeight: '800',
  },
  signInRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
  },
  input: {
    flex: 1,
    minHeight: 42,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: stitch.radius.default,
    paddingHorizontal: 12,
    color: stitch.colors.onSurface,
    fontSize: 13,
    fontWeight: '600',
  },
  applyBtn: {
    minHeight: 42,
    paddingHorizontal: 16,
    backgroundColor: stitch.colors.primaryContainer,
    borderRadius: stitch.radius.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: {
    color: stitch.colors.onPrimaryContainer,
    fontSize: 12,
    fontWeight: '900',
  },
  gpsGrid: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  gpsCell: {
    flex: 1,
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    padding: 9,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
  },
  monoVal: {
    fontSize: 12,
    fontWeight: '800',
    fontFamily: 'monospace',
    marginTop: 3,
  },
  coordsBar: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    marginBottom: 10,
  },
  coordsText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    fontFamily: 'monospace',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  recheckBtn: {
    flex: 1,
    minHeight: 42,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.secondary,
    borderRadius: stitch.radius.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recheckBtnText: {
    color: stitch.colors.secondary,
    fontSize: 12,
    fontWeight: '800',
  },
  clockOutBtn: {
    minHeight: 42,
    paddingHorizontal: 16,
    backgroundColor: stitch.colors.errorContainer,
    borderWidth: 1,
    borderColor: stitch.colors.error,
    borderRadius: stitch.radius.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clockOutBtnText: {
    color: stitch.colors.error,
    fontSize: 12,
    fontWeight: '900',
  },
  perimeterGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 8,
  },
  perimeterCell: {
    width: '48%',
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 8,
  },
  cornerLabel: {
    color: stitch.colors.outline,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  cornerCoords: {
    color: stitch.colors.secondary,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '700',
    marginTop: 2,
  },
  helpText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 12,
    lineHeight: 17,
  },
  rosterList: {
    gap: 10,
  },
  empCard: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 11,
    gap: 8,
  },
  empCardMe: {
    borderColor: stitch.colors.primaryContainer,
    borderWidth: 1.5,
  },
  empCardClockedIn: {
    borderColor: stitch.colors.success,
    backgroundColor: 'rgba(20, 83, 45, 0.18)',
  },
  empTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  avatarCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1.5,
    borderColor: stitch.colors.outlineVariant,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarMe: {
    borderColor: stitch.colors.primaryContainer,
  },
  avatarClockedIn: {
    borderColor: stitch.colors.success,
    backgroundColor: stitch.colors.successContainer,
  },
  avatarText: {
    color: stitch.colors.onSurface,
    fontSize: 13,
    fontWeight: '900',
  },
  empNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  empName: {
    color: stitch.colors.onSurface,
    fontSize: 14,
    fontWeight: '800',
  },
  youBadge: {
    backgroundColor: stitch.colors.primaryContainer,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  youBadgeText: {
    color: stitch.colors.onPrimaryContainer,
    fontSize: 9,
    fontWeight: '900',
  },
  empRole: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    marginTop: 1,
  },
  empStatusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: stitch.radius.full,
  },
  empStatusText: {
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  empMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.06)',
    paddingTop: 6,
  },
  empMetaText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 10,
    fontFamily: 'monospace',
  },
  empMetaCoords: {
    color: stitch.colors.outline,
    fontSize: 10,
    fontFamily: 'monospace',
  },
  quickSignInLink: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  quickSignInText: {
    color: stitch.colors.secondary,
    fontSize: 11,
    fontWeight: '700',
  },
  logList: {
    marginTop: 8,
    gap: 8,
  },
  logRow: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: stitch.radius.default,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 9,
  },
  logHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  logName: {
    color: stitch.colors.onSurface,
    fontSize: 12,
    fontWeight: '800',
  },
  logTime: {
    color: stitch.colors.secondary,
    fontSize: 10,
    fontFamily: 'monospace',
  },
  logNote: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    marginTop: 3,
  },
});
