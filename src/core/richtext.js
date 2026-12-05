// My Notions 리치 텍스트([["글자", [서식...]], ...])와 평문 사이의 변환

/** 평문 → 서식 없는 리치 텍스트 */
export const toRich = (text) => (text === undefined || text === null || text === '' ? [] : [[String(text)]]);

/** 리치 텍스트 → 평문 */
export function plain(rich) {
  if (!Array.isArray(rich)) return '';
  return rich.map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('');
}

/** 블록의 제목(본문) 평문 */
export const titleOf = (block) => plain(block?.properties?.title);

/** 출력용 블록 요약: id, type, text, (parent_id, checked, cells, source, caption, url, language, alive) */
export function summarizeBlock(b) {
  if (!b || typeof b !== 'object') return b;
  const p = b.properties || {};
  const out = { id: b.id, type: b.type, text: titleOf(b) };
  if (b.type === 'table_row') {
    const entries = Object.entries(p)
      .filter(([k, v]) => k !== 'title' && Array.isArray(v))
      .sort(([a], [c]) => a.length - c.length || (a < c ? -1 : a > c ? 1 : 0));
    out.cells = Object.fromEntries(entries.map(([k, v]) => [k, plain(v)]));
    out.text = Object.values(out.cells).join(' | ');
  } else if (['image', 'file', 'video', 'audio', 'pdf'].includes(b.type)) {
    const source = plain(p.source);
    const caption = plain(p.caption ?? p.name);
    if (source) out.source = source;
    if (caption) out.caption = caption;
    if (!out.text) out.text = caption && source ? `${caption} (${source})` : caption || source;
  } else if (b.type === 'bookmark') {
    const url = plain(p.link);
    if (url) out.url = url;
    if (!out.text) out.text = url;
  } else if (b.type === 'code') {
    const lang = plain(p.language);
    if (lang) out.language = lang;
  }
  if (b.parent_id) out.parent_id = b.parent_id;
  if (b.type === 'to_do') out.checked = plain(p.checked) === 'Yes';
  if (b.alive === false) out.alive = false;
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s) => typeof s === 'string' && UUID.test(s);
