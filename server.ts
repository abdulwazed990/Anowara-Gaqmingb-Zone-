import dotenv from 'dotenv';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import { registerPushRoutes } from './server/pushService.ts';
import {
  ADMIN_OWNER_USERNAME,
  ALL_PERMISSIONS,
  CRASH_BUFFER_MINUTES,
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_GAMES,
  DEFAULT_MEDIA,
  DEFAULT_PRODUCTS,
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_STATIONS,
  extractDisplayUsername,
  ROLE_DEFAULT_PERMISSIONS,
} from './src/lib/defaults.ts';
import type {
  ActivityLog,
  AdminSettings,
  AvailabilitySlot,
  BillingRoundingPolicy,
  Booking,
  BusinessDay,
  CashMovement,
  Customer,
  DailyReportSnapshot,
  Game,
  InventoryTransaction,
  Invoice,
  InvoiceItem,
  MediaAsset,
  PaymentMethod,
  PermissionKey,
  Product,
  PublicSettings,
  StaffMember,
  StaffRole,
  Station,
} from './src/types/index.ts';

function loadDotEnvIfMissingOrEmpty(): void {
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) return;
    const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
    for (const [key, value] of Object.entries(parsed)) {
      if (!process.env[key] && value) {
        process.env[key] = value;
      }
    }
  } catch {
    // Non-fatal if .env cannot be read
  }
}

loadDotEnvIfMissingOrEmpty();

const PORT = Number(process.env.PORT) || 3000;
const STORAGE_DIR = process.env.VERCEL ? os.tmpdir() : process.cwd();
const HASH_STORE_PATH = path.resolve(STORAGE_DIR, '.anowara-staff-hashes.json');
const DATA_STORE_PATH = path.resolve(STORAGE_DIR, '.anowara-data.json');
const BACKUP_DATA_STORE_PATH = path.resolve(STORAGE_DIR, '.anowara-data.backup.json');
const SESSION_SECRET_PATH = path.resolve(STORAGE_DIR, '.anowara-session-secret');

let fallbackEphemeralSecret: string | null = null;

function readOrCreatePersistedSessionSecret(): string | null {
  try {
    if (fs.existsSync(SESSION_SECRET_PATH)) {
      const existing = fs.readFileSync(SESSION_SECRET_PATH, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SESSION_SECRET_PATH, generated, { mode: 0o600 });
    return generated;
  } catch {
    return null;
  }
}

function getAllSessionSecrets(): string[] {
  const candidates: string[] = [];
  const pushUnique = (val: string | null | undefined) => {
    if (val && !candidates.includes(val)) candidates.push(val);
  };

  const explicitSecret = process.env.SESSION_SECRET?.trim();
  if (explicitSecret && explicitSecret.length >= 16) {
    pushUnique(explicitSecret);
  }
  const envPass = process.env.ADMIN_PASSCODE;
  if (envPass && envPass.length >= 4) {
    const envUser = normalizeUsername(process.env.ADMIN_USERNAME) || 'anowara-admin';
    pushUnique(
      crypto
        .createHmac('sha256', envPass)
        .update(`${envUser}:anowara-session-v1`)
        .digest('hex')
    );
  }
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey && geminiKey.length >= 16 && geminiKey !== 'MY_GEMINI_API_KEY') {
    pushUnique(
      crypto
        .createHmac('sha256', geminiKey)
        .update('anowara-gemini-derived-session-v1')
        .digest('hex')
    );
  }
  pushUnique(readOrCreatePersistedSessionSecret());
  if (candidates.length === 0) {
    if (!fallbackEphemeralSecret) {
      fallbackEphemeralSecret = crypto.randomBytes(32).toString('hex');
    }
    pushUnique(fallbackEphemeralSecret);
  }
  return candidates;
}

const SESSION_SECRETS = getAllSessionSecrets();
const SESSION_SECRET = SESSION_SECRETS[0];

interface StoredCredential {
  username: string;
  name: string;
  role: StaffRole;
  salt: string;
  hash: string;
  createdAt: string;
}

interface SessionPayload {
  username: string;
  role: StaffRole;
  name: string;
  exp: number;
}

interface PersistedDatabase {
  publicSettings: PublicSettings;
  adminSettings: AdminSettings;
  stations: Station[];
  games: Game[];
  products: Product[];
  availabilitySlots: AvailabilitySlot[];
  mediaGallery: MediaAsset[];
  bookings: Booking[];
  customers: Customer[];
  invoices: Invoice[];
  inventoryTransactions: InventoryTransaction[];
  cashMovements: CashMovement[];
  businessDays: BusinessDay[];
  staffList: StaffMember[];
  activityLogs: ActivityLog[];
}

type AuthenticatedRequest = Request & { staffSession?: SessionPayload };

function normalizeUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/[^a-z0-9._@-]/g, '');
}

function sha256TimingSafeEqual(a: string, b: string): boolean {
  const bufA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const bufB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashPassword(password: string, existingSalt?: string): { salt: string; hash: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

function loadCredentialStore(): StoredCredential[] {
  try {
    if (!fs.existsSync(HASH_STORE_PATH)) return [];
    const raw = fs.readFileSync(HASH_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredCredential[]) : [];
  } catch {
    return [];
  }
}

function saveCredentialStore(list: StoredCredential[]): void {
  fs.writeFileSync(HASH_STORE_PATH, JSON.stringify(list, null, 2), { mode: 0o600 });
}

function hasEnvAdminConfigured(): boolean {
  const envUser = normalizeUsername(process.env.ADMIN_USERNAME);
  const envPass = process.env.ADMIN_PASSCODE;
  return Boolean(envUser && typeof envPass === 'string' && envPass.length >= 4);
}

function signSessionToken(payload: SessionPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

const SESSION_COOKIE_NAME = 'agz_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30;

function isHttpsRequest(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const fwdScheme = String(req.headers['x-forwarded-scheme'] || '').toLowerCase();
  const fwdHeader = String(req.headers['forwarded'] || '').toLowerCase();
  const fwdSsl = String(req.headers['x-forwarded-ssl'] || '').toLowerCase();
  const origin = String(req.headers.origin || '').toLowerCase();
  const referer = String(req.headers.referer || '').toLowerCase();
  const appUrl = String(process.env.APP_URL || '').toLowerCase();
  return Boolean(
    req.secure ||
      fwdProto.includes('https') ||
      fwdScheme.includes('https') ||
      fwdHeader.includes('proto=https') ||
      fwdSsl === 'on' ||
      origin.startsWith('https://') ||
      referer.startsWith('https://') ||
      appUrl.startsWith('https://') ||
      process.env.VERCEL
  );
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_MAX_AGE_SEC}`,
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttpsRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function parseSessionCookie(req: Request): string {
  const rawCookie = req.headers.cookie || '';
  if (!rawCookie) return '';
  for (const part of rawCookie.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === SESSION_COOKIE_NAME) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return part.slice(eqIdx + 1).trim();
      }
    }
  }
  return '';
}

function verifyCookieMutationOrigin(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
  if (req.headers['x-requested-with']) return true;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host;
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    const expectedHost = rawHost.split(',')[0]?.trim() || '';
    return Boolean(expectedHost && originHost === expectedHost);
  } catch {
    return false;
  }
}

function verifySessionToken(token: string): SessionPayload | null {
  if (!token || token === 'null' || token === 'undefined') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const sigBuf = Buffer.from(sig, 'utf8');
  let validSig = false;
  for (const secret of SESSION_SECRETS) {
    const expectedSig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      validSig = true;
      break;
    }
  }
  if (!validSig) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function generateId(prefix: string): string {
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `${prefix}_${Date.now()}_${rand}`;
}

function generateCode(prefix: string): string {
  const now = new Date();
  const datePart = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${datePart}-${rand}`;
}

function getTodayDateStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function timeSlotToMinutes(slot: string): number {
  const [hStr, mStr] = slot.split(':');
  return (Number(hStr) || 0) * 60 + (Number(mStr) || 0);
}

function doSlotsOverlap(
  dateA: string,
  startSlotA: string,
  durationMinsA: number,
  dateB: string,
  startSlotB: string,
  durationMinsB: number
): boolean {
  if (dateA !== dateB) return false;
  const startA = timeSlotToMinutes(startSlotA);
  const endA = startA + (durationMinsA > 0 ? durationMinsA : 120);
  const startB = timeSlotToMinutes(startSlotB);
  const endB = startB + (durationMinsB > 0 ? durationMinsB : 120);
  return startA < endB && startB < endA;
}

function calculateBookedGamingCharge(
  durationMinutes: number,
  isUnlimited: boolean,
  halfHourRate: number,
  hourlyRate: number
): number {
  if (isUnlimited || durationMinutes <= 0) return 0;
  if (durationMinutes === 30) return Math.round(halfHourRate);
  if (durationMinutes < 60) return Math.round((durationMinutes / 30) * halfHourRate);
  return Math.round((durationMinutes / 60) * hourlyRate);
}

function applyRoundingPolicy(minutes: number, policy: BillingRoundingPolicy): number {
  if (policy === 'PER_15_MIN') return Math.max(15, Math.ceil(minutes / 15) * 15);
  if (policy === 'PER_30_MIN') return Math.max(30, Math.ceil(minutes / 30) * 30);
  return Math.max(1, minutes);
}

function getElapsedActiveMs(station: Station, nowMs: number): number {
  if (station.status !== 'RUNNING' && station.status !== 'PAUSED' && station.status !== 'COMPLETED') {
    return 0;
  }
  const startedAt = station.startedAtMs || nowMs;
  const pausedOffset = station.accumulatedPausedMs || 0;
  const effectiveNow =
    station.status === 'PAUSED' && station.pausedAtMs ? station.pausedAtMs : nowMs;
  return Math.max(0, effectiveNow - startedAt - pausedOffset);
}

function calculateBillableGamingCharge(
  elapsedActiveMs: number,
  bookedDurationMinutes: number,
  isUnlimited: boolean,
  halfHourRate: number,
  hourlyRate: number,
  policy: BillingRoundingPolicy = 'EXACT_MINUTE'
): number {
  const elapsedMinutes = Math.max(1, Math.ceil(elapsedActiveMs / 60000));
  if (!isUnlimited && bookedDurationMinutes > 0) {
    return calculateBookedGamingCharge(
      bookedDurationMinutes,
      false,
      halfHourRate,
      hourlyRate
    );
  }
  const billableMins = applyRoundingPolicy(elapsedMinutes, policy);
  if (billableMins === 30) return Math.round(halfHourRate);
  if (billableMins < 30) {
    return Math.max(Math.round((billableMins / 60) * hourlyRate), Math.round(halfHourRate * 0.5));
  }
  return Math.round((billableMins / 60) * hourlyRate);
}

function buildInitialStaffList(): StaffMember[] {
  const envUser = normalizeUsername(process.env.ADMIN_USERNAME);
  const store = loadCredentialStore();
  const list: StaffMember[] = [];
  const primaryUsername = envUser || store[0]?.username || ADMIN_OWNER_USERNAME;

  list.push({
    id: primaryUsername,
    email: primaryUsername,
    username: primaryUsername,
    name: 'Owner / Super Admin',
    role: 'SUPER_ADMIN',
    permissions: [...ALL_PERMISSIONS],
    isActive: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  for (const cred of store) {
    const uname = normalizeUsername(cred.username);
    if (!uname || uname === primaryUsername) continue;
    list.push({
      id: uname,
      email: uname,
      username: uname,
      name: cred.name || uname,
      role: cred.role,
      permissions: [...(ROLE_DEFAULT_PERMISSIONS[cred.role] || ROLE_DEFAULT_PERMISSIONS.CASHIER)],
      isActive: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }
  return list;
}

function buildSeedDatabase(): PersistedDatabase {
  return {
    publicSettings: structuredClone(DEFAULT_PUBLIC_SETTINGS),
    adminSettings: structuredClone(DEFAULT_ADMIN_SETTINGS),
    stations: structuredClone(DEFAULT_STATIONS),
    games: structuredClone(DEFAULT_GAMES),
    products: structuredClone(DEFAULT_PRODUCTS),
    availabilitySlots: [],
    mediaGallery: structuredClone(DEFAULT_MEDIA),
    bookings: [],
    customers: [],
    invoices: [],
    inventoryTransactions: [],
    cashMovements: [],
    businessDays: [],
    staffList: buildInitialStaffList(),
    activityLogs: [],
  };
}

let dbCache: PersistedDatabase | null = null;

function hasOperationalData(data: PersistedDatabase): boolean {
  return Boolean(
    data.bookings.length > 0 ||
      data.invoices.length > 0 ||
      data.businessDays.length > 0 ||
      data.cashMovements.length > 0 ||
      data.customers.length > 0 ||
      data.stations.some((s) => s.status !== 'AVAILABLE')
  );
}

function hydratePersistedDatabase(parsed: Partial<PersistedDatabase>): PersistedDatabase {
  const seed = buildSeedDatabase();
  return {
    publicSettings: { ...seed.publicSettings, ...(parsed.publicSettings || {}) },
    adminSettings: { ...seed.adminSettings, ...(parsed.adminSettings || {}) },
    stations:
      Array.isArray(parsed.stations) && parsed.stations.length === 6 ? parsed.stations : seed.stations,
    games: Array.isArray(parsed.games) ? parsed.games : seed.games,
    products: Array.isArray(parsed.products) ? parsed.products : seed.products,
    availabilitySlots: Array.isArray(parsed.availabilitySlots) ? parsed.availabilitySlots : [],
    mediaGallery: Array.isArray(parsed.mediaGallery) ? parsed.mediaGallery : seed.mediaGallery,
    bookings: Array.isArray(parsed.bookings) ? parsed.bookings : [],
    customers: Array.isArray(parsed.customers) ? parsed.customers : [],
    invoices: Array.isArray(parsed.invoices) ? parsed.invoices : [],
    inventoryTransactions: Array.isArray(parsed.inventoryTransactions)
      ? parsed.inventoryTransactions
      : [],
    cashMovements: Array.isArray(parsed.cashMovements) ? parsed.cashMovements : [],
    businessDays: Array.isArray(parsed.businessDays) ? parsed.businessDays : [],
    staffList:
      Array.isArray(parsed.staffList) && parsed.staffList.length > 0 ? parsed.staffList : seed.staffList,
    activityLogs: Array.isArray(parsed.activityLogs) ? parsed.activityLogs : [],
  };
}

function loadDatabase(): PersistedDatabase {
  if (dbCache) return dbCache;
  for (const candidatePath of [DATA_STORE_PATH, BACKUP_DATA_STORE_PATH]) {
    try {
      if (fs.existsSync(candidatePath)) {
        const raw = fs.readFileSync(candidatePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedDatabase>;
        dbCache = hydratePersistedDatabase(parsed);
        return dbCache;
      }
    } catch (err) {
      console.error(`Failed loading ${candidatePath}:`, err);
    }
  }
  dbCache = buildSeedDatabase();
  saveDatabase(dbCache);
  return dbCache;
}

let dbVersion = 1;
let publicStateCache: { version: number; payload: string } | null = null;
const adminStateCache = new Map<string, { version: number; payload: string }>();

function writeAtomicJsonFile(filePath: string, serialized: string): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, serialized, { mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  }
}

function saveDatabase(data: PersistedDatabase): void {
  dbCache = data;
  dbVersion += 1;
  publicStateCache = null;
  adminStateCache.clear();
  try {
    const serialized = JSON.stringify(data);
    writeAtomicJsonFile(DATA_STORE_PATH, serialized);
    if (hasOperationalData(data)) {
      writeAtomicJsonFile(BACKUP_DATA_STORE_PATH, serialized);
    }
  } catch (err) {
    console.error('Failed saving database file (in-memory state kept):', err);
  }
}

function appendActivityLog(
  data: PersistedDatabase,
  actorUsername: string,
  actorRole: string,
  action: string,
  targetType: string,
  targetId: string,
  details: string
): void {
  const entry: ActivityLog = {
    id: generateId('log'),
    actorEmail: actorUsername,
    actorRole,
    action,
    targetType,
    targetId,
    details: details.slice(0, 490),
    createdAt: Date.now(),
  };
  data.activityLogs = [entry, ...data.activityLogs].slice(0, 500);
}

function findOrCreateStaffProfile(
  data: PersistedDatabase,
  username: string,
  fallbackName: string,
  fallbackRole: StaffRole
): StaffMember {
  const clean = normalizeUsername(username);
  const existing = data.staffList.find(
    (s) =>
      normalizeUsername(s.username) === clean ||
      normalizeUsername(extractDisplayUsername(s.email)) === clean
  );
  if (existing) {
    return existing;
  }
  const created: StaffMember = {
    id: clean,
    email: clean,
    username: clean,
    name: fallbackName || clean,
    role: fallbackRole,
    permissions: [...(ROLE_DEFAULT_PERMISSIONS[fallbackRole] || ROLE_DEFAULT_PERMISSIONS.CASHIER)],
    isActive: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  data.staffList.push(created);
  saveDatabase(data);
  return created;
}

function requireAdminSession(req: Request, res: Response, next: NextFunction): void {
  const authHeader = String(req.headers.authorization || '');
  const rawBearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const bearerToken =
    rawBearer && rawBearer !== 'null' && rawBearer !== 'undefined' ? rawBearer : '';
  const cookieToken = parseSessionCookie(req);

  let session = bearerToken ? verifySessionToken(bearerToken) : null;
  let authenticatedViaCookie = false;

  if (!session && cookieToken) {
    if (!verifyCookieMutationOrigin(req)) {
      res.status(403).json({ error: 'Forbidden: cross-origin state mutation blocked.' });
      return;
    }
    session = verifySessionToken(cookieToken);
    authenticatedViaCookie = Boolean(session);
  }

  if (!session) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(401).json({ error: 'Unauthorized: valid staff session required.' });
    return;
  }

  const data = loadDatabase();
  const profile = data.staffList.find(
    (s) =>
      normalizeUsername(s.username) === normalizeUsername(session.username) ||
      normalizeUsername(extractDisplayUsername(s.email)) === normalizeUsername(session.username)
  );
  if (profile && !profile.isActive) {
    res.status(403).json({ error: 'Your staff account is currently deactivated.' });
    return;
  }

  // Sliding session renewal: refresh cookie automatically when more than half TTL elapsed
  if (session.exp - Date.now() < SESSION_TTL_MS / 2) {
    const renewedToken = signSessionToken({
      username: session.username,
      role: profile?.role || session.role,
      name: profile?.name || session.name,
      exp: Date.now() + SESSION_TTL_MS,
    });
    setSessionCookie(req, res, renewedToken);
  } else if (!authenticatedViaCookie && !cookieToken && bearerToken) {
    // Re-sync HttpOnly cookie if browser dropped or missed it while holding a valid Bearer token
    setSessionCookie(req, res, bearerToken);
  }

  (req as AuthenticatedRequest).staffSession = session;
  next();
}

function getActorFromReq(req: Request): { username: string; role: StaffRole; profile: StaffMember | null } {
  const session = (req as AuthenticatedRequest).staffSession!;
  const data = loadDatabase();
  const profile =
    data.staffList.find(
      (s) =>
        normalizeUsername(s.username) === normalizeUsername(session.username) ||
        normalizeUsername(extractDisplayUsername(s.email)) === normalizeUsername(session.username)
    ) || null;
  return {
    username: session.username,
    role: profile?.role || session.role,
    profile,
  };
}

function hasStaffPermission(profile: StaffMember | null, fallbackRole: StaffRole, perm: PermissionKey): boolean {
  const effectiveRole = profile?.role || fallbackRole;
  if (effectiveRole === 'SUPER_ADMIN') return true;
  if (profile) {
    return profile.isActive && profile.permissions.includes(perm);
  }
  return ROLE_DEFAULT_PERMISSIONS[effectiveRole]?.includes(perm) || false;
}

function upsertCustomerInMemory(data: PersistedDatabase, name: string, phone: string): Customer {
  const cleanPhone = phone.trim() || 'Walk-in';
  let found = data.customers.find((c) => c.phone === cleanPhone);
  if (!found) {
    found = {
      id: generateId('cust'),
      name: name.trim() || 'Walk-in Customer',
      phone: cleanPhone,
      totalVisits: 0,
      totalSpent: 0,
      outstandingDue: 0,
      notes: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    data.customers.unshift(found);
  } else if (name.trim() && found.name === 'Walk-in Customer') {
    found.name = name.trim();
    found.updatedAt = Date.now();
  }
  return found;
}

function releaseExpiredStationsInMemory(data: PersistedDatabase, nowMs = Date.now()): boolean {
  let changed = false;
  for (const station of data.stations) {
    if (
      station.status !== 'RUNNING' ||
      station.isUnlimited ||
      !station.bookedDurationMinutes ||
      station.bookedDurationMinutes <= 0
    ) {
      continue;
    }
    const totalAllowedMs = (station.bookedDurationMinutes + CRASH_BUFFER_MINUTES) * 60000;
    const elapsedActiveMs = getElapsedActiveMs(station, nowMs);
    if (elapsedActiveMs < totalAllowedMs) {
      continue;
    }

    const booking = data.bookings.find((b) => b.id === station.currentBookingId);
    if (booking) {
      const endMs =
        (station.startedAtMs || nowMs) + (station.accumulatedPausedMs || 0) + totalAllowedMs;
      booking.status = 'COMPLETED';
      booking.endedAtMs = booking.endedAtMs || endMs;
      if ((booking.prepaidGamingAmount || 0) > 0) {
        booking.gamingCharge = Math.max(booking.gamingCharge || 0, booking.prepaidGamingAmount || 0);
        booking.paymentStatus = 'PAID';
      }
      booking.alarmAcknowledged = true;
      booking.updatedAt = nowMs;
      data.availabilitySlots = data.availabilitySlots.filter(
        (s) => s.id !== `slot_${booking.id}`
      );
    }

    appendActivityLog(
      data,
      'system',
      'SYSTEM',
      'AUTO_COMPLETE_SESSION',
      'station',
      station.id,
      `Auto-completed ${station.name} after ${station.bookedDurationMinutes}+${CRASH_BUFFER_MINUTES}m timer ended`
    );

    station.status = 'AVAILABLE';
    station.currentBookingId = '';
    station.selectedGameId = '';
    station.selectedGameName = '';
    station.startedAtMs = 0;
    station.pausedAtMs = 0;
    station.accumulatedPausedMs = 0;
    station.bookedDurationMinutes = 0;
    station.isUnlimited = false;
    station.alarmAcknowledged = true;
    station.updatedAt = nowMs;
    changed = true;
  }
  return changed;
}

export async function createApp(): Promise<Express> {
  loadDatabase();

  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10mb' }));

  // Cache static image assets aggressively for snappy page loads
  app.use('/src/assets', express.static(path.resolve(process.cwd(), 'src/assets'), {
    maxAge: '365d',
    immutable: true,
  }));

  // Background Web Push notifications (iPhone 15 Plus Home Screen & Android)
  registerPushRoutes(app);

  // Public health/status + admin credential setup check
  app.get('/api/admin/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const envConfigured = hasEnvAdminConfigured();
    const store = loadCredentialStore();
    const hasSuperAdmin = store.some((c) => c.role === 'SUPER_ADMIN');
    res.json({
      configured: envConfigured || hasSuperAdmin,
      envConfigured,
    });
  });

  // Public customer website data feed (ETag + cached JSON for instant polling)
  app.get('/api/public/state', (req, res) => {
    const data = loadDatabase();
    if (releaseExpiredStationsInMemory(data)) {
      saveDatabase(data);
    }
    const etag = `"pub-v${dbVersion}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    if (!publicStateCache || publicStateCache.version !== dbVersion) {
      publicStateCache = {
        version: dbVersion,
        payload: JSON.stringify({
          publicSettings: data.publicSettings,
          stations: [...data.stations].sort((a, b) => a.stationNumber - b.stationNumber),
          games: data.games,
          products: data.products,
          availabilitySlots: data.availabilitySlots,
          mediaGallery: data.mediaGallery,
        }),
      };
    }
    res.type('application/json').send(publicStateCache.payload);
  });

  // Public online pre-booking submission
  app.post('/api/public/prebookings', (req, res) => {
    const data = loadDatabase();
    const customerName = String(req.body?.customerName || '').trim();
    const customerPhone = String(req.body?.customerPhone || '').trim();
    const gameId = String(req.body?.gameId || '').trim();
    const requestedStationId = String(req.body?.requestedStationId || 'ANY').trim();
    const bookingDate = String(req.body?.bookingDate || getTodayDateStr()).trim();
    const startTimeSlot = String(req.body?.startTimeSlot || '16:00').trim();
    const durationMinutes = Number(req.body?.durationMinutes) || 0;
    const isUnlimited = Boolean(req.body?.isUnlimited);
    const specialRequest = String(req.body?.specialRequest || '').trim();

    if (!customerName || !customerPhone) {
      res.status(400).json({ error: 'Customer name and phone number are required.' });
      return;
    }
    const game = data.games.find((g) => g.id === gameId);
    if (!game) {
      res.status(400).json({ error: 'Selected game was not found.' });
      return;
    }

    const activeStations = data.stations.filter((s) => s.status !== 'MAINTENANCE');
    let targetStation: Station | undefined;

    if (requestedStationId === 'ANY') {
      targetStation = activeStations.find((st) => {
        const conflict = data.availabilitySlots.some(
          (slot) =>
            slot.stationId === st.id &&
            (slot.status === 'CONFIRMED' || slot.status === 'RUNNING') &&
            doSlotsOverlap(
              slot.bookingDate,
              slot.startTimeSlot,
              slot.durationMinutes,
              bookingDate,
              startTimeSlot,
              durationMinutes
            )
        );
        return !conflict;
      });
      if (!targetStation) {
        res.status(409).json({
          error: 'All stations are already booked for that date and time slot. Please pick another time.',
        });
        return;
      }
    } else {
      targetStation = data.stations.find((s) => s.id === requestedStationId);
      if (!targetStation || targetStation.status === 'MAINTENANCE') {
        res.status(400).json({ error: 'The selected station is currently under maintenance.' });
        return;
      }
      const conflict = data.availabilitySlots.some(
        (slot) =>
          slot.stationId === targetStation!.id &&
          (slot.status === 'CONFIRMED' || slot.status === 'RUNNING') &&
          doSlotsOverlap(
            slot.bookingDate,
            slot.startTimeSlot,
            slot.durationMinutes,
            bookingDate,
            startTimeSlot,
            durationMinutes
          )
      );
      if (conflict) {
        res.status(409).json({
          error: `${targetStation.name} is already reserved during that time slot.`,
        });
        return;
      }
    }

    const bookingId = generateId('bk');
    const slotId = `slot_${bookingId}`;
    const bookingCode = generateCode('AGZ');
    const tokenNumber = generateCode('TKN');
    const now = Date.now();

    const newBooking: Booking = {
      id: bookingId,
      bookingCode,
      tokenNumber,
      source: 'ONLINE_PREBOOKING',
      customerName,
      customerPhone,
      stationId: targetStation.id,
      stationNumber: targetStation.stationNumber,
      gameId: game.id,
      gameName: game.name,
      bookingDate,
      startTimeSlot,
      durationMinutes,
      isUnlimited,
      specialRequest,
      status: 'PENDING',
      depositAmount: 0,
      hourlyRate: data.publicSettings.hourlyRate,
      gamingCharge: 0,
      paymentStatus: 'UNPAID',
      createdAt: now,
      updatedAt: now,
    };

    const newSlot: AvailabilitySlot = {
      id: slotId,
      bookingId,
      stationId: targetStation.id,
      bookingDate,
      startTimeSlot,
      durationMinutes: durationMinutes > 0 ? durationMinutes : 120,
      status: 'PENDING',
      updatedAt: now,
    };

    data.bookings.unshift(newBooking);
    data.availabilitySlots.push(newSlot);
    saveDatabase(data);

    res.json({
      bookingCode,
      tokenNumber,
      assignedStationName: targetStation.name,
    });
  });

  // First-run admin setup claim
  app.post('/api/admin/bootstrap', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const data = loadDatabase();
    const username = normalizeUsername(req.body?.username);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const name =
      typeof req.body?.name === 'string' && req.body.name.trim()
        ? req.body.name.trim().slice(0, 80)
        : 'Owner / Super Admin';

    if (hasEnvAdminConfigured()) {
      const envUser = normalizeUsername(process.env.ADMIN_USERNAME);
      const envPass = process.env.ADMIN_PASSCODE || '';
      if (username && password && username === envUser && sha256TimingSafeEqual(password, envPass)) {
        const staff = findOrCreateStaffProfile(data, envUser, 'Owner / Super Admin', 'SUPER_ADMIN');
        const sessionPayload: SessionPayload = {
          username: envUser,
          role: 'SUPER_ADMIN',
          name: staff.name,
          exp: Date.now() + SESSION_TTL_MS,
        };
        const token = signSessionToken(sessionPayload);
        setSessionCookie(req, res, token);
        res.json({
          token,
          username: sessionPayload.username,
          role: sessionPayload.role,
          name: sessionPayload.name,
          staff,
        });
        return;
      }
      res.status(409).json({
        error: 'Admin credentials are managed by server configuration. Sign in with your admin username and password.',
      });
      return;
    }

    const store = loadCredentialStore();
    if (store.some((c) => c.role === 'SUPER_ADMIN')) {
      res.status(409).json({
        error: 'Admin credentials have already been configured. Please sign in.',
      });
      return;
    }

    if (username.length < 2 || username.length > 64) {
      res.status(400).json({ error: 'Username must be 2 to 64 characters.' });
      return;
    }
    if (password.length < 4 || password.length > 128) {
      res.status(400).json({ error: 'Password must be at least 4 characters.' });
      return;
    }

    const { salt, hash } = hashPassword(password);
    const nextStore: StoredCredential[] = [
      ...store.filter((c) => c.username !== username),
      {
        username,
        name,
        role: 'SUPER_ADMIN',
        salt,
        hash,
        createdAt: new Date().toISOString(),
      },
    ];
    saveCredentialStore(nextStore);

    const staff = findOrCreateStaffProfile(data, username, name, 'SUPER_ADMIN');
    const sessionPayload: SessionPayload = {
      username,
      role: 'SUPER_ADMIN',
      name: staff.name,
      exp: Date.now() + SESSION_TTL_MS,
    };
    const token = signSessionToken(sessionPayload);
    setSessionCookie(req, res, token);
    res.json({
      token,
      username,
      role: sessionPayload.role,
      name: sessionPayload.name,
      staff,
    });
  });

  // Pure username & password login (no email field, no Firebase toggle needed)
  app.post('/api/admin/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const data = loadDatabase();
    const username = normalizeUsername(req.body?.username);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    // 1. Check env-configured primary Super Admin (constant-time SHA-256 comparison)
    if (hasEnvAdminConfigured()) {
      const envUser = normalizeUsername(process.env.ADMIN_USERNAME);
      const envPass = process.env.ADMIN_PASSCODE || '';
      if (sha256TimingSafeEqual(username, envUser) && sha256TimingSafeEqual(password, envPass)) {
        const staff = findOrCreateStaffProfile(data, envUser, 'Owner / Super Admin', 'SUPER_ADMIN');
        const sessionPayload: SessionPayload = {
          username: envUser,
          role: 'SUPER_ADMIN',
          name: staff.name,
          exp: Date.now() + SESSION_TTL_MS,
        };
        const token = signSessionToken(sessionPayload);
        setSessionCookie(req, res, token);
        res.json({
          token,
          username: sessionPayload.username,
          role: sessionPayload.role,
          name: sessionPayload.name,
          staff,
        });
        return;
      }
    }

    // 2. Check salted scrypt credential store
    const store = loadCredentialStore();
    const record = store.find((c) => normalizeUsername(c.username) === username);
    if (record && verifyPassword(password, record.salt, record.hash)) {
      const staff = findOrCreateStaffProfile(data, record.username, record.name, record.role);
      if (!staff.isActive) {
        res.status(403).json({
          error: 'Your staff account is currently deactivated. Contact the Super Admin.',
        });
        return;
      }
      const sessionPayload: SessionPayload = {
        username: staff.username || record.username,
        role: staff.role,
        name: staff.name,
        exp: Date.now() + SESSION_TTL_MS,
      };
      const token = signSessionToken(sessionPayload);
      setSessionCookie(req, res, token);
      res.json({
        token,
        username: sessionPayload.username,
        role: sessionPayload.role,
        name: sessionPayload.name,
        staff,
      });
      return;
    }

    // 3. Auto-claim only if completely unconfigured (e.g. fresh container without .env or hashes)
    if (!hasEnvAdminConfigured() && !store.some((c) => c.role === 'SUPER_ADMIN')) {
      if (username.length >= 2 && password.length >= 4) {
        const { salt, hash } = hashPassword(password);
        saveCredentialStore([
          ...store.filter((c) => c.username !== username),
          {
            username,
            name: 'Owner / Super Admin',
            role: 'SUPER_ADMIN',
            salt,
            hash,
            createdAt: new Date().toISOString(),
          },
        ]);
        const staff = findOrCreateStaffProfile(data, username, 'Owner / Super Admin', 'SUPER_ADMIN');
        const sessionPayload: SessionPayload = {
          username,
          role: 'SUPER_ADMIN',
          name: staff.name,
          exp: Date.now() + SESSION_TTL_MS,
        };
        const token = signSessionToken(sessionPayload);
        setSessionCookie(req, res, token);
        res.json({
          token,
          username: sessionPayload.username,
          role: sessionPayload.role,
          name: sessionPayload.name,
          staff,
        });
        return;
      }
    }

    res.status(401).json({ error: 'Incorrect username or password. Please verify and try again.' });
  });

  app.post('/api/admin/logout', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/admin/session', requireAdminSession, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = getActorFromReq(req);
    const currentSession = (req as AuthenticatedRequest).staffSession!;
    const refreshedPayload: SessionPayload = {
      username: actor.username,
      role: actor.role,
      name: actor.profile?.name || currentSession.name,
      exp: Date.now() + SESSION_TTL_MS,
    };
    const token = signSessionToken(refreshedPayload);
    setSessionCookie(req, res, token);
    res.json({
      token,
      staff: actor.profile || refreshedPayload,
    });
  });

  // Full Admin Operational State (ETag + versioned JSON cache)
  app.get('/api/admin/state', requireAdminSession, (req, res) => {
    const data = loadDatabase();
    if (releaseExpiredStationsInMemory(data)) {
      saveDatabase(data);
    }
    const actor = getActorFromReq(req);
    const cacheKey = actor.role;
    const etag = `"adm-${cacheKey}-v${dbVersion}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    const cached = adminStateCache.get(cacheKey);
    if (!cached || cached.version !== dbVersion) {
      const hasOps = hasOperationalData(data);
      adminStateCache.set(cacheKey, {
        version: dbVersion,
        payload: JSON.stringify({
          isFreshEmptySeed: !hasOps,
          publicSettings: data.publicSettings,
          adminSettings: data.adminSettings,
          stations: [...data.stations].sort((a, b) => a.stationNumber - b.stationNumber),
          games: data.games,
          products: data.products,
          availabilitySlots: data.availabilitySlots,
          mediaGallery: data.mediaGallery,
          bookings: data.bookings,
          customers: data.customers,
          invoices: data.invoices,
          inventoryTransactions: data.inventoryTransactions,
          cashMovements: data.cashMovements,
          businessDays: data.businessDays,
          staffList: actor.role === 'SUPER_ADMIN' ? data.staffList : [],
          activityLogs:
            actor.role === 'SUPER_ADMIN' || actor.role === 'MANAGER' ? data.activityLogs : [],
        }),
      });
    }
    res.type('application/json').send(adminStateCache.get(cacheKey)!.payload);
  });

  // Auto-restore operational state (running stations, bookings, invoices, cash, shifts) when server boots empty after redeploy/restart
  app.post('/api/admin/vault/restore', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const current = loadDatabase();
    const force = Boolean(req.body?.force) && actor.role === 'SUPER_ADMIN';
    if (hasOperationalData(current) && !force) {
      res.json({
        restored: false,
        isFreshEmptySeed: false,
        publicSettings: current.publicSettings,
        adminSettings: current.adminSettings,
        stations: [...current.stations].sort((a, b) => a.stationNumber - b.stationNumber),
        games: current.games,
        products: current.products,
        availabilitySlots: current.availabilitySlots,
        mediaGallery: current.mediaGallery,
        bookings: current.bookings,
        customers: current.customers,
        invoices: current.invoices,
        inventoryTransactions: current.inventoryTransactions,
        cashMovements: current.cashMovements,
        businessDays: current.businessDays,
        staffList: actor.role === 'SUPER_ADMIN' ? current.staffList : [],
        activityLogs:
          actor.role === 'SUPER_ADMIN' || actor.role === 'MANAGER' ? current.activityLogs : [],
      });
      return;
    }

    const incoming = (req.body?.snapshot || {}) as Partial<PersistedDatabase>;
    const hydrated = hydratePersistedDatabase({
      ...incoming,
      staffList: current.staffList,
    });
    if (!hasOperationalData(hydrated)) {
      res.status(400).json({ error: 'Snapshot contains no operational records to restore.' });
      return;
    }
    releaseExpiredStationsInMemory(hydrated);
    appendActivityLog(
      hydrated,
      actor.username,
      actor.role,
      'AUTO_RESTORE_VAULT',
      'system',
      'vault',
      'Automatically restored active stations, invoices, and daily register after server restart/redeploy.'
    );
    saveDatabase(hydrated);
    res.json({
      restored: true,
      isFreshEmptySeed: false,
      publicSettings: hydrated.publicSettings,
      adminSettings: hydrated.adminSettings,
      stations: [...hydrated.stations].sort((a, b) => a.stationNumber - b.stationNumber),
      games: hydrated.games,
      products: hydrated.products,
      availabilitySlots: hydrated.availabilitySlots,
      mediaGallery: hydrated.mediaGallery,
      bookings: hydrated.bookings,
      customers: hydrated.customers,
      invoices: hydrated.invoices,
      inventoryTransactions: hydrated.inventoryTransactions,
      cashMovements: hydrated.cashMovements,
      businessDays: hydrated.businessDays,
      staffList: actor.role === 'SUPER_ADMIN' ? hydrated.staffList : [],
      activityLogs:
        actor.role === 'SUPER_ADMIN' || actor.role === 'MANAGER' ? hydrated.activityLogs : [],
    });
  });

  // Start station session
  app.post('/api/admin/stations/:id/start', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    if (!hasStaffPermission(actor.profile, actor.role, 'stations') && !hasStaffPermission(actor.profile, actor.role, 'pos')) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    const data = loadDatabase();
    if (releaseExpiredStationsInMemory(data)) {
      saveDatabase(data);
    }
    const station = data.stations.find((s) => s.id === req.params.id);
    if (!station) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }

    const existingBookingId = typeof req.body?.existingBookingId === 'string' ? req.body.existingBookingId : '';
    const existingBooking = existingBookingId
      ? data.bookings.find((b) => b.id === existingBookingId)
      : undefined;

    if (station.status === 'RUNNING' || station.status === 'PAUSED' || station.status === 'COMPLETED') {
      res.status(409).json({
        error: `${station.name} is currently occupied (${station.status}). Complete or checkout the active session first.`,
      });
      return;
    }
    if (station.status === 'MAINTENANCE') {
      res.status(409).json({ error: `${station.name} is marked as MAINTENANCE.` });
      return;
    }
    if (
      station.status === 'RESERVED' &&
      station.currentBookingId &&
      existingBooking?.id !== station.currentBookingId
    ) {
      res.status(409).json({ error: `${station.name} is reserved for another booking.` });
      return;
    }

    const customerName = String(req.body?.customerName || 'Walk-in Customer').trim();
    const customerPhone = String(req.body?.customerPhone || 'Walk-in').trim();
    const gameId = String(req.body?.gameId || '').trim();
    const durationMinutes = Math.max(0, Number(req.body?.durationMinutes) || 0);
    const isUnlimited = Boolean(req.body?.isUnlimited);
    const depositAmount = Math.max(0, Number(req.body?.depositAmount) || 0);

    const game = data.games.find((g) => g.id === gameId);
    if (!game) {
      res.status(400).json({ error: 'Selected game not found.' });
      return;
    }

    const nowMs = Date.now();
    const today = getTodayDateStr();
    const customer = upsertCustomerInMemory(data, customerName, customerPhone);
    const bookingId = existingBooking?.id || generateId('bk');
    const bookingCode = existingBooking?.bookingCode || generateCode('AGZ');
    const tokenNumber = existingBooking?.tokenNumber || generateCode('TKN');
    const initialCharge = calculateBookedGamingCharge(
      durationMinutes,
      isUnlimited,
      data.publicSettings.halfHourRate,
      data.publicSettings.hourlyRate
    );
    const startTimeSlot = existingBooking?.startTimeSlot || new Date(nowMs).toTimeString().slice(0, 5);
    const effectiveDeposit = existingBooking ? existingBooking.depositAmount : depositAmount;

    const bookingPayload: Booking = {
      id: bookingId,
      bookingCode,
      tokenNumber,
      source: existingBooking?.source || 'WALKIN_POS',
      customerId: customer.id,
      customerName,
      customerPhone,
      stationId: station.id,
      stationNumber: station.stationNumber,
      gameId: game.id,
      gameName: game.name,
      bookingDate: existingBooking?.bookingDate || today,
      startTimeSlot,
      durationMinutes,
      isUnlimited,
      specialRequest: existingBooking?.specialRequest || '',
      status: 'RUNNING',
      depositAmount: effectiveDeposit,
      hourlyRate: data.publicSettings.hourlyRate,
      gamingCharge: initialCharge,
      paymentStatus: effectiveDeposit > 0 ? 'PARTIAL' : 'UNPAID',
      startedAtMs: nowMs,
      pausedAtMs: 0,
      accumulatedPausedMs: 0,
      extendedMinutes: 0,
      alarmAcknowledged: false,
      staffEmail: actor.username,
      createdAt: existingBooking?.createdAt || nowMs,
      updatedAt: nowMs,
    };

    if (existingBooking) {
      const idx = data.bookings.findIndex((b) => b.id === existingBooking.id);
      if (idx >= 0) data.bookings[idx] = bookingPayload;
    } else {
      data.bookings.unshift(bookingPayload);
    }

    station.status = 'RUNNING';
    station.currentBookingId = bookingId;
    station.selectedGameId = game.id;
    station.selectedGameName = game.name;
    station.startedAtMs = nowMs;
    station.pausedAtMs = 0;
    station.accumulatedPausedMs = 0;
    station.bookedDurationMinutes = durationMinutes;
    station.isUnlimited = isUnlimited;
    station.hourlyRate = data.publicSettings.hourlyRate;
    station.alarmAcknowledged = false;
    station.updatedAt = nowMs;

    const slotId = `slot_${bookingId}`;
    const slotObj: AvailabilitySlot = {
      id: slotId,
      bookingId,
      stationId: station.id,
      bookingDate: today,
      startTimeSlot,
      durationMinutes: durationMinutes > 0 ? durationMinutes + CRASH_BUFFER_MINUTES : 120,
      status: 'RUNNING',
      updatedAt: nowMs,
    };
    const slotIdx = data.availabilitySlots.findIndex((s) => s.id === slotId);
    if (slotIdx >= 0) data.availabilitySlots[slotIdx] = slotObj;
    else data.availabilitySlots.push(slotObj);

    if (!existingBooking && depositAmount > 0) {
      data.cashMovements.unshift({
        id: generateId('mov'),
        businessDate: today,
        type: 'SALE_CASH',
        amount: depositAmount,
        description: `Advance deposit for ${tokenNumber} (${station.name})`,
        referenceId: bookingId,
        staffEmail: actor.username,
        createdAt: nowMs,
      });
    }

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'START_SESSION',
      'station',
      station.id,
      `Started ${station.name} for ${customerName} (${game.name}, ${isUnlimited ? 'Unlimited' : `${durationMinutes}m`})`
    );
    saveDatabase(data);
    res.json({ booking: bookingPayload });
  });

  // Pause station session
  app.post('/api/admin/stations/:id/pause', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const station = data.stations.find((s) => s.id === req.params.id);
    if (!station) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }
    if (station.status !== 'RUNNING') {
      res.json({ ok: true });
      return;
    }
    const nowMs = Date.now();
    station.status = 'PAUSED';
    station.pausedAtMs = nowMs;
    station.updatedAt = nowMs;
    const booking = data.bookings.find((b) => b.id === station.currentBookingId);
    if (booking) {
      booking.status = 'PAUSED';
      booking.pausedAtMs = nowMs;
      booking.updatedAt = nowMs;
    }
    appendActivityLog(data, actor.username, actor.role, 'PAUSE_SESSION', 'station', station.id, `Paused ${station.name}`);
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Resume station session
  app.post('/api/admin/stations/:id/resume', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const station = data.stations.find((s) => s.id === req.params.id);
    if (!station) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }
    if (station.status !== 'PAUSED') {
      res.json({ ok: true });
      return;
    }
    const nowMs = Date.now();
    const pausedDuration = station.pausedAtMs ? Math.max(0, nowMs - station.pausedAtMs) : 0;
    const newAccumulated = (station.accumulatedPausedMs || 0) + pausedDuration;
    station.status = 'RUNNING';
    station.pausedAtMs = 0;
    station.accumulatedPausedMs = newAccumulated;
    station.updatedAt = nowMs;
    const booking = data.bookings.find((b) => b.id === station.currentBookingId);
    if (booking) {
      booking.status = 'RUNNING';
      booking.pausedAtMs = 0;
      booking.accumulatedPausedMs = newAccumulated;
      booking.updatedAt = nowMs;
    }
    appendActivityLog(data, actor.username, actor.role, 'RESUME_SESSION', 'station', station.id, `Resumed ${station.name}`);
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Extend station session
  app.post('/api/admin/stations/:id/extend', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const station = data.stations.find((s) => s.id === req.params.id);
    if (!station) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }
    const extraMinutes = Math.max(1, Number(req.body?.extraMinutes) || 30);
    const newDuration = (station.bookedDurationMinutes || 0) + extraMinutes;
    const newCharge = calculateBookedGamingCharge(
      newDuration,
      false,
      data.publicSettings.halfHourRate,
      data.publicSettings.hourlyRate
    );
    const nowMs = Date.now();
    const nextStatus = station.status === 'COMPLETED' ? 'RUNNING' : station.status;
    station.status = nextStatus;
    station.bookedDurationMinutes = newDuration;
    station.isUnlimited = false;
    station.alarmAcknowledged = false;
    station.updatedAt = nowMs;

    const booking = data.bookings.find((b) => b.id === station.currentBookingId);
    if (booking) {
      booking.status = nextStatus as Booking['status'];
      booking.durationMinutes = newDuration;
      booking.isUnlimited = false;
      booking.gamingCharge = newCharge;
      booking.extendedMinutes = (booking.extendedMinutes || 0) + extraMinutes;
      booking.alarmAcknowledged = false;
      booking.updatedAt = nowMs;
    }

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'EXTEND_SESSION',
      'station',
      station.id,
      `Extended ${station.name} by ${extraMinutes} min (Total ${newDuration} min)`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Acknowledge time completed alarm
  app.post('/api/admin/stations/:id/acknowledge', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const station = data.stations.find((s) => s.id === req.params.id);
    if (!station) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }
    const nowMs = Date.now();
    station.alarmAcknowledged = true;
    station.updatedAt = nowMs;
    const booking = data.bookings.find((b) => b.id === station.currentBookingId);
    if (booking) {
      booking.alarmAcknowledged = true;
      booking.updatedAt = nowMs;
    }
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'ACKNOWLEDGE_ALARM',
      'station',
      station.id,
      `Acknowledged time completed alarm on ${station.name}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Stop station for checkout & compute billable charge
  app.post('/api/admin/stations/:id/stop', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const station = data.stations.find((s) => s.id === req.params.id);
    if (!station) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }
    const nowMs = Date.now();
    const elapsedActiveMs = getElapsedActiveMs(station, nowMs);
    const finalCharge = calculateBillableGamingCharge(
      elapsedActiveMs,
      station.bookedDurationMinutes,
      station.isUnlimited,
      data.publicSettings.halfHourRate,
      data.publicSettings.hourlyRate,
      data.adminSettings.billingRoundingPolicy
    );

    station.status = 'COMPLETED';
    station.pausedAtMs = nowMs;
    station.alarmAcknowledged = true;
    station.updatedAt = nowMs;

    const booking = data.bookings.find((b) => b.id === station.currentBookingId);
    if (booking) {
      booking.status = 'COMPLETED';
      booking.endedAtMs = nowMs;
      booking.gamingCharge = finalCharge;
      booking.alarmAcknowledged = true;
      booking.updatedAt = nowMs;
    }

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'STOP_SESSION',
      'station',
      station.id,
      `Stopped ${station.name} for checkout. Calculated gaming charge: ৳${finalCharge}`
    );
    saveDatabase(data);
    res.json({ finalCharge });
  });

  // Toggle station maintenance
  app.post('/api/admin/stations/:id/maintenance', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const station = data.stations.find((s) => s.id === req.params.id);
    if (!station) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }
    if (station.status === 'RUNNING' || station.status === 'PAUSED') {
      res.status(409).json({ error: 'Cannot place an active running station into maintenance.' });
      return;
    }
    const nextStatus = station.status === 'MAINTENANCE' ? 'AVAILABLE' : 'MAINTENANCE';
    station.status = nextStatus;
    station.updatedAt = Date.now();
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'TOGGLE_MAINTENANCE',
      'station',
      station.id,
      `Set ${station.name} status to ${nextStatus}`
    );
    saveDatabase(data);
    res.json({ ok: true, status: nextStatus });
  });

  // Move / change active session to another FREE station
  app.post('/api/admin/stations/:id/move', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    if (!hasStaffPermission(actor.profile, actor.role, 'stations') && !hasStaffPermission(actor.profile, actor.role, 'pos')) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    const data = loadDatabase();
    if (releaseExpiredStationsInMemory(data)) {
      saveDatabase(data);
    }
    const source = data.stations.find((s) => s.id === req.params.id);
    const targetStationId = String(req.body?.targetStationId || '').trim();
    const target = data.stations.find((s) => s.id === targetStationId);

    if (!source || !target) {
      res.status(404).json({ error: 'Source or target station not found.' });
      return;
    }
    if (source.id === target.id) {
      res.status(400).json({ error: 'Please pick a different station.' });
      return;
    }
    if (source.status !== 'RUNNING' && source.status !== 'PAUSED') {
      res.status(409).json({ error: `${source.name} has no active running or paused session to move.` });
      return;
    }
    if (target.status !== 'AVAILABLE') {
      res.status(409).json({ error: `${target.name} is not free right now (${target.status}).` });
      return;
    }

    const nowMs = Date.now();
    target.status = source.status;
    target.currentBookingId = source.currentBookingId;
    target.selectedGameId = source.selectedGameId;
    target.selectedGameName = source.selectedGameName;
    target.startedAtMs = source.startedAtMs;
    target.pausedAtMs = source.pausedAtMs;
    target.accumulatedPausedMs = source.accumulatedPausedMs;
    target.bookedDurationMinutes = source.bookedDurationMinutes;
    target.isUnlimited = source.isUnlimited;
    target.hourlyRate = source.hourlyRate;
    target.alarmAcknowledged = source.alarmAcknowledged;
    target.updatedAt = nowMs;

    const booking = data.bookings.find((b) => b.id === source.currentBookingId);
    if (booking) {
      booking.stationId = target.id;
      booking.stationNumber = target.stationNumber;
      booking.updatedAt = nowMs;

      const slot = data.availabilitySlots.find((sl) => sl.id === `slot_${booking.id}`);
      if (slot) {
        slot.stationId = target.id;
        slot.updatedAt = nowMs;
      }

      const masterInvoice = data.invoices.find(
        (inv) => inv.bookingId === booking.id && inv.paymentStatus !== 'REFUNDED'
      );
      if (masterInvoice) {
        masterInvoice.stationNumber = target.stationNumber;
        const gamingItem = masterInvoice.items.find((it) => it.type === 'GAMING');
        if (gamingItem) {
          gamingItem.name = `${target.name} — ${target.selectedGameName || booking.gameName || 'PlayStation Session'}`;
        }
      }
    }

    source.status = 'AVAILABLE';
    source.currentBookingId = '';
    source.selectedGameId = '';
    source.selectedGameName = '';
    source.startedAtMs = 0;
    source.pausedAtMs = 0;
    source.accumulatedPausedMs = 0;
    source.bookedDurationMinutes = 0;
    source.isUnlimited = false;
    source.alarmAcknowledged = true;
    source.updatedAt = nowMs;

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'MOVE_STATION',
      'station',
      target.id,
      `Moved active session from ${source.name} to ${target.name} (${booking?.customerName || 'Player'})`
    );
    saveDatabase(data);
    res.json({ ok: true, targetStationId: target.id });
  });

  // Cancel & refund disabled: early departures pay full booked session charge
  app.post('/api/admin/stations/:id/cancel-refund', requireAdminSession, (_req, res) => {
    res.status(403).json({
      error: 'Cancel & refund is disabled. Full session payment applies even if a player leaves early.',
    });
  });

  // Finish session early & free station with ZERO refund (full payment kept)
  app.post('/api/admin/stations/:id/complete-free', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    if (!hasStaffPermission(actor.profile, actor.role, 'stations') && !hasStaffPermission(actor.profile, actor.role, 'pos')) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    const data = loadDatabase();
    const station = data.stations.find((s) => s.id === req.params.id);
    if (!station) {
      res.status(404).json({ error: 'Station not found.' });
      return;
    }
    if (station.status !== 'RUNNING' && station.status !== 'PAUSED' && station.status !== 'COMPLETED') {
      res.status(409).json({ error: `${station.name} is already free.` });
      return;
    }

    const nowMs = Date.now();
    const booking = data.bookings.find((b) => b.id === station.currentBookingId);
    const fullCharge =
      booking?.prepaidGamingAmount && booking.prepaidGamingAmount > 0
        ? booking.prepaidGamingAmount
        : calculateBillableGamingCharge(
            getElapsedActiveMs(station, nowMs),
            station.bookedDurationMinutes,
            station.isUnlimited,
            data.publicSettings.halfHourRate,
            data.publicSettings.hourlyRate,
            data.adminSettings.billingRoundingPolicy
          );

    if (booking) {
      booking.status = 'COMPLETED';
      booking.endedAtMs = nowMs;
      booking.gamingCharge = Math.max(booking.gamingCharge || 0, fullCharge);
      booking.alarmAcknowledged = true;
      booking.updatedAt = nowMs;
      data.availabilitySlots = data.availabilitySlots.filter(
        (sl) => sl.id !== `slot_${booking.id}`
      );
    }

    station.status = 'AVAILABLE';
    station.currentBookingId = '';
    station.selectedGameId = '';
    station.selectedGameName = '';
    station.startedAtMs = 0;
    station.pausedAtMs = 0;
    station.accumulatedPausedMs = 0;
    station.bookedDurationMinutes = 0;
    station.isUnlimited = false;
    station.alarmAcknowledged = true;
    station.updatedAt = nowMs;

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'FINISH_EARLY_NO_REFUND',
      'station',
      station.id,
      `Freed ${station.name} early (No Refund — Full ৳${fullCharge} retained)`
    );
    saveDatabase(data);

    res.json({
      ok: true,
      fullCharge,
    });
  });

  // POS Checkout
  app.post('/api/admin/pos/checkout', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    if (!hasStaffPermission(actor.profile, actor.role, 'pos')) {
      res.status(403).json({ error: 'POS permission required.' });
      return;
    }

    const data = loadDatabase();
    if (releaseExpiredStationsInMemory(data)) {
      saveDatabase(data);
    }
    const customerName = String(req.body?.customerName || 'Walk-in Customer').trim() || 'Walk-in Customer';
    const customerPhone = String(req.body?.customerPhone || '').trim();
    const stationId = typeof req.body?.stationId === 'string' ? req.body.stationId : '';
    const bookingId = typeof req.body?.bookingId === 'string' ? req.body.bookingId : '';
    const gamingCharge = Math.max(0, Math.round(Number(req.body?.gamingCharge) || 0));
    const discountAmount = Math.max(0, Math.round(Number(req.body?.discountAmount) || 0));
    const amountReceived = Math.max(0, Math.round(Number(req.body?.amountReceived) || 0));
    const mobileAmount = Math.max(0, Math.round(Number(req.body?.mobileAmount) || 0));
    const paymentMethod = (req.body?.paymentMethod || 'CASH') as PaymentMethod;
    const rawCartItems = Array.isArray(req.body?.cartItems)
      ? (req.body.cartItems as { productId: string; quantity: number }[])
      : [];

    const station = stationId ? data.stations.find((s) => s.id === stationId) : undefined;
    const booking = bookingId ? data.bookings.find((b) => b.id === bookingId) : undefined;
    const keepActiveStationRunning = Boolean(req.body?.keepActiveStationRunning);
    const rawStartGame = req.body?.startGameSession as
      | { gameId?: string; durationMinutes?: number; isUnlimited?: boolean }
      | undefined;
    const startingNewSession = Boolean(
      rawStartGame &&
        rawStartGame.gameId &&
        station &&
        station.status === 'AVAILABLE' &&
        !booking
    );
    const startGameObj = startingNewSession
      ? data.games.find((g) => g.id === String(rawStartGame?.gameId || '').trim())
      : undefined;
    if (startingNewSession && !startGameObj) {
      res.status(400).json({ error: 'Selected game not found.' });
      return;
    }

    const resolvedCart: { product: Product; quantity: number }[] = [];
    for (const line of rawCartItems) {
      const qty = Math.max(0, Math.round(Number(line.quantity) || 0));
      if (qty <= 0) continue;
      const prod = data.products.find((p) => p.id === line.productId);
      if (!prod) {
        res.status(400).json({ error: `Product not found (${line.productId}).` });
        return;
      }
      if (prod.stockQuantity < qty) {
        res.status(409).json({
          error: `Insufficient stock for ${prod.name}. Available: ${prod.stockQuantity}`,
        });
        return;
      }
      resolvedCart.push({ product: prod, quantity: qty });
    }

    const items: InvoiceItem[] = [];
    if (gamingCharge > 0 && station) {
      items.push({
        type: 'GAMING',
        refId: booking?.id || station.id,
        name: `${station.name} — ${
          startGameObj?.name || station.selectedGameName || 'PlayStation Session'
        }`,
        qty: 1,
        unitPrice: gamingCharge,
        total: gamingCharge,
      });
    }

    let foodCharge = 0;
    for (const item of resolvedCart) {
      const lineTotal = Math.round(item.product.price * item.quantity);
      foodCharge += lineTotal;
      items.push({
        type: 'PRODUCT',
        refId: item.product.id,
        name: item.product.name,
        qty: item.quantity,
        unitPrice: item.product.price,
        total: lineTotal,
      });
    }

    if (items.length === 0) {
      res.status(400).json({ error: 'Cannot generate an empty invoice.' });
      return;
    }

    const subtotal = Math.round(gamingCharge + foodCharge);
    const safeDiscount = Math.min(subtotal, discountAmount);
    const grandTotal = Math.max(0, subtotal - safeDiscount);
    const depositAlreadyPaid = booking?.depositAmount || 0;
    const netPayable = Math.max(0, grandTotal - depositAlreadyPaid);

    const changeReturned =
      paymentMethod === 'CASH' || paymentMethod === 'MIXED'
        ? Math.max(0, amountReceived - netPayable)
        : 0;
    const appliedTowardBill = Math.min(amountReceived, netPayable);
    const outstandingBalance = Math.max(0, netPayable - appliedTowardBill);
    const paymentStatus: Invoice['paymentStatus'] =
      outstandingBalance === 0
        ? 'PAID'
        : appliedTowardBill > 0 || depositAlreadyPaid > 0
        ? 'PARTIAL'
        : 'UNPAID';

    const cleanPhone = customerPhone || 'Walk-in';
    let customer: Customer | undefined;
    if (booking?.customerId) {
      customer = data.customers.find((c) => c.id === booking.customerId);
    }
    if (!customer && customerPhone) {
      customer = upsertCustomerInMemory(data, customerName, cleanPhone);
    }

    const today = getTodayDateStr();
    const nowMs = Date.now();
    const invoiceId = generateId('inv');
    const invoiceNumber = generateCode('INV');

    let startedBooking: Booking | undefined;
    if (startingNewSession && station && startGameObj) {
      const startDuration = Math.max(0, Number(rawStartGame?.durationMinutes) || 0);
      const startUnlimited = Boolean(rawStartGame?.isUnlimited);
      const newBookingId = generateId('bk');
      const newBookingCode = generateCode('AGZ');
      const newTokenNumber = generateCode('TKN');
      const startTimeSlot = new Date(nowMs).toTimeString().slice(0, 5);
      const ensuredCustomer =
        customer || upsertCustomerInMemory(data, customerName, cleanPhone);
      customer = ensuredCustomer;

      startedBooking = {
        id: newBookingId,
        bookingCode: newBookingCode,
        tokenNumber: newTokenNumber,
        source: 'WALKIN_POS',
        customerId: ensuredCustomer.id,
        customerName,
        customerPhone: cleanPhone,
        stationId: station.id,
        stationNumber: station.stationNumber,
        gameId: startGameObj.id,
        gameName: startGameObj.name,
        bookingDate: today,
        startTimeSlot,
        durationMinutes: startDuration,
        isUnlimited: startUnlimited,
        specialRequest: '',
        status: 'RUNNING',
        depositAmount: 0,
        prepaidGamingAmount: gamingCharge,
        hourlyRate: data.publicSettings.hourlyRate,
        gamingCharge,
        paymentStatus: outstandingBalance === 0 ? 'PAID' : 'PARTIAL',
        startedAtMs: nowMs,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        extendedMinutes: 0,
        alarmAcknowledged: false,
        staffEmail: actor.username,
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      data.bookings.unshift(startedBooking);

      station.status = 'RUNNING';
      station.currentBookingId = newBookingId;
      station.selectedGameId = startGameObj.id;
      station.selectedGameName = startGameObj.name;
      station.startedAtMs = nowMs;
      station.pausedAtMs = 0;
      station.accumulatedPausedMs = 0;
      station.bookedDurationMinutes = startDuration;
      station.isUnlimited = startUnlimited;
      station.hourlyRate = data.publicSettings.hourlyRate;
      station.alarmAcknowledged = false;
      station.updatedAt = nowMs;

      data.availabilitySlots.push({
        id: `slot_${newBookingId}`,
        bookingId: newBookingId,
        stationId: station.id,
        bookingDate: today,
        startTimeSlot,
        durationMinutes: startDuration > 0 ? startDuration + CRASH_BUFFER_MINUTES : 120,
        status: 'RUNNING',
        updatedAt: nowMs,
      });
    }

    const activeOrStartedBooking = booking || startedBooking;

    const existingMasterInvoice =
      booking && !startingNewSession
        ? data.invoices.find(
            (inv) => inv.bookingId === booking.id && inv.paymentStatus !== 'REFUNDED'
          )
        : undefined;

    let targetInvoice: Invoice;
    let previousPaidTotal = 0;

    if (existingMasterInvoice) {
      previousPaidTotal = existingMasterInvoice.grandTotal;
      const mergedItems = [...existingMasterInvoice.items];
      for (const newItem of items) {
        if (newItem.type === 'PRODUCT') {
          const existingLine = mergedItems.find(
            (line) => line.type === 'PRODUCT' && line.refId === newItem.refId
          );
          if (existingLine) {
            existingLine.qty += newItem.qty;
            existingLine.total += newItem.total;
          } else {
            mergedItems.push(newItem);
          }
        } else if (newItem.type === 'GAMING') {
          const existingGamingLine = mergedItems.find((line) => line.type === 'GAMING');
          if (existingGamingLine) {
            existingGamingLine.total += newItem.total;
            existingGamingLine.unitPrice += newItem.total;
          } else {
            mergedItems.push(newItem);
          }
        }
      }

      existingMasterInvoice.items = mergedItems;
      existingMasterInvoice.gamingCharge += gamingCharge;
      existingMasterInvoice.foodCharge += foodCharge;
      existingMasterInvoice.discountAmount += safeDiscount;
      existingMasterInvoice.subtotal += subtotal;
      existingMasterInvoice.grandTotal += grandTotal;
      existingMasterInvoice.amountReceived += amountReceived;
      existingMasterInvoice.changeReturned += changeReturned;
      existingMasterInvoice.outstandingBalance = Math.max(
        0,
        existingMasterInvoice.outstandingBalance + outstandingBalance
      );
      existingMasterInvoice.paymentStatus =
        existingMasterInvoice.outstandingBalance === 0 ? 'PAID' : 'PARTIAL';
      targetInvoice = existingMasterInvoice;
    } else {
      const invoice: Invoice = {
        id: invoiceId,
        invoiceNumber,
        businessDate: today,
        ...(activeOrStartedBooking?.id ? { bookingId: activeOrStartedBooking.id } : {}),
        ...(activeOrStartedBooking?.tokenNumber
          ? { tokenNumber: activeOrStartedBooking.tokenNumber }
          : {}),
        ...(customer?.id ? { customerId: customer.id } : {}),
        customerName,
        customerPhone: cleanPhone,
        ...(station?.stationNumber ? { stationNumber: station.stationNumber } : {}),
        gamingCharge,
        foodCharge,
        discountAmount: safeDiscount,
        subtotal,
        grandTotal,
        amountReceived,
        changeReturned,
        outstandingBalance,
        refundedAmount: 0,
        paymentMethod,
        paymentStatus,
        items,
        staffEmail: actor.username,
        createdAt: nowMs,
      };
      data.invoices.unshift(invoice);
      targetInvoice = invoice;
    }

    const refInvoiceId = targetInvoice.id;
    const refInvoiceNumber = targetInvoice.invoiceNumber;

    for (const item of resolvedCart) {
      const prevStock = item.product.stockQuantity;
      const newStock = Math.max(0, prevStock - item.quantity);
      item.product.stockQuantity = newStock;
      item.product.updatedAt = nowMs;
      data.inventoryTransactions.unshift({
        id: generateId('invtx'),
        productId: item.product.id,
        productName: item.product.name,
        type: 'SALE',
        quantityDelta: -item.quantity,
        previousStock: prevStock,
        newStock,
        invoiceId: refInvoiceId,
        note: `POS Sale (${refInvoiceNumber})`,
        staffEmail: actor.username,
        createdAt: nowMs,
      });
    }

    if (appliedTowardBill > 0) {
      if (paymentMethod === 'CASH') {
        data.cashMovements.unshift({
          id: generateId('mov'),
          businessDate: today,
          type: 'SALE_CASH',
          amount: appliedTowardBill,
          description: existingMasterInvoice
            ? `Mid-Game Add-on Cash (${refInvoiceNumber})`
            : `POS Cash Payment (${refInvoiceNumber})`,
          referenceId: refInvoiceId,
          staffEmail: actor.username,
          createdAt: nowMs,
        });
      } else if (paymentMethod === 'MOBILE') {
        data.cashMovements.unshift({
          id: generateId('mov'),
          businessDate: today,
          type: 'SALE_MOBILE',
          amount: appliedTowardBill,
          description: `POS Mobile Payment (${refInvoiceNumber})`,
          referenceId: refInvoiceId,
          staffEmail: actor.username,
          createdAt: nowMs,
        });
      } else if (paymentMethod === 'MIXED') {
        const mobileApplied = Math.min(appliedTowardBill, mobileAmount);
        const cashApplied = Math.max(0, appliedTowardBill - mobileApplied);
        if (cashApplied > 0) {
          data.cashMovements.unshift({
            id: generateId('mov'),
            businessDate: today,
            type: 'SALE_CASH',
            amount: cashApplied,
            description: `POS Mixed Cash Portion (${refInvoiceNumber})`,
            referenceId: refInvoiceId,
            staffEmail: actor.username,
            createdAt: nowMs,
          });
        }
        if (mobileApplied > 0) {
          data.cashMovements.unshift({
            id: generateId('mov'),
            businessDate: today,
            type: 'SALE_MOBILE',
            amount: mobileApplied,
            description: `POS Mixed Mobile Portion (${refInvoiceNumber})`,
            referenceId: refInvoiceId,
            staffEmail: actor.username,
            createdAt: nowMs,
          });
        }
      }
    }

    if (station && !startingNewSession && !keepActiveStationRunning) {
      station.status = 'AVAILABLE';
      station.currentBookingId = '';
      station.selectedGameId = '';
      station.selectedGameName = '';
      station.startedAtMs = 0;
      station.pausedAtMs = 0;
      station.accumulatedPausedMs = 0;
      station.bookedDurationMinutes = 0;
      station.isUnlimited = false;
      station.alarmAcknowledged = true;
      station.updatedAt = nowMs;
    }

    if (booking && !startingNewSession) {
      if (keepActiveStationRunning) {
        if (gamingCharge > 0) {
          booking.prepaidGamingAmount = (booking.prepaidGamingAmount || 0) + gamingCharge;
        }
        booking.updatedAt = nowMs;
      } else {
        booking.status = 'COMPLETED';
        booking.endedAtMs = booking.endedAtMs || nowMs;
        booking.gamingCharge = (booking.prepaidGamingAmount || 0) + gamingCharge;
        booking.depositAmount = 0;
        booking.paymentStatus = outstandingBalance === 0 ? 'PAID' : 'PARTIAL';
        booking.updatedAt = nowMs;
        data.availabilitySlots = data.availabilitySlots.filter(
          (s) => s.id !== `slot_${booking.id}`
        );
      }
    }

    if (customer) {
      if (!existingMasterInvoice) {
        customer.totalVisits = (customer.totalVisits || 0) + 1;
      }
      customer.totalSpent = (customer.totalSpent || 0) + appliedTowardBill;
      customer.outstandingDue = (customer.outstandingDue || 0) + outstandingBalance;
      customer.updatedAt = nowMs;
    }

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'POS_CHECKOUT',
      'invoice',
      refInvoiceId,
      `${existingMasterInvoice ? 'Updated' : 'Issued'} ${refInvoiceNumber} for ${
        targetInvoice.customerName
      } | Session Total: ৳${targetInvoice.grandTotal} | Paid Now: ৳${amountReceived} | Return: ৳${changeReturned}`
    );
    saveDatabase(data);
    res.json({
      invoice: targetInvoice,
      checkoutMeta: {
        isMergedSessionBill: Boolean(existingMasterInvoice),
        previousPaidTotal,
        newlyAddedTotal: netPayable,
        newlyAddedItems: items,
        nowCashGiven: amountReceived,
        nowCashback: changeReturned,
      },
    });
  });

  // Pre-booking acceptance, status updates, and rescheduling
  app.post('/api/admin/bookings/:id/accept', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const booking = data.bookings.find((b) => b.id === req.params.id);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found.' });
      return;
    }
    const depositAmount = Math.max(0, Number(req.body?.depositAmount) || 0);
    const conflict = data.availabilitySlots.some(
      (slot) =>
        slot.bookingId !== booking.id &&
        slot.stationId === booking.stationId &&
        (slot.status === 'CONFIRMED' || slot.status === 'RUNNING') &&
        doSlotsOverlap(
          slot.bookingDate,
          slot.startTimeSlot,
          slot.durationMinutes,
          booking.bookingDate,
          booking.startTimeSlot,
          booking.durationMinutes
        )
    );
    if (conflict) {
      res.status(409).json({
        error: 'Cannot accept: Another confirmed or running booking overlaps this station and time slot.',
      });
      return;
    }

    const nowMs = Date.now();
    booking.status = 'CONFIRMED';
    booking.depositAmount = depositAmount;
    booking.paymentStatus = depositAmount > 0 ? 'PARTIAL' : 'UNPAID';
    booking.staffEmail = actor.username;
    booking.updatedAt = nowMs;

    const slotId = `slot_${booking.id}`;
    const nextSlot: AvailabilitySlot = {
      id: slotId,
      bookingId: booking.id,
      stationId: booking.stationId,
      bookingDate: booking.bookingDate,
      startTimeSlot: booking.startTimeSlot,
      durationMinutes: booking.durationMinutes > 0 ? booking.durationMinutes : 120,
      status: 'CONFIRMED',
      updatedAt: nowMs,
    };
    const slotIdx = data.availabilitySlots.findIndex((s) => s.id === slotId);
    if (slotIdx >= 0) data.availabilitySlots[slotIdx] = nextSlot;
    else data.availabilitySlots.push(nextSlot);

    if (depositAmount > 0) {
      data.cashMovements.unshift({
        id: generateId('mov'),
        businessDate: getTodayDateStr(),
        type: 'SALE_CASH',
        amount: depositAmount,
        description: `Pre-booking deposit (${booking.bookingCode})`,
        referenceId: booking.id,
        staffEmail: actor.username,
        createdAt: nowMs,
      });
    }

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'ACCEPT_PREBOOKING',
      'booking',
      booking.id,
      `Confirmed pre-booking ${booking.bookingCode} for ${booking.customerName}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  app.post('/api/admin/bookings/:id/status', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const booking = data.bookings.find((b) => b.id === req.params.id);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found.' });
      return;
    }
    const newStatus = req.body?.status === 'REJECTED' ? 'REJECTED' : 'CANCELLED';
    booking.status = newStatus;
    booking.staffEmail = actor.username;
    booking.updatedAt = Date.now();
    data.availabilitySlots = data.availabilitySlots.filter((s) => s.id !== `slot_${booking.id}`);
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      `PREBOOKING_${newStatus}`,
      'booking',
      booking.id,
      `Marked booking ${booking.bookingCode} as ${newStatus}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  app.post('/api/admin/bookings/:id/reschedule', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const booking = data.bookings.find((b) => b.id === req.params.id);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found.' });
      return;
    }
    const stationId = String(req.body?.stationId || booking.stationId);
    const stationNumber = Number(req.body?.stationNumber) || booking.stationNumber;
    const bookingDate = String(req.body?.bookingDate || booking.bookingDate);
    const startTimeSlot = String(req.body?.startTimeSlot || booking.startTimeSlot);

    const conflict = data.availabilitySlots.some(
      (slot) =>
        slot.bookingId !== booking.id &&
        slot.stationId === stationId &&
        (slot.status === 'CONFIRMED' || slot.status === 'RUNNING') &&
        doSlotsOverlap(
          slot.bookingDate,
          slot.startTimeSlot,
          slot.durationMinutes,
          bookingDate,
          startTimeSlot,
          booking.durationMinutes
        )
    );
    if (conflict) {
      res.status(409).json({ error: 'The rescheduled slot overlaps with an existing reservation.' });
      return;
    }

    const nowMs = Date.now();
    booking.stationId = stationId;
    booking.stationNumber = stationNumber;
    booking.bookingDate = bookingDate;
    booking.startTimeSlot = startTimeSlot;
    booking.staffEmail = actor.username;
    booking.updatedAt = nowMs;

    const slotId = `slot_${booking.id}`;
    const nextSlot: AvailabilitySlot = {
      id: slotId,
      bookingId: booking.id,
      stationId,
      bookingDate,
      startTimeSlot,
      durationMinutes: booking.durationMinutes > 0 ? booking.durationMinutes : 120,
      status: booking.status === 'CONFIRMED' ? 'CONFIRMED' : 'PENDING',
      updatedAt: nowMs,
    };
    const slotIdx = data.availabilitySlots.findIndex((s) => s.id === slotId);
    if (slotIdx >= 0) data.availabilitySlots[slotIdx] = nextSlot;
    else data.availabilitySlots.push(nextSlot);

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'RESCHEDULE_PREBOOKING',
      'booking',
      booking.id,
      `Rescheduled ${booking.bookingCode} to Station 0${stationNumber} on ${bookingDate} ${startTimeSlot}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Inventory restock / adjustment
  app.post('/api/admin/products/:id/restock', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const product = data.products.find((p) => p.id === req.params.id);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const newStock = Math.max(0, Number(req.body?.newStock) || 0);
    const txType = req.body?.txType === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'RESTOCK';
    const note = String(req.body?.note || `${txType} update`);
    const prev = product.stockQuantity;
    const delta = newStock - prev;
    const nowMs = Date.now();

    product.stockQuantity = newStock;
    product.updatedAt = nowMs;
    data.inventoryTransactions.unshift({
      id: generateId('invtx'),
      productId: product.id,
      productName: product.name,
      type: txType,
      quantityDelta: delta,
      previousStock: prev,
      newStock,
      note,
      staffEmail: actor.username,
      createdAt: nowMs,
    });
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      `INVENTORY_${txType}`,
      'product',
      product.id,
      `${product.name}: ${prev} -> ${newStock} (${note})`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Refund invoice
  app.post('/api/admin/invoices/:id/refund', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const invoice = data.invoices.find((i) => i.id === req.params.id);
    if (!invoice) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    const refundAmount = Math.max(1, Number(req.body?.refundAmount) || 0);
    const reason = String(req.body?.reason || 'Refund').trim();
    const safeRefund = Math.min(invoice.grandTotal - (invoice.refundedAmount || 0), refundAmount);
    if (safeRefund <= 0) {
      res.status(400).json({ error: 'Nothing refundable remaining on this invoice.' });
      return;
    }
    const totalRefunded = (invoice.refundedAmount || 0) + safeRefund;
    invoice.refundedAmount = totalRefunded;
    if (totalRefunded >= invoice.grandTotal) {
      invoice.paymentStatus = 'REFUNDED';
    }
    data.cashMovements.unshift({
      id: generateId('mov'),
      businessDate: getTodayDateStr(),
      type: 'REFUND',
      amount: safeRefund,
      description: `Refund for ${invoice.invoiceNumber}: ${reason}`,
      referenceId: invoice.id,
      staffEmail: actor.username,
      createdAt: Date.now(),
    });
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'ISSUE_REFUND',
      'invoice',
      invoice.id,
      `Refunded ৳${safeRefund} on ${invoice.invoiceNumber} (${reason})`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Collect customer due
  app.post('/api/admin/customers/:id/collect-due', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const customer = data.customers.find((c) => c.id === req.params.id);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }
    const paidAmount = Math.max(1, Number(req.body?.paidAmount) || 0);
    const method = req.body?.method === 'MOBILE' ? 'MOBILE' : 'CASH';
    const safePaid = Math.min(customer.outstandingDue, paidAmount);
    if (safePaid <= 0) {
      res.status(400).json({ error: 'No outstanding due balance to collect.' });
      return;
    }
    const nowMs = Date.now();
    customer.outstandingDue = Math.max(0, customer.outstandingDue - safePaid);
    customer.totalSpent = (customer.totalSpent || 0) + safePaid;
    customer.updatedAt = nowMs;

    data.cashMovements.unshift({
      id: generateId('mov'),
      businessDate: getTodayDateStr(),
      type: method === 'CASH' ? 'DUE_COLLECTION' : 'SALE_MOBILE',
      amount: safePaid,
      description: `Due collection from ${customer.name} (${customer.phone})`,
      referenceId: customer.id,
      staffEmail: actor.username,
      createdAt: nowMs,
    });
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'COLLECT_DUE',
      'customer',
      customer.id,
      `Collected ৳${safePaid} (${method}) from ${customer.name}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Open & close business day
  app.post('/api/admin/business-days/open', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const businessDate = String(req.body?.businessDate || getTodayDateStr());
    const openingCash = Math.max(0, Number(req.body?.openingCash) || 0);
    const nowMs = Date.now();
    const openingTime = new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });

    const record: BusinessDay = {
      id: businessDate,
      businessDate,
      status: 'OPEN',
      openingTime,
      openingCash,
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    const idx = data.businessDays.findIndex((d) => d.businessDate === businessDate);
    if (idx >= 0) data.businessDays[idx] = { ...data.businessDays[idx], ...record };
    else data.businessDays.unshift(record);

    data.cashMovements.unshift({
      id: generateId('mov'),
      businessDate,
      type: 'OPENING',
      amount: openingCash,
      description: `Opening register cash for ${businessDate}`,
      staffEmail: actor.username,
      createdAt: nowMs,
    });
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'OPEN_BUSINESS_DAY',
      'business_day',
      businessDate,
      `Opened business day ${businessDate} with ৳${openingCash}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  app.post('/api/admin/business-days/close', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const snapshot = req.body?.snapshot as DailyReportSnapshot | undefined;
    if (!snapshot || !snapshot.businessDate) {
      res.status(400).json({ error: 'Valid closing report snapshot required.' });
      return;
    }
    const nowMs = Date.now();
    const idx = data.businessDays.findIndex((d) => d.businessDate === snapshot.businessDate);
    const existingDay = idx >= 0 ? data.businessDays[idx] : undefined;
    const closedRecord: BusinessDay = {
      ...(existingDay || {}),
      id: snapshot.businessDate,
      businessDate: snapshot.businessDate,
      status: 'CLOSED',
      openingTime: snapshot.openingTime,
      closingTime: snapshot.closingTime,
      openingCash: snapshot.openingCash,
      expectedClosingCash: snapshot.expectedClosingCash,
      actualClosingCash: snapshot.actualClosingCash,
      cashDifference: snapshot.cashDifference,
      closedByEmail: actor.username,
      reportSnapshot:
        typeof existingDay?.manualDailyTotal === 'number'
          ? {
              ...snapshot,
              calculatedNetSales: snapshot.calculatedNetSales ?? snapshot.netSales,
              manualDailyTotal: existingDay.manualDailyTotal,
              netSales: existingDay.manualDailyTotal,
            }
          : snapshot,
      createdAt: existingDay?.createdAt || nowMs,
      updatedAt: nowMs,
    };
    if (idx >= 0) data.businessDays[idx] = closedRecord;
    else data.businessDays.unshift(closedRecord);

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'CLOSE_BUSINESS_DAY',
      'business_day',
      snapshot.businessDate,
      `Closed business day ${snapshot.businessDate}. Expected Cash: ৳${snapshot.expectedClosingCash}, Actual: ৳${snapshot.actualClosingCash}, Diff: ৳${snapshot.cashDifference}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Edit / move / delete daily manual ledger total for a date (also updates owner profit split)
  app.post('/api/admin/business-days/edit-daily-total', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    if (
      actor.role !== 'SUPER_ADMIN' &&
      !hasStaffPermission(actor.profile, actor.role, 'reports') &&
      !hasStaffPermission(actor.profile, actor.role, 'owners')
    ) {
      res.status(403).json({ error: 'Permission denied to edit daily total.' });
      return;
    }
    const data = loadDatabase();
    const businessDate = String(req.body?.businessDate || getTodayDateStr()).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      res.status(400).json({ error: 'Valid YYYY-MM-DD business date is required.' });
      return;
    }

    const previousBusinessDate =
      typeof req.body?.previousBusinessDate === 'string'
        ? req.body.previousBusinessDate.trim()
        : '';
    if (previousBusinessDate && !/^\d{4}-\d{2}-\d{2}$/.test(previousBusinessDate)) {
      res.status(400).json({ error: 'Valid YYYY-MM-DD previousBusinessDate is required.' });
      return;
    }

    const resetToAuto = Boolean(req.body?.resetToAuto);
    const deleteEntry = Boolean(req.body?.deleteEntry);
    const note = String(req.body?.note || '').trim().slice(0, 140);
    const nowMs = Date.now();

    const clearManualEntryForDate = (targetDate: string) => {
      const targetIdx = data.businessDays.findIndex((d) => d.businessDate === targetDate);
      if (targetIdx < 0) return;
      const existing = data.businessDays[targetIdx];
      delete existing.manualDailyTotal;
      delete existing.manualAdjustmentNote;
      existing.manualUpdatedAt = nowMs;
      existing.manualUpdatedBy = actor.username;
      existing.updatedAt = nowMs;
      if (existing.reportSnapshot) {
        if (typeof existing.reportSnapshot.calculatedNetSales === 'number') {
          existing.reportSnapshot.netSales = existing.reportSnapshot.calculatedNetSales;
        }
        delete existing.reportSnapshot.manualDailyTotal;
      }
      const hasCashOrClosedHistory =
        existing.status === 'CLOSED' ||
        Boolean(existing.reportSnapshot) ||
        data.cashMovements.some((m) => m.businessDate === targetDate);
      if (!hasCashOrClosedHistory) {
        data.businessDays.splice(targetIdx, 1);
      }
    };

    if (deleteEntry || resetToAuto) {
      clearManualEntryForDate(businessDate);
      appendActivityLog(
        data,
        actor.username,
        actor.role,
        deleteEntry ? 'DELETE_LEDGER_ENTRY' : 'RESET_DAILY_TOTAL',
        'business_day',
        businessDate,
        deleteEntry
          ? `Deleted manual ledger entry for ${businessDate}`
          : `Reset daily total for ${businessDate} back to automatic calculation`
      );
      saveDatabase(data);
      res.json({ ok: true });
      return;
    }

    const rawTotal = Number(req.body?.dailyTotal);
    if (!Number.isFinite(rawTotal) || rawTotal < 0) {
      res.status(400).json({ error: 'Daily total income must be 0 or greater.' });
      return;
    }
    const dailyTotal = Math.max(0, Math.round(rawTotal));

    // If the user changed the date on an existing ledger row, clear the old date first
    if (previousBusinessDate && previousBusinessDate !== businessDate) {
      clearManualEntryForDate(previousBusinessDate);
    }

    const idx = data.businessDays.findIndex((d) => d.businessDate === businessDate);
    if (idx >= 0) {
      const existing = data.businessDays[idx];
      existing.manualDailyTotal = dailyTotal;
      existing.manualAdjustmentNote = note;
      existing.manualUpdatedAt = nowMs;
      existing.manualUpdatedBy = actor.username;
      existing.updatedAt = nowMs;
      if (existing.reportSnapshot) {
        if (typeof existing.reportSnapshot.calculatedNetSales !== 'number') {
          existing.reportSnapshot.calculatedNetSales = existing.reportSnapshot.netSales;
        }
        existing.reportSnapshot.manualDailyTotal = dailyTotal;
        existing.reportSnapshot.netSales = dailyTotal;
      }
    } else {
      data.businessDays.unshift({
        id: businessDate,
        businessDate,
        status: 'OPEN',
        openingTime: '10:00 AM',
        openingCash: data.adminSettings.openingCashDefault || 0,
        manualDailyTotal: dailyTotal,
        manualAdjustmentNote: note,
        manualUpdatedAt: nowMs,
        manualUpdatedBy: actor.username,
        createdAt: nowMs,
        updatedAt: nowMs,
      });
    }

    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'EDIT_DAILY_TOTAL',
      'business_day',
      businessDate,
      previousBusinessDate && previousBusinessDate !== businessDate
        ? `Moved & edited daily ledger from ${previousBusinessDate} to ${businessDate}: ৳${dailyTotal}${note ? ` (${note})` : ''}`
        : `Saved manual daily ledger for ${businessDate}: ৳${dailyTotal}${note ? ` (${note})` : ''}`
    );
    saveDatabase(data);
    res.json({ ok: true, dailyTotal });
  });

  // Cash movements (Expense / Adjustment)
  app.post('/api/admin/cash-movements', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const businessDate = String(req.body?.businessDate || getTodayDateStr());
    const type = req.body?.type === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'EXPENSE';
    const amount = Math.max(1, Number(req.body?.amount) || 0);
    const description = String(req.body?.description || '').trim();
    if (!description) {
      res.status(400).json({ error: 'Description is required.' });
      return;
    }
    const id = generateId('mov');
    data.cashMovements.unshift({
      id,
      businessDate,
      type,
      amount,
      description,
      staffEmail: actor.username,
      createdAt: Date.now(),
    });
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      `CASH_${type}`,
      'cash_movement',
      id,
      `${type}: ৳${amount} — ${description}`
    );
    saveDatabase(data);
    res.json({ ok: true, id });
  });

  // Games CRUD
  app.post('/api/admin/games', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const input = req.body as Partial<Game>;
    const id = input.id || generateId('game');
    const nowMs = Date.now();
    const idx = data.games.findIndex((g) => g.id === id);
    const saved: Game = {
      id,
      name: String(input.name || '').trim(),
      category: input.category || 'Action',
      platform: input.platform || 'PS4 / PS5',
      description: String(input.description || '').trim(),
      ageRating: String(input.ageRating || 'E').trim(),
      isKidsFriendly: Boolean(input.isKidsFriendly),
      coverImageUrl: String(input.coverImageUrl || ''),
      isAvailable: input.isAvailable ?? true,
      assignedStationIds: Array.isArray(input.assignedStationIds)
        ? input.assignedStationIds
        : data.stations.map((s) => s.id),
      createdAt: idx >= 0 ? data.games[idx].createdAt : nowMs,
      updatedAt: nowMs,
    };
    if (!saved.name) {
      res.status(400).json({ error: 'Game name is required.' });
      return;
    }
    if (idx >= 0) data.games[idx] = saved;
    else data.games.unshift(saved);
    appendActivityLog(data, actor.username, actor.role, 'SAVE_GAME', 'game', id, `Saved game ${saved.name}`);
    saveDatabase(data);
    res.json({ game: saved });
  });

  app.post('/api/admin/games/:id/toggle', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const game = data.games.find((g) => g.id === req.params.id);
    if (!game) {
      res.status(404).json({ error: 'Game not found.' });
      return;
    }
    game.isAvailable = !game.isAvailable;
    game.updatedAt = Date.now();
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'TOGGLE_GAME',
      'game',
      game.id,
      `${game.isAvailable ? 'Enabled' : 'Disabled'} game ${game.name}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  app.delete('/api/admin/games/:id', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const target = data.games.find((g) => g.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Game not found.' });
      return;
    }
    data.games = data.games.filter((g) => g.id !== req.params.id);
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'DELETE_GAME',
      'game',
      target.id,
      `Deleted game ${target.name}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Products CRUD
  app.post('/api/admin/products', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const input = req.body as Partial<Product>;
    const id = input.id || generateId('prod');
    const nowMs = Date.now();
    const idx = data.products.findIndex((p) => p.id === id);
    const saved: Product = {
      id,
      name: String(input.name || '').trim(),
      category: input.category === 'SNACKS' ? 'SNACKS' : 'DRINKS',
      subCategory: String(input.subCategory || 'Other Beverages').trim(),
      price: Math.max(0, Number(input.price) || 0),
      stockQuantity: Math.max(0, Number(input.stockQuantity) || 0),
      lowStockThreshold: Math.max(0, Number(input.lowStockThreshold) || 5),
      imageUrl: String(input.imageUrl || ''),
      isAvailable: input.isAvailable ?? true,
      createdAt: idx >= 0 ? data.products[idx].createdAt : nowMs,
      updatedAt: nowMs,
    };
    if (!saved.name) {
      res.status(400).json({ error: 'Product name is required.' });
      return;
    }
    if (idx >= 0) data.products[idx] = saved;
    else data.products.unshift(saved);
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'SAVE_PRODUCT',
      'product',
      id,
      `Saved product ${saved.name}`
    );
    saveDatabase(data);
    res.json({ product: saved });
  });

  app.post('/api/admin/products/:id/toggle', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const product = data.products.find((p) => p.id === req.params.id);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    product.isAvailable = !product.isAvailable;
    product.updatedAt = Date.now();
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'TOGGLE_PRODUCT',
      'product',
      product.id,
      `${product.isAvailable ? 'Enabled' : 'Disabled'} product ${product.name}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  app.delete('/api/admin/products/:id', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const target = data.products.find((p) => p.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    data.products = data.products.filter((p) => p.id !== req.params.id);
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'DELETE_PRODUCT',
      'product',
      target.id,
      `Deleted product ${target.name}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Media gallery upload / assign / delete
  app.post('/api/admin/media', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const title = String(req.body?.title || 'Media Asset').trim();
    const category = (req.body?.category || 'OTHER') as MediaAsset['category'];
    const url = String(req.body?.url || '').trim();
    if (!url) {
      res.status(400).json({ error: 'Image URL or data URL is required.' });
      return;
    }
    const id = generateId('media');
    const nowMs = Date.now();
    const asset: MediaAsset = {
      id,
      title,
      category,
      url,
      uploadedByEmail: actor.username,
      createdAt: nowMs,
    };
    data.mediaGallery.unshift(asset);
    if (category === 'LOGO') {
      data.publicSettings.logoUrl = url;
      data.publicSettings.updatedAt = nowMs;
    } else if (category === 'BANNER') {
      data.publicSettings.heroBannerUrl = url;
      data.publicSettings.updatedAt = nowMs;
    }
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'UPLOAD_MEDIA',
      'media_gallery',
      id,
      `Uploaded ${category} asset: ${title}`
    );
    saveDatabase(data);
    res.json({ asset });
  });

  app.post('/api/admin/media/assign', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const target = req.body?.target === 'LOGO' ? 'LOGO' : 'BANNER';
    const url = String(req.body?.url || '').trim();
    const title = String(req.body?.title || '').trim();
    if (!url) {
      res.status(400).json({ error: 'Asset URL is required.' });
      return;
    }
    if (target === 'LOGO') data.publicSettings.logoUrl = url;
    else data.publicSettings.heroBannerUrl = url;
    data.publicSettings.updatedAt = Date.now();
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      `SET_${target}`,
      'settings',
      'public',
      `Updated business ${target.toLowerCase()} from media gallery (${title})`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  app.delete('/api/admin/media/:id', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const target = data.mediaGallery.find((m) => m.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Media asset not found.' });
      return;
    }
    data.mediaGallery = data.mediaGallery.filter((m) => m.id !== req.params.id);
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'DELETE_MEDIA',
      'media_gallery',
      target.id,
      `Deleted media asset ${target.title}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Public & Admin Settings
  app.put('/api/admin/settings/public', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const body = req.body as Partial<PublicSettings>;
    data.publicSettings = {
      ...data.publicSettings,
      ...body,
      halfHourRate: Math.max(0, Number(body.halfHourRate ?? data.publicSettings.halfHourRate) || 50),
      hourlyRate: Math.max(0, Number(body.hourlyRate ?? data.publicSettings.hourlyRate) || 100),
      updatedAt: Date.now(),
    };
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'UPDATE_WEBSITE_SETTINGS',
      'settings',
      'public',
      `Updated website settings, default theme (${data.publicSettings.defaultTheme || 'light'}), and gaming rates (30m: ৳${data.publicSettings.halfHourRate}, 1hr: ৳${data.publicSettings.hourlyRate})`
    );
    saveDatabase(data);
    res.json({ publicSettings: data.publicSettings });
  });

  app.put('/api/admin/settings/admin', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    const body = req.body as Partial<AdminSettings>;
    data.adminSettings = {
      ...data.adminSettings,
      ...body,
      maxCashierDiscountPercent: Math.min(
        100,
        Math.max(0, Number(body.maxCashierDiscountPercent ?? data.adminSettings.maxCashierDiscountPercent) || 0)
      ),
      openingCashDefault: Math.max(
        0,
        Number(body.openingCashDefault ?? data.adminSettings.openingCashDefault) || 0
      ),
      updatedAt: Date.now(),
    };
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'UPDATE_ADMIN_SETTINGS',
      'settings',
      'admin',
      'Updated billing, alarm, and printer policies.'
    );
    saveDatabase(data);
    res.json({ adminSettings: data.adminSettings });
  });

  // Backup restore
  app.post('/api/admin/backup/restore', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    if (actor.role !== 'SUPER_ADMIN') {
      res.status(403).json({ error: 'Only Super Admin can restore backups.' });
      return;
    }
    const data = loadDatabase();
    const parsed = req.body?.payload || req.body;
    const fileName = String(req.body?.fileName || 'backup.json');
    if (parsed?.publicSettings) {
      data.publicSettings = { ...data.publicSettings, ...parsed.publicSettings, updatedAt: Date.now() };
    }
    if (parsed?.adminSettings) {
      data.adminSettings = { ...data.adminSettings, ...parsed.adminSettings, updatedAt: Date.now() };
    }
    if (Array.isArray(parsed?.games)) {
      data.games = parsed.games;
    }
    if (Array.isArray(parsed?.products)) {
      data.products = parsed.products;
    }
    if (Array.isArray(parsed?.mediaGallery)) {
      data.mediaGallery = parsed.mediaGallery;
    }
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'RESTORE_BACKUP',
      'system',
      'backup',
      `Restored configuration and catalog from ${fileName}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  // Staff management (unified username/password + permissions)
  app.post('/api/admin/staff', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    if (actor.role !== 'SUPER_ADMIN') {
      res.status(403).json({ error: 'Only Super Admin can manage staff accounts.' });
      return;
    }
    const data = loadDatabase();
    const username = normalizeUsername(req.body?.username);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : username;
    const role = req.body?.role as StaffRole;
    const isActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : true;
    const permissions = Array.isArray(req.body?.permissions)
      ? (req.body.permissions as PermissionKey[])
      : ROLE_DEFAULT_PERMISSIONS[role] || ROLE_DEFAULT_PERMISSIONS.CASHIER;

    if (role !== 'SUPER_ADMIN' && role !== 'MANAGER' && role !== 'CASHIER') {
      res.status(400).json({ error: 'Invalid staff role.' });
      return;
    }
    if (username.length < 2 || username.length > 64) {
      res.status(400).json({ error: 'Username must be 2 to 64 characters.' });
      return;
    }

    const store = loadCredentialStore();
    const existingCred = store.find((c) => normalizeUsername(c.username) === username);
    const existingStaff = data.staffList.find(
      (s) =>
        normalizeUsername(s.username) === username ||
        normalizeUsername(extractDisplayUsername(s.email)) === username
    );

    if (!existingCred && password.length < 4) {
      res.status(400).json({ error: 'Initial password (at least 4 characters) is required.' });
      return;
    }
    if (password.length > 0 && password.length < 4) {
      res.status(400).json({ error: 'Password must be at least 4 characters.' });
      return;
    }

    if (password.length >= 4 || !existingCred) {
      const creds = hashPassword(password);
      saveCredentialStore([
        ...store.filter((c) => normalizeUsername(c.username) !== username),
        {
          username,
          name: name || username,
          role,
          salt: creds.salt,
          hash: creds.hash,
          createdAt: existingCred?.createdAt || new Date().toISOString(),
        },
      ]);
    } else if (existingCred) {
      saveCredentialStore([
        ...store.filter((c) => normalizeUsername(c.username) !== username),
        {
          ...existingCred,
          name: name || username,
          role,
        },
      ]);
    }

    const nowMs = Date.now();
    const savedStaff: StaffMember = {
      id: username,
      email: username,
      username,
      name: name || username,
      role,
      permissions: role === 'SUPER_ADMIN' ? [...ALL_PERMISSIONS] : permissions,
      isActive,
      createdAt: existingStaff?.createdAt || nowMs,
      updatedAt: nowMs,
    };

    data.staffList = [
      ...data.staffList.filter(
        (s) =>
          normalizeUsername(s.username) !== username &&
          normalizeUsername(extractDisplayUsername(s.email)) !== username
      ),
      savedStaff,
    ];
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'SAVE_STAFF',
      'staff',
      username,
      `Saved staff account ${username} (${role})`
    );
    saveDatabase(data);
    res.json({ ok: true, staff: savedStaff });
  });

  app.delete('/api/admin/staff/:username', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    if (actor.role !== 'SUPER_ADMIN') {
      res.status(403).json({ error: 'Only Super Admin can remove staff accounts.' });
      return;
    }
    const target = normalizeUsername(extractDisplayUsername(req.params.username));
    const envUser = normalizeUsername(process.env.ADMIN_USERNAME);
    if (target === normalizeUsername(actor.username) || (envUser && target === envUser)) {
      res.status(400).json({ error: 'Cannot delete the active Super Admin login.' });
      return;
    }

    const store = loadCredentialStore();
    saveCredentialStore(store.filter((c) => normalizeUsername(c.username) !== target));

    const data = loadDatabase();
    data.staffList = data.staffList.filter(
      (s) =>
        normalizeUsername(s.username) !== target &&
        normalizeUsername(extractDisplayUsername(s.email)) !== target
    );
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      'DELETE_STAFF',
      'staff',
      target,
      `Removed staff account ${target}`
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  app.post('/api/admin/logs', requireAdminSession, (req, res) => {
    const actor = getActorFromReq(req);
    const data = loadDatabase();
    appendActivityLog(
      data,
      actor.username,
      actor.role,
      String(req.body?.action || 'ACTION'),
      String(req.body?.targetType || 'system'),
      String(req.body?.targetId || ''),
      String(req.body?.details || '')
    );
    saveDatabase(data);
    res.json({ ok: true });
  });

  if (!process.env.VERCEL) {
    if (process.env.NODE_ENV !== 'production') {
      const vitePkg = 'vite';
      const { createServer: createViteServer } = await import(/* @vite-ignore */ vitePkg);
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return app;
}

if (!process.env.VERCEL) {
  void createApp().then((app) => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`ANOWARA GAMING ZONE server running on http://0.0.0.0:${PORT}`);
    });
  });
}
