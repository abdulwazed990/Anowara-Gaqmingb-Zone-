import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  Timestamp,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  ALL_PERMISSIONS,
  CRASH_BUFFER_MINUTES,
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_GAMES,
  DEFAULT_MEDIA,
  DEFAULT_PRODUCTS,
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_STATIONS,
  ROLE_DEFAULT_PERMISSIONS,
} from './defaults';
import {
  FIREBASE_CONSOLE_PROVIDERS_URL,
  OperationType,
  auth,
  createSecondaryStaffProvisioningApp,
  db,
  extractDisplayUsername,
  handleFirestoreError,
  handleMemberFirestoreError,
  memberAuth,
  memberDb,
  toStaffAuthEmail,
} from './firebase';
import {
  calculateBillableGamingCharge,
  calculateBookedGamingCharge,
  doSlotsOverlap,
  generateCode,
  generateId,
  getStationTimerState,
  getTodayDateStr,
} from './utils';
import type {
  ActivityLog,
  AdminSettings,
  AvailabilitySlot,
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
  Member,
  MemberHourTx,
  MemberPin,
  MemberPlayRequest,
  PaymentMethod,
  PosCheckoutMeta,
  Product,
  PublicSettings,
  StaffMember,
  StaffRole,
  Station,
} from '../types';

const MAX_IMAGE_CHARS = 600000;

class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DomainError';
  }
}

function rethrowDomainOrFirestoreError(
  err: unknown,
  op: OperationType,
  path: string
): never {
  if (err instanceof DomainError) {
    throw err;
  }
  handleFirestoreError(err, op, path);
}

function toMillisValue(val: unknown): unknown {
  if (val instanceof Timestamp) return val.toMillis();
  if (
    val &&
    typeof val === 'object' &&
    'toMillis' in val &&
    typeof (val as { toMillis?: unknown }).toMillis === 'function'
  ) {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (Array.isArray(val)) return val.map((item) => toMillisValue(item));
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = toMillisValue(v);
    }
    return out;
  }
  return val;
}

function normalizeDoc<T>(id: string, data: Record<string, unknown>): T {
  const normalized = toMillisValue(data) as Record<string, unknown>;
  return { ...normalized, id } as T;
}

function cleanForFirestore(obj: Record<string, unknown>, omitId = true): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (omitId && key === 'id') continue;
    if (val === undefined) continue;
    result[key] = val;
  }
  return result;
}

function sanitizePhone(raw?: string): string {
  const trimmed = String(raw || '').trim().slice(0, 30);
  if (trimmed.length >= 4) return trimmed;
  return 'Walk-in';
}

function requireStaffAuthEmail(): string {
  const user = auth.currentUser;
  const email = user?.email?.trim().toLowerCase();
  const hasPasswordProvider = user?.providerData?.some((p) => p.providerId === 'password');
  if (!user || !email || !hasPasswordProvider) {
    throw new Error('Staff Username & Password login is required.');
  }
  return email;
}

function getElapsedActiveMs(station: Station, nowMs: number): number {
  if (
    station.status !== 'RUNNING' &&
    station.status !== 'PAUSED' &&
    station.status !== 'COMPLETED'
  ) {
    return 0;
  }
  const startedAt = station.startedAtMs || nowMs;
  const pausedOffset = station.accumulatedPausedMs || 0;
  const effectiveNow =
    station.status === 'PAUSED' && station.pausedAtMs ? station.pausedAtMs : nowMs;
  return Math.max(0, effectiveNow - startedAt - pausedOffset);
}

async function fetchPublicAndAdminSettings(): Promise<{
  publicSettings: PublicSettings;
  adminSettings: AdminSettings;
}> {
  let publicSettings = { ...DEFAULT_PUBLIC_SETTINGS };
  let adminSettings = { ...DEFAULT_ADMIN_SETTINGS };
  try {
    const pubSnap = await getDoc(doc(db, 'settings', 'public'));
    if (pubSnap.exists()) {
      publicSettings = {
        ...DEFAULT_PUBLIC_SETTINGS,
        ...(toMillisValue(pubSnap.data()) as Partial<PublicSettings>),
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'settings/public');
  }
  try {
    const admSnap = await getDoc(doc(db, 'settings', 'admin'));
    if (admSnap.exists()) {
      adminSettings = {
        ...DEFAULT_ADMIN_SETTINGS,
        ...(toMillisValue(admSnap.data()) as Partial<AdminSettings>),
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'settings/admin');
  }
  return { publicSettings, adminSettings };
}

async function upsertCustomerInFirestore(name: string, rawPhone: string): Promise<Customer> {
  const cleanPhone = sanitizePhone(rawPhone);
  const cleanName = (name.trim() || 'Walk-in Customer').slice(0, 100);
  const nowMs = Date.now();

  if (cleanPhone !== 'Walk-in') {
    try {
      const existingSnap = await getDocs(
        query(collection(db, 'customers'), where('phone', '==', cleanPhone), limit(1))
      );
      if (!existingSnap.empty) {
        const docSnap = existingSnap.docs[0];
        const cust = normalizeDoc<Customer>(docSnap.id, docSnap.data());
        if (cleanName !== 'Walk-in Customer' && cust.name === 'Walk-in Customer') {
          await updateDoc(doc(db, 'customers', cust.id), {
            name: cleanName,
            updatedAt: nowMs,
          });
          cust.name = cleanName;
        }
        return cust;
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'customers');
    }
  }

  const custId = generateId('cust');
  const created: Customer = {
    id: custId,
    name: cleanName,
    phone: cleanPhone,
    totalVisits: 0,
    totalSpent: 0,
    outstandingDue: 0,
    notes: '',
    createdAt: nowMs,
    updatedAt: nowMs,
  };
  try {
    await setDoc(doc(db, 'customers', custId), cleanForFirestore(created as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `customers/${custId}`);
  }
  return created;
}

export async function logActivity(
  _actorEmail: string,
  actorRole: string,
  action: string,
  targetType: string,
  targetId: string,
  details: string
): Promise<void> {
  const email = auth.currentUser?.email?.trim().toLowerCase();
  if (!email) return;
  const logId = generateId('log');
  try {
    await setDoc(doc(db, 'activity_logs', logId), {
      actorEmail: email,
      actorRole: String(actorRole || 'STAFF').slice(0, 40),
      action: String(action || 'ACTION').slice(0, 120),
      targetType: String(targetType || 'system').slice(0, 60),
      targetId: String(targetId || 'general').slice(0, 128),
      details: String(details || '').slice(0, 490),
      createdAt: serverTimestamp(),
    });
  } catch {
    // Audit log should not block primary counter operations
  }
}

export async function resolveStaffProfileFromAuth(firebaseUser: User): Promise<StaffMember> {
  const hasPasswordProvider = firebaseUser.providerData?.some(
    (provider) => provider.providerId === 'password'
  );
  if (!hasPasswordProvider) {
    throw new Error(
      'Admin/POS login only allows Staff Username & Password. Google/Gmail sign-in is disabled for Admin.'
    );
  }

  const emailLower = firebaseUser.email?.trim().toLowerCase() || '';
  if (!emailLower) {
    throw new Error('Signed-in staff account does not have a valid username identifier.');
  }

  const staffRef = doc(db, 'staff', emailLower);
  let snap;
  try {
    snap = await getDoc(staffRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `staff/${emailLower}`);
  }

  if (!snap.exists()) {
    const displayName = extractDisplayUsername(emailLower);
    throw new Error(
      `Access denied: username "${displayName}" is not authorized in Staff Management. Ask the Owner/Admin to create this account.`
    );
  }

  const profile = normalizeDoc<StaffMember>(snap.id, snap.data());
  if (!profile.isActive) {
    throw new Error('Your staff account is currently suspended. Contact the Super Admin.');
  }
  if (!profile.authUid || profile.authUid !== firebaseUser.uid) {
    throw new Error(
      'Staff account credentials do not match this login ID. Ask the Super Admin to re-verify your username.'
    );
  }
  return profile;
}

export async function claimFirstAdminWithUsernamePassword(params: {
  username: string;
  password: string;
  name: string;
}): Promise<StaffMember> {
  const staffEmail = toStaffAuthEmail(params.username);
  if (!staffEmail) {
    throw new Error(
      'Enter a valid Admin Username (letters/numbers only, min 2 characters — do NOT enter a Gmail address).'
    );
  }
  const password = params.password || '';
  if (password.length < 6) {
    throw new Error('Admin password must be at least 6 characters.');
  }
  const cleanName = (params.name || '').trim().slice(0, 100) || extractDisplayUsername(staffEmail);
  const displayUsername = extractDisplayUsername(staffEmail);

  let firebaseUser: User;
  try {
    const cred = await createUserWithEmailAndPassword(auth, staffEmail, password);
    firebaseUser = cred.user;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/operation-not-allowed') {
      throw new Error(
        `Email/Password sign-in is currently disabled in Firebase Console (${FIREBASE_CONSOLE_PROVIDERS_URL}). Please enable Email/Password once and try again.`
      );
    }
    if (code === 'auth/email-already-in-use') {
      try {
        const existingCred = await signInWithEmailAndPassword(auth, staffEmail, password);
        firebaseUser = existingCred.user;
      } catch {
        throw new Error(
          `Username "${displayUsername}" is already registered. Use another username or sign in via Staff Login.`
        );
      }
    } else {
      throw err instanceof Error ? err : new Error('Failed to create Admin account.');
    }
  }

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'staff_bootstrap', 'claimed'), {
      ownerUid: firebaseUser.uid,
      ownerEmail: staffEmail,
      ownerUsername: displayUsername,
      claimedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'staff', staffEmail), {
      email: staffEmail,
      username: displayUsername,
      authUid: firebaseUser.uid,
      name: cleanName,
      role: 'SUPER_ADMIN',
      permissions: [...ALL_PERMISSIONS],
      isActive: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    await firebaseSignOut(auth).catch(() => {});
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
      throw new Error(
        'Owner Admin account has already been set up! Please switch to Staff Login and sign in with your Username & Password.'
      );
    }
    handleFirestoreError(err, OperationType.WRITE, 'staff_bootstrap/claimed');
  }

  return {
    id: staffEmail,
    email: staffEmail,
    username: displayUsername,
    authUid: firebaseUser.uid,
    name: cleanName,
    role: 'SUPER_ADMIN',
    permissions: [...ALL_PERMISSIONS],
    isActive: true,
  };
}

/**
 * Seeds initial storefront/stations ONLY when Firestore is completely empty.
 * Never overwrites existing cloud documents or user edits.
 */
export async function initializeStoreDefaultsIfEmpty(staff: StaffMember): Promise<void> {
  if (staff.role !== 'SUPER_ADMIN' && staff.role !== 'MANAGER') return;

  try {
    const [pubSnap, adminSnap, stationsSnap, gamesSnap, prodSnap, mediaSnap] = await Promise.all([
      getDoc(doc(db, 'settings', 'public')),
      getDoc(doc(db, 'settings', 'admin')),
      getDocs(query(collection(db, 'stations'), limit(1))),
      getDocs(query(collection(db, 'games'), limit(1))),
      getDocs(query(collection(db, 'products'), limit(1))),
      getDocs(query(collection(db, 'media_gallery'), limit(1))),
    ]);

    const batch = writeBatch(db);
    let ops = 0;

    if (!pubSnap.exists()) {
      batch.set(doc(db, 'settings', 'public'), {
        ...DEFAULT_PUBLIC_SETTINGS,
        updatedAt: serverTimestamp(),
      });
      ops++;
    }
    if (!adminSnap.exists()) {
      batch.set(doc(db, 'settings', 'admin'), {
        ...DEFAULT_ADMIN_SETTINGS,
        updatedAt: serverTimestamp(),
      });
      ops++;
    }
    if (stationsSnap.empty) {
      for (const st of DEFAULT_STATIONS) {
        batch.set(
          doc(db, 'stations', st.id),
          cleanForFirestore({
            ...st,
            updatedAt: serverTimestamp(),
          } as unknown as Record<string, unknown>)
        );
        ops++;
      }
    }
    // Only seed games, products, and media on brand-new uninitialized store
    if (!pubSnap.exists()) {
      if (gamesSnap.empty) {
        for (const g of DEFAULT_GAMES) {
          batch.set(
            doc(db, 'games', g.id),
            cleanForFirestore({
              ...g,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            } as unknown as Record<string, unknown>)
          );
          ops++;
        }
      }
      if (prodSnap.empty) {
        for (const p of DEFAULT_PRODUCTS) {
          batch.set(
            doc(db, 'products', p.id),
            cleanForFirestore({
              ...p,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            } as unknown as Record<string, unknown>)
          );
          ops++;
        }
      }
      if (mediaSnap.empty) {
        for (const m of DEFAULT_MEDIA) {
          batch.set(
            doc(db, 'media_gallery', m.id),
            cleanForFirestore({
              ...m,
              uploadedByEmail: staff.email,
              createdAt: serverTimestamp(),
            } as unknown as Record<string, unknown>)
          );
          ops++;
        }
      }
    }

    if (ops > 0) {
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'store_defaults_init');
  }
}

export function subscribePublicData(handlers: {
  onPublicSettings: (settings: PublicSettings) => void;
  onStations: (stations: Station[]) => void;
  onGames: (games: Game[]) => void;
  onProducts: (products: Product[]) => void;
  onAvailabilitySlots: (slots: AvailabilitySlot[]) => void;
  onMediaGallery: (media: MediaAsset[]) => void;
  onError?: (err: Error) => void;
}): Unsubscribe {
  const unsubs: Unsubscribe[] = [];
  let storeInitialized = false;

  const safeError = (op: OperationType, path: string) => (err: unknown) => {
    try {
      handleFirestoreError(err, op, path);
    } catch (wrapped) {
      handlers.onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  };

  unsubs.push(
    onSnapshot(
      doc(db, 'settings', 'public'),
      (snap) => {
        if (snap.exists()) {
          storeInitialized = true;
          handlers.onPublicSettings({
            ...DEFAULT_PUBLIC_SETTINGS,
            ...(toMillisValue(snap.data()) as Partial<PublicSettings>),
          });
        }
      },
      safeError(OperationType.GET, 'settings/public')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'stations'), orderBy('stationNumber', 'asc'), limit(12)),
      (snap) => {
        if (!snap.empty) {
          handlers.onStations(
            snap.docs
              .map((d) => normalizeDoc<Station>(d.id, d.data()))
              .sort((a, b) => a.stationNumber - b.stationNumber)
          );
        }
      },
      safeError(OperationType.LIST, 'stations')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'games'), orderBy('name', 'asc'), limit(200)),
      (snap) => {
        if (!snap.empty || storeInitialized) {
          handlers.onGames(snap.docs.map((d) => normalizeDoc<Game>(d.id, d.data())));
        }
      },
      safeError(OperationType.LIST, 'games')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'products'), orderBy('name', 'asc'), limit(250)),
      (snap) => {
        if (!snap.empty || storeInitialized) {
          handlers.onProducts(snap.docs.map((d) => normalizeDoc<Product>(d.id, d.data())));
        }
      },
      safeError(OperationType.LIST, 'products')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'availability_slots'), limit(400)),
      (snap) => {
        handlers.onAvailabilitySlots(
          snap.docs.map((d) => normalizeDoc<AvailabilitySlot>(d.id, d.data()))
        );
      },
      safeError(OperationType.LIST, 'availability_slots')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'media_gallery'), orderBy('createdAt', 'desc'), limit(200)),
      (snap) => {
        if (!snap.empty || storeInitialized) {
          handlers.onMediaGallery(snap.docs.map((d) => normalizeDoc<MediaAsset>(d.id, d.data())));
        }
      },
      safeError(OperationType.LIST, 'media_gallery')
    )
  );

  return () => {
    unsubs.forEach((u) => u());
  };
}

export function subscribeAdminData(
  staff: StaffMember,
  handlers: {
    onAdminSettings: (settings: AdminSettings) => void;
    onBookings: (bookings: Booking[]) => void;
    onCustomers: (customers: Customer[]) => void;
    onInvoices: (invoices: Invoice[]) => void;
    onInventoryTransactions: (txs: InventoryTransaction[]) => void;
    onCashMovements: (movements: CashMovement[]) => void;
    onBusinessDays: (days: BusinessDay[]) => void;
    onStaffList: (list: StaffMember[]) => void;
    onActivityLogs: (logs: ActivityLog[]) => void;
    onError?: (err: Error) => void;
  }
): Unsubscribe {
  const unsubs: Unsubscribe[] = [];

  const safeError = (op: OperationType, path: string) => (err: unknown) => {
    try {
      handleFirestoreError(err, op, path);
    } catch (wrapped) {
      handlers.onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  };

  unsubs.push(
    onSnapshot(
      doc(db, 'settings', 'admin'),
      (snap) => {
        if (snap.exists()) {
          handlers.onAdminSettings({
            ...DEFAULT_ADMIN_SETTINGS,
            ...(toMillisValue(snap.data()) as Partial<AdminSettings>),
          });
        }
      },
      safeError(OperationType.GET, 'settings/admin')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'bookings'), orderBy('createdAt', 'desc'), limit(300)),
      (snap) => {
        handlers.onBookings(snap.docs.map((d) => normalizeDoc<Booking>(d.id, d.data())));
      },
      safeError(OperationType.LIST, 'bookings')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'customers'), orderBy('updatedAt', 'desc'), limit(300)),
      (snap) => {
        handlers.onCustomers(snap.docs.map((d) => normalizeDoc<Customer>(d.id, d.data())));
      },
      safeError(OperationType.LIST, 'customers')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'invoices'), orderBy('createdAt', 'desc'), limit(300)),
      (snap) => {
        handlers.onInvoices(snap.docs.map((d) => normalizeDoc<Invoice>(d.id, d.data())));
      },
      safeError(OperationType.LIST, 'invoices')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'inventory_transactions'), orderBy('createdAt', 'desc'), limit(250)),
      (snap) => {
        handlers.onInventoryTransactions(
          snap.docs.map((d) => normalizeDoc<InventoryTransaction>(d.id, d.data()))
        );
      },
      safeError(OperationType.LIST, 'inventory_transactions')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'cash_movements'), orderBy('createdAt', 'desc'), limit(300)),
      (snap) => {
        handlers.onCashMovements(snap.docs.map((d) => normalizeDoc<CashMovement>(d.id, d.data())));
      },
      safeError(OperationType.LIST, 'cash_movements')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'business_days'), orderBy('businessDate', 'desc'), limit(2500)),
      (snap) => {
        const docs = snap.docs
          .map((d) => normalizeDoc<BusinessDay>(d.id, d.data()))
          .sort((a, b) => (b.businessDate || '').localeCompare(a.businessDate || ''));
        handlers.onBusinessDays(docs);
      },
      safeError(OperationType.LIST, 'business_days')
    )
  );

  if (staff.role === 'SUPER_ADMIN') {
    unsubs.push(
      onSnapshot(
        query(collection(db, 'staff'), limit(100)),
        (snap) => {
          handlers.onStaffList(snap.docs.map((d) => normalizeDoc<StaffMember>(d.id, d.data())));
        },
        safeError(OperationType.LIST, 'staff')
      )
    );
  } else {
    handlers.onStaffList([]);
  }

  if (staff.role === 'SUPER_ADMIN' || staff.role === 'MANAGER') {
    unsubs.push(
      onSnapshot(
        query(collection(db, 'activity_logs'), orderBy('createdAt', 'desc'), limit(200)),
        (snap) => {
          handlers.onActivityLogs(snap.docs.map((d) => normalizeDoc<ActivityLog>(d.id, d.data())));
        },
        safeError(OperationType.LIST, 'activity_logs')
      )
    );
  } else {
    handlers.onActivityLogs([]);
  }

  return () => {
    unsubs.forEach((u) => u());
  };
}

export async function releaseExpiredStationSession(stationId: string): Promise<boolean> {
  const actorEmail = auth.currentUser?.email?.trim().toLowerCase();
  if (!actorEmail) return false;

  const stationRef = doc(db, 'stations', stationId);
  try {
    const releasedInfo = await runTransaction(db, async (tx) => {
      const stationSnap = await tx.get(stationRef);
      if (!stationSnap.exists()) return null;
      const station = normalizeDoc<Station>(stationSnap.id, stationSnap.data());
      if (
        station.status !== 'RUNNING' ||
        station.isUnlimited ||
        !station.bookedDurationMinutes ||
        station.bookedDurationMinutes <= 0
      ) {
        return null;
      }

      const nowMs = Date.now();
      const totalAllowedMs = (station.bookedDurationMinutes + CRASH_BUFFER_MINUTES) * 60000;
      const elapsedActiveMs = getElapsedActiveMs(station, nowMs);
      if (elapsedActiveMs < totalAllowedMs) {
        return null;
      }

      const bookingId = station.currentBookingId;
      let bookingSnap = null;
      if (bookingId) {
        bookingSnap = await tx.get(doc(db, 'bookings', bookingId));
      }

      if (bookingSnap && bookingSnap.exists()) {
        const booking = normalizeDoc<Booking>(bookingSnap.id, bookingSnap.data());
        const endMs =
          (station.startedAtMs || nowMs) + (station.accumulatedPausedMs || 0) + totalAllowedMs;
        const bookingUpdate: Record<string, unknown> = {
          status: 'COMPLETED',
          endedAtMs: booking.endedAtMs || endMs,
          alarmAcknowledged: true,
          updatedAt: nowMs,
        };
        if (booking.paidByMembership) {
          bookingUpdate.gamingCharge = booking.gamingCharge || 0;
          bookingUpdate.paymentStatus = 'PAID';
        } else if ((booking.prepaidGamingAmount || 0) > 0) {
          bookingUpdate.gamingCharge = Math.max(
            booking.gamingCharge || 0,
            booking.prepaidGamingAmount || 0
          );
          bookingUpdate.paymentStatus = 'PAID';
        }
        tx.update(doc(db, 'bookings', bookingId), bookingUpdate);
        tx.delete(doc(db, 'availability_slots', `slot_${bookingId}`));
      }

      tx.update(stationRef, {
        status: 'AVAILABLE',
        currentBookingId: '',
        selectedGameId: '',
        selectedGameName: '',
        startedAtMs: 0,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        bookedDurationMinutes: 0,
        isUnlimited: false,
        alarmAcknowledged: true,
        updatedAt: nowMs,
      });

      return {
        stationName: station.name,
        bookedDurationMinutes: station.bookedDurationMinutes,
      };
    });

    if (releasedInfo) {
      void logActivity(
        actorEmail,
        'SYSTEM',
        'AUTO_COMPLETE_SESSION',
        'station',
        stationId,
        `Auto-completed ${releasedInfo.stationName} after ${releasedInfo.bookedDurationMinutes}+${CRASH_BUFFER_MINUTES}m timer ended`
      );
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function submitPublicPreBooking(params: {
  customerName: string;
  customerPhone: string;
  game: Game;
  requestedStationId: string;
  bookingDate: string;
  startTimeSlot: string;
  durationMinutes: number;
  isUnlimited: boolean;
  specialRequest: string;
  existingSlots: AvailabilitySlot[];
  stations: Station[];
  publicSettings: PublicSettings;
}): Promise<{ bookingCode: string; tokenNumber: string; assignedStationName: string }> {
  const customerName = params.customerName.trim().slice(0, 100);
  const customerPhone = sanitizePhone(params.customerPhone);
  if (!customerName || params.customerPhone.trim().length < 4) {
    throw new Error('Customer name and a valid phone number are required.');
  }

  const activeStations = params.stations.filter((s) => s.status !== 'MAINTENANCE');
  let targetStation: Station | undefined;

  if (params.requestedStationId === 'ANY') {
    targetStation = activeStations.find((st) => {
      const conflict = params.existingSlots.some(
        (slot) =>
          slot.stationId === st.id &&
          (slot.status === 'CONFIRMED' || slot.status === 'RUNNING') &&
          doSlotsOverlap(
            slot.bookingDate,
            slot.startTimeSlot,
            slot.durationMinutes,
            params.bookingDate,
            params.startTimeSlot,
            params.durationMinutes
          )
      );
      return !conflict;
    });
    if (!targetStation) {
      throw new Error(
        'All stations are already booked for that date and time slot. Please pick another time.'
      );
    }
  } else {
    targetStation = params.stations.find((s) => s.id === params.requestedStationId);
    if (!targetStation || targetStation.status === 'MAINTENANCE') {
      throw new Error('The selected station is currently under maintenance.');
    }
    const conflict = params.existingSlots.some(
      (slot) =>
        slot.stationId === targetStation!.id &&
        (slot.status === 'CONFIRMED' || slot.status === 'RUNNING') &&
        doSlotsOverlap(
          slot.bookingDate,
          slot.startTimeSlot,
          slot.durationMinutes,
          params.bookingDate,
          params.startTimeSlot,
          params.durationMinutes
        )
    );
    if (conflict) {
      throw new Error(`${targetStation.name} is already reserved during that time slot.`);
    }
  }

  const bookingId = generateId('bk');
  const slotId = `slot_${bookingId}`;
  const bookingCode = generateCode('AGZ');
  const tokenNumber = generateCode('TKN');

  const bookingPayload = {
    bookingCode,
    tokenNumber,
    source: 'ONLINE_PREBOOKING',
    customerName,
    customerPhone,
    stationId: targetStation.id,
    stationNumber: targetStation.stationNumber,
    gameId: params.game.id,
    gameName: params.game.name.slice(0, 120),
    bookingDate: params.bookingDate.slice(0, 20),
    startTimeSlot: params.startTimeSlot.slice(0, 20),
    durationMinutes: Math.max(0, Number(params.durationMinutes) || 0),
    isUnlimited: Boolean(params.isUnlimited),
    specialRequest: (params.specialRequest || '').trim().slice(0, 400),
    status: 'PENDING',
    depositAmount: 0,
    hourlyRate: Math.max(0, Number(params.publicSettings.hourlyRate) || 100),
    gamingCharge: 0,
    paymentStatus: 'UNPAID',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const slotPayload = {
    bookingId,
    stationId: targetStation.id,
    bookingDate: params.bookingDate.slice(0, 20),
    startTimeSlot: params.startTimeSlot.slice(0, 20),
    durationMinutes: params.durationMinutes > 0 ? params.durationMinutes : 120,
    status: 'PENDING',
    updatedAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'bookings', bookingId), bookingPayload);
    batch.set(doc(db, 'availability_slots', slotId), slotPayload);
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `bookings/${bookingId}`);
  }

  return {
    bookingCode,
    tokenNumber,
    assignedStationName: targetStation.name,
  };
}

export async function startStationSession(params: {
  station: Station;
  customerName: string;
  customerPhone: string;
  game: Game;
  durationMinutes: number;
  isUnlimited: boolean;
  depositAmount?: number;
  existingBooking?: Booking;
  publicSettings: PublicSettings;
  staffEmail: string;
  actorRole: StaffRole;
  preloadedCustomers?: Customer[];
}): Promise<Booking> {
  const actorEmail = requireStaffAuthEmail();
  const cleanName = (params.customerName.trim() || 'Walk-in Customer').slice(0, 100);
  const cleanPhone = sanitizePhone(params.customerPhone);
  const depositAmount = Math.max(0, Number(params.depositAmount) || 0);
  const durationMinutes = Math.max(0, Number(params.durationMinutes) || 0);
  const nowMs = Date.now();
  const today = getTodayDateStr();

  // Resolve customer from live in-memory list when available; otherwise create atomically inside tx
  let customer: Customer | undefined =
    cleanPhone !== 'Walk-in' && params.preloadedCustomers
      ? params.preloadedCustomers.find((c) => c.phone === cleanPhone)
      : undefined;
  let newCustomerToCreate: Customer | undefined;
  if (!customer) {
    if (params.preloadedCustomers) {
      newCustomerToCreate = {
        id: generateId('cust'),
        name: cleanName,
        phone: cleanPhone,
        totalVisits: 0,
        totalSpent: 0,
        outstandingDue: 0,
        notes: '',
        createdAt: nowMs,
        updatedAt: nowMs,
      };
      customer = newCustomerToCreate;
    } else {
      customer = await upsertCustomerInFirestore(cleanName, cleanPhone);
    }
  }

  const stationRef = doc(db, 'stations', params.station.id);
  const bookingId = params.existingBooking?.id || generateId('bk');
  const bookingRef = doc(db, 'bookings', bookingId);
  const slotRef = doc(db, 'availability_slots', `slot_${bookingId}`);

  let createdBooking!: Booking;

  try {
    await runTransaction(db, async (tx) => {
      const stationSnap = await tx.get(stationRef);
      const liveStation = stationSnap.exists()
        ? normalizeDoc<Station>(stationSnap.id, stationSnap.data())
        : params.station;

      if (
        liveStation.status === 'RUNNING' ||
        liveStation.status === 'PAUSED' ||
        liveStation.status === 'COMPLETED'
      ) {
        throw new DomainError(
          `${liveStation.name} is currently occupied (${liveStation.status}). Complete or checkout the active session first.`
        );
      }
      if (liveStation.status === 'MAINTENANCE') {
        throw new DomainError(`${liveStation.name} is marked as MAINTENANCE.`);
      }
      if (
        liveStation.status === 'RESERVED' &&
        liveStation.currentBookingId &&
        params.existingBooking?.id !== liveStation.currentBookingId
      ) {
        throw new DomainError(`${liveStation.name} is reserved for another booking.`);
      }

      const bookingCode = params.existingBooking?.bookingCode || generateCode('AGZ');
      const tokenNumber = params.existingBooking?.tokenNumber || generateCode('TKN');
      const initialCharge = calculateBookedGamingCharge(
        durationMinutes,
        params.isUnlimited,
        params.publicSettings.halfHourRate,
        params.publicSettings.hourlyRate
      );
      const startTimeSlot =
        params.existingBooking?.startTimeSlot || new Date(nowMs).toTimeString().slice(0, 5);
      const effectiveDeposit = params.existingBooking
        ? params.existingBooking.depositAmount
        : depositAmount;

      const bookingDocData: Booking = {
        id: bookingId,
        bookingCode,
        tokenNumber,
        source: params.existingBooking?.source || 'WALKIN_POS',
        customerId: customer.id,
        customerName: cleanName,
        customerPhone: cleanPhone,
        stationId: liveStation.id,
        stationNumber: liveStation.stationNumber,
        gameId: params.game.id,
        gameName: params.game.name.slice(0, 120),
        bookingDate: params.existingBooking?.bookingDate || today,
        startTimeSlot,
        durationMinutes,
        isUnlimited: params.isUnlimited,
        specialRequest: (params.existingBooking?.specialRequest || '').slice(0, 400),
        status: 'RUNNING',
        depositAmount: effectiveDeposit,
        hourlyRate: params.publicSettings.hourlyRate,
        gamingCharge: initialCharge,
        paymentStatus: effectiveDeposit > 0 ? 'PARTIAL' : 'UNPAID',
        startedAtMs: nowMs,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        extendedMinutes: 0,
        alarmAcknowledged: false,
        staffEmail: actorEmail,
        createdAt: params.existingBooking?.createdAt || nowMs,
        updatedAt: nowMs,
      };
      createdBooking = bookingDocData;

      if (newCustomerToCreate) {
        tx.set(
          doc(db, 'customers', newCustomerToCreate.id),
          cleanForFirestore(newCustomerToCreate as unknown as Record<string, unknown>)
        );
      }

      if (params.existingBooking) {
        tx.update(bookingRef, cleanForFirestore(bookingDocData as unknown as Record<string, unknown>));
      } else {
        tx.set(bookingRef, cleanForFirestore(bookingDocData as unknown as Record<string, unknown>));
      }

      const stationUpdate = cleanForFirestore({
        stationNumber: liveStation.stationNumber,
        name: liveStation.name,
        consoleModel: liveStation.consoleModel,
        displaySpec: liveStation.displaySpec,
        status: 'RUNNING',
        currentBookingId: bookingId,
        selectedGameId: params.game.id,
        selectedGameName: params.game.name.slice(0, 120),
        startedAtMs: nowMs,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        bookedDurationMinutes: durationMinutes,
        isUnlimited: params.isUnlimited,
        hourlyRate: params.publicSettings.hourlyRate,
        alarmAcknowledged: false,
        updatedAt: nowMs,
      });
      if (stationSnap.exists()) {
        tx.update(stationRef, stationUpdate);
      } else {
        tx.set(stationRef, stationUpdate);
      }

      tx.set(slotRef, {
        bookingId,
        stationId: liveStation.id,
        bookingDate: today,
        startTimeSlot,
        durationMinutes: durationMinutes > 0 ? durationMinutes + CRASH_BUFFER_MINUTES : 120,
        status: 'RUNNING',
        updatedAt: nowMs,
      });

      if (!params.existingBooking && depositAmount > 0) {
        const movId = generateId('mov');
        tx.set(doc(db, 'cash_movements', movId), {
          businessDate: today,
          type: 'SALE_CASH',
          amount: depositAmount,
          description: `Advance deposit for ${tokenNumber} (${liveStation.name})`.slice(0, 240),
          referenceId: bookingId,
          staffEmail: actorEmail,
          createdAt: nowMs,
        });
      }
    });
  } catch (err) {
    rethrowDomainOrFirestoreError(err, OperationType.WRITE, `stations/${params.station.id}`);
  }

  void logActivity(
    actorEmail,
    params.actorRole,
    'START_SESSION',
    'station',
    params.station.id,
    `Started ${params.station.name} for ${cleanName} (${params.game.name}, ${
      params.isUnlimited ? 'Unlimited' : `${durationMinutes}m`
    })`
  );
  return createdBooking;
}

export async function pauseStationSession(
  station: Station,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  if (station.status !== 'RUNNING') return;
  const nowMs = Date.now();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'stations', station.id), {
      status: 'PAUSED',
      pausedAtMs: nowMs,
      updatedAt: nowMs,
    });
    if (station.currentBookingId) {
      batch.update(doc(db, 'bookings', station.currentBookingId), {
        status: 'PAUSED',
        pausedAtMs: nowMs,
        updatedAt: nowMs,
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `stations/${station.id}`);
  }
  void logActivity(actorEmail, actorRole, 'PAUSE_SESSION', 'station', station.id, `Paused ${station.name}`);
}

export async function resumeStationSession(
  station: Station,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  if (station.status !== 'PAUSED') return;
  const nowMs = Date.now();
  const pausedDuration = station.pausedAtMs ? Math.max(0, nowMs - station.pausedAtMs) : 0;
  const newAccumulated = (station.accumulatedPausedMs || 0) + pausedDuration;

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'stations', station.id), {
      status: 'RUNNING',
      pausedAtMs: 0,
      accumulatedPausedMs: newAccumulated,
      updatedAt: nowMs,
    });
    if (station.currentBookingId) {
      batch.update(doc(db, 'bookings', station.currentBookingId), {
        status: 'RUNNING',
        pausedAtMs: 0,
        accumulatedPausedMs: newAccumulated,
        updatedAt: nowMs,
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `stations/${station.id}`);
  }
  void logActivity(actorEmail, actorRole, 'RESUME_SESSION', 'station', station.id, `Resumed ${station.name}`);
}

export async function extendStationSession(
  station: Station,
  booking: Booking | undefined,
  extraMinutes: number,
  publicSettings: PublicSettings,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const safeExtra = Math.max(1, Number(extraMinutes) || 30);
  const newDuration = (station.bookedDurationMinutes || 0) + safeExtra;
  const newCharge = calculateBookedGamingCharge(
    newDuration,
    false,
    publicSettings.halfHourRate,
    publicSettings.hourlyRate
  );
  const nowMs = Date.now();
  const nextStatus = station.status === 'COMPLETED' ? 'RUNNING' : station.status;

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'stations', station.id), {
      status: nextStatus,
      bookedDurationMinutes: newDuration,
      isUnlimited: false,
      alarmAcknowledged: false,
      updatedAt: nowMs,
    });
    if (station.currentBookingId) {
      batch.update(doc(db, 'bookings', station.currentBookingId), {
        status: nextStatus,
        durationMinutes: newDuration,
        isUnlimited: false,
        gamingCharge: newCharge,
        extendedMinutes: (booking?.extendedMinutes || 0) + safeExtra,
        alarmAcknowledged: false,
        updatedAt: nowMs,
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `stations/${station.id}`);
  }
  void logActivity(
    actorEmail,
    actorRole,
    'EXTEND_SESSION',
    'station',
    station.id,
    `Extended ${station.name} by ${safeExtra} min (Total ${newDuration} min)`
  );
}

export async function acknowledgeStationAlarm(
  station: Station,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const nowMs = Date.now();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'stations', station.id), {
      alarmAcknowledged: true,
      updatedAt: nowMs,
    });
    if (station.currentBookingId) {
      batch.update(doc(db, 'bookings', station.currentBookingId), {
        alarmAcknowledged: true,
        updatedAt: nowMs,
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `stations/${station.id}`);
  }
  void logActivity(
    actorEmail,
    actorRole,
    'ACKNOWLEDGE_ALARM',
    'station',
    station.id,
    `Acknowledged time completed alarm on ${station.name}`
  );
}

export async function stopStationForCheckout(
  station: Station,
  publicSettings: PublicSettings,
  adminSettings: AdminSettings,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<number> {
  const actorEmail = requireStaffAuthEmail();
  const nowMs = Date.now();
  const elapsedActiveMs = getElapsedActiveMs(station, nowMs);
  const finalCharge = calculateBillableGamingCharge(
    elapsedActiveMs,
    station.bookedDurationMinutes,
    station.isUnlimited,
    publicSettings.halfHourRate,
    publicSettings.hourlyRate,
    adminSettings.billingRoundingPolicy
  );

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'stations', station.id), {
      status: 'COMPLETED',
      pausedAtMs: nowMs,
      alarmAcknowledged: true,
      updatedAt: nowMs,
    });
    if (station.currentBookingId) {
      batch.update(doc(db, 'bookings', station.currentBookingId), {
        status: 'COMPLETED',
        endedAtMs: nowMs,
        gamingCharge: finalCharge,
        alarmAcknowledged: true,
        updatedAt: nowMs,
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `stations/${station.id}`);
  }

  void logActivity(
    actorEmail,
    actorRole,
    'STOP_SESSION',
    'station',
    station.id,
    `Stopped ${station.name} for checkout. Calculated gaming charge: ৳${finalCharge}`
  );
  return finalCharge;
}

export async function toggleStationMaintenance(
  station: Station,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  if (station.status === 'RUNNING' || station.status === 'PAUSED') {
    throw new Error('Cannot place an active running station into maintenance.');
  }
  const nextStatus = station.status === 'MAINTENANCE' ? 'AVAILABLE' : 'MAINTENANCE';
  try {
    await updateDoc(doc(db, 'stations', station.id), {
      status: nextStatus,
      updatedAt: Date.now(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `stations/${station.id}`);
  }
  void logActivity(
    actorEmail,
    actorRole,
    'TOGGLE_MAINTENANCE',
    'station',
    station.id,
    `Set ${station.name} status to ${nextStatus}`
  );
}

export async function moveActiveStation(
  stationId: string,
  targetStationId: string
): Promise<{ targetStationId: string }> {
  const actorEmail = requireStaffAuthEmail();
  if (stationId === targetStationId) {
    throw new Error('Please pick a different station.');
  }

  const sourceRef = doc(db, 'stations', stationId);
  const targetRef = doc(db, 'stations', targetStationId);

  let sourceName = stationId;
  let targetName = targetStationId;
  let customerName = 'Player';

  try {
    const sourcePreSnap = await getDoc(sourceRef);
    const sourceBookingId = sourcePreSnap.exists()
      ? String(sourcePreSnap.data().currentBookingId || '')
      : '';

    let masterInvoiceSnap: { id: string; data: Invoice } | null = null;
    if (sourceBookingId) {
      const invQ = await getDocs(
        query(collection(db, 'invoices'), where('bookingId', '==', sourceBookingId), limit(10))
      );
      for (const d of invQ.docs) {
        const inv = normalizeDoc<Invoice>(d.id, d.data());
        if (inv.paymentStatus !== 'REFUNDED') {
          masterInvoiceSnap = { id: d.id, data: inv };
          break;
        }
      }
    }

    await runTransaction(db, async (tx) => {
      // Execute ALL Firestore reads before ANY writes
      const sSnap = await tx.get(sourceRef);
      const tSnap = await tx.get(targetRef);
      if (!sSnap.exists() || !tSnap.exists()) {
        throw new DomainError('Source or target station not found.');
      }
      const source = normalizeDoc<Station>(sSnap.id, sSnap.data());
      const target = normalizeDoc<Station>(tSnap.id, tSnap.data());
      sourceName = source.name;
      targetName = target.name;

      if (source.status !== 'RUNNING' && source.status !== 'PAUSED') {
        throw new DomainError(`${source.name} has no active running or paused session to move.`);
      }
      if (target.status !== 'AVAILABLE') {
        throw new DomainError(`${target.name} is not free right now (${target.status}).`);
      }

      const nowMs = Date.now();
      let bookingData: Booking | null = null;
      let slotExists = false;
      if (source.currentBookingId) {
        const bSnap = await tx.get(doc(db, 'bookings', source.currentBookingId));
        if (bSnap.exists()) {
          bookingData = normalizeDoc<Booking>(bSnap.id, bSnap.data());
          customerName = bookingData.customerName || 'Player';
          const slotSnap = await tx.get(doc(db, 'availability_slots', `slot_${bookingData.id}`));
          slotExists = slotSnap.exists();
        }
      }

      // Now execute writes
      tx.update(targetRef, {
        status: source.status,
        currentBookingId: source.currentBookingId,
        selectedGameId: source.selectedGameId,
        selectedGameName: source.selectedGameName,
        startedAtMs: source.startedAtMs,
        pausedAtMs: source.pausedAtMs,
        accumulatedPausedMs: source.accumulatedPausedMs,
        bookedDurationMinutes: source.bookedDurationMinutes,
        isUnlimited: source.isUnlimited,
        hourlyRate: source.hourlyRate,
        alarmAcknowledged: source.alarmAcknowledged,
        updatedAt: nowMs,
      });

      if (bookingData) {
        tx.update(doc(db, 'bookings', bookingData.id), {
          stationId: target.id,
          stationNumber: target.stationNumber,
          updatedAt: nowMs,
        });
        if (slotExists) {
          tx.update(doc(db, 'availability_slots', `slot_${bookingData.id}`), {
            stationId: target.id,
            updatedAt: nowMs,
          });
        }
        if (masterInvoiceSnap) {
          const updatedItems = masterInvoiceSnap.data.items.map((it) =>
            it.type === 'GAMING'
              ? {
                  ...it,
                  name: `${target.name} — ${
                    source.selectedGameName || bookingData?.gameName || 'PlayStation Session'
                  }`,
                }
              : it
          );
          tx.update(doc(db, 'invoices', masterInvoiceSnap.id), {
            stationNumber: target.stationNumber,
            items: updatedItems,
          });
        }
      }

      tx.update(sourceRef, {
        status: 'AVAILABLE',
        currentBookingId: '',
        selectedGameId: '',
        selectedGameName: '',
        startedAtMs: 0,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        bookedDurationMinutes: 0,
        isUnlimited: false,
        alarmAcknowledged: true,
        updatedAt: nowMs,
      });
    });
  } catch (err) {
    rethrowDomainOrFirestoreError(err, OperationType.WRITE, `stations/${stationId}/move`);
  }

  void logActivity(
    actorEmail,
    'STAFF',
    'MOVE_STATION',
    'station',
    targetStationId,
    `Moved active session from ${sourceName} to ${targetName} (${customerName})`
  );
  return { targetStationId };
}

export async function completeAndFreeStationNoRefund(
  stationId: string
): Promise<{ fullCharge: number }> {
  const actorEmail = requireStaffAuthEmail();
  const { publicSettings, adminSettings } = await fetchPublicAndAdminSettings();
  const stationRef = doc(db, 'stations', stationId);

  let fullCharge = 0;
  let stationName = stationId;

  try {
    await runTransaction(db, async (tx) => {
      const sSnap = await tx.get(stationRef);
      if (!sSnap.exists()) {
        throw new DomainError('Station not found.');
      }
      const station = normalizeDoc<Station>(sSnap.id, sSnap.data());
      stationName = station.name;
      if (
        station.status !== 'RUNNING' &&
        station.status !== 'PAUSED' &&
        station.status !== 'COMPLETED'
      ) {
        throw new DomainError(`${station.name} is already free.`);
      }

      const nowMs = Date.now();
      let booking: Booking | null = null;
      if (station.currentBookingId) {
        const bSnap = await tx.get(doc(db, 'bookings', station.currentBookingId));
        if (bSnap.exists()) {
          booking = normalizeDoc<Booking>(bSnap.id, bSnap.data());
        }
      }

      fullCharge = booking?.paidByMembership
        ? 0
        : booking?.prepaidGamingAmount && booking.prepaidGamingAmount > 0
        ? booking.prepaidGamingAmount
        : calculateBillableGamingCharge(
            getElapsedActiveMs(station, nowMs),
            station.bookedDurationMinutes,
            station.isUnlimited,
            publicSettings.halfHourRate,
            publicSettings.hourlyRate,
            adminSettings.billingRoundingPolicy
          );

      if (booking) {
        tx.update(doc(db, 'bookings', booking.id), {
          status: 'COMPLETED',
          endedAtMs: nowMs,
          gamingCharge: booking.paidByMembership
            ? booking.gamingCharge || 0
            : Math.max(booking.gamingCharge || 0, fullCharge),
          alarmAcknowledged: true,
          updatedAt: nowMs,
        });
        tx.delete(doc(db, 'availability_slots', `slot_${booking.id}`));
      }

      tx.update(stationRef, {
        status: 'AVAILABLE',
        currentBookingId: '',
        selectedGameId: '',
        selectedGameName: '',
        startedAtMs: 0,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        bookedDurationMinutes: 0,
        isUnlimited: false,
        alarmAcknowledged: true,
        updatedAt: nowMs,
      });
    });
  } catch (err) {
    rethrowDomainOrFirestoreError(err, OperationType.WRITE, `stations/${stationId}/complete_free`);
  }

  void logActivity(
    actorEmail,
    'STAFF',
    'FINISH_EARLY_NO_REFUND',
    'station',
    stationId,
    `Freed ${stationName} early (No Refund — Full ৳${fullCharge} retained)`
  );
  return { fullCharge };
}

export async function processPosCheckout(params: {
  customerName: string;
  customerPhone: string;
  station?: Station;
  booking?: Booking;
  keepActiveStationRunning?: boolean;
  startGameSession?: {
    gameId: string;
    durationMinutes: number;
    isUnlimited: boolean;
  };
  gamingCharge: number;
  cartItems: { product: Product; quantity: number }[];
  discountAmount: number;
  amountReceived: number;
  mobileAmount?: number;
  paymentMethod: PaymentMethod;
  staffEmail: string;
  actorRole: StaffRole;
  preloadedPublicSettings?: PublicSettings;
  preloadedGame?: Game;
  preloadedCustomer?: Customer;
  preloadedCustomers?: Customer[];
  preloadedMasterInvoice?: Invoice;
  skipMasterInvoiceLookup?: boolean;
}): Promise<{
  invoice: Invoice;
  checkoutMeta: PosCheckoutMeta;
  startedStation?: Station;
  startedBooking?: Booking;
}> {
  const actorEmail = requireStaffAuthEmail();
  const publicSettings =
    params.preloadedPublicSettings || (await fetchPublicAndAdminSettings()).publicSettings;

  const customerName = (params.customerName.trim() || 'Walk-in Customer').slice(0, 100);
  const cleanPhone = sanitizePhone(params.customerPhone);
  const gamingCharge = Math.max(0, Math.round(Number(params.gamingCharge) || 0));
  const discountAmount = Math.max(0, Math.round(Number(params.discountAmount) || 0));
  const amountReceived = Math.max(0, Math.round(Number(params.amountReceived) || 0));
  const mobileAmount = Math.max(0, Math.round(Number(params.mobileAmount) || 0));
  const keepActiveStationRunning = Boolean(params.keepActiveStationRunning);

  const isExpiredPrevStation = Boolean(
    params.station &&
      params.station.status === 'RUNNING' &&
      !params.station.isUnlimited &&
      getStationTimerState(params.station, Date.now()).isTimeCompleted
  );
  const startingNewSession = Boolean(
    params.startGameSession?.gameId &&
      params.station &&
      (params.station.status === 'AVAILABLE' || isExpiredPrevStation) &&
      !params.booking
  );

  // Resolve game, customer, and existing master invoice from live in-memory state first
  // (zero extra Firestore round-trips on the happy path).
  const needsGameRead = Boolean(
    startingNewSession &&
      params.startGameSession?.gameId &&
      (!params.preloadedGame || params.preloadedGame.id !== params.startGameSession.gameId)
  );
  const needsMasterInvoiceRead = Boolean(
    params.booking &&
      !startingNewSession &&
      !params.preloadedMasterInvoice &&
      !params.skipMasterInvoiceLookup
  );

  let startGameObj: Game | undefined =
    startingNewSession && params.preloadedGame?.id === params.startGameSession?.gameId
      ? params.preloadedGame
      : undefined;

  let existingMasterInvoice: Invoice | undefined = params.preloadedMasterInvoice;
  let preloadedCustomer: Customer | undefined = params.preloadedCustomer;

  if (!preloadedCustomer && params.booking?.customerId && params.preloadedCustomers) {
    preloadedCustomer = params.preloadedCustomers.find((c) => c.id === params.booking!.customerId);
  }
  if (!preloadedCustomer && cleanPhone !== 'Walk-in' && params.preloadedCustomers) {
    preloadedCustomer = params.preloadedCustomers.find((c) => c.phone === cleanPhone);
  }

  const needsCustomerRead = Boolean(
    !preloadedCustomer &&
      !params.preloadedCustomers &&
      params.booking?.customerId
  );

  // Execute any fallback reads in parallel instead of sequentially
  const [gameSnap, custSnap, invSnap] = await Promise.all([
    needsGameRead && params.startGameSession?.gameId
      ? getDoc(doc(db, 'games', params.startGameSession.gameId))
      : Promise.resolve(null),
    needsCustomerRead && params.booking?.customerId
      ? getDoc(doc(db, 'customers', params.booking.customerId))
      : Promise.resolve(null),
    needsMasterInvoiceRead && params.booking
      ? getDocs(
          query(collection(db, 'invoices'), where('bookingId', '==', params.booking.id), limit(10))
        )
      : Promise.resolve(null),
  ]);

  if (gameSnap) {
    if (!gameSnap.exists()) {
      throw new Error('Selected game not found.');
    }
    startGameObj = normalizeDoc<Game>(gameSnap.id, gameSnap.data());
  }
  if (custSnap && custSnap.exists()) {
    preloadedCustomer = normalizeDoc<Customer>(custSnap.id, custSnap.data());
  }
  if (invSnap) {
    for (const d of invSnap.docs) {
      const inv = normalizeDoc<Invoice>(d.id, d.data());
      if (inv.paymentStatus !== 'REFUNDED') {
        existingMasterInvoice = inv;
        break;
      }
    }
  }

  // If this checkout needs a brand-new customer record, write it atomically inside
  // the SAME batch/transaction instead of making a separate round-trip!
  const shouldCreateCustomer = Boolean(
    !preloadedCustomer && (params.customerPhone.trim() || startingNewSession)
  );
  const newCustomerToCreate: Customer | undefined = shouldCreateCustomer
    ? {
        id: generateId('cust'),
        name: customerName,
        phone: cleanPhone,
        totalVisits: 0,
        totalSpent: 0,
        outstandingDue: 0,
        notes: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
    : undefined;
  const effectiveCustomer = preloadedCustomer || newCustomerToCreate;

  const validCart = params.cartItems
    .map((line) => ({
      product: line.product,
      quantity: Math.max(0, Math.round(Number(line.quantity) || 0)),
    }))
    .filter((line) => line.quantity > 0);

  let targetInvoice!: Invoice;
  let checkoutMeta!: PosCheckoutMeta;
  let finalStartedBooking: Booking | undefined;
  let finalStartedStation: Station | undefined;

  type AtomicWriter = {
    set: (ref: ReturnType<typeof doc>, data: unknown) => void;
    update: (ref: ReturnType<typeof doc>, data: Record<string, unknown>) => void;
    delete: (ref: ReturnType<typeof doc>) => void;
  };

  const applyCheckoutWrites = (
    writer: AtomicWriter,
    resolvedCart: { product: Product; quantity: number }[]
  ) => {

      const items: InvoiceItem[] = [];
      if (gamingCharge > 0 && params.station) {
        items.push({
          type: 'GAMING',
          refId: params.booking?.id || params.station.id,
          name: `${params.station.name} — ${
            startGameObj?.name || params.station.selectedGameName || 'PlayStation Session'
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
        throw new DomainError('Cannot generate an empty invoice.');
      }

      const subtotal = Math.round(gamingCharge + foodCharge);
      const safeDiscount = Math.min(subtotal, discountAmount);
      const grandTotal = Math.max(0, subtotal - safeDiscount);
      const depositAlreadyPaid = params.booking?.depositAmount || 0;
      const netPayable = Math.max(0, grandTotal - depositAlreadyPaid);

      const changeReturned =
        params.paymentMethod === 'CASH' || params.paymentMethod === 'MIXED'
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

      const today = getTodayDateStr();
      const nowMs = Date.now();
      const invoiceId = generateId('inv');
      const invoiceNumber = generateCode('INV');

      let startedBooking: Booking | undefined;
      if (startingNewSession && params.station && startGameObj) {
        const startDuration = Math.max(0, Number(params.startGameSession?.durationMinutes) || 0);
        const startUnlimited = Boolean(params.startGameSession?.isUnlimited);
        const newBookingId = generateId('bk');
        const newBookingCode = generateCode('AGZ');
        const newTokenNumber = generateCode('TKN');
        const startTimeSlot = new Date(nowMs).toTimeString().slice(0, 5);

        // If replacing a just-expired session on this station, close its old booking cleanly
        if (isExpiredPrevStation && params.station.currentBookingId) {
          writer.update(doc(db, 'bookings', params.station.currentBookingId), {
            status: 'COMPLETED',
            endedAtMs: nowMs,
            updatedAt: nowMs,
          });
          writer.delete(doc(db, 'availability_slots', `slot_${params.station.currentBookingId}`));
        }

        startedBooking = {
          id: newBookingId,
          bookingCode: newBookingCode,
          tokenNumber: newTokenNumber,
          source: 'WALKIN_POS',
          customerId: effectiveCustomer?.id,
          customerName,
          customerPhone: cleanPhone,
          stationId: params.station.id,
          stationNumber: params.station.stationNumber,
          gameId: startGameObj.id,
          gameName: startGameObj.name.slice(0, 120),
          bookingDate: today,
          startTimeSlot,
          durationMinutes: startDuration,
          isUnlimited: startUnlimited,
          specialRequest: '',
          status: 'RUNNING',
          depositAmount: 0,
          prepaidGamingAmount: gamingCharge,
          hourlyRate: publicSettings.hourlyRate,
          gamingCharge,
          paymentStatus: outstandingBalance === 0 ? 'PAID' : 'PARTIAL',
          startedAtMs: nowMs,
          pausedAtMs: 0,
          accumulatedPausedMs: 0,
          extendedMinutes: 0,
          alarmAcknowledged: false,
          staffEmail: actorEmail,
          createdAt: nowMs,
          updatedAt: nowMs,
        };
        finalStartedBooking = startedBooking;
        writer.set(
          doc(db, 'bookings', newBookingId),
          cleanForFirestore(startedBooking as unknown as Record<string, unknown>)
        );

        const nextStationPatch = {
          status: 'RUNNING' as const,
          currentBookingId: newBookingId,
          selectedGameId: startGameObj.id,
          selectedGameName: startGameObj.name.slice(0, 120),
          startedAtMs: nowMs,
          pausedAtMs: 0,
          accumulatedPausedMs: 0,
          bookedDurationMinutes: startDuration,
          isUnlimited: startUnlimited,
          hourlyRate: publicSettings.hourlyRate,
          alarmAcknowledged: false,
          updatedAt: nowMs,
        };
        finalStartedStation = { ...params.station, ...nextStationPatch };
        writer.update(doc(db, 'stations', params.station.id), nextStationPatch);

        writer.set(doc(db, 'availability_slots', `slot_${newBookingId}`), {
          bookingId: newBookingId,
          stationId: params.station.id,
          bookingDate: today,
          startTimeSlot,
          durationMinutes: startDuration > 0 ? startDuration + CRASH_BUFFER_MINUTES : 120,
          status: 'RUNNING',
          updatedAt: nowMs,
        });
      }

      const activeOrStartedBooking = params.booking || startedBooking;
      let previousPaidTotal = 0;

      if (existingMasterInvoice) {
        previousPaidTotal = existingMasterInvoice.grandTotal;
        const mergedItems = existingMasterInvoice.items.map((l) => ({ ...l }));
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

        const nextOutstanding = Math.max(
          0,
          existingMasterInvoice.outstandingBalance + outstandingBalance
        );
        const updatedInvoice: Invoice = {
          ...existingMasterInvoice,
          items: mergedItems.slice(0, 50),
          gamingCharge: existingMasterInvoice.gamingCharge + gamingCharge,
          foodCharge: existingMasterInvoice.foodCharge + foodCharge,
          discountAmount: existingMasterInvoice.discountAmount + safeDiscount,
          subtotal: existingMasterInvoice.subtotal + subtotal,
          grandTotal: existingMasterInvoice.grandTotal + grandTotal,
          amountReceived: existingMasterInvoice.amountReceived + amountReceived,
          changeReturned: existingMasterInvoice.changeReturned + changeReturned,
          outstandingBalance: nextOutstanding,
          paymentStatus: nextOutstanding === 0 ? 'PAID' : 'PARTIAL',
        };
        writer.update(
          doc(db, 'invoices', existingMasterInvoice.id),
          cleanForFirestore(updatedInvoice as unknown as Record<string, unknown>)
        );
        targetInvoice = updatedInvoice;
      } else {
        const invoice: Invoice = {
          id: invoiceId,
          invoiceNumber,
          businessDate: today,
          ...(activeOrStartedBooking?.id ? { bookingId: activeOrStartedBooking.id } : {}),
          ...(activeOrStartedBooking?.tokenNumber
            ? { tokenNumber: activeOrStartedBooking.tokenNumber }
            : {}),
          ...(effectiveCustomer?.id ? { customerId: effectiveCustomer.id } : {}),
          customerName,
          customerPhone: cleanPhone,
          ...(params.station?.stationNumber ? { stationNumber: params.station.stationNumber } : {}),
          gamingCharge,
          foodCharge,
          discountAmount: safeDiscount,
          subtotal,
          grandTotal,
          amountReceived,
          changeReturned,
          outstandingBalance,
          refundedAmount: 0,
          paymentMethod: params.paymentMethod,
          paymentStatus,
          items: items.slice(0, 50),
          staffEmail: actorEmail,
          createdAt: nowMs,
        };
        writer.set(
          doc(db, 'invoices', invoiceId),
          cleanForFirestore(invoice as unknown as Record<string, unknown>)
        );
        targetInvoice = invoice;
      }

      const refInvoiceId = targetInvoice.id;
      const refInvoiceNumber = targetInvoice.invoiceNumber;

      for (const item of resolvedCart) {
        const prevStock = item.product.stockQuantity;
        const newStock = Math.max(0, prevStock - item.quantity);
        writer.update(doc(db, 'products', item.product.id), {
          stockQuantity: newStock,
          updatedAt: nowMs,
        });
        writer.set(doc(db, 'inventory_transactions', generateId('invtx')), {
          productId: item.product.id,
          productName: item.product.name.slice(0, 120),
          type: 'SALE',
          quantityDelta: -item.quantity,
          previousStock: prevStock,
          newStock,
          invoiceId: refInvoiceId,
          note: `POS Sale (${refInvoiceNumber})`.slice(0, 240),
          staffEmail: actorEmail,
          createdAt: nowMs,
        });
      }

      if (appliedTowardBill > 0) {
        if (params.paymentMethod === 'CASH') {
          writer.set(doc(db, 'cash_movements', generateId('mov')), {
            businessDate: today,
            type: 'SALE_CASH',
            amount: appliedTowardBill,
            description: (existingMasterInvoice
              ? `Mid-Game Add-on Cash (${refInvoiceNumber})`
              : `POS Cash Payment (${refInvoiceNumber})`
            ).slice(0, 240),
            referenceId: refInvoiceId,
            staffEmail: actorEmail,
            createdAt: nowMs,
          });
        } else if (params.paymentMethod === 'MOBILE') {
          writer.set(doc(db, 'cash_movements', generateId('mov')), {
            businessDate: today,
            type: 'SALE_MOBILE',
            amount: appliedTowardBill,
            description: `POS Mobile Payment (${refInvoiceNumber})`.slice(0, 240),
            referenceId: refInvoiceId,
            staffEmail: actorEmail,
            createdAt: nowMs,
          });
        } else if (params.paymentMethod === 'MIXED') {
          const mobileApplied = Math.min(appliedTowardBill, mobileAmount);
          const cashApplied = Math.max(0, appliedTowardBill - mobileApplied);
          if (cashApplied > 0) {
            writer.set(doc(db, 'cash_movements', generateId('mov')), {
              businessDate: today,
              type: 'SALE_CASH',
              amount: cashApplied,
              description: `POS Mixed Cash Portion (${refInvoiceNumber})`.slice(0, 240),
              referenceId: refInvoiceId,
              staffEmail: actorEmail,
              createdAt: nowMs,
            });
          }
          if (mobileApplied > 0) {
            writer.set(doc(db, 'cash_movements', generateId('mov')), {
              businessDate: today,
              type: 'SALE_MOBILE',
              amount: mobileApplied,
              description: `POS Mixed Mobile Portion (${refInvoiceNumber})`.slice(0, 240),
              referenceId: refInvoiceId,
              staffEmail: actorEmail,
              createdAt: nowMs,
            });
          }
        }
      }

      if (params.station && !startingNewSession && !keepActiveStationRunning) {
        writer.update(doc(db, 'stations', params.station.id), {
          status: 'AVAILABLE',
          currentBookingId: '',
          selectedGameId: '',
          selectedGameName: '',
          startedAtMs: 0,
          pausedAtMs: 0,
          accumulatedPausedMs: 0,
          bookedDurationMinutes: 0,
          isUnlimited: false,
          alarmAcknowledged: true,
          updatedAt: nowMs,
        });
      }

      if (params.booking && !startingNewSession) {
        if (keepActiveStationRunning) {
          const bookingUpdate: Record<string, unknown> = { updatedAt: nowMs };
          if (gamingCharge > 0) {
            bookingUpdate.prepaidGamingAmount =
              (params.booking.prepaidGamingAmount || 0) + gamingCharge;
          }
          writer.update(doc(db, 'bookings', params.booking.id), bookingUpdate);
        } else {
          writer.update(doc(db, 'bookings', params.booking.id), {
            status: 'COMPLETED',
            endedAtMs: params.booking.endedAtMs || nowMs,
            gamingCharge: (params.booking.prepaidGamingAmount || 0) + gamingCharge,
            depositAmount: 0,
            paymentStatus: outstandingBalance === 0 ? 'PAID' : 'PARTIAL',
            updatedAt: nowMs,
          });
          writer.delete(doc(db, 'availability_slots', `slot_${params.booking.id}`));
        }
      }

      if (newCustomerToCreate) {
        writer.set(
          doc(db, 'customers', newCustomerToCreate.id),
          cleanForFirestore({
            ...newCustomerToCreate,
            totalVisits: 1,
            totalSpent: appliedTowardBill,
            outstandingDue: outstandingBalance,
            updatedAt: nowMs,
          } as unknown as Record<string, unknown>)
        );
      } else if (preloadedCustomer) {
        writer.update(doc(db, 'customers', preloadedCustomer.id), {
          name:
            customerName !== 'Walk-in Customer' && preloadedCustomer.name === 'Walk-in Customer'
              ? customerName
              : preloadedCustomer.name,
          totalVisits: existingMasterInvoice
            ? preloadedCustomer.totalVisits || 1
            : (preloadedCustomer.totalVisits || 0) + 1,
          totalSpent: (preloadedCustomer.totalSpent || 0) + appliedTowardBill,
          outstandingDue: (preloadedCustomer.outstandingDue || 0) + outstandingBalance,
          updatedAt: nowMs,
        });
      }

      checkoutMeta = {
        isMergedSessionBill: Boolean(existingMasterInvoice),
        previousPaidTotal,
        newlyAddedTotal: netPayable,
        newlyAddedItems: items,
        nowCashGiven: amountReceived,
        nowCashback: changeReturned,
      };
  };

  try {
    if (validCart.length === 0) {
      // Fast path: Gaming-only checkout needs ZERO transaction reads — single atomic batch commit!
      const batch = writeBatch(db);
      applyCheckoutWrites(
        {
          set: (ref, data) => batch.set(ref, data as Record<string, unknown>),
          update: (ref, data) => batch.update(ref, data),
          delete: (ref) => batch.delete(ref),
        },
        []
      );
      await batch.commit();
    } else {
      // Food/Drink cart checkout: read ALL products in parallel inside the atomic transaction
      await runTransaction(db, async (tx) => {
        const snaps = await Promise.all(
          validCart.map((line) => tx.get(doc(db, 'products', line.product.id)))
        );
        const resolvedCart: { product: Product; quantity: number }[] = [];
        for (let i = 0; i < validCart.length; i++) {
          const line = validCart[i];
          const pSnap = snaps[i];
          if (!pSnap.exists()) {
            throw new DomainError(`Product not found (${line.product.name}).`);
          }
          const prod = normalizeDoc<Product>(pSnap.id, pSnap.data());
          if (prod.stockQuantity < line.quantity) {
            throw new DomainError(
              `Insufficient stock for ${prod.name}. Available: ${prod.stockQuantity}`
            );
          }
          resolvedCart.push({ product: prod, quantity: line.quantity });
        }
        applyCheckoutWrites(
          {
            set: (ref, data) => tx.set(ref, data as Record<string, unknown>),
            update: (ref, data) => tx.update(ref, data),
            delete: (ref) => tx.delete(ref),
          },
          resolvedCart
        );
      });
    }
  } catch (err) {
    rethrowDomainOrFirestoreError(err, OperationType.WRITE, 'pos_checkout');
  }

  // Non-blocking audit log so checkout finishes immediately
  void logActivity(
    actorEmail,
    params.actorRole,
    'POS_CHECKOUT',
    'invoice',
    targetInvoice.id,
    `${existingMasterInvoice ? 'Updated' : 'Issued'} ${targetInvoice.invoiceNumber} for ${
      targetInvoice.customerName
    } | Session Total: ৳${targetInvoice.grandTotal} | Paid Now: ৳${amountReceived} | Return: ৳${checkoutMeta.nowCashback}`
  );
  return {
    invoice: targetInvoice,
    checkoutMeta,
    startedStation: finalStartedStation,
    startedBooking: finalStartedBooking,
  };
}

export async function acceptPreBooking(
  booking: Booking,
  existingSlots: AvailabilitySlot[],
  depositAmount: number,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const safeDeposit = Math.max(0, Number(depositAmount) || 0);

  const conflict = existingSlots.some(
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
    throw new Error(
      'Cannot accept: Another confirmed or running booking overlaps this station and time slot.'
    );
  }

  const nowMs = Date.now();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings', booking.id), {
      status: 'CONFIRMED',
      depositAmount: safeDeposit,
      paymentStatus: safeDeposit > 0 ? 'PARTIAL' : 'UNPAID',
      staffEmail: actorEmail,
      updatedAt: nowMs,
    });
    batch.set(doc(db, 'availability_slots', `slot_${booking.id}`), {
      bookingId: booking.id,
      stationId: booking.stationId,
      bookingDate: booking.bookingDate,
      startTimeSlot: booking.startTimeSlot,
      durationMinutes: booking.durationMinutes > 0 ? booking.durationMinutes : 120,
      status: 'CONFIRMED',
      updatedAt: nowMs,
    });
    if (safeDeposit > 0) {
      batch.set(doc(db, 'cash_movements', generateId('mov')), {
        businessDate: getTodayDateStr(),
        type: 'SALE_CASH',
        amount: safeDeposit,
        description: `Pre-booking deposit (${booking.bookingCode})`.slice(0, 240),
        referenceId: booking.id,
        staffEmail: actorEmail,
        createdAt: nowMs,
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `bookings/${booking.id}/accept`);
  }

  void logActivity(
    actorEmail,
    actorRole,
    'ACCEPT_PREBOOKING',
    'booking',
    booking.id,
    `Confirmed pre-booking ${booking.bookingCode} for ${booking.customerName}`
  );
}

export async function updatePreBookingStatus(
  booking: Booking,
  newStatus: 'REJECTED' | 'CANCELLED',
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const nowMs = Date.now();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings', booking.id), {
      status: newStatus,
      staffEmail: actorEmail,
      updatedAt: nowMs,
    });
    batch.delete(doc(db, 'availability_slots', `slot_${booking.id}`));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `bookings/${booking.id}/status`);
  }
  void logActivity(
    actorEmail,
    actorRole,
    `PREBOOKING_${newStatus}`,
    'booking',
    booking.id,
    `Marked booking ${booking.bookingCode} as ${newStatus}`
  );
}

export async function reschedulePreBooking(
  booking: Booking,
  stationId: string,
  stationNumber: number,
  bookingDate: string,
  startTimeSlot: string,
  existingSlots: AvailabilitySlot[],
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const conflict = existingSlots.some(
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
    throw new Error('The rescheduled slot overlaps with an existing reservation.');
  }

  const nowMs = Date.now();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'bookings', booking.id), {
      stationId,
      stationNumber,
      bookingDate,
      startTimeSlot,
      staffEmail: actorEmail,
      updatedAt: nowMs,
    });
    batch.set(doc(db, 'availability_slots', `slot_${booking.id}`), {
      bookingId: booking.id,
      stationId,
      bookingDate,
      startTimeSlot,
      durationMinutes: booking.durationMinutes > 0 ? booking.durationMinutes : 120,
      status: booking.status === 'CONFIRMED' ? 'CONFIRMED' : 'PENDING',
      updatedAt: nowMs,
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `bookings/${booking.id}/reschedule`);
  }
  void logActivity(
    actorEmail,
    actorRole,
    'RESCHEDULE_PREBOOKING',
    'booking',
    booking.id,
    `Rescheduled ${booking.bookingCode} to Station 0${stationNumber} on ${bookingDate} ${startTimeSlot}`
  );
}

export async function restockOrAdjustProduct(
  product: Product,
  newStock: number,
  txType: 'RESTOCK' | 'ADJUSTMENT',
  note: string,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const safeNewStock = Math.max(0, Number(newStock) || 0);
  const prev = product.stockQuantity;
  const delta = safeNewStock - prev;
  const nowMs = Date.now();
  const safeNote = String(note || `${txType} update`).slice(0, 240);

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'products', product.id), {
      stockQuantity: safeNewStock,
      updatedAt: nowMs,
    });
    batch.set(doc(db, 'inventory_transactions', generateId('invtx')), {
      productId: product.id,
      productName: product.name.slice(0, 120),
      type: txType,
      quantityDelta: delta,
      previousStock: prev,
      newStock: safeNewStock,
      note: safeNote,
      staffEmail: actorEmail,
      createdAt: nowMs,
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `products/${product.id}/restock`);
  }
  void logActivity(
    actorEmail,
    actorRole,
    `INVENTORY_${txType}`,
    'product',
    product.id,
    `${product.name}: ${prev} -> ${safeNewStock} (${safeNote})`
  );
}

export async function issueRefundOnInvoice(
  invoice: Invoice,
  refundAmount: number,
  reason: string,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const safeRefund = Math.min(
    invoice.grandTotal - (invoice.refundedAmount || 0),
    Math.max(1, Number(refundAmount) || 0)
  );
  if (safeRefund <= 0) {
    throw new Error('Nothing refundable remaining on this invoice.');
  }

  const totalRefunded = (invoice.refundedAmount || 0) + safeRefund;
  const nextStatus: Invoice['paymentStatus'] =
    totalRefunded >= invoice.grandTotal ? 'REFUNDED' : invoice.paymentStatus;
  const safeReason = (reason.trim() || 'Refund').slice(0, 180);

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'invoices', invoice.id), {
      refundedAmount: totalRefunded,
      paymentStatus: nextStatus,
    });
    batch.set(doc(db, 'cash_movements', generateId('mov')), {
      businessDate: getTodayDateStr(),
      type: 'REFUND',
      amount: safeRefund,
      description: `Refund for ${invoice.invoiceNumber}: ${safeReason}`.slice(0, 240),
      referenceId: invoice.id,
      staffEmail: actorEmail,
      createdAt: Date.now(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `invoices/${invoice.id}/refund`);
  }
  void logActivity(
    actorEmail,
    actorRole,
    'ISSUE_REFUND',
    'invoice',
    invoice.id,
    `Refunded ৳${safeRefund} on ${invoice.invoiceNumber} (${safeReason})`
  );
}

export async function collectCustomerDue(
  customer: Customer,
  paidAmount: number,
  method: 'CASH' | 'MOBILE',
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const safePaid = Math.min(customer.outstandingDue, Math.max(1, Number(paidAmount) || 0));
  if (safePaid <= 0) {
    throw new Error('No outstanding due balance to collect.');
  }
  const nowMs = Date.now();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'customers', customer.id), {
      outstandingDue: Math.max(0, customer.outstandingDue - safePaid),
      totalSpent: (customer.totalSpent || 0) + safePaid,
      updatedAt: nowMs,
    });
    batch.set(doc(db, 'cash_movements', generateId('mov')), {
      businessDate: getTodayDateStr(),
      type: method === 'CASH' ? 'DUE_COLLECTION' : 'SALE_MOBILE',
      amount: safePaid,
      description: `Due collection from ${customer.name} (${customer.phone})`.slice(0, 240),
      referenceId: customer.id,
      staffEmail: actorEmail,
      createdAt: nowMs,
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `customers/${customer.id}/due`);
  }
  void logActivity(
    actorEmail,
    actorRole,
    'COLLECT_DUE',
    'customer',
    customer.id,
    `Collected ৳${safePaid} (${method}) from ${customer.name}`
  );
}

export async function openBusinessDay(
  businessDate: string,
  openingCash: number,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const safeCash = Math.max(0, Number(openingCash) || 0);
  const nowMs = Date.now();
  const openingTime = new Date().toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  try {
    const dayRef = doc(db, 'business_days', businessDate);
    const existingSnap = await getDoc(dayRef);
    const batch = writeBatch(db);
    if (existingSnap.exists()) {
      batch.update(dayRef, {
        status: 'OPEN',
        openingTime,
        openingCash: safeCash,
        updatedAt: nowMs,
      });
    } else {
      batch.set(dayRef, {
        businessDate,
        status: 'OPEN',
        openingTime,
        openingCash: safeCash,
        createdAt: nowMs,
        updatedAt: nowMs,
      });
    }
    batch.set(doc(db, 'cash_movements', generateId('mov')), {
      businessDate,
      type: 'OPENING',
      amount: safeCash,
      description: `Opening register cash for ${businessDate}`,
      staffEmail: actorEmail,
      createdAt: nowMs,
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `business_days/${businessDate}`);
  }
  void logActivity(
    actorEmail,
    actorRole,
    'OPEN_BUSINESS_DAY',
    'business_day',
    businessDate,
    `Opened business day ${businessDate} with ৳${safeCash}`
  );
}

export function buildDailyReportSnapshot(params: {
  businessDate: string;
  businessDay?: BusinessDay;
  bookings: Booking[];
  invoices: Invoice[];
  cashMovements: CashMovement[];
  products: Product[];
  stations: Station[];
  actualClosingCash: number;
}): DailyReportSnapshot {
  const {
    businessDate,
    businessDay,
    bookings,
    invoices,
    cashMovements,
    products,
    stations,
    actualClosingCash,
  } = params;

  const dayBookings = bookings.filter(
    (b) => b.bookingDate === businessDate && b.status === 'COMPLETED'
  );
  const dayInvoices = invoices.filter((inv) => inv.businessDate === businessDate);
  const dayMovements = cashMovements.filter((m) => m.businessDate === businessDate);

  const totalGamingSessions = dayBookings.length;
  const totalGamingMinutes = dayBookings.reduce((sum, b) => {
    if (b.startedAtMs && b.endedAtMs) {
      const paused = b.accumulatedPausedMs || 0;
      return sum + Math.max(1, (b.endedAtMs - b.startedAtMs - paused) / 60000);
    }
    return sum + (b.durationMinutes || 0);
  }, 0);
  const totalGamingHours = totalGamingMinutes / 60;
  const getNetInvoiceGaming = (inv: Invoice) =>
    Math.max(0, (inv.gamingCharge || 0) - Math.min(inv.gamingCharge || 0, inv.refundedAmount || 0));

  const totalGamingRevenue = dayInvoices.reduce((s, inv) => s + getNetInvoiceGaming(inv), 0);

  const stationBreakdown = stations.map((st) => {
    const stInvoices = dayInvoices.filter((inv) => inv.stationNumber === st.stationNumber);
    const stBookings = dayBookings.filter((b) => b.stationNumber === st.stationNumber);
    return {
      stationNumber: st.stationNumber,
      stationName: st.name,
      bookingsCount: Math.max(stBookings.length, stInvoices.filter((i) => i.gamingCharge > 0).length),
      revenue: stInvoices.reduce((s, i) => s + getNetInvoiceGaming(i), 0),
    };
  });

  const productMap = new Map<
    string,
    { productName: string; category: string; qty: number; revenue: number }
  >();
  let totalProductsSold = 0;
  let drinksRevenue = 0;
  let snacksRevenue = 0;

  dayInvoices.forEach((inv) => {
    inv.items.forEach((item) => {
      if (item.type === 'PRODUCT') {
        totalProductsSold += item.qty;
        const prod = products.find((p) => p.id === item.refId);
        const cat = prod?.category || 'SNACKS';
        if (cat === 'DRINKS') drinksRevenue += item.total;
        else snacksRevenue += item.total;

        const existing = productMap.get(item.name);
        if (existing) {
          existing.qty += item.qty;
          existing.revenue += item.total;
        } else {
          productMap.set(item.name, {
            productName: item.name,
            category: cat,
            qty: item.qty,
            revenue: item.total,
          });
        }
      }
    });
  });

  const grossSales = dayInvoices.reduce((s, i) => s + (i.subtotal || 0), 0);
  const discounts = dayInvoices.reduce((s, i) => s + (i.discountAmount || 0), 0);
  const refunds = dayMovements
    .filter((m) => m.type === 'REFUND')
    .reduce((s, m) => s + m.amount, 0);
  const calculatedNetSales = Math.max(0, grossSales - discounts - refunds);
  const hasManualDailyTotal = typeof businessDay?.manualDailyTotal === 'number';
  const netSales = hasManualDailyTotal
    ? Math.max(0, Math.round(businessDay!.manualDailyTotal!))
    : calculatedNetSales;

  const cashReceived = dayMovements
    .filter((m) => m.type === 'SALE_CASH' || m.type === 'DUE_COLLECTION')
    .reduce((s, m) => s + m.amount, 0);
  const mobileReceived = dayMovements
    .filter((m) => m.type === 'SALE_MOBILE')
    .reduce((s, m) => s + m.amount, 0);
  const outstandingDues = dayInvoices.reduce((s, i) => s + (i.outstandingBalance || 0), 0);
  const changeReturned = dayInvoices.reduce((s, i) => s + (i.changeReturned || 0), 0);
  const totalExpenses = dayMovements
    .filter((m) => m.type === 'EXPENSE')
    .reduce((s, m) => s + m.amount, 0);

  const openingCash = businessDay?.openingCash || 0;
  const expectedClosingCash = openingCash + cashReceived - refunds - totalExpenses;
  const cashDifference = actualClosingCash - expectedClosingCash;

  return {
    businessDate,
    openingTime: businessDay?.openingTime || '10:00 AM',
    closingTime:
      businessDay?.closingTime ||
      new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }),
    totalGamingSessions,
    totalGamingHours,
    totalGamingRevenue,
    stationBreakdown,
    totalProductsSold,
    drinksRevenue,
    snacksRevenue,
    productBreakdown: Array.from(productMap.values()),
    grossSales,
    discounts,
    refunds,
    calculatedNetSales,
    ...(hasManualDailyTotal ? { manualDailyTotal: netSales } : {}),
    netSales,
    cashReceived,
    mobileReceived,
    outstandingDues,
    changeReturned,
    totalExpenses,
    openingCash,
    expectedClosingCash,
    actualClosingCash,
    cashDifference,
  };
}

export async function closeBusinessDay(
  snapshot: DailyReportSnapshot,
  _staffEmail: string,
  actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  if (!snapshot?.businessDate) {
    throw new Error('Valid closing report snapshot required.');
  }
  const nowMs = Date.now();
  const dayRef = doc(db, 'business_days', snapshot.businessDate);

  try {
    const existingSnap = await getDoc(dayRef);
    const existingDay = existingSnap.exists()
      ? normalizeDoc<BusinessDay>(existingSnap.id, existingSnap.data())
      : undefined;

    const finalSnapshot: DailyReportSnapshot =
      typeof existingDay?.manualDailyTotal === 'number'
        ? {
            ...snapshot,
            calculatedNetSales: snapshot.calculatedNetSales ?? snapshot.netSales,
            manualDailyTotal: existingDay.manualDailyTotal,
            netSales: existingDay.manualDailyTotal,
          }
        : snapshot;

    const closedDoc = cleanForFirestore({
      ...(existingDay || {}),
      businessDate: snapshot.businessDate,
      status: 'CLOSED',
      openingTime: snapshot.openingTime,
      closingTime: snapshot.closingTime,
      openingCash: snapshot.openingCash,
      expectedClosingCash: snapshot.expectedClosingCash,
      actualClosingCash: snapshot.actualClosingCash,
      cashDifference: snapshot.cashDifference,
      closedByEmail: actorEmail,
      reportSnapshot: finalSnapshot,
      createdAt: existingDay?.createdAt || nowMs,
      updatedAt: nowMs,
    });

    if (existingSnap.exists()) {
      await updateDoc(dayRef, closedDoc);
    } else {
      await setDoc(dayRef, closedDoc);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `business_days/${snapshot.businessDate}/close`);
  }

  void logActivity(
    actorEmail,
    actorRole,
    'CLOSE_BUSINESS_DAY',
    'business_day',
    snapshot.businessDate,
    `Closed business day ${snapshot.businessDate}. Expected Cash: ৳${snapshot.expectedClosingCash}, Actual: ৳${snapshot.actualClosingCash}, Diff: ৳${snapshot.cashDifference}`
  );
}

async function clearManualEntryForDate(targetDate: string, actorEmail: string, nowMs: number): Promise<void> {
  const dayRef = doc(db, 'business_days', targetDate);
  const existingSnap = await getDoc(dayRef);
  if (!existingSnap.exists()) return;
  const existing = normalizeDoc<BusinessDay>(existingSnap.id, existingSnap.data());

  const movSnap = await getDocs(
    query(collection(db, 'cash_movements'), where('businessDate', '==', targetDate), limit(1))
  );
  const hasCashOrClosedHistory =
    existing.status === 'CLOSED' || Boolean(existing.reportSnapshot) || !movSnap.empty;

  if (!hasCashOrClosedHistory) {
    await deleteDoc(dayRef);
    return;
  }

  const updatePayload: Record<string, unknown> = {
    manualDailyTotal: deleteField(),
    manualAdjustmentNote: deleteField(),
    manualUpdatedAt: nowMs,
    manualUpdatedBy: actorEmail,
    updatedAt: nowMs,
  };
  if (existing.reportSnapshot) {
    const nextSnap = { ...existing.reportSnapshot };
    if (typeof nextSnap.calculatedNetSales === 'number') {
      nextSnap.netSales = nextSnap.calculatedNetSales;
    }
    delete nextSnap.manualDailyTotal;
    updatePayload.reportSnapshot = nextSnap;
  }
  await updateDoc(dayRef, updatePayload);
}

export async function updateDailyTotalOverride(params: {
  businessDate: string;
  previousBusinessDate?: string;
  dailyTotal?: number;
  note?: string;
  resetToAuto?: boolean;
  deleteEntry?: boolean;
  existingRecord?: BusinessDay;
}): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const businessDate = (params.businessDate || getTodayDateStr()).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    throw new Error('Valid YYYY-MM-DD business date is required.');
  }

  const previousBusinessDate = (params.previousBusinessDate || '').trim();
  if (previousBusinessDate && !/^\d{4}-\d{2}-\d{2}$/.test(previousBusinessDate)) {
    throw new Error('Valid YYYY-MM-DD previousBusinessDate is required.');
  }

  const nowMs = Date.now();
  const note = (params.note || '').trim().slice(0, 140);

  try {
    if (params.deleteEntry || params.resetToAuto) {
      await clearManualEntryForDate(businessDate, actorEmail, nowMs);
      void logActivity(
        actorEmail,
        'STAFF',
        params.deleteEntry ? 'DELETE_LEDGER_ENTRY' : 'RESET_DAILY_TOTAL',
        'business_day',
        businessDate,
        params.deleteEntry
          ? `Deleted manual ledger entry for ${businessDate}`
          : `Reset daily total for ${businessDate}`
      );
      return;
    }

    const rawTotal = Number(params.dailyTotal);
    if (!Number.isFinite(rawTotal) || rawTotal < 0) {
      throw new Error('Daily total income must be 0 or greater.');
    }
    const dailyTotal = Math.max(0, Math.round(rawTotal));

    if (previousBusinessDate && previousBusinessDate !== businessDate) {
      await clearManualEntryForDate(previousBusinessDate, actorEmail, nowMs);
    }

    const dayRef = doc(db, 'business_days', businessDate);
    // Use live in-memory record when supplied to avoid an extra blocking getDoc round-trip!
    let existing: BusinessDay | undefined =
      params.existingRecord && params.existingRecord.businessDate === businessDate
        ? params.existingRecord
        : undefined;
    if (!existing && !params.existingRecord) {
      const existingSnap = await getDoc(dayRef);
      if (existingSnap.exists()) {
        existing = normalizeDoc<BusinessDay>(existingSnap.id, existingSnap.data());
      }
    }

    if (existing) {
      const updatePayload: Record<string, unknown> = {
        businessDate: existing.businessDate || businessDate,
        status: existing.status === 'CLOSED' ? 'CLOSED' : 'OPEN',
        openingTime: existing.openingTime || '10:00 AM',
        openingCash: typeof existing.openingCash === 'number' ? Math.max(0, existing.openingCash) : 0,
        manualDailyTotal: dailyTotal,
        manualAdjustmentNote: note,
        manualUpdatedAt: nowMs,
        manualUpdatedBy: actorEmail,
        updatedAt: nowMs,
      };
      if (existing.reportSnapshot) {
        updatePayload.reportSnapshot = {
          ...existing.reportSnapshot,
          calculatedNetSales: existing.reportSnapshot.calculatedNetSales ?? existing.reportSnapshot.netSales,
          manualDailyTotal: dailyTotal,
          netSales: dailyTotal,
        };
      }
      await setDoc(dayRef, cleanForFirestore(updatePayload), { merge: true });
    } else {
      await setDoc(
        dayRef,
        {
          businessDate,
          status: 'OPEN',
          openingTime: '10:00 AM',
          openingCash: 0,
          manualDailyTotal: dailyTotal,
          manualAdjustmentNote: note,
          manualUpdatedAt: nowMs,
          manualUpdatedBy: actorEmail,
          createdAt: nowMs,
          updatedAt: nowMs,
        },
        { merge: true }
      );
    }

    void logActivity(
      actorEmail,
      'STAFF',
      'EDIT_DAILY_TOTAL',
      'business_day',
      businessDate,
      previousBusinessDate && previousBusinessDate !== businessDate
        ? `Moved & edited daily ledger from ${previousBusinessDate} to ${businessDate}: ৳${dailyTotal}${note ? ` (${note})` : ''}`
        : `Saved manual daily ledger for ${businessDate}: ৳${dailyTotal}${note ? ` (${note})` : ''}`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `business_days/${businessDate}/manual`);
  }
}

export interface MonthlyDailySummaryRow {
  businessDate: string;
  calculatedNetSales: number;
  finalNetSales: number;
  isManuallyEdited: boolean;
  adjustmentNote: string;
  gamingRevenue: number;
  foodRevenue: number;
  expenses: number;
}

export function buildMonthlyOwnerSummary(params: {
  monthKey: string;
  businessDays: BusinessDay[];
  bookings: Booking[];
  invoices: Invoice[];
  cashMovements: CashMovement[];
  products: Product[];
  stations: Station[];
}): {
  monthlyTotalNet: number;
  monthlyCalculatedTotal: number;
  monthlyGamingRevenue: number;
  monthlyFoodRevenue: number;
  monthlyExpenses: number;
  dailyRows: MonthlyDailySummaryRow[];
} {
  const { monthKey, businessDays } = params;
  // Manual-only ledger: never auto-generate dates/amounts from POS invoices or station bookings
  const manualDays = businessDays
    .filter(
      (d) =>
        typeof d.businessDate === 'string' &&
        d.businessDate.startsWith(monthKey) &&
        typeof d.manualDailyTotal === 'number'
    )
    .sort((a, b) => b.businessDate.localeCompare(a.businessDate));

  const dailyRows: MonthlyDailySummaryRow[] = manualDays.map((bDay) => {
    const manualAmount = Math.max(0, Math.round(bDay.manualDailyTotal || 0));
    return {
      businessDate: bDay.businessDate,
      calculatedNetSales: manualAmount,
      finalNetSales: manualAmount,
      isManuallyEdited: true,
      adjustmentNote: bDay.manualAdjustmentNote || '',
      gamingRevenue: 0,
      foodRevenue: 0,
      expenses: 0,
    };
  });

  const monthlyTotal = dailyRows.reduce((s, r) => s + r.finalNetSales, 0);
  return {
    monthlyTotalNet: monthlyTotal,
    monthlyCalculatedTotal: monthlyTotal,
    monthlyGamingRevenue: 0,
    monthlyFoodRevenue: 0,
    monthlyExpenses: 0,
    dailyRows,
  };
}

export interface LifetimeMonthBucket {
  monthKey: string;
  daysCount: number;
  totalNet: number;
}

export function buildLifetimeOwnerSummary(businessDays: BusinessDay[]): {
  lifetimeTotalNet: number;
  totalSavedDays: number;
  allDailyRows: MonthlyDailySummaryRow[];
  months: LifetimeMonthBucket[];
} {
  const manualDays = businessDays
    .filter(
      (d) =>
        typeof d.businessDate === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(d.businessDate) &&
        typeof d.manualDailyTotal === 'number'
    )
    .sort((a, b) => b.businessDate.localeCompare(a.businessDate));

  const monthMap = new Map<string, LifetimeMonthBucket>();
  const allDailyRows: MonthlyDailySummaryRow[] = manualDays.map((bDay) => {
    const manualAmount = Math.max(0, Math.round(bDay.manualDailyTotal || 0));
    const monthKey = bDay.businessDate.slice(0, 7);
    const prev = monthMap.get(monthKey);
    if (prev) {
      prev.daysCount += 1;
      prev.totalNet += manualAmount;
    } else {
      monthMap.set(monthKey, {
        monthKey,
        daysCount: 1,
        totalNet: manualAmount,
      });
    }
    return {
      businessDate: bDay.businessDate,
      calculatedNetSales: manualAmount,
      finalNetSales: manualAmount,
      isManuallyEdited: true,
      adjustmentNote: bDay.manualAdjustmentNote || '',
      gamingRevenue: 0,
      foodRevenue: 0,
      expenses: 0,
    };
  });

  const lifetimeTotalNet = allDailyRows.reduce((s, r) => s + r.finalNetSales, 0);
  const months = Array.from(monthMap.values()).sort((a, b) =>
    b.monthKey.localeCompare(a.monthKey)
  );

  return {
    lifetimeTotalNet,
    totalSavedDays: allDailyRows.length,
    allDailyRows,
    months,
  };
}

export async function importOwnerLedgerEntries(
  entries: { businessDate: string; dailyTotal: number; note?: string }[]
): Promise<number> {
  const actorEmail = requireStaffAuthEmail();
  const normalized = entries
    .map((e) => ({
      businessDate: String(e.businessDate || '').trim(),
      dailyTotal: Math.max(0, Math.round(Number(e.dailyTotal) || 0)),
      note: String(e.note || '').trim().slice(0, 140),
    }))
    .filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.businessDate));

  if (normalized.length === 0) {
    throw new Error('No valid YYYY-MM-DD entries found in backup file.');
  }

  const nowMs = Date.now();
  try {
    for (let i = 0; i < normalized.length; i += 350) {
      const chunk = normalized.slice(i, i + 350);
      const batch = writeBatch(db);
      for (const item of chunk) {
        const dayRef = doc(db, 'business_days', item.businessDate);
        batch.set(
          dayRef,
          {
            businessDate: item.businessDate,
            status: 'OPEN',
            openingTime: '10:00 AM',
            openingCash: 0,
            manualDailyTotal: item.dailyTotal,
            manualAdjustmentNote: item.note,
            manualUpdatedAt: nowMs,
            manualUpdatedBy: actorEmail,
            createdAt: nowMs,
            updatedAt: nowMs,
          },
          { merge: true }
        );
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'business_days/import');
  }

  void logActivity(
    actorEmail,
    'STAFF',
    'IMPORT_OWNER_LEDGER',
    'business_day',
    'batch',
    `Restored ${normalized.length} manual owner income ledger entries`
  );
  return normalized.length;
}

export async function addCashMovementRecord(params: {
  businessDate: string;
  type: 'EXPENSE' | 'ADJUSTMENT';
  amount: number;
  description: string;
}): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const safeAmount = Math.max(1, Number(params.amount) || 0);
  const cleanDesc = params.description.trim().slice(0, 240);
  if (!cleanDesc) throw new Error('Description is required.');

  const movId = generateId('mov');
  try {
    await setDoc(doc(db, 'cash_movements', movId), {
      businessDate: (params.businessDate || getTodayDateStr()).slice(0, 20),
      type: params.type === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'EXPENSE',
      amount: safeAmount,
      description: cleanDesc,
      staffEmail: actorEmail,
      createdAt: Date.now(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `cash_movements/${movId}`);
  }
  void logActivity(
    actorEmail,
    'STAFF',
    `CASH_${params.type}`,
    'cash_movement',
    movId,
    `${params.type}: ৳${safeAmount} — ${cleanDesc}`
  );
}

export async function saveGameRecord(game: Partial<Game>): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const name = String(game.name || '').trim().slice(0, 120);
  if (!name) throw new Error('Game name is required.');
  const coverImageUrl = String(game.coverImageUrl || '');
  if (coverImageUrl.length > MAX_IMAGE_CHARS) {
    throw new Error('Game cover image is too large (max 600 KB). Please upload a smaller image.');
  }

  const id = game.id || generateId('game');
  const gameRef = doc(db, 'games', id);
  const nowMs = Date.now();
  const payload = cleanForFirestore({
    name,
    category: game.category || 'Action',
    platform: game.platform || 'PS4 / PS5',
    description: String(game.description || '').trim().slice(0, 600),
    ageRating: String(game.ageRating || 'E').trim().slice(0, 32),
    isKidsFriendly: Boolean(game.isKidsFriendly),
    coverImageUrl,
    isAvailable: game.isAvailable ?? true,
    assignedStationIds: Array.isArray(game.assignedStationIds)
      ? game.assignedStationIds.slice(0, 6)
      : DEFAULT_STATIONS.map((s) => s.id),
    createdAt: game.createdAt || nowMs,
    updatedAt: nowMs,
  });

  try {
    const existing = await getDoc(gameRef);
    if (existing.exists()) {
      await updateDoc(gameRef, payload);
    } else {
      await setDoc(gameRef, payload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `games/${id}`);
  }
  void logActivity(actorEmail, 'MANAGER', 'SAVE_GAME', 'game', id, `Saved game ${name}`);
}

export async function toggleGameRecord(gameId: string): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const gameRef = doc(db, 'games', gameId);
  let nextName = gameId;
  let nextAvailable = true;
  try {
    const snap = await getDoc(gameRef);
    if (!snap.exists()) throw new Error('Game not found.');
    const g = normalizeDoc<Game>(snap.id, snap.data());
    nextName = g.name;
    nextAvailable = !g.isAvailable;
    await updateDoc(gameRef, {
      isAvailable: nextAvailable,
      updatedAt: Date.now(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `games/${gameId}`);
  }
  void logActivity(
    actorEmail,
    'MANAGER',
    'TOGGLE_GAME',
    'game',
    gameId,
    `${nextAvailable ? 'Enabled' : 'Disabled'} game ${nextName}`
  );
}

export async function deleteGameRecord(gameId: string): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  try {
    await deleteDoc(doc(db, 'games', gameId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `games/${gameId}`);
  }
  void logActivity(actorEmail, 'MANAGER', 'DELETE_GAME', 'game', gameId, `Deleted game ${gameId}`);
}

export async function saveProductRecord(product: Partial<Product>): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const name = String(product.name || '').trim().slice(0, 120);
  if (!name) throw new Error('Product name is required.');
  const imageUrl = String(product.imageUrl || '');
  if (imageUrl.length > MAX_IMAGE_CHARS) {
    throw new Error('Product image is too large (max 600 KB). Please upload a smaller image.');
  }

  const id = product.id || generateId('prod');
  const prodRef = doc(db, 'products', id);
  const nowMs = Date.now();
  const payload = cleanForFirestore({
    name,
    category: product.category === 'SNACKS' ? 'SNACKS' : 'DRINKS',
    subCategory: String(product.subCategory || 'Other Beverages').trim().slice(0, 80),
    price: Math.max(0, Number(product.price) || 0),
    stockQuantity: Math.max(0, Number(product.stockQuantity) || 0),
    lowStockThreshold: Math.max(0, Number(product.lowStockThreshold) || 5),
    imageUrl,
    isAvailable: product.isAvailable ?? true,
    createdAt: product.createdAt || nowMs,
    updatedAt: nowMs,
  });

  try {
    const existing = await getDoc(prodRef);
    if (existing.exists()) {
      await updateDoc(prodRef, payload);
    } else {
      await setDoc(prodRef, payload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `products/${id}`);
  }
  void logActivity(actorEmail, 'MANAGER', 'SAVE_PRODUCT', 'product', id, `Saved product ${name}`);
}

export async function toggleProductRecord(productId: string): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const prodRef = doc(db, 'products', productId);
  let nextName = productId;
  let nextAvailable = true;
  try {
    const snap = await getDoc(prodRef);
    if (!snap.exists()) throw new Error('Product not found.');
    const p = normalizeDoc<Product>(snap.id, snap.data());
    nextName = p.name;
    nextAvailable = !p.isAvailable;
    await updateDoc(prodRef, {
      isAvailable: nextAvailable,
      updatedAt: Date.now(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `products/${productId}`);
  }
  void logActivity(
    actorEmail,
    'MANAGER',
    'TOGGLE_PRODUCT',
    'product',
    productId,
    `${nextAvailable ? 'Enabled' : 'Disabled'} product ${nextName}`
  );
}

export async function deleteProductRecord(productId: string): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  try {
    await deleteDoc(doc(db, 'products', productId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `products/${productId}`);
  }
  void logActivity(
    actorEmail,
    'MANAGER',
    'DELETE_PRODUCT',
    'product',
    productId,
    `Deleted product ${productId}`
  );
}

export async function saveMediaAsset(params: {
  title: string;
  category: MediaAsset['category'];
  url: string;
}): Promise<MediaAsset> {
  const actorEmail = requireStaffAuthEmail();
  const title = (params.title.trim() || 'Media Asset').slice(0, 120);
  const url = params.url.trim();
  if (!url) throw new Error('Image URL or upload is required.');
  if (url.length > MAX_IMAGE_CHARS) {
    throw new Error('Uploaded image exceeds maximum size (600 KB). Try a smaller image.');
  }

  const id = generateId('media');
  const nowMs = Date.now();
  const asset: MediaAsset = {
    id,
    title,
    category: params.category,
    url,
    uploadedByEmail: actorEmail,
    createdAt: nowMs,
  };

  try {
    const batch = writeBatch(db);
    batch.set(
      doc(db, 'media_gallery', id),
      cleanForFirestore(asset as unknown as Record<string, unknown>)
    );
    if (params.category === 'LOGO') {
      batch.set(
        doc(db, 'settings', 'public'),
        { logoUrl: url, updatedAt: nowMs },
        { merge: true }
      );
    } else if (params.category === 'BANNER') {
      batch.set(
        doc(db, 'settings', 'public'),
        { heroBannerUrl: url, updatedAt: nowMs },
        { merge: true }
      );
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `media_gallery/${id}`);
  }
  void logActivity(
    actorEmail,
    'MANAGER',
    'UPLOAD_MEDIA',
    'media_gallery',
    id,
    `Uploaded ${params.category} asset: ${title}`
  );
  return asset;
}

export async function assignMediaTarget(params: {
  target: 'LOGO' | 'BANNER';
  url: string;
  title: string;
}): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const url = params.url.trim();
  if (!url) throw new Error('Asset URL is required.');
  if (url.length > MAX_IMAGE_CHARS) {
    throw new Error('Image exceeds maximum size (600 KB).');
  }

  const pubRef = doc(db, 'settings', 'public');
  try {
    const snap = await getDoc(pubRef);
    const current = snap.exists()
      ? (toMillisValue(snap.data()) as PublicSettings)
      : { ...DEFAULT_PUBLIC_SETTINGS };
    const next: PublicSettings = {
      ...DEFAULT_PUBLIC_SETTINGS,
      ...current,
      ...(params.target === 'LOGO' ? { logoUrl: url } : { heroBannerUrl: url }),
      updatedAt: Date.now(),
    };
    await setDoc(pubRef, cleanForFirestore(next as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings/public');
  }
  void logActivity(
    actorEmail,
    'MANAGER',
    `SET_${params.target}`,
    'settings',
    'public',
    `Updated business ${params.target.toLowerCase()} from media gallery (${params.title})`
  );
}

export async function deleteMediaAsset(assetId: string): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  try {
    await deleteDoc(doc(db, 'media_gallery', assetId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `media_gallery/${assetId}`);
  }
  void logActivity(
    actorEmail,
    'MANAGER',
    'DELETE_MEDIA',
    'media_gallery',
    assetId,
    `Deleted media asset ${assetId}`
  );
}

export async function savePublicSettingsRecord(settings: Partial<PublicSettings>): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const pubRef = doc(db, 'settings', 'public');

  try {
    const snap = await getDoc(pubRef);
    const current = snap.exists()
      ? (toMillisValue(snap.data()) as PublicSettings)
      : { ...DEFAULT_PUBLIC_SETTINGS };

    const logoUrl = String(settings.logoUrl ?? current.logoUrl ?? '');
    const heroBannerUrl = String(settings.heroBannerUrl ?? current.heroBannerUrl ?? '');
    if (logoUrl.length > MAX_IMAGE_CHARS || heroBannerUrl.length > MAX_IMAGE_CHARS) {
      throw new Error('Logo or banner image exceeds 600 KB limit.');
    }

    const next: PublicSettings = {
      businessName: String(settings.businessName ?? current.businessName).trim().slice(0, 120) || 'ANOWARA GAMING ZONE',
      tagline: String(settings.tagline ?? current.tagline).slice(0, 120),
      locationAddress: String(settings.locationAddress ?? current.locationAddress).slice(0, 240),
      phone: String(settings.phone ?? current.phone ?? '').slice(0, 40),
      whatsapp: String(settings.whatsapp ?? current.whatsapp ?? '').slice(0, 40),
      openingHours: String(settings.openingHours ?? current.openingHours ?? '').slice(0, 160),
      logoUrl,
      heroBannerUrl,
      halfHourRate: Math.max(0, Number(settings.halfHourRate ?? current.halfHourRate) || 50),
      hourlyRate: Math.max(0, Number(settings.hourlyRate ?? current.hourlyRate) || 100),
      defaultTheme: settings.defaultTheme || current.defaultTheme || 'light',
      updatedAt: Date.now(),
    };
    await setDoc(pubRef, cleanForFirestore(next as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings/public');
  }
  void logActivity(
    actorEmail,
    'MANAGER',
    'UPDATE_WEBSITE_SETTINGS',
    'settings',
    'public',
    'Updated website settings, default theme, and gaming rates.'
  );
}

export async function saveAdminSettingsRecord(settings: Partial<AdminSettings>): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const admRef = doc(db, 'settings', 'admin');

  try {
    const snap = await getDoc(admRef);
    const current = snap.exists()
      ? (toMillisValue(snap.data()) as AdminSettings)
      : { ...DEFAULT_ADMIN_SETTINGS };

    const next: AdminSettings = {
      billingRoundingPolicy: settings.billingRoundingPolicy || current.billingRoundingPolicy,
      maxCashierDiscountPercent: Math.min(
        100,
        Math.max(
          0,
          Number(settings.maxCashierDiscountPercent ?? current.maxCashierDiscountPercent) || 0
        )
      ),
      alarmSoundEnabled: settings.alarmSoundEnabled ?? current.alarmSoundEnabled,
      defaultPaperSize: settings.defaultPaperSize || current.defaultPaperSize,
      openingCashDefault: Math.max(
        0,
        Number(settings.openingCashDefault ?? current.openingCashDefault) || 0
      ),
      updatedAt: Date.now(),
    };
    await setDoc(admRef, cleanForFirestore(next as unknown as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings/admin');
  }
  void logActivity(
    actorEmail,
    'MANAGER',
    'UPDATE_ADMIN_SETTINGS',
    'settings',
    'admin',
    'Updated billing and alarm policies.'
  );
}

export async function restoreBackupPayload(payload: unknown, fileName: string): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const parsed = payload as {
    publicSettings?: Partial<PublicSettings>;
    adminSettings?: Partial<AdminSettings>;
    games?: Game[];
    products?: Product[];
    mediaGallery?: MediaAsset[];
    businessDays?: Partial<BusinessDay>[];
  };
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid backup JSON payload.');
  }

  try {
    const batch = writeBatch(db);
    const nowMs = Date.now();
    if (parsed.publicSettings) {
      batch.set(doc(db, 'settings', 'public'), {
        ...DEFAULT_PUBLIC_SETTINGS,
        ...parsed.publicSettings,
        updatedAt: nowMs,
      });
    }
    if (parsed.adminSettings) {
      batch.set(doc(db, 'settings', 'admin'), {
        ...DEFAULT_ADMIN_SETTINGS,
        ...parsed.adminSettings,
        updatedAt: nowMs,
      });
    }
    if (Array.isArray(parsed.games)) {
      for (const g of parsed.games.slice(0, 100)) {
        if (!g?.id) continue;
        batch.set(
          doc(db, 'games', g.id),
          cleanForFirestore({ ...g, updatedAt: nowMs } as unknown as Record<string, unknown>)
        );
      }
    }
    if (Array.isArray(parsed.products)) {
      for (const p of parsed.products.slice(0, 100)) {
        if (!p?.id) continue;
        batch.set(
          doc(db, 'products', p.id),
          cleanForFirestore({ ...p, updatedAt: nowMs } as unknown as Record<string, unknown>)
        );
      }
    }
    if (Array.isArray(parsed.mediaGallery)) {
      for (const m of parsed.mediaGallery.slice(0, 100)) {
        if (!m?.id) continue;
        batch.set(
          doc(db, 'media_gallery', m.id),
          cleanForFirestore({
            ...m,
            uploadedByEmail: m.uploadedByEmail || actorEmail,
          } as unknown as Record<string, unknown>)
        );
      }
    }
    await batch.commit();

    if (Array.isArray(parsed.businessDays) && parsed.businessDays.length > 0) {
      const validDays = parsed.businessDays.filter(
        (d) =>
          typeof d?.businessDate === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(d.businessDate) &&
          typeof d.manualDailyTotal === 'number'
      );
      if (validDays.length > 0) {
        await importOwnerLedgerEntries(
          validDays.map((d) => ({
            businessDate: d.businessDate!,
            dailyTotal: Number(d.manualDailyTotal) || 0,
            note: d.manualAdjustmentNote || '',
          }))
        );
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'backup/restore');
  }
  void logActivity(
    actorEmail,
    'SUPER_ADMIN',
    'RESTORE_BACKUP',
    'system',
    'backup',
    `Restored configuration, catalog, and owner ledger from ${fileName}`
  );
}

export async function saveStaffMember(
  staff: StaffMember & { password?: string },
  _actorEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const cleanEmail = toStaffAuthEmail(staff.username || staff.email || '');
  if (!cleanEmail || cleanEmail.length > 128) {
    throw new Error(
      'Enter a valid Staff Username (min 2 characters, letters/numbers only — do NOT use a Gmail address).'
    );
  }
  const displayUsername = extractDisplayUsername(cleanEmail);
  const cleanName = (staff.name || '').trim().slice(0, 100) || displayUsername;
  const role: StaffRole =
    staff.role === 'SUPER_ADMIN' || staff.role === 'MANAGER' ? staff.role : 'CASHIER';
  const permissions =
    role === 'SUPER_ADMIN'
      ? [...ALL_PERMISSIONS]
      : staff.permissions?.length
      ? staff.permissions.slice(0, 20)
      : [...ROLE_DEFAULT_PERMISSIONS[role]];

  const staffRef = doc(db, 'staff', cleanEmail);
  const nowMs = Date.now();
  try {
    const existingSnap = await getDoc(staffRef);
    const existingData = existingSnap.exists()
      ? normalizeDoc<StaffMember>(existingSnap.id, existingSnap.data())
      : undefined;

    let authUid = existingData?.authUid || '';
    const rawPassword = (staff.password || '').trim();

    if (rawPassword.length > 0) {
      if (rawPassword.length < 6) {
        throw new DomainError('Staff password must be at least 6 characters.');
      }
      const { tempAuth, cleanup } = createSecondaryStaffProvisioningApp();
      try {
        try {
          const cred = await createUserWithEmailAndPassword(tempAuth, cleanEmail, rawPassword);
          authUid = cred.user.uid;
        } catch (authErr) {
          const code = (authErr as { code?: string })?.code || '';
          if (code === 'auth/operation-not-allowed') {
            throw new DomainError(
              `Email/Password sign-in is disabled in Firebase Console (${FIREBASE_CONSOLE_PROVIDERS_URL}). Enable Email/Password first.`
            );
          }
          if (code === 'auth/email-already-in-use') {
            try {
              const existingCred = await signInWithEmailAndPassword(
                tempAuth,
                cleanEmail,
                rawPassword
              );
              authUid = existingCred.user.uid;
            } catch {
              throw new DomainError(
                `Username "${displayUsername}" already exists with a different password. Enter its existing password or pick a new username (e.g. ${displayUsername}2).`
              );
            }
          } else {
            throw authErr;
          }
        }
      } finally {
        await firebaseSignOut(tempAuth).catch(() => {});
        await cleanup();
      }
    }

    if (!authUid) {
      throw new DomainError('Please enter a password (min 6 characters) for this new staff user.');
    }

    const payload = cleanForFirestore({
      email: cleanEmail,
      username: displayUsername.slice(0, 64),
      authUid,
      name: cleanName,
      role,
      permissions,
      isActive: Boolean(staff.isActive),
      createdAt: existingData?.createdAt || nowMs,
      updatedAt: nowMs,
    });

    if (existingSnap.exists()) {
      await updateDoc(staffRef, payload);
    } else {
      await setDoc(staffRef, payload);
    }
  } catch (err) {
    rethrowDomainOrFirestoreError(err, OperationType.WRITE, `staff/${cleanEmail}`);
  }
  void logActivity(
    actorEmail,
    'SUPER_ADMIN',
    'SAVE_STAFF',
    'staff',
    cleanEmail,
    `Saved staff account ${displayUsername} (${role})`
  );
}

export async function deleteStaffMember(
  staffEmail: string,
  _actorEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  const cleanEmail = staffEmail.trim().toLowerCase();
  if (cleanEmail === actorEmail) {
    throw new Error('Cannot remove the currently logged-in Super Admin account.');
  }
  try {
    await deleteDoc(doc(db, 'staff', cleanEmail));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `staff/${cleanEmail}`);
  }
  void logActivity(
    actorEmail,
    'SUPER_ADMIN',
    'DELETE_STAFF',
    'staff',
    cleanEmail,
    `Removed staff account ${extractDisplayUsername(cleanEmail)}`
  );
}

// ============================================================================
// CUSTOMER MEMBERSHIP PORTAL, HOUR PINS & LIVE POS PLAY REQUESTS
// ============================================================================

export function normalizePhoneForMatch(phone?: string): string {
  return String(phone || '').replace(/[^0-9]/g, '');
}

export function subscribeMemberSessionData(
  uid: string,
  handlers: {
    onMemberProfile: (member: Member | null) => void;
    onMemberRequests: (requests: MemberPlayRequest[]) => void;
    onMemberHourTxs: (txs: MemberHourTx[]) => void;
    onError?: (err: Error) => void;
  }
): Unsubscribe {
  const unsubs: Unsubscribe[] = [];
  const safeError = (op: OperationType, path: string) => (err: unknown) => {
    try {
      handleMemberFirestoreError(err, op, path);
    } catch (wrapped) {
      handlers.onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  };

  unsubs.push(
    onSnapshot(
      doc(memberDb, 'members', uid),
      (snap) => {
        if (snap.exists()) {
          handlers.onMemberProfile(normalizeDoc<Member>(snap.id, snap.data()));
        } else {
          handlers.onMemberProfile(null);
        }
      },
      safeError(OperationType.GET, `members/${uid}`)
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(memberDb, 'member_requests'), where('memberUid', '==', uid), limit(30)),
      (snap) => {
        const rows = snap.docs
          .map((d) => normalizeDoc<MemberPlayRequest>(d.id, d.data()))
          .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
        handlers.onMemberRequests(rows);
      },
      safeError(OperationType.LIST, 'member_requests')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(memberDb, 'member_hour_txs'), where('memberUid', '==', uid), limit(50)),
      (snap) => {
        const rows = snap.docs
          .map((d) => normalizeDoc<MemberHourTx>(d.id, d.data()))
          .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
        handlers.onMemberHourTxs(rows);
      },
      safeError(OperationType.LIST, 'member_hour_txs')
    )
  );

  return () => {
    unsubs.forEach((u) => u());
  };
}

export function subscribeAdminMembershipData(handlers: {
  onMembers: (members: Member[]) => void;
  onMemberPins: (pins: MemberPin[]) => void;
  onMemberRequests: (requests: MemberPlayRequest[]) => void;
  onMemberHourTxs: (txs: MemberHourTx[]) => void;
  onError?: (err: Error) => void;
}): Unsubscribe {
  const unsubs: Unsubscribe[] = [];
  const safeError = (op: OperationType, path: string) => (err: unknown) => {
    try {
      handleFirestoreError(err, op, path);
    } catch (wrapped) {
      handlers.onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  };

  unsubs.push(
    onSnapshot(
      query(collection(db, 'members'), orderBy('updatedAt', 'desc'), limit(250)),
      (snap) => {
        handlers.onMembers(snap.docs.map((d) => normalizeDoc<Member>(d.id, d.data())));
      },
      safeError(OperationType.LIST, 'members')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'member_pins'), orderBy('createdAt', 'desc'), limit(200)),
      (snap) => {
        handlers.onMemberPins(snap.docs.map((d) => normalizeDoc<MemberPin>(d.id, d.data())));
      },
      safeError(OperationType.LIST, 'member_pins')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'member_requests'), orderBy('createdAt', 'desc'), limit(150)),
      (snap) => {
        handlers.onMemberRequests(
          snap.docs.map((d) => normalizeDoc<MemberPlayRequest>(d.id, d.data()))
        );
      },
      safeError(OperationType.LIST, 'member_requests')
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'member_hour_txs'), orderBy('createdAt', 'desc'), limit(250)),
      (snap) => {
        handlers.onMemberHourTxs(snap.docs.map((d) => normalizeDoc<MemberHourTx>(d.id, d.data())));
      },
      safeError(OperationType.LIST, 'member_hour_txs')
    )
  );

  return () => {
    unsubs.forEach((u) => u());
  };
}

export async function saveMemberProfile(params: {
  name: string;
  phone: string;
  photoUrl?: string;
}): Promise<Member> {
  const user = memberAuth.currentUser;
  if (!user || !user.email) {
    throw new Error('Please sign in with Google first.');
  }
  const cleanName = params.name.trim().slice(0, 100);
  const cleanPhone = params.phone.trim().slice(0, 30);
  if (cleanName.length < 2) {
    throw new Error('Please enter your full name.');
  }
  if (normalizePhoneForMatch(cleanPhone).length < 6 || cleanPhone.length < 4) {
    throw new Error('Please enter a valid mobile number.');
  }
  const cleanPhoto = (params.photoUrl || '').trim();
  if (cleanPhoto.length > MAX_IMAGE_CHARS) {
    throw new Error('Profile photo is too large (max 600 KB). Please select another photo.');
  }

  const memberRef = doc(memberDb, 'members', user.uid);
  const nowMs = Date.now();
  const emailLower = user.email.trim().toLowerCase();

  try {
    const existingSnap = await getDoc(memberRef);
    if (existingSnap.exists()) {
      const existing = normalizeDoc<Member>(existingSnap.id, existingSnap.data());
      const updatePayload: Record<string, unknown> = {
        name: cleanName,
        phone: cleanPhone,
        profileCompleted: true,
        updatedAt: nowMs,
      };
      if (cleanPhoto) {
        updatePayload.photoUrl = cleanPhoto;
      } else if (existing.photoUrl !== undefined) {
        updatePayload.photoUrl = existing.photoUrl;
      }
      await updateDoc(memberRef, updatePayload);
      return {
        ...existing,
        name: cleanName,
        phone: cleanPhone,
        photoUrl: cleanPhoto || existing.photoUrl,
        profileCompleted: true,
        updatedAt: nowMs,
      };
    }

    const memberCode = generateCode('MEM');
    const created: Member = {
      id: user.uid,
      uid: user.uid,
      email: emailLower,
      memberCode,
      name: cleanName,
      phone: cleanPhone,
      ...(cleanPhoto ? { photoUrl: cleanPhoto } : {}),
      remainingMinutes: 0,
      totalPurchasedMinutes: 0,
      totalUsedMinutes: 0,
      profileCompleted: true,
      isActive: true,
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    await setDoc(memberRef, cleanForFirestore(created as unknown as Record<string, unknown>));
    return created;
  } catch (err) {
    handleMemberFirestoreError(err, OperationType.WRITE, `members/${user.uid}`);
  }
}

export async function redeemMemberPin(rawPinCode: string): Promise<{
  minutesAdded: number;
  newRemainingMinutes: number;
  pinCode: string;
}> {
  const user = memberAuth.currentUser;
  if (!user || !user.email) {
    throw new Error('Please sign in with Google to redeem your Hour PIN.');
  }
  const pinCode = rawPinCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (pinCode.length < 4 || pinCode.length > 40) {
    throw new Error('Please enter a valid Hour PIN code.');
  }

  const memberRef = doc(memberDb, 'members', user.uid);
  const pinRef = doc(memberDb, 'member_pins', pinCode);
  let minutesAdded = 0;
  let newRemainingMinutes = 0;

  try {
    await runTransaction(memberDb, async (tx) => {
      // All reads first
      const memberSnap = await tx.get(memberRef);
      const pinSnap = await tx.get(pinRef);

      if (!memberSnap.exists()) {
        throw new DomainError('Please complete your 1st-time Member Profile setup before redeeming a PIN.');
      }
      const member = normalizeDoc<Member>(memberSnap.id, memberSnap.data());
      if (!member.isActive) {
        throw new DomainError('Your membership account is currently suspended. Contact the counter.');
      }
      if (!pinSnap.exists()) {
        throw new DomainError(`Hour PIN "${pinCode}" is invalid or does not exist.`);
      }
      const pin = normalizeDoc<MemberPin>(pinSnap.id, pinSnap.data());
      if (pin.status !== 'ACTIVE') {
        throw new DomainError(`Hour PIN "${pinCode}" has already been ${pin.status.toLowerCase()}.`);
      }
      if (pin.assignedPhone && pin.assignedPhone.trim() !== '') {
        if (pin.assignedPhone.trim() !== member.phone.trim()) {
          throw new DomainError(
            `This PIN is locked to phone number ${pin.assignedPhone}. Your profile has ${member.phone}.`
          );
        }
      }

      const nowMs = Date.now();
      minutesAdded = Math.max(1, Math.round(pin.minutesValue));
      const prevRemaining = Math.max(0, Number(member.remainingMinutes) || 0);
      newRemainingMinutes = prevRemaining + minutesAdded;
      const nextPurchased = Math.max(0, Number(member.totalPurchasedMinutes) || 0) + minutesAdded;

      // All writes second
      tx.update(pinRef, {
        status: 'REDEEMED',
        redeemedByUid: user.uid,
        redeemedByName: member.name.slice(0, 100),
        redeemedByEmail: member.email.slice(0, 128),
        redeemedAt: nowMs,
      });

      tx.update(memberRef, {
        remainingMinutes: newRemainingMinutes,
        totalPurchasedMinutes: nextPurchased,
        lastRedeemedPinId: pinCode,
        updatedAt: nowMs,
      });

      const txId = generateId('mtx');
      tx.set(doc(memberDb, 'member_hour_txs', txId), {
        memberUid: user.uid,
        memberName: member.name.slice(0, 100),
        memberPhone: member.phone.slice(0, 30),
        type: 'PIN_REDEEM',
        minutesDelta: minutesAdded,
        previousMinutes: prevRemaining,
        newMinutes: newRemainingMinutes,
        referenceId: pinCode,
        note: `${
          pinCode === '19720' ? 'Redeemed Counter PIN' : `Redeemed Hour PIN ${pinCode}`
        }${pin.note ? ` (${pin.note})` : ''}`.slice(0, 240),
        actorEmail: member.email.slice(0, 128),
        createdAt: nowMs,
      });
    });
  } catch (err) {
    if (err instanceof DomainError) {
      throw err;
    }
    handleMemberFirestoreError(err, OperationType.WRITE, `member_pins/${pinCode}/redeem`);
  }

  return { minutesAdded, newRemainingMinutes, pinCode };
}

export async function submitMemberPlayRequest(params: {
  member: Member;
  requestedMinutes: number;
  game: Game;
  preferredStationId?: string;
  note?: string;
}): Promise<MemberPlayRequest> {
  const user = memberAuth.currentUser;
  if (!user || user.uid !== params.member.uid) {
    throw new Error('Please sign in with Google first.');
  }
  if (!params.member.profileCompleted) {
    throw new Error('Please finish your 1st-time Member Profile setup first.');
  }
  if (!params.member.isActive) {
    throw new Error('Membership account is inactive.');
  }
  const reqMinutes = Math.max(10, Math.min(1800, Math.round(Number(params.requestedMinutes) || 0)));
  if (params.member.remainingMinutes < reqMinutes) {
    throw new Error(
      `You only have ${params.member.remainingMinutes} min remaining. Enter an Hour PIN or top up at counter first.`
    );
  }

  const reqId = generateId('mreq');
  const nowMs = Date.now();
  const payload: Record<string, unknown> = {
    memberUid: params.member.uid,
    memberEmail: params.member.email,
    memberName: params.member.name.slice(0, 100),
    memberPhone: params.member.phone.slice(0, 30),
    ...(params.member.photoUrl ? { memberPhotoUrl: params.member.photoUrl } : {}),
    requestedMinutes: reqMinutes,
    gameId: params.game.id,
    gameName: params.game.name.slice(0, 120),
    ...(params.preferredStationId && params.preferredStationId !== 'ANY'
      ? { preferredStationId: params.preferredStationId }
      : {}),
    status: 'PENDING',
    ...(params.note?.trim() ? { note: params.note.trim().slice(0, 280) } : {}),
    createdAt: nowMs,
    updatedAt: nowMs,
  };

  try {
    await setDoc(doc(memberDb, 'member_requests', reqId), cleanForFirestore(payload));
    return {
      ...(payload as unknown as MemberPlayRequest),
      id: reqId,
    };
  } catch (err) {
    handleMemberFirestoreError(err, OperationType.CREATE, `member_requests/${reqId}`);
  }
}

export async function cancelMemberPlayRequest(requestId: string): Promise<void> {
  const user = memberAuth.currentUser;
  if (!user) throw new Error('Sign in required.');
  try {
    await updateDoc(doc(memberDb, 'member_requests', requestId), {
      status: 'CANCELLED',
      updatedAt: Date.now(),
    });
  } catch (err) {
    handleMemberFirestoreError(err, OperationType.UPDATE, `member_requests/${requestId}`);
  }
}

function generatePinCodeString(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  for (let i = 0; i < 6; i++) {
    rand += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `AGZ${rand}`;
}

export async function adminCreateMemberPin(params: {
  hours: number;
  minutes: number;
  customCode?: string;
  assignedPhone?: string;
  note?: string;
}): Promise<MemberPin> {
  const actorEmail = requireStaffAuthEmail();
  const totalMinutes = Math.round(
    Math.max(0, Number(params.hours) || 0) * 60 + Math.max(0, Number(params.minutes) || 0)
  );
  if (totalMinutes < 1 || totalMinutes > 60000) {
    throw new Error('PIN duration must be at least 1 minute.');
  }

  const cleanCode = (params.customCode || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  const code = cleanCode.length >= 4 ? cleanCode.slice(0, 40) : generatePinCodeString();
  const pinRef = doc(db, 'member_pins', code);
  const nowMs = Date.now();

  try {
    const existing = await getDoc(pinRef);
    if (existing.exists()) {
      const existingData = existing.data() as { status?: string; assignedPhone?: string };
      if (existingData.status === 'ACTIVE') {
        throw new Error(
          `PIN code "${code}" is currently ACTIVE${
            existingData.assignedPhone ? ` for ${existingData.assignedPhone}` : ''
          }. Cancel it first or let the member redeem it.`
        );
      }
    }
    const payload: MemberPin = {
      id: code,
      code,
      minutesValue: totalMinutes,
      status: 'ACTIVE',
      assignedPhone: (params.assignedPhone || '').trim().slice(0, 30),
      note: (params.note || '').trim().slice(0, 200),
      createdByEmail: actorEmail,
      createdAt: nowMs,
    };
    await setDoc(pinRef, cleanForFirestore(payload as unknown as Record<string, unknown>));
    void logActivity(
      actorEmail,
      'STAFF',
      'CREATE_MEMBER_PIN',
      'member_pin',
      code,
      `Generated Hour PIN ${code} (${totalMinutes} min${payload.assignedPhone ? `, for ${payload.assignedPhone}` : ''})`
    );
    return payload;
  } catch (err) {
    if (err instanceof Error && err.message.includes('currently ACTIVE')) throw err;
    handleFirestoreError(err, OperationType.CREATE, `member_pins/${code}`);
  }
}

export async function adminCancelMemberPin(pinId: string): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  try {
    await updateDoc(doc(db, 'member_pins', pinId), {
      status: 'CANCELLED',
    });
    void logActivity(actorEmail, 'STAFF', 'CANCEL_MEMBER_PIN', 'member_pin', pinId, `Cancelled PIN ${pinId}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `member_pins/${pinId}`);
  }
}

export async function adminAdjustMemberHours(params: {
  memberId: string;
  minutesDelta: number; // positive adds, negative subtracts
  amountPaid?: number;
  paymentMethod?: 'CASH' | 'MOBILE';
  note?: string;
}): Promise<{ newRemainingMinutes: number }> {
  const actorEmail = requireStaffAuthEmail();
  const delta = Math.round(Number(params.minutesDelta) || 0);
  if (delta === 0) {
    throw new Error('Please specify non-zero hours or minutes.');
  }
  const amountPaid = Math.max(0, Math.round(Number(params.amountPaid) || 0));
  const memberRef = doc(db, 'members', params.memberId);
  let newRemaining = 0;
  let memberName = '';
  let memberPhone = '';

  try {
    await runTransaction(db, async (tx) => {
      const mSnap = await tx.get(memberRef);
      if (!mSnap.exists()) {
        throw new DomainError('Member account not found.');
      }
      const member = normalizeDoc<Member>(mSnap.id, mSnap.data());
      memberName = member.name;
      memberPhone = member.phone;
      const prev = Math.max(0, Number(member.remainingMinutes) || 0);
      newRemaining = Math.max(0, prev + delta);
      const nextPurchased =
        delta > 0
          ? Math.max(0, Number(member.totalPurchasedMinutes) || 0) + delta
          : Number(member.totalPurchasedMinutes) || 0;
      const nowMs = Date.now();
      const today = getTodayDateStr();

      tx.update(memberRef, {
        remainingMinutes: newRemaining,
        totalPurchasedMinutes: nextPurchased,
        updatedAt: nowMs,
      });

      tx.set(doc(db, 'member_hour_txs', generateId('mtx')), {
        memberUid: member.uid,
        memberName: member.name.slice(0, 100),
        memberPhone: member.phone.slice(0, 30),
        type: delta > 0 ? 'ADMIN_TOPUP' : 'REFUND_ADJUST',
        minutesDelta: delta,
        previousMinutes: prev,
        newMinutes: newRemaining,
        note: (
          params.note?.trim() ||
          (delta > 0
            ? `Added ${delta} min at counter${amountPaid > 0 ? ` (Paid ৳${amountPaid})` : ''}`
            : `Adjusted ${delta} min by staff`)
        ).slice(0, 240),
        actorEmail,
        createdAt: nowMs,
      });

      if (delta > 0 && amountPaid > 0) {
        const invId = generateId('inv');
        const invNumber = generateCode('INV');
        const method = params.paymentMethod === 'MOBILE' ? 'MOBILE' : 'CASH';
        tx.set(doc(db, 'invoices', invId), {
          invoiceNumber: invNumber,
          businessDate: today,
          customerName: member.name.slice(0, 100),
          customerPhone: member.phone.slice(0, 30),
          gamingCharge: amountPaid,
          foodCharge: 0,
          discountAmount: 0,
          subtotal: amountPaid,
          grandTotal: amountPaid,
          amountReceived: amountPaid,
          changeReturned: 0,
          outstandingBalance: 0,
          refundedAmount: 0,
          paymentMethod: method,
          paymentStatus: 'PAID',
          items: [
            {
              type: 'GAMING',
              refId: member.uid,
              name: `Membership Pack (${delta} min) — ${member.memberCode}`.slice(0, 120),
              qty: 1,
              unitPrice: amountPaid,
              total: amountPaid,
            },
          ],
          staffEmail: actorEmail,
          createdAt: nowMs,
        });
        tx.set(doc(db, 'cash_movements', generateId('mov')), {
          businessDate: today,
          type: method === 'MOBILE' ? 'SALE_MOBILE' : 'SALE_CASH',
          amount: amountPaid,
          description: `Member Hour Pack (${member.name} · +${delta}m)`.slice(0, 240),
          referenceId: invId,
          staffEmail: actorEmail,
          createdAt: nowMs,
        });
      }
    });
  } catch (err) {
    rethrowDomainOrFirestoreError(err, OperationType.WRITE, `members/${params.memberId}/adjust`);
  }

  // Non-blocking audit log so manual member hour top-up completes instantly
  void logActivity(
    actorEmail,
    'STAFF',
    'MEMBER_HOURS_ADJUST',
    'member',
    params.memberId,
    `${memberName} (${memberPhone}): ${delta > 0 ? `+${delta}` : delta} min -> ${newRemaining} min left${
      amountPaid > 0 ? ` | Collected ৳${amountPaid}` : ''
    }`
  );
  return { newRemainingMinutes: newRemaining };
}

export async function adminToggleMemberActive(memberId: string, isActive: boolean): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  try {
    await updateDoc(doc(db, 'members', memberId), {
      isActive,
      updatedAt: Date.now(),
    });
    void logActivity(
      actorEmail,
      'STAFF',
      'TOGGLE_MEMBER_ACTIVE',
      'member',
      memberId,
      `Set member ${memberId} active=${isActive}`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `members/${memberId}`);
  }
}

export async function adminAcceptMemberPlayRequest(params: {
  requestId: string;
  stationId: string;
  gameId: string;
  approvedMinutes: number;
}): Promise<{ booking: Booking; newRemainingMinutes: number }> {
  const actorEmail = requireStaffAuthEmail();
  const { publicSettings } = await fetchPublicAndAdminSettings();
  const approvedMinutes = Math.max(10, Math.min(1800, Math.round(Number(params.approvedMinutes) || 0)));

  // Auto-release expired timed station first so free/expired stations work seamlessly
  await releaseExpiredStationSession(params.stationId);

  const reqRef = doc(db, 'member_requests', params.requestId);
  const stationRef = doc(db, 'stations', params.stationId);
  const gameRef = doc(db, 'games', params.gameId);

  let createdBooking!: Booking;
  let newRemainingMinutes = 0;
  let memberName = '';
  let stationName = params.stationId;

  try {
    await runTransaction(db, async (tx) => {
      // 1. Read request, station, game first
      const reqSnap = await tx.get(reqRef);
      if (!reqSnap.exists()) {
        throw new DomainError('Member play request not found.');
      }
      const reqData = normalizeDoc<MemberPlayRequest>(reqSnap.id, reqSnap.data());
      if (reqData.status !== 'PENDING') {
        throw new DomainError(`This request has already been ${reqData.status.toLowerCase()}.`);
      }

      const memberRef = doc(db, 'members', reqData.memberUid);
      const memberSnap = await tx.get(memberRef);
      const stationSnap = await tx.get(stationRef);
      const gameSnap = await tx.get(gameRef);

      if (!memberSnap.exists()) {
        throw new DomainError('Member profile no longer exists.');
      }
      if (!stationSnap.exists()) {
        throw new DomainError('Selected station not found.');
      }
      if (!gameSnap.exists()) {
        throw new DomainError('Selected game not found.');
      }

      const member = normalizeDoc<Member>(memberSnap.id, memberSnap.data());
      const station = normalizeDoc<Station>(stationSnap.id, stationSnap.data());
      const game = normalizeDoc<Game>(gameSnap.id, gameSnap.data());

      memberName = member.name;
      stationName = station.name;

      if (!member.isActive) {
        throw new DomainError(`${member.name}'s membership is suspended.`);
      }
      if (station.status !== 'AVAILABLE') {
        throw new DomainError(`${station.name} is currently ${station.status}. Pick a FREE station.`);
      }
      const prevRemaining = Math.max(0, Number(member.remainingMinutes) || 0);
      if (prevRemaining < approvedMinutes) {
        throw new DomainError(
          `${member.name} only has ${prevRemaining} min remaining (needs ${approvedMinutes} min). Add hours or reduce duration.`
        );
      }

      const nowMs = Date.now();
      const today = getTodayDateStr();
      const bookingId = generateId('bk');
      const bookingCode = generateCode('AGZ');
      const tokenNumber = generateCode('TKN');
      const startTimeSlot = new Date(nowMs).toTimeString().slice(0, 5);

      newRemainingMinutes = prevRemaining - approvedMinutes;
      const nextUsed = (Number(member.totalUsedMinutes) || 0) + approvedMinutes;

      createdBooking = {
        id: bookingId,
        bookingCode,
        tokenNumber,
        source: 'WALKIN_POS',
        memberUid: member.uid,
        paidByMembership: true,
        customerName: member.name.slice(0, 100),
        customerPhone: member.phone.slice(0, 30),
        stationId: station.id,
        stationNumber: station.stationNumber,
        gameId: game.id,
        gameName: game.name.slice(0, 120),
        bookingDate: today,
        startTimeSlot,
        durationMinutes: approvedMinutes,
        isUnlimited: false,
        specialRequest: `Member Hour Bank (${approvedMinutes}m deducted · ${member.memberCode})`.slice(0, 400),
        status: 'RUNNING',
        depositAmount: 0,
        prepaidGamingAmount: 0,
        hourlyRate: publicSettings.hourlyRate,
        gamingCharge: 0,
        paymentStatus: 'PAID',
        startedAtMs: nowMs,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        extendedMinutes: 0,
        alarmAcknowledged: false,
        staffEmail: actorEmail,
        createdAt: nowMs,
        updatedAt: nowMs,
      };

      // 2. Execute all writes atomically
      tx.update(memberRef, {
        remainingMinutes: newRemainingMinutes,
        totalUsedMinutes: nextUsed,
        updatedAt: nowMs,
      });

      tx.set(
        doc(db, 'bookings', bookingId),
        cleanForFirestore(createdBooking as unknown as Record<string, unknown>)
      );

      tx.update(stationRef, {
        status: 'RUNNING',
        currentBookingId: bookingId,
        selectedGameId: game.id,
        selectedGameName: game.name.slice(0, 120),
        startedAtMs: nowMs,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        bookedDurationMinutes: approvedMinutes,
        isUnlimited: false,
        hourlyRate: publicSettings.hourlyRate,
        alarmAcknowledged: false,
        updatedAt: nowMs,
      });

      tx.set(doc(db, 'availability_slots', `slot_${bookingId}`), {
        bookingId,
        stationId: station.id,
        bookingDate: today,
        startTimeSlot,
        durationMinutes: approvedMinutes + CRASH_BUFFER_MINUTES,
        status: 'RUNNING',
        updatedAt: nowMs,
      });

      tx.update(reqRef, {
        status: 'ACCEPTED',
        approvedMinutes,
        assignedStationId: station.id,
        assignedStationNumber: station.stationNumber,
        bookingId,
        handledByEmail: actorEmail,
        updatedAt: nowMs,
      });

      tx.set(doc(db, 'member_hour_txs', generateId('mtx')), {
        memberUid: member.uid,
        memberName: member.name.slice(0, 100),
        memberPhone: member.phone.slice(0, 30),
        type: 'SESSION_DEDUCT',
        minutesDelta: -approvedMinutes,
        previousMinutes: prevRemaining,
        newMinutes: newRemainingMinutes,
        referenceId: bookingId,
        note: `Played ${station.name} (${game.name}, ${approvedMinutes}m) — Request Accepted`.slice(
          0,
          240
        ),
        actorEmail,
        createdAt: nowMs,
      });
    });
  } catch (err) {
    rethrowDomainOrFirestoreError(err, OperationType.WRITE, `member_requests/${params.requestId}/accept`);
  }

  void logActivity(
    actorEmail,
    'STAFF',
    'ACCEPT_MEMBER_PLAY',
    'member_request',
    params.requestId,
    `Accepted ${memberName} on ${stationName} (${approvedMinutes}m cut, ${newRemainingMinutes}m remaining)`
  );

  return { booking: createdBooking, newRemainingMinutes };
}

export async function adminRejectMemberPlayRequest(
  requestId: string,
  reason?: string
): Promise<void> {
  const actorEmail = requireStaffAuthEmail();
  try {
    const updatePayload: Record<string, unknown> = {
      status: 'REJECTED',
      handledByEmail: actorEmail,
      updatedAt: Date.now(),
    };
    if (reason?.trim()) {
      updatePayload.note = reason.trim().slice(0, 280);
    }
    await updateDoc(doc(db, 'member_requests', requestId), updatePayload);
    void logActivity(
      actorEmail,
      'STAFF',
      'REJECT_MEMBER_PLAY',
      'member_request',
      requestId,
      `Rejected member play request ${requestId}${reason ? ` (${reason})` : ''}`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `member_requests/${requestId}/reject`);
  }
}

export async function adminStartMemberWalkInSession(params: {
  memberId: string;
  stationId: string;
  gameId: string;
  durationMinutes: number;
}): Promise<{ booking: Booking; newRemainingMinutes: number }> {
  const actorEmail = requireStaffAuthEmail();
  const { publicSettings } = await fetchPublicAndAdminSettings();
  const approvedMinutes = Math.max(10, Math.min(1800, Math.round(Number(params.durationMinutes) || 0)));

  await releaseExpiredStationSession(params.stationId);

  const memberRef = doc(db, 'members', params.memberId);
  const stationRef = doc(db, 'stations', params.stationId);
  const gameRef = doc(db, 'games', params.gameId);

  let createdBooking!: Booking;
  let newRemainingMinutes = 0;
  let memberName = '';
  let stationName = params.stationId;

  try {
    await runTransaction(db, async (tx) => {
      const memberSnap = await tx.get(memberRef);
      const stationSnap = await tx.get(stationRef);
      const gameSnap = await tx.get(gameRef);

      if (!memberSnap.exists()) throw new DomainError('Member account not found.');
      if (!stationSnap.exists()) throw new DomainError('Selected station not found.');
      if (!gameSnap.exists()) throw new DomainError('Selected game not found.');

      const member = normalizeDoc<Member>(memberSnap.id, memberSnap.data());
      const station = normalizeDoc<Station>(stationSnap.id, stationSnap.data());
      const game = normalizeDoc<Game>(gameSnap.id, gameSnap.data());

      memberName = member.name;
      stationName = station.name;

      if (!member.isActive) {
        throw new DomainError(`${member.name}'s membership is suspended.`);
      }
      if (station.status !== 'AVAILABLE') {
        throw new DomainError(`${station.name} is currently ${station.status}. Pick a FREE station.`);
      }
      const prevRemaining = Math.max(0, Number(member.remainingMinutes) || 0);
      if (prevRemaining < approvedMinutes) {
        throw new DomainError(
          `${member.name} only has ${prevRemaining} min remaining (needs ${approvedMinutes} min). Top up hours or generate a PIN first.`
        );
      }

      const nowMs = Date.now();
      const today = getTodayDateStr();
      const bookingId = generateId('bk');
      const bookingCode = generateCode('AGZ');
      const tokenNumber = generateCode('TKN');
      const startTimeSlot = new Date(nowMs).toTimeString().slice(0, 5);

      newRemainingMinutes = prevRemaining - approvedMinutes;
      const nextUsed = (Number(member.totalUsedMinutes) || 0) + approvedMinutes;

      createdBooking = {
        id: bookingId,
        bookingCode,
        tokenNumber,
        source: 'WALKIN_POS',
        memberUid: member.uid,
        paidByMembership: true,
        customerName: member.name.slice(0, 100),
        customerPhone: member.phone.slice(0, 30),
        stationId: station.id,
        stationNumber: station.stationNumber,
        gameId: game.id,
        gameName: game.name.slice(0, 120),
        bookingDate: today,
        startTimeSlot,
        durationMinutes: approvedMinutes,
        isUnlimited: false,
        specialRequest: `Member Hour Bank (${approvedMinutes}m deducted · ${member.memberCode})`.slice(0, 400),
        status: 'RUNNING',
        depositAmount: 0,
        prepaidGamingAmount: 0,
        hourlyRate: publicSettings.hourlyRate,
        gamingCharge: 0,
        paymentStatus: 'PAID',
        startedAtMs: nowMs,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        extendedMinutes: 0,
        alarmAcknowledged: false,
        staffEmail: actorEmail,
        createdAt: nowMs,
        updatedAt: nowMs,
      };

      tx.update(memberRef, {
        remainingMinutes: newRemainingMinutes,
        totalUsedMinutes: nextUsed,
        updatedAt: nowMs,
      });

      tx.set(
        doc(db, 'bookings', bookingId),
        cleanForFirestore(createdBooking as unknown as Record<string, unknown>)
      );

      tx.update(stationRef, {
        status: 'RUNNING',
        currentBookingId: bookingId,
        selectedGameId: game.id,
        selectedGameName: game.name.slice(0, 120),
        startedAtMs: nowMs,
        pausedAtMs: 0,
        accumulatedPausedMs: 0,
        bookedDurationMinutes: approvedMinutes,
        isUnlimited: false,
        hourlyRate: publicSettings.hourlyRate,
        alarmAcknowledged: false,
        updatedAt: nowMs,
      });

      tx.set(doc(db, 'availability_slots', `slot_${bookingId}`), {
        bookingId,
        stationId: station.id,
        bookingDate: today,
        startTimeSlot,
        durationMinutes: approvedMinutes + CRASH_BUFFER_MINUTES,
        status: 'RUNNING',
        updatedAt: nowMs,
      });

      tx.set(doc(db, 'member_hour_txs', generateId('mtx')), {
        memberUid: member.uid,
        memberName: member.name.slice(0, 100),
        memberPhone: member.phone.slice(0, 30),
        type: 'SESSION_DEDUCT',
        minutesDelta: -approvedMinutes,
        previousMinutes: prevRemaining,
        newMinutes: newRemainingMinutes,
        referenceId: bookingId,
        note: `Walk-in Member Play on ${station.name} (${game.name}, ${approvedMinutes}m)`.slice(
          0,
          240
        ),
        actorEmail,
        createdAt: nowMs,
      });
    });
  } catch (err) {
    rethrowDomainOrFirestoreError(err, OperationType.WRITE, `members/${params.memberId}/start_session`);
  }

  await logActivity(
    actorEmail,
    'STAFF',
    'START_MEMBER_SESSION',
    'member',
    params.memberId,
    `Started ${stationName} for member ${memberName} (${approvedMinutes}m cut, ${newRemainingMinutes}m left)`
  );

  return { booking: createdBooking, newRemainingMinutes };
}
