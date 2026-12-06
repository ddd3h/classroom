# 指導報告ツール API（AI エージェント向け）

塾の指導報告を Google Classroom に「資料」として投稿する Web ツールの API。
授業は Google カレンダー（Classroom のクラス付属カレンダー）から読み、報告はツールの DB に下書き保存してから Classroom に投稿する。

- ベース URL: `https://classroom.example.com/ext/api`
- 認証: すべてのリクエストに `Authorization: Bearer <token>`（`crt_` で始まる）。この説明文（`/ext/api/docs`）だけはトークン不要。
- リクエスト本文は JSON。`POST` / `PUT` / `PATCH` には `Content-Type: application/json` が必須（無いと 415）。
- 応答は JSON。エラーは `{"error": "日本語メッセージ"}`。
- 日付は `YYYY-MM-DD`、時刻は `HH:MM`（JST）。
- タイムアウト: AI 校正は 30 秒程度かかる。

## 重要な注意（必ず守る）

- **`POST /reports/{eventId}/post` は Classroom に公開投稿する。保護者が読む。** 投稿前に本文を人間に見せて確認を取ること。下書き保存（`PUT /reports/{eventId}`）までは自由にしてよい。
- `DELETE /lessons/{eventId}` はカレンダーの予定を削除する。人間の明示的な指示があるときだけ使う。
- 授業 1 件を指すには **`eventId` と `calendarId` の両方** が要る（一覧の各要素に入っている）。`eventId` はパスに、`calendarId` は GET/DELETE ではクエリ、それ以外では JSON 本文に入れる。`eventId` は URL エンコードする。
- 503 `{"reauth": true}` は Google の認証切れ。API からは直せない。人間に「画面のバナーから再認証して」と伝える。
- 502 は Google API か AI 校正の失敗。
- トークン管理（`/tokens`）、再認証（`/reauth/*`）、Google 連携（`/google`）はトークンでは使えない（403）。

## 典型的な流れ

1. `GET /lessons?from=2026-11-20&to=2026-11-26&teacher=講師A` で授業一覧。`status` が `未報告` / `下書き` のものが対象。
2. `GET /lessons/{eventId}?calendarId=...` で詳細（トピック候補・既存下書き）。
3. 本文を作る。どちらか:
   - `POST /reports/{eventId}/proofread` に授業メモを渡して AI に整えさせる（下書きとして保存もされる）
   - 自分で本文を書いて `PUT /reports/{eventId}` で下書き保存
4. 人間に本文を見せて確認 → `POST /reports/{eventId}/post`。

## 報告のフォーマット

`format` で選ぶ。投稿時に本文が組み立てられる（タイトルは常に `YYYY/MM/DD 指導報告`）。

`standard`（既定）:
```
時間：19:00〜20:20
担当講師：講師A

◯本日の学習内容
<learning>

◯次回までの宿題
<homework>
```

`online11`（1:1 オンライン）:
```
日時：2026/11/26 19:00〜20:20

〇 今回の指導内容
<learning>

〇 生徒さんの良かった点
<good>

〇 今後の課題と解決策
<challenge>

〇 次回までの宿題
<homework>
```

書き方の方針: 読み手は保護者。です・ます調。前向きな表現（「〜ができるようになりました」）。つまずきは「次回また練習します」のように言い換える。`learning` は 3 行以上。メモに無い単元名・点数・出来事を作らない。

## エンドポイント

### GET /health
Google 連携の状態。`{"google": "ok"}` または `{"google": "reauth"}`。

### GET /lessons
クエリ: `from`, `to`（既定: 14 日前〜今日）, `teacher`（講師名で絞る。省略で全員）, `refresh=1`（キャッシュ無視）。
応答: `{ "lessons": [...], "unstructured": [...] }`。各授業:
`eventId, calendarId, courseId, courseName, date, start, end, student, subject, kind, teacher, teachers[], note, status("未報告"|"下書き"|"投稿済み"), link?`
`unstructured` はタイトルが `生徒｜科目｜種別｜講師` 形式になっていない予定（報告対象外。人間に構造化を頼む）。

### GET /lessons/{eventId}?calendarId=...
応答: `lesson`, `course {id,name,student}`, `report`（下書き/投稿済みの DB 行、無ければ null）, `topics [{topicId,name}]`, `suggestedTopicId`, `suggestedTitle`, `existing`（Classroom に同日の報告が既にあれば `{title,link}`）, `teachers`。

### POST /lessons
授業（予定）をそのクラスのカレンダーに追加。カレンダーのタイトルは `生徒｜科目｜種別｜講師[｜メモ]` で自動生成される。
本文:
- `courseId`（必須）: `GET /courses` の `course_id`。生徒名は同じ行の `student`
- `date`, `start`, `end`（必須）: `end` は `start` より後
- `subject`: `英語` `数学` `国語` `理科` `社会` `その他`、複数なら頭文字を並べる（`英数`）。科目なしは `-`
- `kind`: `通常`（既定）`振替` `補習` `特訓` `体験` `自習`
- `teacher`（必須）: `GET /teachers` の `name`
- `note`: 任意のメモ（例 `11/18分振替`）。`｜` は使えない
- `repeatWeeks`: 1〜52。2 以上で毎週繰り返し（その場合の `eventId` は繰り返し全体の ID。個々の回は `GET /lessons` で取り直す）
応答: `{ok, eventId, calendarId, summary}`。
予定の追加は人間の指示に従って行い、追加後に日時とクラスを報告すること。

### POST /lessons/{eventId}/fields
この回だけ授業情報を変更（カレンダーに反映）。本文: `calendarId` と、変えたいものだけ `subject, kind, teacher, note, date, start, end`。

### DELETE /lessons/{eventId}?calendarId=...
予定を削除（繰り返しならこの回のみ）。投稿済みの授業は 409。

### POST /reports/{eventId}/proofread
AI 校正。本文: `calendarId, memo（授業メモ・必須）, homeworkMemo, format, topicId?`。
応答: `{learning, good, challenge, homework, body}`（`good`/`challenge` は `online11` のときだけ埋まる）。結果は下書きに保存される。

### PUT /reports/{eventId}
下書き保存。本文: `calendarId, format, learning, good, challenge, homework, topicId, memo?, homeworkMemo?`。
応答: `{report, body}`（`body` が投稿される本文のプレビュー）。

### POST /reports/{eventId}/post
Classroom に投稿（**公開。人間の確認後のみ**）。本文は `PUT` と同じ + `force?`。
`learning` が空なら 400。担当講師未設定なら 400。同じ日付の報告が既にあれば 409 `{duplicate: <link>}`（`force: true` で強行。原則しない）。
応答: `{ok, link}`。

### POST /reports/{eventId}/update
投稿済み報告の本文を書き換え（このツールで投稿したものだけ）。本文: `learning, good, challenge, homework`（変えるものだけ）。応答: `{ok, body, link}`。

### GET /teachers / POST /teachers / PATCH /teachers/{id}
講師一覧 `[{id,name,active,sort}]`、追加 `{name}`、更新 `{active?, name?, sort?}`。

### GET /courses / PATCH /courses/{courseId}
クラス一覧 `[{course_id,name,calendar_id,student,default_teacher_json}]`、更新 `{student?, default_teacher_json?}`。

## 例

```sh
H='Authorization: Bearer crt_xxxx'
B=https://classroom.example.com/ext/api
curl -s -H "$H" "$B/lessons?from=2026-11-20&to=2026-11-26"
curl -s -H "$H" -H 'Content-Type: application/json' -X PUT "$B/reports/<eventId>" \
  -d '{"calendarId":"<calendarId>","format":"online11","learning":"...","good":"...","challenge":"...","homework":"..."}'

# 予定の登録（12/10 19:00〜20:20 数学 通常 講師A、毎週 4 回）
curl -s -H "$H" "$B/courses"   # course_id と student を確認
curl -s -H "$H" -H 'Content-Type: application/json' -X POST "$B/lessons" \
  -d '{"courseId":"<course_id>","date":"2026-12-10","start":"19:00","end":"20:20","subject":"数学","kind":"通常","teacher":"講師A","repeatWeeks":4}'
```
