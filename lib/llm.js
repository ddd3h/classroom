// AI proofreading via OpenCode Go (OpenAI-compatible chat completions).
const ENDPOINT = 'https://opencode.ai/inference/go/v1/chat/completions';
const UA = 'classroom-report-tool/1.0';

class LlmError extends Error {}

const SYSTEM = `あなたは個別指導塾の講師が書いた授業メモを、保護者向けの「指導報告」に整える編集者です。
ルール:
- 読み手は生徒の保護者。です・ます調で、丁寧かつ温かい文章にする。
- 前向きな表現にする（例:「〜ができるようになりました」「〜に取り組みました」）。弱点やつまずきは「次回また練習します」「引き続き取り組んでいきましょう」のように前向きに言い換える。
- learning（本日の学習内容）は3行以上。1行1文を目安に改行する。メモに良かった点や次の課題があれば、それぞれ1文ずつ含める。
- メモに書かれていない単元名・点数・教材名・出来事を絶対に追加しない。分からないことは書かない。
- homework（次回までの宿題）は簡潔に。箇条書き不要、1〜2行。宿題メモが空なら空文字にする。
- 出力は次の JSON のみ。説明文やコードフェンスは付けない: {"learning": "...", "homework": "..."}`;

const SYSTEM_ONLINE11 = `あなたは1対1オンライン指導の講師が書いた授業メモを、保護者向けの「指導報告」に整える編集者です。
ルール:
- 読み手は生徒の保護者。です・ます調で、丁寧かつ温かい文章にする。
- learning（今回の指導内容）は3行以上。1行1文を目安に改行する。
- good（生徒さんの良かった点）は1〜3行。メモにある具体的な取り組み・成長を前向きに書く。
- challenge（今後の課題と解決策）は1〜3行。課題は前向きに言い換え、解決策（次回以降どう取り組むか）をセットで書く。メモに解決策がなければ「引き続き一緒に取り組んでいきます」程度に留める。
- メモに書かれていない単元名・点数・教材名・出来事を絶対に追加しない。分からないことは書かない。
- homework（次回までの宿題）は簡潔に。1〜2行。宿題メモが空なら空文字にする。
- 出力は次の JSON のみ。説明文やコードフェンスは付けない: {"learning": "...", "good": "...", "challenge": "...", "homework": "..."}`;

function extractJson(text) {
  const s = String(text || '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new LlmError('AI の応答を読み取れませんでした');
  try { return JSON.parse(s.slice(a, b + 1)); } catch { throw new LlmError('AI の応答を読み取れませんでした'); }
}

async function proofread({ student, subject, memo, homeworkMemo, sessionId, format }, opts = {}) {
  const { fetchImpl = fetch, apiKey = process.env.OPENCODE_API_KEY, model = process.env.LLM_MODEL || 'deepseek-v4.1-flash', timeoutMs = 30000 } = opts;
  if (!apiKey) throw new LlmError('OPENCODE_API_KEY が設定されていません');
  const user = `生徒: ${student}\n科目: ${subject === '-' ? '（指定なし）' : subject}\n\n# 授業メモ\n${memo || ''}\n\n# 宿題メモ\n${homeworkMemo || ''}`;
  let r;
  try {
    r = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'x-opencode-session': `report-${sessionId}`, 'User-Agent': UA },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: format === 'online11' ? SYSTEM_ONLINE11 : SYSTEM }, { role: 'user', content: user }], temperature: 0.3 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new LlmError(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'AI の応答がタイムアウトしました' : 'AI に接続できませんでした');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new LlmError(`AI エラー (${r.status}): ${j.error?.message || ''}`.trim());
  const out = extractJson(j.choices?.[0]?.message?.content);
  if (typeof out.learning !== 'string') throw new LlmError('AI の応答に learning がありません');
  return { learning: out.learning.trim(), good: String(out.good || '').trim(), challenge: String(out.challenge || '').trim(), homework: String(out.homework || '').trim(), usage: j.usage || {}, model };
}

module.exports = { proofread, extractJson, LlmError, SYSTEM };
