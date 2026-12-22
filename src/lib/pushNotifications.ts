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

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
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

export function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Admin Phone';
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone (AGZ Admin)';
  if (/iPad/i.test(ua)) return 'iPad (AGZ Admin)';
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

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.ready;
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
    const reg = (await registerAppServiceWorker()) || (await navigator.serviceWorker.ready);
    let sub = await reg.pushManager.getSubscription();

    if (!sub) {
      const keyResp = await fetch('/api/push/public-key');
      if (!keyResp.ok) return false;
      const { publicKey } = (await keyResp.json()) as { publicKey: string };
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }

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
          'iPhone-e background notification & vibration on korte age Safari diye Share → Add to Home Screen kore AGZ Admin app ta open korun!',
      };
    }
    return {
      ok: false,
      totalDevices: 0,
      message: 'Ei browser-e Web Push notification support nei.',
    };
  }

  const token = await getStaffIdToken();
  if (!token) {
    return {
      ok: false,
      totalDevices: 0,
      message: 'Age Admin username & password diye login korun.',
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      ok: false,
      totalDevices: 0,
      message:
        'Notification permission block kora hoyeche. iPhone Settings → Notifications → AGZ Admin → Allow Notifications ON korun.',
    };
  }

  const keyResp = await fetch('/api/push/public-key');
  if (!keyResp.ok) {
    return { ok: false, totalDevices: 0, message: 'Server push key load hoyni.' };
  }
  const { publicKey } = (await keyResp.json()) as { publicKey: string };

  const reg = (await registerAppServiceWorker()) || (await navigator.serviceWorker.ready);
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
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
      'Background notification & vibration চালু হয়েছে! Ekhon "Test in 5s" button chepe phone lock kore check korun.',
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
      message: `${delaySeconds}s pore notification jabe! Ekhoni iPhone lock / Chrome close korun!`,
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
