import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Download,
  Share,
  Smartphone,
  Volume2,
  X,
} from 'lucide-react';
import {
  enableBackgroundPushNotifications,
  fetchPushStatus,
  isIOSDevice,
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
}> = ({ onStatusChange }) => {
  const [status, setStatus] = useState<PushStatusInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const isIOS = isIOSDevice();
  const isStandalone = isStandalonePWA();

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
    if (outcome === 'accepted') setDeferredPrompt(null);
  };

  const handleAllowAll = () => {
    setBusy(true);
    setErr('');
    setMsg('');
    alarmAudio.unlock();
    void dynamicIsland.start();
    void enableBackgroundPushNotifications()
      .then(async (res) => {
        if (res.ok) {
          setMsg('Done! Notifications, Sound & Vibration shob automatic ON hoye geche.');
        } else {
          setErr(res.message);
        }
        await refreshStatus();
      })
      .catch((e) => {
        setErr(e instanceof Error ? e.message : 'Could not enable alerts.');
      })
      .finally(() => setBusy(false));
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
    <div className="space-y-3.5">
      {/* Simple Auto Status */}
      <div
        className={`rounded-xl border p-3.5 flex items-center justify-between gap-2 text-xs ${
          status?.isThisDeviceSubscribed
            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
            : 'bg-blue-50 border-blue-200 text-blue-950'
        }`}
      >
        <div className="flex items-center gap-2 font-bold">
          {status?.isThisDeviceSubscribed ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <Bell className="w-4 h-4 text-blue-600 shrink-0" />
          )}
          <span>
            {status?.isThisDeviceSubscribed
              ? 'Auto Alerts, Sound & Vibration ACTIVE'
              : 'Tap Allow once — everything runs automatically'}
          </span>
        </div>
        {status && status.totalDevices > 0 && (
          <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-white/80">
            {status.totalDevices} device
          </span>
        )}
      </div>

      {/* Show Add to Home Screen guide ONLY when not installed as an app yet */}
      {!isStandalone && isIOS && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 space-y-2 text-xs text-amber-950">
          <div className="font-bold flex items-center gap-2">
            <Share className="w-4 h-4 text-amber-600 shrink-0" />
            iPhone-e auto notification jonno age app install korun:
          </div>
          <p className="leading-relaxed">
            <strong>Safari</strong>-te open kore <strong>Share ↑</strong> →{' '}
            <strong>Add to Home Screen</strong> din. Tarpor <strong>Anowara Gaming</strong> app open
            kore ekbar <strong>Allow</strong> dile r kichu kora lagbe na.
          </p>
        </div>
      )}

      {!isStandalone && deferredPrompt && (
        <button
          type="button"
          onClick={() => void handleInstallAndroid()}
          className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl theme-accent-bg text-xs font-extrabold"
        >
          <Download className="w-4 h-4" />
          Install Anowara Gaming App
        </button>
      )}

      {/* One-Tap Allow Button (only shown while not enabled yet) */}
      {!status?.isThisDeviceSubscribed && (
        <button
          type="button"
          disabled={busy}
          onClick={handleAllowAll}
          className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 active:scale-[0.98] disabled:opacity-50 text-white text-sm font-extrabold shadow-sm"
        >
          <Bell className="w-4 h-4" />
          {busy ? 'Allowing...' : 'Allow All Alerts & Vibration'}
        </button>
      )}

      {/* Simple Test Buttons */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={busy || !status?.totalDevices}
          onClick={() => void handleTest(5)}
          className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-800 text-xs font-bold"
        >
          <Smartphone className="w-3.5 h-3.5" />
          Test Phone (5s)
        </button>

        <button
          type="button"
          onClick={() => alarmAudio.test()}
          className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold"
        >
          <Volume2 className="w-3.5 h-3.5" />
          Test Sound
        </button>
      </div>

      {msg && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-900">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800 leading-relaxed">
          {err}
        </div>
      )}
      {status?.lastBroadcastError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700 break-words">
          {status.lastBroadcastError}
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
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl max-h-[90vh] overflow-y-auto p-5 pb-safe space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display font-bold text-lg text-slate-900">
              Anowara Gaming Alerts
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              One-time permission — pore shob auto cholbe.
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
