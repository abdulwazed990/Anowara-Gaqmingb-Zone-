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
import { setApiSessionToken, setOnDataMutated } from '../lib/firestoreService';
import { alarmAudio, getStationTimerState } from '../lib/utils';

const VALID_THEMES: AppThemeId[] = ['light', 'gta', 'fifa26', 'tekken6'];
const SESSION_STORAGE_KEY = 'agz_staff_token';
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

  nowMs: number;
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

  alarmStations: Station[];
  isAdminView: boolean;
  setIsAdminView: (val: boolean) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authReady, setAuthReady] = useState(false);
  const [authStatusReady, setAuthStatusReady] = useState(false);
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [envConfigured, setEnvConfigured] = useState(false);
  const [adminSessionToken, setAdminSessionToken] = useState<string | null>(() => {
    try {
      return window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [staffProfile, setStaffProfile] = useState<StaffMember | null>(null);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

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

  const [nowMs, setNowMs] = useState(() => Date.now());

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
    setAdminSessionToken(token);
    setApiSessionToken(token);
    try {
      if (token) window.sessionStorage.setItem(SESSION_STORAGE_KEY, token);
      else window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage unavailability
    }
  }, []);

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
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const handleHashChange = () => {
      if (window.location.hash === '#admin') {
        setIsAdminView(true);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // Fetch public catalog, rates, stations & availability slots
  const fetchPublicState = useCallback(async () => {
    try {
      const res = await fetch('/api/public/state');
      if (!res.ok) return;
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
  }, [userSelectedTheme]);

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

  // Fetch authenticated admin operational collections (with automatic vault recovery on fresh server restart/redeploy)
  const fetchAdminState = useCallback(
    async (tokenOverride?: string | null) => {
      const token = tokenOverride !== undefined ? tokenOverride : adminSessionToken;
      if (!token) return;
      try {
        const res = await fetch('/api/admin/state', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401 || res.status === 403) {
          persistSessionToken(null);
          setStaffProfile(null);
          return;
        }
        if (!res.ok) return;
        const data = (await res.json()) as AdminStatePayload;

        if (data.isFreshEmptySeed && !restoringVaultRef.current) {
          const localVault = readLocalShopVault();
          if (localVault) {
            restoringVaultRef.current = true;
            try {
              const restoreRes = await fetch('/api/admin/vault/restore', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${token}`,
                },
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
      } catch {
        // Retry on next interval
      }
    },
    [adminSessionToken, persistSessionToken, applyAdminPayload]
  );

  const refreshState = useCallback(async () => {
    if (adminSessionToken) {
      await fetchAdminState(adminSessionToken);
    } else {
      await fetchPublicState();
    }
  }, [adminSessionToken, fetchAdminState, fetchPublicState]);

  useEffect(() => {
    setApiSessionToken(adminSessionToken);
    setOnDataMutated(refreshState);
    return () => setOnDataMutated(null);
  }, [adminSessionToken, refreshState]);

  // Initial server credential status & session check
  useEffect(() => {
    let active = true;
    fetch('/api/admin/status')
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

    const restoreSession = async () => {
      if (!adminSessionToken) {
        if (active) setAuthReady(true);
        return;
      }
      try {
        const res = await fetch('/api/admin/session', {
          headers: { Authorization: `Bearer ${adminSessionToken}` },
        });
        if (!res.ok) {
          persistSessionToken(null);
          if (active) setStaffProfile(null);
        } else {
          const payload = (await res.json()) as { staff?: StaffMember };
          if (active && payload.staff) {
            setApiSessionToken(adminSessionToken);
            setStaffProfile(payload.staff);
            await fetchAdminState(adminSessionToken);
          }
        }
      } catch {
        persistSessionToken(null);
        if (active) setStaffProfile(null);
      } finally {
        if (active) setAuthReady(true);
      }
    };

    void restoreSession();
    return () => {
      active = false;
    };
  }, []); // Run once on mount

  // Public polling (when not logged into admin or always keep public up to date)
  useEffect(() => {
    void fetchPublicState();
    const id = window.setInterval(() => {
      if (!adminSessionToken) {
        void fetchPublicState();
      }
    }, 4000);
    return () => window.clearInterval(id);
  }, [fetchPublicState, adminSessionToken]);

  // Admin state polling while authenticated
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
    void fetchAdminState(adminSessionToken);
    const id = window.setInterval(() => {
      void fetchAdminState(adminSessionToken);
    }, 3000);
    return () => window.clearInterval(id);
  }, [authReady, staffProfile, adminSessionToken, fetchAdminState]);

  const alarmStations = useMemo(() => {
    return stations.filter((st) => {
      if (st.alarmAcknowledged) return false;
      if (st.status !== 'RUNNING' && st.status !== 'COMPLETED') return false;
      const timer = getStationTimerState(st, nowMs);
      return timer.isTimeCompleted;
    });
  }, [stations, nowMs]);

  useEffect(() => {
    if (staffProfile && isAdminView && adminSettings.alarmSoundEnabled && alarmStations.length > 0) {
      alarmAudio.start();
    } else {
      alarmAudio.stop();
    }
    return () => alarmAudio.stop();
  }, [staffProfile, isAdminView, adminSettings.alarmSoundEnabled, alarmStations.length]);

  const bootstrapAdmin = async (params: { username: string; password: string; name?: string }) => {
    setAuthError('');
    setAuthBusy(true);
    try {
      const res = await fetch('/api/admin/bootstrap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
      persistSessionToken(payload.token);
      setAdminConfigured(true);
      setStaffProfile(payload.staff);
      setAuthReady(true);
      await fetchAdminState(payload.token);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Admin setup failed.';
      setAuthError(msg);
      throw err;
    } finally {
      setAuthBusy(false);
    }
  };

  const loginAdmin = async (params: { username: string; password: string }) => {
    setAuthError('');
    setAuthBusy(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
      persistSessionToken(payload.token);
      setAdminConfigured(true);
      setStaffProfile(payload.staff);
      setAuthReady(true);
      await fetchAdminState(payload.token);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed.';
      setAuthError(msg);
      throw err;
    } finally {
      setAuthBusy(false);
    }
  };

  const signOutStaff = async () => {
    alarmAudio.stop();
    persistSessionToken(null);
    setStaffProfile(null);
    setAuthError('');
  };

  const hasPermission = (perm: PermissionKey): boolean => {
    if (!staffProfile || !staffProfile.isActive) return false;
    if (staffProfile.role === 'SUPER_ADMIN') return true;
    return staffProfile.permissions.includes(perm);
  };

  return (
    <AppContext.Provider
      value={{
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
        nowMs,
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
        alarmStations,
        isAdminView,
        setIsAdminView,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
