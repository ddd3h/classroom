// Subject tags shared by browser (window.Subjects) and server (require).
// Order: 英数国理社他. One tag → full name (数学); several → ordered initials (英数理社); none → '-'.
(function (root) {
  const TAGS = ['英', '数', '国', '理', '社', '他'];
  const FULL = { 英: '英語', 数: '数学', 国: '国語', 理: '理科', 社: '社会', 他: 'その他' };
  const BY_FULL = Object.fromEntries(Object.entries(FULL).map(([k, v]) => [v, k]));

  function toTags(subject) {
    const s = String(subject ?? '').trim();
    if (!s || s === '-') return [];
    if (BY_FULL[s]) return [BY_FULL[s]];
    const chars = [...s];
    if (!chars.every((c) => TAGS.includes(c))) return null;
    return TAGS.filter((t) => chars.includes(t));
  }
  function fromTags(tags) {
    const set = TAGS.filter((t) => tags.includes(t));
    if (!set.length) return '-';
    return set.length === 1 ? FULL[set[0]] : set.join('');
  }
  function normalizeSubject(subject) {
    const t = toTags(subject);
    return t === null ? null : fromTags(t);
  }
  const api = { TAGS, FULL, toTags, fromTags, normalizeSubject };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Subjects = api;
})(this);
