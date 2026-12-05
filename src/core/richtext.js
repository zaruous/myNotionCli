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

/**
 * 리치 텍스트에서 find가 한 곳에만 있으면 repl로 바꾼다. 다른 글자의 서식(굵게·링크·코드)은 그대로 두고,
 * 바꾼 글은 일치가 시작된 조각의 서식을 따른다. 멘션(‣)에 걸치면 바꾸지 않는다.
 * 반환: { count, rich? , mention? } — count가 1이고 mention이 아닐 때만 rich가 있다
 */
export function replaceInRich(rich, find, repl) {
  const segs = (Array.isArray(rich) ? rich : []).filter(Array.isArray);
  const textOf = (s) => (typeof s[0] === 'string' ? s[0] : '');
  const all = segs.map(textOf).join('');
  if (!find) return { count: 0 };
  let count = 0;
  let start = -1;
  for (let i = all.indexOf(find); i >= 0; i = all.indexOf(find, i + find.length)) {
    if (count === 0) start = i;
    count += 1;
  }
  if (count !== 1) return { count };
  const end = start + find.length;
  const out = [];
  let pos = 0;
  let inserted = false;
  for (const s of segs) {
    const t = textOf(s);
    const a = pos;
    const b = pos + t.length;
    pos = b;
    const fmt = s.slice(1);
    if (b <= start || a >= end) {
      out.push(s);
      continue;
    }
    if (t === '‣' && fmt.length) return { count, mention: true };
    if (a < start) out.push([t.slice(0, start - a), ...fmt]);
    if (!inserted) {
      if (repl) out.push([repl, ...fmt]);
      inserted = true;
    }
    if (b > end) out.push([t.slice(end - a), ...fmt]);
  }
  return { count, rich: out };
}

const UUID =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s) => typeof s === 'string' && UUID.test(s);
