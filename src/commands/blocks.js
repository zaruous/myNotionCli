// 블록 명령: 목록·읽기·텍스트 바꾸기(덮어쓰기 방지)·체크·추가·삭제·되살리기
import { plain, summarizeBlock, titleOf, toRich } from '../core/richtext.js';
import { blockLines } from './pages.js';
import { needId, pageOf, readNode, record } from './common.js';

export default [
  {
    path: ['block', 'list'],
    args: [{ name: 'page', optional: true }],
    usage: 'block list [<페이지|.>]',
    summary: '페이지의 블록 ID·종류·글 (블록을 고치기 전에 ID를 찾는다)',
    run: async (ctx, { args }) => {
      const id = pageOf(ctx, args.page);
      const d = await readNode(ctx, id);
      const blocks = (d.descendants || []).map(summarizeBlock);
      ctx.out.ok({ page: id, title: titleOf(d.page), blocks }, (x) => `# ${x.title || '(제목 없음)'}  (${id})\n${blockLines(d.page, x.blocks) || '(블록 없음)'}`);
    },
  },
  {
    path: ['block', 'get'],
    args: [{ name: 'ids', variadic: true }],
    usage: 'block get <블록> [<블록> …]',
    summary: '블록 여러 개 읽기 (최대 200개, 지워진 블록은 alive: false)',
    run: async (ctx, { args }) => {
      const ids = args.ids.map((x) => needId(x, '블록 ID'));
      const r = await ctx.client.get(`/api/blocks?ids=${ids.join(',')}`);
      const blocks = (r?.blocks || []).map(summarizeBlock);
      ctx.out.ok(blocks, (list) => list.map((b) => `[${b.type}] ${b.text}  (${b.id})${b.alive === false ? '  (휴지통)' : ''}`).join('\n') || '(없음)');
    },
  },
  {
    path: ['block', 'set-text'],
    args: [{ name: 'block' }, { name: 'text' }],
    options: { expect: { type: 'string' }, force: { type: 'boolean' } },
    usage: 'block set-text <블록> <새 글> [--expect <읽었던 글> | --force]',
    summary: '블록 글 바꾸기. 읽은 뒤 사용자가 고쳤으면 409로 거부 (덮어쓰기 방지)',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block, '블록 ID');
      const d = await readNode(ctx, id);
      const before = d.page.properties?.title || [];
      const after = toRich(args.text);
      const body = { title: after };
      // 기준: --expect(에이전트가 처음 읽은 글)가 있으면 그것, 없으면 방금 읽은 글. --force면 기준 없이 덮어쓴다
      if (!opts.force) body.base_title = opts.expect !== undefined ? toRich(opts.expect) : before;
      await ctx.client.patch(`/api/blocks/${id}`, body);
      record(ctx, { op: 'set_text', id, before, after, label: `글 바꾸기: ${plain(before).slice(0, 30)}` });
      ctx.out.ok({ id, text: args.text, previous: plain(before) }, (x) => `바꿨습니다: ${JSON.stringify(x.previous)} → ${JSON.stringify(x.text)}`);
    },
  },
  {
    path: ['block', 'check'],
    args: [{ name: 'block' }],
    options: { off: { type: 'boolean' } },
    usage: 'block check <블록> [--off]',
    summary: '할 일 블록 체크 (--off면 해제)',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block, '블록 ID');
      const d = await readNode(ctx, id);
      const before = plain(d.page.properties?.checked) === 'Yes';
      const checked = !opts.off;
      await ctx.client.patch(`/api/blocks/${id}`, { checked });
      record(ctx, { op: 'check', id, before, label: `${checked ? '체크' : '체크 해제'}: ${titleOf(d.page).slice(0, 30)}` });
      ctx.out.ok({ id, checked }, (x) => (x.checked ? '☑ 체크했습니다' : '☐ 체크를 풀었습니다'));
    },
  },
  {
    path: ['block', 'add'],
    args: [{ name: 'parent' }, { name: 'text' }],
    options: { type: { type: 'string' }, after: { type: 'string' }, before: { type: 'string' } },
    usage: 'block add <페이지·부모 블록|.> <글> [--type text|to_do|header|bulleted_list|…] [--after <블록> | --before <블록>]',
    summary: '블록 하나 넣기 (여러 줄·서식은 page append의 Markdown이 편하다)',
    run: async (ctx, { args, opts }) => {
      const parent = pageOf(ctx, args.parent);
      const body = { type: opts.type || 'text', text: args.text };
      if (opts.after) body.after_id = needId(opts.after, '블록 ID');
      else if (opts.before) body.before_id = needId(opts.before, '블록 ID');
      const b = await ctx.client.post(`/api/pages/${parent}/blocks`, body);
      record(ctx, { op: 'create', ids: [b.id], label: `블록 넣기: ${args.text.slice(0, 30)}` });
      ctx.out.ok(summarizeBlock(b), (x) => `넣었습니다: [${x.type}] ${x.text} (${x.id})`);
    },
  },
  {
    path: ['block', 'delete'],
    args: [{ name: 'block' }],
    usage: 'block delete <블록>',
    summary: '블록을 휴지통으로 (session undo로 되살릴 수 있다)',
    run: async (ctx, { args }) => {
      const id = needId(args.block, '블록 ID');
      await ctx.client.del(`/api/blocks/${id}`);
      record(ctx, { op: 'delete', id, label: `휴지통으로: ${id}` });
      ctx.out.ok({ id, deleted: true }, () => '휴지통으로 옮겼습니다');
    },
  },
  {
    path: ['block', 'restore'],
    args: [{ name: 'block' }],
    usage: 'block restore <블록>',
    summary: '휴지통의 블록·페이지를 되살린다 (부모의 맨 끝에)',
    run: async (ctx, { args }) => {
      const id = needId(args.block, '블록 ID');
      const r = await ctx.client.post(`/api/blocks/${id}/restore`, { position: 'end' });
      ctx.out.ok(summarizeBlock(r?.block ?? { id }), () => '되살렸습니다');
    },
  },
];
