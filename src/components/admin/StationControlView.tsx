import React, { useState } from 'react';
import {
  ArrowLeftRight,
  BellOff,
  CheckCircle2,
  Pause,
  Play,
  Printer,
  Square,
  Wrench,
} from 'lucide-react';
import { useApp, useNowMs } from '../../context/AppContext';
import {
  acknowledgeStationAlarm,
  completeAndFreeStationNoRefund,
  extendStationSession,
  moveActiveStation,
  pauseStationSession,
  resumeStationSession,
  stopStationForCheckout,
  toggleStationMaintenance,
} from '../../lib/firestoreService';
import {
  calculateBillableGamingCharge,
  formatBDT,
  formatClockTime,
  formatCountdownMs,
  formatDurationText,
  getStationTimerState,
} from '../../lib/utils';
import type { Booking } from '../../types';
import { CRASH_BUFFER_MINUTES } from '../../lib/defaults';
import { PrintModal } from '../PrintModal';

export const StationControlView: React.FC<{ onGoToPos: () => void }> = ({ onGoToPos }) => {
  const {
    stations,
    bookings,
    invoices,
    publicSettings,
    adminSettings,
    staffProfile,
  } = useApp();
  const nowMs = useNowMs();
  const [printToken, setPrintToken] = useState<Booking | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [movingStationId, setMovingStationId] = useState<string | null>(null);
  const [finishingStationId, setFinishingStationId] = useState<string | null>(null);

  const handleAction = async (fn: () => Promise<unknown>) => {
    setErrorMsg('');
    setStatusMsg('');
    try {
      await fn();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Station action failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900">
            Six PlayStation Station Management
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Live database-backed countdowns, session controls, extensions, and completion alerts.
          </p>
        </div>
        <button
          onClick={onGoToPos}
          className="px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold transition-colors whitespace-nowrap shadow-sm"
        >
          Start Session in POS
        </button>
      </div>

      {statusMsg && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-xs font-medium text-emerald-800">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs font-medium text-red-700">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
        {stations.map((st) => {
          const booking = bookings.find((b) => b.id === st.currentBookingId);
          const masterInvoice = booking
            ? invoices.find(
                (inv) => inv.bookingId === booking.id && inv.paymentStatus !== 'REFUNDED'
              )
            : undefined;
          const paidGamingAmount =
            booking?.prepaidGamingAmount || masterInvoice?.gamingCharge || 0;
          const timer = getStationTimerState(st, nowMs);
          const isAutoExpired = st.status === 'RUNNING' && !st.isUnlimited && timer.isTimeCompleted;
          const isOccupied =
            !isAutoExpired &&
            (st.status === 'RUNNING' || st.status === 'PAUSED' || st.status === 'COMPLETED');
          const isTimeCompleted = timer.isTimeCompleted && !isAutoExpired;

          const liveCharge = isOccupied
            ? calculateBillableGamingCharge(
                timer.elapsedActiveMs,
                st.bookedDurationMinutes,
                st.isUnlimited,
                publicSettings.halfHourRate,
                publicSettings.hourlyRate,
                adminSettings.billingRoundingPolicy
              )
            : 0;

          const freeTargets = stations.filter((cand) => {
            if (cand.id === st.id) return false;
            if (cand.status === 'AVAILABLE') return true;
            if (cand.status === 'RUNNING' && !cand.isUnlimited) {
              return getStationTimerState(cand, nowMs).isTimeCompleted;
            }
            return false;
          });

          return (
            <div
              key={st.id}
              className={`rounded-xl p-5 border flex flex-col justify-between gap-4 transition-colors ${
                isTimeCompleted
                  ? 'bg-red-50 border-red-400 shadow-md'
                  : 'theme-surface theme-border shadow-sm'
              }`}
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display font-bold text-lg text-slate-900">{st.name}</h3>
                    <div className="text-xs text-slate-500">
                      {st.consoleModel} · {st.displaySpec}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-bold tracking-wide whitespace-nowrap ${
                      isTimeCompleted
                        ? 'text-red-600'
                        : st.status === 'AVAILABLE' || isAutoExpired
                        ? 'text-emerald-700'
                        : st.status === 'RUNNING'
                        ? 'theme-accent-text'
                        : st.status === 'PAUSED'
                        ? 'text-amber-700'
                        : 'text-slate-600'
                    }`}
                  >
                    {isTimeCompleted
                      ? 'TIME COMPLETED'
                      : isAutoExpired
                      ? 'AVAILABLE'
                      : st.status}
                  </span>
                </div>

                <div className="theme-surface-alt border theme-border rounded-lg p-3.5 space-y-2 text-xs tabular-nums">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Current Player</span>
                    <span className="font-semibold text-slate-900">
                      {isOccupied ? booking?.customerName || '—' : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Selected Game</span>
                    <span className="text-slate-800 truncate max-w-[170px]">
                      {isOccupied ? st.selectedGameName || '—' : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Start Time</span>
                    <span className="font-mono text-slate-800">
                      {isOccupied && st.startedAtMs ? formatClockTime(st.startedAtMs) : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Booked Duration</span>
                    <span className="text-slate-800">
                      {isOccupied
                        ? st.isUnlimited
                          ? 'Unlimited'
                          : `${formatDurationText(st.bookedDurationMinutes, false)} (+${CRASH_BUFFER_MINUTES}m)`
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center pt-1.5 border-t theme-border">
                    <span className="text-slate-500">
                      {st.isUnlimited ? 'Elapsed Time' : 'Remaining Time'}
                    </span>
                    <span
                      className={`font-mono text-base font-bold ${
                        isTimeCompleted ? 'text-red-600' : 'text-slate-900'
                      }`}
                    >
                      {isOccupied
                        ? st.isUnlimited
                          ? formatCountdownMs(timer.elapsedActiveMs)
                          : formatCountdownMs(timer.remainingMs)
                        : '00:00:00'}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-slate-500">Total Charge</span>
                    <span className="font-mono text-sm font-bold theme-accent-text">
                      {formatBDT(liveCharge)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Booking Status</span>
                    <span className="text-slate-800 font-medium">
                      {isOccupied ? booking?.status || 'AVAILABLE' : 'AVAILABLE'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                {isTimeCompleted && !st.alarmAcknowledged && staffProfile && (
                  <button
                    onClick={() =>
                      handleAction(() =>
                        acknowledgeStationAlarm(st, staffProfile.email, staffProfile.role)
                      )
                    }
                    className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold"
                  >
                    <BellOff className="w-4 h-4" />
                    Acknowledge Alarm
                  </button>
                )}

                {isOccupied && staffProfile ? (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-2 gap-2">
                      {st.status === 'RUNNING' && (
                        <button
                          onClick={() =>
                            handleAction(() =>
                              pauseStationSession(st, staffProfile.email, staffProfile.role)
                            )
                          }
                          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 text-xs font-semibold hover:bg-amber-100"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          Pause
                        </button>
                      )}
                      {st.status === 'PAUSED' && (
                        <button
                          onClick={() =>
                            handleAction(() =>
                              resumeStationSession(st, staffProfile.email, staffProfile.role)
                            )
                          }
                          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Resume
                        </button>
                      )}
                      <button
                        onClick={() =>
                          handleAction(() =>
                            extendStationSession(
                              st,
                              booking,
                              30,
                              publicSettings,
                              staffProfile.email,
                              staffProfile.role
                            )
                          )
                        }
                        className="py-2 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold"
                      >
                        Extend +30m
                      </button>

                      {st.status !== 'COMPLETED' && (
                        <button
                          type="button"
                          onClick={() => {
                            setMovingStationId((prev) => (prev === st.id ? null : st.id));
                            setFinishingStationId(null);
                          }}
                          className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border text-xs font-semibold ${
                            movingStationId === st.id
                              ? 'border-blue-600 bg-blue-50 text-blue-700'
                              : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <ArrowLeftRight className="w-3.5 h-3.5" />
                          Change Station
                        </button>
                      )}

                      {paidGamingAmount > 0 && st.status !== 'COMPLETED' && (
                        <button
                          type="button"
                          onClick={() => {
                            setFinishingStationId((prev) => (prev === st.id ? null : st.id));
                            setMovingStationId(null);
                          }}
                          className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border text-xs font-semibold ${
                            finishingStationId === st.id
                              ? 'border-emerald-700 bg-emerald-700 text-white'
                              : 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Finish Early (No Refund)
                        </button>
                      )}

                      {st.status !== 'COMPLETED' && paidGamingAmount === 0 && (
                        <button
                          onClick={() =>
                            handleAction(() =>
                              stopStationForCheckout(
                                st,
                                publicSettings,
                                adminSettings,
                                staffProfile.email,
                                staffProfile.role
                              )
                            )
                          }
                          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border border-red-300 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold"
                        >
                          <Square className="w-3.5 h-3.5" />
                          Stop Session
                        </button>
                      )}

                      {st.status === 'COMPLETED' && (
                        <button
                          onClick={onGoToPos}
                          className="py-2 px-3 rounded-lg theme-accent-bg text-xs font-semibold"
                        >
                          Checkout in POS
                        </button>
                      )}

                      {booking && (
                        <button
                          onClick={() => setPrintToken(booking)}
                          className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Token
                        </button>
                      )}
                    </div>

                    {movingStationId === st.id && (
                      <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 space-y-2">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-bold text-blue-900">
                            Move {st.name} to FREE station:
                          </span>
                          <button
                            type="button"
                            onClick={() => setMovingStationId(null)}
                            className="text-blue-700 font-semibold hover:underline"
                          >
                            Close
                          </button>
                        </div>
                        {freeTargets.length === 0 ? (
                          <p className="text-[11px] text-slate-600">
                            No free station available right now.
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {freeTargets.map((target) => (
                              <button
                                key={target.id}
                                type="button"
                                disabled={busyId === st.id}
                                onClick={async () => {
                                  setErrorMsg('');
                                  setStatusMsg('');
                                  setBusyId(st.id);
                                  try {
                                    await moveActiveStation(st.id, target.id);
                                    setMovingStationId(null);
                                    setStatusMsg(
                                      `Moved active session from ${st.name} to ${target.name}.`
                                    );
                                  } catch (err) {
                                    setErrorMsg(
                                      err instanceof Error
                                        ? err.message
                                        : 'Could not change station.'
                                    );
                                  } finally {
                                    setBusyId(null);
                                  }
                                }}
                                className="px-2.5 py-1 rounded bg-white border border-blue-300 hover:bg-blue-600 hover:text-white text-blue-900 text-[11px] font-bold transition-colors disabled:opacity-50"
                              >
                                &rarr; Stn 0{target.stationNumber}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {finishingStationId === st.id && (
                      <div className="rounded-lg border border-emerald-300 bg-emerald-50/80 p-3 space-y-2">
                        <div className="text-[11px] text-emerald-950">
                          <strong>Finish Early (No Refund):</strong> Full payment (
                          <span className="font-mono font-bold">
                            {formatBDT(paidGamingAmount || liveCharge)}
                          </span>
                          ) stays retained and {st.name} becomes FREE.
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busyId === st.id}
                            onClick={async () => {
                              setErrorMsg('');
                              setStatusMsg('');
                              setBusyId(st.id);
                              try {
                                const res = await completeAndFreeStationNoRefund(st.id);
                                setFinishingStationId(null);
                                setStatusMsg(
                                  `${st.name} finished early — full charge (${formatBDT(
                                    res.fullCharge
                                  )}) retained (No Refund). Station is now FREE.`
                                );
                              } catch (err) {
                                setErrorMsg(
                                  err instanceof Error
                                    ? err.message
                                    : 'Could not finish station early.'
                                );
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="flex-1 py-1.5 px-2.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-50"
                          >
                            Confirm Free Station
                          </button>
                          <button
                            type="button"
                            onClick={() => setFinishingStationId(null)}
                            className="py-1.5 px-2.5 rounded border border-slate-300 bg-white text-xs font-semibold text-slate-700"
                          >
                            Back
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={onGoToPos}
                      disabled={st.status === 'MAINTENANCE'}
                      className="flex-1 py-2 px-3 rounded-lg theme-accent-bg disabled:opacity-40 text-xs font-semibold"
                    >
                      Start in POS
                    </button>
                    {staffProfile && (
                      <button
                        onClick={() =>
                          handleAction(() =>
                            toggleStationMaintenance(st, staffProfile.email, staffProfile.role)
                          )
                        }
                        title="Toggle Maintenance"
                        className="p-2 rounded-lg border border-slate-300 bg-white hover:border-amber-500 text-slate-600 hover:text-amber-700"
                      >
                        <Wrench className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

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
