// 댓글 명령: 목록·달기·답글·해결·고치기·지우기. 명령 이름은 서버 MCP 도구 이름, 옵션은 서버 필드 > MCP 매개변수 (_ → -)
import { CliError, conflict, EXIT, NO_READ_HINT, usage } from '../core/errors.js';
import { plain } from '../core/richtext.js';
import { boolOpt, checkOld, missingOld, needId, needNew, needOpt, oldNew, pageOf, record } from './common.js';

function threadLines(list) {
  if (!list.length) return '(댓글 없음)';
  return list.map((d) => [
    `● ${d.resolved ? '[해결됨]' : '[열림]'} 토론 ${d.id}${d.quote ? `  “${d.quote}”` : ''}  (블록 ${d.block_id})`,
    ...d.comments.map((c) => `   - ${c.text}  (댓글 ${c.id})`),
  ].join('\n')).join('\n');
}

/** 댓글 글. 읽기 권한이 없는 토큰에는 서버가 글을 빼고 주므로 빈 글과 구별해 null */
const textOf = (c) => (c?.text === undefined ? null : plain(c.text));

const summarize = (d) => ({
  id: d.id,
  block_id: d.block_id,
  quote: d.quote ?? null,
  resolved: d.resolved,
  comments: (d.comments || []).map((c) => ({ id: c.id, text: textOf(c), created_time: c.created_time })),
  ...(d.comments_hidden ? { comments_hidden: true } : {}),
});

/** 고치기 전에 토론을 읽는다. 읽을 권한이 없으면 무엇이 필요한지 알리고 멈춘다: 비교하지 않고 고치지 않는다. 다른 403(허용 IP, 외부 접근 꺼짐)은 서버가 준 까닭 그대로 */
async function readThreads(ctx, path) {
  try {
    return await ctx.client.get(path);
  } catch (e) {
    // 토큰의 기능 묶음에 없는 경로일 때 서버가 주는 글 (auth/api_access.rs dispatch_token)
    if (e.status !== 403 || !/허용하지 않은 API/.test(e.message)) throw e;
    throw new CliError('forbidden', '댓글 읽기 권한(comments_read)이 없어 지금 값을 확인하지 못했습니다. 바꾸지 않았습니다', { status: 403, exit: EXIT.AUTH, hint: NO_READ_HINT });
  }
}

/** 댓글을 찾을 곳. 서버에는 댓글 ID만으로 읽는 경로가 없어 토론이나 페이지로 찾는다 */
const WHERE = { 'discussion-id': { type: 'string' }, 'page-id': { type: 'string' } };
const WHERE_NOTE = '이전 값을 비교하지 않는 서버(v0.1.92까지)에서는 CLI가 지금 글을 읽어 비교하므로, 댓글이 현재 페이지(use_page)에 없으면 --discussion-id나 --page-id로 있는 곳을 알려 줘야 한다 (둘 다 list_comments에서 확인)';

/** 댓글 하나의 지금 글. 찾을 곳을 모르면 null, 알려 준 곳(토론·페이지)에 없으면 not_found */
async function readComment(ctx, opts, id) {
  let list = [];
  if (opts['discussion-id'] !== undefined) list = [await readThreads(ctx, `/api/discussions/${needId(opts['discussion-id'], 'discussion_id')}`)];
  else if (opts['page-id'] !== undefined || ctx.session.data.currentPage) list = await readThreads(ctx, `/api/pages/${pageOf(ctx, opts['page-id'])}/discussions`);
  const c = list.flatMap((d) => d.comments || []).find((x) => x.id === id.toLowerCase());
  if (!c && (opts['discussion-id'] !== undefined || opts['page-id'] !== undefined)) throw new CliError('not_found', `댓글이 없습니다 (지워졌거나 다른 곳에 있음): ${id}`, { exit: EXIT.NOT_FOUND, hint: 'list_comments로 댓글 ID와 토론을 확인하세요' });
  return c ? plain(c.text) : null;
}

/**
 * 댓글을 고치거나 지우기 전에 이전 값을 확인한다. 서버가 저장할 때 직접 비교하면 true를 돌려주고 맡긴다.
 * 아니면 여기서 읽어 비교하고, 읽을 수 없으면 바꾸지 않는다
 */
async function guardComment(ctx, tool, opts, id) {
  const old = opts['old-value'];
  if (old === undefined) {
    const current = await readComment(ctx, opts, id);
    throw current === null ? missingOld(undefined, 'list_comments로 지금 글을') : missingOld({ current });
  }
  if (await ctx.client.toolTakes(tool, 'oldValue')) return true;
  const current = await readComment(ctx, opts, id);
  if (current === null) throw usage('댓글의 지금 글을 읽을 수 없어 바꾸지 않았습니다', '이 서버는 이전 값을 비교하지 않아 CLI가 먼저 읽어야 합니다. 댓글이 있는 곳을 --discussion-id나 --page-id로 알려 주세요 (list_comments)');
  checkOld(old, current);
  return false;
}

/** 댓글 하나를 지금 글이 old일 때만 지운다 (delete_comment와 답글 되돌리기) */
export async function deleteComment(ctx, id, old, where = {}) {
  const enforced = await guardComment(ctx, 'delete_comment', { ...where, 'old-value': old }, id);
  // MCP 도구를 못 쓰는 토큰이어도 새 서버면 base_text로 지울 때 한 번 더 비교한다 (v0.1.92까지는 무시)
  return enforced ? ctx.client.mcpJson('delete_comment', { comment_id: id, oldValue: old }) : ctx.client.del(`/api/comments/${id}`, { base_text: old });
}

/** 토론의 해결 상태를 지금 상태가 old일 때만 바꾼다 (resolve_comment와 그 되돌리기) */
export async function setResolved(ctx, id, old, resolved) {
  if (old === undefined || !(await ctx.client.toolTakes('resolve_comment', 'oldValue'))) checkOld(old, (await readThreads(ctx, `/api/discussions/${id}`)).resolved);
  return ctx.client.patch(`/api/discussions/${id}`, { resolved, base_resolved: old });
}

const textsOf = (d) => (d.comments || []).map((c) => plain(c.text));

/**
 * 토론 전체를 지금 댓글 글(순서대로)이 old와 모두 같을 때만 지운다 (delete_discussion과 add_comment 되돌리기):
 * 그사이 달린 답글이나 고친 글을 함께 지우지 않는다. base_texts는 새 서버가 비교하고, 모르는 서버는 무시한다
 */
export async function deleteDiscussion(ctx, id, old) {
  const read = async () => textsOf(await readThreads(ctx, `/api/discussions/${id}`));
  const current = await read();
  if (old === undefined) throw missingOld({ current });
  const changed = (now) => conflict('토론의 지금 댓글이 이전 값과 달라 지우지 않았습니다 (개수·순서·글이 모두 같아야 함)', { current: now }, '다른 사람이 쓴 글이 있을 수 있으니 지금 댓글(error.current)을 읽고 다시 판단하세요. 그래도 지워야 하면 그 배열을 --old-value로 delete_discussion에 보내세요');
  if (JSON.stringify(old) !== JSON.stringify(current)) throw changed(current);
  try {
    await ctx.client.del(`/api/discussions/${id}`, { base_texts: old });
  } catch (e) {
    if (e.exit !== EXIT.CONFLICT || e.details?.comments_hidden) throw e;
    const now = e.details?.current;
    throw changed(Array.isArray(now) && now.every((x) => typeof x === 'string') ? now : await read());
  }
}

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
      record(ctx, { op: 'comment_add', id: d.id, comment_id: d.comments?.[0]?.id, text, label: `댓글: ${text.slice(0, 30)}` });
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
      record(ctx, { op: 'comment_reply', id: c.id, discussion_id: id, text, label: `답글: ${text.slice(0, 30)}` });
      ctx.out.ok({ id: c.id, discussion_id: id, text: plain(c.text) }, (x) => `답글을 달았습니다 (댓글 ${x.id})`);
    },
  },
  {
    path: ['resolve_comment'],
    mcp: 'resolve_comment',
    args: [{ name: 'discussion_id' }],
    options: oldNew({ resolved: 'new-value' }),
    usage: 'resolve_comment <discussion_id> --old-value <true|false> --new-value <true|false>',
    summary: '토론 해결 표시(--new-value true)·다시 열기(false). 지금 상태가 --old-value와 같을 때만',
    note: '지금 상태는 list_comments의 resolved. 예전 이름 --resolved(새 값)도 받는다',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.discussion_id, 'discussion_id');
      const resolved = boolOpt(needNew(opts), 'new-value');
      const old = boolOpt(opts['old-value'], 'old-value');
      const d = await setResolved(ctx, id, old, resolved);
      record(ctx, { op: 'resolve', id, before: old, after: resolved, label: resolved ? '토론 해결' : '토론 다시 열기' });
      ctx.out.ok(summarize(d), (x) => (x.resolved ? '해결로 표시했습니다' : '다시 열었습니다'));
    },
  },
  {
    path: ['edit_comment'],
    mcp: 'edit_comment',
    args: [{ name: 'comment_id' }],
    options: { ...oldNew({ text: 'new-value' }), ...WHERE },
    usage: 'edit_comment <comment_id> --old-value <지금 글 전체> --new-value <새 글> [--discussion-id <discussion_id> | --page-id <page_id|.>]',
    summary: '댓글 고치기 (되돌릴 수 없다). 지금 글이 --old-value와 같을 때만',
    note: `지금 글은 list_comments의 comments[].text. 예전 이름 --text(새 값)도 받는다. ${WHERE_NOTE}`,
    run: async (ctx, { args, opts }) => {
      const id = needId(args.comment_id, 'comment_id');
      const text = needNew(opts);
      if (!text.trim()) throw usage('댓글을 빈 글로 바꿀 수 없습니다', '지우려면 delete_comment');
      await guardComment(ctx, 'edit_comment', opts, id);
      // 서버는 토론 전체를 돌려준다
      const d = await ctx.client.patch(`/api/comments/${id}`, { text, base_text: opts['old-value'] });
      const c = Array.isArray(d?.comments) ? d.comments.find((x) => x.id === id) : d;
      // 이 세션에서 단 댓글이면 달기를 되돌릴 때 비교할 글도 바꾼다
      const mine = ctx.session.data.history.find((o) => o.server === ctx.server && (o.op === 'comment_reply' ? o.id : o.comment_id) === id);
      if (mine) {
        mine.text = text;
        ctx.dirty = true;
      }
      ctx.out.ok({ id, discussion_id: d?.id ?? null, text: textOf(c) ?? text }, () => '고쳤습니다');
    },
  },
  {
    path: ['delete_comment'],
    mcp: 'delete_comment',
    args: [{ name: 'comment_id' }],
    options: { 'old-value': { type: 'string', required: true }, ...WHERE },
    usage: 'delete_comment <comment_id> --old-value <지금 글 전체> [--discussion-id <discussion_id> | --page-id <page_id|.>]',
    summary: '댓글 하나 지우기 (되돌릴 수 없다. 마지막 댓글이면 토론도 사라진다). 지금 글이 --old-value와 같을 때만',
    note: `지금 글은 list_comments의 comments[].text. ${WHERE_NOTE}`,
    run: async (ctx, { args, opts }) => {
      const id = needId(args.comment_id, 'comment_id');
      const r = await deleteComment(ctx, id, opts['old-value'], opts);
      ctx.out.ok({ id, deleted: true, discussion: r?.discussion ? summarize({ ...r.discussion, comments_hidden: r.comments_hidden }) : null }, () => '지웠습니다');
    },
  },
  {
    path: ['delete_discussion'],
    args: [{ name: 'discussion_id' }],
    options: { 'old-value': { type: 'string', required: true } },
    usage: 'delete_discussion <discussion_id> --old-value <지금 댓글 글의 JSON 배열>',
    summary: '(CLI 전용) 토론 전체 지우기 (되돌릴 수 없다). 지금 댓글이 --old-value와 모두 같을 때만',
    note: '--old-value는 그 토론의 댓글 글을 모두 순서대로 담은 JSON 배열: list_comments --json에서 그 토론의 comments[].text. 예: --old-value \'["첫 댓글","답글"]\'',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.discussion_id, 'discussion_id');
      let old;
      if (opts['old-value'] !== undefined) {
        try { old = JSON.parse(opts['old-value']); } catch { /* 아래에서 알린다 */ }
        if (!Array.isArray(old) || !old.every((x) => typeof x === 'string')) throw usage('--old-value는 댓글 글을 순서대로 담은 JSON 배열입니다', '예: --old-value \'["첫 댓글","답글"]\' (list_comments --json의 comments[].text)');
      }
      await deleteDiscussion(ctx, id, old);
      ctx.out.ok({ id, deleted: true }, () => '토론을 지웠습니다');
    },
  },
];
