// 댓글 명령: 목록·달기·답글·해결·고치기·지우기
import { plain } from '../core/richtext.js';
import { needId, pageOf, record } from './common.js';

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
    path: ['comment', 'list'],
    args: [{ name: 'page', optional: true }],
    options: { unresolved: { type: 'boolean' } },
    usage: 'comment list [<페이지|.>] [--unresolved]',
    summary: '페이지의 댓글 토론과 댓글 (--unresolved면 해결되지 않은 토론만)',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page);
      const list = await ctx.client.get(`/api/pages/${id}/discussions`);
      ctx.out.ok(list.filter((d) => !opts.unresolved || !d.resolved).map(summarize), threadLines);
    },
  },
  {
    path: ['comment', 'add'],
    args: [{ name: 'page' }, { name: 'text' }],
    options: { block: { type: 'string' } },
    usage: 'comment add <페이지|.> <글> [--block <블록>]',
    summary: '새 댓글 토론 (페이지 또는 그 안의 블록에)',
    run: async (ctx, { args, opts }) => {
      const page = pageOf(ctx, args.page);
      const body = { text: args.text };
      if (opts.block) body.block_id = needId(opts.block, '블록 ID');
      const d = await ctx.client.post(`/api/pages/${page}/discussions`, body);
      record(ctx, { op: 'comment_add', id: d.id, label: `댓글: ${args.text.slice(0, 30)}` });
      ctx.out.ok(summarize(d), (x) => `댓글을 달았습니다 (토론 ${x.id})`);
    },
  },
  {
    path: ['comment', 'reply'],
    args: [{ name: 'discussion' }, { name: 'text' }],
    usage: 'comment reply <토론> <글>',
    summary: '답글 (해결된 토론이면 다시 열린다)',
    run: async (ctx, { args }) => {
      const id = needId(args.discussion, '토론 ID');
      // 서버는 토론 전체를 돌려준다: 새 답글은 그 마지막 댓글
      const d = await ctx.client.post(`/api/discussions/${id}/comments`, { text: args.text });
      const c = Array.isArray(d?.comments) ? d.comments.at(-1) : d;
      record(ctx, { op: 'comment_reply', id: c.id, label: `답글: ${args.text.slice(0, 30)}` });
      ctx.out.ok({ id: c.id, discussion_id: id, text: plain(c.text) }, (x) => `답글을 달았습니다 (댓글 ${x.id})`);
    },
  },
  {
    path: ['comment', 'resolve'],
    args: [{ name: 'discussion' }],
    options: { reopen: { type: 'boolean' } },
    usage: 'comment resolve <토론> [--reopen]',
    summary: '토론 해결 표시 (--reopen이면 다시 열기)',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.discussion, '토론 ID');
      const resolved = !opts.reopen;
      const d = await ctx.client.patch(`/api/discussions/${id}`, { resolved });
      record(ctx, { op: 'resolve', id, before: !resolved, label: resolved ? '토론 해결' : '토론 다시 열기' });
      ctx.out.ok(summarize(d), (x) => (x.resolved ? '해결로 표시했습니다' : '다시 열었습니다'));
    },
  },
  {
    path: ['comment', 'edit'],
    args: [{ name: 'comment' }, { name: 'text' }],
    usage: 'comment edit <댓글> <새 글>',
    summary: '댓글 고치기 (되돌릴 수 없다)',
    run: async (ctx, { args }) => {
      const id = needId(args.comment, '댓글 ID');
      // 서버는 토론 전체를 돌려준다
      const d = await ctx.client.patch(`/api/comments/${id}`, { text: args.text });
      const c = Array.isArray(d?.comments) ? d.comments.find((x) => x.id === id) : d;
      ctx.out.ok({ id, discussion_id: d?.id ?? null, text: plain(c?.text) }, () => '고쳤습니다');
    },
  },
  {
    path: ['comment', 'delete'],
    args: [{ name: 'comment' }],
    usage: 'comment delete <댓글>',
    summary: '댓글 하나 지우기 (되돌릴 수 없다. 마지막 댓글이면 토론도 사라진다)',
    run: async (ctx, { args }) => {
      const id = needId(args.comment, '댓글 ID');
      const r = await ctx.client.del(`/api/comments/${id}`);
      ctx.out.ok({ id, deleted: true, discussion: r?.discussion ? summarize(r.discussion) : null }, () => '지웠습니다');
    },
  },
  {
    path: ['comment', 'delete-thread'],
    args: [{ name: 'discussion' }],
    usage: 'comment delete-thread <토론>',
    summary: '토론 전체 지우기 (되돌릴 수 없다)',
    run: async (ctx, { args }) => {
      const id = needId(args.discussion, '토론 ID');
      await ctx.client.del(`/api/discussions/${id}`);
      ctx.out.ok({ id, deleted: true }, () => '토론을 지웠습니다');
    },
  },
];
