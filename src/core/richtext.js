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

/** 출력용 블록 요약: id, type, text, (parent_id, checked, alive) */
export function summarizeBlock(b) {
  if (!b || typeof b !== 'object') return b;
  const out = { id: b.id, type: b.type, text: titleOf(b) };
  if (b.parent_id) out.parent_id = b.parent_id;
  if (b.type === 'to_do') out.checked = plain(b.properties?.checked) === 'Yes';
  if (b.alive === false) out.alive = false;
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s) => typeof s === 'string' && UUID.test(s);
