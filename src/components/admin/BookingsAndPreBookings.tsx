import React, { useMemo, useState } from 'react';
import { CalendarClock, Check, Play, Printer, Search, XCircle } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  acceptPreBooking,
  reschedulePreBooking,
  startStationSession,
  updatePreBookingStatus,
} from '../../lib/firestoreService';
import { formatBDT, formatDurationText, TIME_SLOTS_LIST } from '../../lib/utils';
import type { Booking } from '../../types';
import { PrintModal } from '../PrintModal';

export const BookingsAndPreBookings: React.FC<{
  mode: 'ALL_BOOKINGS' | 'PREBOOKINGS';
  onGoToStations: () => void;
}> = ({ mode, onGoToStations }) => {
  const {
    bookings,
    stations,
    games,
    availabilitySlots,
    publicSettings,
    adminSettings,
    staffProfile,
  } = useApp();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [printToken, setPrintToken] = useState<Booking | null>(null);

  const [acceptTarget, setAcceptTarget] = useState<Booking | null>(null);
  const [depositInput, setDepositInput] = useState('0');

  const [reschedTarget, setReschedTarget] = useState<Booking | null>(null);
  const [reschedStationId, setReschedStationId] = useState('station_01');
  const [reschedDate, setReschedDate] = useState('');
  const [reschedSlot, setReschedSlot] = useState('16:00');

  const filteredBookings = useMemo(() => {
    return bookings
      .filter((b) => {
        if (mode === 'PREBOOKINGS' && b.source !== 'ONLINE_PREBOOKING') return false;
        if (statusFilter !== 'ALL' && b.status !== statusFilter) return false;
        if (search.trim()) {
          const q = search.toLowerCase();
          return (
            b.customerName.toLowerCase().includes(q) ||
            b.customerPhone.toLowerCase().includes(q) ||
            b.bookingCode.toLowerCase().includes(q) ||
            b.tokenNumber.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => (b.bookingDate + b.startTimeSlot).localeCompare(a.bookingDate + a.startTimeSlot));
  }, [bookings, mode, statusFilter, search]);

  const handleConfirmAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!acceptTarget || !staffProfile) return;
    setErrorMsg('');
    setSuccessMsg('');
    try {
      await acceptPreBooking(
        acceptTarget,
        availabilitySlots,
        Math.max(0, Number(depositInput) || 0),
        staffProfile.email,
        staffProfile.role
      );
      setSuccessMsg(`Booking ${acceptTarget.bookingCode} confirmed.`);
      setAcceptTarget(null);
      setDepositInput('0');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to confirm booking.');
    }
  };

  const handleReschedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reschedTarget || !staffProfile) return;
    setErrorMsg('');
    setSuccessMsg('');
    const st = stations.find((s) => s.id === reschedStationId);
    if (!st) return;
    try {
      await reschedulePreBooking(
        reschedTarget,
        st.id,
        st.stationNumber,
        reschedDate,
        reschedSlot,
        availabilitySlots,
        staffProfile.email,
        staffProfile.role
      );
      setSuccessMsg(`Rescheduled ${reschedTarget.bookingCode} to ${st.name} on ${reschedDate} at ${reschedSlot}.`);
      setReschedTarget(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Reschedule failed.');
    }
  };

  const handleConvertToSession = async (booking: Booking) => {
    if (!staffProfile) return;
    setErrorMsg('');
    setSuccessMsg('');
    const station = stations.find((s) => s.id === booking.stationId);
    const game = games.find((g) => g.id === booking.gameId) || games[0];
    if (!station || !game) {
      setErrorMsg('Target station or game is unavailable.');
      return;
    }
    try {
      const started = await startStationSession({
        station,
        customerName: booking.customerName,
        customerPhone: booking.customerPhone,
        game,
        durationMinutes: booking.durationMinutes,
        isUnlimited: booking.isUnlimited,
        depositAmount: booking.depositAmount,
        existingBooking: booking,
        publicSettings,
        staffEmail: staffProfile.email,
        actorRole: staffProfile.role,
      });
      setSuccessMsg(`Started active session on ${station.name} for ${booking.customerName}.`);
      setPrintToken(started);
      onGoToStations();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not check in booking.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900">
            {mode === 'PREBOOKINGS' ? 'Online Pre-Bookings Queue' : 'All Gaming Bookings'}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {mode === 'PREBOOKINGS'
              ? 'Review advance requests, confirm deposits, reschedule slots, or convert to live POS sessions.'
              : 'Complete operational history of walk-in POS sessions and online reservations.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, phone, token..."
              className="pl-9 pr-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
          >
            <option value="ALL">All Statuses</option>
            <option value="PENDING">Pending</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="RUNNING">Running</option>
            <option value="PAUSED">Paused</option>
            <option value="COMPLETED">Completed</option>
            <option value="CANCELLED">Cancelled</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>
      </div>

      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-xs font-medium text-emerald-800">
          {successMsg}
        </div>
      )}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs font-medium text-red-700">
          {errorMsg}
        </div>
      )}

      <div className="theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="theme-surface-alt border-b theme-border text-slate-600 uppercase text-[11px]">
              <tr>
                <th className="py-3 px-4">Booking / Token</th>
                <th className="py-3 px-4">Customer</th>
                <th className="py-3 px-4">Station & Game</th>
                <th className="py-3 px-4">Date & Slot</th>
                <th className="py-3 px-4">Duration</th>
                <th className="py-3 px-4 text-right">Deposit / Charge</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredBookings.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    No bookings found matching your filters.
                  </td>
                </tr>
              ) : (
                filteredBookings.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4">
                      <div className="font-mono font-bold text-slate-900">{b.bookingCode}</div>
                      <div className="font-mono text-[11px] theme-accent-text">{b.tokenNumber}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{b.customerName}</div>
                      <div className="text-slate-500">{b.customerPhone}</div>
                      {b.specialRequest && (
                        <div className="text-[11px] text-amber-700 mt-0.5 max-w-[180px] truncate">
                          Note: {b.specialRequest}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-800">
                        Station 0{b.stationNumber || 1}
                      </div>
                      <div className="text-slate-500">{b.gameName}</div>
                    </td>
                    <td className="py-3 px-4 font-mono">
                      <div className="text-slate-800">{b.bookingDate}</div>
                      <div className="text-slate-500">{b.startTimeSlot}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      {formatDurationText(b.durationMinutes, b.isUnlimited)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono">
                      <div className="text-slate-900 font-semibold">{formatBDT(b.gamingCharge)}</div>
                      {b.depositAmount > 0 && (
                        <div className="text-emerald-700 text-[11px] font-medium">
                          Dep: {formatBDT(b.depositAmount)}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 font-semibold">
                      <span
                        className={
                          b.status === 'PENDING'
                            ? 'text-amber-700'
                            : b.status === 'CONFIRMED'
                            ? 'theme-accent-text'
                            : b.status === 'RUNNING'
                            ? 'text-emerald-700'
                            : b.status === 'COMPLETED'
                            ? 'text-slate-600'
                            : 'text-red-600'
                        }
                      >
                        {b.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {b.status === 'PENDING' && (
                          <>
                            <button
                              onClick={() => {
                                setAcceptTarget(b);
                                setDepositInput(String(b.depositAmount || 0));
                              }}
                              title="Accept & Confirm Deposit"
                              className="p-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => {
                                setReschedTarget(b);
                                setReschedStationId(b.stationId);
                                setReschedDate(b.bookingDate);
                                setReschedSlot(b.startTimeSlot);
                              }}
                              title="Reschedule"
                              className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
                            >
                              <CalendarClock className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() =>
                                staffProfile &&
                                updatePreBookingStatus(b, 'REJECTED', staffProfile.email, staffProfile.role)
                              }
                              title="Reject"
                              className="p-1.5 rounded border border-red-200 bg-white text-red-600 hover:bg-red-50"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}

                        {b.status === 'CONFIRMED' && (
                          <>
                            <button
                              onClick={() => handleConvertToSession(b)}
                              title="Check-In & Start Session"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded theme-accent-bg font-semibold whitespace-nowrap"
                            >
                              <Play className="w-3 h-3" />
                              Start
                            </button>
                            <button
                              onClick={() => {
                                setReschedTarget(b);
                                setReschedStationId(b.stationId);
                                setReschedDate(b.bookingDate);
                                setReschedSlot(b.startTimeSlot);
                              }}
                              title="Reschedule"
                              className="p-1.5 rounded border border-slate-300 bg-white text-slate-700"
                            >
                              <CalendarClock className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() =>
                                staffProfile &&
                                updatePreBookingStatus(b, 'CANCELLED', staffProfile.email, staffProfile.role)
                              }
                              title="Cancel Booking"
                              className="p-1.5 rounded border border-red-200 bg-white text-red-600"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}

                        <button
                          onClick={() => setPrintToken(b)}
                          title="Print Token"
                          className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
                        >
                          <Printer className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {acceptTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmAccept}
            className="theme-surface border theme-border rounded-xl p-6 max-w-md w-full space-y-4 shadow-xl"
          >
            <h3 className="font-display font-bold text-lg text-slate-900">
              Confirm Booking {acceptTarget.bookingCode}
            </h3>
            <p className="text-xs text-slate-500">
              {acceptTarget.customerName} · Station 0{acceptTarget.stationNumber} ·{' '}
              {acceptTarget.bookingDate} at {acceptTarget.startTimeSlot}
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Advance Deposit Received (৳, optional)
              </label>
              <input
                type="number"
                min={0}
                value={depositInput}
                onChange={(e) => setDepositInput(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 font-mono"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAcceptTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                Confirm Booking
              </button>
            </div>
          </form>
        </div>
      )}

      {reschedTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleReschedule}
            className="theme-surface border theme-border rounded-xl p-6 max-w-md w-full space-y-4 shadow-xl"
          >
            <h3 className="font-display font-bold text-lg text-slate-900">
              Reschedule {reschedTarget.bookingCode}
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Station</label>
              <select
                value={reschedStationId}
                onChange={(e) => setReschedStationId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
              >
                {stations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.consoleModel})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Date</label>
                <input
                  type="date"
                  value={reschedDate}
                  onChange={(e) => setReschedDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Time Slot</label>
                <select
                  value={reschedSlot}
                  onChange={(e) => setReschedSlot(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
                >
                  {TIME_SLOTS_LIST.map((slot) => (
                    <option key={slot} value={slot}>
                      {slot}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReschedTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold"
              >
                Save Schedule
              </button>
            </div>
          </form>
        </div>
      )}

      {printToken && (
        <PrintModal
          mode="TOKEN"
          booking={printToken}
          publicSettings={publicSettings}
          defaultPaperSize={adminSettings.defaultPaperSize}
          onClose={() => setPrintToken(null)}
        />
      )}
    </div>
  );
};
