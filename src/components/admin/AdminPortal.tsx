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
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useApp, useNowMs } from '../../context/AppContext';
import { acknowledgeStationAlarm, extendStationSession } from '../../lib/firestoreService';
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

const AdminAlarmBanner: React.FC<{ onGoToPos: () => void }> = ({ onGoToPos }) => {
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
    <div className="no-print bg-red-50 border-b border-red-300 px-4 sm:px-6 py-3 space-y-2">
      {alarmStations.map((st) => {
        const b = bookings.find((bk) => bk.id === st.currentBookingId);
        return (
          <div key={st.id} className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 text-red-900 font-semibold">
              <Bell className="w-4 h-4 text-red-600 shrink-0" />
              <span>
                TIME COMPLETED: {st.name} — Player: {b?.customerName || 'Customer'} (
                {st.selectedGameName})
              </span>
            </div>
            <div className="flex items-center gap-2">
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
                className="px-3 py-1.5 rounded theme-accent-bg font-semibold"
              >
                Extend +30m
              </button>
              <button
                onClick={() => {
                  void acknowledgeStationAlarm(st, staffProfile.email, staffProfile.role);
                  onGoToPos();
                }}
                className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
              >
                Checkout in POS
              </button>
              <button
                onClick={() =>
                  acknowledgeStationAlarm(st, staffProfile.email, staffProfile.role)
                }
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-red-300 bg-white text-red-700 hover:bg-red-100 font-semibold"
              >
                <BellOff className="w-3.5 h-3.5" />
                Acknowledge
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
    authStatusReady,
    adminConfigured,
    staffProfile,
    authError,
    authBusy,
    bootstrapAdmin,
    loginAdmin,
    signOutStaff,
    hasPermission,
    activeTheme,
    setActiveTheme,
    publicSettings,
    setIsAdminView,
  } = useApp();

  const [activeTab, setActiveTab] = useState<PermissionKey>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [displayNameInput, setDisplayNameInput] = useState('Owner / Super Admin');

  const returnToWebsite = () => {
    window.location.hash = '';
    setIsAdminView(false);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (!adminConfigured) {
        await bootstrapAdmin({
          username: usernameInput,
          password: passwordInput,
          name: displayNameInput,
        });
      } else {
        await loginAdmin({
          username: usernameInput,
          password: passwordInput,
        });
      }
      setPasswordInput('');
    } catch {
      // Error surfaced cleanly via authError in context
    }
  };

  if (!authReady || !authStatusReady) {
    return (
      <div className="min-h-screen theme-canvas flex items-center justify-center">
        <div className="text-sm text-slate-500 font-medium">Verifying staff portal status...</div>
      </div>
    );
  }

  if (!staffProfile) {
    const isSetupMode = !adminConfigured;
    return (
      <div className="min-h-screen theme-canvas flex items-center justify-center p-6">
        <div className="max-w-md w-full theme-surface border theme-border rounded-2xl p-8 space-y-6 shadow-xl">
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
              {isSetupMode ? 'First-Run Admin Account Setup' : 'Staff & Admin Portal Login'}
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              {isSetupMode
                ? 'Set your Super Admin username and password to unlock the POS, station timers, and business management portal.'
                : 'Sign in with your authorized staff username and password to access counter POS, station management, and reports.'}
            </p>
          </div>

          {authError && (
            <div className="bg-red-50 border border-red-300 rounded-lg p-3 text-xs text-red-700 leading-relaxed">
              {authError}
            </div>
          )}

          <form onSubmit={handleLoginSubmit} className="space-y-4">
            {isSetupMode && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Admin Display Name
                </label>
                <input
                  type="text"
                  required
                  value={displayNameInput}
                  onChange={(e) => setDisplayNameInput(e.target.value)}
                  placeholder="Owner / Super Admin"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Username
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  placeholder="Enter staff username"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Password
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  minLength={4}
                  autoComplete={isSetupMode ? 'new-password' : 'current-password'}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Enter password"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={authBusy}
              className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-lg theme-accent-bg disabled:opacity-50 text-sm font-semibold transition-colors shadow-sm"
            >
              <Lock className="w-4 h-4" />
              {authBusy
                ? 'Signing In...'
                : isSetupMode
                ? 'Save Admin Login & Enter Portal'
                : 'Sign In to Admin Panel'}
            </button>
          </form>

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
    <div className="min-h-screen theme-canvas flex">
      {/* Sidebar (Desktop & Mobile Drawer) */}
      <aside
        className={`no-print fixed inset-y-0 left-0 z-40 w-64 theme-surface border-r theme-border flex flex-col transition-transform duration-200 lg:static lg:translate-x-0 shadow-sm ${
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
                <span className="truncate">{item.label}</span>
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
        <header className="no-print h-16 px-4 sm:px-6 border-b theme-border bg-white/95 backdrop-blur-sm flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-300 text-slate-700 bg-white"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-xs text-slate-500">
              Admin /{' '}
              <span className="text-slate-900 font-semibold">
                {ADMIN_NAV_ITEMS.find((n) => n.id === effectiveTab)?.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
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

            <div className="hidden sm:block text-right">
              <div className="text-xs font-semibold text-slate-900">{staffProfile.name}</div>
              <div className="text-[11px] text-slate-500">
                @{staffProfile.username || staffProfile.email.split('@')[0]}
              </div>
            </div>
            {hasPermission('pos') && effectiveTab !== 'pos' && (
              <button
                onClick={() => setActiveTab('pos')}
                className="px-3.5 py-2 rounded-lg theme-accent-bg text-xs font-semibold whitespace-nowrap shrink-0 shadow-sm"
              >
                Quick POS
              </button>
            )}
          </div>
        </header>

        {/* Global TIME COMPLETED Alarm Alert Banner */}
        <AdminAlarmBanner onGoToPos={() => setActiveTab('pos')} />

        {/* Active Module Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto">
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
            {effectiveTab === 'pos' && <PosTerminal />}
            {effectiveTab === 'stations' && (
              <StationControlView onGoToPos={() => setActiveTab('pos')} />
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
    </div>
  );
};
