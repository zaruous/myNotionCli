// 댓글 명령: 목록·달기·답글·해결·고치기·지우기. 명령 이름은 서버 MCP 도구 이름, 옵션은 서버 필드 > MCP 매개변수 (_ → -)
import { plain } from '../core/richtext.js';
import { boolOpt, needId, needOpt, pageOf, record } from './common.js';

function threadLines(list) {
  if (!list.length) return '(댓글 없음)';
  return list.map((d) => [
    `● ${d.resolved ? '[해결됨]' : '[열림]'} 토론 ${d.id}${d.quote ? `  “${d.quote}”` : ''}  (블록 ${d.block_id})`,
    ...d.comments.map((c) => `   - ${c.text}  (댓글 ${c.id})`),
  ].join('\n')).join('\n');
}

const summarize = (d) => ({
  id: d.id,
  block_id: d.block_id,
  quote: d.quote ?? null,
  resolved: d.resolved,
  comments: (d.comments || []).map((c) => ({ id: c.id, text: plain(c.text), created_time: c.created_time })),
});

export default [
  {
    path: ['list_comments'],
    mcp: 'list_comments',
    args: [{ name: 'page_id', optional: true }],
    options: { 'unresolved-only': { type: 'string' } },
    usage: 'list_comments [<page_id|.>] [--unresolved-only true]',
    summary: '페이지의 댓글 토론과 댓글 (--unresolved-only true면 해결되지 않은 토론만)',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page_id);
      const only = boolOpt(opts['unresolved-only'], 'unresolved-only', false);
      const list = await ctx.client.get(`/api/pages/${id}/discussions`);
      ctx.out.ok(list.filter((d) => !only || !d.resolved).map(summarize), threadLines);
    },
  },
  {
    path: ['add_comment'],
    mcp: 'add_comment',
    args: [{ name: 'page_id' }],
    options: { text: { type: 'string' }, 'block-id': { type: 'string' } },
    usage: 'add_comment <page_id|.> --text <글> [--block-id <block_id>]',
    summary: '새 댓글 토론 (페이지 또는 그 안의 블록에)',
    run: async (ctx, { args, opts }) => {
      const page = pageOf(ctx, args.page_id);
      const text = needOpt(opts, 'text');
      const body = { text };
      if (opts['block-id'] !== undefined) body.block_id = needId(opts['block-id'], 'block_id');
      const d = await ctx.client.post(`/api/pages/${page}/discussions`, body);
      record(ctx, { op: 'comment_add', id: d.id, label: `댓글: ${text.slice(0, 30)}` });
      ctx.out.ok(summarize(d), (x) => `댓글을 달았습니다 (토론 ${x.id})`);
    },
  },
  {
    path: ['reply_comment'],
    mcp: 'reply_comment',
    args: [{ name: 'discussion_id' }],
    options: { text: { type: 'string' } },
    usage: 'reply_comment <discussion_id> --text <글>',
    summary: '답글 (해결된 토론이면 다시 열린다)',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.discussion_id, 'discussion_id');
      const text = needOpt(opts, 'text');
      // 서버는 토론 전체를 돌려준다: 새 답글은 그 마지막 댓글
      const d = await ctx.client.post(`/api/discussions/${id}/comments`, { text });
      const c = Array.isArray(d?.comments) ? d.comments.at(-1) : d;
      record(ctx, { op: 'comment_reply', id: c.id, label: `답글: ${text.slice(0, 30)}` });
      ctx.out.ok({ id: c.id, discussion_id: id, text: plain(c.text) }, (x) => `답글을 달았습니다 (댓글 ${x.id})`);
    },
  },
  {
    path: ['resolve_comment'],
    mcp: 'resolve_comment',
    args: [{ name: 'discussion_id' }],
    options: { resolved: { type: 'string' } },
    usage: 'resolve_comment <discussion_id> [--resolved true|false]',
    summary: '토론 해결 표시 (--resolved false면 다시 열기)',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.discussion_id, 'discussion_id');
      const resolved = boolOpt(opts.resolved, 'resolved', true);
      const d = await ctx.client.patch(`/api/discussions/${id}`, { resolved });
      record(ctx, { op: 'resolve', id, before: !resolved, label: resolved ? '토론 해결' : '토론 다시 열기' });
      ctx.out.ok(summarize(d), (x) => (x.resolved ? '해결로 표시했습니다' : '다시 열었습니다'));
    },
  },
  {
    path: ['edit_comment'],
    mcp: 'edit_comment',
    args: [{ name: 'comment_id' }],
    options: { text: { type: 'string' } },
    usage: 'edit_comment <comment_id> --text <새 글>',
    summary: '댓글 고치기 (되돌릴 수 없다)',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.comment_id, 'comment_id');
      const text = needOpt(opts, 'text');
      // 서버는 토론 전체를 돌려준다
      const d = await ctx.client.patch(`/api/comments/${id}`, { text });
      const c = Array.isArray(d?.comments) ? d.comments.find((x) => x.id === id) : d;
      ctx.out.ok({ id, discussion_id: d?.id ?? null, text: plain(c?.text) }, () => '고쳤습니다');
    },
  },
  {
    path: ['delete_comment'],
    mcp: 'delete_comment',
    args: [{ name: 'comment_id' }],
    usage: 'delete_comment <comment_id>',
    summary: '댓글 하나 지우기 (되돌릴 수 없다. 마지막 댓글이면 토론도 사라진다)',
    run: async (ctx, { args }) => {
      const id = needId(args.comment_id, 'comment_id');
      const r = await ctx.client.del(`/api/comments/${id}`);
      ctx.out.ok({ id, deleted: true, discussion: r?.discussion ? summarize(r.discussion) : null }, () => '지웠습니다');
    },
  },
  {
    path: ['delete_discussion'],
    args: [{ name: 'discussion_id' }],
    usage: 'delete_discussion <discussion_id>',
    summary: '(CLI 전용) 토론 전체 지우기 (되돌릴 수 없다)',
    run: async (ctx, { args }) => {
      const id = needId(args.discussion_id, 'discussion_id');
      await ctx.client.del(`/api/discussions/${id}`);
      ctx.out.ok({ id, deleted: true }, () => '토론을 지웠습니다');
    },
  },
];
