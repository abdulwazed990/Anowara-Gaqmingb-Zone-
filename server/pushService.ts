import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Express, NextFunction, Request, Response } from 'express';
import type { PushSubscription } from 'web-push';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof import('web-push');

const STAFF_AUTH_DOMAIN = 'staff.anowaragaming.local';
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const STORAGE_DIR = process.env.VERCEL ? os.tmpdir() : process.cwd();
const VAPID_PATH = path.resolve(STORAGE_DIR, '.anowara-vapid.json');
const PUSH_STORE_PATH = path.resolve(STORAGE_DIR, '.anowara-push-store.json');

interface VapidKeysFile {
  publicKey: string;
  privateKey: string;
  subject: string;
}

interface StoredSubscription {
  id: string;
  endpoint: string;
  subscription: PushSubscription;
  staffEmail: string;
  deviceLabel: string;
  createdAt: number;
  lastSuccessAt: number;
}

interface ScheduledAlarm {
  stationId: string;
  stationName: string;
  customerName: string;
  gameName: string;
  alarmAtMs: number;
  acknowledged: boolean;
  sentCount: number;
  lastSentAtMs: number;
  updatedAtMs: number;
}

interface PushStore {
  subscriptions: StoredSubscription[];
  scheduledAlarms: Record<string, ScheduledAlarm>;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAtMs: number;
}

interface PushAuthRequest extends Request {
  staffEmail?: string;
}

const MAX_ALARM_REPEATS = 5;
const REPEAT_DELAYS_MS = [0, 15_000, 35_000, 60_000, 90_000];
const MAX_ALARM_AGE_MS = 15 * 60_000; // Ignore stale alarms older than 15 minutes

let certCache: CertCache | null = null;
let tickerHandle: NodeJS.Timeout | null = null;
let pushStoreCache: PushStore | null = null;
let activeVapid: VapidKeysFile | null = null;
let lastBroadcastAt = 0;
let lastBroadcastError = '';

function readFirebaseProjectId(): string {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId) return parsed.projectId;
    }
  } catch {
    // Fallback to env var below
  }
  return process.env.FIREBASE_PROJECT_ID || '';
}

function writeAtomicJson(filePath: string, data: unknown): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

function getOrCreateVapidKeys(): VapidKeysFile {
  if (activeVapid) return activeVapid;

  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
  const envSub = process.env.VAPID_SUBJECT?.trim() || 'mailto:admin@anowaragaming.local';

  if (envPub && envPriv) {
    activeVapid = { publicKey: envPub, privateKey: envPriv, subject: envSub };
  } else if (fs.existsSync(VAPID_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(VAPID_PATH, 'utf8')) as Partial<VapidKeysFile>;
      if (parsed.publicKey && parsed.privateKey) {
        activeVapid = {
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
          subject: parsed.subject || envSub,
        };
      }
    } catch {
      // Regenerate below if corrupted
    }
  }

  if (!activeVapid) {
    const generated = webpush.generateVAPIDKeys();
    activeVapid = {
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
      subject: envSub,
    };
    try {
      writeAtomicJson(VAPID_PATH, activeVapid);
    } catch (err) {
      console.error('[push] Failed persisting VAPID keys:', err);
    }
  }

  webpush.setVapidDetails(activeVapid.subject, activeVapid.publicKey, activeVapid.privateKey);
  return activeVapid;
}

function loadPushStore(): PushStore {
  if (pushStoreCache) return pushStoreCache;
  try {
    if (fs.existsSync(PUSH_STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(PUSH_STORE_PATH, 'utf8')) as Partial<PushStore>;
      pushStoreCache = {
        subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
        scheduledAlarms:
          parsed.scheduledAlarms && typeof parsed.scheduledAlarms === 'object'
            ? parsed.scheduledAlarms
            : {},
      };
      return pushStoreCache;
    }
  } catch (err) {
    console.error('[push] Failed loading push store:', err);
  }
  pushStoreCache = { subscriptions: [], scheduledAlarms: {} };
  return pushStoreCache;
}

function savePushStore(store: PushStore): void {
  pushStoreCache = store;
  try {
    writeAtomicJson(PUSH_STORE_PATH, store);
  } catch (err) {
    console.error('[push] Failed saving push store:', err);
  }
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  if (certCache && Date.now() < certCache.expiresAtMs) {
    return certCache.certs;
  }
  const resp = await fetch(GOOGLE_CERTS_URL);
  if (!resp.ok) {
    throw new Error('Failed to fetch Firebase public signing certificates.');
  }
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.min(Number(maxAgeMatch[1]), 6 * 3600) : 3600;
  const certs = (await resp.json()) as Record<string, string>;
  certCache = {
    certs,
    expiresAtMs: Date.now() + ttlSec * 1000,
  };
  return certs;
}

function decodeJwtPart<T>(segment: string): T {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const json = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(json) as T;
}

async function verifyStaffFirebaseToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  const projectId = readFirebaseProjectId();
  const authHeader = String(req.headers.authorization || '');
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!idToken || !projectId) {
    res.status(401).json({ error: 'Staff sign-in required for push notifications.' });
    return;
  }

  try {
    const parts = idToken.split('.');
    if (parts.length !== 3) {
      res.status(401).json({ error: 'Invalid authentication token format.' });
      return;
    }
    const [headerB64, payloadB64, signatureB64] = parts;
    const header = decodeJwtPart<{ alg?: string; kid?: string }>(headerB64);
    const payload = decodeJwtPart<{
      aud?: string;
      iss?: string;
      exp?: number;
      email?: string;
      user_id?: string;
      sub?: string;
    }>(payloadB64);

    if (header.alg !== 'RS256' || !header.kid) {
      res.status(401).json({ error: 'Unsupported token algorithm.' });
      return;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) {
      res.status(401).json({ error: 'Session expired. Please refresh.' });
      return;
    }
    if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) {
      res.status(401).json({ error: 'Token project mismatch.' });
      return;
    }

    const email = String(payload.email || '').toLowerCase();
    if (!email.endsWith(`@${STAFF_AUTH_DOMAIN}`)) {
      res.status(403).json({ error: 'Only Admin/Staff accounts can manage POS alerts.' });
      return;
    }

    const certs = await fetchGooglePublicCerts();
    const certPem = certs[header.kid];
    if (!certPem) {
      res.status(401).json({ error: 'Signing certificate not found.' });
      return;
    }

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const sigBuf = Buffer.from(signatureB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (!verifier.verify(certPem, sigBuf)) {
      res.status(401).json({ error: 'Invalid token signature.' });
      return;
    }

    (req as PushAuthRequest).staffEmail = email;
    next();
  } catch (err) {
    console.error('[push] Token verification error:', err);
    res.status(401).json({ error: 'Authentication verification failed.' });
  }
}

interface PushMessagePayload {
  title: string;
  body: string;
  tag: string;
  url: string;
  stationId?: string;
}

async function broadcastPush(payload: PushMessagePayload): Promise<{ sent: number; failed: number; pruned: number }> {
  getOrCreateVapidKeys();
  const store = loadPushStore();
  if (store.subscriptions.length === 0) {
    return { sent: 0, failed: 0, pruned: 0 };
  }

  let sent = 0;
  let failed = 0;
  const deadEndpoints = new Set<string>();
  const jsonPayload = JSON.stringify(payload);

  await Promise.all(
    store.subscriptions.map(async (item) => {
      try {
        await webpush.sendNotification(item.subscription, jsonPayload, {
          TTL: 3600,
          urgency: 'high',
          headers: {
            'apns-priority': '10',
            'apns-push-type': 'alert',
          },
        });
        item.lastSuccessAt = Date.now();
        lastBroadcastAt = item.lastSuccessAt;
        sent += 1;
      } catch (err: unknown) {
        const statusCode =
          err && typeof err === 'object' && 'statusCode' in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        const msg = err instanceof Error ? err.message : String(err);
        if (statusCode === 404 || statusCode === 410) {
          deadEndpoints.add(item.endpoint);
        } else {
          failed += 1;
          lastBroadcastError = `${statusCode || 'ERR'}: ${msg.slice(0, 140)}`;
          console.error('[push] Delivery failed:', item.deviceLabel, statusCode, msg);
        }
      }
    })
  );

  if (deadEndpoints.size > 0) {
    store.subscriptions = store.subscriptions.filter((s) => !deadEndpoints.has(s.endpoint));
  }
  savePushStore(store);
  return { sent, failed, pruned: deadEndpoints.size };
}

function startBackgroundAlarmTicker(): void {
  if (tickerHandle) return;
  tickerHandle = setInterval(() => {
    const store = loadPushStore();
    if (store.subscriptions.length === 0) return;

    const nowMs = Date.now();
    let changed = false;

    for (const [stationId, alarm] of Object.entries(store.scheduledAlarms)) {
      if (alarm.acknowledged || alarm.alarmAtMs <= 0) continue;

      // Clean up ancient alarms so old entries never linger
      if (nowMs - alarm.alarmAtMs > MAX_ALARM_AGE_MS && alarm.sentCount >= MAX_ALARM_REPEATS) {
        delete store.scheduledAlarms[stationId];
        changed = true;
        continue;
      }

      if (nowMs < alarm.alarmAtMs) continue;
      if (alarm.sentCount >= MAX_ALARM_REPEATS) continue;

      const requiredDelay = REPEAT_DELAYS_MS[alarm.sentCount] ?? 20_000;
      const dueTime = alarm.sentCount === 0 ? alarm.alarmAtMs : alarm.lastSentAtMs + requiredDelay;
      if (nowMs < dueTime) continue;

      const attemptNum = alarm.sentCount + 1;
      alarm.sentCount = attemptNum;
      alarm.lastSentAtMs = nowMs;
      changed = true;

      const suffix = attemptNum > 1 ? ` (Reminder #${attemptNum})` : '';
      void broadcastPush({
        title: `TIME COMPLETED: ${alarm.stationName}${suffix}`,
        body: `Player: ${alarm.customerName || 'Customer'}${
          alarm.gameName ? ` · ${alarm.gameName}` : ''
        } — Tap to open POS!`,
        tag: `agz-station-${alarm.stationId}-${attemptNum}`,
        url: '/#admin',
        stationId: alarm.stationId,
      });
    }

    if (changed) {
      savePushStore(store);
    }
  }, 5_000);
  if (typeof tickerHandle.unref === 'function') {
    tickerHandle.unref();
  }
}

export function registerPushRoutes(app: Express): void {
  const publicDir = path.resolve(process.cwd(), 'public');
  if (fs.existsSync(publicDir)) {
    app.get('/manifest.webmanifest', (_req, res) => {
      res.type('application/manifest+json');
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(publicDir, 'manifest.webmanifest'));
    });
    app.get('/sw.js', (_req, res) => {
      res.type('application/javascript');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(publicDir, 'sw.js'));
    });
  }

  getOrCreateVapidKeys();
  startBackgroundAlarmTicker();

  app.get('/api/push/public-key', (_req, res) => {
    const keys = getOrCreateVapidKeys();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      enabled: true,
      publicKey: keys.publicKey,
    });
  });

  app.get('/api/push/status', verifyStaffFirebaseToken, (req, res) => {
    const store = loadPushStore();
    const endpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint : '';
    const isThisDeviceSubscribed = endpoint
      ? store.subscriptions.some((s) => s.endpoint === endpoint)
      : false;
    const activeScheduledAlarms = Object.values(store.scheduledAlarms).filter(
      (a) => !a.acknowledged && a.alarmAtMs > 0
    ).length;

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      totalDevices: store.subscriptions.length,
      isThisDeviceSubscribed,
      activeScheduledAlarms,
      lastBroadcastAt,
      lastBroadcastError,
    });
  });

  app.post('/api/push/subscribe', verifyStaffFirebaseToken, (req, res) => {
    const staffEmail = (req as PushAuthRequest).staffEmail || 'staff';
    const sub = req.body?.subscription as PushSubscription | undefined;
    const deviceLabel = String(req.body?.deviceLabel || 'Phone').slice(0, 80);

    if (!sub || !sub.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) {
      res.status(400).json({ error: 'Invalid push subscription object.' });
      return;
    }

    const store = loadPushStore();
    const now = Date.now();
    const existing = store.subscriptions.find((s) => s.endpoint === sub.endpoint);
    if (existing) {
      existing.subscription = sub;
      existing.staffEmail = staffEmail;
      existing.deviceLabel = deviceLabel;
    } else {
      store.subscriptions.push({
        id: crypto.randomBytes(6).toString('hex'),
        endpoint: sub.endpoint,
        subscription: sub,
        staffEmail,
        deviceLabel,
        createdAt: now,
        lastSuccessAt: 0,
      });
    }
    // Keep max 15 devices to avoid unbounded growth
    if (store.subscriptions.length > 15) {
      store.subscriptions = store.subscriptions.slice(-15);
    }
    savePushStore(store);

    res.json({ ok: true, totalDevices: store.subscriptions.length });
  });

  app.post('/api/push/unsubscribe', verifyStaffFirebaseToken, (req, res) => {
    const endpoint = String(req.body?.endpoint || '');
    const store = loadPushStore();
    store.subscriptions = store.subscriptions.filter((s) => s.endpoint !== endpoint);
    savePushStore(store);
    res.json({ ok: true, totalDevices: store.subscriptions.length });
  });

  app.post('/api/push/test', verifyStaffFirebaseToken, async (req, res) => {
    const delaySeconds = Math.max(0, Math.min(30, Number(req.body?.delaySeconds) || 0));
    const store = loadPushStore();
    if (store.subscriptions.length === 0) {
      res.status(400).json({
        error: 'No phone subscribed yet. First tap "Enable iPhone Alerts" from Home Screen app.',
      });
      return;
    }

    const payload: PushMessagePayload = {
      title: 'TEST ALARM — Anowara Gaming',
      body: 'If your phone vibrated & rang with screen locked, background alerts are working 100%!',
      tag: `agz-test-${Date.now()}`,
      url: '/#admin',
    };

    if (delaySeconds > 0) {
      setTimeout(() => {
        void broadcastPush(payload);
      }, delaySeconds * 1000);
      res.json({
        ok: true,
        scheduledInSeconds: delaySeconds,
        totalDevices: store.subscriptions.length,
      });
      return;
    }

    const result = await broadcastPush(payload);
    res.json({
      ok: true,
      ...result,
      totalDevices: loadPushStore().subscriptions.length,
    });
  });

  app.post('/api/push/schedule', verifyStaffFirebaseToken, (req, res) => {
    const incoming = Array.isArray(req.body?.alarms) ? req.body.alarms : [];
    const fullSync = Boolean(req.body?.fullSync);
    const store = loadPushStore();
    const nextMap: Record<string, ScheduledAlarm> = fullSync ? {} : { ...store.scheduledAlarms };
    const nowMs = Date.now();

    for (const raw of incoming) {
      const stationId = String(raw?.stationId || '').trim();
      const alarmAtMs = Number(raw?.alarmAtMs) || 0;
      const acknowledged = Boolean(raw?.acknowledged);
      if (!stationId || alarmAtMs <= 0) continue;

      const prev = store.scheduledAlarms[stationId];
      // Preserve sentCount if same alarm timestamp (prevents duplicate spam on re-sync)
      const isSameAlarm = prev && Math.abs(prev.alarmAtMs - alarmAtMs) < 3000;
      nextMap[stationId] = {
        stationId,
        stationName: String(raw?.stationName || stationId).slice(0, 60),
        customerName: String(raw?.customerName || 'Customer').slice(0, 60),
        gameName: String(raw?.gameName || '').slice(0, 60),
        alarmAtMs,
        acknowledged: acknowledged || (isSameAlarm ? prev.acknowledged : false),
        sentCount: isSameAlarm ? prev.sentCount : 0,
        lastSentAtMs: isSameAlarm ? prev.lastSentAtMs : 0,
        updatedAtMs: nowMs,
      };
    }

    // Safety guard: never wipe still-active unacknowledged future alarms unless explicitly acknowledged
    if (fullSync) {
      for (const [stationId, prev] of Object.entries(store.scheduledAlarms)) {
        if (!nextMap[stationId] && !prev.acknowledged && prev.alarmAtMs > nowMs && nowMs - prev.updatedAtMs < 45_000) {
          nextMap[stationId] = prev;
        }
      }
    }

    store.scheduledAlarms = nextMap;
    savePushStore(store);
    res.json({ ok: true, count: Object.keys(nextMap).length });
  });

  app.post('/api/push/ack', verifyStaffFirebaseToken, (req, res) => {
    const stationId = String(req.body?.stationId || '').trim();
    const store = loadPushStore();
    if (stationId && store.scheduledAlarms[stationId]) {
      store.scheduledAlarms[stationId].acknowledged = true;
      store.scheduledAlarms[stationId].updatedAtMs = Date.now();
      savePushStore(store);
    }
    res.json({ ok: true });
  });

  app.post('/api/push/notify', verifyStaffFirebaseToken, async (req, res) => {
    const title = String(req.body?.title || 'Anowara Gaming Alert').slice(0, 90);
    const body = String(req.body?.body || 'Open Admin POS to review.').slice(0, 180);
    const tag = String(req.body?.tag || `agz-evt-${Date.now()}`).slice(0, 80);
    const stationId = String(req.body?.stationId || '').slice(0, 40);

    const result = await broadcastPush({
      title,
      body,
      tag,
      url: '/#admin',
      stationId,
    });
    res.json({ ok: true, ...result });
  });
}
