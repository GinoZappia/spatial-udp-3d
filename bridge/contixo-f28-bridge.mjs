#!/usr/bin/env node
/**
 * Contixo F28 Live GPS & Telemetry Bridge -> Spatial UDP 3D (Supabase Realtime)
 *
 * Connects to the Contixo F28 drone over its Wi-Fi AP (172.16.10.1:8888),
 * decodes live 0xA5..0x5A GPS/elevation telemetry frames, and broadcasts them
 * directly into the Spatial UDP 3D app's Supabase Realtime channel so the drone
 * appears live in 3D as its own "CONTIXO-F28" profile for every logged-in user.
 *
 * Usage:
 *   npm run bridge:drone
 *   node bridge/contixo-f28-bridge.mjs --host 172.16.10.1 --port 8888 --callsign CONTIXO-F28
 */

import net from 'node:net';
import { createClient } from '@supabase/supabase-js';

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const DRONE_HOST = getArg('--host', process.env.DRONE_HOST || '172.16.10.1');
const DRONE_PORT = Number(getArg('--port', process.env.DRONE_PORT || '8888'));
const DRONE_ID = getArg('--id', 'drone-contixo-f28');
const DRONE_CALLSIGN = getArg('--callsign', 'CONTIXO-F28');
const VIDEO_URL = getArg('--video-url', process.env.DRONE_VIDEO_URL || '') || null;

const SUPABASE_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://bwfoveqhywwphbyqahgh.supabase.co';
const SUPABASE_ANON_KEY =
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
  'sb_publishable_3oZ4P1PHCeuMsl3rHdmP5Q_jE4shWZ2';

const HANDSHAKE = Buffer.from('000102030405060708092525', 'hex');

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const liveChannel = supabase.channel('live-spatial-trackers', {
  config: { broadcast: { self: false } },
});

let channelReady = false;
liveChannel.subscribe((status) => {
  if (status === 'SUBSCRIBED') {
    channelReady = true;
    console.log('[Supabase] Connected to live-spatial-trackers Realtime channel');
  }
});

let lastBroadcastMs = 0;
let packetCount = 0;
let lastFix = null;

function broadcastDroneTelemetry(fix) {
  const now = Date.now();
  if (!channelReady || now - lastBroadcastMs < 400) return;
  lastBroadcastMs = now;
  packetCount++;

  const payload = {
    id: DRONE_ID,
    callsign: DRONE_CALLSIGN,
    lat: fix.lat,
    lon: fix.lon,
    alt: fix.alt,
    relAlt: fix.relAlt,
    heading: fix.heading,
    speed: fix.speed,
    videoStreamUrl: VIDEO_URL,
    updatedAt: now,
  };

  liveChannel
    .send({
      type: 'broadcast',
      event: 'telemetry',
      payload,
    })
    .catch(() => {});

  if (packetCount === 1 || packetCount % 10 === 0) {
    console.log(
      `[CONTIXO-F28] #${packetCount} GPS ${fix.lat.toFixed(7)}, ${fix.lon.toFixed(7)} | relAlt=${fix.relAlt.toFixed(1)}m | sats=${fix.sats}`
    );
  }
}

function parseFrames(buffer) {
  let offset = 0;
  while (offset < buffer.length - 4) {
    if (buffer[offset] === 0xa5) {
      const len = buffer[offset + 1];
      if (len >= 6 && offset + len <= buffer.length && buffer[offset + len - 1] === 0x5a) {
        const frame = buffer.subarray(offset, offset + len);
        // 42-byte GPS/position telemetry frame: a5 2a 1d 26 ... 5a
        if (len === 0x2a && frame[2] === 0x1d && frame[3] === 0x26) {
          const lon = frame.readInt32LE(28) / 1e7;
          const lat = frame.readInt32LE(32) / 1e7;
          const sats = frame[4] < 64 ? frame[4] : 0;
          const rawAlt = frame.readInt16LE(14) / 10;
          const relAlt = Number.isFinite(rawAlt) ? Math.max(0.6, rawAlt) : 1.5;

          if (
            Number.isFinite(lat) &&
            Number.isFinite(lon) &&
            Math.abs(lat) > 0.1 &&
            Math.abs(lat) <= 90 &&
            Math.abs(lon) > 0.1 &&
            Math.abs(lon) <= 180
          ) {
            lastFix = {
              lat,
              lon,
              alt: relAlt,
              relAlt,
              heading: 0,
              speed: 0,
              sats,
            };
            broadcastDroneTelemetry(lastFix);
          }
        }
        offset += len;
        continue;
      }
      if (len >= 6 && offset + len > buffer.length) {
        break; // wait for rest of frame
      }
    }
    offset++;
  }
  return buffer.subarray(offset);
}

function connectDrone() {
  console.log(`[CONTIXO-F28] Connecting to ${DRONE_HOST}:${DRONE_PORT}...`);
  const socket = new net.Socket();
  let rxBuf = Buffer.alloc(0);

  socket.setTimeout(5000);

  socket.connect(DRONE_PORT, DRONE_HOST, () => {
    console.log(`[CONTIXO-F28] Connected! Sending telemetry handshake...`);
    socket.write(HANDSHAKE);
  });

  socket.on('data', (chunk) => {
    rxBuf = Buffer.concat([rxBuf, chunk]);
    rxBuf = parseFrames(rxBuf);
    if (rxBuf.length > 8192) {
      rxBuf = rxBuf.subarray(rxBuf.length - 1024);
    }
  });

  socket.on('timeout', () => {
    console.log('[CONTIXO-F28] Socket timeout, reconnecting...');
    socket.destroy();
  });

  socket.on('error', (err) => {
    console.log(`[CONTIXO-F28] Connection error: ${err.message}`);
  });

  socket.on('close', () => {
    console.log('[CONTIXO-F28] Disconnected. Retrying in 2s...');
    setTimeout(connectDrone, 2000);
  });
}

connectDrone();
