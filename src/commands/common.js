// 명령들이 함께 쓰는 도우미
import fs from 'node:fs';
import { conflict, usage } from '../core/errors.js';
import { isUuid } from '../core/richtext.js';

export function needId(value, what = 'ID') {
  if (!isUuid(value)) throw usage(`${what}는 UUID여야 합니다: ${value ?? '(없음)'}`);
  return value;
}

/** 정수 옵션: 없으면 기본값, 정수가 아니거나 범위 밖이면 사용법 오류 (NaN이 조용히 흘러가지 않게) */
export function intOpt(value, name, { min = 0, max = Infinity, def } = {}) {
  if (value === undefined) return def;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw usage(`--${name}는 ${min}${Number.isFinite(max) ? `~${max}` : ' 이상'}의 정수여야 합니다: ${value}`);
  }
  return n;
}

/** MCP의 boolean 매개변수 (--checked true|false 처럼 값으로 받는다). 없으면 기본값 */
export function boolOpt(value, name, def) {
  if (value === undefined) return def;
  if (/^(true|1|yes|y|on)$/i.test(value)) return true;
  if (/^(false|0|no|n|off)$/i.test(value)) return false;
  throw usage(`--${name}는 true 또는 false입니다: ${value}`);
}

/** 꼭 줘야 하는 옵션 */
export function needOpt(opts, name) {
  const v = opts[name];
  if (v === undefined || v === '') throw usage(`--${name}가 필요합니다`);
  return v;
}

/** 고치는 명령의 이전 값·새 값 옵션. 예전 이름은 cli.js가 새 이름으로 옮긴다 (alias_of) */
export const oldNew = (aliases = {}) => ({
  'old-value': { type: 'string', required: true },
  'new-value': { type: 'string', required: true },
  ...Object.fromEntries(Object.entries(aliases).map(([name, of]) => [name, { type: 'string', alias_of: of }])),
});

/** 새 값: 빈 글도 값이다 (비우기) */
export function needNew(opts) {
  if (opts['new-value'] === undefined) throw usage('--new-value(새 값)가 필요합니다');
  return opts['new-value'];
}

/** 이전 값이 없을 때의 오류. 지금 값으로 몰래 채우지 않고, 지금 값을 알려 주기만 한다 */
export const missingOld = (details, where = '지금 값(error.current)을') => usage('--old-value(바꾸기 전 지금 값)가 없어 바꾸지 않았습니다', `${where} 확인하고 --old-value로 함께 다시 보내세요`, details);

/** 이전 값과 지금 값을 비교한다. 없거나 다르면 바꾸지 않고 지금 값을 담아 멈춘다 */
export function checkOld(old, current, details = {}) {
  if (old === undefined) throw missingOld({ current, ...details });
  if (old !== current) throw conflict('이전 값(--old-value)이 지금 값과 달라 바꾸지 않았습니다', { current, ...details });
}

/** 페이지 인자: 생략하거나 "."이면 현재 페이지(`use_page`) */
export function pageOf(ctx, value) {
  const v = value === undefined || value === '.' ? ctx.session.data.currentPage : value;
  if (!v) throw usage('page_id를 주세요', '`use_page <page_id>`로 현재 페이지를 정하면 생략하거나 "."로 쓸 수 있습니다');
  return needId(v, 'page_id');
}

export async function readStdin() {
  if (process.stdin.isTTY) throw usage('표준 입력이 비어 있습니다', '파이프로 내용을 넘기거나 --markdown을 쓰세요');
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

/** --markdown 글 또는 --file 경로("-"면 표준 입력) */
export async function readMarkdown(opts) {
  if (opts.markdown !== undefined) return opts.markdown;
  if (opts.file !== undefined) return opts.file === '-' ? readStdin() : fs.readFileSync(opts.file, 'utf8');
  return undefined;
}

/** 블록(또는 페이지) 하나와 그 하위: GET /api/pages/:id 는 블록 ID도 받는다 (page = 그 블록) */
export const readNode = (ctx, id) => ctx.client.get(`/api/pages/${id}?blocks=false`);

/** 블록을 고친다. 저장할 때 서버가 409로 막으면 지금 블록에서 비교한 값(currentOf)을 골라 error.current로 알려 준다 */
export async function patchBlock(ctx, id, body, currentOf) {
  try {
    return await ctx.client.patch(`/api/blocks/${id}`, body);
  } catch (e) {
    if (e.block) e.details = { current: currentOf(e.block), ...e.details };
    throw e;
  }
}

/** 되돌리기 기록 */
export function record(ctx, op) {
  ctx.session.record(ctx.server, op);
  ctx.dirty = true;
}

/** "이름=값" 목록 → [[이름, 값]] */
export function pairs(list) {
  return (list || []).map((s) => {
    const i = s.indexOf('=');
    if (i <= 0) throw usage(`--set은 이름=값 모양이어야 합니다: ${s}`);
    return [s.slice(0, i).trim(), s.slice(i + 1)];
  });
}
