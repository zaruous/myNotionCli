// 휴지통·페이지 기록 명령: 서버 MCP 도구를 그대로 부른다 (토큰 REST 허용 목록에 없는 경로라 /mcp로)
import { usage } from '../core/errors.js';
import { table } from '../utils/output.js';
import { intOpt, needOpt, pageOf } from './common.js';

const when = (ms) => (typeof ms === 'number' ? new Date(ms).toLocaleString() : '');
const paged = (r, n) => ('total' in (r || {}) ? `\n(${n ? `${r.offset + 1}–${r.offset + n}` : '없음'} / 전체 ${r.total})${r.has_more ? `  → 다음: --offset ${r.next_offset}` : ''}` : '');

function snapshotId(opts) {
  const v = needOpt(opts, 'snapshot-id');
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw usage(`--snapshot-id는 기록 ID(정수)입니다: ${v}`, 'list_page_history의 snapshots[].id');
  return n;
}

export default [
  {
    path: ['list_trash'],
    mcp: 'list_trash',
    options: { limit: { type: 'string' }, offset: { type: 'string' } },
    usage: 'list_trash [--limit 1-500] [--offset N]',
    summary: '휴지통의 페이지 (최근 지운 순: ID·제목·원래 부모·지운 시각). restore_block으로 되살린다',
    run: async (ctx, { opts }) => {
      const a = {};
      if (opts.limit !== undefined) a.limit = intOpt(opts.limit, 'limit', { min: 1, max: 500 });
      if (opts.offset !== undefined) a.offset = intOpt(opts.offset, 'offset', { min: 0 });
      const r = await ctx.client.mcpJson('list_trash', a);
      const pages = r?.pages || [];
      ctx.out.ok(r, () => table(pages, [
        { title: '제목', get: (p) => p.title || '(제목 없음)' },
        { title: '지운 시각', get: (p) => when(p.deleted_time) },
        { title: 'id', get: (p) => p.id },
      ]) + paged(r, pages.length));
    },
  },
  {
    path: ['list_page_history'],
    mcp: 'list_page_history',
    args: [{ name: 'page_id', optional: true }],
    options: { limit: { type: 'string' }, offset: { type: 'string' } },
    usage: 'list_page_history [<page_id|.>] [--limit 1-500] [--offset N]',
    summary: '페이지 기록 목록 (편집 전 자동 저장·직접 저장·복원 직전 등: 기록 ID·시각·사유·그때 제목·블록 수)',
    run: async (ctx, { args, opts }) => {
      const a = { page_id: pageOf(ctx, args.page_id) };
      if (opts.limit !== undefined) a.limit = intOpt(opts.limit, 'limit', { min: 1, max: 500 });
      if (opts.offset !== undefined) a.offset = intOpt(opts.offset, 'offset', { min: 0 });
      const r = await ctx.client.mcpJson('list_page_history', a);
      const list = r?.snapshots || [];
      ctx.out.ok(r, () => table(list, [
        { title: 'snapshot_id', get: (s) => s.id },
        { title: '시각', get: (s) => when(s.created_time) },
        { title: '사유', get: (s) => s.reason },
        { title: '제목', get: (s) => s.title },
        { title: '블록', get: (s) => s.block_count },
      ]) + paged(r, list.length));
    },
  },
  {
    path: ['preview_page_history'],
    mcp: 'preview_page_history',
    args: [{ name: 'page_id', optional: true }],
    options: { 'snapshot-id': { type: 'string' }, 'max-chars': { type: 'string' } },
    usage: 'preview_page_history [<page_id|.>] --snapshot-id <기록 ID> [--max-chars 500-200000]',
    summary: '기록 하나의 그때 본문(Markdown)과 지금과 다른 블록 요약 (diff_summary·changes)',
    run: async (ctx, { args, opts }) => {
      const a = { page_id: pageOf(ctx, args.page_id), snapshot_id: snapshotId(opts) };
      if (opts['max-chars'] !== undefined) a.max_chars = intOpt(opts['max-chars'], 'max-chars', { min: 500, max: 200000 });
      const r = await ctx.client.mcpJson('preview_page_history', a);
      ctx.out.ok(r, (x) => {
        const d = x.diff_summary || {};
        return `${x.markdown}${x.truncated ? '\n…(잘림)' : ''}\n\n(지금과 비교: 같음 ${d.same ?? 0}, 바뀜 ${d.changed ?? 0}, 없어짐 ${d.removed ?? 0}, 새로 생김 ${d.added ?? 0})`;
      });
    },
  },
  {
    path: ['restore_page_history'],
    mcp: 'restore_page_history',
    args: [{ name: 'page_id', optional: true }],
    options: { 'snapshot-id': { type: 'string' } },
    usage: 'restore_page_history [<page_id|.>] --snapshot-id <기록 ID>',
    summary: '페이지를 기록 시점으로 되돌린다. 서버가 복원 직전 상태를 먼저 기록하므로 응답의 before 기록으로 다시 되돌릴 수 있다',
    note: '기록 이후 생긴 블록은 휴지통으로 간다. 잠긴 페이지는 거절한다. 사용자가 요청했을 때만 쓴다 (session_undo로는 되돌리지 않는다)',
    run: async (ctx, { args, opts }) => {
      const a = { page_id: pageOf(ctx, args.page_id), snapshot_id: snapshotId(opts) };
      const r = await ctx.client.mcpJson('restore_page_history', a);
      ctx.out.ok(r, (x) => `기록 ${x.restored}로 되돌렸습니다${x.before != null ? ` (되돌리기 전 상태는 기록 ${x.before})` : ''}`);
    },
  },
];
