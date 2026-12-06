// デモ用の初期データ。
// 実運用では画面の「設定」から講師・クラスを登録するか、このファイルを
// 自分の環境に合わせて編集してください（実名・生徒情報はコミットしないこと）。
const TZ = 'Asia/Tokyo';

// DB を新規作成したときの初期講師。画面から追加・変更できます。
const DEFAULT_TEACHERS = ['講師A', '講師B', '講師C'];

// クラス名 → 生徒名・既定講師のシード。
// teacher は「科目 → 講師名」で、'*' はフォールバックです。
const COURSE_SEED = {
  'サンプル 太郎くん（CSコース）': {
    student: 'サンプル太郎',
    teacher: { 数学: '講師A', 国語: '講師B', 社会: '講師C', 理科: '講師A', '*': '講師A' },
  },
  'サンプル 花子さん（SSコース）': {
    student: 'サンプル花子',
    subject: '数学',
    teacher: { '*': '講師A' },
  },
  'デモ 一郎くん家庭教師': {
    student: 'デモ一郎',
    teacher: { 理科: '講師A', 数学: '講師A', '*': '講師B' },
  },
  'デモ 二郎くん（CBコース）': {
    student: 'デモ二郎',
    teacher: { '*': '講師B' },
  },
};

function studentFromCourseName(name) {
  return name
    .replace(/[（(].*$/, '')
    .replace(/(くん|さん).*$/, '')
    .replace(/\s+/g, '');
}

module.exports = { TZ, DEFAULT_TEACHERS, COURSE_SEED, studentFromCourseName };
