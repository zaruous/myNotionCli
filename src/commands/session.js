// 세션 명령: 상태·기록·되돌리기
import { CliError, conflict, EXIT, usage } from '../core/errors.js';
import { plain } from '../core/richtext.js';
import { table } from '../utils/output.js';
import { deleteComment, deleteDiscussion, setResolved } from './comments.js';
import { intOpt } from './common.js';

const UNDO_HINT = '사용자가 바꾼 것일 수 있으니 확인하세요. 이 기록은 남아 있습니다';

/** 댓글·토론은 지우면 되살릴 수 없어, 없어졌으면 이 기록은 다시 시도해도 되돌릴 수 없다 */
const COMMENT_OPS = ['comment_add', 'comment_reply', 'resolve'];

const unknownText = (how) => conflict('예전 버전의 기록이라 단 글이 그대로인지 확인할 수 없어 지우지 않고 기록에서만 뺐습니다', { dropped: true }, how);

/** 기록 하나를 되돌린다. 되돌릴 때도 덮어쓰기 방지를 지킨다 (그사이 사용자가 고쳤으면 409) */
export async function undoOne(ctx, op) {
  const c = ctx.client;
  switch (op.op) {
    case 'set_text':
      await c.patch(`/api/blocks/${op.id}`, { title: op.before, base_title: op.after });
      return `글을 되돌렸습니다: ${JSON.stringify(plain(op.before))}`;
    case 'create':
      for (const id of [...op.ids].reverse()) await c.del(`/api/blocks/${id}`);
      return `만든 블록·페이지 ${op.ids.length}개를 휴지통으로 옮겼습니다`;
    case 'delete':
      await c.post(`/api/blocks/${op.id}/restore`, { position: 'end' });
      return '휴지통에서 되살렸습니다 (부모의 맨 끝에)';
    case 'set_type': {
      // 그사이 다른 곳에서 종류를 또 바꿨으면 되돌리지 않는다 (base_type은 새 서버만 비교하므로 먼저 읽어 본다)
      const now = await c.get(`/api/pages/${op.id}?blocks=false`);
      if (now?.page?.type !== op.after) {
        throw conflict(`그사이 종류가 바뀌어 되돌리지 않았습니다 (지금 ${now?.page?.type}, 기록 ${op.after})`, { current: now?.page?.type }, UNDO_HINT);
      }
      await c.patch(`/api/blocks/${op.id}`, { type: op.before, base_type: op.after });
      return `종류를 되돌렸습니다: ${op.before}`;
    }
    case 'check': {
      // 0.2.x 기록에는 after가 없다
      const after = op.after ?? !op.before;
      const { page } = await c.get(`/api/pages/${op.id}?blocks=false`);
      const now = plain(page?.properties?.checked) === 'Yes';
      if (page?.type !== 'to_do' || now !== after) throw conflict(`그사이 체크 상태나 종류가 바뀌어 되돌리지 않았습니다 (지금 ${page?.type}, ${now ? '체크' : '해제'})`, { current: now }, UNDO_HINT);
      await c.patch(`/api/blocks/${op.id}`, { checked: op.before, base_checked: after, base_type: 'to_do' });
      return `체크를 되돌렸습니다 (${op.before ? '체크' : '해제'})`;
    }
    case 'move':
      await c.post(`/api/pages/${op.id}/move`, { parent_id: op.before });
      return '원래 자리로 옮겼습니다';
    case 'move_block': {
      // 원래 앞 블록 뒤로, 앞 블록이 없었으면 원래 부모의 맨 앞으로
      const a = op.after ? { block_id: op.id, after_id: op.after } : { block_id: op.id, parent_id: op.parent, position: 'start' };
      await c.mcp('move_block', a);
      return '블록을 원래 자리로 옮겼습니다';
    }
    case 'props': {
      const patch = {};
      if (op.before && Object.keys(op.before).length) {
        patch.properties = op.before;
        if (op.after) patch.base_properties = op.after;
      }
      if (op.before_title !== undefined) {
        patch.title = op.before_title;
        if (op.after_title !== undefined) patch.base_title = op.after_title;
      }
      await c.patch(`/api/blocks/${op.id}`, patch);
      return '값을 되돌렸습니다';
    }
    case 'comment_add':
      if (op.text === undefined) throw unknownText('list_comments로 지금 댓글을 확인하고 delete_discussion <discussion_id> --old-value <댓글 글의 JSON 배열>로 지우세요');
      await deleteDiscussion(ctx, op.id, [op.text]);
      return '단 댓글 토론을 지웠습니다';
    case 'comment_reply':
      if (op.text === undefined) throw unknownText('list_comments로 지금 글을 확인하고 delete_comment <comment_id> --old-value <지금 글>로 지우세요');
      await deleteComment(ctx, op.id, op.text, { 'discussion-id': op.discussion_id });
      return '단 답글을 지웠습니다';
    case 'resolve':
      await setResolved(ctx, op.id, op.after ?? !op.before, op.before);
      return op.before ? '다시 해결로 표시했습니다' : '다시 열었습니다';
    default:
      throw new CliError('not_undoable', `되돌릴 수 없는 기록입니다: ${op.op}`);
  }
}

export default [
  {
    path: ['session_status'],
    summary: '(CLI 전용) 세션 상태 (서버, 현재 페이지, 탭 ID, 변경 번호, 기록 수)',
    run: async (ctx) => {
      const d = ctx.session.data;
      const data = {
        server: ctx.server,
        token: Boolean(ctx.token),
        session: ctx.session.file,
        tab_id: d.tabId,
        current_page: d.currentPage,
        last_seq: d.lastSeq[ctx.server] ?? null,
        history: d.history.length,
      };
      ctx.out.ok(data, (x) => Object.entries(x).map(([k, v]) => `${k.padEnd(13)} ${v ?? '(없음)'}`).join('\n'));
    },
  },
  {
    path: ['session_history'],
    options: { limit: { type: 'string' } },
    usage: 'session_history [--limit N]',
    summary: '(CLI 전용) 되돌릴 수 있는 작업 기록 (최근이 위)',
    run: async (ctx, { opts }) => {
      const n = intOpt(opts.limit, 'limit', { min: 1, def: 20 });
      const list = ctx.session.data.history.slice(-n).reverse();
      ctx.out.ok(list, (l) => table(l, [
        { title: '시각', get: (o) => o.at.replace('T', ' ').slice(0, 19) },
        { title: '작업', get: (o) => o.label || o.op },
        { title: '서버', get: (o) => o.server },
      ]));
    },
  },
  {
    path: ['session_undo'],
    options: { steps: { type: 'string' } },
    usage: 'session_undo [--steps N]',
    summary: '(CLI 전용) 이 서버에서 한 마지막 작업을 되돌린다 (그사이 바뀌었으면 덮어쓰지 않고 멈춤)',
    run: async (ctx, { opts }) => {
      const steps = intOpt(opts.steps, 'steps', { min: 1, max: 50, def: 1 });
      const hist = ctx.session.data.history;
      const done = [];
      for (let i = 0; i < steps; i += 1) {
        const idx = hist.map((o) => o.server).lastIndexOf(ctx.server);
        if (idx < 0) {
          if (!done.length) throw new CliError('nothing_to_undo', '이 서버에서 되돌릴 작업이 없습니다', { exit: EXIT.NOT_FOUND });
          break;
        }
        const op = hist[idx];
        let message;
        try {
          message = await undoOne(ctx, op);
        } catch (e) {
          // 다시 해도 안 되는 기록은 빼서, 그 앞의 작업을 되돌릴 수 있게 한다
          const gone = e.code === 'not_found' && COMMENT_OPS.includes(op.op);
          if (gone) {
            e.message = `이미 지워진 댓글·토론이라 되돌릴 것이 없어 기록에서 뺐습니다: ${op.label || op.op}`;
            e.hint = '앞 작업을 되돌리려면 session_undo를 다시 실행하세요';
            e.details = { dropped: true };
          }
          if (e.details?.dropped) {
            hist.splice(idx, 1);
            ctx.dirty = true;
          }
          throw e;
        }
        hist.splice(idx, 1);
        ctx.dirty = true;
        done.push({ op: op.op, label: op.label, message });
      }
      ctx.out.ok({ undone: done }, (x) => x.undone.map((d) => `↶ ${d.label || d.op}: ${d.message}`).join('\n'));
    },
  },
  {
    path: ['session_clear'],
    options: { yes: { type: 'boolean' } },
    usage: 'session_clear --yes',
    summary: '(CLI 전용) 되돌리기 기록과 현재 페이지를 지운다 (탭 ID는 그대로)',
    run: async (ctx, { opts }) => {
      if (!opts.yes) throw usage('기록을 지우려면 --yes를 붙이세요');
      ctx.session.data.history = [];
      ctx.session.data.currentPage = null;
      ctx.dirty = true;
      ctx.out.ok({ cleared: true }, () => '기록을 지웠습니다');
    },
  },
];
