import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, Check, CheckCircle2, Edit3, Plus, RotateCcw, Users, Wallet, X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { calculateOwnerShares } from '../../lib/defaults';
import {
  buildDailyReportSnapshot,
  buildMonthlyOwnerSummary,
  updateDailyTotalOverride,
} from '../../lib/firestoreService';
import { formatBDT, getTodayDateStr } from '../../lib/utils';

export const OwnerAccountsView: React.FC = () => {
  const {
    businessDays,
    bookings,
    invoices,
    cashMovements,
    products,
    stations,
  } = useApp();

  const today = getTodayDateStr();
  const [selectedDate, setSelectedDate] = useState(today);
  const [selectedMonth, setSelectedMonth] = useState(today.slice(0, 7));

  const selectedDayRecord = useMemo(
    () => businessDays.find((d) => d.businessDate === selectedDate),
    [businessDays, selectedDate]
  );

  const selectedDayReport = useMemo(
    () =>
      buildDailyReportSnapshot({
        businessDate: selectedDate,
        businessDay: selectedDayRecord,
        bookings,
        invoices,
        cashMovements,
        products,
        stations,
        actualClosingCash: selectedDayRecord?.actualClosingCash || 0,
      }),
    [selectedDate, selectedDayRecord, bookings, invoices, cashMovements, products, stations]
  );

  const [dailyTotalInput, setDailyTotalInput] = useState<string>(String(selectedDayReport.netSales));
  const [noteInput, setNoteInput] = useState<string>(selectedDayRecord?.manualAdjustmentNote || '');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Quick manual entry directly inside Monthly Ledger Breakdown header (supports any date)
  const [ledgerDateInput, setLedgerDateInput] = useState<string>(today);
  const [ledgerIncomeInput, setLedgerIncomeInput] = useState<string>('');
  const [ledgerNoteInput, setLedgerNoteInput] = useState<string>('');

  // Inline table row editor inside Monthly Ledger Breakdown table
  const [editingRowDate, setEditingRowDate] = useState<string | null>(null);
  const [rowTotalInput, setRowTotalInput] = useState<string>('');
  const [rowNoteInput, setRowNoteInput] = useState<string>('');

  useEffect(() => {
    setDailyTotalInput(String(selectedDayReport.netSales));
    setNoteInput(selectedDayRecord?.manualAdjustmentNote || '');
  }, [selectedDate, selectedDayReport.netSales, selectedDayRecord?.manualAdjustmentNote]);

  const monthlySummary = useMemo(
    () =>
      buildMonthlyOwnerSummary({
        monthKey: selectedMonth,
        businessDays,
        bookings,
        invoices,
        cashMovements,
        products,
        stations,
      }),
    [selectedMonth, businessDays, bookings, invoices, cashMovements, products, stations]
  );

  const dailyShares = useMemo(
    () => calculateOwnerShares(selectedDayReport.netSales),
    [selectedDayReport.netSales]
  );

  const monthlyShares = useMemo(
    () => calculateOwnerShares(monthlySummary.monthlyTotalNet),
    [monthlySummary.monthlyTotalNet]
  );

  const handleSaveDailyTotal = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg('');
    setErrorMsg('');
    const amount = Math.max(0, Math.round(Number(dailyTotalInput) || 0));
    setBusy(true);
    try {
      await updateDailyTotalOverride({
        businessDate: selectedDate,
        dailyTotal: amount,
        note: noteInput.trim(),
      });
      setStatusMsg(
        `Saved daily total ${formatBDT(amount)} for ${selectedDate}. Owner 40/30/30 shares updated.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update daily total.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetDailyTotal = async (targetDate = selectedDate) => {
    setStatusMsg('');
    setErrorMsg('');
    setBusy(true);
    try {
      await updateDailyTotalOverride({
        businessDate: targetDate,
        resetToAuto: true,
      });
      if (editingRowDate === targetDate) setEditingRowDate(null);
      setStatusMsg(`Reset ${targetDate} back to auto-calculated POS total.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reset daily total.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveLedgerEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ledgerDateInput)) {
      setErrorMsg('Please select a valid date (YYYY-MM-DD).');
      return;
    }
    setStatusMsg('');
    setErrorMsg('');
    const amount = Math.max(0, Math.round(Number(ledgerIncomeInput) || 0));
    setBusy(true);
    try {
      await updateDailyTotalOverride({
        businessDate: ledgerDateInput,
        dailyTotal: amount,
        note: ledgerNoteInput.trim() || 'Manual end-of-day total',
      });
      setSelectedDate(ledgerDateInput);
      setSelectedMonth(ledgerDateInput.slice(0, 7));
      setLedgerIncomeInput('');
      setLedgerNoteInput('');
      setStatusMsg(
        `Saved ${ledgerDateInput} daily income: ${formatBDT(amount)}. Divided 40% / 30% / 30% across owners.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save daily income.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRowEdit = async (businessDate: string) => {
    setStatusMsg('');
    setErrorMsg('');
    const amount = Math.max(0, Math.round(Number(rowTotalInput) || 0));
    setBusy(true);
    try {
      await updateDailyTotalOverride({
        businessDate,
        dailyTotal: amount,
        note: rowNoteInput.trim(),
      });
      setSelectedDate(businessDate);
      setEditingRowDate(null);
      setStatusMsg(
        `Updated ${businessDate} total income to ${formatBDT(amount)}. Owner shares recalculated.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update row total.');
    } finally {
      setBusy(false);
    }
  };

  const autoTotal = selectedDayReport.calculatedNetSales ?? selectedDayReport.netSales;
  const isManualOverride = typeof selectedDayRecord?.manualDailyTotal === 'number';

  return (
    <div className="space-y-6">
      {/* Header + Date/Month Filters */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900">
            Owner Accounts &amp; Profit Division (40% / 30% / 30%)
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Track daily &amp; monthly revenue across all 3 owner profiles and edit any day&apos;s final total.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <Calendar className="w-3.5 h-3.5 text-slate-500" />
            Daily Date:
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                if (e.target.value.length >= 7) {
                  setSelectedMonth(e.target.value.slice(0, 7));
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900"
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            Month:
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900"
            />
          </label>
        </div>
      </div>

      {statusMsg && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5 text-xs font-medium text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-xs font-medium text-red-700">
          {errorMsg}
        </div>
      )}

      {/* 3 Owner Profile Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {dailyShares.map((dShare, idx) => {
          const mShare = monthlyShares[idx];
          const isLead = dShare.owner.sharePercent === 40;
          return (
            <div
              key={dShare.owner.id}
              className={`theme-surface border rounded-xl p-5 shadow-sm space-y-4 ${
                isLead ? 'border-blue-300 ring-1 ring-blue-100' : 'theme-border'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 theme-accent-text shrink-0" />
                    <h2 className="font-display font-bold text-lg text-slate-900">
                      {dShare.owner.name}
                    </h2>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">{dShare.owner.roleLabel}</div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-md text-xs font-mono font-bold ${
                    isLead
                      ? 'theme-accent-bg'
                      : 'bg-slate-100 text-slate-800 border border-slate-200'
                  }`}
                >
                  {dShare.owner.sharePercent}% Share
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2 border-t theme-border tabular-nums">
                <div className="theme-surface-alt border theme-border rounded-lg p-3">
                  <div className="text-[11px] text-slate-500 font-medium">
                    Daily ({selectedDate})
                  </div>
                  <div className="font-mono text-xl font-extrabold text-slate-900 mt-1">
                    {formatBDT(dShare.amount)}
                  </div>
                </div>
                <div className="theme-surface-alt border theme-border rounded-lg p-3">
                  <div className="text-[11px] text-slate-500 font-medium">
                    Monthly ({selectedMonth})
                  </div>
                  <div className="font-mono text-xl font-extrabold theme-accent-text mt-1">
                    {formatBDT(mShare?.amount || 0)}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Add Past Sales or Edit Daily Total Card */}
      <form
        onSubmit={handleSaveDailyTotal}
        className="theme-surface border theme-border rounded-xl p-5 shadow-sm space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b theme-border pb-3">
          <div className="flex items-center gap-2">
            <Edit3 className="w-4 h-4 theme-accent-text" />
            <div>
              <h3 className="font-display font-bold text-base text-slate-900">
                Add Past Sales / Edit Daily Total ({selectedDate})
              </h3>
              <p className="text-xs text-slate-500">
                Enter income for any past or current date (including days before using the app) to add &amp; divide 40% / 30% / 30%. Auto POS Total:{' '}
                <strong className="font-mono">{formatBDT(autoTotal)}</strong>
                {isManualOverride ? (
                  <span className="ml-2 text-amber-700 font-semibold">
                    (Manual Total Active &rarr; {formatBDT(selectedDayReport.netSales)})
                  </span>
                ) : (
                  <span className="ml-2 text-emerald-700 font-semibold">(Auto Active)</span>
                )}
              </p>
            </div>
          </div>

          {isManualOverride && (
            <button
              type="button"
              disabled={busy}
              onClick={() => handleResetDailyTotal(selectedDate)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset to Auto ({formatBDT(autoTotal)})
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
          <div className="md:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Sales Date (Past or Today)
            </label>
            <input
              type="date"
              required
              value={selectedDate}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedDate(val);
                setLedgerDateInput(val);
                if (val.length >= 7) {
                  setSelectedMonth(val.slice(0, 7));
                }
              }}
              className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-mono text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Daily Total Income (৳)
            </label>
            <input
              type="number"
              min={0}
              required
              value={dailyTotalInput}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setDailyTotalInput(e.target.value)}
              placeholder="e.g. 5000"
              className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-mono font-bold text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="md:col-span-4">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Note (e.g. Previous sales before app)
            </label>
            <input
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="e.g. Sales before starting app / Cash count"
              className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-3 rounded-lg theme-accent-bg text-xs font-bold shadow-sm disabled:opacity-50 whitespace-nowrap"
            >
              {busy ? 'Saving...' : 'Save & Divide'}
            </button>
          </div>
        </div>

        <div className="theme-surface-alt border theme-border rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
          <span className="font-semibold text-slate-600">
            Preview Split for {selectedDate}:
          </span>
          <div className="flex flex-wrap items-center gap-4 font-mono">
            {calculateOwnerShares(Math.max(0, Math.round(Number(dailyTotalInput) || 0))).map(
              (preview) => (
                <span key={preview.owner.id} className="text-slate-800">
                  {preview.owner.name} ({preview.owner.sharePercent}%):{' '}
                  <strong className="theme-accent-text">{formatBDT(preview.amount)}</strong>
                </span>
              )
            )}
          </div>
        </div>
      </form>

      {/* Monthly Overview & Day-by-Day Table */}
      <div className="theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
        <div className="px-5 py-4 border-b theme-border space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Wallet className="w-4 h-4 theme-accent-text" />
              <span className="font-display font-bold text-base text-slate-900">
                Monthly Ledger Breakdown ({selectedMonth})
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
              <span>
                Auto Total:{' '}
                <strong className="font-mono text-slate-700">
                  {formatBDT(monthlySummary.monthlyCalculatedTotal)}
                </strong>
              </span>
              <span>
                Final Monthly Net:{' '}
                <strong className="font-mono text-sm theme-accent-text">
                  {formatBDT(monthlySummary.monthlyTotalNet)}
                </strong>
              </span>
            </div>
          </div>

          {/* Direct End-of-Day Manual Daily Total Income Bar inside Monthly Ledger */}
          <form
            onSubmit={handleSaveLedgerEntry}
            className="theme-surface-alt border theme-border rounded-lg p-3 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end text-xs"
          >
            <div className="md:col-span-3">
              <label className="block font-semibold text-slate-700 mb-1">
                Daily Date
              </label>
              <input
                type="date"
                required
                value={ledgerDateInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setLedgerDateInput(val);
                  if (val.length >= 7) {
                    setSelectedDate(val);
                    setSelectedMonth(val.slice(0, 7));
                  }
                }}
                className="w-full px-2.5 py-1.5 rounded-md bg-white border border-slate-300 font-mono text-slate-900"
              />
            </div>
            <div className="md:col-span-3">
              <label className="block font-semibold text-slate-700 mb-1">
                Daily Total Income (৳)
              </label>
              <input
                type="number"
                min={0}
                required
                value={ledgerIncomeInput}
                onChange={(e) => setLedgerIncomeInput(e.target.value)}
                placeholder="e.g. 4500"
                className="w-full px-2.5 py-1.5 rounded-md bg-white border border-slate-300 font-mono font-bold text-slate-900"
              />
            </div>
            <div className="md:col-span-4">
              <label className="block font-semibold text-slate-700 mb-1">
                Note (e.g. Station lag / Cash box count)
              </label>
              <input
                type="text"
                value={ledgerNoteInput}
                onChange={(e) => setLedgerNoteInput(e.target.value)}
                placeholder="Optional note if station/hour missed"
                className="w-full px-2.5 py-1.5 rounded-md bg-white border border-slate-300 text-slate-900"
              />
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={busy}
                className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md theme-accent-bg font-bold whitespace-nowrap disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                Save Income
              </button>
            </div>
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="theme-surface-alt border-b theme-border text-slate-600">
              <tr>
                <th className="py-2.5 px-4">Date</th>
                <th className="py-2.5 px-4 text-right">Auto Total</th>
                <th className="py-2.5 px-4 text-right">Final Daily Total</th>
                <th className="py-2.5 px-4 text-right">MD Abdul Wazed (40%)</th>
                <th className="py-2.5 px-4 text-right">Rifat Primex (30%)</th>
                <th className="py-2.5 px-4 text-right">Sojib primex (30%)</th>
                <th className="py-2.5 px-4">Note / Status</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {monthlySummary.dailyRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    No sales or business day records found for {selectedMonth}. Enter a date and daily total income above.
                  </td>
                </tr>
              ) : (
                monthlySummary.dailyRows.map((row) => {
                  const isEditingThisRow = editingRowDate === row.businessDate;
                  const liveFinal = isEditingThisRow
                    ? Math.max(0, Math.round(Number(rowTotalInput) || 0))
                    : row.finalNetSales;
                  const rowShares = calculateOwnerShares(liveFinal);
                  const isCurrent = row.businessDate === selectedDate;
                  return (
                    <tr
                      key={row.businessDate}
                      className={
                        isEditingThisRow
                          ? 'bg-amber-50/60'
                          : isCurrent
                          ? 'bg-blue-50/60'
                          : 'hover:bg-slate-50'
                      }
                    >
                      <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedDate(row.businessDate);
                            setLedgerDateInput(row.businessDate);
                            setEditingRowDate(row.businessDate);
                            setRowTotalInput(String(row.finalNetSales));
                            setRowNoteInput(row.adjustmentNote || '');
                          }}
                          title="Click to edit this date's daily income"
                          className="inline-flex items-center gap-1.5 hover:underline text-left"
                        >
                          <span>{row.businessDate}</span>
                          <Edit3 className="w-3 h-3 text-slate-400" />
                        </button>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-600">
                        {formatBDT(row.calculatedNetSales)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900">
                        {isEditingThisRow ? (
                          <input
                            type="number"
                            min={0}
                            autoFocus
                            value={rowTotalInput}
                            onChange={(e) => setRowTotalInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleSaveRowEdit(row.businessDate);
                              } else if (e.key === 'Escape') {
                                setEditingRowDate(null);
                              }
                            }}
                            className="w-28 px-2 py-1 rounded bg-white border border-blue-500 text-right font-mono font-bold text-slate-900"
                          />
                        ) : (
                          formatBDT(row.finalNetSales)
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-semibold text-blue-700">
                        {formatBDT(rowShares[0]?.amount || 0)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-800">
                        {formatBDT(rowShares[1]?.amount || 0)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-800">
                        {formatBDT(rowShares[2]?.amount || 0)}
                      </td>
                      <td className="py-2.5 px-4">
                        {isEditingThisRow ? (
                          <input
                            type="text"
                            value={rowNoteInput}
                            onChange={(e) => setRowNoteInput(e.target.value)}
                            placeholder="Optional note"
                            className="w-full min-w-[130px] px-2 py-1 rounded bg-white border border-slate-300 text-slate-900"
                          />
                        ) : row.isManuallyEdited ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-semibold">
                            Edited{row.adjustmentNote ? `: ${row.adjustmentNote}` : ''}
                          </span>
                        ) : (
                          <span className="text-slate-500">Auto</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {isEditingThisRow ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleSaveRowEdit(row.businessDate)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold disabled:opacity-50"
                            >
                              <Check className="w-3 h-3" />
                              Save
                            </button>
                            {row.isManuallyEdited && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleResetDailyTotal(row.businessDate)}
                                title="Reset to Auto"
                                className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700"
                              >
                                <RotateCcw className="w-3 h-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setEditingRowDate(null)}
                              title="Cancel"
                              className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-600"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedDate(row.businessDate);
                              setLedgerDateInput(row.businessDate);
                              setEditingRowDate(row.businessDate);
                              setRowTotalInput(String(row.finalNetSales));
                              setRowNoteInput(row.adjustmentNote || '');
                            }}
                            className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold"
                          >
                            Edit
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
