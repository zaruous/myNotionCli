// 블록 명령: 목록·읽기·텍스트 바꾸기(덮어쓰기 방지)·체크·추가·삭제·되살리기
import { usage } from '../core/errors.js';
import { plain, replaceInRich, summarizeBlock, titleOf, toRich } from '../core/richtext.js';
import { blockLines } from './pages.js';
import { intOpt, needId, pageOf, readNode, record } from './common.js';

export default [
  {
    path: ['block', 'list'],
    args: [{ name: 'page', optional: true }],
    options: { offset: { type: 'string' }, limit: { type: 'string' } },
    usage: 'block list [<페이지|.>] [--offset N] [--limit N]',
    summary: '페이지의 블록 ID·종류·글 (블록을 고치기 전에 ID를 찾는다). 긴 문서는 --offset·--limit로 나눠 읽는다',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page);
      const offset = intOpt(opts.offset, 'offset', { min: 0, def: 0 });
      const limit = intOpt(opts.limit, 'limit', { min: 1 });
      const d = await readNode(ctx, id);
      const all = (d.descendants || []).map(summarizeBlock);
      const paged = opts.offset !== undefined || opts.limit !== undefined;
      const end = limit === undefined ? all.length : Math.min(all.length, offset + limit);
      const blocks = all.slice(offset, end);
      const data = { page: id, title: titleOf(d.page), blocks };
      if (paged) Object.assign(data, { total: all.length, offset, has_more: end < all.length, next_offset: end < all.length ? end : null });
      // 들여쓰기는 전체 순서에서 계산한 뒤 자른다 (잘린 앞부분의 부모 깊이를 잃지 않게)
      const lines = blockLines(d.page, all).split('\n').slice(offset, end).join('\n');
      ctx.out.ok(data, (x) => `# ${x.title || '(제목 없음)'}  (${id})\n${(all.length ? lines : '') || '(블록 없음)'}${x.has_more ? `\n… 다음: --offset ${x.next_offset}` : ''}`);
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
    path: ['block', 'replace'],
    args: [{ name: 'block' }, { name: 'find' }, { name: 'text' }],
    options: { force: { type: 'boolean' } },
    usage: 'block replace <블록> <바꿀 글> <새 글> [--force]',
    summary: '블록 글의 한 곳만 바꾸기. 굵게·링크·코드 같은 서식은 그대로 둔다 (set-text는 서식이 지워진다). 그사이 바뀌었으면 409',
    note: '바꿀 글은 블록 안에 정확히 한 번 있어야 합니다 (여러 곳이면 앞뒤 글을 더 넣어 하나로 좁히세요). 멘션(‣)에 걸치는 글은 바꾸지 않습니다',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block, '블록 ID');
      if (!args.find) throw usage('바꿀 글이 비었습니다');
      const d = await readNode(ctx, id);
      const before = d.page.properties?.title || [];
      const r = replaceInRich(before, args.find, args.text);
      if (r.count === 0) throw usage(`블록에 ${JSON.stringify(args.find)}가 없습니다`, `지금 글: ${JSON.stringify(plain(before).slice(0, 200))}`);
      if (r.count > 1) throw usage(`${JSON.stringify(args.find)}가 ${r.count}곳에 있습니다`, '앞뒤 글을 더 넣어 한 곳으로 좁히세요');
      if (r.mention) throw usage('멘션(‣)에 걸쳐 바꿀 수 없습니다', '멘션 앞뒤의 글만 바꾸세요');
      const body = { title: r.rich };
      if (!opts.force) body.base_title = before;
      await ctx.client.patch(`/api/blocks/${id}`, body);
      record(ctx, { op: 'set_text', id, before, after: r.rich, label: `글 바꾸기: ${args.find.slice(0, 20)} → ${args.text.slice(0, 20)}` });
      ctx.out.ok({ id, text: plain(r.rich), previous: plain(before) }, (x) => `바꿨습니다: ${JSON.stringify(x.previous)} → ${JSON.stringify(x.text)}`);
    },
  },
  {
    path: ['block', 'set-type'],
    args: [{ name: 'block' }, { name: 'type' }],
    usage: 'block set-type <블록> <종류>   (text|header|sub_header|sub_sub_header|bulleted_list|numbered_list|to_do|toggle|quote|callout|code …)',
    summary: '블록 종류 바꾸기 (글·하위 블록은 그대로). session undo로 되돌릴 수 있다',
    run: async (ctx, { args }) => {
      const id = needId(args.block, '블록 ID');
      if (!/^[a-z_]+$/.test(args.type)) throw usage(`종류 이름이 아닙니다: ${args.type}`);
      if (['page', 'collection_view'].includes(args.type)) throw usage(`${args.type}로는 바꿀 수 없습니다`, '페이지·데이터베이스는 웹 화면에서 만드세요');
      const d = await readNode(ctx, id);
      const before = d.page.type;
      if (['page', 'collection_view'].includes(before)) throw usage(`${before} 블록의 종류는 바꿀 수 없습니다`);
      if (before === args.type) {
        ctx.out.ok({ id, type: before, previous: before, changed: false }, () => `이미 ${before}입니다`);
        return;
      }
      await ctx.client.patch(`/api/blocks/${id}`, { type: args.type });
      record(ctx, { op: 'set_type', id, before, after: args.type, label: `종류 바꾸기: ${before} → ${args.type}` });
      ctx.out.ok({ id, type: args.type, previous: before, changed: true }, (x) => `종류: ${x.previous} → ${x.type}`);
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
