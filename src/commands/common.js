// 명령들이 함께 쓰는 도우미
import fs from 'node:fs';
import { usage } from '../core/errors.js';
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
