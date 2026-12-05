// 블록 명령: 목록·읽기·글 바꾸기(덮어쓰기 방지)·부분 바꾸기·옮기기·종류·일괄 수정·체크·추가·삭제·되살리기
// 명령 이름은 서버 MCP 도구 이름, 옵션은 서버(REST) 필드 이름 > MCP 매개변수 이름 (_ → -). MCP의 boolean은 값으로 (--checked false)
import fs from 'node:fs';
import { usage } from '../core/errors.js';
import { plain, replaceInRich, summarizeBlock, titleOf, toRich } from '../core/richtext.js';
import { blockLines } from './pages.js';
import { boolOpt, intOpt, needId, needOpt, pageOf, readNode, readStdin, record } from './common.js';

const FORMATS = ['text', 'markdown'];

function formatOpt(value) {
  if (value === undefined) return undefined;
  if (!FORMATS.includes(value)) throw usage(`--format은 ${FORMATS.join('|')} 중 하나입니다: ${value}`);
  return value;
}

/** 블록 하나의 지금 리치 텍스트 */
async function currentTitle(ctx, id) {
  const r = await ctx.client.get(`/api/blocks?ids=${id}`);
  return r?.blocks?.[0]?.properties?.title || [];
}

/** 블록의 지금 자리 (되돌리기용): 부모와 바로 앞 형제 */
async function placeOf(ctx, id) {
  const d = await readNode(ctx, id);
  const parent = d.page.parent_id;
  if (!parent) return { parent: null, after: null };
  const r = await ctx.client.get(`/api/blocks?ids=${parent}`);
  const content = r?.blocks?.[0]?.content || [];
  const i = content.indexOf(id);
  return { parent, after: i > 0 ? content[i - 1] : null };
}

export default [
  {
    path: ['list_blocks'],
    mcp: 'list_blocks',
    args: [{ name: 'page_id', optional: true }],
    options: { format: { type: 'string' }, offset: { type: 'string' }, limit: { type: 'string' } },
    usage: 'list_blocks [<page_id|.>] [--format text|markdown] [--offset N] [--limit N]',
    summary: '페이지의 블록 ID·종류·글 (고치기 전에 block_id를 찾는다). --format markdown이면 블록마다 서식이 남은 Markdown도',
    note: '응답 모양은 MCP list_blocks와 같다 ({page_id, title, blocks, total?, offset?, has_more?, next_offset?}). 블록 항목에는 MCP보다 많이 담는다 (할 일 checked, 이미지 source·caption, 북마크 url, 코드 language)',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page_id);
      const format = formatOpt(opts.format);
      const offset = intOpt(opts.offset, 'offset', { min: 0 });
      const limit = intOpt(opts.limit, 'limit', { min: 1 });
      const human = (x) => `# ${x.title || '(제목 없음)'}  (${x.page_id})\n${x.lines ?? (blockLines({ id: x.page_id }, x.blocks || []) || '(블록 없음)')}${x.has_more ? `\n… 다음: --offset ${x.next_offset}` : ''}`;
      if (format === 'markdown') {
        // 블록별 Markdown은 서버 MCP가 만든다
        const a = { page_id: id, format };
        if (offset !== undefined) a.offset = offset;
        if (limit !== undefined) a.limit = limit;
        const r = await ctx.client.mcpJson('list_blocks', a);
        ctx.out.ok(r, human);
        return;
      }
      const d = await readNode(ctx, id);
      const all = (d.descendants || []).filter((b) => b.alive !== false).map(summarizeBlock);
      const start = offset ?? 0;
      const end = limit === undefined ? all.length : Math.min(all.length, start + limit);
      const data = { page_id: id, title: titleOf(d.page), blocks: all.slice(start, end) };
      if (offset !== undefined || limit !== undefined) Object.assign(data, { total: all.length, offset: start, has_more: end < all.length, next_offset: end < all.length ? end : null });
      // 들여쓰기는 전체 순서에서 계산한 뒤 자른다 (잘린 앞부분의 부모 깊이를 잃지 않게)
      const lines = all.length ? blockLines({ id }, all).split('\n').slice(start, end).join('\n') : '(블록 없음)';
      ctx.out.ok(data, (x) => human({ ...x, lines }));
    },
  },
  {
    path: ['get_blocks'],
    mcp: 'get_blocks',
    args: [{ name: 'block_ids', variadic: true }],
    options: { format: { type: 'string' } },
    usage: 'get_blocks <block_id> [<block_id> …] [--format text|markdown]',
    summary: '블록 여러 개 읽기 (최대 200개, 지워진 블록은 alive: false). 응답은 MCP get_blocks와 같은 {blocks}',
    run: async (ctx, { args, opts }) => {
      const ids = args.block_ids.map((x) => needId(x, 'block_id'));
      const format = formatOpt(opts.format);
      let r;
      if (format === 'markdown') {
        r = await ctx.client.mcpJson('get_blocks', { block_ids: ids, format });
      } else {
        const raw = await ctx.client.get(`/api/blocks?ids=${ids.join(',')}`);
        r = { blocks: (raw?.blocks || []).map((b) => ({ ...summarizeBlock(b), alive: b.alive !== false })) };
      }
      ctx.out.ok(r,(x) => (x.blocks || []).map((b) => `[${b.type}] ${b.text}  (${b.id})${b.alive === false ? '  (휴지통)' : ''}${b.markdown !== undefined ? `\n  ${b.markdown}` : ''}`).join('\n') || '(없음)');
    },
  },
  {
    path: ['update_block_text'],
    mcp: 'update_block_text',
    args: [{ name: 'block_id' }],
    options: { text: { type: 'string' }, expect: { type: 'string' }, markdown: { type: 'string' }, force: { type: 'boolean' } },
    usage: 'update_block_text <block_id|page_id> --text <새 글> [--expect <읽었던 글> | --force] [--markdown true]',
    summary: '블록 글(페이지면 제목) 전체 바꾸기. 읽은 뒤 사용자가 고쳤으면 409로 거부 (덮어쓰기 방지). 일부만 고칠 때는 replace_in_block',
    note: '--markdown true면 --text를 인라인 Markdown(**굵게**, [링크](주소) 등)으로. 아니면 평문이라 기존 서식이 지워진다',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block_id, 'block_id');
      const text = needOpt(opts, 'text');
      const md = boolOpt(opts.markdown, 'markdown', false);
      const d = await readNode(ctx, id);
      const before = d.page.properties?.title || [];
      let after;
      if (md) {
        // 인라인 Markdown 해석은 서버 MCP로. 기준은 --expect(없으면 방금 읽은 평문), --force면 기준 없이
        const a = { block_id: id, text, markdown: true };
        if (!opts.force) a.expect = opts.expect !== undefined ? opts.expect : plain(before);
        await ctx.client.mcp('update_block_text', a);
        after = await currentTitle(ctx, id);
      } else {
        after = toRich(text);
        const body = { title: after };
        // 기준: --expect(에이전트가 처음 읽은 글)가 있으면 그것, 없으면 방금 읽은 글. --force면 기준 없이 덮어쓴다
        if (!opts.force) body.base_title = opts.expect !== undefined ? toRich(opts.expect) : before;
        await ctx.client.patch(`/api/blocks/${id}`, body);
      }
      record(ctx, { op: 'set_text', id, before, after, label: `글 바꾸기: ${plain(before).slice(0, 30)}` });
      ctx.out.ok({ id, text: plain(after), previous: plain(before) }, (x) => `바꿨습니다: ${JSON.stringify(x.previous)} → ${JSON.stringify(x.text)}`);
    },
  },
  {
    path: ['replace_in_block'],
    mcp: 'replace_in_block',
    args: [{ name: 'block_id' }],
    options: { 'before-text': { type: 'string' }, 'replace-text': { type: 'string' }, 'replace-markdown': { type: 'string' }, force: { type: 'boolean' } },
    usage: 'replace_in_block <block_id> --before-text <바꿀 글> --replace-text <새 글> [--replace-markdown true] [--force]',
    summary: '블록 글의 한 곳만 바꾼다. 다른 글자의 서식(굵게·링크·코드)은 그대로. 그사이 바뀌었으면 409',
    note: '--before-text는 블록 안에 정확히 한 번 있어야 합니다 (여러 곳이면 앞뒤 글을 더 넣어 좁히세요). 멘션(‣)에 걸치면 바꾸지 않습니다. --replace-markdown true면 --replace-text를 인라인 Markdown으로 (아니면 바꾸는 자리의 서식을 이어받음)',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block_id, 'block_id');
      const find = needOpt(opts, 'before-text');
      if (opts['replace-text'] === undefined) throw usage('--replace-text가 필요합니다 (지우려면 --replace-text "")');
      const repl = opts['replace-text'];
      const md = boolOpt(opts['replace-markdown'], 'replace-markdown', false);
      const d = await readNode(ctx, id);
      const before = d.page.properties?.title || [];
      const r = replaceInRich(before, find, repl);
      if (r.count === 0) throw usage(`블록에 ${JSON.stringify(find)}가 없습니다`, `지금 글: ${JSON.stringify(plain(before).slice(0, 200))}`);
      if (r.count > 1) throw usage(`${JSON.stringify(find)}가 ${r.count}곳에 있습니다`, '앞뒤 글을 더 넣어 한 곳으로 좁히세요');
      if (r.mention) throw usage('멘션(‣)에 걸쳐 바꿀 수 없습니다', '멘션 앞뒤의 글만 바꾸세요');
      let after;
      if (md) {
        // 새 글의 Markdown 서식은 서버 MCP가 해석한다 (기준 글은 방금 읽은 평문, --force면 기준 없이)
        await ctx.client.mcp('replace_in_block', { block_id: id, before_text: find, replace_text: repl, replace_markdown: true });
        after = await currentTitle(ctx, id);
      } else {
        after = r.rich;
        const body = { title: after };
        if (!opts.force) body.base_title = before;
        await ctx.client.patch(`/api/blocks/${id}`, body);
      }
      record(ctx, { op: 'set_text', id, before, after, label: `글 바꾸기: ${find.slice(0, 20)} → ${repl.slice(0, 20)}` });
      ctx.out.ok({ id, text: plain(after), previous: plain(before) }, (x) => `바꿨습니다: ${JSON.stringify(x.previous)} → ${JSON.stringify(x.text)}`);
    },
  },
  {
    path: ['move_block'],
    mcp: 'move_block',
    args: [{ name: 'block_id' }],
    options: { 'after-id': { type: 'string' }, 'before-id': { type: 'string' }, 'parent-id': { type: 'string' }, position: { type: 'string' } },
    usage: 'move_block <block_id> (--after-id <block_id> | --before-id <block_id> | --parent-id <block_id|page_id|.> [--position end|start])',
    summary: '블록을 옮긴다. 블록 ID·댓글·서식·하위 블록이 그대로 남는다 (순서를 바꿀 때 지우고 다시 쓰지 않는다). 페이지는 move_page',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block_id, 'block_id');
      const given = ['after-id', 'before-id', 'parent-id'].filter((k) => opts[k] !== undefined);
      if (given.length !== 1) throw usage('--after-id, --before-id, --parent-id 중 하나만 주세요');
      const a = { block_id: id };
      if (opts['after-id'] !== undefined) a.after_id = needId(opts['after-id'], 'after_id');
      if (opts['before-id'] !== undefined) a.before_id = needId(opts['before-id'], 'before_id');
      if (opts['parent-id'] !== undefined) a.parent_id = pageOf(ctx, opts['parent-id']);
      if (opts.position !== undefined) {
        if (!a.parent_id) throw usage('--position은 --parent-id와 함께 씁니다');
        if (!['end', 'start'].includes(opts.position)) throw usage(`--position은 end 또는 start입니다: ${opts.position}`);
        a.position = opts.position;
      }
      const from = await placeOf(ctx, id);
      const r = await ctx.client.mcpJson('move_block', a);
      record(ctx, { op: 'move_block', id, ...from, label: `블록 옮기기: ${id.slice(0, 8)}` });
      ctx.out.ok(r, (x) => `옮겼습니다: [${x.type}] ${x.text ?? ''} (부모 ${x.parent_id})`);
    },
  },
  {
    path: ['set_block_type'],
    mcp: 'set_block_type',
    args: [{ name: 'block_id' }],
    options: { type: { type: 'string' } },
    usage: 'set_block_type <block_id> --type <text|header|sub_header|sub_sub_header|bulleted_list|numbered_list|to_do|toggle|quote|callout|code …>',
    summary: '블록 종류 바꾸기 (글·하위 블록은 그대로). session_undo로 되돌릴 수 있다',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block_id, 'block_id');
      const type = needOpt(opts, 'type');
      if (!/^[a-z_]+$/.test(type)) throw usage(`종류 이름이 아닙니다: ${type}`);
      if (['page', 'collection_view'].includes(type)) throw usage(`${type}로는 바꿀 수 없습니다`, '페이지·데이터베이스는 웹 화면에서 만드세요');
      const d = await readNode(ctx, id);
      const before = d.page.type;
      if (['page', 'collection_view'].includes(before)) throw usage(`${before} 블록의 종류는 바꿀 수 없습니다`);
      if (before === type) {
        ctx.out.ok({ id, type: before, previous: before, changed: false }, () => `이미 ${before}입니다`);
        return;
      }
      await ctx.client.patch(`/api/blocks/${id}`, { type });
      record(ctx, { op: 'set_type', id, before, after: type, label: `종류 바꾸기: ${before} → ${type}` });
      ctx.out.ok({ id, type, previous: before, changed: true }, (x) => `종류: ${x.previous} → ${x.type}`);
    },
  },
  {
    path: ['batch_edit'],
    mcp: 'batch_edit',
    options: { edits: { type: 'string' }, file: { type: 'string' }, 'page-id': { type: 'string' } },
    usage: 'batch_edit (--edits <JSON 배열> | --file <경로|->) [--page-id <page_id|.>]',
    summary: '여러 수정을 한 번에 (최대 50개). 먼저 전부 검증하고 하나라도 틀리면 아무것도 바꾸지 않는다. 항목별 결과를 돌려준다',
    note: 'edits 항목: {op: replace|update_text|insert_markdown|move|set_type|check|delete, …} — MCP batch_edit와 같은 모양. 파일은 배열 또는 {edits:[…]}. session_undo로는 되돌릴 수 없다 (list_page_history·restore_page_history로)',
    run: async (ctx, { opts }) => {
      if ((opts.edits === undefined) === (opts.file === undefined)) throw usage('--edits 또는 --file 중 하나를 주세요');
      let raw;
      try {
        raw = opts.edits !== undefined ? opts.edits : opts.file === '-' ? await readStdin() : fs.readFileSync(opts.file, 'utf8');
      } catch (e) {
        throw usage(`--file을 읽을 수 없습니다: ${opts.file} (${e.code || e.message})`);
      }
      let parsed;
      try { parsed = JSON.parse(raw); } catch (e) { throw usage(`edits가 JSON이 아닙니다: ${e.message}`); }
      const edits = Array.isArray(parsed) ? parsed : parsed?.edits;
      if (!Array.isArray(edits) || !edits.length) throw usage('edits는 비어 있지 않은 배열이어야 합니다');
      const a = { edits };
      if (opts['page-id'] !== undefined) a.page_id = pageOf(ctx, opts['page-id']);
      else if (!Array.isArray(parsed) && parsed?.page_id) a.page_id = parsed.page_id;
      const r = await ctx.client.mcpJson('batch_edit', a);
      ctx.out.ok(r, (x) => `${x.applied}개를 적용했습니다\n${(x.results || []).map((e) => `  #${e.index} ${e.op} ${e.ok ? '✔' : `✖ ${e.error}`}`).join('\n')}`);
    },
  },
  {
    path: ['check_block'],
    mcp: 'check_block',
    args: [{ name: 'block_id' }],
    options: { checked: { type: 'string' } },
    usage: 'check_block <block_id> [--checked true|false]',
    summary: '할 일 블록 체크 (--checked false면 해제)',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block_id, 'block_id');
      const checked = boolOpt(opts.checked, 'checked', true);
      const d = await readNode(ctx, id);
      const before = plain(d.page.properties?.checked) === 'Yes';
      await ctx.client.patch(`/api/blocks/${id}`, { checked });
      record(ctx, { op: 'check', id, before, label: `${checked ? '체크' : '체크 해제'}: ${titleOf(d.page).slice(0, 30)}` });
      ctx.out.ok({ id, checked }, (x) => (x.checked ? '☑ 체크했습니다' : '☐ 체크를 풀었습니다'));
    },
  },
  {
    path: ['add_block'],
    args: [{ name: 'parent_id' }],
    options: { text: { type: 'string' }, type: { type: 'string' }, 'after-id': { type: 'string' }, 'before-id': { type: 'string' } },
    usage: 'add_block <page_id|부모 block_id|.> --text <글> [--type text|to_do|header|bulleted_list|…] [--after-id <block_id> | --before-id <block_id>]',
    summary: '(CLI 전용) 블록 하나 넣기. 여러 줄·서식은 append_markdown·insert_markdown이 편하다',
    run: async (ctx, { args, opts }) => {
      const parent = pageOf(ctx, args.parent_id);
      const text = needOpt(opts, 'text');
      if (opts['after-id'] !== undefined && opts['before-id'] !== undefined) throw usage('--after-id와 --before-id는 함께 쓸 수 없습니다');
      const body = { type: opts.type || 'text', text };
      if (opts['after-id'] !== undefined) body.after_id = needId(opts['after-id'], 'after_id');
      if (opts['before-id'] !== undefined) body.before_id = needId(opts['before-id'], 'before_id');
      const b = await ctx.client.post(`/api/pages/${parent}/blocks`, body);
      record(ctx, { op: 'create', ids: [b.id], label: `블록 넣기: ${text.slice(0, 30)}` });
      ctx.out.ok(summarizeBlock(b), (x) => `넣었습니다: [${x.type}] ${x.text} (${x.id})`);
    },
  },
  {
    path: ['delete_block'],
    mcp: 'delete_block',
    args: [{ name: 'block_id' }],
    usage: 'delete_block <block_id|page_id>',
    summary: '블록·페이지를 휴지통으로 (session_undo·restore_block으로 되살릴 수 있다)',
    note: '잘못 지우지 않도록 현재 페이지 "."는 받지 않습니다. ID를 그대로 주세요',
    run: async (ctx, { args }) => {
      if (args.block_id === '.') throw usage('delete_block은 현재 페이지 "."를 받지 않습니다', '잘못 지우지 않도록 ID를 그대로 주세요 (session_status로 현재 페이지 확인)');
      const id = needId(args.block_id, 'block_id');
      await ctx.client.del(`/api/blocks/${id}`);
      if (ctx.session.data.currentPage === id) ctx.session.data.currentPage = null;
      record(ctx, { op: 'delete', id, label: `휴지통으로: ${id}` });
      ctx.out.ok({ id, deleted: true }, () => '휴지통으로 옮겼습니다');
    },
  },
  {
    path: ['restore_block'],
    mcp: 'restore_block',
    args: [{ name: 'block_id' }],
    usage: 'restore_block <block_id>',
    summary: '휴지통의 블록·페이지를 되살린다 (부모의 맨 끝에). 휴지통의 페이지 ID는 list_trash로',
    run: async (ctx, { args }) => {
      const id = needId(args.block_id, 'block_id');
      const r = await ctx.client.post(`/api/blocks/${id}/restore`, { position: 'end' });
      ctx.out.ok(summarizeBlock(r?.block ?? { id }), () => '되살렸습니다');
    },
  },
];
