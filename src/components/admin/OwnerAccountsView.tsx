import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  Plus,
  Trash2,
  Upload,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { calculateOwnerShares } from '../../lib/defaults';
import {
  buildLifetimeOwnerSummary,
  buildMonthlyOwnerSummary,
  importOwnerLedgerEntries,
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
  const [ledgerScope, setLedgerScope] = useState<'ALL' | 'MONTH'>('ALL');
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const selectedDayRecord = useMemo(
    () => businessDays.find((d) => d.businessDate === selectedDate),
    [businessDays, selectedDate]
  );

  const selectedDayManualTotal = useMemo(
    () =>
      typeof selectedDayRecord?.manualDailyTotal === 'number'
        ? Math.max(0, Math.round(selectedDayRecord.manualDailyTotal))
        : 0,
    [selectedDayRecord]
  );

  const hasSavedManualEntry = typeof selectedDayRecord?.manualDailyTotal === 'number';

  const [dailyTotalInput, setDailyTotalInput] = useState<string>(
    hasSavedManualEntry ? String(selectedDayManualTotal) : ''
  );
  const [noteInput, setNoteInput] = useState<string>(selectedDayRecord?.manualAdjustmentNote || '');
  const [confirmTopDelete, setConfirmTopDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Quick manual entry directly inside Ledger Breakdown header
  const [ledgerDateInput, setLedgerDateInput] = useState<string>(today);
  const [ledgerIncomeInput, setLedgerIncomeInput] = useState<string>('');
  const [ledgerNoteInput, setLedgerNoteInput] = useState<string>('');

  // Inline table row editor inside Ledger Breakdown table (editable Date + Price + Note)
  const [editingRowDate, setEditingRowDate] = useState<string | null>(null);
  const [rowDateInput, setRowDateInput] = useState<string>('');
  const [rowTotalInput, setRowTotalInput] = useState<string>('');
  const [rowNoteInput, setRowNoteInput] = useState<string>('');
  const [confirmDeleteDate, setConfirmDeleteDate] = useState<string | null>(null);

  useEffect(() => {
    setConfirmTopDelete(false);
    setDailyTotalInput(
      typeof selectedDayRecord?.manualDailyTotal === 'number'
        ? String(Math.max(0, Math.round(selectedDayRecord.manualDailyTotal)))
        : ''
    );
    setNoteInput(selectedDayRecord?.manualAdjustmentNote || '');
  }, [selectedDate, selectedDayRecord?.manualDailyTotal, selectedDayRecord?.manualAdjustmentNote]);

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

  const lifetimeSummary = useMemo(
    () => buildLifetimeOwnerSummary(businessDays),
    [businessDays]
  );

  const visibleRows = useMemo(
    () => (ledgerScope === 'ALL' ? lifetimeSummary.allDailyRows : monthlySummary.dailyRows),
    [ledgerScope, lifetimeSummary.allDailyRows, monthlySummary.dailyRows]
  );

  const visibleTotalNet = useMemo(
    () => (ledgerScope === 'ALL' ? lifetimeSummary.lifetimeTotalNet : monthlySummary.monthlyTotalNet),
    [ledgerScope, lifetimeSummary.lifetimeTotalNet, monthlySummary.monthlyTotalNet]
  );

  const dailyShares = useMemo(
    () => calculateOwnerShares(selectedDayManualTotal),
    [selectedDayManualTotal]
  );

  const monthlyShares = useMemo(
    () => calculateOwnerShares(monthlySummary.monthlyTotalNet),
    [monthlySummary.monthlyTotalNet]
  );

  const lifetimeShares = useMemo(
    () => calculateOwnerShares(lifetimeSummary.lifetimeTotalNet),
    [lifetimeSummary.lifetimeTotalNet]
  );

  const handleSaveDailyTotal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      setErrorMsg('Please select a valid date (YYYY-MM-DD).');
      return;
    }
    setStatusMsg('');
    setErrorMsg('');
    const amount = Math.max(0, Math.round(Number(dailyTotalInput) || 0));
    setBusy(true);
    try {
      await updateDailyTotalOverride({
        businessDate: selectedDate,
        dailyTotal: amount,
        note: noteInput.trim(),
        existingRecord: selectedDayRecord,
      });
      setStatusMsg(
        `Saved daily total ${formatBDT(amount)} for ${selectedDate} permanently to cloud ledger.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save daily total.');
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
        existingRecord: businessDays.find((d) => d.businessDate === ledgerDateInput),
      });
      setSelectedDate(ledgerDateInput);
      setSelectedMonth(ledgerDateInput.slice(0, 7));
      setLedgerIncomeInput('');
      setLedgerNoteInput('');
      setStatusMsg(
        `Added ${ledgerDateInput} daily income: ${formatBDT(amount)}. Saved permanently & divided 40% / 30% / 30%.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save daily income.');
    } finally {
      setBusy(false);
    }
  };

  const beginRowEdit = (row: {
    businessDate: string;
    finalNetSales: number;
    adjustmentNote: string;
  }) => {
    setConfirmDeleteDate(null);
    setEditingRowDate(row.businessDate);
    setRowDateInput(row.businessDate);
    setRowTotalInput(String(row.finalNetSales));
    setRowNoteInput(row.adjustmentNote || '');
  };

  const handleSaveRowEdit = async (originalBusinessDate: string) => {
    const cleanNewDate = rowDateInput.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanNewDate)) {
      setErrorMsg('Please select a valid date (YYYY-MM-DD) for this row.');
      return;
    }
    setStatusMsg('');
    setErrorMsg('');
    const amount = Math.max(0, Math.round(Number(rowTotalInput) || 0));
    setBusy(true);
    try {
      await updateDailyTotalOverride({
        previousBusinessDate: originalBusinessDate,
        businessDate: cleanNewDate,
        dailyTotal: amount,
        note: rowNoteInput.trim(),
        existingRecord: businessDays.find((d) => d.businessDate === cleanNewDate),
      });
      setSelectedDate(cleanNewDate);
      setSelectedMonth(cleanNewDate.slice(0, 7));
      setEditingRowDate(null);
      setStatusMsg(
        cleanNewDate !== originalBusinessDate
          ? `Updated entry from ${originalBusinessDate} to ${cleanNewDate} with ${formatBDT(amount)}.`
          : `Updated ${cleanNewDate} total income to ${formatBDT(amount)}. Owner shares recalculated.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update ledger row.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRow = async (targetDate: string) => {
    setStatusMsg('');
    setErrorMsg('');
    setBusy(true);
    try {
      await updateDailyTotalOverride({
        businessDate: targetDate,
        deleteEntry: true,
      });
      if (editingRowDate === targetDate) setEditingRowDate(null);
      setConfirmDeleteDate(null);
      setConfirmTopDelete(false);
      setStatusMsg(`Removed ${targetDate} from Owner Ledger.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove ledger entry.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportOwnerLedger = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      totalSavedDays: lifetimeSummary.totalSavedDays,
      lifetimeTotalNet: lifetimeSummary.lifetimeTotalNet,
      entries: lifetimeSummary.allDailyRows.map((r) => ({
        businessDate: r.businessDate,
        dailyTotal: r.finalNetSales,
        note: r.adjustmentNote,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anowara-owner-ledger-${getTodayDateStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg(`Downloaded backup of ${lifetimeSummary.totalSavedDays} saved day(s).`);
  };

  const handleImportOwnerLedger = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setStatusMsg('');
    setErrorMsg('');
    setBusy(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        entries?: { businessDate: string; dailyTotal: number; note?: string }[];
        businessDays?: { businessDate: string; manualDailyTotal?: number; manualAdjustmentNote?: string }[];
      };
      const entries = Array.isArray(parsed.entries)
        ? parsed.entries
        : Array.isArray(parsed.businessDays)
        ? parsed.businessDays
            .filter((d) => typeof d.manualDailyTotal === 'number')
            .map((d) => ({
              businessDate: d.businessDate,
              dailyTotal: Number(d.manualDailyTotal) || 0,
              note: d.manualAdjustmentNote || '',
            }))
        : [];
      const count = await importOwnerLedgerEntries(entries);
      setLedgerScope('ALL');
      setStatusMsg(`Restored ${count} owner income entries into permanent cloud storage.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to restore owner ledger JSON.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Date/Month Filters */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900">
            Owner Accounts &amp; Profit Division (40% / 30% / 30%)
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Lifetime manual income ledger saved permanently in cloud storage across all dates &amp; devices.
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
              onChange={(e) => {
                setSelectedMonth(e.target.value);
                setLedgerScope('MONTH');
              }}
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

      {/* 3 Owner Profile Cards (Daily + Monthly + Lifetime Total) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {dailyShares.map((dShare, idx) => {
          const mShare = monthlyShares[idx];
          const lShare = lifetimeShares[idx];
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
                  <div className="font-mono text-lg font-extrabold text-slate-900 mt-1">
                    {formatBDT(dShare.amount)}
                  </div>
                </div>
                <div className="theme-surface-alt border theme-border rounded-lg p-3">
                  <div className="text-[11px] text-slate-500 font-medium">
                    Monthly ({selectedMonth})
                  </div>
                  <div className="font-mono text-lg font-extrabold theme-accent-text mt-1">
                    {formatBDT(mShare?.amount || 0)}
                  </div>
                </div>
                <div className="col-span-2 bg-emerald-50/70 border border-emerald-200 rounded-lg px-3 py-2 flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-emerald-900">
                    Lifetime Total ({lifetimeSummary.totalSavedDays} days)
                  </span>
                  <span className="font-mono text-base font-extrabold text-emerald-800">
                    {formatBDT(lShare?.amount || 0)}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Add End-of-Day / Past Sales Manual Entry Form */}
      <form
        onSubmit={handleSaveDailyTotal}
        className="theme-surface border theme-border rounded-xl p-5 shadow-sm space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b theme-border pb-3">
          <div className="flex items-center gap-2">
            <Edit3 className="w-4 h-4 theme-accent-text" />
            <div>
              <h3 className="font-display font-bold text-base text-slate-900">
                Add End-of-Day Income ({selectedDate})
              </h3>
              <p className="text-xs text-slate-500">
                Enter your final daily total manually at the end of the day or for any past date. Saved permanently across all updates.
                {hasSavedManualEntry ? (
                  <span className="ml-2 text-emerald-700 font-semibold">
                    (Saved: {formatBDT(selectedDayManualTotal)})
                  </span>
                ) : (
                  <span className="ml-2 text-slate-600 font-semibold">(Not entered yet)</span>
                )}
              </p>
            </div>
          </div>

          {hasSavedManualEntry &&
            (confirmTopDelete ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleDeleteRow(selectedDate)}
                  className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-xs font-semibold text-white disabled:opacity-50"
                >
                  Confirm Remove ({selectedDate})
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmTopDelete(false)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmTopDelete(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remove Entry
              </button>
            ))}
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
              Note (Optional)
            </label>
            <input
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="e.g. End of day cash count / Previous day"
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

      {/* Lifetime & Monthly Overview & Day-by-Day Table */}
      <div className="theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
        <div className="px-5 py-4 border-b theme-border space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Wallet className="w-4 h-4 theme-accent-text" />
              <span className="font-display font-bold text-base text-slate-900">
                {ledgerScope === 'ALL'
                  ? `Lifetime Saved Ledger Breakdown (All Months)`
                  : `Monthly Ledger Breakdown (${selectedMonth})`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
              <span>
                Entries:{' '}
                <strong className="font-mono text-slate-800">
                  {visibleRows.length} day(s)
                </strong>
              </span>
              <span>
                Total:{' '}
                <strong className="font-mono text-sm theme-accent-text">
                  {formatBDT(visibleTotalNet)}
                </strong>
              </span>
              <button
                type="button"
                onClick={handleExportOwnerLedger}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold"
              >
                <Download className="w-3.5 h-3.5" />
                Backup JSON
              </button>
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold"
              >
                <Upload className="w-3.5 h-3.5" />
                Restore JSON
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportOwnerLedger}
                className="hidden"
              />
            </div>
          </div>

          {/* All Months & Lifetime Quick Switcher */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setLedgerScope('ALL')}
              className={`px-3 py-1.5 rounded-lg font-semibold border transition-colors ${
                ledgerScope === 'ALL'
                  ? 'theme-accent-bg border-transparent shadow-sm'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              All Time ({lifetimeSummary.totalSavedDays}d • {formatBDT(lifetimeSummary.lifetimeTotalNet)})
            </button>
            {lifetimeSummary.months.map((m) => {
              const active = ledgerScope === 'MONTH' && selectedMonth === m.monthKey;
              return (
                <button
                  key={m.monthKey}
                  type="button"
                  onClick={() => {
                    setSelectedMonth(m.monthKey);
                    setLedgerScope('MONTH');
                  }}
                  className={`px-3 py-1.5 rounded-lg font-mono font-semibold border transition-colors ${
                    active
                      ? 'theme-accent-bg border-transparent shadow-sm'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {m.monthKey} ({m.daysCount}d • {formatBDT(m.totalNet)})
                </button>
              );
            })}
          </div>

          {/* Direct End-of-Day Manual Daily Total Income Bar inside Ledger */}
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
                Note (Optional)
              </label>
              <input
                type="text"
                value={ledgerNoteInput}
                onChange={(e) => setLedgerNoteInput(e.target.value)}
                placeholder="End of day manual entry note"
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
                <th className="py-2.5 px-4 text-right">Daily Income</th>
                <th className="py-2.5 px-4 text-right">MD Abdul Wazed (40%)</th>
                <th className="py-2.5 px-4 text-right">Rifat Primex (30%)</th>
                <th className="py-2.5 px-4 text-right">Sojib primex (30%)</th>
                <th className="py-2.5 px-4">Note</th>
                <th className="py-2.5 px-4 text-right">Edit / Delete</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    {ledgerScope === 'ALL'
                      ? 'No manual income entries saved yet. Use the date & amount box above at the end of the day to save your first entry.'
                      : `No manual income added for ${selectedMonth} yet. Click "All Time" above or add a date below.`}
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => {
                  const isEditingThisRow = editingRowDate === row.businessDate;
                  const liveFinal = isEditingThisRow
                    ? Math.max(0, Math.round(Number(rowTotalInput) || 0))
                    : row.finalNetSales;
                  const rowShares = calculateOwnerShares(liveFinal);
                  const isCurrent = row.businessDate === selectedDate;
                  const isConfirmingDelete = confirmDeleteDate === row.businessDate;

                  return (
                    <tr
                      key={row.businessDate}
                      className={
                        isEditingThisRow
                          ? 'bg-amber-50/70'
                          : isCurrent
                          ? 'bg-blue-50/60'
                          : 'hover:bg-slate-50'
                      }
                    >
                      <td className="py-2.5 px-4 font-mono font-semibold text-slate-900">
                        {isEditingThisRow ? (
                          <input
                            type="date"
                            value={rowDateInput}
                            onChange={(e) => setRowDateInput(e.target.value)}
                            className="px-2 py-1 rounded bg-white border border-blue-500 font-mono text-slate-900"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => beginRowEdit(row)}
                            title="Click to edit date & price"
                            className="inline-flex items-center gap-1.5 hover:underline text-left"
                          >
                            <span>{row.businessDate}</span>
                            <Edit3 className="w-3 h-3 text-slate-400" />
                          </button>
                        )}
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
                          <button
                            type="button"
                            onClick={() => beginRowEdit(row)}
                            title="Click to edit price"
                            className="hover:underline font-mono font-bold text-slate-900"
                          >
                            {formatBDT(row.finalNetSales)}
                          </button>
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
                        ) : row.adjustmentNote ? (
                          <span className="text-slate-700">{row.adjustmentNote}</span>
                        ) : (
                          <span className="text-slate-400">Manual entry</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {isEditingThisRow ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleSaveRowEdit(row.businessDate)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold disabled:opacity-50"
                            >
                              <Check className="w-3 h-3" />
                              Save
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDeleteRow(row.businessDate)}
                              title="Delete this entry"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-semibold"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingRowDate(null)}
                              title="Cancel"
                              className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-600"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : isConfirmingDelete ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleDeleteRow(row.businessDate)}
                              className="px-2 py-1 rounded bg-red-600 hover:bg-red-500 text-white font-bold disabled:opacity-50"
                            >
                              Confirm Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteDate(null)}
                              className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-600 font-semibold"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => beginRowEdit(row)}
                              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteDate(row.businessDate)}
                              title="Remove wrong entry"
                              className="p-1.5 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-red-700"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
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
