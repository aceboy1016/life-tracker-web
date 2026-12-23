# LifeTracker (Web) 仕様書 — AI エージェント向け

このリポジトリで作業する AI エージェント（Codex、Claude Code など）向けの仕様書。作業を始める前に必ず読むこと。

- 本番: https://life-tracker-web.vercel.app （Vercel、`main` への push で自動デプロイ）
- オーナーとのやりとりは **日本語** で行う。UI の文言も日本語。

## 1. このアプリの目的

「あれ、いつだっけ？」をなくすための個人用アプリ。ここを見れば次のことがわかる、という状態を目指している。

- **今日は何の日か**：誕生日、記念日（プロポーズから2年 など）、節目の日（付き合って3,000日 など）
- **あの日から何日経ったか**：入社日、購入日、契約日、業務委託の開始日などからの経過期間
- **誰の誕生日がいつか、あと何日か**
- **誰に何をもらったか**：お祝いをもらった人と、お返しの状況（相手のお祝いのときに返すため）

## 2. デザイン方針（オーナーの要望。変えるときは必ず確認する）

- **色は淡く、控えめに。** カラフルなものは不可。オフホワイトを基調にし、アイコンの背景などに淡い色を少しだけ使う。トークンは `src/app/globals.css` にある（`canvas` / `surface` / `ink` / `accent` / `alert` / `tint-*`）。新しい色は直接書かず、トークンを使う。
- **絵文字は使わない。** アイコンは `src/lib/icons.tsx` の自作 SVG を使う（線のみ、24px グリッド、`strokeWidth 1.6`）。追加するときは 5 列のグリッドが埋まる数に揃える（現在 30 個）。
- **ポエム調の文言は使わない。** 「あれ、最後に…」のような語りかけはせず、事実を短く書く。
- **アニメーションは入れない。**
- **経過期間は「◯年◯ヶ月◯日」で表示する。** 「10年前」のように丸めない（`spanParts` / `SpanText`）。
- ライト / ダークの両方に対応する（`prefers-color-scheme`）。フォントは Zen Kaku Gothic New（日本語）と Inter（数字）。
- スマホ（iPhone をホーム画面に追加して使う PWA）が主な利用環境。

## 3. 技術スタック

- Next.js 16（App Router、Turbopack）、React 19、TypeScript、Tailwind CSS v4
- Firebase：Authentication（メール/パスワード）、Firestore、Cloud Messaging（Web Push）
- `firebase-admin`：サーバー側（通知送信）
- `date-fns`、`lucide-react`（SVG アイコン。一部の UI でのみ使う）
- ホスティング：Vercel（Cron で毎朝の通知を送る）

## 4. コマンド

```bash
npm install
npm run dev        # http://localhost:3000
npx tsc --noEmit   # 型チェック
npm run lint       # ESLint
npm run build      # 本番ビルド（push 前に必ず通す）
```

- ローカルで動かすには、`.env.local` に Firebase の Web 設定（`NEXT_PUBLIC_FIREBASE_*`）が必要。
- **既知の lint エラーが 1 件ある**：`src/contexts/AuthContext.tsx` の `react-hooks/set-state-in-effect`。以前からあるもので、ビルドは通る。新しいエラーを増やさないこと。
- テストフレームワークは入っていない。変更したら、型チェック、ビルド、画面での確認で検証する（8 章）。

## 5. ディレクトリ構成

```
src/
  app/
    page.tsx              ログイン状態で AuthPage / Dashboard を出し分け
    layout.tsx            フォント、viewport（maximumScale: 1）、テーマ色
    globals.css           色トークン（ライト/ダーク）
    manifest.ts, icon.svg, apple-icon.tsx   PWA 用
    providers.tsx         AuthProvider と Service Worker の登録
    api/cron/daily-digest/route.ts      毎朝の通知（Vercel Cron が呼ぶ）
    api/notifications/test/route.ts     「テスト通知を送る」
  components/
    Dashboard.tsx         画面全体（タブ：ホーム / 誕生日 / いただきもの / 設定）とホームタブ
    EventCard.tsx         ホームの 1 行（EventRow）
    AddEventModal.tsx     項目の追加（GroupPicker も定義）
    EventDetailModal.tsx  項目の詳細・編集・削除
    BirthdaysTab.tsx / BirthdaySheet.tsx   誕生日タブ / 追加・詳細・編集
    GiftsTab.tsx / GiftSheet.tsx           いただきものタブ / 追加・編集
    SettingsTab.tsx       通知のオン/オフ、テスト通知、ログアウト
    AuthPage.tsx          ログイン・新規登録・パスワード再設定
    ui.tsx                共通部品（Sheet, Segmented, Switch, Pill, SpanText, IconPicker, Toast, ボタンのクラスなど）
  hooks/
    useEvents.ts / useBirthdays.ts / useGifts.ts   Firestore の購読と書き込み
    useNow.ts             1 分ごとに再描画するための現在時刻
  lib/
    time.ts               日付計算（経過期間、記念日、節目の日、誕生日）。サーバーからも使うので React を import しない
    digest.ts             毎朝の通知文を作る（純粋関数）
    firebase.ts           クライアントの Firebase 初期化
    firebaseAdmin.ts      サーバーの Firebase Admin（通知送信、データ読み込み）
    notifications.ts      通知の許可、FCM トークンの登録・解除
    icons.tsx             SVG アイコン一覧、IconTile、Avatar
  types/index.ts          型、分類（EVENT_GROUPS）、選択肢の定数
public/sw.js              Service Worker（プッシュを受けて通知を表示）
scripts/
  setup-notifications.sh  通知用の環境変数を Vercel に登録して再デプロイ（オーナーの Mac で実行）
  import-notion-data.mjs  過去に一度だけ使った Notion からの取り込みスクリプト
```

## 6. データモデル（Firestore）

ユーザーが操作するデータはユーザーごとに `users/{uid}/...` の下に置く。セキュリティルール（`firestore.rules`）は「本人だけが自分の `users/{uid}` 以下を読み書きできる」。

### `users/{uid}/events` — ホームの項目

| フィールド | 型 | 説明 |
|---|---|---|
| `name` | string | 名前 |
| `group` | string | 分類（下の表）。ないデータは `kind === 'milestone'` なら `milestone`、それ以外は `other` として扱う |
| `lastExecutedDate` | Timestamp | 数え始める日（起きた日、買った日、契約した日、前回やった日）。日付だけを選ぶ場合は**ローカル（日本時間）の 0 時**で保存する（`fromDateInputValue`） |
| `icon` | string | `src/lib/icons.tsx` のキー。ないデータは `category` から決める |
| `notes` | string | メモ |
| `category` | string | 旧フィールド。旧 iOS アプリ由来の日本語（「一般」「社交」など）が入っていることがある。UI では使わない |
| `userId`, `createdAt` | | |

古いデータには `kind`、`createdDate`、`photoURL` などの旧フィールドが残っていることがある。消さなくてよい。

**分類（`group`）**：定義は `EVENT_GROUPS`（`src/types/index.ts`）。

| キー | 表示名 | 記念日・節目の日の表示と通知 | 「日付を今日に更新」 |
|---|---|---|---|
| `milestone` | 人生の節目 | あり | なし |
| `business` | 仕事・ビジネス | あり | なし |
| `purchase` | 買ったもの | なし | あり |
| `contract` | 契約・入会 | なし | あり |
| `routine` | 定期的なこと | なし | あり |
| `other` | その他 | なし | あり |

どの分類が記念日の対象かは `tracksAnniversaries(group)` で判定する。対象を変えるときは、この関数だけを直せばよい。

### `users/{uid}/birthdays`

`name`、`reading`（フリガナ。検索に使う）、`month`（1〜12）、`day`、`year`（任意。年齢の表示に使う）、`relation`（家族 / パートナー / 友人 / 仕事 / その他）、`remindDaysBefore`（0 = 当日のみ、1、3、7。初期値は 7）、`notes`、`createdAt`。

### `users/{uid}/gifts`

`from`（くれた人）、`occasion`（`GIFT_OCCASIONS` のどれか）、`item`、`amount`（数値または null）、`date`、`returned`（お返し済みか）、`returnNote`（お返しの内容、または予定）、`notes`、`createdAt`。画面では、くれた人ごとにまとめて表示する。

### `users/{uid}/fcmTokens/{token}`

通知を受け取る端末。`token`、`userAgent`、`createdAt`。送信に失敗した無効なトークンは、サーバーが自動で削除する。

### `dailyDigestClaims/{uid}/days/{YYYY-MM-DD}` — サーバー専用の通知送信権

日本時間の日付ごとに、送信前に `create()` で原子的に作成する。`claimedAt`（Timestamp）は送信権を確保した時刻で、送信成功を示すものではない。既存のクライアントルールではアクセス不可。Firebase Adminだけが扱う。同時実行・同日再実行は既存記録があれば送信しない。通知内容または登録端末がなければ記録しない。

重複防止を優先し、記録後の送信失敗・タイムアウト・プロセス停止でも記録を解除しない。同日は自動再送せず、通知が欠落する場合がある。過去日の記録も残す。「テスト通知」は対象外。FCMや端末側の配信・表示まで厳密に1回と保証する仕組みではない。

## 7. 日付と通知のルール

- 経過期間は暦日で数える（`toYMD` → `daysBetween` / `spanParts`）。時刻の差で割り算しない。
- 記念日の基準日が 2 月 29 日のときは、うるう年でない年は 2 月 28 日を記念日とする。
- 節目の日は 100, 200, 300, 500, 1000, 1500, 2000, 2500, 3000, 4000〜10000 日（`ROUND_DAYS`）。
- サーバー側では「今日」を `Asia/Tokyo` で判定する（`timeZone` 引数）。
- **毎朝の通知**：`vercel.json` の Cron（`0 23 * * *` UTC = 日本時間 8:00）が `/api/cron/daily-digest` を呼ぶ。Vercel の無料プランでは最大 1 時間ずれる。
  - 内容：今日の誕生日、今日が記念日・節目の日の項目（`tracksAnniversaries` の分類だけ）、`remindDaysBefore` 日前の誕生日のお知らせ。
  - 1 日 1 通にまとめる。何もない日は送らない（`buildDigest` が `null` を返す）。
  - 「しばらくやっていないこと」の通知は、わかりにくいという理由で**廃止した**。戻さないこと。
- 通知はデータのみのメッセージ（`webpush.data`）で送り、`public/sw.js` が表示する。
- iPhone では、ホーム画面に追加したアプリでしか通知を受け取れない（iOS 16.4 以降）。

### 環境変数（Vercel の Production に登録済み）

| 変数 | 種類 | 説明 |
|---|---|---|
| `NEXT_PUBLIC_FIREBASE_*` | 公開 | Firebase の Web 設定 |
| `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | 公開（config） | Web Push の公開鍵 |
| `FIREBASE_SERVICE_ACCOUNT` | 秘密（secret） | サービスアカウントの JSON を 1 行にしたもの |
| `CRON_SECRET` | 秘密（secret） | Cron の認証。Vercel が `Authorization: Bearer` に付けて送る |

**サービスアカウントの鍵や秘密の値は、絶対にコミットしない。** ログやチャットにも出さない。

## 8. 作業の進め方

1. `main` から作業用のブランチを切る。`main` に直接 push しない。
2. 変更したら `npx tsc --noEmit`、`npm run lint`（エラーが増えていないこと）、`npm run build` を通す。
3. UI を変えたら画面で確認する。375px と 390px の幅で、横にはみ出さないことも確かめる（`document.documentElement.scrollWidth === innerWidth`）。
   - Firebase なしで確認するときは、`src/hooks/use*.ts` と `src/contexts/AuthContext.tsx` を一時的にモックに差し替えて `npm run dev` する。**モックは絶対にコミットしない**（コミット前に `git status` と `git diff` で、元に戻っていることを確認する）。
4. プルリクエストを作る。Vercel がプレビュー用にデプロイし、その結果がコミットのステータスに出る。成功したら `main` にマージする。マージすると本番に自動でデプロイされる。
5. 本番のデータ（Firestore）を直接書き換えるのは、オーナーが頼んだときだけ。消す前には中身を控えておく。

## 9. 気をつけること

- **iOS の入力欄の自動拡大**：16px 未満の文字の入力欄をタップすると、iOS Safari が画面を拡大したまま戻らなくなり、ヘッダーや下のタブが切れる。入力欄は `text-base`（16px）以上にする。`viewport` の `maximumScale: 1` も外さない。
- **`src/lib/time.ts` と `src/lib/digest.ts` に React の hooks を入れない。** API ルート（サーバー）からも import しているので、ビルドが失敗する。hooks は `src/hooks/` に置く。
- 日付の入力欄（`<input type="date">`）の値を `new Date('2026-01-01')` で変換すると UTC として解釈され、日付がずれる。`fromDateInputValue` を使う。
- iOS のセーフエリア：ヘッダーは `pt-[env(safe-area-inset-top)]`、下のタブは `pb-[env(safe-area-inset-bottom)]`。
- 削除するときは確認を挟む（もう一度押すと削除）。日付を更新したときは「元に戻す」を出す（`Toast`）。
- 新しい分類やアイコンを足すときは、`EVENT_GROUPS`、`tracksAnniversaries`、`ICONS`、README の該当箇所をまとめて更新する。
