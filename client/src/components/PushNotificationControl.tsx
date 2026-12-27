import { useEffect, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import type { PushSubscriptionPayload } from '../lib/api';

type PushState = 'checking' | 'enabled' | 'disabled' | 'unsupported' | 'denied';

interface PushNotificationControlProps {
  userId: string | null;
}

function decodeVapidPublicKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const padded = publicKey.replace(/-/g, '+').replace(/_/g, '/').padEnd(
    Math.ceil(publicKey.length / 4) * 4,
    '='
  );
  const raw = window.atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return bytes;
}

function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

function waitForServiceWorkerReady(): Promise<ServiceWorkerRegistration> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(
      () => reject(new Error('The service worker is not ready. Reload the page and try again.')),
      10_000
    );
    void navigator.serviceWorker.ready.then(
      (registration) => {
        window.clearTimeout(timer);
        resolve(registration);
      },
      (reason: unknown) => {
        window.clearTimeout(timer);
        reject(reason);
      }
    );
  });
}

function serializeSubscription(subscription: PushSubscription): PushSubscriptionPayload {
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    throw new Error('The browser returned an incomplete push subscription.');
  }
  return {
    endpoint: json.endpoint,
    expirationTime: json.expirationTime ?? null,
    keys: {
      p256dh: json.keys.p256dh,
      auth: json.keys.auth,
    },
  };
}

export function PushNotificationControl({ userId }: PushNotificationControlProps) {
  const [pushState, setPushState] = useState<PushState>('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    setPushState('checking');
    setError(null);

    const checkSubscription = async () => {
      if (!isPushSupported()) {
        setPushState('unsupported');
        return;
      }
      try {
        const registration = await waitForServiceWorkerReady();
        const subscription = await registration.pushManager.getSubscription();
        if (!active) return;
        if (!subscription) {
          setPushState(Notification.permission === 'denied' ? 'denied' : 'disabled');
          return;
        }
        const result = await api.getPushSubscriptionStatus(subscription.endpoint);
        if (active) {
          setPushState(
            result.enabled
              ? 'enabled'
              : Notification.permission === 'denied'
                ? 'denied'
                : 'disabled'
          );
        }
      } catch (reason) {
        if (active) {
          setPushState(
            reason instanceof ApiError && reason.code === 'UNSUPPORTED_PUSH_SERVICE'
              ? 'unsupported'
              : 'disabled'
          );
          setError(
            reason instanceof ApiError
              ? reason.message
              : 'Could not check this browser’s notification subscription.'
          );
        }
      }
    };

    void checkSubscription();
    return () => {
      active = false;
    };
  }, [userId]);

  const enableNotifications = async () => {
    setBusy(true);
    setError(null);
    let createdSubscription: PushSubscription | null = null;
    try {
      if (!isPushSupported()) {
        setPushState('unsupported');
        return;
      }

      const permission =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();
      if (permission !== 'granted') {
        setPushState(permission === 'denied' ? 'denied' : 'disabled');
        setError(
          permission === 'denied'
            ? 'Notifications are blocked. Allow them in your browser’s site settings to enable wicket alerts.'
            : 'Notification permission was not granted.'
        );
        return;
      }

      const registration = await waitForServiceWorkerReady();
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        const { publicKey } = await api.getPushVapidPublicKey();
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeVapidPublicKey(publicKey),
        });
        createdSubscription = subscription;
      }
      await api.savePushSubscription(serializeSubscription(subscription));
      setPushState('enabled');
    } catch (reason) {
      if (createdSubscription) {
        await createdSubscription.unsubscribe().catch(() => false);
      }
      setPushState(
        reason instanceof ApiError && reason.code === 'UNSUPPORTED_PUSH_SERVICE'
          ? 'unsupported'
          : 'disabled'
      );
      setError(
        reason instanceof ApiError
          ? reason.message
          : reason instanceof Error
            ? reason.message
            : 'Could not enable wicket notifications. Please try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const disableNotifications = async () => {
    setBusy(true);
    setError(null);
    try {
      const registration = await waitForServiceWorkerReady();
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await api.deletePushSubscription(subscription.endpoint);
        setPushState('disabled');
        const unsubscribed = await subscription.unsubscribe();
        if (!unsubscribed) {
          setError('The server subscription was removed, but this browser did not unsubscribe.');
        }
      } else {
        setPushState('disabled');
      }
    } catch (reason) {
      setError(
        reason instanceof ApiError
          ? reason.message
          : reason instanceof Error
            ? reason.message
            : 'Could not disable wicket notifications. Please try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  if (!userId) return null;

  const disabled =
    busy ||
    pushState === 'checking' ||
    pushState === 'unsupported' ||
    pushState === 'denied';
  const statusText = error
    ? error
    : pushState === 'checking'
      ? 'Checking this browser’s subscription…'
      : pushState === 'enabled'
        ? 'Wicket alerts are enabled for this browser.'
        : pushState === 'unsupported'
          ? 'This browser does not support push notifications.'
          : pushState === 'denied'
            ? 'Notifications are blocked in browser settings.'
            : 'Notifications are off. Enable them to receive alerts when a wicket falls.';

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white">Wicket notifications</h2>
          <p role={error ? 'alert' : 'status'} aria-live={error ? 'assertive' : 'polite'} className="mt-1 text-xs text-slate-400">
            {statusText}
          </p>
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            void (pushState === 'enabled' ? disableNotifications() : enableNotifications())
          }
          className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pushState === 'enabled' ? (
            <BellOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Bell className="h-4 w-4" aria-hidden="true" />
          )}
          {pushState === 'enabled' ? 'Disable alerts' : 'Enable alerts'}
        </button>
      </div>
    </section>
  );
}
