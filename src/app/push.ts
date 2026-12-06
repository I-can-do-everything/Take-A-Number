import { getJson, post } from './api';

export type NotifyState = 'unknown' | 'on' | 'blocked' | 'unavailable';

function supported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** Where the screen starts: a subscription already on this device counts as on. */
export async function notifyState(): Promise<NotifyState> {
  if (!supported()) return 'unavailable';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted') return 'unknown';

  const registration = await navigator.serviceWorker.getRegistration();
  const held = await registration?.pushManager.getSubscription();
  return held ? 'on' : 'unknown';
}

/** The VAPID key is base64url; the browser wants the bytes. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const standard = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, '=');
  const raw = atob(padded);
  return new Uint8Array(Uint8Array.from(raw, (letter) => letter.charCodeAt(0)));
}

/**
 * Permission is asked for here and nowhere else, so it is only ever a response
 * to a tap. The subscription is registered against the ticket in the cookie,
 * which is the only thing that says whose phone this is.
 */
export async function enableNotifications(): Promise<NotifyState> {
  if (!supported()) return 'unavailable';

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'blocked';

  const registration = await navigator.serviceWorker.ready;
  const { key } = await getJson<{ key: string }>('/api/ticket/push');
  if (key === '') return 'unavailable';

  const held = await registration.pushManager.getSubscription();
  const subscription =
    held ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(key),
    }));

  await post('/api/ticket/push', subscription.toJSON());
  return 'on';
}
