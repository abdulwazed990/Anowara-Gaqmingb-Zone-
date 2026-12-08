import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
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
  PermissionKey,
  Product,
  PublicSettings,
  StaffMember,
  Station,
} from '../types';
import {
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_GAMES,
  DEFAULT_MEDIA,
  DEFAULT_PRODUCTS,
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_STATIONS,
} from '../lib/defaults';
import {
  setApiSessionToken,
  setOnDataMutated,
  setOnSessionInvalidated,
  setOnSessionRecovery,
} from '../lib/firestoreService';

const VALID_THEMES: AppThemeId[] = ['light', 'gta', 'fifa26', 'tekken6'];
const AGZ_VAULT_STORAGE_KEY = 'agz_shop_vault_v1';

interface AdminStatePayload {
  isFreshEmptySeed?: boolean;
  publicSettings?: PublicSettings;
  adminSettings?: AdminSettings;
  stations?: Station[];
  games?: Game[];
  products?: Product[];
  availabilitySlots?: AvailabilitySlot[];
  mediaGallery?: MediaAsset[];
  bookings?: Booking[];
  customers?: Customer[];
  invoices?: Invoice[];
  inventoryTransactions?: InventoryTransaction[];
  cashMovements?: CashMovement[];
  businessDays?: BusinessDay[];
  staffList?: StaffMember[];
  activityLogs?: ActivityLog[];
}

function payloadHasOperationalData(data: AdminStatePayload): boolean {
  return Boolean(
    (data.bookings && data.bookings.length > 0) ||
      (data.invoices && data.invoices.length > 0) ||
      (data.businessDays && data.businessDays.length > 0) ||
      (data.cashMovements && data.cashMovements.length > 0) ||
      (data.customers && data.customers.length > 0) ||
      (data.stations && data.stations.some((s) => s.status !== 'AVAILABLE'))
  );
}

function readLocalShopVault(): AdminStatePayload | null {
  try {
    const raw = window.localStorage.getItem(AGZ_VAULT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AdminStatePayload;
    return payloadHasOperationalData(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeLocalShopVault(data: AdminStatePayload): void {
  if (!payloadHasOperationalData(data)) return;
  try {
    window.localStorage.setItem(AGZ_VAULT_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota errors cleanly
  }
}

function isValidTheme(val: unknown): val is AppThemeId {
  return typeof val === 'string' && VALID_THEMES.includes(val as AppThemeId);
}

const NowContext = createContext<number>(Date.now());

const NowProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) {
        setNowMs(Date.now());
      }
    }, 1000);
    const onVis = () => {
      if (!document.hidden) {
        setNowMs(Date.now());
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  return <NowContext.Provider value={nowMs}>{children}</NowContext.Provider>;
};

export function useNowMs(): number {
  return useContext(NowContext);
}

interface AppContextValue {
  authReady: boolean;
  authStatusReady: boolean;
  adminConfigured: boolean;
  envConfigured: boolean;
  adminSessionToken: string | null;
  staffProfile: StaffMember | null;
  authError: string;
  authBusy: boolean;
  bootstrapAdmin: (params: { username: string; password: string; name?: string }) => Promise<void>;
  loginAdmin: (params: { username: string; password: string }) => Promise<void>;
  signOutStaff: () => Promise<void>;
  hasPermission: (perm: PermissionKey) => boolean;
  refreshState: () => Promise<void>;

  activeTheme: AppThemeId;
  setActiveTheme: (theme: AppThemeId, persistPreference?: boolean) => void;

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

  isAdminView: boolean;
  setIsAdminView: (val: boolean) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authReady, setAuthReady] = useState(false);
  const [authStatusReady, setAuthStatusReady] = useState(false);
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [envConfigured, setEnvConfigured] = useState(false);
  const [adminSessionToken, setAdminSessionToken] = useState<string | null>(null);
  const [staffProfile, setStaffProfile] = useState<StaffMember | null>(null);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const latestTokenRef = useRef<string | null>(null);
  const staffProfileRef = useRef<StaffMember | null>(null);
  const publicEtagRef = useRef<string | null>(null);
  const adminEtagRef = useRef<string | null>(null);
  const recoveryPromiseRef = useRef<
    Promise<{ token: string | null; staff?: StaffMember; definitiveAuthFailure: boolean }> | null
  >(null);

  const [isAdminView, setIsAdminView] = useState<boolean>(() => {
    return window.location.hash === '#admin' || window.location.pathname === '/admin';
  });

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

  const persistSessionToken = useCallback((token: string | null) => {
    latestTokenRef.current = token;
    setAdminSessionToken(token);
    setApiSessionToken(token);
  }, []);

  const updateStaffProfile = useCallback((staff: StaffMember | null) => {
    staffProfileRef.current = staff;
    setStaffProfile(staff);
  }, []);

  const recoverSessionFromServer = useCallback(async (): Promise<{
    token: string | null;
    staff?: StaffMember;
    definitiveAuthFailure: boolean;
  }> => {
    if (recoveryPromiseRef.current) {
      return recoveryPromiseRef.current;
    }
    const run = (async () => {
      try {
        const currentToken = latestTokenRef.current;
        const headers: Record<string, string> = {
          'X-Requested-With': 'XMLHttpRequest',
        };
        if (currentToken) {
          headers.Authorization = `Bearer ${currentToken}`;
        }
        const verifyRes = await fetch('/api/admin/session', {
          credentials: 'same-origin',
          headers,
        });
        if (verifyRes.ok) {
          const payload = (await verifyRes.json().catch(() => ({}))) as {
            token?: string;
            staff?: StaffMember;
          };
          if (payload.token && payload.staff) {
            persistSessionToken(payload.token);
            updateStaffProfile(payload.staff);
            setAuthError('');
            return { token: payload.token, staff: payload.staff, definitiveAuthFailure: false };
          }
        }
        if (verifyRes.status === 401 || verifyRes.status === 403) {
          return { token: null, definitiveAuthFailure: true };
        }
        return { token: null, definitiveAuthFailure: false };
      } catch {
        // Network error / offline: do not treat as definitive logout
        return { token: null, definitiveAuthFailure: false };
      } finally {
        recoveryPromiseRef.current = null;
      }
    })();
    recoveryPromiseRef.current = run;
    return run;
  }, [persistSessionToken, updateStaffProfile]);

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

  // Fetch public catalog, rates, stations & availability slots (with ETag 304 support)
  const fetchPublicState = useCallback(
    async (forceRefresh = false) => {
      try {
        const headers: Record<string, string> = {};
        if (!forceRefresh && publicEtagRef.current) {
          headers['If-None-Match'] = publicEtagRef.current;
        }
        const res = await fetch('/api/public/state', {
          credentials: 'same-origin',
          headers,
        });
        if (res.status === 304) return;
        if (!res.ok) return;
        const nextEtag = res.headers.get('etag');
        if (nextEtag) publicEtagRef.current = nextEtag;

        const data = (await res.json()) as {
          publicSettings?: PublicSettings;
          stations?: Station[];
          games?: Game[];
          products?: Product[];
          availabilitySlots?: AvailabilitySlot[];
          mediaGallery?: MediaAsset[];
        };
        if (data.publicSettings) {
          const nextSettings = { ...DEFAULT_PUBLIC_SETTINGS, ...data.publicSettings };
          setPublicSettings(nextSettings);
          if (!userSelectedTheme && isValidTheme(nextSettings.defaultTheme)) {
            setActiveThemeState(nextSettings.defaultTheme);
          }
        }
        if (Array.isArray(data.stations)) setStations(data.stations);
        if (Array.isArray(data.games)) setGames(data.games);
        if (Array.isArray(data.products)) setProducts(data.products);
        if (Array.isArray(data.availabilitySlots)) setAvailabilitySlots(data.availabilitySlots);
        if (Array.isArray(data.mediaGallery)) setMediaGallery(data.mediaGallery);
      } catch {
        // Transient fetch failure handled on next tick
      }
    },
    [userSelectedTheme]
  );

  const restoringVaultRef = useRef(false);

  const applyAdminPayload = useCallback((data: AdminStatePayload) => {
    if (data.publicSettings) setPublicSettings({ ...DEFAULT_PUBLIC_SETTINGS, ...data.publicSettings });
    if (data.adminSettings) setAdminSettings({ ...DEFAULT_ADMIN_SETTINGS, ...data.adminSettings });
    if (Array.isArray(data.stations)) setStations(data.stations);
    if (Array.isArray(data.games)) setGames(data.games);
    if (Array.isArray(data.products)) setProducts(data.products);
    if (Array.isArray(data.availabilitySlots)) setAvailabilitySlots(data.availabilitySlots);
    if (Array.isArray(data.mediaGallery)) setMediaGallery(data.mediaGallery);
    if (Array.isArray(data.bookings)) setBookings(data.bookings);
    if (Array.isArray(data.customers)) setCustomers(data.customers);
    if (Array.isArray(data.invoices)) setInvoices(data.invoices);
    if (Array.isArray(data.inventoryTransactions)) setInventoryTransactions(data.inventoryTransactions);
    if (Array.isArray(data.cashMovements)) setCashMovements(data.cashMovements);
    if (Array.isArray(data.businessDays)) setBusinessDays(data.businessDays);
    if (Array.isArray(data.staffList)) setStaffList(data.staffList);
    if (Array.isArray(data.activityLogs)) setActivityLogs(data.activityLogs);
  }, []);

  // Fetch authenticated admin operational collections (cookie + Bearer resilient, ETag cached)
  const fetchAdminState = useCallback(
    async (
      tokenOverride?: string | null,
      options?: { throwOnAuthFailure?: boolean; forceRefresh?: boolean; skipSessionRetry?: boolean }
    ): Promise<void> => {
      const token = tokenOverride !== undefined ? tokenOverride : latestTokenRef.current;
      if (!token && !staffProfileRef.current) return;
      try {
        const headers: Record<string, string> = {
          'X-Requested-With': 'XMLHttpRequest',
        };
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        if (!options?.forceRefresh && adminEtagRef.current) {
          headers['If-None-Match'] = adminEtagRef.current;
        }

        const res = await fetch('/api/admin/state', {
          credentials: 'same-origin',
          headers,
        });
        if (token !== latestTokenRef.current && tokenOverride === undefined) return;
        if (res.status === 304) return;

        if (res.status === 401) {
          if (!options?.skipSessionRetry) {
            const recovery = await recoverSessionFromServer();
            if (recovery.token) {
              adminEtagRef.current = null;
              await fetchAdminState(recovery.token, {
                throwOnAuthFailure: options?.throwOnAuthFailure,
                forceRefresh: true,
                skipSessionRetry: true,
              });
              return;
            }
            if (!recovery.definitiveAuthFailure && !options?.throwOnAuthFailure) {
              // Transient server/network hiccup; keep session active and retry on next tick
              return;
            }
          }

          const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
          const msg =
            errPayload.error || 'Staff session expired. Please sign in again.';
          persistSessionToken(null);
          updateStaffProfile(null);
          adminEtagRef.current = null;
          if (options?.throwOnAuthFailure) {
            throw new Error(msg);
          }
          setAuthError(msg);
          return;
        }

        if (res.status === 403) {
          const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
          const msg = errPayload.error || 'Access denied for current staff account.';
          if (msg.toLowerCase().includes('deactivated')) {
            persistSessionToken(null);
            updateStaffProfile(null);
            adminEtagRef.current = null;
            setAuthError(msg);
          }
          if (options?.throwOnAuthFailure) {
            throw new Error(msg);
          }
          return;
        }

        if (!res.ok) return;
        const nextEtag = res.headers.get('etag');
        if (nextEtag) adminEtagRef.current = nextEtag;

        const data = (await res.json()) as AdminStatePayload;
        if (token !== latestTokenRef.current && tokenOverride === undefined) return;

        if (data.isFreshEmptySeed && !restoringVaultRef.current) {
          const localVault = readLocalShopVault();
          if (localVault) {
            restoringVaultRef.current = true;
            try {
              const restoreHeaders: Record<string, string> = {
                'Content-Type': 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
              };
              if (token) restoreHeaders.Authorization = `Bearer ${token}`;
              const restoreRes = await fetch('/api/admin/vault/restore', {
                method: 'POST',
                credentials: 'same-origin',
                headers: restoreHeaders,
                body: JSON.stringify({ snapshot: localVault }),
              });
              if (restoreRes.ok) {
                const restored = (await restoreRes.json()) as AdminStatePayload;
                applyAdminPayload(restored);
                writeLocalShopVault(restored);
                return;
              }
            } finally {
              restoringVaultRef.current = false;
            }
          }
        }

        applyAdminPayload(data);
        writeLocalShopVault(data);
      } catch (err) {
        if (options?.throwOnAuthFailure) {
          throw err;
        }
        // Retry transient network errors on next polling tick
      }
    },
    [persistSessionToken, updateStaffProfile, recoverSessionFromServer, applyAdminPayload]
  );

  const refreshState = useCallback(async () => {
    publicEtagRef.current = null;
    adminEtagRef.current = null;
    if (latestTokenRef.current || staffProfileRef.current) {
      await fetchAdminState(latestTokenRef.current, { forceRefresh: true });
    } else {
      await fetchPublicState(true);
    }
  }, [fetchAdminState, fetchPublicState]);

  useEffect(() => {
    setApiSessionToken(adminSessionToken);
    setOnDataMutated(refreshState);
    setOnSessionRecovery(recoverSessionFromServer);
    setOnSessionInvalidated((msg: string) => {
      adminEtagRef.current = null;
      persistSessionToken(null);
      updateStaffProfile(null);
      setAuthError(msg);
    });
    return () => {
      setOnDataMutated(null);
      setOnSessionRecovery(null);
      setOnSessionInvalidated(null);
    };
  }, [
    adminSessionToken,
    refreshState,
    recoverSessionFromServer,
    persistSessionToken,
    updateStaffProfile,
  ]);

  // Initial server credential status check + silent HttpOnly cookie session restoration
  useEffect(() => {
    let active = true;

    const statusPromise = fetch('/api/admin/status', { credentials: 'same-origin' })
      .then((res) => res.json())
      .then((data: { configured?: boolean; envConfigured?: boolean }) => {
        if (!active) return;
        setAdminConfigured(Boolean(data.configured));
        setEnvConfigured(Boolean(data.envConfigured));
      })
      .catch(() => {
        if (!active) return;
        setAdminConfigured(true);
      })
      .finally(() => {
        if (active) setAuthStatusReady(true);
      });

    const sessionPromise = fetch('/api/admin/session', {
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    })
      .then(async (res) => {
        if (!active || !res.ok) return;
        const payload = (await res.json().catch(() => ({}))) as {
          token?: string;
          staff?: StaffMember;
        };
        if (!active || !payload.token || !payload.staff) return;
        persistSessionToken(payload.token);
        updateStaffProfile(payload.staff);
        setAuthError('');
        await fetchAdminState(payload.token, { forceRefresh: true, skipSessionRetry: true });
      })
      .catch(() => {
        // Not signed in or offline; stay logged out cleanly
      })
      .finally(() => {
        if (active) setAuthReady(true);
      });

    void Promise.all([statusPromise, sessionPromise]);

    return () => {
      active = false;
    };
  }, [persistSessionToken, updateStaffProfile, fetchAdminState]);

  // Public polling (when not logged into admin) — pauses when tab hidden
  useEffect(() => {
    void fetchPublicState();
    const id = window.setInterval(() => {
      if (!document.hidden && !latestTokenRef.current && !staffProfileRef.current) {
        void fetchPublicState();
      }
    }, 5000);
    const onVis = () => {
      if (!document.hidden && !latestTokenRef.current && !staffProfileRef.current) {
        void fetchPublicState();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [fetchPublicState]);

  // Admin state polling while authenticated — pauses when tab hidden
  useEffect(() => {
    if (!authReady || !staffProfile || !adminSessionToken) {
      setBookings([]);
      setCustomers([]);
      setInvoices([]);
      setInventoryTransactions([]);
      setCashMovements([]);
      setBusinessDays([]);
      setStaffList([]);
      setActivityLogs([]);
      return;
    }
    const id = window.setInterval(() => {
      if (!document.hidden) {
        void fetchAdminState(adminSessionToken);
      }
    }, 4000);
    const onVis = () => {
      if (!document.hidden) {
        void fetchAdminState(adminSessionToken);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [authReady, staffProfile, adminSessionToken, fetchAdminState]);

  const bootstrapAdmin = useCallback(
    async (params: { username: string; password: string; name?: string }) => {
      setAuthError('');
      setAuthBusy(true);
      try {
        const res = await fetch('/api/admin/bootstrap', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify(params),
        });
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          throw new Error(
            `Backend API is not responding (HTTP ${res.status}). Ensure /api serverless routes are deployed.`
          );
        }
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
          token?: string;
          staff?: StaffMember;
        };
        if (!res.ok || !payload.token || !payload.staff) {
          throw new Error(payload.error || `Unable to configure admin login (HTTP ${res.status}).`);
        }
        adminEtagRef.current = null;
        persistSessionToken(payload.token);
        updateStaffProfile(payload.staff);
        await fetchAdminState(payload.token, { throwOnAuthFailure: true, forceRefresh: true });
        setAdminConfigured(true);
        setAuthReady(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Admin setup failed.';
        setAuthError(msg);
        throw err;
      } finally {
        setAuthBusy(false);
      }
    },
    [persistSessionToken, updateStaffProfile, fetchAdminState]
  );

  const loginAdmin = useCallback(
    async (params: { username: string; password: string }) => {
      setAuthError('');
      setAuthBusy(true);
      try {
        const res = await fetch('/api/admin/login', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify(params),
        });
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          throw new Error(
            `Backend API is not responding (HTTP ${res.status}). Ensure /api serverless routes are deployed.`
          );
        }
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
          token?: string;
          staff?: StaffMember;
        };
        if (!res.ok || !payload.token || !payload.staff) {
          throw new Error(payload.error || `Login failed (HTTP ${res.status}).`);
        }
        adminEtagRef.current = null;
        persistSessionToken(payload.token);
        updateStaffProfile(payload.staff);
        await fetchAdminState(payload.token, { throwOnAuthFailure: true, forceRefresh: true });
        setAdminConfigured(true);
        setAuthReady(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Sign-in failed.';
        setAuthError(msg);
        throw err;
      } finally {
        setAuthBusy(false);
      }
    },
    [persistSessionToken, updateStaffProfile, fetchAdminState]
  );

  const signOutStaff = useCallback(async () => {
    const token = latestTokenRef.current;
    try {
      await fetch('/api/admin/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
    } catch {
      // Clear client state even if offline
    }
    adminEtagRef.current = null;
    persistSessionToken(null);
    updateStaffProfile(null);
    setAuthError('');
  }, [persistSessionToken, updateStaffProfile]);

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
      authStatusReady,
      adminConfigured,
      envConfigured,
      adminSessionToken,
      staffProfile,
      authError,
      authBusy,
      bootstrapAdmin,
      loginAdmin,
      signOutStaff,
      hasPermission,
      refreshState,
      activeTheme,
      setActiveTheme,
      publicSettings,
      adminSettings,
      stations,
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
      isAdminView,
      setIsAdminView,
    }),
    [
      authReady,
      authStatusReady,
      adminConfigured,
      envConfigured,
      adminSessionToken,
      staffProfile,
      authError,
      authBusy,
      bootstrapAdmin,
      loginAdmin,
      signOutStaff,
      hasPermission,
      refreshState,
      activeTheme,
      setActiveTheme,
      publicSettings,
      adminSettings,
      stations,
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
