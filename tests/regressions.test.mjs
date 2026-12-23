import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

function load(path, dependencies = {}, globals = {}) {
    const exports = {};
    const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    vm.runInNewContext(code, { exports, require: (name) => {
        assert.ok(name in dependencies, `Unexpected dependency: ${name}`);
        return dependencies[name];
    }, ...globals });
    return exports;
}
const time = load('../src/lib/time.ts');
const ymd = (value) => {
    const [y, m, d] = value.split('-').map(Number);
    return { y, m, d };
};
test('経過期間: 月末・うるう年・年越し・同日・未来日', () => {
    for (const [from, to, expected] of [
        ['2026-01-31', '2026-02-28', '1ヶ月'],
        ['2026-01-31', '2026-03-01', '1ヶ月1日'],
        ['2026-01-31', '2026-03-03', '1ヶ月3日'],
        ['2026-01-31', '2026-03-31', '2ヶ月'],
        ['2024-01-31', '2024-03-01', '1ヶ月1日'],
        ['2024-02-29', '2025-02-28', '1年'],
        ['2023-12-31', '2025-03-01', '1年2ヶ月1日'],
        ['2026-05-15', '2026-06-14', '30日'],
        ['2026-01-01', '2026-01-01', '今日'],
    ]) assert.equal(time.formatSpan(ymd(from), ymd(to)), expected, `${from} → ${to}`);
    assert.equal(time.spanParts(ymd('2027-01-01'), ymd('2026-01-01')).length, 0);
});

function pushHarness({ token = 'old-token', owner = 'user-a', revokeFails = false, removeFails = false } = {}) {
    const storage = new Map();
    if (token) storage.set('lifetracker.pushToken', token);
    if (owner) storage.set('lifetracker.pushTokenOwner', owner);
    const calls = [];
    const messaging = {
        getMessaging: () => ({}),
        isSupported: async () => true,
        deleteToken: async () => { calls.push('revoke'); if (revokeFails) throw new Error('offline'); return true; },
        getToken: async () => { calls.push('get-token'); return 'new-token'; },
    };
    const firestore = {
        doc: (_, ...path) => path.join('/'),
        serverTimestamp: () => 1,
        deleteDoc: async (path) => { calls.push(`remove:${path}`); if (removeFails) throw new Error('offline'); },
        setDoc: async (path) => { calls.push(`save:${path}`); },
    };
    const api = load('../src/lib/notifications.ts', {
        'firebase/firestore': firestore,
        'firebase/messaging': messaging,
        '@/lib/firebase': { getFirebaseApp: () => ({}), getFirebaseDB: () => ({}) },
    }, {
        localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
        Notification: { permission: 'granted', requestPermission: async () => 'granted' },
        navigator: { userAgent: 'test', serviceWorker: { register: async () => ({}), ready: Promise.resolve({}) } },
        process: { env: { NEXT_PUBLIC_FIREBASE_VAPID_KEY: 'test-public-key' } },
    });
    return { api, calls, storage };
}

test('通知状態は登録したユーザーに限りオンになる', () => {
    const { api } = pushHarness();
    assert.equal(api.isPushEnabledOnDevice('user-a'), true);
    assert.equal(api.isPushEnabledOnDevice('user-b'), false);
});
test('通知解除はFCMを失効させてから本人の登録とローカル状態を削除する', async () => {
    const { api, calls, storage } = pushHarness();
    await api.disablePush('user-a');
    assert.deepEqual(calls, ['get-token', 'revoke', 'remove:users/user-a/fcmTokens/old-token']);
    assert.equal(storage.size, 0);
});
test('解除失敗は呼び出し元に返し、再試行に必要な情報を残す', async () => {
    for (const options of [{ revokeFails: true }, { removeFails: true }]) {
        const { api, storage } = pushHarness(options);
        await assert.rejects(api.disablePush('user-a'), /offline/);
        assert.equal(storage.get('lifetracker.pushToken'), 'old-token');
    }
});
test('別アカウント・旧形式のトークンは失効させてから新規登録する', async () => {
    for (const owner of ['user-a', null]) {
        const { api, calls } = pushHarness({ owner });
        await api.enablePush('user-b');
        assert.deepEqual(calls, ['get-token', 'revoke', 'get-token', 'save:users/user-b/fcmTokens/new-token']);
        assert.equal(api.isPushEnabledOnDevice('user-b'), true);
        assert.equal(api.isPushEnabledOnDevice('user-a'), false);
    }
});
test('旧形式はログアウト時に解除でき、他人のFirestoreには書き込まない', async () => {
    const legacy = pushHarness({ owner: null });
    await legacy.api.disablePush('user-a');
    assert.deepEqual(legacy.calls, ['get-token', 'revoke', 'remove:users/user-a/fcmTokens/old-token']);
    const other = pushHarness();
    await other.api.disablePush('user-b');
    assert.deepEqual(other.calls, ['get-token', 'revoke']);
});
test('未登録端末のログアウトでは通知APIに触れない', async () => {
    const { api, calls } = pushHarness({ token: null, owner: null });
    await api.disablePush('user-a');
    assert.deepEqual(calls, []);
});

 test('ログアウトは通知解除の完了を待ち、失敗時は認証を維持する', async () => {
    for (const fail of [false, true]) {
        const calls = [];
        const auth = load('../src/contexts/AuthContext.tsx', {
            react: {
                createContext: () => ({ Provider: 'provider' }),
                useState: (initial) => [initial === null ? { uid: 'user-a' } : initial, () => {}],
                useEffect: () => {},
            },
            'react/jsx-runtime': { jsx: (_, props) => props },
            'firebase/auth': { signOut: async () => calls.push('sign-out') },
            '@/lib/firebase': { getFirebaseAuth: () => ({}) },
            '@/lib/notifications': { disablePush: async (uid) => {
                assert.equal(uid, 'user-a');
                calls.push('revoke');
                if (fail) throw new Error('offline');
            } },
        });
        const { value } = auth.AuthProvider({ children: null });
        if (fail) await assert.rejects(value.logOut(), /offline/);
        else await value.logOut();
        assert.deepEqual(calls, fail ? ['revoke'] : ['revoke', 'sign-out']);
    }
});
