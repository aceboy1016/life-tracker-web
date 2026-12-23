import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { buildDigest, type DigestBirthday, type DigestEvent } from '@/lib/digest';
import { tracksAnniversaries } from '@/types';
import { toYMD } from '@/lib/time';

function adminApp(): App {
    if (getApps().length) return getApps()[0];
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
    return initializeApp({ credential: cert(JSON.parse(raw)) });
}

export const adminAuth = () => getAuth(adminApp());
export const adminDb = () => getFirestore(adminApp());

const STALE_TOKEN_ERRORS = new Set([
    'messaging/registration-token-not-registered',
    'messaging/invalid-registration-token',
]);

export async function loadUserData(uid: string): Promise<{ events: DigestEvent[]; birthdays: DigestBirthday[] }> {
    const userRef = adminDb().collection('users').doc(uid);
    const [eventSnap, birthdaySnap] = await Promise.all([userRef.collection('events').get(), userRef.collection('birthdays').get()]);
    return {
        events: eventSnap.docs.map((d) => {
            const data = d.data();
            return {
                name: String(data.name ?? ''),
                isMilestone: tracksAnniversaries(data.group) || (data.group === undefined && data.kind === 'milestone'),
                lastExecutedDate: data.lastExecutedDate instanceof Timestamp ? data.lastExecutedDate.toDate() : null,
            };
        }),
        birthdays: birthdaySnap.docs.map((d) => {
            const data = d.data();
            return {
                name: String(data.name ?? ''),
                month: Number(data.month) || 1,
                day: Number(data.day) || 1,
                year: typeof data.year === 'number' ? data.year : null,
                remindDaysBefore: typeof data.remindDaysBefore === 'number' ? data.remindDaysBefore : 7,
            };
        }),
    };
}

type PushMessage = { title: string; body: string; tag?: string };

async function loadUserTokens(uid: string) {
    return (await adminDb().collection('users').doc(uid).collection('fcmTokens').get()).docs;
}

/** Sends a notification to every registered device of a user and prunes dead tokens. Returns delivered count. */
export async function sendToUser(uid: string, message: PushMessage): Promise<number> {
    return sendToDevices(await loadUserTokens(uid), message);
}

async function sendToDevices(tokenDocs: QueryDocumentSnapshot[], message: PushMessage): Promise<number> {
    if (tokenDocs.length === 0) return 0;

    const res = await getMessaging(adminApp()).sendEachForMulticast({
        tokens: tokenDocs.map((d) => d.id),
        webpush: {
            headers: { TTL: String(12 * 3600), Urgency: 'normal' },
            data: { title: message.title, body: message.body, tag: message.tag ?? 'lifetracker', url: '/' },
        },
    });

    await Promise.all(
        res.responses.map((r, i) =>
            r.error && STALE_TOKEN_ERRORS.has(r.error.code) ? tokenDocs[i].ref.delete() : null
        )
    );
    return res.successCount;
}

/** Daily digest for one user; skipped when there is nothing to tell. */
export async function sendDigestToUser(uid: string, now = Date.now()): Promise<number> {
    const digest = buildDigest(await loadUserData(uid), now, 'Asia/Tokyo');
    if (!digest) return 0;
    const tokenDocs = await loadUserTokens(uid);
    if (tokenDocs.length === 0) return 0;

    const { y, m, d } = toYMD(now, 'Asia/Tokyo');
    const day = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    // Outside users/{uid}: the client rules cannot modify these server-only claims.
    const claim = adminDb().collection('dailyDigestClaims').doc(uid).collection('days').doc(day);
    try {
        // create() is atomic: concurrent invocations cannot both claim the day.
        await claim.create({ claimedAt: Timestamp.fromMillis(now) });
    } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 6) {
            return 0; // Firestore ALREADY_EXISTS: this user's day was already claimed.
        }
        throw error; // Never send if recording the claim failed for another reason.
    }
    // Keep the claim even on partial failure, timeout, or process termination.
    // Retrying an ambiguous FCM result could deliver the same digest twice.
    return sendToDevices(tokenDocs, { ...digest, tag: 'daily-digest' });
}
