'use client';

import type { User } from 'firebase/auth';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { deleteToken, getMessaging, getToken, isSupported } from 'firebase/messaging';
import { getFirebaseApp, getFirebaseDB } from '@/lib/firebase';

/** supported: can enable now / needs-install: iOS Safari tab, must add to home screen first / unsupported: no Web Push */
export type PushSupport = 'supported' | 'needs-install' | 'unsupported';

const TOKEN_KEY = 'lifetracker.pushToken';
const OWNER_KEY = 'lifetracker.pushTokenOwner';
const PENDING_KEY = 'lifetracker.pushTokenPending';

function isIOS(): boolean {
    return (
        /iphone|ipad|ipod/i.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    );
}

export function isStandalone(): boolean {
    return (
        window.matchMedia('(display-mode: standalone)').matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true
    );
}

export async function getPushSupport(): Promise<PushSupport> {
    if (typeof window === 'undefined') return 'unsupported';
    if (isIOS() && !isStandalone()) return 'needs-install';
    const ok = 'serviceWorker' in navigator && 'Notification' in window && (await isSupported().catch(() => false));
    return ok ? 'supported' : 'unsupported';
}

export function registerServiceWorker() {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch((e) => console.error('Service worker registration failed:', e));
}

function readStoredToken(): string | null {
    try {
        return localStorage.getItem(TOKEN_KEY);
    } catch {
        return null;
    }
}

function readStoredOwner(): string | null {
    try {
        return localStorage.getItem(OWNER_KEY);
    } catch {
        return null;
    }
}

function writeStoredToken(token: string | null, uid?: string) {
    // Persist before registering on the server so logout can always find the token.
    if (token && uid) {
        localStorage.setItem(PENDING_KEY, 'true');
        localStorage.setItem(TOKEN_KEY, token);
        localStorage.setItem(OWNER_KEY, uid);
    } else {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(OWNER_KEY);
        localStorage.removeItem(PENDING_KEY);
    }
}

/** Whether this device currently has notifications turned on. */
export function isPushEnabledOnDevice(uid: string): boolean {
    try {
        // Older successful registrations have no pending marker. Keep them enabled.
        return (
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted' &&
            !!readStoredToken() &&
            readStoredOwner() === uid &&
            localStorage.getItem(PENDING_KEY) !== 'true'
        );
    } catch {
        return false;
    }
}

/** Bind Firebase to our custom worker before deleting a token, including after reload. */
async function revokeDeviceToken(): Promise<void> {
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    if (Notification.permission === 'granted') {
        const messaging = getMessaging(getFirebaseApp());
        await getToken(messaging, {
            vapidKey: process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY,
            serviceWorkerRegistration: registration,
        });
        if (!(await deleteToken(messaging))) throw new Error('通知を解除できませんでした');
    } else {
        // Permission may have been revoked in OS settings. getToken cannot run then.
        const subscription = await registration.pushManager.getSubscription();
        if (subscription && !(await subscription.unsubscribe())) throw new Error('通知を解除できませんでした');
    }
}

/** Must be called from a user gesture (tap) — iOS rejects permission prompts otherwise. */
export async function enablePush(uid: string): Promise<void> {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('permission-denied');

    const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;
    if (!vapidKey) throw new Error('missing-vapid-key');

    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    // Revoke legacy or another account's token before registering this account.
    // Its old Firestore entry will be pruned by the sender once invalidated.
    if (readStoredOwner() !== uid) {
        await revokeDeviceToken();
        writeStoredToken(null);
    }
    const token = await getToken(getMessaging(getFirebaseApp()), { vapidKey, serviceWorkerRegistration: registration });

    writeStoredToken(token, uid);
    await setDoc(doc(getFirebaseDB(), 'users', uid, 'fcmTokens', token), {
        token,
        userAgent: navigator.userAgent,
        createdAt: serverTimestamp(),
    });
    localStorage.removeItem(PENDING_KEY);
}

export async function disablePush(uid: string): Promise<void> {
    const token = readStoredToken();
    if (!token) return;
    // Do not claim success (or log out) if revocation fails.
    localStorage.setItem(PENDING_KEY, 'true');
    await revokeDeviceToken();
    const owner = readStoredOwner();
    if (!owner || owner === uid) {
        await deleteDoc(doc(getFirebaseDB(), 'users', uid, 'fcmTokens', token));
    }
    writeStoredToken(null);
}

export async function sendTestNotification(user: User): Promise<void> {
    const res = await fetch('/api/notifications/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${await user.getIdToken()}` },
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'send-failed');
}
