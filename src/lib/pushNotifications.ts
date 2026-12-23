import { auth } from './firebase';

export interface ScheduledAlarmSyncItem {
  stationId: string;
  stationName: string;
  customerName: string;
  gameName: string;
  alarmAtMs: number;
  acknowledged: boolean;
}

export interface PushStatusInfo {
  totalDevices: number;
  isThisDeviceSubscribed: boolean;
  activeScheduledAlarms: number;
  lastBroadcastAt?: number;
  lastBroadcastError?: string;
}

export interface PushReadinessInfo {
  isIOS: boolean;
  isStandalone: boolean;
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
}

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isStandalonePWA(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function getPushReadiness(): PushReadinessInfo {
  return {
    isIOS: isIOSDevice(),
    isStandalone: isStandalonePWA(),
    supported: isPushSupported(),
    permission: typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  };
}

export function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Admin Phone';
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone (Anowara Gaming)';
  if (/iPad/i.test(ua)) return 'iPad (Anowara Gaming)';
  if (/Android/i.test(ua)) return 'Android Phone';
  return 'Admin Computer';
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function getStaffIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

async function authorizedPushFetch(
  url: string,
  options: {
    method?: string;
    body?: string;
    keepalive?: boolean;
  } = {}
): Promise<Response | null> {
  const token = await getStaffIdToken(false);
  if (!token) return null;

  const makeHeaders = (t: string): HeadersInit => {
    const h: Record<string, string> = { Authorization: `Bearer ${t}` };
    if (options.body !== undefined) {
      h['Content-Type'] = 'application/json';
    }
    return h;
  };

  let resp = await fetch(url, {
    method: options.method || 'GET',
    headers: makeHeaders(token),
    body: options.body,
    keepalive: options.keepalive,
  });

  if (resp.status === 401) {
    const freshToken = await getStaffIdToken(true);
    if (!freshToken) return resp;
    resp = await fetch(url, {
      method: options.method || 'GET',
      headers: makeHeaders(freshToken),
      body: options.body,
      keepalive: options.keepalive,
    });
  }

  return resp;
}

export async function registerAppServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return reg;
  } catch (err) {
    console.warn('Service worker registration skipped:', err);
    return null;
  }
}

async function waitForActiveServiceWorker(timeoutMs = 8000): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    await registerAppServiceWorker();
    const reg = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (reg?.active) return reg;
    const existing = await navigator.serviceWorker.getRegistration('/');
    if (existing?.active) return existing;
    return reg;
  } catch {
    return null;
  }
}

function keysEqual(a: ArrayBuffer | null, b: Uint8Array<ArrayBuffer>): boolean {
  if (!a) return false;
  const view = new Uint8Array(a);
  if (view.length !== b.length) return false;
  for (let i = 0; i < view.length; i++) {
    if (view[i] !== b[i]) return false;
  }
  return true;
}

async function subscribeWithFreshVapidKey(
  reg: ServiceWorkerRegistration,
  publicKey: string
): Promise<PushSubscription> {
  const applicationServerKey = urlBase64ToUint8Array(publicKey);
  const existing = await reg.pushManager.getSubscription();
  if (existing) {
    const existingKey = existing.options?.applicationServerKey ?? null;
    if (existingKey && !keysEqual(existingKey, applicationServerKey)) {
      try {
        await existing.unsubscribe();
      } catch {
        // Proceed to subscribe fresh
      }
    } else {
      return existing;
    }
  }

  try {
    return await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  } catch (firstErr) {
    // Retry once after unsubscribing any stale subscription (common on iOS after key/app updates)
    const stale = await reg.pushManager.getSubscription().catch(() => null);
    if (stale) {
      await stale.unsubscribe().catch(() => undefined);
      return await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }
    throw firstErr;
  }
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  try {
    const reg = await waitForActiveServiceWorker(4000);
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function fetchPushStatus(): Promise<PushStatusInfo | null> {
  const sub = await getCurrentPushSubscription();
  const qs = sub ? `?endpoint=${encodeURIComponent(sub.endpoint)}` : '';
  const resp = await authorizedPushFetch(`/api/push/status${qs}`);
  if (!resp || !resp.ok) return null;
  return (await resp.json()) as PushStatusInfo;
}

export async function ensurePushSubscriptionSynced(): Promise<boolean> {
  if (!isPushSupported()) return false;
  if (Notification.permission !== 'granted') return false;
  if (!auth.currentUser) return false;

  try {
    const reg = await waitForActiveServiceWorker(6000);
    if (!reg) return false;

    const keyResp = await fetch('/api/push/public-key');
    if (!keyResp.ok) return false;
    const { publicKey } = (await keyResp.json()) as { publicKey: string };

    const sub = await subscribeWithFreshVapidKey(reg, publicKey);

    const statusResp = await authorizedPushFetch(
      `/api/push/status?endpoint=${encodeURIComponent(sub.endpoint)}`
    );
    if (statusResp && statusResp.ok) {
      const info = (await statusResp.json()) as PushStatusInfo;
      if (info.isThisDeviceSubscribed) return true;
    }

    const saveResp = await authorizedPushFetch('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({
        subscription: sub.toJSON(),
        deviceLabel: getDeviceLabel(),
      }),
    });
    return Boolean(saveResp && saveResp.ok);
  } catch {
    return false;
  }
}

export async function enableBackgroundPushNotifications(): Promise<{
  ok: boolean;
  totalDevices: number;
  message: string;
}> {
  if (!isPushSupported()) {
    if (isIOSDevice() && !isStandalonePWA()) {
      return {
        ok: false,
        totalDevices: 0,
        message:
          'iPhone-e background notification & vibration ON korte age Safari diye Share → Add to Home Screen kore "Anowara Gaming" app ta open korun!',
      };
    }
    return {
      ok: false,
      totalDevices: 0,
      message:
        'Ei browser-e Web Push notification support nei. iPhone 15 Plus-e iOS 16.4+ Safari Home Screen App diye open korun.',
    };
  }

  // IMPORTANT FOR iOS SAFARI / PWA:
  // Request notification permission SYNCHRONOUSLY inside the user tap BEFORE ANY `await`!
  // Otherwise iOS silently discards the user gesture and refuses to prompt.
  let permission: NotificationPermission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      return {
        ok: false,
        totalDevices: 0,
        message:
          'iPhone notification permission dialog open hoyni. Anowara Gaming Home Screen app bondho kore abr open kore button tap korun.',
      };
    }
  }

  if (permission !== 'granted') {
    return {
      ok: false,
      totalDevices: 0,
      message:
        'Notification permission BLOCK kora ache. iPhone Settings → Notifications → Anowara Gaming → Allow Notifications, Sounds & Lock Screen ON korun.',
    };
  }

  if (!auth.currentUser) {
    return {
      ok: false,
      totalDevices: 0,
      message: 'Age Admin username & password diye login korun.',
    };
  }

  const keyResp = await fetch('/api/push/public-key');
  if (!keyResp.ok) {
    return { ok: false, totalDevices: 0, message: 'Server push key load hoyni.' };
  }
  const { publicKey } = (await keyResp.json()) as { publicKey: string };

  const reg = await waitForActiveServiceWorker(10000);
  if (!reg) {
    return {
      ok: false,
      totalDevices: 0,
      message: 'Background alert service start hote delay hocche. 2 second pore abr tap korun.',
    };
  }

  let sub: PushSubscription;
  try {
    sub = await subscribeWithFreshVapidKey(reg, publicKey);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Push subscribe error';
    return {
      ok: false,
      totalDevices: 0,
      message: `iPhone push subscribe hoyni (${detail}). Home Screen app close kore abr try korun.`,
    };
  }

  const saveResp = await authorizedPushFetch('/api/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({
      subscription: sub.toJSON(),
      deviceLabel: getDeviceLabel(),
    }),
  });

  if (!saveResp || !saveResp.ok) {
    const errBody = saveResp
      ? ((await saveResp.json().catch(() => ({}))) as { error?: string })
      : {};
    return {
      ok: false,
      totalDevices: 0,
      message: errBody.error || 'Subscription save kora jayni.',
    };
  }

  const data = (await saveResp.json()) as { totalDevices: number };
  return {
    ok: true,
    totalDevices: data.totalDevices,
    message:
      'Anowara Gaming background notification & vibration চালু হয়েছে! Ekhon "Test in 5s" button chepe phone lock kore check korun.',
  };
}

export async function disableBackgroundPushNotifications(): Promise<void> {
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  try {
    await sub.unsubscribe();
  } catch {
    // Ignore unsubscribe error
  }
  await authorizedPushFetch('/api/push/unsubscribe', {
    method: 'POST',
    body: JSON.stringify({ endpoint }),
  }).catch(() => undefined);
}

export async function sendTestBackgroundPush(delaySeconds = 0): Promise<{
  ok: boolean;
  message: string;
}> {
  const resp = await authorizedPushFetch('/api/push/test', {
    method: 'POST',
    body: JSON.stringify({ delaySeconds }),
  });
  if (!resp) {
    return { ok: false, message: 'Admin login required.' };
  }
  const body = (await resp.json().catch(() => ({}))) as {
    error?: string;
    sent?: number;
    totalDevices?: number;
    scheduledInSeconds?: number;
  };
  if (!resp.ok) {
    return { ok: false, message: body.error || 'Test push pathano jayni.' };
  }
  if (delaySeconds > 0) {
    return {
      ok: true,
      message: `${delaySeconds}s pore notification jabe! Ekhoni iPhone lock / app close korun!`,
    };
  }
  return {
    ok: true,
    message: `Push pathano hoyeche (${body.sent ?? 0}/${body.totalDevices ?? 0} device).`,
  };
}

export async function syncScheduledAlarmsToServer(
  alarms: ScheduledAlarmSyncItem[],
  fullSync = true
): Promise<void> {
  await authorizedPushFetch('/api/push/schedule', {
    method: 'POST',
    body: JSON.stringify({ alarms, fullSync }),
    keepalive: true,
  }).catch(() => undefined);
}

export async function ackServerStationAlarm(stationId: string): Promise<void> {
  if (!stationId) return;
  await authorizedPushFetch('/api/push/ack', {
    method: 'POST',
    body: JSON.stringify({ stationId }),
    keepalive: true,
  }).catch(() => undefined);
}

export async function sendImmediateEventPush(params: {
  title: string;
  body: string;
  tag: string;
  stationId?: string;
}): Promise<void> {
  await authorizedPushFetch('/api/push/notify', {
    method: 'POST',
    body: JSON.stringify(params),
    keepalive: true,
  }).catch(() => undefined);
}
