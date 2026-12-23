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
    return { api, calls, storage, firestore };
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

for (const [hook, collectionName] of [['useEvents', 'events'], ['useBirthdays', 'birthdays'], ['useGifts', 'gifts']]) {
    test(`${hook}: 読み込み失敗を公開し、再試行で購読を再開する`, () => {
        const states = [];
        let cursor = 0;
        let effect;
        let previousDeps;
        let cleanup;
        let unsubscribed = 0;
        const subscriptions = [];
        const user = { uid: 'test-user' };
        const api = load(`../src/hooks/${hook}.ts`, {
            react: {
                useState: (initial) => {
                    const index = cursor++;
                    if (!(index in states)) states[index] = initial;
                    return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
                },
                useCallback: (fn) => fn,
                useEffect: (fn, deps) => {
                    if (!previousDeps || deps.some((value, index) => value !== previousDeps[index])) {
                        previousDeps = deps;
                        effect = fn;
                    }
                },
            },
            'firebase/firestore': {
                collection: () => collectionName, query: (ref) => ref, orderBy: () => null,
                onSnapshot: (_, success, failure) => {
                    subscriptions.push({ success, failure });
                    return () => { unsubscribed++; };
                },
            },
            '@/lib/firebase': { getFirebaseDB: () => ({}) },
            '@/contexts/AuthContext': { useAuth: () => ({ user }) },
            '@/lib/icons': { iconForCategory: () => 'star' },
            '@/types': { EVENT_GROUPS: [] },
        }, { console: { error: () => {} } });
        const render = () => {
            cursor = 0;
            const result = api[hook]();
            if (effect) {
                cleanup?.();
                cleanup = effect();
                effect = undefined;
            }
            return result;
        };
        let result = render();
        assert.equal(result.loading, true);
        subscriptions[0].failure(new Error('permission-denied'));
        result = render();
        assert.match(result.error, /読み込めませんでした/);
        assert.equal(result.loading, false);
        result.retry();
        result = render();
        assert.equal(result.error, null);
        assert.equal(result.loading, true);
        assert.equal(subscriptions.length, 2);
        assert.equal(unsubscribed, 1);
        subscriptions[1].success({ docs: [] });
        result = render();
        assert.equal(result.loading, false);
        assert.equal(result.error, null);
        assert.equal(result[collectionName].length, 0);
        cleanup();
    });
}

test('ホーム項目が購読結果から先に消えても、削除結果が確定するまで詳細を保持する', () => {
    const event = { id: 'event', name: '確認用', group: 'routine', icon: 'star', notes: '', lastExecutedDate: null };
    let events = [event];
    const states = [];
    let cursor = 0;
    const jsx = (type, props) => ({ type, props });
    const dependencies = {
        react: {
            useState: (initial) => {
                const index = cursor++;
                if (!(index in states)) states[index] = initial;
                return [states[index], (value) => { states[index] = value; }];
            },
            useMemo: (fn) => fn(), useCallback: (fn) => fn,
        },
        'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
        'date-fns': { format: () => '日付' }, 'date-fns/locale': { ja: {} },
        'lucide-react': { Plus: 'Plus', Search: 'Search', Settings2: 'Settings2', X: 'X' },
        '@/hooks/useEvents': { useEvents: () => ({ events, loading: false }) },
        '@/hooks/useGifts': { useGifts: () => ({ gifts: [], loading: false }) },
        '@/hooks/useBirthdays': { useBirthdays: () => ({ birthdays: [], loading: false }) },
        '@/hooks/useNow': { useNow: () => 0 },
        '@/contexts/AuthContext': { useAuth: () => ({ user: { uid: 'test' } }) },
        '@/components/EventCard': { EventRow: 'EventRow' },
        '@/components/ui': { Toast: 'Toast', GroupHeader: 'GroupHeader', LoadError: 'LoadError', cardClass: '' },
        '@/lib/icons': { Avatar: 'Avatar', Glyph: 'Glyph', IconTile: 'IconTile' },
        '@/types': { EVENT_GROUPS: [{ key: 'routine', label: '定期的なこと' }], tracksAnniversaries: () => false },
        '@/lib/time': {},
    };
    for (const name of ['AddEventModal', 'EventDetailModal', 'GiftsTab', 'GiftSheet', 'BirthdaysTab', 'BirthdaySheet', 'SettingsTab']) {
        dependencies[`@/components/${name}`] = { default: name };
    }
    const { default: Dashboard } = load('../src/components/Dashboard.tsx', dependencies);
    const render = () => { cursor = 0; return Dashboard(); };
    const find = (node, type) => {
        if (!node || typeof node !== 'object') return undefined;
        if (node.type === type) return node;
        for (const child of [node.props?.children].flat(Infinity)) {
            const result = find(child, type);
            if (result) return result;
        }
    };
    find(render(), 'EventRow').props.onOpen(event);
    assert.equal(find(render(), 'EventDetailModal').props.event.id, event.id);
    // Firestore's local snapshot arrives before the delete promise settles.
    events = [];
    const detail = find(render(), 'EventDetailModal');
    assert.equal(detail.props.event.id, event.id);
    detail.props.onClose();
    assert.equal(find(render(), 'EventDetailModal'), undefined);
});

function digestHarness() {
    const claims = new Set();
    const state = { sends: 0, digest: true, tokens: ['device-a', 'device-b'], createError: null, sendError: null, pruneError: null, partial: false };
    const ref = (path) => ({
        collection: (name) => ref(`${path}/${name}`),
        doc: (id) => ref(`${path}/${id}`),
        get: async () => ({ docs: path.endsWith('/fcmTokens') ? state.tokens.map((id) => ({ id, ref: { delete: async () => { if (state.pruneError) throw state.pruneError; } } })) : [] }),
        create: async () => {
            if (state.createError) throw state.createError;
            if (claims.has(path)) throw Object.assign(new Error('already exists'), { code: 6 });
            claims.add(path);
        },
    });
    class Timestamp { static fromMillis(value) { return value; } }
    const api = load('../src/lib/firebaseAdmin.ts', {
        'firebase-admin/app': { getApps: () => [{}] },
        'firebase-admin/auth': {},
        'firebase-admin/firestore': { getFirestore: () => ({ collection: (name) => ref(name) }), Timestamp },
        'firebase-admin/messaging': { getMessaging: () => ({ sendEachForMulticast: async () => {
            state.sends++;
            if (state.sendError) throw state.sendError;
            return { successCount: state.partial ? 1 : 2, responses: state.partial ? [{}, { error: { code: 'messaging/registration-token-not-registered' } }] : [{}, {}] };
        } }) },
        '@/lib/digest': { buildDigest: () => state.digest ? { title: '確認用', body: '確認用' } : null },
        '@/types': { tracksAnniversaries: () => false },
        '@/lib/time': time,
    });
    return { api, claims, state };
}

test('まとめ通知: 同日再実行・同時実行でもユーザーごとの送信は1回', async () => {
    const { api, state, claims } = digestHarness();
    const now = Date.parse('2026-06-01T23:00:00Z');
    const results = await Promise.all(Array.from({ length: 10 }, () => api.sendDigestToUser('user-a', now)));
    assert.equal(results.reduce((sum, value) => sum + value, 0), 2);
    assert.equal(state.sends, 1);
    assert.ok(claims.has('dailyDigestClaims/user-a/days/2026-06-02'));
    assert.equal(await api.sendDigestToUser('user-a', now), 0);
    assert.equal(state.sends, 1);
    await api.sendDigestToUser('user-b', now);
    assert.equal(state.sends, 2);
});

test('まとめ通知: 日本時間の午前0時を境に翌日は送信できる', async () => {
    const { api, state } = digestHarness();
    await api.sendDigestToUser('user-a', Date.parse('2026-12-31T14:59:59Z'));
    await api.sendDigestToUser('user-a', Date.parse('2026-12-31T15:00:00Z'));
    assert.equal(state.sends, 2);
});

test('まとめ通知: 通知内容や端末がない場合は送信権を消費しない', async () => {
    const { api, state, claims } = digestHarness();
    state.digest = false;
    await api.sendDigestToUser('user-a', 0);
    state.digest = true;
    state.tokens = [];
    await api.sendDigestToUser('user-a', 0);
    assert.equal(claims.size, 0);
    assert.equal(state.sends, 0);
    state.tokens = ['device-a', 'device-b'];
    await api.sendDigestToUser('user-a', 0);
    assert.equal(state.sends, 1);
});

test('まとめ通知: 記録の作成エラー時は送信せず、後の再実行で回復できる', async () => {
    const { api, state } = digestHarness();
    state.createError = Object.assign(new Error('permission denied'), { code: 7 });
    await assert.rejects(api.sendDigestToUser('user-a', 0), /permission denied/);
    assert.equal(state.sends, 0);
    state.createError = null;
    await api.sendDigestToUser('user-a', 0);
    assert.equal(state.sends, 1);
});

test('まとめ通知: 送信結果不明・部分失敗・トークン削除失敗でも同日は再送しない', async () => {
    for (const failure of ['send', 'partial', 'prune']) {
        const { api, state } = digestHarness();
        if (failure === 'send') state.sendError = new Error('timeout');
        else state.partial = true;
        if (failure === 'prune') state.pruneError = new Error('cleanup failed');
        if (failure === 'partial') assert.equal(await api.sendDigestToUser('user-a', 0), 1);
        else await assert.rejects(api.sendDigestToUser('user-a', 0));
        state.sendError = null;
        state.pruneError = null;
        assert.equal(await api.sendDigestToUser('user-a', 0), 0);
        assert.equal(state.sends, 1);
    }
});

test('テスト通知はまとめ通知の同日制限に影響しない', async () => {
    const { api, state, claims } = digestHarness();
    await api.sendToUser('user-a', { title: 'テスト', body: 'テスト', tag: 'test' });
    assert.equal(claims.size, 0);
    await api.sendDigestToUser('user-a', 0);
    await api.sendToUser('user-a', { title: 'テスト', body: 'テスト', tag: 'test' });
    assert.equal(claims.size, 1);
    assert.equal(state.sends, 3);
});

function authInitializationHarness({ initFails = false, subscribeFails = false } = {}) {
    const states = [null, true];
    let cursor = 0;
    let effect;
    const calls = { init: 0, unsubscribe: 0, writes: 0 };
    let callbacks;
    const { AuthProvider } = load('../src/contexts/AuthContext.tsx', {
        react: {
            createContext: () => ({ Provider: 'provider' }),
            useState: () => {
                const index = cursor++;
                return [states[index], (value) => { states[index] = value; calls.writes++; }];
            },
            useEffect: (fn) => { effect = fn; },
        },
        'react/jsx-runtime': { jsx: (_, props) => props },
        'firebase/auth': { onAuthStateChanged: (_, success, failure) => {
            if (subscribeFails) throw new Error('subscription failed');
            callbacks = { success, failure };
            return () => { calls.unsubscribe++; };
        } },
        '@/lib/firebase': { getFirebaseAuth: () => {
            calls.init++;
            if (initFails) throw new Error('initialization failed');
            return {};
        } },
        '@/lib/notifications': {},
    }, { console: { error: () => {} } });
    AuthProvider({ children: null });
    return { states, calls, setup: () => effect(), getCallbacks: () => callbacks };
}

test('認証初期化: ユーザー復元・ログアウトと購読解除', async () => {
    const h = authInitializationHarness();
    const cleanup = h.setup();
    assert.equal(h.calls.writes, 0);
    await Promise.resolve();
    assert.equal(h.states[1], true);
    const user = { uid: 'user-a' };
    h.getCallbacks().success(user);
    assert.equal(h.states[0], user);
    assert.equal(h.states[1], false);
    h.getCallbacks().success(null);
    assert.equal(h.states[0], null);
    cleanup();
    assert.equal(h.calls.unsubscribe, 1);
    const writes = h.calls.writes;
    h.getCallbacks().success(user);
    h.getCallbacks().failure(new Error('late callback'));
    assert.equal(h.calls.writes, writes);
});

test('認証初期化: 初期化失敗・購読開始失敗・購読エラーで読み込みを終了', async () => {
    for (const options of [{ initFails: true }, { subscribeFails: true }, {}]) {
        const h = authInitializationHarness(options);
        const cleanup = h.setup();
        assert.equal(h.calls.writes, 0);
        await Promise.resolve();
        if (!options.initFails && !options.subscribeFails) h.getCallbacks().failure(new Error('auth error'));
        assert.equal(h.states[0], null);
        assert.equal(h.states[1], false);
        cleanup();
    }
});

test('認証初期化: Strict Modeの再セットアップと初期化前のアンマウント', async () => {
    const h = authInitializationHarness();
    const firstCleanup = h.setup();
    firstCleanup();
    const secondCleanup = h.setup();
    await Promise.resolve();
    assert.equal(h.calls.init, 1);
    secondCleanup();
    assert.equal(h.calls.unsubscribe, 1);
    const cancelled = authInitializationHarness({ initFails: true });
    cancelled.setup()();
    await Promise.resolve();
    assert.equal(cancelled.calls.init, 0);
    assert.equal(cancelled.calls.writes, 0);
});


test('通知登録失敗後も再読み込みでオンにならず、再試行成功後にオンになる', async () => {
    const { api, storage, firestore } = pushHarness({ token: null, owner: null });
    const save = firestore.setDoc;
    firestore.setDoc = async () => { throw new Error('permission-denied'); };
    await assert.rejects(api.enablePush('user-a'), /permission-denied/);
    assert.equal(api.isPushEnabledOnDevice('user-a'), false);
    assert.equal(storage.get('lifetracker.pushToken'), 'new-token');
    assert.equal(storage.get('lifetracker.pushTokenOwner'), 'user-a');
    firestore.setDoc = save;
    await api.enablePush('user-a');
    assert.equal(api.isPushEnabledOnDevice('user-a'), true);
    assert.equal(api.isPushEnabledOnDevice('user-b'), false);
});

test('通知登録失敗後もログアウト用の解除情報を保持する', async () => {
    const { api, storage, firestore } = pushHarness();
    firestore.setDoc = async () => { throw new Error('offline'); };
    await assert.rejects(api.enablePush('user-a'));
    await api.disablePush('user-a');
    assert.equal(storage.size, 0);
});

test('FCM解除後のFirestore削除失敗をオンと表示しない', async () => {
    const { api } = pushHarness({ removeFails: true });
    await assert.rejects(api.disablePush('user-a'));
    assert.equal(api.isPushEnabledOnDevice('user-a'), false);
});

test('処理中のSheetは背景・Escapeで閉じず、閉じるボタンも無効になる', () => {
    let onKey;
    let closed = 0;
    const jsx = (type, props) => ({ type, props });
    const { Sheet } = load('../src/components/ui.tsx', {
        react: { useEffect: (fn) => fn() },
        'react/jsx-runtime': { jsx, jsxs: jsx },
        'lucide-react': { X: 'X' },
        '@/lib/icons': {},
    }, {
        document: { body: { style: { overflow: '' } } },
        window: { addEventListener: (_, fn) => { onKey = fn; }, removeEventListener: () => {} },
    });
    for (const busy of [true, false]) {
        const tree = Sheet({ busy, onClose: () => closed++, children: null });
        tree.props.children[0].props.onClick?.();
        onKey({ key: 'Escape' });
        const button = tree.props.children[1].props.children[1].props.children[1];
        assert.equal(button.props.disabled, busy);
        assert.equal(closed, busy ? 0 : 2);
    }
});
