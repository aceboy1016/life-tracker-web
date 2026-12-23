# LifeTracker (Web)

「あの日から何日」「前回はいつ」「誰に何をもらったか」をひとつの場所で確認できるアプリ。Next.js + Firebase、Vercel にデプロイ。

AI エージェント（Codex、Claude Code など）向けの仕様書は [AGENTS.md](AGENTS.md) を参照。

- **ホーム**：登録した日付からの経過（◯年◯ヶ月◯日）を `group` ごとに表示
  - 人生の節目（`milestone`）：記念日・節目の日（100日、1,000日…）もお知らせ
  - 仕事・ビジネス（`business`）：業務委託や事業の開始日。人生の節目と同じく周年・節目の日をお知らせ
  - 買ったもの（`purchase`）／契約・入会（`contract`）／定期的なこと（`routine`）／その他（`other`）
- **誕生日**（`users/{uid}/birthdays`）：次の誕生日まで何日・何歳になるか。当日と、人ごとに選んだ日（前日／3日前／1週間前）に通知
- **いただきもの**（`users/{uid}/gifts`）：くれた人ごとの一覧とお返し状況

## 開発

```bash
npm install
npm run dev
```

`.env.local` に Firebase の Web 設定（`NEXT_PUBLIC_FIREBASE_*`）を入れてください。

## 回帰テスト

```bash
node --test tests/regressions.test.mjs
```

月末・うるう年の経過期間と、通知のアカウント紐付け・ログアウト時の解除を確認します。Firebase はモック化し、本番データや通知送信にはアクセスしません。
経過期間は、基準日の「日」を各月の末日までに収めて満月数を数え、残りを暦日で表示します（1月31日→3月1日は、平年・うるう年ともに1ヶ月1日）。

## 通知（毎朝 8:00 ごろのまとめ通知）

誕生日（当日と事前リマインド）と「人生の節目」「仕事・ビジネス」の記念日・節目の日を、毎朝 8:00（JST）ごろ Web Push で 1 通にまとめて送ります（該当がない日は送りません）。
スマホではホーム画面に追加したアプリから「設定 → この端末で受け取る」で有効になります（iPhone は iOS 16.4 以降・ホーム画面に追加が必須）。

通知設定は端末とアカウントの組み合わせで管理します。ログアウトすると、その端末の通知も解除します。解除に失敗した場合はログアウトせずエラーを表示するため、接続を確認して再試行してください。再ログイン後は必要に応じて通知をオンにしてください。
旧バージョンで登録した端末は、設定から通知をオンにし直すと、旧トークンを失効させて現在のアカウントに登録し直します。

### かんたん設定（Vercel CLI が入った Mac で）

Firebase コンソールで VAPID 公開鍵とサービスアカウント JSON を用意してから（取得場所はスクリプト冒頭のコメント参照）:

```bash
./scripts/setup-notifications.sh ~/Downloads/lifetracker-dc521-firebase-adminsdk-xxxx.json
```

3つの環境変数を本番に登録して再デプロイします。

### 必要な環境変数（Vercel → Settings → Environment Variables）

| 変数 | 取得場所 |
| --- | --- |
| `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | Firebase コンソール → プロジェクトの設定 → Cloud Messaging → ウェブプッシュ証明書 →「鍵ペアを生成」した公開鍵 |
| `FIREBASE_SERVICE_ACCOUNT` | Firebase コンソール → プロジェクトの設定 → サービスアカウント →「新しい秘密鍵を生成」で落ちる JSON の中身を 1 行で貼り付け |
| `CRON_SECRET` | 任意のランダム文字列（例: `openssl rand -hex 32`）。Vercel Cron が自動で `Authorization` ヘッダーに付けます |

設定後に再デプロイしてください。送信は `vercel.json` の Cron（`0 23 * * *` UTC = 8:00 JST）が `/api/cron/daily-digest` を呼びます。

### 仕組み

- `public/sw.js` — プッシュを受けて通知を表示する Service Worker
- `src/lib/notifications.ts` — 通知の許可・FCM トークン取得（`users/{uid}/fcmTokens/{token}` に保存）
- `src/app/api/cron/daily-digest` — 毎朝のまとめ通知を送信（無効になったトークンは自動削除）
- `src/app/api/notifications/test` — 設定画面の「テスト通知を送る」
