import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import type {
  ActivityLog,
  AdminSettings,
  AppThemeId,
  AvailabilitySlot,
  Booking,
  BusinessDay,
  CashMovement,
  Customer,
  Game,
  InventoryTransaction,
  Invoice,
  MediaAsset,
  Member,
  MemberHourTx,
  MemberPin,
  MemberPlayRequest,
  PermissionKey,
  Product,
  PublicSettings,
  StaffMember,
  Station,
} from '../types';
import {
  CRASH_BUFFER_MINUTES,
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_GAMES,
  DEFAULT_MEDIA,
  DEFAULT_PRODUCTS,
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_STATIONS,
} from '../lib/defaults';
import {
  FIREBASE_CONSOLE_PROVIDERS_URL,
  auth,
  googleProvider,
  memberAuth,
  toStaffAuthEmail,
} from '../lib/firebase';
import {
  claimFirstAdminWithUsernamePassword,
  initializeStoreDefaultsIfEmpty,
  releaseExpiredStationSession,
  resolveStaffProfileFromAuth,
  subscribeAdminData,
  subscribeAdminMembershipData,
  subscribeMemberSessionData,
  subscribePublicData,
} from '../lib/firestoreService';

const VALID_THEMES: AppThemeId[] = ['light', 'gta', 'fifa26', 'tekken6'];

function isValidTheme(val: unknown): val is AppThemeId {
  return typeof val === 'string' && VALID_THEMES.includes(val as AppThemeId);
}

const NowContext = createContext<number>(Date.now());

const NowProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    const onVis = () => {
      setNowMs(Date.now());
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, []);

  return <NowContext.Provider value={nowMs}>{children}</NowContext.Provider>;
};

export function useNowMs(): number {
  return useContext(NowContext);
}

interface AppContextValue {
  authReady: boolean;
  staffProfile: StaffMember | null;
  authError: string;
  authBusy: boolean;
  loginWithEmailPassword: (params: { username: string; password: string }) => Promise<void>;
  setupInitialAdminAccount: (params: {
    username: string;
    password: string;
    name: string;
  }) => Promise<void>;
  signOutStaff: () => Promise<void>;
  hasPermission: (perm: PermissionKey) => boolean;
  refreshState: () => Promise<void>;

  // Customer Membership Session (independent Google Sign-In)
  memberAuthUser: User | null;
  memberProfile: Member | null;
  memberPlayRequests: MemberPlayRequest[];
  memberHourTxs: MemberHourTx[];
  memberAuthBusy: boolean;
  memberAuthError: string;
  signInMemberWithGoogle: () => Promise<void>;
  signOutMember: () => Promise<void>;

  activeTheme: AppThemeId;
  setActiveTheme: (theme: AppThemeId, persistPreference?: boolean) => void;

  publicSettings: PublicSettings;
  adminSettings: AdminSettings;
  stations: Station[];
  stationsLoaded: boolean;
  patchLocalStation: (station: Station) => void;
  patchLocalBooking: (booking: Booking) => void;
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

  // Admin Membership Collections
  membersList: Member[];
  memberPins: MemberPin[];
  allMemberPlayRequests: MemberPlayRequest[];
  allMemberHourTxs: MemberHourTx[];

  isAdminView: boolean;
  setIsAdminView: (val: boolean) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authReady, setAuthReady] = useState(false);
  const [staffProfile, setStaffProfile] = useState<StaffMember | null>(null);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [memberAuthReady, setMemberAuthReady] = useState(false);
  const [memberAuthUser, setMemberAuthUser] = useState<User | null>(null);
  const [memberProfile, setMemberProfile] = useState<Member | null>(null);
  const [memberPlayRequests, setMemberPlayRequests] = useState<MemberPlayRequest[]>([]);
  const [memberHourTxs, setMemberHourTxs] = useState<MemberHourTx[]>([]);
  const [memberAuthBusy, setMemberAuthBusy] = useState(false);
  const [memberAuthError, setMemberAuthError] = useState('');

  const [isAdminView, setIsAdminView] = useState<boolean>(() => {
    return window.location.hash === '#admin' || window.location.pathname === '/admin';
  });
  const isAdminViewRef = useRef(isAdminView);
  isAdminViewRef.current = isAdminView;

  const [userSelectedTheme, setUserSelectedTheme] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('agz_theme');
      return isValidTheme(saved);
    } catch {
      return false;
    }
  });

  const [activeTheme, setActiveThemeState] = useState<AppThemeId>(() => {
    try {
      const saved = window.localStorage.getItem('agz_theme');
      if (isValidTheme(saved)) return saved;
    } catch {
      // Ignore storage failure
    }
    return 'light';
  });

  const [publicSettings, setPublicSettings] = useState<PublicSettings>(DEFAULT_PUBLIC_SETTINGS);
  const [adminSettings, setAdminSettings] = useState<AdminSettings>(DEFAULT_ADMIN_SETTINGS);
  const [stations, setStations] = useState<Station[]>(DEFAULT_STATIONS);
  const [stationsLoaded, setStationsLoaded] = useState(false);
  const [games, setGames] = useState<Game[]>(DEFAULT_GAMES);
  const [products, setProducts] = useState<Product[]>(DEFAULT_PRODUCTS);
  const [availabilitySlots, setAvailabilitySlots] = useState<AvailabilitySlot[]>([]);
  const [mediaGallery, setMediaGallery] = useState<MediaAsset[]>(DEFAULT_MEDIA);

  const [bookings, setBookings] = useState<Booking[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [inventoryTransactions, setInventoryTransactions] = useState<InventoryTransaction[]>([]);
  const [cashMovements, setCashMovements] = useState<CashMovement[]>([]);
  const [businessDays, setBusinessDays] = useState<BusinessDay[]>([]);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);

  const [membersList, setMembersList] = useState<Member[]>([]);
  const [memberPins, setMemberPins] = useState<MemberPin[]>([]);
  const [allMemberPlayRequests, setAllMemberPlayRequests] = useState<MemberPlayRequest[]>([]);
  const [allMemberHourTxs, setAllMemberHourTxs] = useState<MemberHourTx[]>([]);

  const userSelectedThemeRef = useRef(userSelectedTheme);
  userSelectedThemeRef.current = userSelectedTheme;

  const setActiveTheme = useCallback((theme: AppThemeId, persistPreference = true) => {
    setActiveThemeState(theme);
    if (persistPreference) {
      setUserSelectedTheme(true);
      try {
        window.localStorage.setItem('agz_theme', theme);
      } catch {
        // Non-fatal
      }
    }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    const handleHashChange = () => {
      if (window.location.hash === '#admin') {
        setIsAdminView(true);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.removeItem('agz_shop_vault_v1');
    } catch {
      // Ignore storage cleanup error
    }
  }, []);

  // Live Firestore subscription for public catalog, settings, stations, slots, media
  useEffect(() => {
    const unsubscribe = subscribePublicData({
      onPublicSettings: (settings) => {
        setPublicSettings(settings);
        if (!userSelectedThemeRef.current && isValidTheme(settings.defaultTheme)) {
          setActiveThemeState(settings.defaultTheme);
        }
      },
      onStations: (list) => {
        setStations(list);
        setStationsLoaded(true);
      },
      onGames: setGames,
      onProducts: setProducts,
      onAvailabilitySlots: setAvailabilitySlots,
      onMediaGallery: setMediaGallery,
      onError: (err) => {
        console.error('Public Firestore sync error:', err.message);
      },
    });
    return unsubscribe;
  }, []);

  // Admin & Staff Auth state listener (Strictly Username & Password only — rejects Google/Gmail sessions)
  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!active) return;

      if (!firebaseUser) {
        setStaffProfile(null);
        setBookings([]);
        setCustomers([]);
        setInvoices([]);
        setInventoryTransactions([]);
        setCashMovements([]);
        setBusinessDays([]);
        setStaffList([]);
        setActivityLogs([]);
        setMembersList([]);
        setMemberPins([]);
        setAllMemberPlayRequests([]);
        setAllMemberHourTxs([]);
        setAuthReady(true);
        return;
      }

      const isPasswordSession = firebaseUser.providerData?.some(
        (p) => p.providerId === 'password'
      );
      if (!isPasswordSession) {
        await signOut(auth).catch(() => {});
        if (!active) return;
        setStaffProfile(null);
        setAuthError('');
        setAuthReady(true);
        return;
      }

      try {
        const profile = await resolveStaffProfileFromAuth(firebaseUser);
        if (!active) return;
        setStaffProfile(profile);
        setAuthError('');
        // Run default seeding in background so Admin cold-open is never blocked by extra Firestore reads
        void initializeStoreDefaultsIfEmpty(profile).catch(() => undefined);
      } catch (err) {
        if (!active) return;
        setStaffProfile(null);
        if (isAdminViewRef.current) {
          const msg = err instanceof Error ? err.message : 'Unable to verify staff account.';
          setAuthError(msg);
        } else {
          setAuthError('');
        }
      } finally {
        if (active) setAuthReady(true);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Isolated Customer Membership Google Auth listener (member-portal secondary Firebase app)
  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(memberAuth, (firebaseUser) => {
      if (!active) return;
      setMemberAuthUser(firebaseUser);
      if (!firebaseUser) {
        setMemberProfile(null);
        setMemberPlayRequests([]);
        setMemberHourTxs([]);
      }
      setMemberAuthReady(true);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Live Firestore subscription for signed-in Customer Member account
  useEffect(() => {
    if (!memberAuthReady || !memberAuthUser) {
      setMemberProfile(null);
      setMemberPlayRequests([]);
      setMemberHourTxs([]);
      return;
    }
    const unsubscribe = subscribeMemberSessionData(memberAuthUser.uid, {
      onMemberProfile: setMemberProfile,
      onMemberRequests: setMemberPlayRequests,
      onMemberHourTxs: setMemberHourTxs,
      onError: (err) => {
        setMemberAuthError(err.message);
      },
    });
    return unsubscribe;
  }, [memberAuthReady, memberAuthUser]);

  // Live Firestore subscription for staff/admin operational + membership collections
  useEffect(() => {
    if (!authReady || !staffProfile || !staffProfile.isActive) {
      return;
    }
    const unsubOps = subscribeAdminData(staffProfile, {
      onAdminSettings: setAdminSettings,
      onBookings: setBookings,
      onCustomers: setCustomers,
      onInvoices: setInvoices,
      onInventoryTransactions: setInventoryTransactions,
      onCashMovements: setCashMovements,
      onBusinessDays: setBusinessDays,
      onStaffList: setStaffList,
      onActivityLogs: setActivityLogs,
      onError: (err) => {
        setAuthError(err.message);
      },
    });
    const unsubMembers = subscribeAdminMembershipData({
      onMembers: setMembersList,
      onMemberPins: setMemberPins,
      onMemberRequests: setAllMemberPlayRequests,
      onMemberHourTxs: setAllMemberHourTxs,
      onError: (err) => {
        console.error('Admin membership sync error:', err.message);
      },
    });
    return () => {
      unsubOps();
      unsubMembers();
    };
  }, [authReady, staffProfile]);

  // Deduplicated automatic completion of expired timed stations when staff portal is active
  const releasingStationsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!authReady || !staffProfile || !staffProfile.isActive) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      const now = Date.now();
      for (const st of stations) {
        if (
          st.status !== 'RUNNING' ||
          st.isUnlimited ||
          !st.bookedDurationMinutes ||
          st.bookedDurationMinutes <= 0
        ) {
          continue;
        }
        const totalAllowedMs = (st.bookedDurationMinutes + CRASH_BUFFER_MINUTES) * 60000;
        const elapsedActiveMs = Math.max(0, now - (st.startedAtMs || now) - (st.accumulatedPausedMs || 0));
        if (elapsedActiveMs >= totalAllowedMs && !releasingStationsRef.current.has(st.id)) {
          releasingStationsRef.current.add(st.id);
          void releaseExpiredStationSession(st.id).finally(() => {
            releasingStationsRef.current.delete(st.id);
          });
        }
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [authReady, staffProfile, stations]);

  const signInMemberWithGoogle = useCallback(async () => {
    setMemberAuthError('');
    setMemberAuthBusy(true);
    try {
      const cred = await signInWithPopup(memberAuth, googleProvider);
      setMemberAuthUser(cred.user);
      setMemberAuthReady(true);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      let msg = err instanceof Error ? err.message : 'Google Sign-In failed.';
      if (code === 'auth/popup-closed-by-user') {
        msg = 'Google sign-in popup was closed before completing sign-in.';
      } else if (code === 'auth/popup-blocked') {
        msg = 'Popup blocked by browser. Please allow popups and try again.';
      }
      setMemberAuthError(msg);
      throw err;
    } finally {
      setMemberAuthBusy(false);
    }
  }, []);

  const loginWithEmailPassword = useCallback(
    async (params: { username: string; password: string }) => {
      setAuthError('');
      setAuthBusy(true);
      try {
        const rawInput = params.username.trim();
        if (rawInput.includes('@') && !rawInput.toLowerCase().endsWith('@staff.anowaragaming.local')) {
          throw new Error(
            'Admin/POS login requires a Staff Username (e.g., wazed), NOT a Gmail address.'
          );
        }
        const email = toStaffAuthEmail(rawInput);
        if (!email || !params.password) {
          throw new Error('Staff username and password are required.');
        }
        const cred = await signInWithEmailAndPassword(auth, email, params.password);
        const profile = await resolveStaffProfileFromAuth(cred.user);
        await initializeStoreDefaultsIfEmpty(profile);
        setStaffProfile(profile);
        setAuthReady(true);
      } catch (err) {
        const code = (err as { code?: string })?.code || '';
        let msg = err instanceof Error ? err.message : 'Sign-in failed.';
        if (code === 'auth/operation-not-allowed') {
          msg = `Email/Password sign-in is not enabled yet in Firebase Console (${FIREBASE_CONSOLE_PROVIDERS_URL}). Enable "Email/Password" under Sign-in method first.`;
        } else if (
          code === 'auth/invalid-credential' ||
          code === 'auth/wrong-password' ||
          code === 'auth/user-not-found'
        ) {
          msg = 'Incorrect staff username or password.';
        }
        setAuthError(msg);
        throw err;
      } finally {
        setAuthBusy(false);
      }
    },
    []
  );

  const setupInitialAdminAccount = useCallback(
    async (params: { username: string; password: string; name: string }) => {
      setAuthError('');
      setAuthBusy(true);
      try {
        const profile = await claimFirstAdminWithUsernamePassword(params);
        await initializeStoreDefaultsIfEmpty(profile);
        setStaffProfile(profile);
        setAuthReady(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to create Owner Admin account.';
        setAuthError(msg);
        throw err;
      } finally {
        setAuthBusy(false);
      }
    },
    []
  );

  const signOutStaff = useCallback(async () => {
    try {
      await signOut(auth);
    } catch {
      // Clear client state even if offline
    }
    setStaffProfile(null);
    setAuthError('');
  }, []);

  const signOutMember = useCallback(async () => {
    try {
      await signOut(memberAuth);
    } catch {
      // Clear client state even if offline
    }
    setMemberAuthUser(null);
    setMemberProfile(null);
    setMemberPlayRequests([]);
    setMemberHourTxs([]);
    setMemberAuthError('');
  }, []);

  const refreshState = useCallback(async () => {
    return Promise.resolve();
  }, []);

  const patchLocalStation = useCallback((nextStation: Station) => {
    setStations((prev) =>
      prev.map((s) => (s.id === nextStation.id ? { ...s, ...nextStation } : s))
    );
  }, []);

  const patchLocalBooking = useCallback((nextBooking: Booking) => {
    setBookings((prev) => {
      const exists = prev.some((b) => b.id === nextBooking.id);
      return exists
        ? prev.map((b) => (b.id === nextBooking.id ? nextBooking : b))
        : [nextBooking, ...prev];
    });
  }, []);

  const hasPermission = useCallback(
    (perm: PermissionKey): boolean => {
      if (!staffProfile || !staffProfile.isActive) return false;
      if (staffProfile.role === 'SUPER_ADMIN') return true;
      return staffProfile.permissions.includes(perm);
    },
    [staffProfile]
  );

  const contextValue = useMemo<AppContextValue>(
    () => ({
      authReady,
      staffProfile,
      authError,
      authBusy,
      loginWithEmailPassword,
      setupInitialAdminAccount,
      signOutStaff,
      hasPermission,
      refreshState,
      memberAuthUser,
      memberProfile,
      memberPlayRequests,
      memberHourTxs,
      memberAuthBusy,
      memberAuthError,
      signInMemberWithGoogle,
      signOutMember,
      activeTheme,
      setActiveTheme,
      publicSettings,
      adminSettings,
      stations,
      stationsLoaded,
      patchLocalStation,
      patchLocalBooking,
      games,
      products,
      availabilitySlots,
      mediaGallery,
      bookings,
      customers,
      invoices,
      inventoryTransactions,
      cashMovements,
      businessDays,
      staffList,
      activityLogs,
      membersList,
      memberPins,
      allMemberPlayRequests,
      allMemberHourTxs,
      isAdminView,
      setIsAdminView,
    }),
    [
      authReady,
      staffProfile,
      authError,
      authBusy,
      loginWithEmailPassword,
      setupInitialAdminAccount,
      signOutStaff,
      hasPermission,
      refreshState,
      memberAuthUser,
      memberProfile,
      memberPlayRequests,
      memberHourTxs,
      memberAuthBusy,
      memberAuthError,
      signInMemberWithGoogle,
      signOutMember,
      activeTheme,
      setActiveTheme,
      publicSettings,
      adminSettings,
      stations,
      stationsLoaded,
      patchLocalStation,
      patchLocalBooking,
      games,
      products,
      availabilitySlots,
      mediaGallery,
      bookings,
      customers,
      invoices,
      inventoryTransactions,
      cashMovements,
      businessDays,
      staffList,
      activityLogs,
      membersList,
      memberPins,
      allMemberPlayRequests,
      allMemberHourTxs,
      isAdminView,
    ]
  );

  return (
    <AppContext.Provider value={contextValue}>
      <NowProvider>{children}</NowProvider>
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
