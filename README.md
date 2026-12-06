# 指導報告 Web ツール

塾の講師が Google カレンダーの授業一覧から指導報告を書き、AI（OpenCode Go）で校正して Google Classroom に「資料」として投稿する Web ツールです。

- Node 単体で動作（`node:http` + `node:sqlite`）。フロントは素の HTML/JS でビルド不要
- Google Classroom / Google Calendar と REST API で連携
- AI 校正は OpenCode Go（OpenAI 互換 API）を利用
- テスト: `npm test`

> このリポジトリにはデモ用のダミー講師・生徒データだけが含まれます。
> 実運用では画面の「設定」から講師・クラスを登録するか、`lib/config.js` のシードを自分の環境に合わせて編集してください。
> **実名・生徒情報・API キー・OAuth 証明書はコミットしないでください。**

## 必要なもの

- Node.js >= 22.13（`node:sqlite` をフラグなしで使うため）
- Google Cloud プロジェクト
  - Google Classroom API と Google Calendar API を有効化
  - OAuth 同意画面（外部・Testing 可）
  - OAuth クライアント ID（デスクトップ アプリ）を作成し、`client_secret.json` をダウンロード
- OpenCode Go の API キー（AI 校正を使う場合）

## セットアップ

```bash
npm install          # puppeteer-core（旧ブラウザ自動操作を使う場合のみ実質必要）
cp .env.example .env # 必要な値を記入
node api.js auth     # ブラウザで Google を認可 → token.json を作成
node server.js       # http://127.0.0.1:8787
```

`client_secret.json` と `token.json` はリポジトリ直下に置きます（`.gitignore` 済み）。
`token.json` は `node api.js auth` または画面上部の再認証バナーから作成・更新できます。

### 環境変数

| 変数 | 既定値 | 説明 |
|---|---|---|
| `PORT` | `8787` | 待ち受けポート |
| `HOST` | `127.0.0.1` | 待ち受けアドレス |
| `DATA_DIR` | `./data` | SQLite（`app.db`）の保存先 |
| `OPENCODE_API_KEY` | — | OpenCode Go の API キー |
| `LLM_MODEL` | `deepseek-v4.1-flash` | 使用するモデル |
| `GOOGLE_LOGIN_HINT` | — | 再認証時に開く Google アカウント（任意） |
| `CLIENT_SECRET_PATH` | `./client_secret.json` | OAuth クライアント設定のパス |
| `TOKEN_PATH` | `./token.json` | refresh token のパス |
| `CF_ACCESS_TEAM_DOMAIN` | — | Cloudflare Access のチームドメイン（本番用） |
| `CF_ACCESS_AUD` | — | Cloudflare Access の Audience（本番用） |

`CF_ACCESS_TEAM_DOMAIN` と `CF_ACCESS_AUD` の両方を設定すると Cloudflare Access の JWT 検証が有効になります。未設定だと検証なし（ローカル開発向け）です。

## Docker

```bash
docker build -t report-tool .
docker run -d --name report-tool --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  -v "$PWD/data:/data" \
  -v "$PWD/secrets:/secrets" \
  -e OPENCODE_API_KEY=... \
  report-tool
# secrets/ に client_secret.json と token.json を置く
```

## Google 再認証

OAuth アプリを「Testing」のまま運用すると、refresh token は 7 日で失効します。失効すると画面上部に再認証バナーが出ます。

1. バナーの「Google を開く」→ 連携する Google アカウントで「許可」
2. 「接続できません」ページのアドレスバーの URL（`http://127.0.0.1:53682/?state=...&code=...`）をコピー
3. バナーの入力欄に貼って「完了」→ `token.json` が更新される

予備手段: 手元の PC で `node api.js auth` を実行し、生成された `token.json` をサーバへコピーして再起動します。

> `GOOGLE_LOGIN_HINT` を設定すると、再認証時に開くアカウントを固定できます。

## セキュリティ

このアプリ自体にはログイン機能がありません。**必ず Cloudflare Access / Tunnel、VPN、リバースプロキシの Basic 認証などで外側から保護してください。** `HOST=127.0.0.1` で待ち受け、Tunnel などから流す構成を想定しています。

## データ

- `data/app.db`（SQLite）: 講師・クラス設定・報告の下書きと投稿記録・AI 使用ログ
- 講師の追加・無効化、クラスの生徒名・既定講師は画面右上「設定」から変更できます
- 初回起動時のデモデータは `lib/config.js` にあります

## 補助スクリプト

- `api.js` — Classroom CLI（`courses` / `topics` / `list` / `show` / `post` / `auth`）
- `restructure.mjs` — カレンダータイトルの一括構造化（dry-run → `--apply`、`--revert` で元に戻す）
- `start.sh` / `driver.js` / `stop.sh` — 旧ブラウザ自動操作（予備。`FIREFOX_BIN` / `FIREFOX_PROFILE` の設定が必要）

## ドキュメント

- 設計: `docs/2026-11-20-report-web-design.md`
- AI エージェント向け API: `docs/api-for-ai.md`
- 開発・運用メモ: `CLAUDE.md`

## デプロイ例

`deploy/` に nginx の設定テンプレートとインストール例があります。ドメインは `classroom.example.com` のプレースホルダーなので、自分の環境に置き換えてください。

```bash
DOMAIN=classroom.example.com sudo -E bash deploy/install-nginx.sh
```
