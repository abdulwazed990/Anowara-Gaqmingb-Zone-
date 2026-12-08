import React, { useEffect, useMemo, useState } from 'react';
import { Download, Edit3, Lock, Plus, Printer, RotateCcw, Unlock } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { calculateOwnerShares } from '../../lib/defaults';
import {
  addCashMovementRecord,
  buildDailyReportSnapshot,
  closeBusinessDay,
  openBusinessDay,
  updateDailyTotalOverride,
} from '../../lib/firestoreService';
import {
  downloadDailyReportPDF,
  formatBDT,
  getTodayDateStr,
} from '../../lib/utils';

export const ReportsAndCash: React.FC<{ mode: 'REPORTS' | 'CASH' }> = ({ mode }) => {
  const {
    businessDays,
    bookings,
    invoices,
    cashMovements,
    products,
    stations,
    publicSettings,
    adminSettings,
    staffProfile,
  } = useApp();

  const today = getTodayDateStr();
  const [selectedDate, setSelectedDate] = useState(today);
  const [openingCashInput, setOpeningCashInput] = useState(
    String(adminSettings.openingCashDefault || 2000)
  );
  const [actualClosingCash, setActualClosingCash] = useState('0');
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);

  const [movType, setMovType] = useState<'EXPENSE' | 'ADJUSTMENT'>('EXPENSE');
  const [movAmount, setMovAmount] = useState('');
  const [movDesc, setMovDesc] = useState('');
  const [message, setMessage] = useState('');
  const [editTotalOpen, setEditTotalOpen] = useState(false);
  const [editTotalInput, setEditTotalInput] = useState('');
  const [editTotalNote, setEditTotalNote] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  const currentDayRecord = useMemo(
    () => businessDays.find((d) => d.businessDate === selectedDate),
    [businessDays, selectedDate]
  );

  const report = useMemo(() => {
    const liveSnap = buildDailyReportSnapshot({
      businessDate: selectedDate,
      businessDay: currentDayRecord,
      bookings,
      invoices,
      cashMovements,
      products,
      stations,
      actualClosingCash: Number(actualClosingCash) || 0,
    });
    if (currentDayRecord?.status === 'CLOSED' && currentDayRecord.reportSnapshot) {
      const snap = { ...currentDayRecord.reportSnapshot };
      if (typeof currentDayRecord.manualDailyTotal === 'number') {
        snap.calculatedNetSales =
          snap.calculatedNetSales ?? liveSnap.calculatedNetSales ?? snap.netSales;
        snap.manualDailyTotal = Math.max(0, Math.round(currentDayRecord.manualDailyTotal));
        snap.netSales = snap.manualDailyTotal;
      }
      return snap;
    }
    return liveSnap;
  }, [
    selectedDate,
    currentDayRecord,
    bookings,
    invoices,
    cashMovements,
    products,
    stations,
    actualClosingCash,
  ]);

  useEffect(() => {
    setEditTotalInput(String(report.netSales));
    setEditTotalNote(currentDayRecord?.manualAdjustmentNote || '');
  }, [selectedDate, report.netSales, currentDayRecord?.manualAdjustmentNote]);

  const dailyOwnerShares = useMemo(
    () => calculateOwnerShares(report.netSales),
    [report.netSales]
  );

  const dayMovements = useMemo(
    () => cashMovements.filter((m) => m.businessDate === selectedDate),
    [cashMovements, selectedDate]
  );

  const handleSaveEditedDailyTotal = async (e: React.FormEvent) => {
    e.preventDefault();
    setEditBusy(true);
    try {
      const amt = Math.max(0, Math.round(Number(editTotalInput) || 0));
      await updateDailyTotalOverride({
        businessDate: selectedDate,
        dailyTotal: amt,
        note: editTotalNote.trim(),
      });
      setEditTotalOpen(false);
      setMessage(`Updated daily net total for ${selectedDate} to ${formatBDT(amt)}.`);
    } finally {
      setEditBusy(false);
    }
  };

  const handleResetEditedDailyTotal = async () => {
    setEditBusy(true);
    try {
      await updateDailyTotalOverride({
        businessDate: selectedDate,
        resetToAuto: true,
      });
      setEditTotalOpen(false);
      setMessage(`Reset ${selectedDate} daily total back to auto-calculated value.`);
    } finally {
      setEditBusy(false);
    }
  };

  const handleOpenDay = async () => {
    if (!staffProfile) return;
    await openBusinessDay(
      selectedDate,
      Math.max(0, Number(openingCashInput) || 0),
      staffProfile.email,
      staffProfile.role
    );
    setMessage(`Opened business day ${selectedDate}.`);
  };

  const handleCloseDayConfirmed = async () => {
    if (!staffProfile) return;
    const snap = buildDailyReportSnapshot({
      businessDate: selectedDate,
      businessDay: currentDayRecord,
      bookings,
      invoices,
      cashMovements,
      products,
      stations,
      actualClosingCash: Math.max(0, Number(actualClosingCash) || 0),
    });
    await closeBusinessDay(snap, staffProfile.email, staffProfile.role);
    setConfirmCloseOpen(false);
    setMessage(`Business day ${selectedDate} closed and permanently archived.`);
  };

  const handleAddCashMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffProfile) return;
    const amt = Math.max(0, Number(movAmount) || 0);
    if (amt <= 0 || !movDesc.trim()) return;
    await addCashMovementRecord({
      businessDate: selectedDate,
      type: movType,
      amount: amt,
      description: movDesc.trim(),
    });
    setMovAmount('');
    setMovDesc('');
    setMessage(`Recorded ${movType.toLowerCase()} of ৳${amt}.`);
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900">
            {mode === 'REPORTS'
              ? 'Daily Sales & End-of-Day Closing Report'
              : 'Cash Register & Expense Management'}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Historical business days remain permanently accessible for auditing and reconciliation.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
          />
          {mode === 'REPORTS' && (
            <>
              <button
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs text-slate-800 font-semibold whitespace-nowrap"
              >
                <Printer className="w-4 h-4" />
                Print Report
              </button>
              <button
                onClick={() => downloadDailyReportPDF(report, publicSettings)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg theme-accent-bg text-xs font-semibold whitespace-nowrap shadow-sm"
              >
                <Download className="w-4 h-4" />
                Download PDF
              </button>
            </>
          )}
        </div>
      </div>

      {message && (
        <div className="no-print bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-xs font-medium text-emerald-800">
          {message}
        </div>
      )}

      <div className="no-print theme-surface border theme-border rounded-xl p-5 flex flex-wrap items-center justify-between gap-4 shadow-sm">
        <div className="space-y-1">
          <div className="text-xs text-slate-500">
            Business Date:{' '}
            <span className="font-mono text-slate-900 font-semibold">{selectedDate}</span>
          </div>
          <div className="text-sm font-semibold text-slate-800">
            Register Status:{' '}
            <span
              className={
                currentDayRecord?.status === 'CLOSED'
                  ? 'text-slate-600'
                  : currentDayRecord?.status === 'OPEN'
                  ? 'text-emerald-700'
                  : 'text-amber-700'
              }
            >
              {currentDayRecord?.status || 'NOT OPENED YET'}
            </span>
          </div>
        </div>

        {!currentDayRecord && (
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={0}
              value={openingCashInput}
              onChange={(e) => setOpeningCashInput(e.target.value)}
              placeholder="Opening Cash"
              className="w-32 px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900"
            />
            <button
              onClick={handleOpenDay}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap"
            >
              <Unlock className="w-3.5 h-3.5" />
              Open Business Day
            </button>
          </div>
        )}

        {currentDayRecord?.status === 'OPEN' && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs text-slate-700 font-medium">Actual Closing Cash (৳):</label>
            <input
              type="number"
              min={0}
              value={actualClosingCash}
              onChange={(e) => setActualClosingCash(e.target.value)}
              className="w-32 px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900"
            />
            <button
              onClick={() => setConfirmCloseOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5" />
              Close Business Day
            </button>
          </div>
        )}
      </div>

      {mode === 'REPORTS' ? (
        <div className="print-root print-a4 theme-surface print:bg-white print:text-black border theme-border rounded-xl p-6 space-y-6 tabular-nums shadow-sm">
          <div className="border-b theme-border print:border-slate-300 pb-4 flex flex-wrap justify-between gap-4">
            <div>
              <h2 className="font-display font-bold text-xl text-slate-900 print:text-black">
                {publicSettings.businessName}
              </h2>
              <div className="text-xs text-slate-500 print:text-slate-700">
                {publicSettings.locationAddress}
              </div>
            </div>
            <div className="text-xs text-right space-y-0.5 font-mono text-slate-700">
              <div>Date: {report.businessDate}</div>
              <div>Opening: {report.openingTime}</div>
              <div>Closing: {report.closingTime}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div className="theme-surface-alt print:bg-slate-50 border theme-border print:border-slate-300 rounded-lg p-4 space-y-2 text-xs">
              <div className="font-bold theme-accent-text print:text-black uppercase tracking-wider mb-2">
                Gaming Report
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Total Gaming Sessions</span>
                <span className="font-mono font-semibold text-slate-900">
                  {report.totalGamingSessions}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Total Gaming Hours</span>
                <span className="font-mono font-semibold text-slate-900">
                  {report.totalGamingHours.toFixed(2)} hrs
                </span>
              </div>
              <div className="flex justify-between font-bold pt-2 border-t theme-border print:border-slate-300 text-slate-900">
                <span>Total Gaming Revenue</span>
                <span className="font-mono">{formatBDT(report.totalGamingRevenue)}</span>
              </div>
            </div>

            <div className="theme-surface-alt print:bg-slate-50 border theme-border print:border-slate-300 rounded-lg p-4 space-y-2 text-xs">
              <div className="font-bold theme-accent-text print:text-black uppercase tracking-wider mb-2">
                Product Sales Report
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Total Products Sold</span>
                <span className="font-mono font-semibold text-slate-900">
                  {report.totalProductsSold} units
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Drinks Revenue</span>
                <span className="font-mono font-semibold text-slate-900">
                  {formatBDT(report.drinksRevenue)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Snacks Revenue</span>
                <span className="font-mono font-semibold text-slate-900">
                  {formatBDT(report.snacksRevenue)}
                </span>
              </div>
            </div>

            <div className="theme-surface-alt print:bg-slate-50 border theme-border print:border-slate-300 rounded-lg p-4 space-y-2 text-xs">
              <div className="font-bold theme-accent-text print:text-black uppercase tracking-wider mb-2">
                Cash Reconciliation
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Opening Cash</span>
                <span className="font-mono text-slate-900">{formatBDT(report.openingCash)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">+ Cash Received</span>
                <span className="font-mono text-emerald-700 font-semibold print:text-black">
                  {formatBDT(report.cashReceived)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">- Refunds & Expenses</span>
                <span className="font-mono text-red-600 font-semibold print:text-black">
                  -{formatBDT(report.refunds + report.totalExpenses)}
                </span>
              </div>
              <div className="flex justify-between font-bold pt-2 border-t theme-border print:border-slate-300 text-slate-900">
                <span>Expected Closing Cash</span>
                <span className="font-mono">{formatBDT(report.expectedClosingCash)}</span>
              </div>
              <div className="flex justify-between text-slate-800">
                <span>Actual Closing Cash</span>
                <span className="font-mono">{formatBDT(report.actualClosingCash)}</span>
              </div>
              <div className="flex justify-between font-bold">
                <span className="text-slate-900">Cash Difference</span>
                <span
                  className={`font-mono ${
                    report.cashDifference === 0
                      ? 'text-emerald-700'
                      : 'text-amber-700 print:text-black'
                  }`}
                >
                  {formatBDT(report.cashDifference)}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 theme-surface-alt print:bg-slate-50 border theme-border print:border-slate-300 rounded-lg p-4 text-xs">
            <div>
              <div className="text-slate-500">Gross Sales</div>
              <div className="font-mono font-bold text-slate-900 mt-0.5">
                {formatBDT(report.grossSales)}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Discounts / Refunds</div>
              <div className="font-mono font-bold text-slate-900 mt-0.5">
                {formatBDT(report.discounts)} / {formatBDT(report.refunds)}
              </div>
            </div>
            <div>
              <div className="text-slate-500 flex items-center justify-between gap-2">
                <span>Net Sales</span>
                <button
                  type="button"
                  onClick={() => setEditTotalOpen((prev) => !prev)}
                  className="no-print inline-flex items-center gap-1 text-[11px] font-semibold theme-accent-text hover:underline"
                >
                  <Edit3 className="w-3 h-3" />
                  Edit
                </button>
              </div>
              <div className="font-mono font-bold theme-accent-text print:text-black mt-0.5">
                {formatBDT(report.netSales)}
              </div>
              {typeof currentDayRecord?.manualDailyTotal === 'number' && (
                <div className="text-[10px] text-amber-700 font-semibold mt-0.5">
                  Edited (Auto: {formatBDT(report.calculatedNetSales ?? report.netSales)})
                </div>
              )}
            </div>
            <div>
              <div className="text-slate-500">Mobile Payments</div>
              <div className="font-mono font-bold text-slate-900 mt-0.5">
                {formatBDT(report.mobileReceived)}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Dues / Change Ret</div>
              <div className="font-mono font-bold text-slate-900 mt-0.5">
                {formatBDT(report.outstandingDues)} / {formatBDT(report.changeReturned)}
              </div>
            </div>
          </div>

          {editTotalOpen && (
            <form
              onSubmit={handleSaveEditedDailyTotal}
              className="no-print rounded-lg border border-blue-200 bg-blue-50/60 p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end text-xs"
            >
              <div className="md:col-span-4">
                <label className="block font-bold text-slate-700 mb-1">
                  Edited Daily Total (৳) — Auto: {formatBDT(report.calculatedNetSales ?? report.netSales)}
                </label>
                <input
                  type="number"
                  min={0}
                  required
                  value={editTotalInput}
                  onChange={(e) => setEditTotalInput(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-white border border-slate-300 font-mono font-bold text-slate-900"
                />
              </div>
              <div className="md:col-span-5">
                <label className="block font-bold text-slate-700 mb-1">Note (Optional)</label>
                <input
                  type="text"
                  value={editTotalNote}
                  onChange={(e) => setEditTotalNote(e.target.value)}
                  placeholder="Reason for daily total adjustment"
                  className="w-full px-3 py-1.5 rounded bg-white border border-slate-300 text-slate-900"
                />
              </div>
              <div className="md:col-span-3 flex items-center gap-1.5">
                <button
                  type="submit"
                  disabled={editBusy}
                  className="flex-1 py-1.5 px-3 rounded theme-accent-bg font-bold disabled:opacity-50"
                >
                  Save Total
                </button>
                {typeof currentDayRecord?.manualDailyTotal === 'number' && (
                  <button
                    type="button"
                    disabled={editBusy}
                    onClick={handleResetEditedDailyTotal}
                    title="Reset to Auto"
                    className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </form>
          )}

          <div className="theme-surface-alt print:bg-slate-50 border theme-border print:border-slate-300 rounded-lg p-4 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold theme-accent-text print:text-black uppercase tracking-wider">
                3-Owner Profit Split ({selectedDate}) — 40% / 30% / 30%
              </span>
              <span className="font-mono font-bold text-slate-700">
                Total: {formatBDT(report.netSales)}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {dailyOwnerShares.map((s) => (
                <div
                  key={s.owner.id}
                  className="bg-white print:bg-white border theme-border rounded-lg px-3 py-2.5 flex items-center justify-between"
                >
                  <div>
                    <div className="font-bold text-slate-900">{s.owner.name}</div>
                    <div className="text-[11px] text-slate-500">{s.owner.sharePercent}% Share</div>
                  </div>
                  <div className="font-mono font-extrabold text-sm theme-accent-text print:text-black">
                    {formatBDT(s.amount)}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
            <div>
              <h3 className="font-semibold text-slate-900 mb-2">Station-Wise Sales Summary</h3>
              <table className="w-full text-left border theme-border print:border-slate-300">
                <thead className="theme-surface-alt print:bg-slate-100 border-b theme-border print:border-slate-300 text-slate-600">
                  <tr>
                    <th className="p-2">Station</th>
                    <th className="p-2 text-right">Sessions</th>
                    <th className="p-2 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 print:divide-slate-300">
                  {report.stationBreakdown.map((st) => (
                    <tr key={st.stationNumber}>
                      <td className="p-2 text-slate-800">{st.stationName}</td>
                      <td className="p-2 text-right font-mono text-slate-700">
                        {st.bookingsCount}
                      </td>
                      <td className="p-2 text-right font-mono font-semibold text-slate-900">
                        {formatBDT(st.revenue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <h3 className="font-semibold text-slate-900 mb-2">Product-Wise Sales Summary</h3>
              <table className="w-full text-left border theme-border print:border-slate-300">
                <thead className="theme-surface-alt print:bg-slate-100 border-b theme-border print:border-slate-300 text-slate-600">
                  <tr>
                    <th className="p-2">Product</th>
                    <th className="p-2 text-right">Qty</th>
                    <th className="p-2 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 print:divide-slate-300">
                  {report.productBreakdown.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="p-4 text-center text-slate-500">
                        No products sold on this date.
                      </td>
                    </tr>
                  ) : (
                    report.productBreakdown.map((pr) => (
                      <tr key={pr.productName}>
                        <td className="p-2 text-slate-800">{pr.productName}</td>
                        <td className="p-2 text-right font-mono text-slate-700">{pr.qty}</td>
                        <td className="p-2 text-right font-mono font-semibold text-slate-900">
                          {formatBDT(pr.revenue)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleAddCashMovement}
            className="lg:col-span-4 theme-surface border theme-border rounded-xl p-5 space-y-4 self-start shadow-sm"
          >
            <div className="text-sm font-semibold text-slate-900">
              Record Expense or Adjustment
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Type</label>
              <select
                value={movType}
                onChange={(e) => setMovType(e.target.value as 'EXPENSE' | 'ADJUSTMENT')}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              >
                <option value="EXPENSE">Cash Expense (-)</option>
                <option value="ADJUSTMENT">Register Adjustment</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Amount (৳)</label>
              <input
                type="number"
                min={1}
                required
                value={movAmount}
                onChange={(e) => setMovAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
              <input
                type="text"
                required
                value={movDesc}
                onChange={(e) => setMovDesc(e.target.value)}
                placeholder="Electricity, water, controller repair..."
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              />
            </div>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-lg theme-accent-bg text-xs font-semibold"
            >
              <Plus className="w-4 h-4" />
              Save Cash Entry
            </button>
          </form>

          <div className="lg:col-span-8 theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
            <div className="px-5 py-4 border-b theme-border flex justify-between items-center">
              <span className="text-sm font-semibold text-slate-900">
                Cash & Mobile Ledger ({selectedDate})
              </span>
              <span className="font-mono text-xs font-semibold theme-accent-text">
                Expected Drawer: {formatBDT(report.expectedClosingCash)}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="theme-surface-alt border-b theme-border text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">Type</th>
                    <th className="py-2.5 px-4">Description</th>
                    <th className="py-2.5 px-4">Staff</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {dayMovements.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-500">
                        No cash movements recorded for this date.
                      </td>
                    </tr>
                  ) : (
                    dayMovements.map((m) => (
                      <tr key={m.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-semibold text-slate-900">{m.type}</td>
                        <td className="py-2.5 px-4 text-slate-700">{m.description}</td>
                        <td className="py-2.5 px-4 text-slate-500">{m.staffEmail}</td>
                        <td
                          className={`py-2.5 px-4 text-right font-mono font-bold ${
                            m.type === 'EXPENSE' || m.type === 'REFUND'
                              ? 'text-red-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {m.type === 'EXPENSE' || m.type === 'REFUND' ? '-' : '+'}
                          {formatBDT(m.amount)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {confirmCloseOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="theme-surface border theme-border rounded-xl p-6 max-w-md w-full space-y-4 shadow-xl">
            <h3 className="font-display font-bold text-lg text-slate-900">
              Confirm Closing Business Day ({selectedDate})
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              This will finalize and archive the end-of-day sales and cash reconciliation report. Historical invoices and transactions remain permanently preserved.
            </p>
            <div className="theme-surface-alt border theme-border rounded-lg p-3 text-xs font-mono space-y-1 text-slate-800">
              <div className="flex justify-between">
                <span>Expected Closing Cash:</span>
                <span>{formatBDT(report.expectedClosingCash)}</span>
              </div>
              <div className="flex justify-between">
                <span>Actual Closing Cash:</span>
                <span>{formatBDT(Number(actualClosingCash) || 0)}</span>
              </div>
              <div className="flex justify-between font-bold text-slate-900">
                <span>Cash Difference:</span>
                <span>
                  {formatBDT((Number(actualClosingCash) || 0) - report.expectedClosingCash)}
                </span>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setConfirmCloseOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                onClick={handleCloseDayConfirmed}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold"
              >
                Confirm & Close Day
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
