import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Banknote,
  CalendarCheck,
  CalendarX,
  CheckCircle2,
  Gamepad2,
  Lock,
  Minus,
  Pause,
  Phone,
  Play,
  Plus,
  Printer,
  ShoppingBag,
  Square,
  Trash2,
  Unlock,
  User,
  XCircle,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  buildDailyReportSnapshot,
  cancelStationWithProRataRefund,
  closeBusinessDay,
  extendStationSession,
  moveActiveStation,
  openBusinessDay,
  pauseStationSession,
  processPosCheckout,
  resumeStationSession,
  stopStationForCheckout,
} from '../../lib/firestoreService';
import {
  calculateBillableGamingCharge,
  calculateBookedGamingCharge,
  DURATION_PRESETS,
  formatBDT,
  formatClockTime,
  formatCountdownMs,
  formatDateTime,
  formatDurationText,
  getStationTimerState,
  getTodayDateStr,
} from '../../lib/utils';
import { calculateEarlyCancelSettlement, CRASH_BUFFER_MINUTES } from '../../lib/defaults';
import type {
  Booking,
  DailyReportSnapshot,
  Game,
  Invoice,
  PosCheckoutMeta,
  Product,
} from '../../types';

const QUICK_CASH_NOTES = [100, 200, 500, 1000] as const;

interface StagedGameOrder {
  stationId: string;
  stationName: string;
  game: Game;
  durationMinutes: number;
  isUnlimited: boolean;
  price: number;
}

type AutoPrintPayload =
  | { kind: 'INVOICE'; invoice: Invoice; checkoutMeta?: PosCheckoutMeta }
  | { kind: 'TOKEN'; booking: Booking }
  | { kind: 'DAY_CLOSE'; report: DailyReportSnapshot };

export const PosTerminal: React.FC = () => {
  const {
    stations,
    games,
    products,
    bookings,
    invoices,
    cashMovements,
    businessDays,
    customers,
    publicSettings,
    adminSettings,
    staffProfile,
    nowMs,
  } = useApp();

  const todayDate = getTodayDateStr();
  const [posStep, setPosStep] = useState<'ORDER' | 'CASHBACK'>('ORDER');
  const [selectedStationId, setSelectedStationId] = useState(stations[0]?.id || 'station_01');

  // Daily Start / End Date Shift states
  const [openingCashInput, setOpeningCashInput] = useState(
    String(adminSettings.openingCashDefault || 2000)
  );
  const [showEndDayPanel, setShowEndDayPanel] = useState(false);
  const [endDayActualCash, setEndDayActualCash] = useState('');

  // Single unified customer entry
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');

  // Game selection for AVAILABLE stations (auto-included in Combined Bill)
  const [selectedGameId, setSelectedGameId] = useState(games[0]?.id || '');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [isUnlimited, setIsUnlimited] = useState(false);
  const [includeNewGameInBill, setIncludeNewGameInBill] = useState(true);

  // Food & Drinks cart
  const [foodCategoryFilter, setFoodCategoryFilter] = useState<'ALL' | 'DRINKS' | 'SNACKS'>('ALL');
  const [cart, setCart] = useState<{ product: Product; quantity: number }[]>([]);

  // Billing & Cashback
  const [includeActiveStationBill, setIncludeActiveStationBill] = useState(true);
  const [keepStationRunningOnFoodCheckout, setKeepStationRunningOnFoodCheckout] = useState(true);
  const [discountAmount, setDiscountAmount] = useState(0);
  const [amountReceived, setAmountReceived] = useState<string>('');

  const [busy, setBusy] = useState(false);
  const [posMessage, setPosMessage] = useState('');
  const [posError, setPosError] = useState('');
  const [showMoveStationPicker, setShowMoveStationPicker] = useState(false);
  const [showCancelRefundPanel, setShowCancelRefundPanel] = useState(false);
  const [customKeepChargeInput, setCustomKeepChargeInput] = useState('');

  // Direct auto-print payload (renders off-screen .print-root & prints with NO preview popup)
  const [autoPrintPayload, setAutoPrintPayload] = useState<AutoPrintPayload | null>(null);

  const phoneInputRef = useRef<HTMLInputElement>(null);
  const cashInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (posStep === 'CASHBACK') {
      const id = window.setTimeout(() => {
        cashInputRef.current?.focus();
      }, 40);
      return () => window.clearTimeout(id);
    }
  }, [posStep]);

  useEffect(() => {
    if (!autoPrintPayload) return;
    const printTimer = window.setTimeout(() => {
      window.print();
    }, 60);
    const handleAfterPrint = () => {
      setAutoPrintPayload(null);
    };
    window.addEventListener('afterprint', handleAfterPrint);
    const fallbackClear = window.setTimeout(() => {
      setAutoPrintPayload(null);
    }, 4000);
    return () => {
      window.clearTimeout(printTimer);
      window.clearTimeout(fallbackClear);
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, [autoPrintPayload]);

  const selectedStation = useMemo(
    () => stations.find((s) => s.id === selectedStationId) || stations[0],
    [stations, selectedStationId]
  );

  const activeBooking = useMemo(
    () => bookings.find((b) => b.id === selectedStation?.currentBookingId),
    [bookings, selectedStation]
  );

  const availableGames = useMemo(() => games.filter((g) => g.isAvailable), [games]);
  const activeProducts = useMemo(
    () =>
      products.filter(
        (p) =>
          p.isAvailable &&
          (foodCategoryFilter === 'ALL' || p.category === foodCategoryFilter)
      ),
    [products, foodCategoryFilter]
  );

  const stationTimer = selectedStation ? getStationTimerState(selectedStation, nowMs) : null;
  const stationIsTimeExpired = Boolean(
    selectedStation &&
      selectedStation.status === 'RUNNING' &&
      !selectedStation.isUnlimited &&
      stationTimer?.isTimeCompleted
  );
  const stationIsOccupied = Boolean(
    !stationIsTimeExpired &&
      (selectedStation?.status === 'RUNNING' ||
        selectedStation?.status === 'PAUSED' ||
        selectedStation?.status === 'COMPLETED')
  );

  const currentStationBill = useMemo(() => {
    if (!selectedStation || !stationIsOccupied || !stationTimer) return 0;
    if (activeBooking && selectedStation.status === 'COMPLETED' && activeBooking.gamingCharge > 0) {
      return activeBooking.gamingCharge;
    }
    return calculateBillableGamingCharge(
      stationTimer.elapsedActiveMs,
      selectedStation.bookedDurationMinutes,
      selectedStation.isUnlimited,
      publicSettings.halfHourRate,
      publicSettings.hourlyRate,
      adminSettings.billingRoundingPolicy
    );
  }, [
    selectedStation,
    stationIsOccupied,
    stationTimer,
    activeBooking,
    publicSettings,
    adminSettings,
  ]);

  const stationIsFree = selectedStation?.status === 'AVAILABLE' || stationIsTimeExpired;
  const stationLockedForNewCustomer =
    stationIsOccupied ||
    selectedStation?.status === 'MAINTENANCE' ||
    selectedStation?.status === 'RESERVED';

  const selectedGameObj =
    availableGames.find((g) => g.id === (selectedGameId || availableGames[0]?.id)) ||
    availableGames[0];

  const previewNewGamePrice = useMemo(
    () =>
      calculateBookedGamingCharge(
        durationMinutes,
        isUnlimited,
        publicSettings.halfHourRate,
        publicSettings.hourlyRate
      ),
    [durationMinutes, isUnlimited, publicSettings.halfHourRate, publicSettings.hourlyRate]
  );

  // Auto-staged Game session whenever selected station is FREE (or expired) and Game isn't explicitly removed
  const activeAutoGame: StagedGameOrder | null = useMemo(() => {
    if (!selectedStation || !stationIsFree) return null;
    if (!includeNewGameInBill || isUnlimited || !selectedGameObj) return null;
    return {
      stationId: selectedStation.id,
      stationName: selectedStation.name,
      game: selectedGameObj,
      durationMinutes,
      isUnlimited: false,
      price: previewNewGamePrice,
    };
  }, [
    selectedStation,
    includeNewGameInBill,
    isUnlimited,
    selectedGameObj,
    durationMinutes,
    previewNewGamePrice,
  ]);

  const todayBusinessDay = useMemo(
    () => businessDays.find((d) => d.businessDate === todayDate),
    [businessDays, todayDate]
  );

  const todayLiveSnapshot = useMemo(
    () =>
      buildDailyReportSnapshot({
        businessDate: todayDate,
        businessDay: todayBusinessDay,
        bookings,
        invoices,
        cashMovements,
        products,
        stations,
        actualClosingCash: Math.max(0, Number(endDayActualCash) || 0),
      }),
    [
      todayDate,
      todayBusinessDay,
      bookings,
      invoices,
      cashMovements,
      products,
      stations,
      endDayActualCash,
    ]
  );

  const activeMasterInvoice = useMemo(() => {
    if (!stationIsOccupied || !activeBooking) return undefined;
    return invoices.find(
      (inv) => inv.bookingId === activeBooking.id && inv.paymentStatus !== 'REFUNDED'
    );
  }, [stationIsOccupied, activeBooking, invoices]);

  const alreadyPaidGamingAmount = stationIsOccupied
    ? activeBooking?.prepaidGamingAmount || 0
    : 0;
  const remainingGamingDue = stationIsOccupied
    ? Math.max(0, currentStationBill - alreadyPaidGamingAmount)
    : 0;
  const isGameAlreadyPaidFirst = Boolean(
    stationIsOccupied && alreadyPaidGamingAmount > 0 && remainingGamingDue === 0
  );
  const shouldKeepActiveStationRunning = Boolean(
    stationIsOccupied &&
      includeActiveStationBill &&
      selectedStation?.status !== 'COMPLETED' &&
      (alreadyPaidGamingAmount > 0 || cart.length > 0) &&
      keepStationRunningOnFoodCheckout
  );

  const gamingChargeForCheckout =
    stationIsOccupied && includeActiveStationBill
      ? remainingGamingDue
      : activeAutoGame
      ? activeAutoGame.price
      : 0;

  const foodSubtotal = cart.reduce((sum, i) => sum + i.product.price * i.quantity, 0);
  const subtotal = gamingChargeForCheckout + foodSubtotal;
  const maxAllowedDiscount =
    staffProfile?.role === 'CASHIER'
      ? Math.round((subtotal * adminSettings.maxCashierDiscountPercent) / 100)
      : subtotal;
  const effectiveDiscount = Math.min(maxAllowedDiscount, Math.max(0, discountAmount));
  const grandTotal = Math.max(0, subtotal - effectiveDiscount);
  const depositCredit =
    stationIsOccupied && includeActiveStationBill ? activeBooking?.depositAmount || 0 : 0;
  const netPayable = Math.max(0, grandTotal - depositCredit);

  const hasSelectedCash = amountReceived.trim() !== '';
  const selectedCashAmount = hasSelectedCash ? Math.max(0, Number(amountReceived) || 0) : 0;
  const effectiveCashForBill = hasSelectedCash ? selectedCashAmount : netPayable;
  const cashbackReturn = hasSelectedCash ? Math.max(0, selectedCashAmount - netPayable) : 0;
  const shortCashAmount = hasSelectedCash ? Math.max(0, netPayable - selectedCashAmount) : 0;

  const isCustomerLockedToFullStation = Boolean(
    stationIsOccupied && includeActiveStationBill && activeBooking
  );

  const resolvedCustomerName = isCustomerLockedToFullStation
    ? activeBooking?.customerName || 'Active Player'
    : customerName.trim() || 'Walk-in Customer';
  const resolvedCustomerPhone = isCustomerLockedToFullStation
    ? activeBooking?.customerPhone || 'Walk-in'
    : customerPhone.trim() || 'Walk-in';

  const freeTargetStations = useMemo(
    () =>
      stations.filter((st) => {
        if (!selectedStation || st.id === selectedStation.id) return false;
        if (st.status === 'AVAILABLE') return true;
        if (st.status === 'RUNNING' && !st.isUnlimited) {
          return getStationTimerState(st, nowMs).isTimeCompleted;
        }
        return false;
      }),
    [stations, selectedStation, nowMs]
  );

  const earlyCancelSettlement = useMemo(() => {
    if (!selectedStation || !stationIsOccupied || !stationTimer) return null;
    return calculateEarlyCancelSettlement({
      elapsedActiveMs: stationTimer.elapsedActiveMs,
      bookedDurationMinutes: selectedStation.bookedDurationMinutes,
      isUnlimited: selectedStation.isUnlimited,
      paidGamingAmount: alreadyPaidGamingAmount,
      halfHourRate: publicSettings.halfHourRate,
      hourlyRate: publicSettings.hourlyRate,
    });
  }, [
    selectedStation,
    stationIsOccupied,
    stationTimer,
    alreadyPaidGamingAmount,
    publicSettings.halfHourRate,
    publicSettings.hourlyRate,
  ]);

  const handleSelectStation = (stId: string) => {
    setSelectedStationId(stId);
    setIncludeActiveStationBill(true);
    setKeepStationRunningOnFoodCheckout(true);
    setIncludeNewGameInBill(true);
    setShowMoveStationPicker(false);
    setShowCancelRefundPanel(false);
    setCustomKeepChargeInput('');
    setPosError('');
  };

  const handleMoveSelectedStation = async (targetStationId: string, targetName: string) => {
    if (!selectedStation) return;
    setPosError('');
    setPosMessage('');
    setBusy(true);
    try {
      const fromName = selectedStation.name;
      await moveActiveStation(selectedStation.id, targetStationId);
      setSelectedStationId(targetStationId);
      setShowMoveStationPicker(false);
      setShowCancelRefundPanel(false);
      setCustomKeepChargeInput('');
      setPosMessage(`Moved active session from ${fromName} to ${targetName}.`);
    } catch (err) {
      setPosError(err instanceof Error ? err.message : 'Could not change station.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCancelRefund = async () => {
    if (!selectedStation || !earlyCancelSettlement) return;
    setPosError('');
    setPosMessage('');
    setBusy(true);
    try {
      const hasCustom = customKeepChargeInput.trim() !== '';
      const result = await cancelStationWithProRataRefund({
        stationId: selectedStation.id,
        customKeptGamingCharge: hasCustom
          ? Math.max(0, Math.round(Number(customKeepChargeInput) || 0))
          : undefined,
        reason: 'Early exit from POS',
      });
      setShowCancelRefundPanel(false);
      setShowMoveStationPicker(false);
      setCustomKeepChargeInput('');
      setPosMessage(
        `${selectedStation.name} cancelled after ${result.playedMinutes}m (${result.remainingMinutes}m left). Kept: ${formatBDT(
          result.keptGamingCharge
        )} | Refunded: ${formatBDT(result.refundAmount)}.`
      );
    } catch (err) {
      setPosError(err instanceof Error ? err.message : 'Could not cancel station.');
    } finally {
      setBusy(false);
    }
  };

  const handleStartTodayPos = async () => {
    if (!staffProfile) return;
    setPosError('');
    setPosMessage('');
    setBusy(true);
    try {
      const openAmt = Math.max(0, Number(openingCashInput) || 0);
      await openBusinessDay(todayDate, openAmt, staffProfile.email, staffProfile.role);
      setPosMessage(`Daily POS started for ${todayDate} (Opening Cash: ${formatBDT(openAmt)}).`);
    } catch (err) {
      setPosError(err instanceof Error ? err.message : 'Could not start daily POS.');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenEndDayPanel = () => {
    setEndDayActualCash(String(todayLiveSnapshot.expectedClosingCash));
    setShowEndDayPanel((prev) => !prev);
  };

  const handleConfirmEndTodayPos = async () => {
    if (!staffProfile) return;
    setPosError('');
    setPosMessage('');
    setBusy(true);
    try {
      const actualCash = Math.max(0, Number(endDayActualCash) || 0);
      const snap = buildDailyReportSnapshot({
        businessDate: todayDate,
        businessDay: todayBusinessDay,
        bookings,
        invoices,
        cashMovements,
        products,
        stations,
        actualClosingCash: actualCash,
      });
      await closeBusinessDay(snap, staffProfile.email, staffProfile.role);
      setShowEndDayPanel(false);
      setPosMessage(
        `End Date complete for ${todayDate}! Net Sales: ${formatBDT(snap.netSales)} | Closing Cash: ${formatBDT(actualCash)}.`
      );
      setAutoPrintPayload({ kind: 'DAY_CLOSE', report: snap });
    } catch (err) {
      setPosError(err instanceof Error ? err.message : 'Could not close daily POS.');
    } finally {
      setBusy(false);
    }
  };

  const handleSelectCashAmount = (amount: number) => {
    setAmountReceived(String(amount));
    setPosError('');
    cashInputRef.current?.focus();
  };

  const handleAddExtraCash = (delta: number) => {
    const base = hasSelectedCash ? selectedCashAmount : 0;
    setAmountReceived(String(base + delta));
    setPosError('');
    cashInputRef.current?.focus();
  };

  const addToCart = (product: Product) => {
    if (product.stockQuantity <= 0) {
      setPosError(`${product.name} is out of stock.`);
      return;
    }
    setPosError('');
    setCart((prev) => {
      const existing = prev.find((i) => i.product.id === product.id);
      if (existing) {
        if (existing.quantity + 1 > product.stockQuantity) {
          setPosError(`Only ${product.stockQuantity} units available for ${product.name}.`);
          return prev;
        }
        return prev.map((i) =>
          i.product.id === product.id ? { ...i, quantity: i.quantity + 1 } : i
        );
      }
      return [...prev, { product, quantity: 1 }];
    });
  };

  const updateCartQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.product.id !== productId) return item;
          const next = item.quantity + delta;
          if (next <= 0) return null;
          if (next > item.product.stockQuantity) {
            setPosError(`Max stock reached (${item.product.stockQuantity}).`);
            return item;
          }
          return { ...item, quantity: next };
        })
        .filter((x): x is { product: Product; quantity: number } => x !== null)
    );
  };

  const goToCashbackScreen = () => {
    setPosError('');
    setPosStep('CASHBACK');
  };

  const handleCustomerSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    goToCashbackScreen();
  };

  const handleConfirmAndAutoPrint = async () => {
    if (!staffProfile) return;
    setPosError('');
    setPosMessage('');

    if (subtotal === 0) {
      setPosError('Add Game or Food items to bill first.');
      return;
    }

    if (shortCashAmount > 0) {
      setPosError(
        `Cash received is short by ${formatBDT(shortCashAmount)}. Select ৳100 / ৳200 / ৳500 / ৳1000 or Exact.`
      );
      return;
    }

    const checkoutStation =
      stationIsOccupied && includeActiveStationBill
        ? selectedStation
        : activeAutoGame
        ? stations.find((s) => s.id === activeAutoGame.stationId)
        : undefined;

    const checkoutBooking =
      stationIsOccupied && includeActiveStationBill ? activeBooking : undefined;

    const startGameSessionPayload =
      !stationIsOccupied && activeAutoGame
        ? {
            gameId: activeAutoGame.game.id,
            durationMinutes: activeAutoGame.durationMinutes,
            isUnlimited: false,
          }
        : undefined;

    setBusy(true);
    try {
      const { invoice, checkoutMeta } = await processPosCheckout({
        customerName: resolvedCustomerName,
        customerPhone: resolvedCustomerPhone,
        station: checkoutStation,
        booking: checkoutBooking,
        keepActiveStationRunning: shouldKeepActiveStationRunning,
        startGameSession: startGameSessionPayload,
        gamingCharge: gamingChargeForCheckout,
        cartItems: cart,
        discountAmount: effectiveDiscount,
        amountReceived: effectiveCashForBill,
        mobileAmount: 0,
        paymentMethod: 'CASH',
        staffEmail: staffProfile.email,
        actorRole: staffProfile.role,
      });
      setCart([]);
      setDiscountAmount(0);
      setAmountReceived('');
      setCustomerName('');
      setCustomerPhone('');
      setIncludeNewGameInBill(true);
      setPosStep('ORDER');
      setPosMessage(
        checkoutMeta.isMergedSessionBill
          ? `Added to ${invoice.invoiceNumber} (Session Total: ${formatBDT(
              invoice.grandTotal
            )}) · Cashback: ${formatBDT(cashbackReturn)}`
          : `Bill ${invoice.invoiceNumber} Printed! Cashback Returned: ${formatBDT(
              cashbackReturn
            )}`
      );
      setAutoPrintPayload({ kind: 'INVOICE', invoice, checkoutMeta });
      if (startGameSessionPayload && checkoutStation) {
        const nextFree = stations.find((s) => {
          if (s.id === checkoutStation.id) return false;
          if (s.status === 'AVAILABLE') return true;
          if (s.status === 'RUNNING' && !s.isUnlimited) {
            return getStationTimerState(s, nowMs).isTimeCompleted;
          }
          return false;
        });
        if (nextFree) setSelectedStationId(nextFree.id);
      }
    } catch (err) {
      setPosError(err instanceof Error ? err.message : 'Checkout failed.');
    } finally {
      setBusy(false);
    }
  };

  const receiptSizeClass =
    adminSettings.defaultPaperSize === '58mm'
      ? 'print-58mm max-w-[54mm]'
      : adminSettings.defaultPaperSize === '80mm'
      ? 'print-80mm max-w-[72mm]'
      : 'print-a4 max-w-[190mm]';

  const totalCombinedCount =
    cart.reduce((s, c) => s + c.quantity, 0) + (gamingChargeForCheckout > 0 ? 1 : 0);

  return (
    <div className="space-y-4">
      {/* Header + 2-Step Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900">
            Unified Game + Food POS
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Pay First supported: mid-game food orders remember paid game bills automatically.
          </p>
        </div>

        <div className="inline-flex theme-surface border theme-border rounded-lg p-1 shadow-sm">
          <button
            type="button"
            onClick={() => setPosStep('ORDER')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap ${
              posStep === 'ORDER'
                ? 'theme-accent-bg'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            1. Order (Game + Food)
          </button>
          <button
            type="button"
            onClick={goToCashbackScreen}
            className={`px-3.5 py-1.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap flex items-center gap-1.5 ${
              posStep === 'CASHBACK'
                ? 'theme-accent-bg'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            2. Cashback &amp; Auto Print
            <span className="font-mono px-1.5 py-0.5 rounded bg-slate-900/10 text-[11px]">
              {formatBDT(netPayable)}
            </span>
          </button>
        </div>
      </div>

      {/* Daily POS Start / End Date Control Bar */}
      <div className="theme-surface border theme-border rounded-xl p-3.5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span className="font-mono font-bold px-2 py-1 rounded bg-slate-100 text-slate-800">
              {todayDate}
            </span>
            {!todayBusinessDay ? (
              <span className="font-bold text-amber-700">
                Daily Shift Not Started — Start today&apos;s POS register
              </span>
            ) : todayBusinessDay.status === 'OPEN' ? (
              <span className="flex items-center gap-1.5 font-semibold text-emerald-700">
                <CheckCircle2 className="w-4 h-4" />
                POS Day OPEN (Started {todayBusinessDay.openingTime}) · Today Cash:{' '}
                <span className="font-mono font-bold">
                  {formatBDT(todayLiveSnapshot.cashReceived)}
                </span>{' '}
                · Net:{' '}
                <span className="font-mono font-bold">
                  {formatBDT(todayLiveSnapshot.netSales)}
                </span>
              </span>
            ) : (
              <span className="flex items-center gap-1.5 font-semibold text-slate-700">
                <Lock className="w-4 h-4 text-slate-500" />
                POS Day ENDED ({todayBusinessDay.closingTime}) · Net Sales:{' '}
                <span className="font-mono font-bold text-slate-900">
                  {formatBDT(todayBusinessDay.reportSnapshot?.netSales || 0)}
                </span>
              </span>
            )}
          </div>

          {!todayBusinessDay && (
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                value={openingCashInput}
                onChange={(e) => setOpeningCashInput(e.target.value)}
                placeholder="Opening Cash"
                className="w-28 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-mono font-bold text-slate-900"
              />
              <button
                type="button"
                onClick={handleStartTodayPos}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold whitespace-nowrap"
              >
                <Unlock className="w-3.5 h-3.5" />
                Start Day POS
              </button>
            </div>
          )}

          {todayBusinessDay?.status === 'OPEN' && (
            <button
              type="button"
              onClick={handleOpenEndDayPanel}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold whitespace-nowrap"
            >
              <CalendarX className="w-3.5 h-3.5" />
              {showEndDayPanel ? 'Hide End Date' : 'End Date (Close Today)'}
            </button>
          )}

          {todayBusinessDay?.status === 'CLOSED' && (
            <button
              type="button"
              onClick={handleStartTodayPos}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold whitespace-nowrap"
            >
              <CalendarCheck className="w-3.5 h-3.5 text-emerald-600" />
              Re-open Today POS
            </button>
          )}
        </div>

        {showEndDayPanel && todayBusinessDay?.status === 'OPEN' && (
          <div className="border-t theme-border pt-3 grid grid-cols-1 md:grid-cols-12 gap-3 items-end bg-red-50/50 rounded-lg p-3">
            <div className="md:col-span-6 grid grid-cols-3 gap-2 text-xs tabular-nums">
              <div className="bg-white border border-slate-200 rounded-lg p-2">
                <div className="text-[10px] text-slate-500">Game + Food</div>
                <div className="font-mono font-bold text-slate-900">
                  {formatBDT(todayLiveSnapshot.totalGamingRevenue)} +{' '}
                  {formatBDT(
                    todayLiveSnapshot.drinksRevenue + todayLiveSnapshot.snacksRevenue
                  )}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-2">
                <div className="text-[10px] text-slate-500">Opening + Cash</div>
                <div className="font-mono font-bold text-emerald-700">
                  {formatBDT(todayLiveSnapshot.openingCash + todayLiveSnapshot.cashReceived)}
                </div>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-2">
                <div className="text-[10px] text-slate-500">Expected Drawer</div>
                <div className="font-mono font-bold text-blue-700">
                  {formatBDT(todayLiveSnapshot.expectedClosingCash)}
                </div>
              </div>
            </div>

            <div className="md:col-span-3">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Actual Cash in Drawer (৳)
              </label>
              <input
                type="number"
                min={0}
                value={endDayActualCash}
                onChange={(e) => setEndDayActualCash(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-mono font-bold text-slate-900"
              />
            </div>

            <div className="md:col-span-3 flex items-center gap-2">
              <button
                type="button"
                onClick={handleConfirmEndTodayPos}
                disabled={busy}
                className="flex-1 py-2 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-extrabold whitespace-nowrap"
              >
                End Date &amp; Print Summary
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Station Selector Strip */}
      <div className="flex flex-wrap items-center gap-1.5 theme-surface border theme-border rounded-lg p-1.5 shadow-sm">
        {stations.map((st) => {
          const stTimer = getStationTimerState(st, nowMs);
          const stExpired = st.status === 'RUNNING' && !st.isUnlimited && stTimer.isTimeCompleted;
          const isFull =
            !stExpired &&
            (st.status === 'RUNNING' || st.status === 'PAUSED' || st.status === 'COMPLETED');
          const statusLabel = isFull
            ? 'FULL'
            : st.status === 'AVAILABLE' || stExpired
            ? 'FREE'
            : st.status.slice(0, 4);
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => handleSelectStation(st.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                selectedStationId === st.id
                  ? 'theme-accent-bg'
                  : isFull
                  ? 'text-red-700 bg-red-50/60 hover:bg-red-100'
                  : st.status === 'MAINTENANCE'
                  ? 'text-amber-700 bg-amber-50 hover:bg-amber-100'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span>Stn 0{st.stationNumber}</span>
              <span className="text-[10px] font-bold opacity-85">({statusLabel})</span>
            </button>
          );
        })}
      </div>

      {posMessage && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5 text-xs font-medium text-emerald-800">
          {posMessage}
        </div>
      )}
      {posError && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-xs font-medium text-red-700">
          {posError}
        </div>
      )}

      {posStep === 'ORDER' ? (
        <div className="space-y-4">
          {/* SINGLE Unified Customer Entry (Locked when a Full Station is active) */}
          <form
            onSubmit={handleCustomerSubmit}
            className="theme-surface border theme-border rounded-xl p-4 shadow-sm space-y-2.5"
          >
            {isCustomerLockedToFullStation && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-xs text-red-800">
                <span className="flex items-center gap-1.5 font-semibold">
                  <Lock className="w-3.5 h-3.5" />
                  {selectedStation?.name} is FULL — New customer cannot be added here. Select a FREE station for a new player.
                </span>
                <button
                  type="button"
                  onClick={() => setIncludeActiveStationBill(false)}
                  className="px-2.5 py-1 rounded bg-white border border-red-300 text-red-700 font-bold hover:bg-red-100"
                >
                  Food-Only Walk-in
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-4">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-1">
                  <User className="w-3.5 h-3.5 theme-accent-text" />
                  Customer Name {isCustomerLockedToFullStation ? '(Locked)' : ''}
                </label>
                <input
                  type="text"
                  list="pos-customers-list"
                  disabled={isCustomerLockedToFullStation}
                  value={
                    isCustomerLockedToFullStation
                      ? activeBooking?.customerName || 'Active Player'
                      : customerName
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomerName(val);
                    const matched = customers.find(
                      (c) => c.name.toLowerCase() === val.toLowerCase()
                    );
                    if (matched) setCustomerPhone(matched.phone);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      phoneInputRef.current?.focus();
                    }
                  }}
                  placeholder="Walk-in Customer"
                  className="w-full px-3 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-600 disabled:cursor-not-allowed"
                />
                <datalist id="pos-customers-list">
                  {customers.map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
              </div>

              <div className="md:col-span-4">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-1">
                  <Phone className="w-3.5 h-3.5 theme-accent-text" />
                  Mobile Number {isCustomerLockedToFullStation ? '(Locked)' : ''}
                </label>
                <input
                  ref={phoneInputRef}
                  type="tel"
                  disabled={isCustomerLockedToFullStation}
                  value={
                    isCustomerLockedToFullStation
                      ? activeBooking?.customerPhone || 'Walk-in'
                      : customerPhone
                  }
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="01XXXXXXXXX (Enter = Submit)"
                  className="w-full px-3 py-2.5 rounded-lg bg-white border border-slate-300 text-sm font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 disabled:bg-slate-100 disabled:text-slate-600 disabled:cursor-not-allowed"
                />
              </div>

              <div className="md:col-span-4 flex items-center gap-2">
                <button
                  type="submit"
                  className="flex-1 py-2.5 px-4 rounded-lg theme-accent-bg text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all active:scale-[0.99]"
                >
                  <span>Submit &rarr; Cashback ({formatBDT(netPayable)})</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                {!isCustomerLockedToFullStation && (customerName || customerPhone) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomerName('');
                      setCustomerPhone('');
                    }}
                    className="py-2.5 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-600"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </form>

          {/* Main 12-Col Layout: Left (Game + Food Pickers) | Right (Combined Single Bill) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* LEFT 7 COLS: Game Selection + Food Selection */}
            <div className="xl:col-span-7 space-y-5">
              {/* Game & Station Card */}
              <div className="theme-surface border theme-border rounded-xl p-4 space-y-3.5 shadow-sm">
                <div className="flex items-center justify-between border-b theme-border pb-2.5">
                  <div className="flex items-center gap-2 text-slate-900 font-semibold text-sm">
                    <Gamepad2 className="w-4 h-4 theme-accent-text" />
                    Game Station ({selectedStation?.name})
                  </div>
                  <span
                    className={`text-xs font-mono font-bold ${
                      stationIsOccupied
                        ? 'text-red-600'
                        : !stationIsFree
                        ? 'text-amber-700'
                        : 'theme-accent-text'
                    }`}
                  >
                    {stationIsOccupied
                      ? `FULL (${selectedStation?.status}) — Active Session`
                      : selectedStation?.status === 'MAINTENANCE'
                      ? 'MAINTENANCE — Locked'
                      : selectedStation?.status === 'RESERVED'
                      ? 'RESERVED — Locked'
                      : 'FREE — Auto Added to Bill'}
                  </span>
                </div>

                {stationIsOccupied && selectedStation && stationTimer ? (
                  <div className="space-y-3">
                    <div
                      className={`rounded-xl p-3.5 border flex flex-wrap items-center justify-between gap-3 ${
                        stationTimer.isTimeCompleted
                          ? 'bg-red-50 border-red-400'
                          : 'theme-surface-alt theme-border'
                      }`}
                    >
                      <div>
                        <div className="text-sm font-bold text-slate-900">
                          {activeBooking?.customerName || 'Active Player'} ·{' '}
                          <span className="theme-accent-text">
                            {selectedStation.selectedGameName}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 font-mono mt-0.5">
                          {selectedStation.isUnlimited ? 'Elapsed' : 'Remaining'}:{' '}
                          <span className="font-bold text-slate-900">
                            {selectedStation.isUnlimited
                              ? formatCountdownMs(stationTimer.elapsedActiveMs)
                              : formatCountdownMs(stationTimer.remainingMs)}
                          </span>
                        </div>
                      </div>
                      <div className="text-right">
                        {isGameAlreadyPaidFirst ? (
                          <>
                            <div className="text-[11px] font-bold text-emerald-700">
                              PAY FIRST: {formatBDT(alreadyPaidGamingAmount)} PAID
                            </div>
                            <div className="font-mono text-xl font-extrabold text-emerald-700 tabular-nums">
                              ৳0 Due
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="text-[11px] text-slate-500">
                              {alreadyPaidGamingAmount > 0
                                ? `Paid ${formatBDT(alreadyPaidGamingAmount)} · Extended Time Due`
                                : 'Gaming Charge Due'}
                            </div>
                            <div className="font-mono text-xl font-bold theme-accent-text tabular-nums">
                              {formatBDT(remainingGamingDue)}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {selectedStation.status === 'RUNNING' && (
                        <button
                          type="button"
                          onClick={() =>
                            staffProfile &&
                            pauseStationSession(
                              selectedStation,
                              staffProfile.email,
                              staffProfile.role
                            )
                          }
                          className="flex items-center gap-1.5 py-1.5 px-3 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 text-xs font-semibold hover:bg-amber-100"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          Pause
                        </button>
                      )}
                      {selectedStation.status === 'PAUSED' && (
                        <button
                          type="button"
                          onClick={() =>
                            staffProfile &&
                            resumeStationSession(
                              selectedStation,
                              staffProfile.email,
                              staffProfile.role
                            )
                          }
                          className="flex items-center gap-1.5 py-1.5 px-3 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Resume
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          staffProfile &&
                          extendStationSession(
                            selectedStation,
                            activeBooking,
                            30,
                            publicSettings,
                            staffProfile.email,
                            staffProfile.role
                          )
                        }
                        className="py-1.5 px-3 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50"
                      >
                        +30m
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          staffProfile &&
                          extendStationSession(
                            selectedStation,
                            activeBooking,
                            60,
                            publicSettings,
                            staffProfile.email,
                            staffProfile.role
                          )
                        }
                        className="py-1.5 px-3 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50"
                      >
                        +1h
                      </button>
                      {selectedStation.status !== 'COMPLETED' && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowMoveStationPicker((prev) => !prev);
                            setShowCancelRefundPanel(false);
                          }}
                          className={`flex items-center gap-1.5 py-1.5 px-3 rounded-lg border text-xs font-semibold transition-colors ${
                            showMoveStationPicker
                              ? 'border-blue-600 bg-blue-50 text-blue-700'
                              : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <ArrowLeftRight className="w-3.5 h-3.5" />
                          Change Station
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setShowCancelRefundPanel((prev) => !prev);
                          setShowMoveStationPicker(false);
                          setCustomKeepChargeInput('');
                        }}
                        className={`flex items-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold transition-colors ${
                          showCancelRefundPanel
                            ? 'bg-red-700 text-white'
                            : 'bg-red-600 hover:bg-red-500 text-white'
                        }`}
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Cancel &amp; Refund
                      </button>
                      {selectedStation.status !== 'COMPLETED' && alreadyPaidGamingAmount === 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            staffProfile &&
                            stopStationForCheckout(
                              selectedStation,
                              publicSettings,
                              adminSettings,
                              staffProfile.email,
                              staffProfile.role
                            )
                          }
                          className="flex items-center gap-1.5 py-1.5 px-3 rounded-lg border border-red-300 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold"
                        >
                          <Square className="w-3.5 h-3.5" />
                          Stop
                        </button>
                      )}
                      {activeBooking && (
                        <button
                          type="button"
                          onClick={() =>
                            setAutoPrintPayload({ kind: 'TOKEN', booking: activeBooking })
                          }
                          className="ml-auto flex items-center gap-1.5 py-1.5 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Auto Print Token
                        </button>
                      )}
                    </div>

                    {showMoveStationPicker && (
                      <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-blue-900">
                            Move {selectedStation.name} session to a FREE station:
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowMoveStationPicker(false)}
                            className="text-blue-700 hover:underline font-semibold"
                          >
                            Close
                          </button>
                        </div>
                        {freeTargetStations.length === 0 ? (
                          <p className="text-xs text-slate-600">
                            No free station available right now.
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {freeTargetStations.map((target) => (
                              <button
                                key={target.id}
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleMoveSelectedStation(target.id, target.name)
                                }
                                className="px-3 py-1.5 rounded-lg bg-white border border-blue-300 hover:bg-blue-600 hover:text-white text-blue-900 text-xs font-bold transition-colors disabled:opacity-50"
                              >
                                Move &rarr; Stn 0{target.stationNumber}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {showCancelRefundPanel && earlyCancelSettlement && (() => {
                      const hasCustomKept = customKeepChargeInput.trim() !== '';
                      const maxKeptLimit =
                        alreadyPaidGamingAmount > 0
                          ? alreadyPaidGamingAmount
                          : earlyCancelSettlement.usedGamingCharge;
                      const previewKept = hasCustomKept
                        ? Math.min(
                            maxKeptLimit,
                            Math.max(0, Math.round(Number(customKeepChargeInput) || 0))
                          )
                        : earlyCancelSettlement.usedGamingCharge;
                      const previewRefund =
                        alreadyPaidGamingAmount > 0
                          ? Math.max(0, alreadyPaidGamingAmount - previewKept)
                          : 0;

                      return (
                        <div className="rounded-xl border border-red-200 bg-red-50/70 p-3.5 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-bold text-red-900">
                              Early Cancel &amp; Pro-Rata Settlement ({selectedStation.name})
                            </span>
                            <span className="font-mono text-slate-700">
                              Played: <strong>{earlyCancelSettlement.playedMinutes}m</strong> · Left:{' '}
                              <strong>{earlyCancelSettlement.remainingMinutes}m</strong> · Paid:{' '}
                              <strong>{formatBDT(alreadyPaidGamingAmount)}</strong>
                            </span>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                            <div className="sm:col-span-6">
                              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                Keep Gaming Charge (৳) — Auto: {formatBDT(earlyCancelSettlement.usedGamingCharge)}
                              </label>
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="number"
                                  min={0}
                                  max={maxKeptLimit}
                                  value={customKeepChargeInput}
                                  onChange={(e) => setCustomKeepChargeInput(e.target.value)}
                                  placeholder={String(earlyCancelSettlement.usedGamingCharge)}
                                  className="w-full px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-sm font-mono font-bold text-slate-900"
                                />
                                {maxKeptLimit >= 10 && (
                                  <button
                                    type="button"
                                    onClick={() => setCustomKeepChargeInput('10')}
                                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-mono font-bold text-slate-700 shrink-0"
                                  >
                                    ৳10
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setCustomKeepChargeInput('0')}
                                  className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-mono font-bold text-slate-700 shrink-0"
                                >
                                  ৳0
                                </button>
                              </div>
                            </div>

                            <div className="sm:col-span-3 bg-white border border-emerald-200 rounded-lg px-3 py-1.5">
                              <div className="text-[10px] font-bold text-slate-500 uppercase">
                                Refund to Return
                              </div>
                              <div className="font-mono text-base font-extrabold text-emerald-700 tabular-nums">
                                {formatBDT(previewRefund)}
                              </div>
                            </div>

                            <div className="sm:col-span-3 flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={handleConfirmCancelRefund}
                                className="flex-1 py-2 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50"
                              >
                                Confirm Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => setShowCancelRefundPanel(false)}
                                className="py-2 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
                              >
                                Back
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : !stationIsFree ? (
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center gap-2 font-semibold">
                    <Lock className="w-4 h-4 shrink-0" />
                    <span>
                      {selectedStation?.name} is currently {selectedStation?.status}. No new customer can be added to this station.
                    </span>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Select Game (Auto Added)
                        </label>
                        <select
                          value={selectedGameId || availableGames[0]?.id || ''}
                          onChange={(e) => {
                            setSelectedGameId(e.target.value);
                            setIncludeNewGameInBill(true);
                          }}
                          className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-blue-600"
                        >
                          {availableGames.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name} ({g.platform})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Play Time (+{CRASH_BUFFER_MINUTES}m Crash Buffer Auto Added)
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {DURATION_PRESETS.slice(0, 5).map((p) => {
                            const isSelected = durationMinutes === p.minutes;
                            return (
                              <button
                                key={p.label}
                                type="button"
                                onClick={() => {
                                  setIsUnlimited(false);
                                  setDurationMinutes(p.minutes);
                                  setIncludeNewGameInBill(true);
                                }}
                                className={`px-2.5 py-2 rounded-lg border text-xs font-bold transition-colors ${
                                  isSelected
                                    ? 'theme-accent-bg border-transparent'
                                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                                }`}
                              >
                                {p.shortLabel} +{CRASH_BUFFER_MINUTES}m
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="w-full text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                        {includeNewGameInBill
                          ? `Pay First (${formatBDT(previewNewGamePrice)}) · Timer: ${durationMinutes + CRASH_BUFFER_MINUTES}m (${durationMinutes}m + ${CRASH_BUFFER_MINUTES}m crash buffer)`
                          : 'Game removed (Food-Only walk-in mode) — tap any play time above to re-add.'}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Food & Drinks 1-Tap Grid */}
              <div className="theme-surface border theme-border rounded-xl p-4 space-y-3 shadow-sm">
                <div className="flex items-center justify-between border-b theme-border pb-2.5">
                  <div className="flex items-center gap-2 text-slate-900 font-semibold text-sm">
                    <ShoppingBag className="w-4 h-4 theme-accent-text" />
                    Food & Drinks (Tap to Add to Same Bill)
                  </div>
                  <div className="inline-flex theme-surface-alt rounded-md p-0.5 border theme-border">
                    {(['ALL', 'DRINKS', 'SNACKS'] as const).map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setFoodCategoryFilter(cat)}
                        className={`px-2.5 py-1 text-[11px] font-semibold rounded whitespace-nowrap ${
                          foodCategoryFilter === cat
                            ? 'theme-accent-bg'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-[340px] overflow-y-auto pr-1">
                  {activeProducts.map((prod) => {
                    const inCartQty = cart.find((c) => c.product.id === prod.id)?.quantity || 0;
                    return (
                      <button
                        key={prod.id}
                        type="button"
                        onClick={() => addToCart(prod)}
                        disabled={prod.stockQuantity <= 0}
                        className={`text-left p-3 rounded-xl border transition-all active:scale-[0.98] disabled:opacity-40 ${
                          inCartQty > 0
                            ? 'bg-blue-50/70 border-blue-400 shadow-sm'
                            : 'theme-surface-alt theme-border hover:border-slate-400'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-bold text-sm text-slate-900 leading-snug">
                            {prod.name}
                          </div>
                          {inCartQty > 0 && (
                            <span className="px-2 py-0.5 rounded-md theme-accent-bg text-[11px] font-bold font-mono shrink-0">
                              x{inCartQty}
                            </span>
                          )}
                        </div>
                        <div className="mt-2 flex items-center justify-between">
                          <span className="font-mono text-sm font-bold theme-accent-text tabular-nums">
                            {formatBDT(prod.price)}
                          </span>
                          <span className="text-[11px] text-slate-500 tabular-nums">
                            Stock: {prod.stockQuantity}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* RIGHT 5 COLS: ONE COMBINED BILL (GAME + FOOD TOGETHER) */}
            <div className="xl:col-span-5 theme-surface border theme-border rounded-xl p-5 flex flex-col justify-between gap-4 shadow-sm">
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b theme-border pb-3">
                  <div>
                    <div className="text-sm font-bold text-slate-900">
                      Combined Bill (Game + Food)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {resolvedCustomerName} · {resolvedCustomerPhone}
                    </div>
                  </div>
                  <span className="text-xs font-mono font-bold px-2 py-1 rounded bg-slate-100 text-slate-800">
                    {totalCombinedCount} Items
                  </span>
                </div>

                {/* Combined Line Items */}
                <div className="space-y-2 max-h-[360px] overflow-y-auto">
                  {stationIsOccupied && (
                    <div className="space-y-2">
                      {activeMasterInvoice && includeActiveStationBill && (
                        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-300 space-y-1.5 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-emerald-800">
                              Same Session Bill ({activeMasterInvoice.invoiceNumber}) — ALREADY PAID
                            </span>
                            <span className="font-mono font-extrabold text-emerald-700">
                              {formatBDT(activeMasterInvoice.grandTotal)}
                            </span>
                          </div>
                          <div className="text-[11px] text-emerald-900/90 space-y-0.5">
                            {activeMasterInvoice.items.map((prevItem, idx) => (
                              <div key={idx} className="flex justify-between font-mono">
                                <span className="truncate">
                                  Paid: {prevItem.name} x{prevItem.qty}
                                </span>
                                <span>{formatBDT(prevItem.total)}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <label
                        className={`flex items-center justify-between gap-2 p-3 rounded-lg border text-xs cursor-pointer ${
                          isGameAlreadyPaidFirst
                            ? 'bg-emerald-50/70 border-emerald-300'
                            : 'bg-blue-50/70 border-blue-200'
                        }`}
                      >
                        <span className="text-slate-900 font-semibold">
                          <input
                            type="checkbox"
                            checked={includeActiveStationBill}
                            onChange={(e) => setIncludeActiveStationBill(e.target.checked)}
                            className="mr-2 accent-blue-600"
                          />
                          {selectedStation?.name} — {selectedStation?.selectedGameName}
                          {isGameAlreadyPaidFirst && (
                            <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">
                              PAID ({formatBDT(alreadyPaidGamingAmount)})
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-sm font-bold theme-accent-text tabular-nums">
                          {remainingGamingDue > 0 ? `+${formatBDT(remainingGamingDue)}` : '৳0 Due'}
                        </span>
                      </label>

                      {includeActiveStationBill &&
                        (alreadyPaidGamingAmount > 0 || cart.length > 0) &&
                        selectedStation?.status !== 'COMPLETED' && (
                          <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-50/60 border border-emerald-200 text-[11px] font-semibold text-emerald-800 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={keepStationRunningOnFoodCheckout}
                              onChange={(e) =>
                                setKeepStationRunningOnFoodCheckout(e.target.checked)
                              }
                              className="accent-emerald-600"
                            />
                            Add to Same Bill &amp; Keep {selectedStation?.name} Running
                          </label>
                        )}
                    </div>
                  )}

                  {!stationIsOccupied && activeAutoGame && (
                    <div className="flex items-center justify-between gap-2 p-3 rounded-lg bg-blue-50/70 border border-blue-200 text-xs">
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-slate-900 truncate">
                          {activeAutoGame.stationName} — {activeAutoGame.game.name}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          {formatDurationText(
                            activeAutoGame.durationMinutes,
                            activeAutoGame.isUnlimited
                          )}{' '}
                          +{CRASH_BUFFER_MINUTES}m buffer ({activeAutoGame.durationMinutes + CRASH_BUFFER_MINUTES}m · Starts on Print)
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono font-bold text-sm theme-accent-text">
                          {formatBDT(activeAutoGame.price)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setIncludeNewGameInBill(false)}
                          title="Remove Game (Food Only)"
                          className="p-1.5 rounded-md border border-red-200 bg-white text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {cart.map((item) => (
                    <div
                      key={item.product.id}
                      className="flex items-center justify-between gap-2 text-xs theme-surface-alt px-3 py-2.5 rounded-lg border theme-border"
                    >
                      <div className="truncate flex-1">
                        <div className="text-slate-900 font-semibold truncate">
                          {item.product.name}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {formatBDT(item.product.price)} x {item.quantity} ={' '}
                          <span className="font-bold text-slate-800">
                            {formatBDT(item.product.price * item.quantity)}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.product.id, -1)}
                          className="p-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="font-mono font-bold text-xs w-5 text-center">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.product.id, 1)}
                          className="p-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.product.id, -item.quantity)}
                          className="p-1.5 rounded-md border border-red-200 bg-white text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}

                  {!stationIsOccupied && !activeAutoGame && cart.length === 0 && (
                    <div className="text-xs text-slate-500 py-8 text-center border border-dashed border-slate-200 rounded-lg">
                      Select a Play Time above or tap Food items on the left to build one combined bill.
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2.5 border-t theme-border pt-3">
                {activeMasterInvoice && includeActiveStationBill && (
                  <div className="flex items-center justify-between text-xs text-emerald-700 font-semibold">
                    <span>Already Paid ({activeMasterInvoice.invoiceNumber})</span>
                    <span className="font-mono">{formatBDT(activeMasterInvoice.grandTotal)}</span>
                  </div>
                )}

                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>
                    {activeMasterInvoice && includeActiveStationBill
                      ? 'New Add-on (Game + Food)'
                      : 'Game Bill + Food Bill'}
                  </span>
                  <span className="font-mono font-semibold text-slate-900">
                    {formatBDT(gamingChargeForCheckout)} + {formatBDT(foodSubtotal)}
                  </span>
                </div>

                {activeMasterInvoice && includeActiveStationBill && (
                  <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                    <span>Combined Session Total (Paid + New)</span>
                    <span className="font-mono">
                      {formatBDT(activeMasterInvoice.grandTotal + netPayable)}
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between py-3 px-4 rounded-xl bg-slate-900 text-white">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    {activeMasterInvoice && includeActiveStationBill
                      ? 'Pay Now (New Add-on)'
                      : 'Combined Total (Pay First)'}
                  </span>
                  <span className="font-mono text-2xl font-extrabold">{formatBDT(netPayable)}</span>
                </div>

                <div className="flex items-center gap-2">
                  {(cart.length > 0 || activeAutoGame) && (
                    <button
                      type="button"
                      onClick={() => {
                        setCart([]);
                        setIncludeNewGameInBill(false);
                      }}
                      className="py-3 px-3.5 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 text-xs font-bold"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={goToCashbackScreen}
                    className="flex-1 py-3.5 px-5 rounded-xl theme-accent-bg text-sm font-extrabold flex items-center justify-center gap-2 shadow-sm"
                  >
                    <span>Submit &rarr; Cashback ({formatBDT(netPayable)})</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* STEP 2: CASHBACK & DIRECT AUTO PRINT BILL (NO PREVIEW POPUP) */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Combined Game + Food Summary */}
          <div className="lg:col-span-5 theme-surface border theme-border rounded-xl p-5 flex flex-col justify-between gap-4 shadow-sm">
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b theme-border pb-3">
                <button
                  type="button"
                  onClick={() => setPosStep('ORDER')}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 hover:text-slate-900 px-3 py-1.5 rounded-lg border border-slate-300 bg-white"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back
                </button>
                <div className="text-right">
                  <div className="text-xs font-bold text-slate-900">{resolvedCustomerName}</div>
                  <div className="text-[11px] font-mono text-slate-500">
                    {resolvedCustomerPhone}
                  </div>
                </div>
              </div>

              <div className="space-y-2 max-h-72 overflow-y-auto">
                {stationIsOccupied && (
                  <div className="space-y-2">
                    {activeMasterInvoice && includeActiveStationBill && (
                      <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-300 space-y-1 text-xs">
                        <div className="flex justify-between font-bold text-emerald-800">
                          <span>Prev Paid ({activeMasterInvoice.invoiceNumber}):</span>
                          <span className="font-mono">
                            {formatBDT(activeMasterInvoice.grandTotal)}
                          </span>
                        </div>
                        {activeMasterInvoice.items.map((prevItem, idx) => (
                          <div
                            key={idx}
                            className="flex justify-between text-[11px] font-mono text-emerald-900/90"
                          >
                            <span className="truncate">
                              {prevItem.name} x{prevItem.qty}
                            </span>
                            <span>{formatBDT(prevItem.total)}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <label
                      className={`flex items-center justify-between gap-2 p-3 rounded-lg border text-xs cursor-pointer ${
                        isGameAlreadyPaidFirst
                          ? 'bg-emerald-50/70 border-emerald-300'
                          : 'bg-blue-50/70 border-blue-200'
                      }`}
                    >
                      <span className="text-slate-900 font-semibold">
                        <input
                          type="checkbox"
                          checked={includeActiveStationBill}
                          onChange={(e) => setIncludeActiveStationBill(e.target.checked)}
                          className="mr-2 accent-blue-600"
                        />
                        {selectedStation?.name} — {selectedStation?.selectedGameName}
                        {isGameAlreadyPaidFirst && (
                          <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">
                            PAID FIRST ({formatBDT(alreadyPaidGamingAmount)})
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-sm font-bold theme-accent-text tabular-nums">
                        {remainingGamingDue > 0 ? `+${formatBDT(remainingGamingDue)}` : '৳0 Due'}
                      </span>
                    </label>

                    {includeActiveStationBill &&
                      (alreadyPaidGamingAmount > 0 || cart.length > 0) &&
                      selectedStation?.status !== 'COMPLETED' && (
                        <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-50/60 border border-emerald-200 text-[11px] font-semibold text-emerald-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={keepStationRunningOnFoodCheckout}
                            onChange={(e) =>
                              setKeepStationRunningOnFoodCheckout(e.target.checked)
                            }
                            className="accent-emerald-600"
                          />
                          Add to Same Bill &amp; Keep {selectedStation?.name} Running
                        </label>
                      )}
                  </div>
                )}

                {!stationIsOccupied && activeAutoGame && (
                  <div className="flex items-center justify-between gap-2 p-3 rounded-lg bg-blue-50/70 border border-blue-200 text-xs">
                    <span className="text-slate-900 font-semibold">
                      {activeAutoGame.stationName} — {activeAutoGame.game.name} (
                      {formatDurationText(
                        activeAutoGame.durationMinutes,
                        activeAutoGame.isUnlimited
                      )}
                      +{CRASH_BUFFER_MINUTES}m)
                    </span>
                    <span className="font-mono text-sm font-bold theme-accent-text tabular-nums">
                      {formatBDT(activeAutoGame.price)}
                    </span>
                  </div>
                )}

                {cart.map((item) => (
                  <div
                    key={item.product.id}
                    className="flex items-center justify-between gap-2 text-xs theme-surface-alt px-3 py-2.5 rounded-lg border theme-border"
                  >
                    <div className="truncate flex-1">
                      <div className="text-slate-900 font-semibold truncate">
                        {item.product.name}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {formatBDT(item.product.price)} x {item.quantity} ={' '}
                        <span className="font-bold text-slate-800">
                          {formatBDT(item.product.price * item.quantity)}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateCartQty(item.product.id, -1)}
                        className="p-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="font-mono font-bold text-xs w-5 text-center">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(item.product.id, 1)}
                        className="p-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => updateCartQty(item.product.id, -item.quantity)}
                        className="p-1.5 rounded-md border border-red-200 bg-white text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}

                {subtotal === 0 && (
                  <div className="text-xs text-slate-500 py-5 text-center border border-dashed border-slate-200 rounded-lg">
                    No Game or Food items added yet.
                    <button
                      type="button"
                      onClick={() => setPosStep('ORDER')}
                      className="ml-2 font-bold theme-accent-text hover:underline"
                    >
                      Add Items
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="border-t theme-border pt-3 space-y-2 text-xs tabular-nums">
              <div className="flex justify-between text-slate-600">
                <span>Game + Food Subtotal</span>
                <span className="font-mono font-semibold text-slate-900">
                  {formatBDT(subtotal)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600">Discount (৳)</span>
                <input
                  type="number"
                  min={0}
                  max={maxAllowedDiscount}
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(Math.max(0, Number(e.target.value)))}
                  className="w-24 px-2.5 py-1 rounded-md bg-white border border-slate-300 text-right font-mono font-semibold text-slate-900"
                />
              </div>
              {depositCredit > 0 && (
                <div className="flex justify-between text-emerald-700 font-medium">
                  <span>Already Paid / Deposit</span>
                  <span className="font-mono">-{formatBDT(depositCredit)}</span>
                </div>
              )}
            </div>
          </div>

          {/* Right: Select Cash -> Instant Cashback -> Direct Auto Print Bill */}
          <div className="lg:col-span-7 theme-surface border theme-border rounded-xl p-5 flex flex-col justify-between gap-5 shadow-sm">
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b theme-border pb-3">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <Banknote className="w-4 h-4 theme-accent-text" />
                  Select Cash &amp; Auto Print Bill
                </div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                  Direct Print (No Preview)
                </span>
              </div>

              <div className="flex items-center justify-between py-4 px-5 rounded-xl bg-slate-900 text-white">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  Combined Total Bill
                </span>
                <span className="font-mono text-3xl font-extrabold">{formatBDT(netPayable)}</span>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">
                    Select Cash Given (৳)
                  </span>
                  {hasSelectedCash && (
                    <button
                      type="button"
                      onClick={() => {
                        setAmountReceived('');
                        cashInputRef.current?.focus();
                      }}
                      className="text-xs text-red-600 hover:underline font-semibold"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-5 gap-2">
                  {QUICK_CASH_NOTES.map((note) => {
                    const isActive = hasSelectedCash && selectedCashAmount === note;
                    return (
                      <button
                        key={note}
                        type="button"
                        onClick={() => handleSelectCashAmount(note)}
                        className={`py-3.5 px-2 rounded-xl font-mono text-sm font-extrabold border-2 transition-all active:scale-95 ${
                          isActive
                            ? 'bg-emerald-600 border-emerald-700 text-white shadow-md'
                            : 'bg-white border-slate-300 text-slate-900 hover:border-emerald-500 hover:bg-emerald-50'
                        }`}
                      >
                        ৳{note}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => handleSelectCashAmount(netPayable)}
                    className={`py-3.5 px-2 rounded-xl text-xs font-extrabold border-2 transition-all active:scale-95 ${
                      hasSelectedCash && selectedCashAmount === netPayable
                        ? 'bg-blue-600 border-blue-700 text-white shadow-md'
                        : 'bg-white border-slate-300 text-slate-900 hover:border-blue-500 hover:bg-blue-50'
                    }`}
                  >
                    Exact
                  </button>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <input
                    ref={cashInputRef}
                    type="number"
                    min={0}
                    value={amountReceived}
                    onChange={(e) => {
                      setAmountReceived(e.target.value);
                      setPosError('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && subtotal > 0 && shortCashAmount === 0 && !busy) {
                        e.preventDefault();
                        handleConfirmAndAutoPrint();
                      }
                    }}
                    placeholder={`Type cash or select note (${formatBDT(netPayable)})`}
                    className="flex-1 px-4 py-3 rounded-xl bg-white border-2 border-slate-300 focus:border-blue-600 focus:outline-none text-xl font-mono font-extrabold text-slate-900"
                  />
                  <button
                    type="button"
                    onClick={() => handleAddExtraCash(100)}
                    className="py-3 px-3 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 font-mono text-xs font-bold text-slate-800 shrink-0"
                  >
                    +৳100
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddExtraCash(500)}
                    className="py-3 px-3 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 font-mono text-xs font-bold text-slate-800 shrink-0"
                  >
                    +৳500
                  </button>
                </div>
              </div>

              <div
                className={`p-5 rounded-xl border-2 flex items-center justify-between ${
                  shortCashAmount > 0
                    ? 'bg-amber-50 border-amber-400'
                    : hasSelectedCash
                    ? 'bg-emerald-50 border-emerald-500'
                    : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div>
                  <div className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    {shortCashAmount > 0 ? 'Cash Short By' : 'Cashback (Back Money)'}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {shortCashAmount > 0
                      ? `Selected ${formatBDT(selectedCashAmount)} — need ${formatBDT(shortCashAmount)} more`
                      : hasSelectedCash
                      ? `Cash Given: ${formatBDT(selectedCashAmount)} − Bill: ${formatBDT(netPayable)}`
                      : 'Select ৳100 / ৳200 / ৳500 / ৳1000 above to see cashback'}
                  </div>
                </div>
                <div
                  className={`font-mono font-extrabold text-4xl tabular-nums ${
                    shortCashAmount > 0
                      ? 'text-amber-700'
                      : hasSelectedCash
                      ? 'text-emerald-700'
                      : 'text-slate-400'
                  }`}
                >
                  {formatBDT(shortCashAmount > 0 ? shortCashAmount : cashbackReturn)}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleConfirmAndAutoPrint}
              disabled={busy || subtotal === 0 || shortCashAmount > 0}
              className="w-full py-4 px-5 rounded-xl theme-accent-bg disabled:opacity-50 text-base font-extrabold tracking-wide shadow-sm transition-colors flex items-center justify-center gap-2.5"
            >
              <Printer className="w-5 h-5" />
              <span>
                {busy
                  ? 'Printing Combined Bill...'
                  : `Confirm & Auto Print Bill (${formatBDT(netPayable)})`}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Ultra-Compact Direct Portal Print Receipt (Minimal paper height, ZERO blank extra pages) */}
      {autoPrintPayload &&
        createPortal(
          <div
            aria-hidden="true"
            className={`portal-print-root fixed -left-[9999px] top-0 pointer-events-none opacity-0 print-root bg-white text-slate-950 p-1.5 w-full font-mono text-[10px] leading-tight ${receiptSizeClass}`}
          >
            <div className="text-center border-b border-dashed border-slate-400 pb-1 mb-1">
              <div className="font-bold text-[11px] uppercase">
                {publicSettings.businessName || 'ANOWARA GAMING ZONE'}
              </div>
              {publicSettings.phone && (
                <div className="text-[9px]">Tel: {publicSettings.phone}</div>
              )}
              <div className="font-bold text-[10px] uppercase">
                {autoPrintPayload.kind === 'TOKEN'
                  ? 'GAME TOKEN'
                  : autoPrintPayload.kind === 'DAY_CLOSE'
                  ? 'EOD CASH SUMMARY'
                  : 'GAME + FOOD BILL'}
              </div>
            </div>

            {autoPrintPayload.kind === 'DAY_CLOSE' && (
              <div className="space-y-0.5 tabular-nums">
                <div className="flex justify-between">
                  <span>Date: {autoPrintPayload.report.businessDate}</span>
                  <span>{autoPrintPayload.report.closingTime}</span>
                </div>
                <div className="border-t border-dashed border-slate-400 my-1 pt-1 space-y-0.5">
                  <div className="flex justify-between">
                    <span>Game Rev:</span>
                    <span>{formatBDT(autoPrintPayload.report.totalGamingRevenue)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Food Rev:</span>
                    <span>
                      {formatBDT(
                        autoPrintPayload.report.drinksRevenue +
                          autoPrintPayload.report.snacksRevenue
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between font-bold">
                    <span>Net Sales:</span>
                    <span>{formatBDT(autoPrintPayload.report.netSales)}</span>
                  </div>
                </div>
                <div className="border-t border-dashed border-slate-400 my-1 pt-1 space-y-0.5">
                  <div className="flex justify-between">
                    <span>Open + Cash:</span>
                    <span>
                      {formatBDT(
                        autoPrintPayload.report.openingCash +
                          autoPrintPayload.report.cashReceived
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Expenses:</span>
                    <span>-{formatBDT(autoPrintPayload.report.totalExpenses)}</span>
                  </div>
                  <div className="flex justify-between font-bold">
                    <span>Closing Cash:</span>
                    <span>{formatBDT(autoPrintPayload.report.actualClosingCash)}</span>
                  </div>
                </div>
              </div>
            )}

            {autoPrintPayload.kind === 'TOKEN' && (
              <div className="space-y-0.5 tabular-nums">
                <div className="flex justify-between font-bold">
                  <span>{autoPrintPayload.booking.tokenNumber}</span>
                  <span>Stn 0{autoPrintPayload.booking.stationNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="truncate">{autoPrintPayload.booking.customerName}</span>
                  <span>{autoPrintPayload.booking.gameName}</span>
                </div>
                <div className="flex justify-between">
                  <span>
                    Start:{' '}
                    {autoPrintPayload.booking.startedAtMs
                      ? formatClockTime(autoPrintPayload.booking.startedAtMs)
                      : 'Now'}
                  </span>
                  <span>
                    {autoPrintPayload.booking.isUnlimited
                      ? 'Unlimited'
                      : `${formatDurationText(autoPrintPayload.booking.durationMinutes, false)} (+${CRASH_BUFFER_MINUTES}m)`}
                  </span>
                </div>
              </div>
            )}

            {autoPrintPayload.kind === 'INVOICE' && (
              <div className="space-y-1 tabular-nums">
                <div className="flex justify-between font-bold">
                  <span>{autoPrintPayload.invoice.invoiceNumber}</span>
                  <span>{formatClockTime(Date.now())}</span>
                </div>
                <div className="flex justify-between">
                  <span className="truncate">{autoPrintPayload.invoice.customerName}</span>
                  {autoPrintPayload.invoice.customerPhone && (
                    <span>{autoPrintPayload.invoice.customerPhone}</span>
                  )}
                </div>

                <div className="border-t border-b border-dashed border-slate-400 py-1 my-1 space-y-0.5">
                  {autoPrintPayload.invoice.items.map((item, idx) => (
                    <div key={idx} className="flex justify-between gap-1">
                      <span className="truncate">
                        {item.name} x{item.qty}
                      </span>
                      <span className="shrink-0 font-semibold">{formatBDT(item.total)}</span>
                    </div>
                  ))}
                </div>

                <div className="space-y-0.5">
                  <div className="flex justify-between">
                    <span>
                      Game {formatBDT(autoPrintPayload.invoice.gamingCharge)} + Food{' '}
                      {formatBDT(autoPrintPayload.invoice.foodCharge)}
                    </span>
                    <span className="font-bold">
                      Tot: {formatBDT(autoPrintPayload.invoice.grandTotal)}
                    </span>
                  </div>

                  {autoPrintPayload.checkoutMeta?.isMergedSessionBill ? (
                    <>
                      <div className="flex justify-between">
                        <span>
                          Prev Paid:{' '}
                          {formatBDT(autoPrintPayload.checkoutMeta.previousPaidTotal)}
                        </span>
                        <span className="font-bold">
                          New Paid: {formatBDT(autoPrintPayload.checkoutMeta.newlyAddedTotal)}
                        </span>
                      </div>
                      <div className="border-t border-slate-400 pt-0.5 flex justify-between font-bold text-[11px]">
                        <span>
                          Cash: {formatBDT(autoPrintPayload.checkoutMeta.nowCashGiven)}
                        </span>
                        <span>
                          Back: {formatBDT(autoPrintPayload.checkoutMeta.nowCashback)}
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="border-t border-slate-400 pt-0.5 flex justify-between font-bold text-[11px]">
                      <span>
                        Cash: {formatBDT(autoPrintPayload.invoice.amountReceived)}
                      </span>
                      <span>
                        Back: {formatBDT(autoPrintPayload.invoice.changeReturned)}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="border-t border-dashed border-slate-400 mt-1 pt-1 text-center text-[9px]">
              Thank you! · {formatDateTime(new Date()).split(',')[0]}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
