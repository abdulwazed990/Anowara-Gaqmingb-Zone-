import React, { useEffect, useState } from 'react';

interface LaunchSplashScreenProps {
  ready: boolean;
  onDone: () => void;
}

export const LaunchSplashScreen: React.FC<LaunchSplashScreenProps> = ({ ready, onDone }) => {
  const [percent, setPercent] = useState(1);
  const [fading, setFading] = useState(false);

  useEffect(() => {
    let rafId = 0;
    let fadeTimer: number | undefined;
    let doneTimer: number | undefined;
    const startedAt = performance.now();
    // Target ~850ms snappy launch (never slow, always shows smooth 1 -> 100 progression)
    const minDurationMs = 850;
    const maxHoldMs = 1300;
    let finished = false;

    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const canFinish = ready || elapsed >= maxHoldMs;

      if (canFinish && elapsed >= minDurationMs) {
        if (!finished) {
          finished = true;
          setPercent(100);
          fadeTimer = window.setTimeout(() => {
            setFading(true);
            doneTimer = window.setTimeout(() => {
              onDone();
            }, 260);
          }, 120);
        }
        return;
      }

      // Smooth cubic ease-out climbing from 1% up toward 94% until ready + minDuration
      const progressRatio = Math.min(1, elapsed / minDurationMs);
      const eased = 1 - Math.pow(1 - progressRatio, 2.4);
      const cap = canFinish ? 99 : 94;
      const next = Math.max(1, Math.min(cap, Math.round(1 + eased * (cap - 1))));
      setPercent(next);

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      if (fadeTimer !== undefined) window.clearTimeout(fadeTimer);
      if (doneTimer !== undefined) window.clearTimeout(doneTimer);
    };
  }, [ready, onDone]);

  return (
    <div
      role="status"
      aria-label={`Loading Anowara Gaming Zone ${percent}%`}
      className={`fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-slate-950 text-white px-6 transition-opacity duration-250 ease-out ${
        fading ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Subtle ambient glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[360px] h-[360px] rounded-full bg-blue-600/20 blur-[90px]" />
      </div>

      <div className="relative flex flex-col items-center w-full max-w-xs text-center space-y-6">
        {/* Emblem */}
        <div className="relative">
          <div className="w-20 h-20 rounded-2xl overflow-hidden border border-blue-500/40 bg-slate-900 shadow-[0_0_40px_rgba(37,99,235,0.35)]">
            <img
              src="/pwa-192x192.png"
              alt="Anowara Gaming Zone"
              className="w-full h-full object-cover"
              decoding="sync"
            />
          </div>
          <span
            aria-hidden="true"
            className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-emerald-400 border-2 border-slate-950 shadow-[0_0_12px_rgba(52,211,153,0.9)]"
          />
        </div>

        {/* Brand */}
        <div className="space-y-1.5">
          <h1 className="font-display font-extrabold text-2xl sm:text-[26px] tracking-tight text-white">
            ANOWARA GAMING ZONE
          </h1>
          <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-blue-300/90">
            PlayStation Lounge &amp; POS
          </p>
        </div>

        {/* 1 - 100 Progress Bar & Counter */}
        <div className="w-full space-y-2.5 pt-1">
          <div className="flex items-end justify-between px-0.5">
            <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
              {percent >= 100 ? 'Ready' : percent > 70 ? 'Syncing Arena' : 'Starting Up'}
            </span>
            <span className="font-mono font-extrabold text-2xl leading-none tabular-nums text-white">
              {percent}
              <span className="text-sm font-bold text-blue-400 ml-0.5">%</span>
            </span>
          </div>

          <div className="w-full h-2 rounded-full bg-slate-800/90 overflow-hidden border border-slate-700/60">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-500 via-cyan-400 to-blue-400 transition-[width] duration-100 ease-out shadow-[0_0_14px_rgba(56,189,248,0.65)]"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
