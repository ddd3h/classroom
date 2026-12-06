# 指導報告 Web ツール Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 講師がカレンダー由来の授業一覧から1クリックで報告を書き、AI 校正→確認→Classroom 投稿できるローカル Web ツール。

**Architecture:** Node 単体プロセス（`node:http` + `node:sqlite`）。Google（Classroom/Calendar）は operator の refresh token で REST 直叩き。フロントは `public/` の素の HTML/JS（ビルドなし）。純粋ロジック（タイトル解析・本文組み立て・資料と予定の紐づけ）は `lib/` に分離して単体テスト。

**Tech Stack:** Node >= 22.13（`node:sqlite`, `node:test`, global `fetch`）。npm 依存なし。

**Spec:** `docs/2026-11-20-report-web-design.md`

## Global Constraints

- 外部 npm 依存ゼロ（既存 `puppeteer-core` はブラウザ版用。新コードからは使わない）
- タイムゾーン `Asia/Tokyo` 固定。日付・時刻は必ず JST に変換してから比較・表示
- タイトル形式 `生徒｜科目｜種別｜講師[｜メモ]`（全角 `｜`）。`extendedProperties.private` キー: `student, subject, kind, teacher, note, courseId, origTitle, v`（`v='1'`）
- 授業系種別 `通常 振替 補習 特訓 体験 自習`、非授業 `テスト 模試 面談 行事 課題`
- 報告タイトル `YYYY/MM/DD 指導報告`、同日同トピック2件目のみ `YYYY/MM/DD 指導報告（<種別>）`
- 本文 `時間：HH:MM〜HH:MM\n担当講師：<講師>\n\n◯本日の学習内容\n<learning>\n\n◯次回までの宿題\n<homework>`
- LLM: `POST https://opencode.ai/inference/go/v1/chat/completions`、ヘッダ `Authorization: Bearer $OPENCODE_API_KEY`、`x-opencode-session: report-<eventId>`、`User-Agent: classroom-report-tool/1.0`。モデル `process.env.LLM_MODEL || 'deepseek-v4.1-flash'`
- 環境: `PORT`（既定 8787）、`HOST`（既定 127.0.0.1）、`DATA_DIR`（既定 `./data`）。`client_secret.json` / `token.json` / `.env` はリポジトリ直下から読む
- 秘密ファイル（`client_secret.json`, `token.json`, `.env`, `data/`, `ff-profile/`, `*.png`）は git 管理外
- 認証 UI は作らない
- テスト実行: `npm test`

## Review Focus

1. **手で崩されたカレンダータイトル**（半角 `|`、欄が3つ、前後空白）→ 半角も区切りとして受理、4欄未満は「未構造化」扱いで一覧の別枠に出る（例外で落ちない）。→ Task 2 `parseTitle` テスト
2. **Google トークン失効**（`invalid_grant` / 401）→ API は 503 `{reauth:true}`、画面上部に再認証バナー。→ Task 3 テスト
3. **LLM 応答が崩れる**（```json フェンス付き、前置き文あり、タイムアウト 30s）→ フェンス/前置きを剥がして JSON 抽出、失敗時は 502 とメッセージ、画面は手動入力に切替可。→ Task 5 テスト
4. **投稿ボタン二度押し**→ 同 eventId の投稿は直列化、2回目は 409（Classroom に2件作らない）。→ Task 7 テスト
5. **UTC で返る dateTime・終日予定・深夜帯**（例 `2026-11-12T10:00:00Z` → 11/12 19:00）→ JST 日付で紐づけ。終日予定は一覧に出さない。→ Task 4 テスト

---

### Task 1: リポジトリ準備・タイトル系共通化の土台

**Files:**
- Create: `.gitignore`, `package.json`（`"type": "commonjs"` のまま、`scripts.test = "node --test test/"`, `engines.node = ">=22.13"` を追加）
- Create: `lib/config.js`

**Interfaces:**
- Produces: `COURSE_SEED: Record<courseName, {student: string, subject?: string, teacher: Record<subject|'*', string>}>`（`restructure.mjs` の `COURSES` をそのまま移す）、`studentFromCourseName(name: string): string`（`サンプル 太郎くん（CSコース）`→`サンプル太郎`。空白・`くん|さん`・括弧以降・`家庭教師|個別指導.*` を除去）、`TZ = 'Asia/Tokyo'`

- [ ] **Step 1:** `git init`、`.gitignore` に Global Constraints の秘密ファイル＋`node_modules/` を記載。`git status` で秘密ファイルが untracked 一覧に出ないこと確認
- [ ] **Step 2:** テスト `test/config.test.js`: `studentFromCourseName('テスト花子さん（SSコース）') === 'テスト花子'`, `('デモ一郎くん家庭教師') === 'デモ一郎'`, `('デモ五郎くん個別指導（練習用会員）') === 'デモ五郎'`
- [ ] **Step 3:** `npm test` → FAIL
- [ ] **Step 4:** `lib/config.js` 実装
- [ ] **Step 5:** PASS 確認 → commit `chore: init repo, course config`

### Task 2: タイトル解析・生成 `lib/titles.js`

**Files:**
- Create: `lib/titles.js`, `test/titles.test.js`
- Modify: `restructure.mjs`（`kindOf`/`parse`/`COURSES` を `lib/titles.js`・`lib/config.js` から import に置換。挙動不変）

**Interfaces:**
- Produces:
  - `LESSON_KINDS: Set<string>`, `ALL_KINDS: Set<string>`
  - `parseTitle(summary: string): {student, subject, kind, teacher, teachers: string[], note} | null` — `｜` or `|` で分割・trim。4欄以上かつ kind∈ALL_KINDS のときのみ object。`teachers` は講師欄を `・` で分割
  - `formatTitle({student, subject, kind, teacher, note}): string`
  - `guessFields(orig: string, cfg: {student, subject?, teacher}): {student, subject, kind, teacher, note}` — `restructure.mjs` の `parse`+既定講師解決をそのまま移植（講師は `cfg.teacher[subject] ?? cfg.teacher['*'] ?? '?'`、非授業は `-`）
  - `buildProps(fields, {courseId, origTitle}): Record<string,string>`

- [ ] **Step 1: 失敗テスト**
  - `parseTitle('サンプル太郎｜数学｜通常｜講師A｜19日前倒し分')` → `{student:'サンプル太郎',subject:'数学',kind:'通常',teacher:'講師A',teachers:['講師A'],note:'19日前倒し分'}`
  - `parseTitle('デモ二郎 | - | 通常 | 講師B・講師C')` → `teachers` が `['講師B','講師C']`、`note:''`
  - `parseTitle('サンプル太郎｜数学｜通常')` → `null`; `parseTitle('デモ二郎くん通常授業')` → `null`; `parseTitle('a｜b｜謎｜c')` → `null`
  - `formatTitle(parseTitle(x)) === x`（上の1例目）
  - `guessFields('【振替】サンプル花子さん通常授業（数学）', COURSE_SEED['サンプル 花子さん（SSコース）'])` → `{subject:'数学',kind:'振替',teacher:'講師A',note:''}`
  - `guessFields('デモ一郎くん漢検3級', seedデモ一郎)` → `{kind:'テスト',subject:'-',teacher:'-',note:'漢検3級'}`
- [ ] **Step 2:** FAIL 確認
- [ ] **Step 3:** 実装し `restructure.mjs` を import 化
- [ ] **Step 4:** PASS 確認。`node restructure.mjs` が `0 to change` を出す（既存カレンダーとの互換確認）
- [ ] **Step 5:** commit `feat: title parser module`

### Task 3: Google クライアント `lib/google.js`

**Files:**
- Create: `lib/google.js`, `test/google.test.js`

**Interfaces:**
- Produces（全て async、失敗時 `GoogleError{status, body}`、トークン失効時 `ReauthError`）:
  - `createGoogle({secretPath, tokenPath, fetchImpl = fetch})` → オブジェクト:
  - `listCourses(): [{id, name, calendarId}]`（ACTIVE, teacherId=me）
  - `listTopics(courseId): [{topicId, name}]`
  - `listMaterials(courseId): [{id, title, topicId, state, description, alternateLink, creationTime}]`（PUBLISHED+DRAFT）
  - `createMaterial(courseId, {title, description, topicId?}): material`（state PUBLISHED）
  - `patchMaterial(courseId, id, {description}): material`（`updateMask=description`）
  - `listEvents(calendarId, timeMinISO, timeMaxISO): event[]`（`singleEvents=true&timeZone=Asia/Tokyo&maxResults=2500`、cancelled 除外）
  - `getEvent(calendarId, eventId)`, `patchEvent(calendarId, eventId, {summary, extendedProperties})`
- access token はメモリに保持し期限 60 秒前に更新

- [ ] **Step 1: 失敗テスト**（`fetchImpl` をスタブ）
  - token エンドポイントが `{error:'invalid_grant'}` 400 → `listCourses()` が `ReauthError` を投げる
  - API が 401 → `ReauthError`
  - `listMaterials` が `nextPageToken` を辿って2ページ分を連結する
  - 2回連続呼び出しで token エンドポイントは1回だけ呼ばれる
- [ ] **Step 2:** FAIL → **Step 3:** 実装（`api.js` の `tokenRequest`/`call`/`all` を移植。`api.js` は `lib/google.js` を使う形にリファクタ、CLI 挙動は不変）→ **Step 4:** PASS、`node api.js courses` が従来通り出力
- [ ] **Step 5:** commit `feat: google client module`

### Task 4: 授業一覧の組み立て `lib/lessons.js`

**Files:**
- Create: `lib/lessons.js`, `test/lessons.test.js`

**Interfaces:**
- Consumes: Task 2 `parseTitle`, `LESSON_KINDS`; Task 3 の event/material 形
- Produces:
  - `toLesson(event, course): Lesson | {unstructured: true, ...}` — `Lesson = {eventId, recurringEventId, calendarId, courseId, courseName, date:'YYYY-MM-DD', start:'HH:MM', end:'HH:MM', student, subject, kind, teacher, teachers, note}`（JST 変換。終日予定は `null` を返す。非授業 kind は `null`）
  - `matchMaterial(lesson, materials, topicsById): material | null` — タイトルの `YYYY/MM/DD` == lesson.date かつ（トピック名が `<科目>指導報告` なら科目一致 / それ以外のトピックは日付のみ）
  - `pickTopic(topics, subject): {topicId, name} | null` — `<科目>指導報告` → `指導報告` → null
  - `reportTitle(date, kind, siblingsSameTopic: number): string`
  - `buildBody({start, end, teacher, learning, homework}): string`（Global Constraints の形式。learning/homework は trim）
  - `async listLessons(google, db, {from, to, teacher}): {lessons: (Lesson & {status: '未報告'|'下書き'|'投稿済み', link?})[], unstructured: [...]}` — コース単位で events/materials/topics を取得（60 秒メモリキャッシュ）、`teacher` 指定時は `teachers` に含むものだけ。ステータスは DB の posted > Classroom 一致 > DB draft > 未報告

- [ ] **Step 1: 失敗テスト**
  - `toLesson({start:{dateTime:'2026-11-12T10:00:00Z'}, end:{dateTime:'2026-11-12T11:20:00Z'}, summary:'サンプル太郎｜数学｜通常｜講師A'}, course)` → `date:'2026-11-12', start:'19:00', end:'20:20'`
  - 終日予定（`start.date`）→ `null`; `summary:'サンプル太郎｜-｜テスト｜-'` → `null`; `summary:'デモ二郎くん通常授業'` → `{unstructured:true}`
  - `matchMaterial`: サンプル太郎 10/24 社会 lesson に対し、`2026/10/24 指導報告`(国語指導報告) と `2026/10/24 指導報告`(社会指導報告) のうち社会側を返す
  - `pickTopic([{name:'指導報告'}], '数学').name === '指導報告'`; `pickTopic([], '数学') === null`
  - `reportTitle('2026-11-07','補習',1) === '2026/11/07 指導報告（補習）'`; `(…,0)` → `'2026/11/07 指導報告'`
  - `buildBody({start:'19:00',end:'20:20',teacher:'講師A',learning:'a\nb\nc',homework:'d'})` が Global Constraints の文字列と完全一致
- [ ] **Step 2:** FAIL → **Step 3:** 実装 → **Step 4:** PASS
- [ ] **Step 5:** commit `feat: lesson list assembly`

### Task 5: AI 校正 `lib/llm.js`

**Files:**
- Create: `lib/llm.js`, `test/llm.test.js`

**Interfaces:**
- Produces: `async proofread({student, subject, memo, homeworkMemo, sessionId}, {fetchImpl = fetch, apiKey, model, timeoutMs = 30000}): {learning: string, homework: string, usage}`; `extractJson(text: string): object`（```json フェンス・前後の文を除去して最初の `{…}` を parse。失敗時 `LlmError`）
- system prompt（日本語、コード内定数）: 保護者が読む／です・ます調／「〜できるようになりました」等の前向き表現／弱点は「次回また練習します」等へ言い換え／learning は3行以上、メモに良かった点・次の課題があれば1文ずつ含める／**メモに無い単元・点数・出来事を足さない**／homework は簡潔、メモが空なら空文字／出力は `{"learning": "...", "homework": "..."}` の JSON のみ
- user prompt に生徒名・科目・メモ・宿題メモ

- [ ] **Step 1: 失敗テスト**
  - `extractJson('はい\n```json\n{"learning":"a","homework":"b"}\n```')` → `{learning:'a',homework:'b'}`
  - `extractJson('nope')` → `LlmError`
  - `proofread` がスタブ fetch に `x-opencode-session: report-EV1` と `User-Agent: classroom-report-tool/1.0` と `model:'deepseek-v4.1-flash'` を送る
  - スタブが応答しない → 30s（テストでは `timeoutMs: 50`）で `LlmError`
- [ ] **Step 2:** FAIL → **Step 3:** 実装（`AbortSignal.timeout`）→ **Step 4:** PASS
- [ ] **Step 5:** 実キーで1回スモーク: `node -e` で 11/12 サンプル太郎くんのメモを校正し、learning が3行以上であることを目視
- [ ] **Step 6:** commit `feat: llm proofread`

### Task 6: DB `lib/db.js`

**Files:**
- Create: `lib/db.js`, `test/db.test.js`

**Interfaces:**
- Produces: `openDb(path: string | ':memory:')` → `{ teachers: {list(), add(name), update(id, {active, sort})}, courses: {upsertFromClassroom(courses), list(), update(courseId, {student, default_teacher_json})}, reports: {get(eventId), saveDraft(eventId, fields), markPosted(eventId, {material_id, material_link, title, topic_id, body}), updateBody(eventId, body)}, logLlm(reportId, model, usage) }`
- スキーマは spec「SQLite」節どおり（`template` 列なし）。初回に teachers へ 講師A/講師B/講師C、courses の student/default_teacher_json は `COURSE_SEED` → なければ `studentFromCourseName`
- `reports.event_id` UNIQUE、`status` は `'draft'|'posted'`

- [ ] **Step 1: 失敗テスト**（`:memory:`）: 初期講師3名; `teachers.add('講師C')` 重複で例外; `saveDraft` 2回で行は1件・updated; `markPosted` 後 `get().status === 'posted'`; `upsertFromClassroom` で `テスト花子さん（SSコース）` の student が `テスト花子`
- [ ] **Step 2:** FAIL → **Step 3:** 実装（`DatabaseSync`、`PRAGMA journal_mode=WAL`）→ **Step 4:** PASS
- [ ] **Step 5:** commit `feat: sqlite store`

### Task 7: HTTP サーバ `server.js`

**Files:**
- Create: `server.js`, `lib/app.js`（ルーティング本体。`createApp({google, db, llm})` を返し `server.js` は起動だけ）, `test/app.test.js`

**Interfaces:**
- Consumes: Task 3〜6 全部
- Produces（JSON API、エラーは `{error, reauth?}`）:
  - `GET /api/health` → `{google:'ok'|'reauth'}`
  - `GET /api/reauth/start` → `{url}`（PKCE verifier・state をメモリ保持、`redirect_uri=http://127.0.0.1:53682`、`login_hint=operator@example.com`、`prompt=consent`、`access_type=offline`）
  - `POST /api/reauth/finish {pastedUrl}` → URL から `code`/`state` を取り出し token 交換 → `token.json` 上書き（mode 600）→ アクセストークンのキャッシュ破棄 → `{ok:true}`。state 不一致は 400
  - `GET /api/lessons?from=YYYY-MM-DD&to=YYYY-MM-DD&teacher=名前` → `listLessons` の結果（既定 from=今日-14日, to=今日）
  - `GET /api/lessons/:eventId?calendarId=` → `{lesson, report, topics, suggestedTopicId, suggestedTitle, body}`
  - `POST /api/lessons/:eventId/teacher {calendarId, teacher}` → その回だけ `patchEvent`（summary と props.teacher）
  - `POST /api/lessons/:eventId/structure {calendarId}` → `guessFields` 結果を返す（`dryRun:true` 時）／適用時は `recurringEventId` があれば親を patch
  - `POST /api/reports/:eventId/proofread {memo, homeworkMemo}` → `{learning, homework, body}`（DB に draft 保存）
  - `PUT /api/reports/:eventId {memo, homeworkMemo, learning, homework, topicId, title}` → draft 保存
  - `POST /api/reports/:eventId/post {force?}` → 重複（同コース・同タイトル・同トピック）があり `force` でなければ 409 `{duplicate: link}`; 投稿済みなら 409; 成功で `{link}`
  - `POST /api/reports/:eventId/update` → 投稿済みを `patchMaterial`
  - `GET/POST /api/teachers`, `PATCH /api/teachers/:id`, `GET /api/courses`, `PATCH /api/courses/:id`
  - 静的配信 `public/`
- `ReauthError` → 503 `{reauth:true}`、`LlmError` → 502
- 投稿は `Map<eventId, Promise>` で直列化

- [ ] **Step 1: 失敗テスト**（google/llm をスタブ、`:memory:` DB、ランダムポートで起動して fetch）
  - 同 eventId に `post` を同時2回 → 片方 200・片方 409、`createMaterial` 呼び出し1回
  - 既存資料と同タイトル同トピック → 409 `duplicate`; `force:true` → 200
  - google スタブが `ReauthError` → `GET /api/lessons` が 503 `{reauth:true}`
  - `reauth/finish` に state 不一致の URL → 400、`token.json` は変更されない
  - `proofread` スタブ LlmError → 502
- [ ] **Step 2:** FAIL → **Step 3:** 実装 → **Step 4:** PASS
- [ ] **Step 5:** 実データで起動 `node server.js` → `curl localhost:8787/api/lessons?from=2026-11-12&to=2026-11-12` に サンプル太郎・サンプル花子 の 11/12 数学が出る（ステータスは Classroom の状態どおり）
- [ ] **Step 6:** commit `feat: http api`

### Task 8: 画面 `public/`

**Files:**
- Create: `public/index.html`, `public/app.js`, `public/style.css`

**Interfaces:**
- Consumes: Task 7 の API
- 画面は spec「画面」節どおり。ハッシュルーティング `#/`（一覧）, `#/lesson/<calendarId>/<eventId>`（作成）, `#/settings`
- 講師選択は `localStorage['teacher']`（try/catch で包む）。スマホ幅 360px で横スクロールなし
- 再認証バナー: どの API でも 503 `reauth` が返ったら上部に固定表示。バナー内に「再認証」→ 手順表示: ①ボタンで Google を新しいタブで開く ②許可後に出る「接続できません」ページのアドレスバーの URL をコピー ③貼り付け欄に貼って「完了」（OAuth アプリは Testing のままで 7 日ごとに失効するため。ユーザー決定 2026-11-20）
- 作成画面: 自動欄（タイトル・時間・講師セレクト・トピックセレクト）／メモ2欄／「AIで校正」→ learning/homework 編集欄＋本文プレビュー（`buildBody` と同じ形式をクライアントでも組む）／「下書き保存」「投稿」（確認ダイアログ `「<タイトル>」を<生徒>のクラスに投稿しますか？`）／409 duplicate 時は既存リンク＋「それでも投稿」
- 投稿済み: 本文編集＋「修正して保存」＋ Classroom リンク
- 未構造化枠: 推定結果を表示 →「この内容で構造化」

- [ ] **Step 1:** 実装
- [ ] **Step 2:** ブラウザで手動確認: 一覧表示 → 講師「講師A」で絞り込み → 11/12 サンプル太郎くん → メモ入力 → 校正 → 下書き保存 → 再読込で内容保持 → スマホ幅で崩れない
- [ ] **Step 3:** commit `feat: web ui`

### Task 9: 配置・ドキュメント

**Files:**
- Create: `Dockerfile`（`node:22-slim`、`COPY` はコードのみ、秘密と `data/` はボリューム）, `README.md`
- Modify: `CLAUDE.md`（投稿手順の主系を Web ツール / `api.js` に更新、ブラウザ手順は予備として残す）

- [ ] **Step 1:** README: 起動（`node server.js` / `docker run -v ...`）、必要ファイル、Cloudflare Tunnel 前提で `HOST=127.0.0.1`、再認証手順（画面のバナーから。予備: 手元の PC で `node api.js auth` → `token.json` をサーバへコピー）、OAuth アプリは Testing のため refresh token が 7 日で失効する旨
- [ ] **Step 2:** `docker build` が通る（Docker がローカルにあれば。無ければスキップと明記）
- [ ] **Step 3:** commit `docs: deploy notes`
