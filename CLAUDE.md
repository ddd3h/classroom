# classroom-bot — Google Classroom 指導報告ツール

塾の指導報告を Google Classroom に「資料」として投稿するツール一式です。
このリポジトリはデモデータのみを含みます。実名・生徒情報・クラス ID・API キー・OAuth 証明書はコミットしないでください。

## 主系: Web ツール + CLI

- **Web ツール** `server.js`: カレンダー由来の授業一覧から報告を書き、AI 校正 → 確認 → Classroom 投稿を行う。設計は `docs/2026-11-20-report-web-design.md`
- **CLI** `api.js`: ブラウザなしで Classroom を操作する。
  - `node api.js auth` — OAuth 認証（`token.json` を作成）
  - `node api.js courses` — クラス一覧
  - `node api.js topics <courseId>` — トピック一覧
  - `node api.js list <courseId> [n]` — 資料一覧
  - `node api.js show <courseId> <title>` — 資料の詳細
  - `node api.js post <courseId> "<title>" <topic|-> <bodyFile|-> [--draft] [--force]`
  - **投稿前に本文を人に見せて確認を取る**（保護者が読むため）
- **外部/AI 用 API**: `/ext/api/...` を `Authorization: Bearer crt_...` で呼ぶ。トークンは画面の「設定」で作成・無効化する。説明書は `docs/api-for-ai.md`
- **Google 認証**: `token.json` の refresh token を使う。OAuth アプリを Testing のまま運用すると 7 日で失効する。失効時は画面の再認証バナー、または `node api.js auth`
- **カレンダー**: Classroom クラス付属カレンダーの授業タイトルを `生徒｜科目｜種別｜講師[｜メモ]` に構造化して使う（`restructure.mjs`、元タイトルは `extendedProperties.private.origTitle`）
- API で作った資料は API で編集できる。画面から作った既存資料は API では編集できない（Google 仕様）
- 並び順の修正（`上に移動`）は API に無いため、必要ならブラウザで行う

## 環境

- Node.js >= 22.13
- `npm test` でテスト
- 秘密ファイル（`client_secret.json` / `token.json` / `.env` / `data/`）は git 管理外
- 本番は `HOST=127.0.0.1` で待ち受け、Cloudflare Access / Tunnel などで保護する
- 初回起動時のデモ講師・クラスは `lib/config.js` の `DEFAULT_TEACHERS` / `COURSE_SEED`

## 投稿フォーマット

ユーザーが貼るテキストは `【N】名前 M/D` 見出し＋本文の連続。見出し行を除いた本文を使う。

- タイトル: `YYYY/MM/DD 指導報告`（日付は見出しの M/D から、年は当年）
- 見出しに M/D が無い場合は、勝手に今日と決めずユーザーに確認する。既存投稿の日付一覧を判断材料として出すと早い
- 本文:
  - `時間：HH:MM〜HH:MM`
  - `担当講師：<講師>`
  - `◯本日の学習内容`
  - `◯次回までの宿題`
- `◯本日の学習内容` は 3 行以上を心がけ、保護者向けに前向きな表現にする。弱点は「次回また練習します」などに言い換える。メモに無い事実を足さない

## クラス対応表（テンプレート）

実際のクラス名・ID・トピックは自分の環境で確認して埋める。**このファイルに実データを書かない。**

classwork URL は `https://classroom.google.com/w/<CLASS_ID>/t/all`。

| 生徒（呼び名） | クラス名 | クラス ID | トピック |
|---|---|---|---|
| 生徒A | クラスA | `<CLASS_ID_A>` | `指導報告` |
| 生徒B | クラスB | `<CLASS_ID_B>` | `数学指導報告` / `国語指導報告` |
| 生徒C | クラスC | `<CLASS_ID_C>` | `指導報告` |

- 同じ姓の生徒がいる場合はフルネームが無ければユーザーに確認する
- 表に無いクラスはホーム `classroom.google.com/h` の `a[href*="/c/"]` から取得する（表示テキストではなく href の ID を使う）
- トピック未確認のクラスは classwork ページの `main` innerText で実在するトピック名を確認する
- 未知クラスは `数学指導報告` → `指導報告` の順で探し、どちらも無ければ投稿せずユーザーに選択肢を出す

## 投稿レシピ（ブラウザ自動操作・参考）

`page` は puppeteer の Page。セレクタは Google Classroom の UI 変更で変わるため、実行前に画面を確認する。

```js
const title = '2026/08/27 指導報告';
const topic = '数学指導報告';
const body = `時間：19:00〜20:20
担当講師：講師A
...`;
await page.goto('https://classroom.google.com/w/<CLASS_ID>/t/all', { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 2500));
// 作成 → 資料
await page.evaluate(() => { [...document.querySelectorAll('main button, main [role="button"]')].filter((e) => /作成/.test(e.textContent || ''))[0].click(); });
await new Promise((r) => setTimeout(r, 1500));
await page.evaluate(() => { [...document.querySelectorAll('[role="menuitem"], li')].filter((e) => /資料/.test((e.textContent || '').trim()) && !/投稿を再利用/.test(e.textContent))[0].click(); });
await new Promise((r) => setTimeout(r, 3500));
// タイトル
await page.evaluate(() => { document.querySelector('textarea').focus(); });
await page.keyboard.type(title);
// 本文（page.click で本文欄をフォーカスする。1 行ずつ type + Enter）
await page.click('[contenteditable="true"]');
await new Promise((r) => setTimeout(r, 400));
const lines = body.split('\n');
for (let i = 0; i < lines.length; i++) {
  if (lines[i]) await page.keyboard.type(lines[i]);
  if (i < lines.length - 1) await page.keyboard.press('Enter');
}
// トピック
await page.evaluate(() => { const els = [...document.querySelectorAll('div')].filter((e) => (e.textContent || '').trim() === 'トピックなし'); els[els.length - 1].click(); });
await new Promise((r) => setTimeout(r, 1200));
await page.evaluate((t) => { const o = [...document.querySelectorAll('[role="option"], [role="menuitem"]')].filter((e) => (e.textContent || '').trim() === t); o[o.length - 1].click(); }, topic);
await new Promise((r) => setTimeout(r, 1200));
// 投稿前に title/body を確認してから投稿
await page.evaluate(() => { const b = [...document.querySelectorAll('button, [role="button"]')].filter((e) => (e.textContent || '').trim() === '投稿').find((x) => !x.disabled); b.click(); });
await new Promise((r) => setTimeout(r, 4000));
```

確認: classwork ページを再読込し、`main` の innerText にタイトルが含まれるか。`下書き` から `投稿日: HH:MM` に変わっていれば成功。

## 投稿時の落とし穴

### 既存の空下書きがある

投稿前に classwork の innerText を見て、同じタイトルが `下書き` で存在しないか確認する。存在したら新規作成せず、その下書きを編集して投稿する。

下書きを開く手順（`a[href]` は無く div クリック）:

```js
await page.evaluate(() => {
  const els = [...document.querySelectorAll('main [role="button"], main li, main div')].filter((e) => (e.textContent || '').includes('2026/08/31 指導報告'));
  els[els.length - 1].click();
});
await new Promise((r) => setTimeout(r, 2000));
await page.evaluate(() => { [...document.querySelectorAll('a,button,[role="button"]')].filter((e) => (e.textContent || '').trim() === '資料を編集')[0].click(); });
await new Promise((r) => setTimeout(r, 4500));
```

下書きにはトピックが設定済みのことが多い。`トピックなし` の div が 0 件ならトピック選択はスキップする。

### 下書きからの投稿は確認ダイアログが出る

新規作成フローには無いが、既存下書きを投稿すると `「<タイトル>」を投稿しますか？` ダイアログが挟まる。1 回目の `投稿` クリックだけで判断せず、ダイアログも処理する:

```js
await page.evaluate(() => { const b = [...document.querySelectorAll('button, [role="button"]')].filter((e) => (e.textContent || '').trim() === '投稿').find((x) => !x.disabled); b.click(); });
await new Promise((r) => setTimeout(r, 3000));
await page.evaluate(() => {
  const dlg = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter((d) => /投稿しますか/.test(d.innerText || ''))[0];
  if (!dlg) return false;
  [...dlg.querySelectorAll('button,[role="button"]')].filter((e) => (e.textContent || '').trim() === '投稿')[0].click();
  return true;
});
await new Promise((r) => setTimeout(r, 6000));
```

投稿ボタンは分割ボタン（`投稿` + `arrow_drop_down`）。`textContent.trim() === '投稿'` の完全一致で本体側だけ拾う。

### `*入力が必要です` は無視してよい

タイトル欄の下に常時 DOM 上に存在する装飾テキスト。タイトルが入っていても表示される。バリデーションエラーと誤読しない。詰まったらスクリーンショットで実画面を見るのが早い。

### 本文欄のセレクタ

本文欄の `aria-label="説明…"` は UI 変更で無くなることがある。`[contenteditable="true"]` で指定する（ページ内に 1 個）。トピック設定後も `body.innerText.includes('トピックなし')` は true のまま（非表示のメニュー項目が残る）なので、トピック設定の検証には使わない。

### 過去日付を後から投稿すると並び順が崩れる

授業タブは投稿時刻順（新しいものが上）。古い日付を後から投稿すると最新の報告より上に出る。投稿後に classwork の日付行の順番を確認し、崩れていたら本来一番上に来る項目の ⋮ → `上に移動` で直す。

### 入力直後の innerText は空行が 2 重に見える

`\n\n\n` に見えても保存後に読み直すと `\n\n`（空行 1 つ）。実害なし、直そうとしない。

### 投稿済み資料を後から編集する

下書き編集とは別フロー。classwork の行を展開して出てくる「資料を表示」リンクの実体は `href="/c/<CLASS_ID>/m/<MATERIAL_ID>/details"` なので、そこへ直接 `page.goto` するのが早い。

```js
await page.evaluate(() => { document.querySelector('[role="button"][aria-label="2026/09/10 指導報告"]').click(); });
await new Promise((r) => setTimeout(r, 1500));
const href = await page.evaluate(() => {
  const li = [...document.querySelectorAll('li')].filter((li) => (li.textContent || '').includes('2026/09/10 指導報告') && (li.textContent || '').includes('投稿日'))[0];
  return li.querySelector('a[href*="/details"]').getAttribute('href');
});
await page.goto('https://classroom.google.com' + href, { waitUntil: 'networkidle2', timeout: 60000 });
// 右上 ⋮ →「編集」
await page.evaluate(() => { [...document.querySelectorAll('button,[role="button"]')].filter((e) => /その他のオプション|オプション/.test(e.getAttribute('aria-label') || ''))[0].click(); });
await new Promise((r) => setTimeout(r, 1000));
await page.evaluate(() => { const items = [...document.querySelectorAll('[role="menuitem"], li, div')].filter((e) => (e.textContent || '').trim() === '編集'); items[items.length - 1].click(); });
await new Promise((r) => setTimeout(r, 3000));
// 本文差し替え（OS に合わせて Meta / Control を選ぶ）
await page.click('[contenteditable="true"]');
await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
await page.keyboard.press('Backspace');
// body.split('\n') を type + Enter でタイプ
// ボタンは「投稿」ではなく「保存」
await page.evaluate(() => { const b = [...document.querySelectorAll('button, [role="button"]')].filter((e) => (e.textContent || '').trim() === '保存').find((x) => !x.disabled); b.click(); });
```

確認: 詳細ページの日時表示が `17:03　（最終編集: 17:11）` のように変われば成功。

## 予備: ブラウザ自動操作ドライバ

1. `FIREFOX_PROFILE=/path/to/profile ./start.sh` を実行 → `DRIVER_READY` を待つ
2. `curl -s -X POST localhost:8765 --data-binary @- <<'EOF' ... EOF` で JS を送る
3. 投稿後、授業タブにタイトルが存在するか確認
4. `./stop.sh` で停止

ドライバは HTTP eval サーバ。POST ボディの JS が `async` 関数の中身として実行される。
使える変数: `page`（puppeteer Page）/ `browser` / `shot('name.png')`（スクリーンショット保存）/ `setPage(p)`。

**WebDriver BiDi はセッション 1 個のみ。別プロセスから `puppeteer.connect` は不可。必ずこのドライバ経由で操作する。**

`driver.js` は `FIREFOX_BIN`（未設定時は macOS の既定パス）と `./ff-profile` を使う。`ff-profile/` は自動化専用の永続プロファイル。**本物のブラウザプロファイルから再コピーしない。**

## ファイル構成

- `server.js` — HTTP サーバの入口
- `lib/` — Google クライアント、DB、タイトル解析、授業一覧、AI 校正、認証
- `public/` — 素の HTML/JS/CSS
- `api.js` — Classroom CLI
- `restructure.mjs` — カレンダータイトルの一括構造化
- `start.sh` / `driver.js` / `stop.sh` — 旧ブラウザ自動操作（予備）
- `deploy/` — nginx 設定テンプレートとインストール例

## トラブルシューティング

- **Google がログインをブロックする**: 自動操作ブラウザでは「このブラウザまたはアプリは安全でない可能性があります」が出ることがある。`stop.sh` → `ff-profile/user.js` を削除 → 通常の Firefox でプロファイルを開いて手動ログイン → 終了して `start.sh`
- **本物のプロファイルの cookie コピーは不安定**: Firefox 稼働中は排他ロック＋WAL 未反映で古い状態が写る。やらない
- **Firefox の同一プロファイル二重起動は不可**: 自動化プロファイルは独立なので本物と共存できる
- **ユーザーの本物のプロファイルには一切触らない**
- **OAuth が `invalid_grant`**: refresh token の失効。画面の再認証バナー或いは `node api.js auth` で更新する
- **AI がタイムアウト**: 30 秒で打ち切り。メモを短くするか、本文を手で書く
