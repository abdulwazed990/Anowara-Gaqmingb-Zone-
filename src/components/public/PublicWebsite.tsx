import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Coffee,
  Gamepad2,
  Lock,
  MapPin,
  Menu,
  MessageCircle,
  Monitor,
  Navigation,
  Palette,
  Phone,
  Search,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { useApp, useNowMs } from '../../context/AppContext';
import { submitPublicPreBooking } from '../../lib/firestoreService';
import {
  IMAGE_ASSETS,
  resolveGameFallbackImage,
  THEME_DEFINITIONS,
  THEME_ORDER,
} from '../../lib/seedData';
import {
  calculateBookedGamingCharge,
  doSlotsOverlap,
  DURATION_PRESETS,
  formatBDT,
  formatCountdownMs,
  getStationTimerState,
  getTodayDateStr,
  isSafeImageUrl,
  TIME_SLOTS_LIST,
} from '../../lib/utils';
import type { GameCategory, Station } from '../../types';
import { SafeImage } from '../SafeImage';
import { MemberPortalSection } from './MemberPortalSection';

const GAME_FILTERS: ('All' | GameCategory)[] = [
  'All',
  'Action',
  'Adventure',
  'Football',
  'Fighting',
  'Racing',
  'Kids-Friendly',
];

const PublicStationsGrid: React.FC<{
  stations: Station[];
  onReserveStation: (stationId: string) => void;
}> = ({ stations, onReserveStation }) => {
  const nowMs = useNowMs();

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
      {stations.map((st) => {
        const timer = getStationTimerState(st, nowMs);
        const isAutoExpired = st.status === 'RUNNING' && !st.isUnlimited && timer.isTimeCompleted;
        const isAvail = st.status === 'AVAILABLE' || isAutoExpired;
        const isRunning = st.status === 'RUNNING' && !isAutoExpired;
        const isPaused = st.status === 'PAUSED';
        const isMaint = st.status === 'MAINTENANCE';

        return (
          <div
            key={st.id}
            className="theme-surface border theme-border rounded-xl p-6 flex flex-col justify-between gap-5 shadow-sm hover:shadow-md transition-all"
          >
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="font-display font-bold text-xl text-slate-900">{st.name}</h3>
                  <div className="text-xs text-slate-500 mt-1">
                    {st.consoleModel} · {st.displaySpec}
                  </div>
                </div>
                <span
                  className={`text-xs font-bold tracking-wide shrink-0 ${
                    isAvail
                      ? 'text-emerald-700'
                      : isRunning
                      ? 'theme-accent-text'
                      : isPaused
                      ? 'text-amber-700'
                      : isMaint
                      ? 'text-slate-500'
                      : 'text-red-600'
                  }`}
                >
                  {isAvail ? 'AVAILABLE' : st.status}
                </span>
              </div>

              <div className="pt-3 border-t theme-border space-y-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Active Title</span>
                  <span className="text-slate-900 font-medium truncate max-w-[180px]">
                    {st.selectedGameName || 'Ready for Selection'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Session Timer</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {isRunning || isPaused
                      ? st.isUnlimited
                        ? `Elapsed ${formatCountdownMs(timer.elapsedActiveMs)}`
                        : `${formatCountdownMs(timer.remainingMs)} left`
                      : 'Open'}
                  </span>
                </div>
              </div>
            </div>

            <button
              disabled={isMaint}
              onClick={() => onReserveStation(st.id)}
              className={`w-full py-2.5 px-4 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                isMaint
                  ? 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200'
                  : isAvail
                  ? 'theme-accent-bg shadow-sm'
                  : 'border border-slate-300 bg-white hover:border-[var(--theme-accent)] text-slate-800'
              }`}
            >
              {isMaint ? 'Under Maintenance' : `Reserve ${st.name}`}
            </button>
          </div>
        );
      })}
    </div>
  );
};

export const PublicWebsite: React.FC = () => {
  const {
    publicSettings,
    stations,
    games,
    products,
    availabilitySlots,
    activeTheme,
    setActiveTheme,
    setIsAdminView,
  } = useApp();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showMemberLoginPage, setShowMemberLoginPage] = useState(
    () => window.location.hash === '#member'
  );
  const [gameCategory, setGameCategory] = useState<'All' | GameCategory>('All');
  const [gameSearch, setGameSearch] = useState('');
  const [foodFilter, setFoodFilter] = useState<'ALL' | 'DRINKS' | 'SNACKS'>('ALL');

  // Pre-Booking Form State
  const availableGames = useMemo(() => games.filter((g) => g.isAvailable), [games]);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [selectedGameId, setSelectedGameId] = useState('');
  const [selectedStationId, setSelectedStationId] = useState('ANY');
  const [bookingDate, setBookingDate] = useState(getTodayDateStr());
  const [startTimeSlot, setStartTimeSlot] = useState('16:00');
  const [selectedDurationMins, setSelectedDurationMins] = useState<number>(60);
  const [isUnlimited, setIsUnlimited] = useState<boolean>(false);
  const [specialRequest, setSpecialRequest] = useState('');
  const [submittingBooking, setSubmittingBooking] = useState(false);
  const [bookingError, setBookingError] = useState('');
  const [bookingSuccess, setBookingSuccess] = useState<{
    bookingCode: string;
    tokenNumber: string;
    assignedStationName: string;
  } | null>(null);

  const activeGameId = selectedGameId || availableGames[0]?.id || '';

  const filteredGames = useMemo(() => {
    return games.filter((g) => {
      if (gameCategory !== 'All' && g.category !== gameCategory) return false;
      if (gameSearch.trim()) {
        const q = gameSearch.toLowerCase();
        return (
          g.name.toLowerCase().includes(q) ||
          g.category.toLowerCase().includes(q) ||
          g.platform.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [games, gameCategory, gameSearch]);

  const kidsGames = useMemo(
    () => games.filter((g) => g.isKidsFriendly && g.isAvailable),
    [games]
  );

  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      if (!p.isAvailable) return false;
      if (foodFilter !== 'ALL' && p.category !== foodFilter) return false;
      return true;
    });
  }, [products, foodFilter]);

  const activeStationsCount = stations.filter((s) => s.status === 'AVAILABLE').length;

  // Real-time slot availability map for chosen bookingDate & selectedStationId
  const slotStatusMap = useMemo(() => {
    const activeStations = stations.filter((s) => s.status !== 'MAINTENANCE');
    return TIME_SLOTS_LIST.map((slot) => {
      const dur = isUnlimited ? 120 : selectedDurationMins;
      if (selectedStationId === 'ANY') {
        const anyFree = activeStations.some(
          (st) =>
            !availabilitySlots.some(
              (av) =>
                av.stationId === st.id &&
                (av.status === 'CONFIRMED' || av.status === 'RUNNING') &&
                doSlotsOverlap(
                  av.bookingDate,
                  av.startTimeSlot,
                  av.durationMinutes,
                  bookingDate,
                  slot,
                  dur
                )
            )
        );
        return { slot, isAvailable: anyFree };
      } else {
        const station = stations.find((s) => s.id === selectedStationId);
        if (!station || station.status === 'MAINTENANCE') {
          return { slot, isAvailable: false };
        }
        const conflict = availabilitySlots.some(
          (av) =>
            av.stationId === selectedStationId &&
            (av.status === 'CONFIRMED' || av.status === 'RUNNING') &&
            doSlotsOverlap(
              av.bookingDate,
              av.startTimeSlot,
              av.durationMinutes,
              bookingDate,
              slot,
              dur
            )
        );
        return { slot, isAvailable: !conflict };
      }
    });
  }, [availabilitySlots, bookingDate, selectedStationId, selectedDurationMins, isUnlimited, stations]);

  useEffect(() => {
    const syncMemberHash = () => {
      setShowMemberLoginPage(window.location.hash === '#member');
    };
    window.addEventListener('hashchange', syncMemberHash);
    return () => window.removeEventListener('hashchange', syncMemberHash);
  }, []);

  const openMemberLoginPage = () => {
    setMobileMenuOpen(false);
    window.location.hash = 'member';
    setShowMemberLoginPage(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const closeMemberLoginPage = () => {
    if (window.location.hash === '#member') {
      window.location.hash = '';
    }
    setShowMemberLoginPage(false);
  };

  const scrollToSection = (id: string) => {
    setMobileMenuOpen(false);
    if (showMemberLoginPage) {
      closeMemberLoginPage();
      window.setTimeout(() => {
        const el = document.getElementById(id);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 60);
      return;
    }
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSelectPackage = (minutes: number, unlimited: boolean) => {
    setSelectedDurationMins(minutes);
    setIsUnlimited(unlimited);
    scrollToSection('pre-booking');
  };

  const handleSelectStationForBooking = (stationId: string) => {
    setSelectedStationId(stationId);
    scrollToSection('pre-booking');
  };

  const handlePreBookingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBookingError('');
    setBookingSuccess(null);

    if (!customerName.trim() || customerPhone.trim().length < 6) {
      setBookingError('Please enter your name and a valid mobile number.');
      return;
    }

    const game = availableGames.find((g) => g.id === activeGameId);
    if (!game) {
      setBookingError('Please select an available game.');
      return;
    }

    setSubmittingBooking(true);
    try {
      const result = await submitPublicPreBooking({
        customerName,
        customerPhone,
        game,
        requestedStationId: selectedStationId,
        bookingDate,
        startTimeSlot,
        durationMinutes: isUnlimited ? 0 : selectedDurationMins,
        isUnlimited,
        specialRequest,
        existingSlots: availabilitySlots,
        stations,
        publicSettings,
      });
      setBookingSuccess(result);
      setCustomerName('');
      setCustomerPhone('');
      setSpecialRequest('');
    } catch (err) {
      setBookingError(err instanceof Error ? err.message : 'Unable to submit booking request.');
    } finally {
      setSubmittingBooking(false);
    }
  };

  const estimatedPrice = calculateBookedGamingCharge(
    selectedDurationMins,
    isUnlimited,
    publicSettings.halfHourRate,
    publicSettings.hourlyRate
  );

  const activeThemeMeta = THEME_DEFINITIONS[activeTheme];
  const baseHeroImage = isSafeImageUrl(publicSettings.heroBannerUrl)
    ? publicSettings.heroBannerUrl
    : IMAGE_ASSETS.heroLounge;
  const heroVisual = activeTheme === 'light' ? baseHeroImage : activeThemeMeta.imageUrl;
  const heroFallback = activeTheme === 'light' ? IMAGE_ASSETS.heroLounge : activeThemeMeta.fallbackUrl;

  const whatsappUrl = publicSettings.whatsapp
    ? `https://wa.me/${publicSettings.whatsapp.replace(/[^0-9]/g, '')}`
    : '';

  if (showMemberLoginPage) {
    return (
      <div className="min-h-screen theme-canvas flex flex-col">
        <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b theme-border">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={closeMemberLoginPage}
              className="flex items-center gap-3 whitespace-nowrap shrink-0 text-left"
            >
              {isSafeImageUrl(publicSettings.logoUrl) && (
                <SafeImage
                  src={publicSettings.logoUrl}
                  fallbackSrc={IMAGE_ASSETS.stationShowcase}
                  alt={publicSettings.businessName}
                  className="w-8 h-8 rounded object-cover border theme-border"
                />
              )}
              <span className="font-display font-bold text-lg tracking-tight text-slate-900">
                {publicSettings.businessName}
              </span>
            </button>

            <button
              type="button"
              onClick={closeMemberLoginPage}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 bg-white hover:border-slate-400 text-xs sm:text-sm font-semibold text-slate-800 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Website
            </button>
          </div>
        </header>

        <main className="flex-1">
          <MemberPortalSection />
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen theme-canvas">
      {/* Top Bar Contract: 3 zones (Brand wordmark | 5 nav links | 1 primary CTA) */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b theme-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Brand Title */}
          <a
            href="#home"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection('home');
            }}
            className="flex items-center gap-3 whitespace-nowrap shrink-0"
          >
            {isSafeImageUrl(publicSettings.logoUrl) && (
              <SafeImage
                src={publicSettings.logoUrl}
                fallbackSrc={IMAGE_ASSETS.stationShowcase}
                alt={publicSettings.businessName}
                className="w-8 h-8 rounded object-cover border theme-border"
              />
            )}
            <span className="font-display font-bold text-lg tracking-tight text-slate-900">
              {publicSettings.businessName}
            </span>
          </a>

          {/* Zone 2: 5 Single-Line Nav Links */}
          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-slate-600">
            <button
              onClick={() => scrollToSection('stations')}
              className="hover:text-slate-950 transition-colors whitespace-nowrap shrink-0"
            >
              Stations
            </button>
            <button
              onClick={() => scrollToSection('games')}
              className="hover:text-slate-950 transition-colors whitespace-nowrap shrink-0"
            >
              Games
            </button>
            <button
              onClick={() => scrollToSection('packages')}
              className="hover:text-slate-950 transition-colors whitespace-nowrap shrink-0"
            >
              Packages
            </button>
            <button
              onClick={() => scrollToSection('pre-booking')}
              className="hover:text-slate-950 transition-colors whitespace-nowrap shrink-0"
            >
              Pre-Book
            </button>
            <button
              onClick={() => scrollToSection('menu')}
              className="hover:text-slate-950 transition-colors whitespace-nowrap shrink-0"
            >
              Menu
            </button>
          </nav>

          {/* Zone 3: 1 Primary CTA (Be a Member) + Mobile Toggle */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={openMemberLoginPage}
              className="inline-flex items-center justify-center px-3.5 sm:px-4 py-2 rounded-lg theme-accent-bg text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 shadow-sm"
            >
              Be a Member
            </button>
            <button
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className="lg:hidden p-2 rounded-lg border border-slate-300 text-slate-700 hover:text-slate-950 bg-white"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden bg-white border-b theme-border px-4 py-4 space-y-1.5 shadow-lg">
            {[
              { label: 'About Us', id: 'about' },
              { label: 'Gaming Stations', id: 'stations' },
              { label: 'Games Collection', id: 'games' },
              { label: 'Gaming Packages', id: 'packages' },
              { label: 'Be a Member (Login & Hours)', id: 'membership' },
              { label: 'Food & Drinks', id: 'menu' },
              { label: 'Pre-Booking', id: 'pre-booking' },
              { label: 'Contact & Location', id: 'contact' },
            ].map((item) => (
              <button
                key={item.id}
                onClick={() => scrollToSection(item.id)}
                className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                {item.label}
              </button>
            ))}
            <button
              onClick={() => {
                setMobileMenuOpen(false);
                window.location.hash = 'admin';
                setIsAdminView(true);
              }}
              className="block w-full text-left px-3 py-2.5 rounded-lg text-sm font-semibold theme-accent-text hover:bg-slate-100"
            >
              Admin & POS Portal
            </button>
          </div>
        )}
      </header>

      {/* 1. HERO SECTION (Light Daylight Arena + Theme Backdrop) */}
      <section id="home" className="relative overflow-hidden border-b theme-border">
        <div className="relative min-h-[560px] lg:min-h-[620px] flex items-center">
          <SafeImage
            src={heroVisual}
            fallbackSrc={heroFallback}
            alt="ANOWARA GAMING ZONE lounge interior"
            loading="eager"
            fetchPriority="high"
            className="absolute inset-0 w-full h-full object-cover"
          />
          <div
            className="absolute inset-0"
            style={{ background: 'var(--theme-hero-scrim)' }}
          />

          <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 w-full">
            <div className="max-w-2xl space-y-5">
              <div className="text-xs font-bold tracking-[0.18em] theme-accent-text uppercase">
                {publicSettings.businessName} · {publicSettings.tagline}
              </div>

              <h1 className="font-display font-bold text-4xl sm:text-5xl lg:text-6xl tracking-tight text-slate-950 leading-[1.08] [text-wrap:balance]">
                YOUR ULTIMATE GAMING DESTINATION
              </h1>

              <p className="text-base sm:text-lg text-slate-700 leading-relaxed max-w-xl font-medium">
                Six dedicated PlayStation gaming stations engineered for competitive matches, co-op sessions, and family-friendly play at Anowara City Center—serving players across Anowara, Patiya, and Chittagong.
              </p>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <button
                  onClick={() => scrollToSection('pre-booking')}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-lg theme-accent-bg font-semibold text-sm transition-colors whitespace-nowrap shrink-0 shadow-sm"
                >
                  <Calendar className="w-4 h-4" />
                  Book Your Station
                </button>
                <button
                  onClick={() => scrollToSection('games')}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-lg border border-slate-300 bg-white/95 hover:border-slate-500 text-slate-900 font-semibold text-sm transition-colors whitespace-nowrap shrink-0 shadow-sm"
                >
                  <Gamepad2 className="w-4 h-4" />
                  Explore Games
                </button>
                <button
                  onClick={openMemberLoginPage}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-lg border border-slate-300 bg-white/95 hover:border-[var(--theme-accent)] text-slate-900 font-semibold text-sm transition-colors whitespace-nowrap shrink-0 shadow-sm"
                >
                  <Users className="w-4 h-4 theme-accent-text" />
                  Be a Member
                </button>
              </div>

              {/* Arena Light Theme Selector Strip */}
              <div className="pt-4">
                <div className="inline-flex flex-wrap items-center gap-1.5 bg-white/95 backdrop-blur border theme-border rounded-xl p-1.5 shadow-sm">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <Palette className="w-3.5 h-3.5 theme-accent-text" />
                    Light Theme
                  </span>
                  {THEME_ORDER.map((tid) => {
                    const meta = THEME_DEFINITIONS[tid];
                    const selected = activeTheme === tid;
                    return (
                      <button
                        key={tid}
                        type="button"
                        onClick={() => setActiveTheme(tid)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                          selected
                            ? 'theme-accent-bg shadow-sm'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {meta.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Full-Width Proof & Key Info Strip */}
        <div className="theme-surface border-t theme-border">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <div className="text-xs text-slate-500 font-medium">PlayStation Bays</div>
              <div className="mt-1 text-lg font-display font-bold text-slate-900 tabular-nums">
                06 Dedicated Stations ({activeStationsCount} Free Now)
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 font-medium">Standard Gaming Rates</div>
              <div className="mt-1 text-lg font-display font-bold text-slate-900 tabular-nums">
                {formatBDT(publicSettings.halfHourRate)} / 30m · {formatBDT(publicSettings.hourlyRate)} / 1hr
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 font-medium">Service Region</div>
              <div className="mt-1 text-lg font-display font-bold text-slate-900">
                Anowara & Patiya Hub
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 font-medium">Venue Address</div>
              <div className="mt-1 text-lg font-display font-bold text-slate-900 truncate">
                Anowara City Center
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 1B. BE A MEMBER / CUSTOMER MEMBERSHIP PORTAL (TOP POSITION) */}
      <MemberPortalSection />

      {/* FEATURED ARENA THEMES SHOWCASE (GTA V, FIFA 26, TEKKEN 6 & LIGHT CLASSIC) */}
      <section className="py-14 theme-surface-alt border-b theme-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-7">
            <div>
              <div className="text-xs font-bold tracking-wider theme-accent-text uppercase mb-1.5">
                Interactive Light Themes
              </div>
              <h2 className="font-display font-bold text-2xl sm:text-3xl text-slate-900">
                Choose Your Game Arena Theme
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 max-w-md">
              Switch the entire website and dashboard palette between crisp Light Classic, GTA V, FIFA 26 (EA FC 26), and Tekken 6 light editions.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {THEME_ORDER.map((tid) => {
              const meta = THEME_DEFINITIONS[tid];
              const isSelected = activeTheme === tid;
              return (
                <button
                  key={tid}
                  type="button"
                  onClick={() => setActiveTheme(tid)}
                  className={`text-left theme-surface border rounded-xl overflow-hidden transition-all shadow-sm hover:shadow-md flex flex-col justify-between ${
                    isSelected
                      ? 'ring-2 ring-[var(--theme-accent)] border-[var(--theme-accent)]'
                      : 'theme-border hover:border-slate-400'
                  }`}
                >
                  <div className="aspect-[16/10] w-full bg-slate-100 relative overflow-hidden">
                    <SafeImage
                      src={meta.imageUrl}
                      fallbackSrc={meta.fallbackUrl}
                      alt={meta.label}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="p-4 space-y-1.5 w-full">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        {meta.tag}
                      </span>
                      {isSelected && (
                        <span className="text-[11px] font-bold theme-accent-text">Active</span>
                      )}
                    </div>
                    <div className="font-display font-bold text-base text-slate-900">
                      {meta.label}
                    </div>
                    <div className="text-xs text-slate-600">{meta.subtitle}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 2. LIVE GAMING STATIONS */}
      <section id="stations" className="py-20 border-b theme-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
            <div>
              <div className="text-xs font-bold tracking-wider theme-accent-text uppercase mb-2">
                Live Floor Availability
              </div>
              <h2 className="font-display font-bold text-3xl text-slate-900">
                Six PlayStation Gaming Stations
              </h2>
            </div>
            <p className="text-sm text-slate-600 max-w-md">
              Real-time station occupancy synced directly with our counter POS. Reserve any open bay ahead of your arrival.
            </p>
          </div>

          <PublicStationsGrid
            stations={stations}
            onReserveStation={handleSelectStationForBooking}
          />
        </div>
      </section>

      {/* 3. ABOUT US */}
      <section id="about" className="py-20 theme-surface-alt border-b theme-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
            <div className="text-xs font-bold tracking-wider theme-accent-text uppercase">
              About ANOWARA GAMING ZONE
            </div>
            <h2 className="font-display font-bold text-3xl sm:text-4xl text-slate-900 [text-wrap:balance]">
              Built for Serious Matches and Casual Weekend Sessions
            </h2>
            <p className="text-slate-700 leading-relaxed">
              Conveniently located at Anowara City Center in Chittagong, ANOWARA GAMING ZONE brings a dedicated PlayStation arena to players from Anowara, Patiya, and nearby communities. Every station is outfitted with calibrated 4K displays, responsive dual controllers, and a curated library spanning competitive football, fighting tournaments, open-world action, and kid-safe adventures.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 pt-2">
              <div className="border-t theme-border pt-4">
                <div className="flex items-center gap-2 text-slate-900 font-semibold text-sm">
                  <Monitor className="w-4 h-4 theme-accent-text" />
                  Transparent Per-Station Timing
                </div>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Server-backed timers track exact active minutes with clear printed tokens and itemized bills.
                </p>
              </div>
              <div className="border-t theme-border pt-4">
                <div className="flex items-center gap-2 text-slate-900 font-semibold text-sm">
                  <ShieldCheck className="w-4 h-4 theme-accent-text" />
                  Supervised Kids & Family Bays
                </div>
                <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                  Age-rated family library with safe controls, snacks counter, and comfortable seating.
                </p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="h-full min-h-[320px] rounded-xl overflow-hidden border theme-border bg-white shadow-sm">
              <SafeImage
                src={IMAGE_ASSETS.stationShowcase}
                fallbackSrc={IMAGE_ASSETS.heroLounge}
                alt="PlayStation console and dual controllers setup"
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </div>
      </section>

      {/* 4. GAMES COLLECTION + KIDS & FAMILY SECTION */}
      <section id="games" className="py-20 border-b theme-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-16">
          {/* Main Library */}
          <div>
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-8">
              <div>
                <div className="text-xs font-bold tracking-wider theme-accent-text uppercase mb-2">
                  PlayStation Catalog
                </div>
                <h2 className="font-display font-bold text-3xl text-slate-900">Games Collection</h2>
              </div>

              <div className="relative w-full md:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={gameSearch}
                  onChange={(e) => setGameSearch(e.target.value)}
                  placeholder="Search games or genre..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--theme-accent)]"
                />
              </div>
            </div>

            {/* Interactive Category Filter Buttons */}
            <div className="flex flex-wrap items-center gap-2 mb-8">
              {GAME_FILTERS.map((cat) => (
                <button
                  key={cat}
                  onClick={() => setGameCategory(cat)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    gameCategory === cat
                      ? 'theme-accent-bg shadow-sm'
                      : 'bg-white border border-slate-300 text-slate-700 hover:border-slate-400'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {filteredGames.length === 0 ? (
              <div className="theme-surface border theme-border rounded-xl p-10 text-center text-slate-500 text-sm">
                No games match your current filter. Try clearing the search query.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                {filteredGames.map((game) => (
                  <div
                    key={game.id}
                    className="theme-surface border theme-border rounded-xl overflow-hidden flex flex-col justify-between shadow-sm hover:shadow-md transition-all"
                  >
                    <div>
                      <div className="aspect-[4/3] bg-slate-100 relative overflow-hidden">
                        <SafeImage
                          src={isSafeImageUrl(game.coverImageUrl) ? game.coverImageUrl : undefined}
                          fallbackSrc={resolveGameFallbackImage(game)}
                          alt={game.name}
                          className="w-full h-full object-cover"
                        />
                      </div>

                      <div className="p-5 space-y-2.5">
                        <h3 className="font-display font-bold text-lg text-slate-900 leading-snug">
                          {game.name}
                        </h3>
                        <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                          <span>{game.category}</span>
                          <span aria-hidden="true">·</span>
                          <span>{game.platform}</span>
                          <span aria-hidden="true">·</span>
                          <span>Rated {game.ageRating}</span>
                        </div>
                        <p className="text-xs text-slate-600 leading-relaxed line-clamp-2">
                          {game.description}
                        </p>
                      </div>
                    </div>

                    <div className="px-5 pb-5 pt-3 border-t theme-border flex items-center justify-between gap-2">
                      <span
                        className={`text-xs font-semibold ${
                          game.isAvailable ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {game.isAvailable ? 'Available' : 'Disabled'}
                      </span>
                      {game.isAvailable && (
                        <button
                          onClick={() => {
                            setSelectedGameId(game.id);
                            scrollToSection('pre-booking');
                          }}
                          className="text-xs font-semibold theme-accent-text hover:underline whitespace-nowrap"
                        >
                          Book Title
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Separate Kids & Family Section */}
          <div className="theme-surface-alt border theme-border rounded-2xl p-6 sm:p-10">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
              <div>
                <div className="text-xs font-bold tracking-wider theme-accent-text uppercase mb-1.5">
                  Age-Appropriate Entertainment
                </div>
                <h3 className="font-display font-bold text-2xl sm:text-3xl text-slate-900">
                  Kids & Family Friendly Collection
                </h3>
                <p className="text-sm text-slate-600 mt-2 max-w-2xl">
                  Curated titles suitable for younger players and families—verified free from mature or age-inappropriate content with transparent age ratings.
                </p>
              </div>
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-700 shrink-0">
                <Users className="w-4 h-4" />
                Parent-Approved Library
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
              {kidsGames.map((game) => (
                <div
                  key={`kids_${game.id}`}
                  className="bg-white border theme-border rounded-xl p-4 space-y-3 shadow-sm"
                >
                  <div className="aspect-[4/3] rounded-lg overflow-hidden bg-slate-100">
                    <SafeImage
                      src={isSafeImageUrl(game.coverImageUrl) ? game.coverImageUrl : undefined}
                      fallbackSrc={resolveGameFallbackImage(game)}
                      alt={game.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div>
                    <h4 className="font-display font-semibold text-base text-slate-900">{game.name}</h4>
                    <div className="text-xs text-slate-500 mt-1">
                      Age Rating: <span className="text-emerald-700 font-semibold">{game.ageRating}</span> · {game.platform}
                    </div>
                    <p className="text-xs text-slate-600 mt-2 line-clamp-2">{game.description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 5. GAMING PACKAGES */}
      <section id="packages" className="py-20 theme-surface-alt border-b theme-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-2xl mb-10">
            <div className="text-xs font-bold tracking-wider theme-accent-text uppercase mb-2">
              Flexible Session Tiers
            </div>
            <h2 className="font-display font-bold text-3xl text-slate-900">
              Gaming Packages & Hourly Rates
            </h2>
            <p className="text-sm text-slate-600 mt-2">
              Standard rates start at {formatBDT(publicSettings.halfHourRate)} per 30 minutes and{' '}
              {formatBDT(publicSettings.hourlyRate)} per hour, scaled proportionally across extended and tournament passes.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {DURATION_PRESETS.map((pkg) => {
              const price = calculateBookedGamingCharge(
                pkg.minutes,
                pkg.isUnlimited,
                publicSettings.halfHourRate,
                publicSettings.hourlyRate
              );
              return (
                <div
                  key={pkg.label}
                  className="theme-surface border theme-border rounded-xl p-6 flex flex-col justify-between gap-5 shadow-sm hover:border-[var(--theme-accent)] transition-colors"
                >
                  <div>
                    <div className="text-xs text-slate-500 font-medium">
                      {pkg.isUnlimited ? 'Open Metered Session' : 'Fixed Station Pass'}
                    </div>
                    <h3 className="font-display font-bold text-xl text-slate-900 mt-1">{pkg.label}</h3>
                    <div className="mt-4 font-mono text-2xl font-bold theme-accent-text tabular-nums">
                      {pkg.isUnlimited ? `${formatBDT(publicSettings.hourlyRate)} / hr` : formatBDT(price)}
                    </div>
                    <p className="text-xs text-slate-600 mt-2">
                      {pkg.isUnlimited
                        ? 'Pay for actual active time at manual counter checkout.'
                        : 'Includes single-bay PlayStation console & controllers.'}
                    </p>
                  </div>
                  <button
                    onClick={() => handleSelectPackage(pkg.minutes, pkg.isUnlimited)}
                    className="w-full py-2.5 px-4 rounded-lg border border-slate-300 bg-white hover:bg-[var(--theme-accent)] hover:border-[var(--theme-accent)] hover:text-white text-slate-900 text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    Select Package
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 6. FOOD & DRINKS */}
      <section id="menu" className="py-20 border-b theme-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
            <div>
              <div className="text-xs font-bold tracking-wider theme-accent-text uppercase mb-2">
                Lounge Refreshments
              </div>
              <h2 className="font-display font-bold text-3xl text-slate-900">Food & Drinks Menu</h2>
            </div>

            <div className="inline-flex bg-white border border-slate-300 rounded-lg p-1 self-start">
              {(['ALL', 'DRINKS', 'SNACKS'] as const).map((cat) => (
                <button
                  key={cat}
                  onClick={() => setFoodFilter(cat)}
                  className={`px-4 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    foodFilter === cat ? 'theme-accent-bg' : 'text-slate-600 hover:text-slate-950'
                  }`}
                >
                  {cat === 'ALL' ? 'All Items' : cat === 'DRINKS' ? 'Drinks' : 'Snacks'}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {filteredProducts.map((prod) => (
              <div
                key={prod.id}
                className="theme-surface border theme-border rounded-xl overflow-hidden flex flex-col justify-between shadow-sm"
              >
                <div>
                  <div className="aspect-[4/3] bg-slate-100">
                    {isSafeImageUrl(prod.imageUrl) ? (
                      <SafeImage
                        src={prod.imageUrl}
                        fallbackSrc={IMAGE_ASSETS.foodDrinks}
                        alt={prod.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <Coffee className="w-8 h-8 theme-accent-text" />
                      </div>
                    )}
                  </div>
                  <div className="p-4 space-y-1.5">
                    <div className="text-xs text-slate-500">
                      {prod.category} · {prod.subCategory}
                    </div>
                    <h3 className="font-display font-semibold text-base text-slate-900">{prod.name}</h3>
                  </div>
                </div>
                <div className="px-4 pb-4 pt-2 border-t theme-border flex items-center justify-between">
                  <span className="font-mono font-bold text-base theme-accent-text tabular-nums">
                    {formatBDT(prod.price)}
                  </span>
                  <span
                    className={`text-xs font-semibold ${
                      prod.stockQuantity > 0 ? 'text-emerald-700' : 'text-red-600'
                    }`}
                  >
                    {prod.stockQuantity > 0 ? 'Available at Counter' : 'Out of Stock'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 7. PRE-BOOKING SYSTEM */}
      <section id="pre-booking" className="py-20 theme-surface-alt border-b theme-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
            {/* Left Info & Live Slot Matrix */}
            <div className="lg:col-span-5 space-y-6">
              <div>
                <div className="text-xs font-bold tracking-wider theme-accent-text uppercase mb-2">
                  Advance Reservation
                </div>
                <h2 className="font-display font-bold text-3xl text-slate-900">
                  Pre-Book Your PlayStation Station
                </h2>
                <p className="text-sm text-slate-600 mt-3 leading-relaxed">
                  Submit an advance booking request for your preferred station, game, and duration. Your gaming timer starts only when our counter team checks you in.
                </p>
              </div>

              <div className="theme-surface border theme-border rounded-xl p-5 space-y-4 shadow-sm">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold text-slate-900">
                    Real-Time Slot Availability ({bookingDate})
                  </div>
                  <Clock className="w-4 h-4 theme-accent-text" />
                </div>
                <div className="grid grid-cols-4 gap-2 max-h-60 overflow-y-auto pr-1">
                  {slotStatusMap.map(({ slot, isAvailable }) => (
                    <button
                      type="button"
                      key={slot}
                      disabled={!isAvailable}
                      onClick={() => setStartTimeSlot(slot)}
                      className={`py-2 px-2 rounded-md text-xs font-mono font-medium transition-colors tabular-nums ${
                        !isAvailable
                          ? 'bg-slate-100 text-slate-400 line-through cursor-not-allowed'
                          : startTimeSlot === slot
                          ? 'theme-accent-bg font-semibold'
                          : 'bg-white border border-slate-300 text-slate-700 hover:border-[var(--theme-accent)]'
                      }`}
                    >
                      {slot}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-4 text-xs text-slate-600 pt-1">
                  <span>Selected: {startTimeSlot}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Station:{' '}
                    {selectedStationId === 'ANY'
                      ? 'Any Available'
                      : stations.find((s) => s.id === selectedStationId)?.name}
                  </span>
                </div>
              </div>
            </div>

            {/* Right Pre-Booking Form */}
            <div className="lg:col-span-7">
              <form
                onSubmit={handlePreBookingSubmit}
                className="theme-surface border theme-border rounded-xl p-6 sm:p-8 space-y-5 shadow-sm"
              >
                {bookingSuccess && (
                  <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-5 space-y-2">
                    <div className="flex items-center gap-2 text-emerald-800 font-semibold text-sm">
                      <CheckCircle2 className="w-5 h-5" />
                      Pre-Booking Request Submitted (Status: PENDING)
                    </div>
                    <p className="text-xs text-emerald-900 leading-relaxed">
                      Booking ID: <span className="font-mono font-bold">{bookingSuccess.bookingCode}</span> · Token Reference:{' '}
                      <span className="font-mono font-bold">{bookingSuccess.tokenNumber}</span> · Assigned:{' '}
                      <span className="font-semibold">{bookingSuccess.assignedStationName}</span>. Our desk will confirm your slot shortly.
                    </p>
                  </div>
                )}

                {bookingError && (
                  <div className="bg-red-50 border border-red-300 rounded-lg p-3.5 text-xs text-red-700">
                    {bookingError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Customer Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Full name"
                      className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Mobile Number *
                    </label>
                    <input
                      type="tel"
                      required
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="01XXXXXXXXX"
                      className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Select Game *
                    </label>
                    <select
                      value={activeGameId}
                      onChange={(e) => setSelectedGameId(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                    >
                      {availableGames.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} ({g.category})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Select Station
                    </label>
                    <select
                      value={selectedStationId}
                      onChange={(e) => setSelectedStationId(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                    >
                      <option value="ANY">Any Available Station</option>
                      {stations.map((s) => (
                        <option key={s.id} value={s.id} disabled={s.status === 'MAINTENANCE'}>
                          {s.name} — {s.consoleModel} ({s.status})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Booking Date *
                    </label>
                    <input
                      type="date"
                      required
                      min={getTodayDateStr()}
                      value={bookingDate}
                      onChange={(e) => setBookingDate(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Starting Time *
                    </label>
                    <select
                      value={startTimeSlot}
                      onChange={(e) => setStartTimeSlot(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                    >
                      {slotStatusMap.map(({ slot, isAvailable }) => (
                        <option key={slot} value={slot} disabled={!isAvailable}>
                          {slot} {isAvailable ? '' : '(Booked)'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Duration *
                    </label>
                    <select
                      value={isUnlimited ? 'UNLIMITED' : String(selectedDurationMins)}
                      onChange={(e) => {
                        if (e.target.value === 'UNLIMITED') {
                          setIsUnlimited(true);
                          setSelectedDurationMins(0);
                        } else {
                          setIsUnlimited(false);
                          setSelectedDurationMins(Number(e.target.value));
                        }
                      }}
                      className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                    >
                      {DURATION_PRESETS.map((p) => (
                        <option
                          key={p.label}
                          value={p.isUnlimited ? 'UNLIMITED' : String(p.minutes)}
                        >
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Special Request (Optional)
                  </label>
                  <textarea
                    rows={2}
                    value={specialRequest}
                    onChange={(e) => setSpecialRequest(e.target.value)}
                    placeholder="Extra controllers, tournament team match, or snack order note..."
                    className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                  />
                </div>

                <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-t theme-border">
                  <div className="text-sm">
                    <span className="text-slate-600">Estimated Gaming Charge: </span>
                    <span className="font-mono font-bold text-slate-900 tabular-nums">
                      {isUnlimited
                        ? `${formatBDT(publicSettings.hourlyRate)}/hr (Metered)`
                        : formatBDT(estimatedPrice)}
                    </span>
                  </div>
                  <button
                    type="submit"
                    disabled={submittingBooking}
                    className="px-6 py-3 rounded-lg theme-accent-bg disabled:opacity-50 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 shadow-sm"
                  >
                    {submittingBooking ? 'Submitting Request...' : 'Submit Pre-Booking'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      </section>

      {/* 8. CONTACT & LOCATION */}
      <section id="contact" className="py-20 border-b theme-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-5 space-y-6 flex flex-col justify-between">
              <div className="space-y-4">
                <div className="text-xs font-bold tracking-wider theme-accent-text uppercase">
                  Visit The Lounge
                </div>
                <h2 className="font-display font-bold text-3xl text-slate-900">
                  Contact & Location
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Drop by our arena inside Anowara City Center—easily accessible from Anowara, Patiya, and surrounding Chittagong neighborhoods.
                </p>

                <div className="space-y-4 pt-3 text-sm">
                  <div className="flex items-start gap-3">
                    <MapPin className="w-5 h-5 theme-accent-text shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-slate-900">Address</div>
                      <div className="text-slate-600">{publicSettings.locationAddress}</div>
                    </div>
                  </div>

                  <div className="flex items-start gap-3">
                    <Clock className="w-5 h-5 theme-accent-text shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-slate-900">Opening Hours</div>
                      <div className="text-slate-600">{publicSettings.openingHours}</div>
                    </div>
                  </div>

                  <div className="flex items-start gap-3">
                    <Phone className="w-5 h-5 theme-accent-text shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-slate-900">Contact Phone</div>
                      {publicSettings.phone ? (
                        <a
                          href={`tel:${publicSettings.phone}`}
                          className="theme-accent-text hover:underline font-mono font-semibold"
                        >
                          {publicSettings.phone}
                        </a>
                      ) : (
                        <span className="text-slate-500 text-xs">
                          Phone number can be configured in Admin Website Settings.
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-4">
                <a
                  href="https://www.google.com/maps/dir/?api=1&destination=Anowara+City+Center,+Anowara,+Chittagong,+Bangladesh"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg theme-accent-bg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 shadow-sm"
                >
                  <Navigation className="w-4 h-4" />
                  Get Directions
                </a>

                {whatsappUrl && (
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
                  >
                    <MessageCircle className="w-4 h-4" />
                    WhatsApp Us
                  </a>
                )}
              </div>
            </div>

            <div className="lg:col-span-7">
              <div className="h-full min-h-[340px] rounded-xl overflow-hidden border theme-border bg-white shadow-sm">
                <iframe
                  title="ANOWARA GAMING ZONE Location Map"
                  src="https://maps.google.com/maps?q=Anowara+City+Center,+Anowara,+Chittagong,+Bangladesh&t=&z=15&ie=UTF8&iwloc=&output=embed"
                  className="w-full h-full min-h-[340px] border-0"
                  loading="lazy"
                  referrerPolicy="no-referrer-when-downgrade"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* QUIET FOOTER */}
      <footer className="theme-surface-alt py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-6 text-xs text-slate-600">
          <div className="space-y-1 text-center sm:text-left">
            <div className="font-display font-bold text-sm text-slate-900">
              {publicSettings.businessName}
            </div>
            <div>{publicSettings.locationAddress}</div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-6">
            <button onClick={() => scrollToSection('stations')} className="hover:text-slate-950">
              Stations
            </button>
            <button onClick={() => scrollToSection('games')} className="hover:text-slate-950">
              Games
            </button>
            <button onClick={() => scrollToSection('packages')} className="hover:text-slate-950">
              Packages
            </button>
            <button onClick={() => scrollToSection('membership')} className="hover:text-slate-950">
              Be a Member
            </button>
            <button onClick={() => scrollToSection('pre-booking')} className="hover:text-slate-950">
              Pre-Booking
            </button>
            <button
              onClick={() => {
                window.location.hash = 'admin';
                setIsAdminView(true);
              }}
              className="inline-flex items-center gap-1.5 theme-accent-text hover:underline font-semibold"
            >
              <Lock className="w-3.5 h-3.5" />
              Staff & POS Portal
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
