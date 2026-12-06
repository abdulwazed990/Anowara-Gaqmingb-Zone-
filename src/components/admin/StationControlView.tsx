import React, { useState } from 'react';
import { BellOff, Pause, Play, Printer, Square, Wrench } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  acknowledgeStationAlarm,
  extendStationSession,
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
    publicSettings,
    adminSettings,
    staffProfile,
    nowMs,
  } = useApp();
  const [printToken, setPrintToken] = useState<Booking | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  const handleAction = async (fn: () => Promise<unknown>) => {
    setErrorMsg('');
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

      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs font-medium text-red-700">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
        {stations.map((st) => {
          const booking = bookings.find((b) => b.id === st.currentBookingId);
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

                    {st.status !== 'COMPLETED' ? (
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
                        className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold"
                      >
                        <Square className="w-3.5 h-3.5" />
                        Stop Session
                      </button>
                    ) : (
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
