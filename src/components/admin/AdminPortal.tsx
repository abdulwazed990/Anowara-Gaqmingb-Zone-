import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  BarChart3,
  Bell,
  BellOff,
  Box,
  CalendarCheck,
  CalendarClock,
  Coffee,
  ExternalLink,
  FileText,
  Gamepad2,
  Globe,
  Image,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Monitor,
  Settings,
  Shield,
  ShoppingCart,
  User,
  UserPlus,
  Users,
  Volume2,
  Wallet,
  X,
} from 'lucide-react';
import { useApp, useNowMs } from '../../context/AppContext';
import { acknowledgeStationAlarm, extendStationSession } from '../../lib/firestoreService';
import { FIREBASE_CONSOLE_PROVIDERS_URL, extractDisplayUsername } from '../../lib/firebase';
import { THEME_DEFINITIONS, THEME_ORDER } from '../../lib/seedData';
import { alarmAudio, getStationTimerState } from '../../lib/utils';
import type { PermissionKey } from '../../types';
import { PosTerminal } from './PosTerminal';
import { StationControlView } from './StationControlView';

const DashboardOverview = lazy(() =>
  import('./DashboardOverview').then((m) => ({ default: m.DashboardOverview }))
);
const OwnerAccountsView = lazy(() =>
  import('./OwnerAccountsView').then((m) => ({ default: m.OwnerAccountsView }))
);
const ReportsAndCash = lazy(() =>
  import('./ReportsAndCash').then((m) => ({ default: m.ReportsAndCash }))
);
const BookingsAndPreBookings = lazy(() =>
  import('./BookingsAndPreBookings').then((m) => ({ default: m.BookingsAndPreBookings }))
);
const CatalogAndInventory = lazy(() =>
  import('./CatalogAndInventory').then((m) => ({ default: m.CatalogAndInventory }))
);
const CustomersAndInvoices = lazy(() =>
  import('./CustomersAndInvoices').then((m) => ({ default: m.CustomersAndInvoices }))
);
const MembersManagementView = lazy(() =>
  import('./MembersManagementView').then((m) => ({ default: m.MembersManagementView }))
);
const AdminSettingsAndMedia = lazy(() =>
  import('./AdminSettingsAndMedia').then((m) => ({ default: m.AdminSettingsAndMedia }))
);

interface NavItem {
  id: PermissionKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const ADMIN_NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'pos', label: 'Sales & POS', icon: ShoppingCart },
  { id: 'stations', label: 'Station Management', icon: Monitor },
  { id: 'bookings', label: 'Gaming Bookings', icon: CalendarCheck },
  { id: 'prebookings', label: 'Pre-Bookings', icon: CalendarClock },
  { id: 'games', label: 'Game Management', icon: Gamepad2 },
  { id: 'products', label: 'Food & Drinks', icon: Coffee },
  { id: 'inventory', label: 'Inventory', icon: Box },
  { id: 'customers', label: 'Customers', icon: Users },
  { id: 'members', label: 'Members & Hour PINs', icon: KeyRound },
  { id: 'invoices', label: 'Invoices & Tokens', icon: FileText },
  { id: 'reports', label: 'Daily Reports', icon: BarChart3 },
  { id: 'owners', label: 'Owner Accounts (40/30/30)', icon: Wallet },
  { id: 'cash', label: 'Cash Management', icon: Wallet },
  { id: 'media', label: 'Gallery & Logo', icon: Image },
  { id: 'website_settings', label: 'Website Settings', icon: Globe },
  { id: 'staff', label: 'Staff Management', icon: Shield },
  { id: 'logs', label: 'Activity Logs', icon: Activity },
  { id: 'admin_settings', label: 'Admin Settings', icon: Settings },
];

const AdminAlarmBanner: React.FC<{ onGoToPos: (stationId?: string) => void }> = ({
  onGoToPos,
}) => {
  const { stations, bookings, publicSettings, adminSettings, staffProfile, isAdminView } = useApp();
  const nowMs = useNowMs();

  const alarmStations = useMemo(() => {
    return stations.filter((st) => {
      if (st.alarmAcknowledged) return false;
      if (st.status !== 'RUNNING' && st.status !== 'COMPLETED') return false;
      return getStationTimerState(st, nowMs).isTimeCompleted;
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

  if (!staffProfile || alarmStations.length === 0) return null;

  return (
    <div className="bg-red-600 text-white border-b-2 border-red-800 px-4 sm:px-6 py-3 space-y-2.5 shadow-lg">
      {alarmStations.map((st) => {
        const b = bookings.find((bk) => bk.id === st.currentBookingId);
        return (
          <div key={st.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
            <div className="flex items-center gap-2.5 font-bold">
              <Bell className="w-5 h-5 text-yellow-300 shrink-0 animate-pulse" />
              <span className="leading-snug">
                TIME COMPLETED: {st.name} — {b?.customerName || 'Customer'} ({st.selectedGameName})
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() =>
                  extendStationSession(
                    st,
                    b,
                    30,
                    publicSettings,
                    staffProfile.email,
                    staffProfile.role
                  )
                }
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/40 text-white font-bold"
              >
                Extend +30m
              </button>
              <button
                onClick={() => {
                  void acknowledgeStationAlarm(st, staffProfile.email, staffProfile.role);
                  onGoToPos(st.id);
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white font-bold shadow-sm"
              >
                Checkout in POS
              </button>
              <button
                onClick={() =>
                  acknowledgeStationAlarm(st, staffProfile.email, staffProfile.role)
                }
                className="inline-flex items-center gap-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-white text-red-700 hover:bg-red-50 font-bold shadow-sm"
              >
                <BellOff className="w-3.5 h-3.5" />
                Stop Alarm
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const AdminPortal: React.FC = () => {
  const {
    authReady,
    staffProfile,
    authError,
    authBusy,
    loginWithEmailPassword,
    setupInitialAdminAccount,
    signOutStaff,
    hasPermission,
    activeTheme,
    setActiveTheme,
    publicSettings,
    setIsAdminView,
    allMemberPlayRequests,
  } = useApp();

  const pendingMemberRequestsCount = useMemo(
    () => allMemberPlayRequests.filter((r) => r.status === 'PENDING').length,
    [allMemberPlayRequests]
  );

  const [activeTab, setActiveTab] = useState<PermissionKey>('dashboard');
  const [targetPosStationId, setTargetPosStationId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [authMode, setAuthMode] = useState<'LOGIN' | 'FIRST_SETUP'>('LOGIN');
  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [setupNameInput, setSetupNameInput] = useState('');

  useEffect(() => {
    const unlock = () => alarmAudio.unlock();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
  }, []);

  const openPosForStation = (stationId?: string) => {
    if (stationId) {
      setTargetPosStationId(stationId);
    }
    setActiveTab('pos');
    setSidebarOpen(false);
  };

  const returnToWebsite = () => {
    window.location.hash = '';
    setIsAdminView(false);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await loginWithEmailPassword({
        username: usernameInput,
        password: passwordInput,
      });
      setPasswordInput('');
    } catch {
      // Error surfaced cleanly via authError in context
    }
  };

  const handleInitialSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await setupInitialAdminAccount({
        username: usernameInput,
        password: passwordInput,
        name: setupNameInput,
      });
      setPasswordInput('');
    } catch {
      // Error surfaced cleanly via authError in context
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen theme-canvas flex items-center justify-center">
        <div className="text-sm text-slate-500 font-medium">Connecting to live cloud workspace...</div>
      </div>
    );
  }

  if (!staffProfile) {
    const showProviderLink =
      authError.includes('Email/Password') || authError.includes('Firebase Console');

    return (
      <div className="min-h-screen theme-canvas flex items-center justify-center p-6">
        <div className="max-w-md w-full theme-surface border theme-border rounded-2xl p-8 space-y-5 shadow-xl">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold tracking-wider theme-accent-text uppercase">
                ANOWARA GAMING ZONE
              </div>
              <div className="inline-flex items-center gap-1 bg-slate-100 border border-slate-200 rounded-lg p-0.5">
                {THEME_ORDER.map((tid) => (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => setActiveTheme(tid)}
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold transition-colors ${
                      activeTheme === tid
                        ? 'theme-accent-bg'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {THEME_DEFINITIONS[tid].shortLabel}
                  </button>
                ))}
              </div>
            </div>
            <h1 className="font-display font-bold text-2xl text-slate-900">
              Admin & POS Staff Login
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Sign in strictly with your authorized <span className="font-semibold text-slate-800">Staff Username & Password</span>. Customer Google/Gmail accounts cannot access Admin or POS.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-1.5 bg-slate-100 border border-slate-200 rounded-xl p-1">
            <button
              type="button"
              onClick={() => setAuthMode('LOGIN')}
              className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
                authMode === 'LOGIN'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              Staff Login
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('FIRST_SETUP')}
              className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
                authMode === 'FIRST_SETUP'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              First-Time Setup
            </button>
          </div>

          {authError && (
            <div className="bg-red-50 border border-red-300 rounded-lg p-3 space-y-2 text-xs text-red-700 leading-relaxed break-words">
              <div>{authError}</div>
              {showProviderLink && (
                <a
                  href={FIREBASE_CONSOLE_PROVIDERS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-red-600 hover:bg-red-700 text-white font-semibold"
                >
                  Open Firebase Sign-In Providers
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          {authMode === 'LOGIN' ? (
            <form onSubmit={handleLoginSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Admin / Staff Username
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value)}
                    placeholder="e.g., wazed or cashier1"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Password
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="current-password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Enter staff password"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={authBusy}
                className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-lg theme-accent-bg disabled:opacity-50 text-sm font-semibold transition-colors shadow-sm"
              >
                <Shield className="w-4 h-4" />
                {authBusy ? 'Verifying...' : 'Sign In to Admin & POS'}
              </button>
              <div className="text-[11px] text-slate-500 text-center leading-relaxed">
                New lounge setup? Switch to <button type="button" onClick={() => setAuthMode('FIRST_SETUP')} className="font-semibold theme-accent-text hover:underline">First-Time Setup</button> to create your Owner Username & Password.
              </div>
            </form>
          ) : (
            <form onSubmit={handleInitialSetupSubmit} className="space-y-3.5">
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-[11px] text-amber-900 leading-relaxed">
                One-time Owner setup: choose a private Admin Username and Password (works only before an Owner account is created). After this, create Cashier & Manager logins inside <span className="font-semibold">Staff Management</span>.
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Owner Full Name
                </label>
                <input
                  type="text"
                  required
                  value={setupNameInput}
                  onChange={(e) => setSetupNameInput(e.target.value)}
                  placeholder="e.g., Abdul Wazed"
                  className="w-full px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Owner Username (No Gmail)
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value)}
                    placeholder="e.g., owner_wazed"
                    className="w-full pl-10 pr-3.5 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Owner Password (min 6 chars)
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Create strong password"
                    className="w-full pl-10 pr-3.5 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={authBusy}
                className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-lg theme-accent-bg disabled:opacity-50 text-sm font-semibold transition-colors shadow-sm"
              >
                <UserPlus className="w-4 h-4" />
                {authBusy ? 'Creating Owner Account...' : 'Create Owner Account & Enter POS'}
              </button>
            </form>
          )}

          <button
            type="button"
            onClick={returnToWebsite}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg border border-slate-300 bg-white hover:border-slate-400 text-slate-700 text-xs font-semibold"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Return to Public Website
          </button>
        </div>
      </div>
    );
  }

  const visibleNavItems = ADMIN_NAV_ITEMS.filter((item) => hasPermission(item.id));
  const effectiveTab = hasPermission(activeTab)
    ? activeTab
    : visibleNavItems[0]?.id || 'dashboard';

  return (
    <div className="min-h-screen theme-canvas flex overflow-x-hidden">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-slate-900/50 backdrop-blur-[1px] lg:hidden"
        />
      )}

      {/* Sidebar (Desktop & Mobile Drawer) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 theme-surface border-r theme-border flex flex-col transition-transform duration-200 lg:static lg:translate-x-0 shadow-sm pt-safe pb-safe ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 border-b theme-border flex items-center justify-between">
          <div className="truncate">
            <div className="font-display font-bold text-sm text-slate-900 truncate">
              {publicSettings.businessName}
            </div>
            <div className="text-[11px] theme-accent-text font-semibold">{staffProfile.role}</div>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-0.5">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = effectiveTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveTab(item.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'theme-accent-bg font-semibold shadow-sm'
                    : 'text-slate-600 hover:text-slate-950 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate flex-1 text-left">{item.label}</span>
                {(item.id === 'members' || item.id === 'pos') &&
                  pendingMemberRequestsCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white font-mono text-[10px] font-bold">
                      {pendingMemberRequestsCount}
                    </span>
                  )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t theme-border space-y-2">
          <button
            onClick={returnToWebsite}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:border-slate-400 text-xs font-medium text-slate-700"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Public Website
          </button>
          <button
            onClick={signOutStaff}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-red-600 hover:bg-red-50"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out ({staffProfile.name})
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Admin Header */}
        <header className="pt-safe border-b theme-border bg-white/95 backdrop-blur-sm sticky top-0 z-20">
          <div className="h-14 sm:h-16 px-3.5 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                onClick={() => setSidebarOpen(true)}
                aria-label="Open menu"
                className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-300 text-slate-700 bg-white active:scale-95"
              >
                <Menu className="w-4 h-4" />
              </button>
              <div className="text-xs text-slate-500 truncate">
                <span className="hidden sm:inline">Admin / </span>
                <span className="text-slate-900 font-bold">
                  {ADMIN_NAV_ITEMS.find((n) => n.id === effectiveTab)?.label}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              {/* Compact Light Theme Switcher */}
              <div className="hidden md:inline-flex items-center gap-1 bg-slate-100 border border-slate-200 rounded-lg p-1">
                {THEME_ORDER.map((tid) => (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => setActiveTheme(tid)}
                    className={`px-2.5 py-1 rounded text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      activeTheme === tid
                        ? 'theme-accent-bg'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {THEME_DEFINITIONS[tid].shortLabel}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => alarmAudio.test()}
                title="Test Loud Alarm & Vibration"
                className="min-h-[38px] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-[11px] font-bold active:scale-95 whitespace-nowrap"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Alarm Test</span>
              </button>

              <div className="hidden sm:block text-right">
                <div className="text-xs font-semibold text-slate-900">{staffProfile.name}</div>
                <div className="text-[11px] font-mono text-slate-500">
                  @{extractDisplayUsername(staffProfile.email)}
                </div>
              </div>
              {hasPermission('pos') && effectiveTab !== 'pos' && (
                <button
                  onClick={() => openPosForStation()}
                  className="hidden sm:inline-flex min-h-[38px] items-center px-3.5 py-2 rounded-lg theme-accent-bg text-xs font-semibold whitespace-nowrap shrink-0 shadow-sm"
                >
                  Quick POS
                </button>
              )}
            </div>
          </div>
        </header>

        {/* Global TIME COMPLETED Alarm Alert Banner */}
        <AdminAlarmBanner onGoToPos={(stationId) => openPosForStation(stationId)} />

        {/* Active Module Viewport */}
        <main className="flex-1 p-3.5 sm:p-6 pb-24 lg:pb-6 max-w-[1600px] w-full mx-auto space-y-4">
          {authError && (
            <div className="bg-red-50 border border-red-300 rounded-lg px-4 py-3 text-xs text-red-700 break-words">
              {authError}
            </div>
          )}
          <Suspense
            fallback={
              <div className="py-12 text-center text-xs font-medium text-slate-500">
                Loading module...
              </div>
            }
          >
            {effectiveTab === 'dashboard' && (
              <DashboardOverview onNavigate={(t) => setActiveTab(t as PermissionKey)} />
            )}
            {effectiveTab === 'pos' && (
              <PosTerminal
                initialStationId={targetPosStationId}
                onConsumeInitialStation={() => setTargetPosStationId(null)}
              />
            )}
            {effectiveTab === 'stations' && (
              <StationControlView onGoToPos={(stationId) => openPosForStation(stationId)} />
            )}
            {effectiveTab === 'bookings' && (
              <BookingsAndPreBookings
                mode="ALL_BOOKINGS"
                onGoToStations={() => setActiveTab('stations')}
              />
            )}
            {effectiveTab === 'prebookings' && (
              <BookingsAndPreBookings
                mode="PREBOOKINGS"
                onGoToStations={() => setActiveTab('stations')}
              />
            )}
            {effectiveTab === 'games' && <CatalogAndInventory section="GAMES" />}
            {effectiveTab === 'products' && <CatalogAndInventory section="PRODUCTS" />}
            {effectiveTab === 'inventory' && <CatalogAndInventory section="INVENTORY" />}
            {effectiveTab === 'customers' && <CustomersAndInvoices mode="CUSTOMERS" />}
            {effectiveTab === 'members' && (
              <MembersManagementView onGoToPos={() => openPosForStation()} />
            )}
            {effectiveTab === 'invoices' && <CustomersAndInvoices mode="INVOICES" />}
            {effectiveTab === 'reports' && <ReportsAndCash mode="REPORTS" />}
            {effectiveTab === 'owners' && <OwnerAccountsView />}
            {effectiveTab === 'cash' && <ReportsAndCash mode="CASH" />}
            {effectiveTab === 'media' && <AdminSettingsAndMedia section="MEDIA" />}
            {effectiveTab === 'website_settings' && (
              <AdminSettingsAndMedia section="WEBSITE_SETTINGS" />
            )}
            {effectiveTab === 'staff' && <AdminSettingsAndMedia section="STAFF" />}
            {effectiveTab === 'logs' && <AdminSettingsAndMedia section="LOGS" />}
            {effectiveTab === 'admin_settings' && (
              <AdminSettingsAndMedia section="ADMIN_SETTINGS" />
            )}
          </Suspense>
        </main>
      </div>

      {/* Fixed Thumb-Friendly Bottom Quick Navigation Bar for iPhone / Mobile */}
      <nav
        aria-label="Mobile admin navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe shadow-[0_-2px_10px_rgba(15,23,42,0.06)]"
      >
        <div className="grid grid-cols-5 h-16">
          {[
            { id: 'dashboard' as PermissionKey, label: 'Home', icon: LayoutDashboard },
            { id: 'pos' as PermissionKey, label: 'POS', icon: ShoppingCart },
            { id: 'stations' as PermissionKey, label: 'Stations', icon: Monitor },
            { id: 'members' as PermissionKey, label: 'Members', icon: KeyRound },
          ].map((item) => {
            const Icon = item.icon;
            const allowed = hasPermission(item.id);
            const active = effectiveTab === item.id;
            const showBadge =
              (item.id === 'members' || item.id === 'pos') && pendingMemberRequestsCount > 0;
            return (
              <button
                key={item.id}
                type="button"
                disabled={!allowed}
                onClick={() => {
                  setActiveTab(item.id);
                  setSidebarOpen(false);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition-colors disabled:opacity-35 ${
                  active ? 'theme-accent-text' : 'text-slate-500 active:bg-slate-100'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span>{item.label}</span>
                {showBadge && (
                  <span className="absolute top-1.5 right-3 min-w-[16px] h-4 px-1 rounded-full bg-emerald-600 text-white text-[9px] font-mono font-bold flex items-center justify-center">
                    {pendingMemberRequestsCount}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold text-slate-600 active:bg-slate-100"
          >
            <Menu className="w-5 h-5" />
            <span>More</span>
          </button>
        </div>
      </nav>
    </div>
  );
};
