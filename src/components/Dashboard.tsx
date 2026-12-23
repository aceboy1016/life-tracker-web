'use client';

import { useState, useMemo, useCallback } from 'react';
import { format } from 'date-fns';
import { ja } from 'date-fns/locale';
import { Plus, Search, Settings2, X } from 'lucide-react';
import { useEvents } from '@/hooks/useEvents';
import { useGifts } from '@/hooks/useGifts';
import { useBirthdays } from '@/hooks/useBirthdays';
import { useAuth } from '@/contexts/AuthContext';
import { useNow } from '@/hooks/useNow';
import { EventRow } from '@/components/EventCard';
import AddEventModal from '@/components/AddEventModal';
import EventDetailModal from '@/components/EventDetailModal';
import GiftsTab from '@/components/GiftsTab';
import GiftSheet from '@/components/GiftSheet';
import BirthdaysTab from '@/components/BirthdaysTab';
import BirthdaySheet from '@/components/BirthdaySheet';
import SettingsTab from '@/components/SettingsTab';
import { GroupHeader, LoadError, Toast, ToastState, cardClass } from '@/components/ui';
import { Avatar, Glyph, IconTile } from '@/lib/icons';
import { LifeEvent, EventGroup, EVENT_GROUPS, Gift, Birthday, tracksAnniversaries } from '@/types';
import { nextBirthday, upcomingOccasions } from '@/lib/time';

type Tab = 'home' | 'birthdays' | 'gifts' | 'settings';

/** A line in the home "today" card: an anniversary or a birthday. */
interface TodayItem {
    key: string;
    inDays: number;
    avatar: React.ReactNode;
    smallIcon: React.ReactNode;
    todayText: string;
    value: string;
    upcomingText: string;
    open: () => void;
}

const SUGGESTIONS: { name: string; group: EventGroup; icon: string }[] = [
    { name: '付き合った日', group: 'milestone', icon: 'heart' },
    { name: 'プロポーズ', group: 'milestone', icon: 'ring' },
    { name: '入社日', group: 'milestone', icon: 'briefcase' },
    { name: 'iPhone 購入', group: 'purchase', icon: 'smartphone' },
    { name: 'ジム入会', group: 'contract', icon: 'dumbbell' },
    { name: '髪を切った', group: 'routine', icon: 'scissors' },
];

export default function Dashboard() {
    const { user, logOut } = useAuth();
    const { events, loading, error: eventsError, retry: retryEvents, createEvent, markAsExecuted, updateEvent, deleteEvent } = useEvents();
    const { gifts, loading: giftsLoading, error: giftsError, retry: retryGifts, createGift, updateGift, deleteGift } = useGifts();
    const { birthdays, loading: birthdaysLoading, error: birthdaysError, retry: retryBirthdays, createBirthday, updateBirthday, deleteBirthday } = useBirthdays();
    const now = useNow();

    const [tab, setTab] = useState<Tab>('home');
    const [search, setSearch] = useState('');
    const [addEvent, setAddEvent] = useState<{ name: string; group: EventGroup; icon: string } | null>(null);
    const [selectedSnapshot, setSelectedSnapshot] = useState<LifeEvent | null>(null);
    const [giftSheet, setGiftSheet] = useState<{ gift?: Gift; from?: string } | null>(null);
    const [birthdaySheet, setBirthdaySheet] = useState<{ birthday?: Birthday } | null>(null);
    const [toast, setToast] = useState<ToastState | null>(null);

    // Firestore removes a deleted row locally before the server confirms it.
    // Keep the sheet mounted until the operation succeeds or its error is shown.
    const selectedEvent = events.find((e) => e.id === selectedSnapshot?.id) ?? selectedSnapshot;

    const showToast = useCallback((message: string, onUndo?: () => void) => {
        setToast({ id: Date.now(), message, onUndo });
    }, []);
    const dismissToast = useCallback(() => setToast(null), []);

    const handleUpdateToToday = useCallback(
        async (event: LifeEvent) => {
            const previous = event.lastExecutedDate;
            await markAsExecuted(event.id);
            showToast(`「${event.name}」を今日の日付にしました`, () => {
                updateEvent(event.id, { lastExecutedDate: previous })
                    .then(() => showToast('元の日付に戻しました'))
                    .catch(() => showToast('元の日付に戻せませんでした。接続を確認して、詳細画面から日付を編集してください。'));
            });
        },
        [markAsExecuted, updateEvent, showToast]
    );

    const handleDelete = useCallback(
        async (event: LifeEvent) => {
            await deleteEvent(event.id);
            showToast(`「${event.name}」を削除しました`);
        },
        [deleteEvent, showToast]
    );

    const milestones = useMemo(() => events.filter((e) => tracksAnniversaries(e.group)), [events]);

    // Today's anniversaries, round-number days and birthdays, and what's coming up soon.
    const { todays, upcoming } = useMemo(() => {
        const all: TodayItem[] = [];
        for (const e of milestones) {
            if (!e.lastExecutedDate) continue;
            for (const o of upcomingOccasions(e.lastExecutedDate, now)) {
                all.push({
                    key: e.id + o.kind,
                    inDays: o.inDays,
                    avatar: <IconTile name={e.icon} size={42} />,
                    smallIcon: <Glyph name={e.icon} size={16} className="text-ink-3 shrink-0" />,
                    todayText: `${e.name}から`,
                    value: o.label,
                    upcomingText: `${e.name} · ${o.label}`,
                    open: () => setSelectedSnapshot(e),
                });
            }
        }
        for (const b of birthdays) {
            const next = nextBirthday(b, now);
            all.push({
                key: 'b' + b.id,
                inDays: next.inDays,
                avatar: <Avatar name={b.name} size={42} />,
                smallIcon: <Glyph name="cake" size={16} className="text-ink-3 shrink-0" />,
                todayText: `${b.name}の誕生日`,
                value: next.age !== null ? `${next.age}歳` : '',
                upcomingText: `${b.name}の誕生日${next.age !== null ? ` · ${next.age}歳` : ''}`,
                open: () => setBirthdaySheet({ birthday: b }),
            });
        }
        all.sort((a, b) => a.inDays - b.inDays);
        return {
            todays: all.filter((x) => x.inDays === 0),
            upcoming: all.filter((x) => x.inDays > 0 && x.inDays <= 60).slice(0, 4),
        };
    }, [milestones, birthdays, now]);

    const q = search.trim().toLowerCase();
    const matches = (e: LifeEvent) => !q || e.name.toLowerCase().includes(q) || e.notes.toLowerCase().includes(q);
    // Each group newest first, so the latest purchase / haircut is on top.
    const groups = EVENT_GROUPS.map((g) => ({
        ...g,
        items: events
            .filter((e) => e.group === g.key && matches(e))
            .sort((a, b) => (b.lastExecutedDate?.getTime() ?? 0) - (a.lastExecutedDate?.getTime() ?? 0)),
    })).filter((g) => g.items.length > 0);

    const knownNames = useMemo(() => [...new Set(gifts.map((g) => g.from))], [gifts]);
    const openRow = (e: LifeEvent) => setSelectedSnapshot(e);

    const title = { home: 'ホーム', birthdays: '誕生日', gifts: 'いただきもの', settings: '設定' }[tab];

    return (
        <div className="min-h-dvh bg-canvas">
            <header className="sticky top-0 z-30 bg-canvas/85 backdrop-blur-xl pt-[env(safe-area-inset-top)]">
                <div className="max-w-xl mx-auto px-5 h-14 flex items-center justify-between">
                    <h1 className="text-[17px] font-bold text-ink">{title}</h1>
                    {tab !== 'settings' && (
                        <button
                            onClick={() =>
                                tab === 'gifts'
                                    ? setGiftSheet({})
                                    : tab === 'birthdays'
                                      ? setBirthdaySheet({})
                                      : setAddEvent({ name: '', group: 'milestone', icon: 'heart' })
                            }
                            aria-label="追加"
                            className="w-9 h-9 rounded-full bg-ink text-canvas flex items-center justify-center hover:opacity-90"
                        >
                            <Plus size={18} strokeWidth={2} />
                        </button>
                    )}
                </div>
            </header>

            <main className="max-w-xl mx-auto px-5 pt-2 pb-[calc(7rem+env(safe-area-inset-bottom))]">
                {tab === 'home' && eventsError && <LoadError message={eventsError} onRetry={retryEvents} />}
                {(tab === 'home' || tab === 'birthdays') && birthdaysError && <LoadError message={birthdaysError} onRetry={retryBirthdays} />}
                {tab === 'gifts' && giftsError && <LoadError message={giftsError} onRetry={retryGifts} />}
                {tab === 'home' && !eventsError && !birthdaysError && (
                    <>
                        {/* Today */}
                        <section className="mb-7">
                            <p className="text-[34px] font-bold text-ink leading-none tracking-tight">{format(now, 'M月d日', { locale: ja })}</p>
                            <p className="text-[13px] text-ink-3 mt-2">{format(now, 'yyyy年 · EEEE', { locale: ja })}</p>

                            <div className={`${cardClass} mt-5 overflow-hidden`}>
                                {todays.length > 0 ? (
                                    <div className="bg-accent-soft divide-y divide-line">
                                        {todays.map((t) => (
                                            <button key={t.key} onClick={t.open} className="w-full flex items-center gap-3.5 px-4 py-4 text-left">
                                                {t.avatar}
                                                <div className="min-w-0 flex-1">
                                                    <p className="text-[12px] text-accent">今日は</p>
                                                    <p className="text-[15px] font-medium text-ink truncate">{t.todayText}</p>
                                                </div>
                                                {t.value && <p className="text-[22px] font-semibold text-ink tracking-tight">{t.value}</p>}
                                            </button>
                                        ))}
                                    </div>
                                ) : (
                                    <div className="px-4 py-4">
                                        <p className="text-[14px] text-ink-2">今日は記念日・誕生日ではありません</p>
                                    </div>
                                )}
                                {upcoming.length > 0 && (
                                    <div className="border-t border-line px-4 py-3 space-y-2">
                                        <p className="text-[12px] text-ink-3">もうすぐ</p>
                                        {upcoming.map((t) => (
                                            <button key={t.key} onClick={t.open} className="w-full flex items-center gap-2.5 text-left">
                                                {t.smallIcon}
                                                <span className="flex-1 min-w-0 truncate text-[14px] text-ink">{t.upcomingText}</span>
                                                <span className="text-[13px] text-ink-2 tabular-nums shrink-0">あと{t.inDays}日</span>
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </section>

                        {events.length > 8 && (
                            <div className="relative mb-6">
                                <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-ink-3" />
                                <input
                                    type="search"
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    placeholder="検索"
                                    className="w-full bg-surface border border-line rounded-2xl pl-10 pr-10 py-2.5 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:border-ink/25 [&::-webkit-search-cancel-button]:hidden"
                                />
                                {search && (
                                    <button
                                        onClick={() => setSearch('')}
                                        aria-label="検索をクリア"
                                        className="absolute right-3 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-surface-2 text-ink-2 flex items-center justify-center"
                                    >
                                        <X size={13} />
                                    </button>
                                )}
                            </div>
                        )}

                        {loading ? (
                            <div className={`${cardClass} h-48`} />
                        ) : events.length === 0 ? (
                            <Suggestions onPick={(s) => setAddEvent(s)} />
                        ) : groups.length === 0 ? (
                            <p className="text-center text-[14px] text-ink-3 py-12">一致するものはありません</p>
                        ) : (
                            <div className="space-y-7">
                                {groups.map((g) => (
                                    <section key={g.key}>
                                        <GroupHeader title={g.label} count={g.items.length} />
                                        <RowGroup>
                                            {g.items.map((e) => (
                                                <EventRow key={e.id} event={e} now={now} onOpen={openRow} />
                                            ))}
                                        </RowGroup>
                                    </section>
                                ))}
                            </div>
                        )}
                    </>
                )}

                {tab === 'birthdays' && !birthdaysError && (
                    <BirthdaysTab
                        birthdays={birthdays}
                        loading={birthdaysLoading}
                        now={now}
                        onOpen={(birthday) => setBirthdaySheet({ birthday })}
                    />
                )}

                {tab === 'gifts' && !giftsError && (
                    <GiftsTab
                        gifts={gifts}
                        loading={giftsLoading}
                        onOpen={(gift) => setGiftSheet({ gift })}
                        onAddFor={(from) => setGiftSheet({ from })}
                    />
                )}

                {tab === 'settings' && user && <SettingsTab user={user} onLogOut={logOut} />}
            </main>

            {/* Tab bar */}
            <nav className="fixed inset-x-0 bottom-0 z-40 bg-canvas/90 backdrop-blur-xl border-t border-line pb-[env(safe-area-inset-bottom)]">
                <div className="max-w-xl mx-auto grid grid-cols-4">
                    {(
                        [
                            ['home', 'ホーム', <Glyph key="h" name="calendar" size={22} />],
                            ['birthdays', '誕生日', <Glyph key="b" name="cake" size={22} />],
                            ['gifts', 'いただきもの', <Glyph key="g" name="gift" size={22} />],
                            ['settings', '設定', <Settings2 key="s" size={22} strokeWidth={1.6} />],
                        ] as [Tab, string, React.ReactNode][]
                    ).map(([key, label, icon]) => (
                        <button
                            key={key}
                            onClick={() => {
                                setTab(key);
                                window.scrollTo(0, 0);
                            }}
                            aria-current={tab === key ? 'page' : undefined}
                            className={`flex flex-col items-center gap-1 pt-2.5 pb-2 text-[10px] font-medium ${
                                tab === key ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
                            }`}
                        >
                            {icon}
                            {label}
                        </button>
                    ))}
                </div>
            </nav>

            <Toast toast={toast} onDismiss={dismissToast} />

            {addEvent && <AddEventModal initial={addEvent} onClose={() => setAddEvent(null)} onAdd={createEvent} />}
            {selectedEvent && (
                <EventDetailModal
                    key={selectedEvent.id}
                    event={selectedEvent}
                    now={now}
                    onClose={() => setSelectedSnapshot(null)}
                    onUpdateToToday={handleUpdateToToday}
                    onDelete={handleDelete}
                    onUpdate={updateEvent}
                />
            )}
            {birthdaySheet && (
                <BirthdaySheet
                    key={birthdaySheet.birthday?.id ?? 'new'}
                    birthday={birthdaySheet.birthday}
                    gifts={gifts}
                    giftsError={giftsError}
                    onRetryGifts={retryGifts}
                    now={now}
                    onClose={() => setBirthdaySheet(null)}
                    onSave={(data) =>
                        birthdaySheet.birthday ? updateBirthday(birthdaySheet.birthday.id, data) : createBirthday(data)
                    }
                    onDelete={
                        birthdaySheet.birthday
                            ? async () => {
                                  const b = birthdaySheet.birthday!;
                                  await deleteBirthday(b.id);
                                  showToast(`${b.name}さんの誕生日を削除しました`);
                              }
                            : undefined
                    }
                />
            )}
            {giftSheet && (
                <GiftSheet
                    key={giftSheet.gift?.id ?? 'new'}
                    gift={giftSheet.gift}
                    initialFrom={giftSheet.from}
                    knownNames={knownNames}
                    onClose={() => setGiftSheet(null)}
                    onSave={(data) => (giftSheet.gift ? updateGift(giftSheet.gift.id, data) : createGift(data))}
                    onDelete={
                        giftSheet.gift
                            ? async () => {
                                  const g = giftSheet.gift!;
                                  await deleteGift(g.id);
                                  showToast(`${g.from}さんの記録を削除しました`);
                              }
                            : undefined
                    }
                />
            )}
        </div>
    );
}

function RowGroup({ children }: { children: React.ReactNode }) {
    return <div className={`${cardClass} divide-y divide-line overflow-hidden`}>{children}</div>;
}

function Suggestions({ onPick }: { onPick: (s: { name: string; group: EventGroup; icon: string }) => void }) {
    return (
        <div>
            <p className="text-[13px] text-ink-2 px-1 mb-3">「あれいつだっけ？」を追加しましょう</p>
            <RowGroup>
                {SUGGESTIONS.map((s) => (
                    <button
                        key={s.name}
                        onClick={() => onPick(s)}
                        className="w-full flex items-center gap-3.5 px-4 py-3 text-left hover:bg-surface-2/60"
                    >
                        <IconTile name={s.icon} size={36} />
                        <span className="flex-1 text-[15px] text-ink">{s.name}</span>
                        <span className="text-[12px] text-ink-3">{EVENT_GROUPS.find((g) => g.key === s.group)?.label}</span>
                    </button>
                ))}
            </RowGroup>
        </div>
    );
}
