import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  buildPatientRoomUrl,
  buildVisitorDoorUrl,
  DEFAULT_RELAY_CONFIG,
  dispatchRelayHardwareTrigger,
  fetchHospitalStateFromSupabase,
  formatVerificationCode,
  generateDefaultHospitalRooms,
  generateRandomRoomCode,
  HOSPITAL_FLOORS,
  type HospitalAccessEvent,
  type HospitalRoom,
  type InitialHospitalLink,
  loadHospitalStateLocal,
  mapSupabaseEventRow,
  mapSupabaseRoomRow,
  normalizeRoomNumber,
  normalizeVerificationCode,
  type RelayHardwareConfig,
  saveHospitalEventsLocal,
  saveHospitalRoomsLocal,
  saveRelayConfigLocal,
  syncEventToSupabase,
  syncRoomToSupabase,
  validateSixDigitPasscode,
  verifyRoomPlacard,
} from '../lib/hospitalAccess';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { stitch } from '../theme/stitchTokens';
import { buildQrSvgString, QrCodeMatrix } from './QrCodeMatrix';

type HospitalSubView = 'monitor' | 'patient' | 'visitor';
type FloorFilter = 'all' | 1 | 2 | 3 | 4;
type OccupancyFilter = 'all' | 'occupied' | 'vacant';

interface HospitalAccessAppProps {
  initialLink: InitialHospitalLink;
  standaloneMode: boolean;
  onExitStandalone?: () => void;
}

interface RelayPulseState {
  active: boolean;
  remainingMs: number;
  totalMs: number;
  roomNumber: string;
  actorLabel: string;
  webhookNote: string;
}

function formatShortTime(iso: string | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

function copyTextWeb(text: string): boolean {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
    navigator.clipboard.writeText(text).catch(() => {});
    return true;
  }
  return false;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function openPrintableHtml(title: string, bodyHtml: string) {
  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    Alert.alert('Print Available on Web', 'Open the web app on desktop/mobile browser to print QR placards.');
    return;
  }
  const win = window.open('', '_blank', 'width=960,height=780');
  if (!win) {
    Alert.alert('Popup Blocked', 'Allow popups for this site to open the printable QR placard sheet.');
    return;
  }
  win.document.open();
  win.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(title)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #F8FAFC; color: #0F172A; padding: 24px; }
  .toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; padding-bottom: 12px; border-bottom: 1px solid #CBD5E1; }
  .btn { background: #0F172A; color: #FACC15; border: none; padding: 10px 18px; border-radius: 8px; font-weight: 800; cursor: pointer; font-size: 14px; }
  .single-wrap { display: flex; justify-content: center; }
  .placard { background: #FFFFFF; border: 2px solid #0F172A; border-radius: 16px; padding: 24px; max-width: 460px; width: 100%; text-align: center; box-shadow: 0 4px 16px rgba(15,23,42,0.08); }
  .brand { font-size: 11px; font-weight: 800; letter-spacing: 1.4px; text-transform: uppercase; color: #475569; margin-bottom: 6px; }
  .room-big { font-size: 42px; font-weight: 900; letter-spacing: 1px; color: #0F172A; margin-bottom: 4px; }
  .sub { font-size: 14px; color: #334155; margin-bottom: 18px; }
  .qr-box { display: inline-block; padding: 12px; border: 2px solid #E2E8F0; border-radius: 14px; background: #FFFFFF; margin-bottom: 14px; }
  .code-pill { display: inline-block; background: #FEF9C3; border: 2px solid #CA8A04; color: #713F12; font-family: monospace; font-size: 22px; font-weight: 900; letter-spacing: 3px; padding: 8px 18px; border-radius: 10px; margin-bottom: 14px; }
  .steps { text-align: left; background: #F1F5F9; border-radius: 10px; padding: 12px 16px; font-size: 13px; line-height: 1.55; color: #1E293B; margin-bottom: 12px; }
  .url { font-family: monospace; font-size: 10px; color: #64748B; word-break: break-all; }
  .sheet-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  .mini-card { background: #FFFFFF; border: 1.5px solid #0F172A; border-radius: 12px; padding: 12px; text-align: center; break-inside: avoid; page-break-inside: avoid; }
  .mini-room { font-size: 22px; font-weight: 900; color: #0F172A; }
  .mini-floor { font-size: 10px; font-weight: 700; color: #475569; text-transform: uppercase; margin-bottom: 6px; }
  .mini-code { display: inline-block; font-family: monospace; font-size: 13px; font-weight: 900; background: #FEF9C3; border: 1px solid #CA8A04; color: #713F12; padding: 3px 8px; border-radius: 6px; margin-top: 6px; letter-spacing: 1.5px; }
  .mini-hint { font-size: 10px; color: #475569; margin-top: 5px; }
  @media print {
    body { background: #FFFFFF; padding: 0; }
    .toolbar { display: none !important; }
    .placard { box-shadow: none; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <div><strong>${escapeHtml(title)}</strong></div>
    <button class="btn" onclick="window.print()">Print Placards</button>
  </div>
  ${bodyHtml}
</body>
</html>`);
  win.document.close();
}

export const HospitalAccessApp: React.FC<HospitalAccessAppProps> = ({
  initialLink,
  standaloneMode,
  onExitStandalone,
}) => {
  const [subView, setSubView] = useState<HospitalSubView>(() => {
    if (initialLink.mode === 'patient') return 'patient';
    if (initialLink.mode === 'visitor') return 'visitor';
    return 'monitor';
  });

  const [rooms, setRooms] = useState<HospitalRoom[]>(() => generateDefaultHospitalRooms());
  const [events, setEvents] = useState<HospitalAccessEvent[]>([]);
  const [relayConfig, setRelayConfig] = useState<RelayHardwareConfig>(DEFAULT_RELAY_CONFIG);
  const [cloudSynced, setCloudSynced] = useState(false);

  // Live 5V Dry Contact Relay Pulse State
  const [relayPulse, setRelayPulse] = useState<RelayPulseState>({
    active: false,
    remainingMs: 0,
    totalMs: 3000,
    roomNumber: '',
    actorLabel: '',
    webhookNote: '',
  });
  const relayTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Master Monitor state
  const [floorFilter, setFloorFilter] = useState<FloorFilter>('all');
  const [occupancyFilter, setOccupancyFilter] = useState<OccupancyFilter>('all');
  const [roomSearch, setRoomSearch] = useState('');
  const [revealedRooms, setRevealedRooms] = useState<Record<string, boolean>>({});
  const [showHardwareSetup, setShowHardwareSetup] = useState(false);
  const [relayDraft, setRelayDraft] = useState<RelayHardwareConfig>(DEFAULT_RELAY_CONFIG);
  const [relaySavedToast, setRelaySavedToast] = useState<string | null>(null);

  // QR Placard Modal state
  const [placardModal, setPlacardModal] = useState<
    | { kind: 'room'; room: HospitalRoom }
    | { kind: 'visitor' }
    | null
  >(null);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  // Patient Check-In Front-End state
  const [patientRoomInput, setPatientRoomInput] = useState(initialLink.roomNumber || '');
  const [patientCodeInput, setPatientCodeInput] = useState(
    initialLink.verificationCode ? formatVerificationCode(initialLink.verificationCode) : ''
  );
  const [patientNameInput, setPatientNameInput] = useState('');
  const [patientPinInput, setPatientPinInput] = useState('');
  const [patientPinConfirm, setPatientPinConfirm] = useState('');
  const [patientFeedback, setPatientFeedback] = useState<{
    kind: 'error' | 'success';
    text: string;
    roomNumber?: string;
    passcode?: string;
  } | null>(null);

  // Visitor Waiting Room Door Unlock Front-End state
  const [visitorRoomInput, setVisitorRoomInput] = useState(initialLink.roomNumber || '');
  const [visitorNameInput, setVisitorNameInput] = useState('');
  const [visitorPinInput, setVisitorPinInput] = useState('');
  const [visitorFeedback, setVisitorFeedback] = useState<{
    kind: 'error' | 'success';
    text: string;
    detail?: string;
  } | null>(null);
  const [visitorDoorId] = useState(initialLink.doorId || DEFAULT_RELAY_CONFIG.doorId);

  // Load local persistence + optional Supabase Realtime sync
  useEffect(() => {
    let active = true;
    (async () => {
      const local = await loadHospitalStateLocal();
      if (!active) return;
      setRooms(local.rooms);
      setEvents(local.events);
      setRelayConfig(local.relayConfig);
      setRelayDraft(local.relayConfig);

      const remote = await fetchHospitalStateFromSupabase();
      if (!active) return;
      if (remote.synced && remote.rooms) {
        setCloudSynced(true);
        setRooms(remote.rooms);
        saveHospitalRoomsLocal(remote.rooms);
        if (remote.events) {
          setEvents(remote.events);
          saveHospitalEventsLocal(remote.events);
        }
      }
    })();

    if (!isSupabaseConfigured || !supabase) {
      return () => {
        active = false;
      };
    }

    const ch = supabase
      .channel('hospital-access-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'hospital_rooms' },
        (payload) => {
          if (!payload.new || typeof payload.new !== 'object') return;
          const mapped = mapSupabaseRoomRow(payload.new as never);
          setRooms((prev) => {
            const next = prev.map((r) => (r.roomNumber === mapped.roomNumber ? mapped : r));
            saveHospitalRoomsLocal(next);
            return next;
          });
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'hospital_access_events' },
        (payload) => {
          if (!payload.new || typeof payload.new !== 'object') return;
          const mapped = mapSupabaseEventRow(payload.new as never);
          setEvents((prev) => {
            if (prev.some((e) => e.id === mapped.id)) return prev;
            const next = [mapped, ...prev].slice(0, 250);
            saveHospitalEventsLocal(next);
            return next;
          });
        }
      )
      .subscribe();

    return () => {
      active = false;
      supabase?.removeChannel(ch);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (relayTimerRef.current) clearInterval(relayTimerRef.current);
    };
  }, []);

  // Derived stats
  const occupiedRooms = useMemo(
    () =>
      rooms
        .filter((r) => r.occupied && r.passcode)
        .sort((a, b) => (b.checkedInAt || '').localeCompare(a.checkedInAt || '')),
    [rooms]
  );

  const totalUnlocks = useMemo(
    () => rooms.reduce((sum, r) => sum + (r.unlockCount || 0), 0),
    [rooms]
  );

  const filteredRooms = useMemo(() => {
    const q = roomSearch.trim().toLowerCase();
    return rooms.filter((r) => {
      if (floorFilter !== 'all' && r.floor !== floorFilter) return false;
      if (occupancyFilter === 'occupied' && !r.occupied) return false;
      if (occupancyFilter === 'vacant' && r.occupied) return false;
      if (q) {
        const hitNum = r.roomNumber.includes(q);
        const hitName = r.patientLabel.toLowerCase().includes(q);
        const hitCode = r.verificationCode.toLowerCase().includes(q.replace(/-/g, ''));
        if (!hitNum && !hitName && !hitCode) return false;
      }
      return true;
    });
  }, [rooms, floorFilter, occupancyFilter, roomSearch]);

  // Live check whether the Patient Front-End room + code pair is currently verified
  const patientVerification = useMemo(() => {
    if (!patientRoomInput.trim() || !patientCodeInput.trim()) return null;
    return verifyRoomPlacard(rooms, patientRoomInput, patientCodeInput);
  }, [rooms, patientRoomInput, patientCodeInput]);

  // Helper to append an access event locally + Supabase
  const appendEvent = (ev: Omit<HospitalAccessEvent, 'id' | 'timestamp'>) => {
    const full: HospitalAccessEvent = {
      ...ev,
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
    };
    setEvents((prev) => {
      const next = [full, ...prev].slice(0, 250);
      saveHospitalEventsLocal(next);
      return next;
    });
    syncEventToSupabase(full);
    return full;
  };

  // Energize 5V Dry Contact Relay (Software Pulse + Hardware Webhook + Supabase Queue)
  const energizeRelay = async (params: {
    roomNumber: string;
    actorLabel: string;
    reason: 'visitor_passcode' | 'staff_manual_test';
  }) => {
    const durationSec = Math.max(1, Math.min(10, Number(relayConfig.pulseDurationSec) || 3));
    const totalMs = durationSec * 1000;
    const endAt = Date.now() + totalMs;

    if (relayTimerRef.current) clearInterval(relayTimerRef.current);

    setRelayPulse({
      active: true,
      remainingMs: totalMs,
      totalMs,
      roomNumber: params.roomNumber,
      actorLabel: params.actorLabel,
      webhookNote: 'Dispatching 5V dry contact pulse...',
    });

    relayTimerRef.current = setInterval(() => {
      const left = endAt - Date.now();
      if (left <= 0) {
        if (relayTimerRef.current) {
          clearInterval(relayTimerRef.current);
          relayTimerRef.current = null;
        }
        setRelayPulse((prev) => ({ ...prev, active: false, remainingMs: 0 }));
      } else {
        setRelayPulse((prev) => ({ ...prev, active: true, remainingMs: left }));
      }
    }, 100);

    const dispatchResult = await dispatchRelayHardwareTrigger({
      config: relayConfig,
      roomNumber: params.roomNumber,
      actorLabel: params.actorLabel,
      reason: params.reason,
    });

    setRelayPulse((prev) => ({
      ...prev,
      webhookNote: dispatchResult.webhookResult,
    }));

    return dispatchResult;
  };

  // Patient Check-In & Custom 6-Digit Passcode Handler
  const handlePatientSubmit = () => {
    const check = verifyRoomPlacard(rooms, patientRoomInput, patientCodeInput);
    if (!check.valid || !check.room) {
      setPatientFeedback({ kind: 'error', text: check.error || 'Room verification failed.' });
      return;
    }

    const pinClean = patientPinInput.replace(/[^0-9]/g, '');
    const pinErr = validateSixDigitPasscode(pinClean);
    if (pinErr) {
      setPatientFeedback({ kind: 'error', text: pinErr });
      return;
    }

    if (patientPinConfirm.trim() && patientPinConfirm.replace(/[^0-9]/g, '') !== pinClean) {
      setPatientFeedback({
        kind: 'error',
        text: 'The two 6-digit passcodes do not match. Please re-enter.',
      });
      return;
    }

    const now = new Date().toISOString();
    const wasOccupied = check.room.occupied;
    const label = patientNameInput.trim() || check.room.patientLabel || `Patient · Rm ${check.room.roomNumber}`;

    const updatedRoom: HospitalRoom = {
      ...check.room,
      occupied: true,
      patientLabel: label,
      passcode: pinClean,
      checkedInAt: check.room.checkedInAt || now,
      updatedAt: now,
    };

    setRooms((prev) => {
      const next = prev.map((r) => (r.roomNumber === updatedRoom.roomNumber ? updatedRoom : r));
      saveHospitalRoomsLocal(next);
      return next;
    });
    syncRoomToSupabase(updatedRoom);

    appendEvent({
      type: wasOccupied ? 'passcode_updated' : 'check_in',
      roomNumber: updatedRoom.roomNumber,
      floor: updatedRoom.floor,
      actorLabel: label,
      doorId: relayConfig.doorId,
      detail: wasOccupied
        ? `Updated 6-digit door passcode for Room ${updatedRoom.roomNumber}`
        : `Patient verified Room ${updatedRoom.roomNumber} (Floor ${updatedRoom.floor}) via QR placard & activated 6-digit passcode`,
      relayTriggered: false,
    });

    setPatientFeedback({
      kind: 'success',
      text: `Room ${updatedRoom.roomNumber} is active! Share your 6-digit passcode with your relative.`,
      roomNumber: updatedRoom.roomNumber,
      passcode: pinClean,
    });
    setPatientPinConfirm('');
  };

  const handleSuggestRandomPin = () => {
    const pin = String(Math.floor(100000 + Math.random() * 900000));
    setPatientPinInput(pin);
    setPatientPinConfirm(pin);
  };

  // Visitor / Relative Passcode Verification & 5V Relay Trigger
  const handleVisitorUnlock = async () => {
    const cleanRoom = normalizeRoomNumber(visitorRoomInput);
    const cleanPin = visitorPinInput.replace(/[^0-9]/g, '');

    if (!cleanRoom) {
      setVisitorFeedback({
        kind: 'error',
        text: 'Please enter the patient’s Room Number (e.g. 112, 212, 312, 412).',
      });
      return;
    }

    const room = rooms.find((r) => r.roomNumber === cleanRoom);
    if (!room) {
      setVisitorFeedback({
        kind: 'error',
        text: `Room ${cleanRoom} does not exist. Enter a room from 101–130, 201–230, 301–330, or 401–430.`,
      });
      return;
    }

    const pinErr = validateSixDigitPasscode(cleanPin);
    if (pinErr) {
      setVisitorFeedback({ kind: 'error', text: pinErr });
      return;
    }

    const visitorLabel = visitorNameInput.trim() || 'Waiting Room Visitor';

    if (!room.occupied || !room.passcode) {
      appendEvent({
        type: 'access_denied',
        roomNumber: room.roomNumber,
        floor: room.floor,
        actorLabel: visitorLabel,
        doorId: visitorDoorId,
        detail: `Denied — Room ${room.roomNumber} has no active patient passcode`,
        relayTriggered: false,
      });
      setVisitorFeedback({
        kind: 'error',
        text: `Room ${room.roomNumber} has not been checked in yet. Ask the patient to activate their 6-digit passcode first.`,
      });
      setVisitorPinInput('');
      return;
    }

    if (room.passcode !== cleanPin) {
      appendEvent({
        type: 'access_denied',
        roomNumber: room.roomNumber,
        floor: room.floor,
        actorLabel: visitorLabel,
        doorId: visitorDoorId,
        detail: `Incorrect 6-digit passcode entered at ${visitorDoorId} for Room ${room.roomNumber}`,
        relayTriggered: false,
      });
      setVisitorFeedback({
        kind: 'error',
        text: `Incorrect passcode for Room ${room.roomNumber}. Please confirm the 6-digit code with the patient.`,
      });
      setVisitorPinInput('');
      return;
    }

    // PASSCODE MATCH -> ENERGIZE 5V DRY CONTACT RELAY!
    const now = new Date().toISOString();
    const updatedRoom: HospitalRoom = {
      ...room,
      lastUnlockAt: now,
      unlockCount: (room.unlockCount || 0) + 1,
      updatedAt: now,
    };

    setRooms((prev) => {
      const next = prev.map((r) => (r.roomNumber === updatedRoom.roomNumber ? updatedRoom : r));
      saveHospitalRoomsLocal(next);
      return next;
    });
    syncRoomToSupabase(updatedRoom);

    const dispatchRes = await energizeRelay({
      roomNumber: room.roomNumber,
      actorLabel: visitorLabel,
      reason: 'visitor_passcode',
    });

    appendEvent({
      type: 'door_unlock',
      roomNumber: room.roomNumber,
      floor: room.floor,
      actorLabel: visitorLabel,
      doorId: visitorDoorId,
      detail: `APPROVED for Room ${room.roomNumber} (${room.patientLabel || 'Patient'}) · 5V Dry Contact Relay energized for ${relayConfig.pulseDurationSec}s (${dispatchRes.webhookResult})`,
      relayTriggered: true,
    });

    setVisitorFeedback({
      kind: 'success',
      text: `Door Unlocked for Room ${room.roomNumber}!`,
      detail: `5V dry contact relay energized for ${relayConfig.pulseDurationSec} seconds at ${relayConfig.doorName}. Please enter now.`,
    });
    setVisitorPinInput('');
  };

  const handleKeypadDigit = (digit: string) => {
    setVisitorFeedback(null);
    setVisitorPinInput((prev) => (prev.length < 6 ? prev + digit : prev));
  };

  const handleKeypadBackspace = () => {
    setVisitorPinInput((prev) => prev.slice(0, -1));
  };

  // Staff Master Monitor actions
  const handleDischargeRoom = (room: HospitalRoom, rotateCode: boolean) => {
    const now = new Date().toISOString();
    const nextCode = rotateCode ? generateRandomRoomCode() : room.verificationCode;
    const updated: HospitalRoom = {
      ...room,
      occupied: false,
      patientLabel: '',
      passcode: null,
      checkedInAt: null,
      verificationCode: nextCode,
      updatedAt: now,
    };
    setRooms((prev) => {
      const next = prev.map((r) => (r.roomNumber === updated.roomNumber ? updated : r));
      saveHospitalRoomsLocal(next);
      return next;
    });
    syncRoomToSupabase(updated);

    appendEvent({
      type: 'discharged',
      roomNumber: room.roomNumber,
      floor: room.floor,
      actorLabel: 'Staff Console',
      doorId: relayConfig.doorId,
      detail: rotateCode
        ? `Discharged Room ${room.roomNumber}, revoked passcode, and rotated QR code to ${formatVerificationCode(nextCode)}`
        : `Discharged Room ${room.roomNumber} and cleared active 6-digit passcode`,
      relayTriggered: false,
    });
  };

  const handleRotateRoomCode = (room: HospitalRoom) => {
    const nextCode = generateRandomRoomCode();
    const updated: HospitalRoom = {
      ...room,
      verificationCode: nextCode,
      updatedAt: new Date().toISOString(),
    };
    setRooms((prev) => {
      const next = prev.map((r) => (r.roomNumber === updated.roomNumber ? updated : r));
      saveHospitalRoomsLocal(next);
      return next;
    });
    syncRoomToSupabase(updated);
    appendEvent({
      type: 'code_rotated',
      roomNumber: room.roomNumber,
      floor: room.floor,
      actorLabel: 'Staff Console',
      doorId: relayConfig.doorId,
      detail: `Rotated Room ${room.roomNumber} QR verification code to ${formatVerificationCode(nextCode)}`,
      relayTriggered: false,
    });
  };

  const handleManualRelayTest = async () => {
    const res = await energizeRelay({
      roomNumber: 'TEST',
      actorLabel: 'Staff Console',
      reason: 'staff_manual_test',
    });
    appendEvent({
      type: 'manual_relay',
      roomNumber: 'TEST',
      floor: 1,
      actorLabel: 'Staff Console',
      doorId: relayConfig.doorId,
      detail: `Manual 5V Dry Contact Relay test pulse (${relayConfig.pulseDurationSec}s) · ${res.webhookResult}`,
      relayTriggered: true,
    });
  };

  const handleSaveRelayConfig = () => {
    const sanitized: RelayHardwareConfig = {
      ...relayDraft,
      doorName: relayDraft.doorName.trim() || DEFAULT_RELAY_CONFIG.doorName,
      doorId: relayDraft.doorId.trim() || DEFAULT_RELAY_CONFIG.doorId,
      pulseDurationSec: Math.max(1, Math.min(10, Number(relayDraft.pulseDurationSec) || 3)),
      relayPin: relayDraft.relayPin.trim() || DEFAULT_RELAY_CONFIG.relayPin,
      webhookUrl: relayDraft.webhookUrl.trim(),
      authHeader: relayDraft.authHeader.trim(),
    };
    setRelayConfig(sanitized);
    setRelayDraft(sanitized);
    saveRelayConfigLocal(sanitized);
    setRelaySavedToast('5V relay settings saved.');
    setTimeout(() => setRelaySavedToast(null), 3000);
  };

  const handlePrintSinglePlacard = (target: { kind: 'room'; room: HospitalRoom } | { kind: 'visitor' }) => {
    if (target.kind === 'room') {
      const r = target.room;
      const url = buildPatientRoomUrl(r.roomNumber, r.verificationCode);
      const svg = buildQrSvgString(url, 230);
      openPrintableHtml(
        `Hospital Room ${r.roomNumber} — Patient Check-In QR Placard`,
        `<div class="single-wrap">
          <div class="placard">
            <div class="brand">Gino Zappia Security Solutions · Patient Room Access</div>
            <div class="room-big">ROOM ${escapeHtml(r.roomNumber)}</div>
            <div class="sub">Floor ${r.floor} · Patient Visitor Door Passcode Setup</div>
            <div class="qr-box">${svg}</div>
            <div style="font-size:11px;font-weight:700;color:#475569;text-transform:uppercase;margin-bottom:4px;">Room Verification Code</div>
            <div class="code-pill">${escapeHtml(formatVerificationCode(r.verificationCode))}</div>
            <div class="steps">
              <strong>Patient Instructions:</strong><br/>
              1. Scan this QR code with your phone camera.<br/>
              2. Confirm Room <strong>${escapeHtml(r.roomNumber)}</strong> is verified.<br/>
              3. Create your private <strong>6-digit passcode</strong> and share it with visiting relatives.
            </div>
            <div class="url">${escapeHtml(url)}</div>
          </div>
        </div>`
      );
    } else {
      const url = buildVisitorDoorUrl(relayConfig.doorId);
      const svg = buildQrSvgString(url, 230);
      openPrintableHtml(
        `${relayConfig.doorName} — Visitor Door Access QR Placard`,
        `<div class="single-wrap">
          <div class="placard">
            <div class="brand">Gino Zappia Security Solutions · Waiting Room Door Access</div>
            <div class="room-big">VISITOR ENTRY</div>
            <div class="sub">${escapeHtml(relayConfig.doorName)} (${escapeHtml(relayConfig.doorId)})</div>
            <div class="qr-box">${svg}</div>
            <div class="steps">
              <strong>Relative / Visitor Instructions:</strong><br/>
              1. Scan this QR code with your phone camera.<br/>
              2. Enter the patient’s <strong>Room Number</strong> (e.g. 112, 212, 312, 412).<br/>
              3. Enter the <strong>6-digit passcode</strong> given to you by the patient to unlock the door.
            </div>
            <div class="url">${escapeHtml(url)}</div>
          </div>
        </div>`
      );
    }
  };

  const handlePrintFloorSheet = (floor: number) => {
    const floorRooms = rooms.filter((r) => r.floor === floor);
    const cardsHtml = floorRooms
      .map((r) => {
        const url = buildPatientRoomUrl(r.roomNumber, r.verificationCode);
        const svg = buildQrSvgString(url, 136, 2);
        return `<div class="mini-card">
          <div class="mini-room">ROOM ${escapeHtml(r.roomNumber)}</div>
          <div class="mini-floor">Floor ${r.floor} · Patient Check-In</div>
          <div style="display:inline-block;padding:4px;border:1px solid #CBD5E1;border-radius:8px;background:#fff;">${svg}</div>
          <div><span class="mini-code">${escapeHtml(formatVerificationCode(r.verificationCode))}</span></div>
          <div class="mini-hint">Scan QR to set 6-digit visitor door PIN</div>
        </div>`;
      })
      .join('');
    openPrintableHtml(
      `Floor ${floor} — 30 Room QR Placards (Rooms ${floor}01–${floor}30)`,
      `<div class="sheet-grid">${cardsHtml}</div>`
    );
  };

  const handleCopyUrl = (url: string, label: string) => {
    if (copyTextWeb(url)) {
      setCopiedNotice(`${label} link copied!`);
      setTimeout(() => setCopiedNotice(null), 2500);
    } else {
      Alert.alert(label, url);
    }
  };

  // ============================================================================
  // Render Helpers
  // ============================================================================

  const renderRelayBanner = (compact = false) => {
    const secs = (relayPulse.remainingMs / 1000).toFixed(1);
    const progressPct =
      relayPulse.active && relayPulse.totalMs > 0
        ? Math.max(0, Math.min(100, (relayPulse.remainingMs / relayPulse.totalMs) * 100))
        : 0;

    return (
      <View
        style={[
          styles.relayBanner,
          relayPulse.active ? styles.relayBannerActive : styles.relayBannerIdle,
          compact && styles.relayBannerCompact,
        ]}
      >
        <View style={styles.relayTopRow}>
          <View style={styles.relayStatusRow}>
            <View
              style={[
                styles.relayDot,
                {
                  backgroundColor: relayPulse.active
                    ? stitch.colors.success
                    : stitch.colors.outline,
                },
              ]}
            />
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.relayTitle,
                  relayPulse.active && { color: stitch.colors.onSuccessContainer },
                ]}
              >
                {relayPulse.active
                  ? `⚡ 5V DRY CONTACT ENERGIZED (CLOSED) · ${secs}s`
                  : `5V DRY CONTACT RELAY · IDLE (0V OPEN)`}
              </Text>
              <Text style={styles.relaySub}>
                {relayPulse.active
                  ? `Door unlocked for Room ${relayPulse.roomNumber} (${relayPulse.actorLabel}) · ${relayPulse.webhookNote}`
                  : `${relayConfig.doorName} · ${relayConfig.relayPin} · ${relayConfig.pulseDurationSec}s pulse`}
              </Text>
            </View>
          </View>
          {!compact && (
            <Pressable style={styles.relayTestBtn} onPress={handleManualRelayTest}>
              <Text style={styles.relayTestBtnText}>⚡ TEST 5V</Text>
            </Pressable>
          )}
        </View>
        {relayPulse.active && (
          <View style={styles.relayProgressTrack}>
            <View style={[styles.relayProgressFill, { width: `${progressPct}%` }]} />
          </View>
        )}
      </View>
    );
  };

  // ----------------------------------------------------------------------------
  // SIMPLE PATIENT CHECK-IN FRONT END
  // ----------------------------------------------------------------------------
  const renderPatientFrontEnd = () => {
    const isVerified = Boolean(patientVerification?.valid);
    const hasError = Boolean(patientVerification && !patientVerification.valid);

    return (
      <ScrollView style={styles.portalScroll} contentContainerStyle={styles.portalContent}>
        <View style={styles.portalCard}>
          <View style={styles.portalBadgeRow}>
            <Text style={styles.portalBadge}>HOSPITAL PATIENT PORTAL</Text>
            {isVerified && <Text style={styles.verifiedChip}>✓ ROOM VERIFIED</Text>}
          </View>

          <Text style={styles.portalHeading}>Set Your Visitor Door Passcode</Text>
          <Text style={styles.portalSub}>
            Verify the hospital room you are staying in, then create a custom 6-digit passcode to
            share with your visiting relatives.
          </Text>

          {/* STEP 1: ROOM NUMBER */}
          <Text style={styles.stepLabel}>1. YOUR HOSPITAL ROOM NUMBER</Text>
          <TextInput
            style={styles.portalInput}
            value={patientRoomInput}
            onChangeText={(txt) => {
              setPatientRoomInput(txt.replace(/[^0-9]/g, '').slice(0, 3));
              setPatientFeedback(null);
            }}
            placeholder="e.g. 112, 212, 312, or 412"
            placeholderTextColor={stitch.colors.outline}
            keyboardType="number-pad"
            maxLength={3}
          />
          <Text style={styles.fieldHint}>4 Floors · Rooms 101–130, 201–230, 301–330, 401–430</Text>

          {/* STEP 2: ROOM QR / PLACARD VERIFICATION CODE */}
          <Text style={styles.stepLabel}>2. ROOM VERIFICATION CODE (FROM ROOM QR PLACARD)</Text>
          <TextInput
            style={[
              styles.portalInput,
              styles.monoInput,
              isVerified && styles.inputValid,
              hasError && styles.inputError,
            ]}
            value={patientCodeInput}
            onChangeText={(txt) => {
              setPatientCodeInput(txt.toUpperCase());
              setPatientFeedback(null);
            }}
            placeholder="Scanned automatically via QR — or enter code e.g. K7M-4Q2"
            placeholderTextColor={stitch.colors.outline}
            autoCapitalize="characters"
            autoCorrect={false}
          />
          {isVerified && (
            <Text style={styles.validMsg}>
              ✓ Confirmed: Code matches Room {patientVerification?.room?.roomNumber} (Floor{' '}
              {patientVerification?.room?.floor}).
            </Text>
          )}
          {hasError && (
            <Text style={styles.errorMsg}>{patientVerification?.error}</Text>
          )}

          {/* OPTIONAL PATIENT NAME */}
          <Text style={styles.stepLabel}>YOUR NAME OR INITIALS (OPTIONAL · FOR STAFF MONITOR)</Text>
          <TextInput
            style={styles.portalInput}
            value={patientNameInput}
            onChangeText={setPatientNameInput}
            placeholder="e.g. John D. (leave blank for anonymous)"
            placeholderTextColor={stitch.colors.outline}
          />

          {/* STEP 3: CUSTOM 6-DIGIT PASSCODE */}
          <View style={styles.stepHeaderRow}>
            <Text style={styles.stepLabel}>3. CREATE YOUR 6-DIGIT VISITOR PASSCODE</Text>
            <Pressable style={styles.suggestBtn} onPress={handleSuggestRandomPin}>
              <Text style={styles.suggestBtnText}>Random 6-Digit</Text>
            </Pressable>
          </View>
          <TextInput
            style={[styles.portalInput, styles.pinBigInput]}
            value={patientPinInput}
            onChangeText={(txt) => {
              setPatientPinInput(txt.replace(/[^0-9]/g, '').slice(0, 6));
              setPatientFeedback(null);
            }}
            placeholder="000000"
            placeholderTextColor={stitch.colors.outline}
            keyboardType="number-pad"
            maxLength={6}
          />

          <Text style={styles.stepLabel}>CONFIRM 6-DIGIT PASSCODE (OPTIONAL)</Text>
          <TextInput
            style={[styles.portalInput, styles.pinBigInput]}
            value={patientPinConfirm}
            onChangeText={(txt) => {
              setPatientPinConfirm(txt.replace(/[^0-9]/g, '').slice(0, 6));
              setPatientFeedback(null);
            }}
            placeholder="Re-enter 6 digits"
            placeholderTextColor={stitch.colors.outline}
            keyboardType="number-pad"
            maxLength={6}
          />

          <Pressable style={styles.primaryBigBtn} onPress={handlePatientSubmit}>
            <Text style={styles.primaryBigBtnText}>ACTIVATE 6-DIGIT PASSCODE</Text>
          </Pressable>

          {patientFeedback && (
            <View
              style={[
                styles.feedbackBox,
                patientFeedback.kind === 'success' ? styles.feedbackSuccess : styles.feedbackError,
              ]}
            >
              <Text
                style={[
                  styles.feedbackTitle,
                  patientFeedback.kind === 'success'
                    ? { color: stitch.colors.success }
                    : { color: stitch.colors.error },
                ]}
              >
                {patientFeedback.kind === 'success' ? '✓ Passcode Active!' : 'Verification Required'}
              </Text>
              <Text style={styles.feedbackText}>{patientFeedback.text}</Text>
              {patientFeedback.kind === 'success' && patientFeedback.passcode && (
                <View style={styles.passcodeRevealCard}>
                  <Text style={styles.passcodeRevealLabel}>
                    SHARE WITH RELATIVE (ROOM {patientFeedback.roomNumber})
                  </Text>
                  <Text style={styles.passcodeRevealDigits}>
                    {patientFeedback.passcode.split('').join(' ')}
                  </Text>
                  <View style={styles.portalActionRow}>
                    <Pressable
                      style={styles.secondarySmallBtn}
                      onPress={() =>
                        handleCopyUrl(
                          `Room ${patientFeedback.roomNumber} Visitor Door Passcode: ${patientFeedback.passcode}`,
                          'Passcode message'
                        )
                      }
                    >
                      <Text style={styles.secondarySmallBtnText}>Copy Message</Text>
                    </Pressable>
                    {!standaloneMode && (
                      <Pressable
                        style={styles.secondarySmallBtn}
                        onPress={() => {
                          setVisitorRoomInput(patientFeedback.roomNumber || '');
                          setVisitorPinInput('');
                          setVisitorFeedback(null);
                          setSubView('visitor');
                        }}
                      >
                        <Text style={styles.secondarySmallBtnText}>Test at Waiting Room Door →</Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              )}
            </View>
          )}

          {standaloneMode && onExitStandalone && (
            <Pressable style={styles.staffBackLink} onPress={onExitStandalone}>
              <Text style={styles.staffBackLinkText}>Hospital Staff Master Console</Text>
            </Pressable>
          )}
        </View>
      </ScrollView>
    );
  };

  // ----------------------------------------------------------------------------
  // SIMPLE WAITING ROOM VISITOR / RELATIVE DOOR UNLOCK FRONT END
  // ----------------------------------------------------------------------------
  const renderVisitorFrontEnd = () => {
    const digits = [0, 1, 2, 3, 4, 5].map((i) => visitorPinInput[i] || '');

    return (
      <ScrollView style={styles.portalScroll} contentContainerStyle={styles.portalContent}>
        <View style={styles.portalCard}>
          <View style={styles.portalBadgeRow}>
            <Text style={[styles.portalBadge, styles.visitorBadge]}>WAITING ROOM DOOR ACCESS</Text>
            <Text style={styles.doorTag}>{visitorDoorId}</Text>
          </View>

          <Text style={styles.portalHeading}>Unlock Hospital Door</Text>
          <Text style={styles.portalSub}>
            Enter the patient’s Room Number and the 6-digit passcode they gave you to trigger the
            door switch.
          </Text>

          {renderRelayBanner(true)}

          <Text style={styles.stepLabel}>1. PATIENT ROOM NUMBER</Text>
          <TextInput
            style={[styles.portalInput, styles.pinBigInput]}
            value={visitorRoomInput}
            onChangeText={(txt) => {
              setVisitorRoomInput(txt.replace(/[^0-9]/g, '').slice(0, 3));
              setVisitorFeedback(null);
            }}
            placeholder="e.g. 112, 212, 312, 412"
            placeholderTextColor={stitch.colors.outline}
            keyboardType="number-pad"
            maxLength={3}
          />

          <Text style={styles.stepLabel}>YOUR NAME / RELATIONSHIP (OPTIONAL)</Text>
          <TextInput
            style={styles.portalInput}
            value={visitorNameInput}
            onChangeText={setVisitorNameInput}
            placeholder="e.g. Maria (Sister)"
            placeholderTextColor={stitch.colors.outline}
          />

          <Text style={styles.stepLabel}>2. ENTER 6-DIGIT PATIENT PASSCODE</Text>

          {/* Hidden/direct keyboard input + 6 large visual PIN boxes */}
          <View style={styles.pinBoxesRow}>
            {digits.map((d, idx) => (
              <View
                key={idx}
                style={[styles.pinBox, Boolean(d) && styles.pinBoxFilled]}
              >
                <Text style={styles.pinBoxText}>{d || '•'}</Text>
              </View>
            ))}
          </View>

          <TextInput
            style={styles.portalInput}
            value={visitorPinInput}
            onChangeText={(txt) => {
              setVisitorPinInput(txt.replace(/[^0-9]/g, '').slice(0, 6));
              setVisitorFeedback(null);
            }}
            placeholder="Type 6-digit passcode or tap keypad below"
            placeholderTextColor={stitch.colors.outline}
            keyboardType="number-pad"
            maxLength={6}
          />

          {/* Tactile 0-9 Numeric Keypad */}
          <View style={styles.keypadGrid}>
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', '⌫'].map((key) => (
              <Pressable
                key={key}
                style={[
                  styles.keypadKey,
                  (key === 'CLR' || key === '⌫') && styles.keypadKeyAlt,
                ]}
                onPress={() => {
                  if (key === 'CLR') {
                    setVisitorPinInput('');
                    setVisitorFeedback(null);
                  } else if (key === '⌫') {
                    handleKeypadBackspace();
                  } else {
                    handleKeypadDigit(key);
                  }
                }}
              >
                <Text
                  style={[
                    styles.keypadKeyText,
                    (key === 'CLR' || key === '⌫') && styles.keypadKeyAltText,
                  ]}
                >
                  {key}
                </Text>
              </Pressable>
            ))}
          </View>

          <Pressable
            style={[
              styles.primaryBigBtn,
              styles.unlockBtn,
              visitorPinInput.length !== 6 && styles.unlockBtnMuted,
            ]}
            onPress={handleVisitorUnlock}
          >
            <Text style={styles.primaryBigBtnText}>🔓 UNLOCK DOOR (TRIGGER 5V SWITCH)</Text>
          </Pressable>

          {visitorFeedback && (
            <View
              style={[
                styles.feedbackBox,
                visitorFeedback.kind === 'success' ? styles.feedbackSuccess : styles.feedbackError,
              ]}
            >
              <Text
                style={[
                  styles.feedbackTitle,
                  visitorFeedback.kind === 'success'
                    ? { color: stitch.colors.success }
                    : { color: stitch.colors.error },
                ]}
              >
                {visitorFeedback.kind === 'success'
                  ? `✓ ${visitorFeedback.text}`
                  : 'Access Denied'}
              </Text>
              <Text style={styles.feedbackText}>
                {visitorFeedback.kind === 'success' ? visitorFeedback.detail : visitorFeedback.text}
              </Text>
            </View>
          )}

          {standaloneMode && onExitStandalone && (
            <Pressable style={styles.staffBackLink} onPress={onExitStandalone}>
              <Text style={styles.staffBackLinkText}>Hospital Staff Master Console</Text>
            </Pressable>
          )}
        </View>
      </ScrollView>
    );
  };

  // ----------------------------------------------------------------------------
  // STAFF MASTER MONITOR
  // ----------------------------------------------------------------------------
  const renderMasterMonitor = () => {
    const activeFloorToPrint = floorFilter === 'all' ? 1 : floorFilter;

    return (
      <ScrollView style={styles.flex1} contentContainerStyle={styles.monitorContent}>
        {/* 5V Dry Contact Relay Live Control Banner */}
        {renderRelayBanner(false)}

        {/* KPI Summary Row */}
        <View style={styles.kpiRow}>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>TOTAL ROOMS</Text>
            <Text style={styles.kpiValue}>120</Text>
            <Text style={styles.kpiHint}>4 Floors × 30</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>CHECKED-IN</Text>
            <Text style={[styles.kpiValue, { color: stitch.colors.success }]}>
              {occupiedRooms.length}
            </Text>
            <Text style={styles.kpiHint}>Active Passcodes</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>DOOR UNLOCKS</Text>
            <Text style={[styles.kpiValue, { color: stitch.colors.primaryContainer }]}>
              {totalUnlocks}
            </Text>
            <Text style={styles.kpiHint}>5V Relay Pulses</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>SYNC MODE</Text>
            <Text
              style={[
                styles.kpiValue,
                { fontSize: 13, color: cloudSynced ? stitch.colors.success : stitch.colors.secondary },
              ]}
            >
              {cloudSynced ? 'CLOUD LIVE' : 'LOCAL DEMO'}
            </Text>
            <Text style={styles.kpiHint}>{cloudSynced ? 'Supabase RT' : 'This Browser'}</Text>
          </View>
        </View>

        {/* Quick Portal & QR Placard Actions */}
        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>WAITING ROOM & FRONT-END PORTALS</Text>
          <Text style={styles.sectionSub}>
            Print custom QR codes for each hospital room (patient check-in) and for the Waiting
            Room door (visitor 6-digit unlock).
          </Text>
          <View style={styles.actionWrapRow}>
            <Pressable
              style={[styles.actionChipBtn, styles.actionChipGold]}
              onPress={() => setPlacardModal({ kind: 'visitor' })}
            >
              <Text style={styles.actionChipGoldText}>🚪 Waiting Room Door QR</Text>
            </Pressable>
            <Pressable
              style={styles.actionChipBtn}
              onPress={() => handleCopyUrl(buildVisitorDoorUrl(relayConfig.doorId), 'Waiting Room Door')}
            >
              <Text style={styles.actionChipText}>Copy Visitor Link</Text>
            </Pressable>
            <Pressable
              style={styles.actionChipBtn}
              onPress={() => setShowHardwareSetup((v) => !v)}
            >
              <Text style={styles.actionChipText}>
                {showHardwareSetup ? 'Hide 5V Relay Setup' : '⚙ 5V Relay Hardware Setup'}
              </Text>
            </Pressable>
          </View>
          {copiedNotice && <Text style={styles.validMsg}>✓ {copiedNotice}</Text>}
        </View>

        {/* Collapsible 5V Hardware Relay Configuration */}
        {showHardwareSetup && (
          <View style={styles.sectionCard}>
            <Text style={styles.sectionTitle}>5V DRY CONTACT RELAY HARDWARE CONFIG</Text>
            <Text style={styles.sectionSub}>
              When you wire up your 5V dry contact relay (ESP32, Raspberry Pi, or Shelly 1), enter
              its HTTP trigger URL below. Every valid visitor passcode will POST a JSON pulse
              command and log to Supabase `hospital_relay_commands`.
            </Text>

            <Text style={styles.miniFieldLabel}>DOOR NAME</Text>
            <TextInput
              style={styles.compactInput}
              value={relayDraft.doorName}
              onChangeText={(v) => setRelayDraft((d) => ({ ...d, doorName: v }))}
            />

            <View style={styles.twoColRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.miniFieldLabel}>DOOR ID</Text>
                <TextInput
                  style={styles.compactInput}
                  value={relayDraft.doorId}
                  onChangeText={(v) => setRelayDraft((d) => ({ ...d, doorId: v }))}
                />
              </View>
              <View style={{ width: 120 }}>
                <Text style={styles.miniFieldLabel}>PULSE (SEC)</Text>
                <TextInput
                  style={styles.compactInput}
                  value={String(relayDraft.pulseDurationSec)}
                  keyboardType="number-pad"
                  onChangeText={(v) =>
                    setRelayDraft((d) => ({
                      ...d,
                      pulseDurationSec: Math.max(1, Math.min(10, Number(v.replace(/[^0-9]/g, '')) || 3)),
                    }))
                  }
                />
              </View>
            </View>

            <Text style={styles.miniFieldLabel}>RELAY HARDWARE WEBHOOK URL (OPTIONAL)</Text>
            <TextInput
              style={styles.compactInput}
              value={relayDraft.webhookUrl}
              onChangeText={(v) => setRelayDraft((d) => ({ ...d, webhookUrl: v }))}
              placeholder="e.g. https://your-relay-bridge.example.com/relay/pulse"
              placeholderTextColor={stitch.colors.outline}
              autoCapitalize="none"
            />

            <Text style={styles.miniFieldLabel}>AUTH HEADER (OPTIONAL)</Text>
            <TextInput
              style={styles.compactInput}
              value={relayDraft.authHeader}
              onChangeText={(v) => setRelayDraft((d) => ({ ...d, authHeader: v }))}
              placeholder="Bearer <your-relay-secret>"
              placeholderTextColor={stitch.colors.outline}
              autoCapitalize="none"
            />

            <Pressable style={styles.saveSmallBtn} onPress={handleSaveRelayConfig}>
              <Text style={styles.saveSmallBtnText}>SAVE 5V RELAY CONFIG</Text>
            </Pressable>
            {relaySavedToast && <Text style={styles.validMsg}>✓ {relaySavedToast}</Text>}
          </View>
        )}

        {/* ACTIVE CHECKED-IN PATIENTS LIST */}
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>
              ACTIVE CHECKED-IN ROOMS ({occupiedRooms.length})
            </Text>
            <Pressable
              style={styles.smallGhostBtn}
              onPress={() => {
                setPatientRoomInput('112');
                const rm112 = rooms.find((r) => r.roomNumber === '112');
                setPatientCodeInput(rm112 ? formatVerificationCode(rm112.verificationCode) : '');
                setPatientFeedback(null);
                setSubView('patient');
              }}
            >
              <Text style={styles.smallGhostBtnText}>+ Demo Check-In (Rm 112)</Text>
            </Pressable>
          </View>

          {occupiedRooms.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>
                No patients checked in yet. Tap "+ Demo Check-In (Rm 112)" or open any room’s QR
                Placard to check in a patient and create a 6-digit passcode.
              </Text>
            </View>
          ) : (
            occupiedRooms.map((r) => {
              const revealed = Boolean(revealedRooms[r.roomNumber]);
              return (
                <View key={r.roomNumber} style={styles.occupiedRow}>
                  <View style={styles.occupiedTop}>
                    <View style={styles.occupiedTitleGroup}>
                      <View style={styles.roomBadgeActive}>
                        <Text style={styles.roomBadgeActiveText}>RM {r.roomNumber}</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.occupiedName}>
                          {r.patientLabel || `Patient · Room ${r.roomNumber}`}
                        </Text>
                        <Text style={styles.occupiedMeta}>
                          Floor {r.floor} · Checked in {formatShortTime(r.checkedInAt)} · Unlocks:{' '}
                          {r.unlockCount}
                        </Text>
                      </View>
                    </View>
                    <Pressable
                      style={styles.pinPill}
                      onPress={() =>
                        setRevealedRooms((prev) => ({
                          ...prev,
                          [r.roomNumber]: !prev[r.roomNumber],
                        }))
                      }
                    >
                      <Text style={styles.pinPillLabel}>PIN</Text>
                      <Text style={styles.pinPillValue}>
                        {revealed ? r.passcode : '••••••'}
                      </Text>
                    </Pressable>
                  </View>

                  <View style={styles.occupiedActions}>
                    <Pressable
                      style={styles.miniActionBtn}
                      onPress={() => setPlacardModal({ kind: 'room', room: r })}
                    >
                      <Text style={styles.miniActionText}>QR Placard</Text>
                    </Pressable>
                    <Pressable
                      style={styles.miniActionBtn}
                      onPress={() => {
                        setVisitorRoomInput(r.roomNumber);
                        setVisitorPinInput('');
                        setVisitorFeedback(null);
                        setSubView('visitor');
                      }}
                    >
                      <Text style={styles.miniActionText}>Test Door Unlock</Text>
                    </Pressable>
                    <Pressable
                      style={[styles.miniActionBtn, styles.miniDangerBtn]}
                      onPress={() => handleDischargeRoom(r, true)}
                    >
                      <Text style={styles.miniDangerText}>Discharge & Rotate QR</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })
          )}
        </View>

        {/* ALL 4 FLOORS / 120 ROOMS DIRECTORY + PRINTABLE QR CODES */}
        <View style={styles.sectionCard}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>
              HOSPITAL ROOM DIRECTORY ({filteredRooms.length} / 120)
            </Text>
            <Pressable
              style={[styles.smallGhostBtn, styles.printSheetBtn]}
              onPress={() => handlePrintFloorSheet(activeFloorToPrint)}
            >
              <Text style={styles.printSheetBtnText}>
                🖨 Print Floor {activeFloorToPrint} QR Sheet (30)
              </Text>
            </Pressable>
          </View>

          {/* Floor Filter Pills */}
          <View style={styles.filterPillRow}>
            {(['all', ...HOSPITAL_FLOORS] as FloorFilter[]).map((fl) => (
              <Pressable
                key={String(fl)}
                style={[styles.filterPill, floorFilter === fl && styles.filterPillActive]}
                onPress={() => setFloorFilter(fl)}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    floorFilter === fl && styles.filterPillTextActive,
                  ]}
                >
                  {fl === 'all' ? 'ALL (120)' : `FLOOR ${fl} (${fl}01–${fl}30)`}
                </Text>
              </Pressable>
            ))}
          </View>

          {/* Occupancy Filter + Search */}
          <View style={styles.searchBarRow}>
            <TextInput
              style={[styles.compactInput, { flex: 1, marginBottom: 0 }]}
              value={roomSearch}
              onChangeText={setRoomSearch}
              placeholder="Search room # (e.g. 112, 212, 312, 412) or code..."
              placeholderTextColor={stitch.colors.outline}
            />
            {(['all', 'occupied', 'vacant'] as OccupancyFilter[]).map((f) => (
              <Pressable
                key={f}
                style={[styles.occChip, occupancyFilter === f && styles.occChipActive]}
                onPress={() => setOccupancyFilter(f)}
              >
                <Text
                  style={[
                    styles.occChipText,
                    occupancyFilter === f && styles.occChipTextActive,
                  ]}
                >
                  {f === 'all' ? 'All' : f === 'occupied' ? 'In' : 'Open'}
                </Text>
              </Pressable>
            ))}
          </View>

          {/* Room Grid */}
          <View style={styles.roomGrid}>
            {filteredRooms.map((r) => (
              <View
                key={r.roomNumber}
                style={[styles.roomCard, r.occupied && styles.roomCardOccupied]}
              >
                <View style={styles.roomCardTop}>
                  <Text style={styles.roomCardNum}>RM {r.roomNumber}</Text>
                  <View
                    style={[
                      styles.roomStatusDot,
                      {
                        backgroundColor: r.occupied
                          ? stitch.colors.success
                          : stitch.colors.outlineVariant,
                      },
                    ]}
                  />
                </View>
                <Text style={styles.roomCardCode}>
                  {formatVerificationCode(r.verificationCode)}
                </Text>
                <Text style={styles.roomCardStatus} numberOfLines={1}>
                  {r.occupied ? r.patientLabel || 'Checked In' : `Floor ${r.floor} · Vacant`}
                </Text>
                <View style={styles.roomCardBtns}>
                  <Pressable
                    style={styles.roomCardBtn}
                    onPress={() => setPlacardModal({ kind: 'room', room: r })}
                  >
                    <Text style={styles.roomCardBtnText}>QR</Text>
                  </Pressable>
                  <Pressable
                    style={styles.roomCardBtn}
                    onPress={() => {
                      setPatientRoomInput(r.roomNumber);
                      setPatientCodeInput(formatVerificationCode(r.verificationCode));
                      setPatientNameInput(r.patientLabel || '');
                      setPatientPinInput(r.passcode || '');
                      setPatientPinConfirm('');
                      setPatientFeedback(null);
                      setSubView('patient');
                    }}
                  >
                    <Text style={styles.roomCardBtnText}>Check-In</Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </View>
        </View>

        {/* LIVE ACCESS & RELAY AUDIT LOG */}
        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>CHECK-IN & 5V DOOR ACCESS LOG ({events.length})</Text>
          {events.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>
                Activity log is empty. Patient check-ins, passcode updates, denied attempts, and 5V
                door unlocks will appear here in real time.
              </Text>
            </View>
          ) : (
            events.slice(0, 40).map((ev) => (
              <View key={ev.id} style={styles.logRow}>
                <View style={styles.logTopRow}>
                  <Text
                    style={[
                      styles.logTypePill,
                      ev.type === 'door_unlock' || ev.type === 'manual_relay'
                        ? styles.logTypeGreen
                        : ev.type === 'access_denied'
                          ? styles.logTypeRed
                          : ev.type === 'check_in' || ev.type === 'passcode_updated'
                            ? styles.logTypeGold
                            : styles.logTypeCyan,
                    ]}
                  >
                    {ev.type.replace('_', ' ').toUpperCase()}
                  </Text>
                  <Text style={styles.logRoom}>
                    {ev.roomNumber === 'TEST' ? 'RELAY TEST' : `ROOM ${ev.roomNumber}`}
                  </Text>
                  <Text style={styles.logTime}>{formatShortTime(ev.timestamp)}</Text>
                </View>
                <Text style={styles.logDetail}>{ev.detail}</Text>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    );
  };

  // ----------------------------------------------------------------------------
  // QR PLACARD MODAL (Single Room or Waiting Room Door)
  // ----------------------------------------------------------------------------
  const renderPlacardModal = () => {
    if (!placardModal) return null;
    const isRoom = placardModal.kind === 'room';
    const room = isRoom ? placardModal.room : null;
    const url = isRoom && room
      ? buildPatientRoomUrl(room.roomNumber, room.verificationCode)
      : buildVisitorDoorUrl(relayConfig.doorId);

    return (
      <Modal
        visible={Boolean(placardModal)}
        transparent
        animationType="fade"
        onRequestClose={() => setPlacardModal(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {isRoom && room
                  ? `Room ${room.roomNumber} · Printable QR Placard`
                  : `${relayConfig.doorName} · QR Placard`}
              </Text>
              <Pressable style={styles.modalCloseBtn} onPress={() => setPlacardModal(null)}>
                <Text style={styles.modalCloseText}>✕</Text>
              </Pressable>
            </View>

            <View style={styles.qrPreviewBox}>
              <QrCodeMatrix value={url} size={210} />
            </View>

            {isRoom && room && (
              <View style={styles.modalCodeRow}>
                <Text style={styles.modalCodeLabel}>ROOM VERIFICATION CODE</Text>
                <Text style={styles.modalCodeValue}>
                  {formatVerificationCode(room.verificationCode)}
                </Text>
              </View>
            )}

            <Text style={styles.modalUrlText} selectable>
              {url}
            </Text>

            <View style={styles.modalBtnRow}>
              <Pressable
                style={[styles.actionChipBtn, styles.actionChipGold]}
                onPress={() => handlePrintSinglePlacard(placardModal)}
              >
                <Text style={styles.actionChipGoldText}>🖨 Print Placard</Text>
              </Pressable>
              <Pressable
                style={styles.actionChipBtn}
                onPress={() =>
                  handleCopyUrl(
                    url,
                    isRoom && room ? `Room ${room.roomNumber} QR` : 'Waiting Room Door'
                  )
                }
              >
                <Text style={styles.actionChipText}>Copy URL</Text>
              </Pressable>
              {isRoom && room && (
                <Pressable
                  style={styles.actionChipBtn}
                  onPress={() => {
                    handleRotateRoomCode(room);
                    setPlacardModal(null);
                  }}
                >
                  <Text style={styles.actionChipText}>Rotate Code</Text>
                </Pressable>
              )}
            </View>
          </View>
        </View>
      </Modal>
    );
  };

  return (
    <View style={styles.container}>
      {/* Sub-view switcher shown in Master App mode (hidden in standalone QR kiosk links) */}
      {!standaloneMode && (
        <View style={styles.subTabBar}>
          <Pressable
            style={[styles.subTabBtn, subView === 'monitor' && styles.subTabBtnActive]}
            onPress={() => setSubView('monitor')}
          >
            <Text style={[styles.subTabText, subView === 'monitor' && styles.subTabTextActive]}>
              🏥 Master Monitor ({occupiedRooms.length})
            </Text>
          </Pressable>
          <Pressable
            style={[styles.subTabBtn, subView === 'patient' && styles.subTabBtnActive]}
            onPress={() => setSubView('patient')}
          >
            <Text style={[styles.subTabText, subView === 'patient' && styles.subTabTextActive]}>
              🛏 Patient Check-In
            </Text>
          </Pressable>
          <Pressable
            style={[styles.subTabBtn, subView === 'visitor' && styles.subTabBtnActive]}
            onPress={() => setSubView('visitor')}
          >
            <Text style={[styles.subTabText, subView === 'visitor' && styles.subTabTextActive]}>
              🚪 Visitor Door (5V)
            </Text>
          </Pressable>
        </View>
      )}

      {subView === 'monitor' && renderMasterMonitor()}
      {subView === 'patient' && renderPatientFrontEnd()}
      {subView === 'visitor' && renderVisitorFrontEnd()}

      {renderPlacardModal()}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: stitch.colors.background,
  },
  flex1: {
    flex: 1,
  },
  subTabBar: {
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: stitch.colors.surfaceLow,
    borderBottomWidth: 1,
    borderBottomColor: stitch.colors.outlineVariant,
  },
  subTabBtn: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: 10,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    alignItems: 'center',
  },
  subTabBtnActive: {
    backgroundColor: stitch.colors.primaryContainer,
    borderColor: stitch.colors.primaryContainer,
  },
  subTabText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  subTabTextActive: {
    color: stitch.colors.onPrimaryContainer,
  },

  // Relay Banner
  relayBanner: {
    borderRadius: 14,
    padding: 12,
    borderWidth: 1.5,
    marginBottom: 12,
  },
  relayBannerCompact: {
    marginBottom: 14,
  },
  relayBannerIdle: {
    backgroundColor: stitch.colors.surfaceLow,
    borderColor: stitch.colors.outlineVariant,
  },
  relayBannerActive: {
    backgroundColor: stitch.colors.successContainer,
    borderColor: stitch.colors.success,
  },
  relayTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  relayStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  relayDot: {
    width: 11,
    height: 11,
    borderRadius: 6,
  },
  relayTitle: {
    color: stitch.colors.onSurface,
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  relaySub: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    marginTop: 2,
  },
  relayTestBtn: {
    backgroundColor: stitch.colors.primaryContainer,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  relayTestBtnText: {
    color: stitch.colors.onPrimaryContainer,
    fontSize: 11,
    fontWeight: '900',
  },
  relayProgressTrack: {
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.2)',
    overflow: 'hidden',
    marginTop: 10,
  },
  relayProgressFill: {
    height: '100%',
    backgroundColor: stitch.colors.success,
  },

  // Master Monitor
  monitorContent: {
    padding: 14,
    paddingBottom: 40,
  },
  kpiRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  kpiCard: {
    flex: 1,
    minWidth: 130,
    backgroundColor: stitch.colors.surfaceLow,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 10,
  },
  kpiLabel: {
    color: stitch.colors.outline,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  kpiValue: {
    color: stitch.colors.onSurface,
    fontSize: 22,
    fontWeight: '900',
    marginTop: 3,
  },
  kpiHint: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 10,
    marginTop: 1,
  },

  sectionCard: {
    backgroundColor: stitch.colors.surfaceLow,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 14,
    marginBottom: 12,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  sectionTitle: {
    color: stitch.colors.primary,
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 0.7,
    marginBottom: 4,
  },
  sectionSub: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 10,
  },
  actionWrapRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  actionChipBtn: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  actionChipText: {
    color: stitch.colors.onSurface,
    fontSize: 12,
    fontWeight: '700',
  },
  actionChipGold: {
    backgroundColor: stitch.colors.primaryContainer,
    borderColor: stitch.colors.primaryContainer,
  },
  actionChipGoldText: {
    color: stitch.colors.onPrimaryContainer,
    fontSize: 12,
    fontWeight: '900',
  },
  smallGhostBtn: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  smallGhostBtnText: {
    color: stitch.colors.secondary,
    fontSize: 11,
    fontWeight: '800',
  },
  printSheetBtn: {
    borderColor: stitch.colors.primaryContainer,
  },
  printSheetBtnText: {
    color: stitch.colors.primaryContainer,
    fontSize: 11,
    fontWeight: '800',
  },

  miniFieldLabel: {
    color: stitch.colors.outline,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
    marginBottom: 4,
    marginTop: 6,
  },
  compactInput: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: 10,
    color: stitch.colors.onSurface,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    marginBottom: 6,
  },
  twoColRow: {
    flexDirection: 'row',
    gap: 10,
  },
  saveSmallBtn: {
    backgroundColor: stitch.colors.secondary,
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    marginTop: 8,
  },
  saveSmallBtnText: {
    color: stitch.colors.onSecondary,
    fontSize: 12,
    fontWeight: '900',
  },

  emptyBox: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
  },
  emptyText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 12,
    lineHeight: 18,
  },

  // Active Occupied Room Cards
  occupiedRow: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(74, 222, 128, 0.35)',
    padding: 12,
    marginBottom: 8,
  },
  occupiedTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  occupiedTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  roomBadgeActive: {
    backgroundColor: stitch.colors.successContainer,
    borderWidth: 1,
    borderColor: stitch.colors.success,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
  },
  roomBadgeActiveText: {
    color: stitch.colors.success,
    fontSize: 13,
    fontWeight: '900',
  },
  occupiedName: {
    color: stitch.colors.onSurface,
    fontSize: 14,
    fontWeight: '800',
  },
  occupiedMeta: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    marginTop: 2,
  },
  pinPill: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderWidth: 1,
    borderColor: stitch.colors.primaryContainer,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 5,
    alignItems: 'center',
  },
  pinPillLabel: {
    color: stitch.colors.outline,
    fontSize: 8,
    fontWeight: '800',
  },
  pinPillValue: {
    color: stitch.colors.primaryContainer,
    fontSize: 14,
    fontWeight: '900',
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
    letterSpacing: 1.5,
  },
  occupiedActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  miniActionBtn: {
    backgroundColor: stitch.colors.surfaceHigh,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  miniActionText: {
    color: stitch.colors.onSurface,
    fontSize: 11,
    fontWeight: '700',
  },
  miniDangerBtn: {
    backgroundColor: 'rgba(147, 0, 10, 0.45)',
    borderWidth: 1,
    borderColor: stitch.colors.error,
  },
  miniDangerText: {
    color: stitch.colors.error,
    fontSize: 11,
    fontWeight: '800',
  },

  // Directory Filters & 120-Room Grid
  filterPillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 10,
  },
  filterPill: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  filterPillActive: {
    backgroundColor: stitch.colors.primaryContainer,
    borderColor: stitch.colors.primaryContainer,
  },
  filterPillText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    fontWeight: '800',
  },
  filterPillTextActive: {
    color: stitch.colors.onPrimaryContainer,
  },
  searchBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 12,
  },
  occChip: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 9,
  },
  occChipActive: {
    backgroundColor: stitch.colors.secondary,
    borderColor: stitch.colors.secondary,
  },
  occChipText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    fontWeight: '800',
  },
  occChipTextActive: {
    color: stitch.colors.onSecondary,
  },
  roomGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  roomCard: {
    width: 146,
    flexGrow: 1,
    maxWidth: 210,
    backgroundColor: stitch.colors.surfaceLowest,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: 11,
    padding: 10,
  },
  roomCardOccupied: {
    borderColor: stitch.colors.success,
    backgroundColor: 'rgba(20, 83, 45, 0.24)',
  },
  roomCardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  roomCardNum: {
    color: stitch.colors.onSurface,
    fontSize: 14,
    fontWeight: '900',
  },
  roomStatusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  roomCardCode: {
    color: stitch.colors.primaryContainer,
    fontSize: 11,
    fontWeight: '800',
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
    marginTop: 3,
    letterSpacing: 1,
  },
  roomCardStatus: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 10,
    marginTop: 2,
    marginBottom: 8,
  },
  roomCardBtns: {
    flexDirection: 'row',
    gap: 6,
  },
  roomCardBtn: {
    flex: 1,
    backgroundColor: stitch.colors.surfaceContainer,
    borderRadius: 7,
    paddingVertical: 5,
    alignItems: 'center',
  },
  roomCardBtnText: {
    color: stitch.colors.secondary,
    fontSize: 10,
    fontWeight: '800',
  },

  // Audit Log
  logRow: {
    borderBottomWidth: 1,
    borderBottomColor: stitch.colors.outlineVariant,
    paddingVertical: 8,
  },
  logTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 3,
  },
  logTypePill: {
    fontSize: 9,
    fontWeight: '900',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    overflow: 'hidden',
  },
  logTypeGreen: {
    backgroundColor: stitch.colors.successContainer,
    color: stitch.colors.success,
  },
  logTypeRed: {
    backgroundColor: stitch.colors.errorContainer,
    color: stitch.colors.error,
  },
  logTypeGold: {
    backgroundColor: 'rgba(250, 204, 21, 0.2)',
    color: stitch.colors.primaryContainer,
  },
  logTypeCyan: {
    backgroundColor: 'rgba(123, 208, 255, 0.18)',
    color: stitch.colors.secondary,
  },
  logRoom: {
    color: stitch.colors.onSurface,
    fontSize: 11,
    fontWeight: '800',
    flex: 1,
  },
  logTime: {
    color: stitch.colors.outline,
    fontSize: 10,
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
  },
  logDetail: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 11,
    lineHeight: 16,
  },

  // Simple Patient & Visitor Front-End Portals
  portalScroll: {
    flex: 1,
    backgroundColor: stitch.colors.background,
  },
  portalContent: {
    padding: 16,
    paddingBottom: 48,
    alignItems: 'center',
  },
  portalCard: {
    width: '100%',
    maxWidth: 520,
    backgroundColor: stitch.colors.surfaceLow,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 20,
  },
  portalBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 8,
  },
  portalBadge: {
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
  visitorBadge: {
    backgroundColor: 'rgba(123, 208, 255, 0.16)',
    color: stitch.colors.secondary,
  },
  doorTag: {
    color: stitch.colors.outline,
    fontSize: 10,
    fontWeight: '800',
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
  },
  verifiedChip: {
    backgroundColor: stitch.colors.successContainer,
    color: stitch.colors.success,
    fontSize: 10,
    fontWeight: '900',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  portalHeading: {
    color: stitch.colors.onSurface,
    fontSize: 22,
    fontWeight: '900',
    marginBottom: 6,
  },
  portalSub: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 16,
  },
  stepHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
    marginBottom: 4,
  },
  stepLabel: {
    color: stitch.colors.primary,
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.7,
    marginTop: 10,
    marginBottom: 6,
  },
  suggestBtn: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
  },
  suggestBtnText: {
    color: stitch.colors.secondary,
    fontSize: 10,
    fontWeight: '800',
  },
  portalInput: {
    backgroundColor: stitch.colors.surfaceLowest,
    borderWidth: 1.5,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: 12,
    color: stitch.colors.onSurface,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    marginBottom: 6,
  },
  monoInput: {
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  pinBigInput: {
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: 6,
    textAlign: 'center',
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
  },
  inputValid: {
    borderColor: stitch.colors.success,
  },
  inputError: {
    borderColor: stitch.colors.error,
  },
  fieldHint: {
    color: stitch.colors.outline,
    fontSize: 11,
    marginBottom: 4,
  },
  validMsg: {
    color: stitch.colors.success,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 4,
    marginBottom: 6,
  },
  errorMsg: {
    color: stitch.colors.error,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 4,
    marginBottom: 6,
  },
  primaryBigBtn: {
    backgroundColor: stitch.colors.primaryContainer,
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 14,
  },
  unlockBtn: {
    backgroundColor: stitch.colors.success,
  },
  unlockBtnMuted: {
    opacity: 0.65,
  },
  primaryBigBtnText: {
    color: stitch.colors.onPrimaryContainer,
    fontSize: 14,
    fontWeight: '900',
    letterSpacing: 0.7,
  },

  feedbackBox: {
    borderRadius: 14,
    padding: 14,
    borderWidth: 1.5,
    marginTop: 14,
  },
  feedbackSuccess: {
    backgroundColor: 'rgba(20, 83, 45, 0.45)',
    borderColor: stitch.colors.success,
  },
  feedbackError: {
    backgroundColor: 'rgba(147, 0, 10, 0.35)',
    borderColor: stitch.colors.error,
  },
  feedbackTitle: {
    fontSize: 15,
    fontWeight: '900',
    marginBottom: 4,
  },
  feedbackText: {
    color: stitch.colors.onSurface,
    fontSize: 13,
    lineHeight: 19,
  },
  passcodeRevealCard: {
    marginTop: 12,
    backgroundColor: stitch.colors.surfaceLowest,
    borderRadius: 12,
    padding: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: stitch.colors.primaryContainer,
  },
  passcodeRevealLabel: {
    color: stitch.colors.outline,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  passcodeRevealDigits: {
    color: stitch.colors.primaryContainer,
    fontSize: 30,
    fontWeight: '900',
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
    letterSpacing: 4,
    marginVertical: 8,
  },
  portalActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'center',
  },
  secondarySmallBtn: {
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
  },
  secondarySmallBtnText: {
    color: stitch.colors.onSurface,
    fontSize: 12,
    fontWeight: '800',
  },

  // Visitor PIN boxes + Keypad
  pinBoxesRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
  },
  pinBox: {
    flex: 1,
    height: 54,
    borderRadius: 12,
    backgroundColor: stitch.colors.surfaceLowest,
    borderWidth: 1.5,
    borderColor: stitch.colors.outlineVariant,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinBoxFilled: {
    borderColor: stitch.colors.secondary,
    backgroundColor: 'rgba(123, 208, 255, 0.12)',
  },
  pinBoxText: {
    color: stitch.colors.onSurface,
    fontSize: 24,
    fontWeight: '900',
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
  },
  keypadGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
  },
  keypadKey: {
    width: '31.5%',
    flexGrow: 1,
    backgroundColor: stitch.colors.surfaceContainer,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  keypadKeyAlt: {
    backgroundColor: stitch.colors.surfaceHigh,
  },
  keypadKeyText: {
    color: stitch.colors.onSurface,
    fontSize: 20,
    fontWeight: '900',
  },
  keypadKeyAltText: {
    color: stitch.colors.primaryContainer,
    fontSize: 14,
  },

  staffBackLink: {
    marginTop: 18,
    alignItems: 'center',
    paddingVertical: 8,
  },
  staffBackLinkText: {
    color: stitch.colors.outline,
    fontSize: 11,
    textDecorationLine: 'underline',
  },

  // QR Modal
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.78)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: {
    width: '100%',
    maxWidth: 440,
    backgroundColor: stitch.colors.surfaceLow,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: stitch.colors.outlineVariant,
    padding: 18,
    alignItems: 'center',
  },
  modalHeader: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  modalTitle: {
    color: stitch.colors.onSurface,
    fontSize: 15,
    fontWeight: '900',
    flex: 1,
  },
  modalCloseBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: stitch.colors.surfaceContainer,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCloseText: {
    color: stitch.colors.onSurface,
    fontSize: 14,
    fontWeight: '800',
  },
  qrPreviewBox: {
    padding: 12,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    marginBottom: 12,
  },
  modalCodeRow: {
    alignItems: 'center',
    marginBottom: 10,
  },
  modalCodeLabel: {
    color: stitch.colors.outline,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  modalCodeValue: {
    color: stitch.colors.primaryContainer,
    fontSize: 22,
    fontWeight: '900',
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
    letterSpacing: 3,
    marginTop: 2,
  },
  modalUrlText: {
    color: stitch.colors.onSurfaceVariant,
    fontSize: 10,
    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
    textAlign: 'center',
    marginBottom: 14,
  },
  modalBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'center',
  },
});
