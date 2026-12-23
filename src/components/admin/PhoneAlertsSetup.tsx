import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  CheckCircle2,
  Download,
  Radio,
  Share,
  Smartphone,
  Volume2,
  X,
} from 'lucide-react';
import {
  disableBackgroundPushNotifications,
  enableBackgroundPushNotifications,
  fetchPushStatus,
  getPushReadiness,
  isIOSDevice,
  isPushSupported,
  isStandalonePWA,
  sendTestBackgroundPush,
  type PushStatusInfo,
} from '../../lib/pushNotifications';
import { dynamicIsland } from '../../lib/dynamicIsland';
import { alarmAudio } from '../../lib/utils';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export const PhoneAlertsCard: React.FC<{
  compact?: boolean;
  onStatusChange?: (armed: boolean) => void;
}> = ({ compact = false, onStatusChange }) => {
  const [status, setStatus] = useState<PushStatusInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [islandOn, setIslandOn] = useState<boolean>(() => dynamicIsland.isActive());
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const isIOS = isIOSDevice();
  const isStandalone = isStandalonePWA();
  const supported = isPushSupported();
  const readiness = getPushReadiness();

  const refreshStatus = useCallback(async () => {
    try {
      const info = await fetchPushStatus();
      if (info) {
        setStatus(info);
        onStatusChange?.(info.isThisDeviceSubscribed);
      }
    } catch {
      // Non-fatal
    }
  }, [onStatusChange]);

  useEffect(() => {
    void refreshStatus();
    return dynamicIsland.subscribe(setIslandOn);
  }, [refreshStatus]);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setDeferredPrompt(null);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallAndroid = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setDeferredPrompt(null);
    }
  };

  const handleToggleIsland = () => {
    alarmAudio.unlock();
    if (islandOn) {
      dynamicIsland.stop(true);
      setMsg('Dynamic Island live monitor off kora hoyeche.');
    } else {
      void dynamicIsland.start().then((ok) => {
        if (ok) {
          setMsg('Dynamic Island Live Monitor চালু হয়েছে! Screen lock ba app switch korleo timer cholbe.');
        } else {
          setErr('Dynamic Island audio start korte abr tap korun.');
        }
      });
    }
  };

  const handleEnable = () => {
    // Keep Notification.requestPermission() strictly inside the synchronous tap handler for iPhone Safari/PWA
    setBusy(true);
    setErr('');
    setMsg('');
    alarmAudio.unlock();
    void dynamicIsland.start();
    void enableBackgroundPushNotifications()
      .then(async (res) => {
        if (res.ok) {
          setMsg(res.message);
        } else {
          setErr(res.message);
        }
        await refreshStatus();
      })
      .catch((e) => {
        setErr(e instanceof Error ? e.message : 'Could not enable background alerts.');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const handleDisable = async () => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await disableBackgroundPushNotifications();
      setMsg('Ei device-er background push notification off kora hoyeche.');
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async (delaySeconds: number) => {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const res = await sendTestBackgroundPush(delaySeconds);
      if (res.ok) {
        setMsg(res.message);
      } else {
        setErr(res.message);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Test failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Live Status */}
      <div
        className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
          status?.isThisDeviceSubscribed
            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
            : 'bg-amber-50 border-amber-300 text-amber-950'
        }`}
      >
        <div className="flex items-center gap-2 font-bold">
          {status?.isThisDeviceSubscribed ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <Smartphone className="w-4 h-4 text-amber-600 shrink-0" />
          )}
          <span>
            {status?.isThisDeviceSubscribed
              ? 'Background Notification & Vibration ACTIVE on this phone!'
              : isIOS && !isStandalone
              ? 'Step 1: Add Anowara Gaming to iPhone Home Screen'
              : 'Background Push Alerts Not Enabled Yet'}
          </span>
        </div>
        {status && (
          <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-white/80 border border-current/20">
            {status.totalDevices} phone(s) · {status.activeScheduledAlarms} timer(s)
          </span>
        )}
      </div>

      {/* Quick iPhone Diagnostics Row */}
      <div className="grid grid-cols-3 gap-1.5 text-[10px] font-bold text-center">
        <div
          className={`rounded-lg border px-2 py-1.5 ${
            isStandalone || !isIOS
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-amber-50 border-amber-200 text-amber-800'
          }`}
        >
          {isStandalone ? 'App Mode ON' : isIOS ? 'Open Home App' : 'Browser Ready'}
        </div>
        <div
          className={`rounded-lg border px-2 py-1.5 ${
            readiness.permission === 'granted'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : readiness.permission === 'denied'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-amber-50 border-amber-200 text-amber-800'
          }`}
        >
          Perm: {readiness.permission.toUpperCase()}
        </div>
        <div
          className={`rounded-lg border px-2 py-1.5 ${
            status?.isThisDeviceSubscribed
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-slate-50 border-slate-200 text-slate-600'
          }`}
        >
          {status?.isThisDeviceSubscribed ? 'Synced ON' : 'Not Synced'}
        </div>
      </div>

      {/* Dynamic Island Live Monitor Card */}
      <div
        className={`rounded-xl border p-3.5 flex items-center justify-between gap-3 ${
          islandOn ? 'bg-slate-900 border-slate-800 text-white' : 'bg-slate-50 border-slate-200 text-slate-900'
        }`}
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <Radio
            className={`w-4 h-4 mt-0.5 shrink-0 ${
              islandOn ? 'text-emerald-400 animate-pulse' : 'text-slate-500'
            }`}
          />
          <div className="min-w-0">
            <div className="text-xs font-extrabold">
              Dynamic Island Live Monitor
            </div>
            <div className={`text-[11px] leading-snug mt-0.5 ${islandOn ? 'text-slate-300' : 'text-slate-600'}`}>
              iPhone 15 Plus Dynamic Island &amp; Lock Screen-e live timer dekhay &amp; alarm audio ready rakhe.
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={handleToggleIsland}
          className={`shrink-0 min-h-[38px] px-3.5 py-1.5 rounded-lg text-[11px] font-extrabold active:scale-95 ${
            islandOn
              ? 'bg-emerald-500 hover:bg-emerald-600 text-white'
              : 'bg-slate-900 hover:bg-slate-800 text-white'
          }`}
        >
          {islandOn ? 'ON' : 'Turn ON'}
        </button>
      </div>

      {/* Step 1: Install Guide (hidden when already installed in standalone mode) */}
      {!isStandalone && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 space-y-2.5 text-xs text-slate-800">
          <div className="font-bold text-blue-950 flex items-center gap-2">
            <Share className="w-4 h-4 text-blue-600 shrink-0" />
            iPhone 15 Plus-e Chrome bondho thakleo Vibration &amp; Notification pawar niyom:
          </div>
          {isIOS ? (
            <ol className="list-decimal list-inside space-y-1.5 leading-relaxed text-[12px]">
              <li>
                Ei link-ta <strong>Safari</strong>-te open korun (Chrome theke copy kore Safari-te paste korun).
              </li>
              <li>
                Niche <strong>Share</strong> icon (square with arrow ↑) e tap korun.
              </li>
              <li>
                <strong>Add to Home Screen</strong> → <strong>Add</strong> din.
              </li>
              <li>
                Home Screen-e <strong>Anowara Gaming</strong> icon asbe — oita open kore admin login korun, tarpor niche <strong>Enable iPhone Lock-Screen Alerts</strong> button-e tap korun.
              </li>
            </ol>
          ) : deferredPrompt ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Install Anowara Gaming app for instant lock-screen alerts &amp; vibration.</span>
              <button
                type="button"
                onClick={() => void handleInstallAndroid()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg theme-accent-bg text-xs font-bold"
              >
                <Download className="w-3.5 h-3.5" />
                Install App
              </button>
            </div>
          ) : (
            <p className="text-[12px] leading-relaxed">
              On iPhone 15 Plus, open this link in <strong>Safari</strong> → tap <strong>Share</strong> → <strong>Add to Home Screen</strong>, then launch <strong>Anowara Gaming</strong> to enable lock-screen vibration &amp; closed-app notifications.
            </p>
          )}
        </div>
      )}

      {/* Primary Action Buttons */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {!status?.isThisDeviceSubscribed ? (
          <button
            type="button"
            disabled={busy}
            onClick={handleEnable}
            className="sm:col-span-2 min-h-[46px] inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 text-white text-xs font-extrabold shadow-sm"
          >
            <Bell className="w-4 h-4" />
            {busy ? 'Enabling...' : 'Enable iPhone Lock-Screen Alerts & Vibration'}
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDisable()}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
          >
            <BellOff className="w-4 h-4" />
            Turn Off on This Phone
          </button>
        )}

        <button
          type="button"
          disabled={busy || !status?.totalDevices}
          onClick={() => void handleTest(5)}
          className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.98] disabled:opacity-40 text-white text-xs font-bold shadow-sm"
        >
          <Smartphone className="w-4 h-4" />
          Test in 5s (Lock Phone Now)
        </button>

        <button
          type="button"
          onClick={() => alarmAudio.test()}
          className={`${
            status?.isThisDeviceSubscribed ? 'sm:col-span-2' : ''
          } min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-red-300 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold`}
        >
          <Volume2 className="w-4 h-4" />
          Test Loud In-App Siren
        </button>
      </div>

      {msg && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-900 leading-relaxed">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800 leading-relaxed">
          {err}
        </div>
      )}
      {status?.lastBroadcastError && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3.5 py-2.5 text-[11px] font-medium text-red-800 leading-relaxed break-words">
          Last push error: {status.lastBroadcastError}
        </div>
      )}

      {/* iPhone 15 Plus Haptic / Vibration Settings Checklist */}
      {!compact && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2 text-[11px] text-slate-700 leading-relaxed">
          <div className="font-bold text-slate-900">
            iPhone 15 Plus Vibration Checklist (1-bar check korun):
          </div>
          <ul className="list-disc list-inside space-y-1">
            <li>
              <strong>Settings → Sounds &amp; Haptics:</strong> <em>Play Haptics in Ring Mode</em> ebong <em>Play Haptics in Silent Mode</em> duitai <strong>ON</strong> rakhun.
            </li>
            <li>
              <strong>Settings → Notifications → Anowara Gaming:</strong> <em>Allow Notifications</em>, <em>Lock Screen</em>, <em>Banners</em> ebong <em>Sounds</em> <strong>ON</strong> rakhun.
            </li>
            <li>
              <strong>Focus / Do Not Disturb</strong> OFF rakhun, nahole vibration/sound block hobe.
            </li>
            <li>
              Native Live Activity sudhu App Store app-e thake, tai web app-e <strong>Dynamic Island Live Monitor</strong> (Media Bar) + <strong>Background Push</strong> diye lock screen &amp; Dynamic Island-e Anowara Gaming live thakbe ebong time up hole vibrate &amp; ring korbe.
            </li>
          </ul>
          {!supported && !isIOS && (
            <div className="text-amber-700 font-semibold pt-1">
              Note: Push API ei browser context-e available na.
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const PhoneAlertsModal: React.FC<{
  onClose: () => void;
  onStatusChange?: (armed: boolean) => void;
}> = ({ onClose, onStatusChange }) => {
  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl max-h-[90vh] overflow-y-auto p-5 pb-safe space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display font-bold text-lg text-slate-900">
              Anowara Gaming — iPhone Alerts &amp; Dynamic Island
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Chrome bondho ba screen lock thakleo station sesh hole notification &amp; vibration.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <PhoneAlertsCard onStatusChange={onStatusChange} />
      </div>
    </div>
  );
};
