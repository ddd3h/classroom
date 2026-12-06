// Structured calendar titles: 生徒｜科目｜種別｜講師[｜メモ]
const LESSON_KINDS = new Set(['通常', '振替', '補習', '特訓', '体験', '自習']);
const NON_LESSON_KINDS = ['テスト', '模試', '面談', '行事', '課題'];
const ALL_KINDS = new Set([...LESSON_KINDS, ...NON_LESSON_KINDS]);
const SEP = '｜';

function parseTitle(summary) {
  if (typeof summary !== 'string') return null;
  const parts = summary.split(/[｜|]/).map((s) => s.trim());
  if (parts.length < 4) return null;
  const [student, subject, kind, teacher, ...rest] = parts;
  if (!student || !subject || !teacher || !ALL_KINDS.has(kind)) return null;
  return {
    student, subject, kind, teacher,
    teachers: teacher.split(/[・、,]/).map((s) => s.trim()).filter((s) => s && s !== '-'),
    note: rest.join(SEP),
  };
}

function formatTitle({ student, subject, kind, teacher, note }) {
  return [student, subject, kind, teacher].join(SEP) + (note ? SEP + note : '');
}

const SUBJ = [[/英数理社|理数英社/, '英数理社'], [/国語/, '国語'], [/数学/, '数学'], [/社会/, '社会'], [/英語/, '英語'], [/理科/, '理科']];

function kindOf(t) {
  if (/振替/.test(t)) return '振替';
  if (/補習|お詫び|フォロー|振り返り/.test(t)) return '補習';
  if (/特訓/.test(t)) return '特訓';
  if (/体験/.test(t)) return '体験';
  if (/自習|問題演習/.test(t)) return '自習';
  if (/テスト|考査|学テ|漢検|期末|中間/.test(t)) return 'テスト';
  if (/模試|Vもし/.test(t)) return '模試';
  if (/面談|契約|顔合わせ/.test(t)) return '面談';
  if (/旅行/.test(t)) return '行事';
  if (/^課題/.test(t)) return '課題';
  return '通常';
}

const normTeacher = (s) => String(s || '').replace(/[、,]/g, '・').trim();

// Guess fields from a free-form legacy title. cfg = {student, subject?, teacher:{subj|'*': name}}
function guessFields(orig, cfg) {
  const kind = kindOf(orig);
  const lesson = LESSON_KINDS.has(kind);
  let subject = lesson ? ((SUBJ.find(([re]) => re.test(orig)) || [])[1] || cfg.subject || '-') : '-';
  const given = cfg.student.slice(2);
  let note = orig
    .replace(/^【(振替|補習)】/, '')
    .replace(new RegExp(`(${cfg.student}|${cfg.student.slice(0, 2)}\\s*${given}|${given})(くん|さん)?`), '')
    .replace(/家庭教師|通常授業|通常指導|授業|定期指導/g, '')
    .replace(/英数理社|理数英社|国語|数学|社会|英語|理科/, '')
    .replace(/[()（）]/g, ' ').replace(/[・\s]+/g, ' ').trim();
  note = note.replace(/^(補習|振替) /, '');
  if (['振替', '補習'].includes(note)) note = '';
  const t = cfg.teacher || {};
  const teacher = lesson ? (t[subject] ?? t['*'] ?? '?') : '-';
  return { student: cfg.student, subject, kind, teacher, note };
}

function buildProps(fields, { courseId, origTitle }) {
  const { student, subject, kind, teacher, note } = fields;
  return { origTitle, student, subject, kind, teacher, note: note || '', courseId: String(courseId), v: '1' };
}

module.exports = { LESSON_KINDS, ALL_KINDS, parseTitle, formatTitle, guessFields, buildProps, kindOf, normTeacher };
