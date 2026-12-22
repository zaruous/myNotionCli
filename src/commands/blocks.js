// 블록 명령: 목록·읽기·글 바꾸기(덮어쓰기 방지)·부분 바꾸기·옮기기·종류·일괄 수정·체크·추가·삭제·되살리기
// 명령 이름은 서버 MCP 도구 이름, 옵션은 서버(REST) 필드 이름 > MCP 매개변수 이름 (_ → -). MCP의 boolean은 값으로 (--new-value false)
import fs from 'node:fs';
import { conflict, EXIT, usage } from '../core/errors.js';
import { isUuid, plain, replaceInRich, summarizeBlock, titleOf, toRich } from '../core/richtext.js';
import { blockLines } from './pages.js';
import { boolOpt, checkOld, intOpt, missingOld, needId, needNew, needOpt, oldNew, pageOf, patchBlock, readNode, readStdin, record } from './common.js';

const FORMATS = ['text', 'markdown'];

function formatOpt(value) {
  if (value === undefined) return undefined;
  if (!FORMATS.includes(value)) throw usage(`--format은 ${FORMATS.join('|')} 중 하나입니다: ${value}`);
  return value;
}

/** 종류를 서로 바꿀 수 있는 글 블록 (서버 MCP의 TEXT_TYPES) */
const TEXT_TYPES = ['text', 'header', 'sub_header', 'sub_sub_header', 'header_4', 'toggle', 'to_do', 'bulleted_list', 'numbered_list', 'callout', 'quote', 'code'];
/** 글(properties.title)이 화면에 나오지 않는 블록: 설명·이름·주소나 하위 블록만 보인다. 북마크는 제목 글이 있어 여기 없다 */
const NO_TEXT = new Set(['image', 'file', 'video', 'audio', 'pdf', 'embed', 'divider', 'table', 'table_cell', 'column_list', 'column', 'tabs', 'table_of_contents',
  'breadcrumb', 'alias', 'transclusion_container', 'transclusion_reference', 'front_matter']);
const normalizeType = (t) => (t === 'header4' ? 'header_4' : t);

/** 이전 값과 비교하는 블록 글: properties.title의 평문 (표 행은 칸을 이은 글). list_blocks가 대신 보여 주는 이미지 설명·북마크 주소는 들어가지 않는다 */
const textOf = (b) => (b.type === 'table_row' ? summarizeBlock(b).text : titleOf(b));
const noText = (type) => `글이 없는 블록이라 고칠 수 없습니다: ${type}`;

/** now가 before의 find 한 곳만 repl(인라인 Markdown)로 바꾼 글인지. Markdown은 기호를 빼기만 하므로 새 부분은 repl의 글자를 차례로 골라낸 것이어야 한다 */
export function onlyReplaced(before, find, repl, now) {
  const at = before.indexOf(find);
  const head = before.slice(0, at);
  const tail = before.slice(at + find.length);
  if (typeof now !== 'string' || now.length < head.length + tail.length || !now.startsWith(head) || !now.endsWith(tail)) return false;
  let i = 0;
  for (const ch of now.slice(head.length, now.length - tail.length)) {
    i = repl.indexOf(ch, i) + ch.length;
    if (i < ch.length) return false;
  }
  return true;
}

/** batch_edit의 고치는 항목: 예전 이름(v0.1.92까지의 서버가 읽는 이름)과 값의 종류 */
const EDIT_OPS = {
  replace: { old: 'before_text', new: 'replace_text', type: 'string' },
  update_text: { old: 'expect', new: 'text', type: 'string' },
  set_type: { new: 'type', type: 'string' },
  check: { new: 'checked', type: 'boolean' },
};

/**
 * 일괄 수정을 보내기 전에 확인한다: 고치는 항목에 이전 값이 없으면 거절하고, v0.1.92까지의 서버가 비교하지 않는
 * 종류·체크는 여기서 지금 값과 비교한다 (글은 모든 서버가 비교). 새 이름과 예전 이름을 함께 담은 항목을 돌려준다
 */
async function prepareEdits(ctx, edits) {
  const problems = [];
  const fail = (index, error, exit, current) => problems.push({ exit, item: { index, op: edits[index]?.op, ok: false, error, ...(current === undefined ? {} : { current }) } });
  const out = edits.map((e, i) => {
    const spec = Object.hasOwn(EDIT_OPS, e?.op ?? '') ? EDIT_OPS[e.op] : null;
    if (!spec) return e;
    const pick = (name, legacy) => {
      const [v, w] = [e[name] ?? undefined, legacy ? e[legacy] ?? undefined : undefined];
      if (v !== undefined && w !== undefined && v !== w) fail(i, `${name}와 ${legacy}의 값이 다릅니다`, EXIT.USAGE);
      const value = v ?? w;
      if (value !== undefined && typeof value !== spec.type) fail(i, `${name}: ${spec.type === 'boolean' ? 'true 또는 false' : '글'}이어야 합니다`, EXIT.USAGE);
      return value;
    };
    const [oldValue, newValue] = [pick('oldValue', spec.old), pick('newValue', spec.new)];
    if (newValue === undefined) fail(i, 'newValue(새 값)가 필요합니다', EXIT.USAGE);
    if (e.op === 'set_type') return { ...e, oldValue: normalizeType(oldValue), newValue: normalizeType(newValue), type: normalizeType(newValue) };
    return { ...e, oldValue, newValue, ...(spec.old ? { [spec.old]: oldValue } : {}), [spec.new]: newValue };
  });
  const missing = out.map((e, i) => i).filter((i) => EDIT_OPS[edits[i]?.op] && out[i].oldValue === undefined);
  const compare = out.map((e, i) => i).filter((i) => ['set_type', 'check', 'update_text'].includes(edits[i]?.op));
  const ids = [...new Set([...missing, ...compare].map((i) => out[i].block_id).filter(isUuid))];
  const blocks = new Map();
  if (ids.length) {
    const r = await ctx.client.get(`/api/blocks?ids=${ids.join(',')}`);
    for (const b of r?.blocks || []) blocks.set(b.id, { ...summarizeBlock(b), text: textOf(b) });
  }
  // 앞 항목이 바꾼 종류·체크를 뒤 항목이 본다 (서버의 검증과 같은 차례)
  out.forEach((e, i) => {
    const op = edits[i]?.op;
    const b = blocks.get(String(e?.block_id).toLowerCase());
    if (!Object.hasOwn(EDIT_OPS, op ?? '')) return;
    if (b && op === 'check' && b.type !== 'to_do') {
      fail(i, `할 일 블록이 아닙니다: ${b.type}`, EXIT.USAGE);
      return;
    }
    if (b && op === 'update_text' && NO_TEXT.has(b.type)) {
      fail(i, noText(b.type), EXIT.USAGE);
      return;
    }
    const current = b && (op === 'set_type' ? b.type : op === 'check' ? Boolean(b.checked) : b.text);
    if (e.oldValue === undefined) fail(i, 'oldValue(바꾸기 전 지금 값)가 필요합니다', EXIT.USAGE, current);
    else if (b && ['set_type', 'check'].includes(op) && e.oldValue !== current) fail(i, 'oldValue가 지금 값과 다릅니다', EXIT.CONFLICT, current);
    if (b && op === 'set_type') b.type = e.newValue;
    if (b && op === 'check') b.checked = e.newValue;
  });
  if (problems.length) {
    const results = problems.map((p) => p.item).sort((a, b) => a.index - b.index);
    const hint = '항목마다 지금 값(error.results[].current)을 확인하고 oldValue(지금 값)·newValue(새 값)로 다시 보내세요';
    const message = `보내지 않았습니다 (아무것도 바뀌지 않음): ${results.map((r) => `#${r.index} ${r.op}: ${r.error}`).join(', ')}`;
    if (problems.some((p) => p.exit === EXIT.USAGE)) throw usage(message, hint, { results });
    throw conflict(message, { results }, hint);
  }
  return out;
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
    options: { ...oldNew({ expect: 'old-value', text: 'new-value' }), markdown: { type: 'string' } },
    usage: 'update_block_text <block_id|page_id> --old-value <지금 글 전체> --new-value <새 글> [--markdown true]',
    summary: '블록 글(페이지면 제목) 전체 바꾸기. 지금 글이 --old-value와 같을 때만 바꾼다. 일부만 고칠 때는 replace_in_block',
    note: '--old-value는 읽은 지금 글 전체(list_blocks·get_blocks의 text, 빈 블록이면 ""). 서식을 뺀 블록 글과 비교하고, 글이 없는 블록(이미지·파일·구분선 등)은 거절한다. 북마크는 제목 글이고, 제목이 없어 list_blocks의 text에 주소가 나오면 이전 값은 ""다. --markdown true면 --new-value를 인라인 Markdown(**굵게**, [링크](주소) 등)으로. 아니면 평문이라 기존 서식이 지워진다. 예전 이름 --expect(이전 값)·--text(새 값)도 받는다',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block_id, 'block_id');
      const text = needNew(opts);
      const old = opts['old-value'];
      const md = boolOpt(opts.markdown, 'markdown', false);
      const d = await readNode(ctx, id);
      if (d.page.type === 'table_row') throw usage('표 행은 replace_in_block으로 칸 글을 고칩니다');
      if (NO_TEXT.has(d.page.type)) throw usage(noText(d.page.type), '이미지·파일의 설명과 주소는 웹 화면에서 고치세요', { latest: summarizeBlock(d.page) });
      const before = d.page.properties?.title || [];
      checkOld(old, plain(before), { latest: summarizeBlock(d.page) });
      let after = toRich(text);
      let undoable = true;
      if (md) {
        // 인라인 Markdown 해석은 서버 MCP로. 새 이름(oldValue·newValue)과 v0.1.92까지의 이름(expect·text)을 함께 보낸다
        const r = await ctx.client.mcpJson('update_block_text', { block_id: id, oldValue: old, newValue: text, expect: old, text, markdown: true });
        // 다시 읽지 않고 응답의 글을 쓴다: 그사이 사용자가 고친 글이 되돌리기 기준이 되지 않게
        undoable = typeof r?.text === 'string';
        after = toRich(undoable ? r.text : text);
      } else {
        await patchBlock(ctx, id, { title: after, base_title: toRich(old) }, textOf);
      }
      if (undoable) record(ctx, { op: 'set_text', id, before, after, label: `글 바꾸기: ${old.slice(0, 30)}` });
      ctx.out.ok({ id, text: plain(after), previous: old }, (x) => `바꿨습니다: ${JSON.stringify(x.previous)} → ${JSON.stringify(x.text)}`);
    },
  },
  {
    path: ['replace_in_block'],
    mcp: 'replace_in_block',
    args: [{ name: 'block_id' }],
    options: { ...oldNew({ 'before-text': 'old-value', 'replace-text': 'new-value' }), 'replace-markdown': { type: 'string' } },
    usage: 'replace_in_block <block_id> --old-value <바꿀 부분의 지금 글> --new-value <새 글> [--replace-markdown true]',
    summary: '블록 글의 한 곳만 바꾼다. 다른 글자의 서식(굵게·링크·코드)은 그대로. 그사이 바뀌었으면 409',
    note: '--old-value는 블록 안에 정확히 한 번 있어야 합니다 (표 행이면 모든 칸을 통틀어 한 번. 여러 곳이면 앞뒤 글을 더 넣어 좁히세요). 멘션(‣)에 걸치면 바꾸지 않습니다. 지우려면 --new-value "". --replace-markdown true면 --new-value를 인라인 Markdown으로 (아니면 바꾸는 자리의 서식을 이어받음). 예전 이름 --before-text(이전 값)·--replace-text(새 값)도 받는다',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block_id, 'block_id');
      const repl = needNew(opts);
      const find = opts['old-value'];
      const md = boolOpt(opts['replace-markdown'], 'replace-markdown', false);
      const { page: block } = await readNode(ctx, id);
      const now = summarizeBlock(block);
      if (NO_TEXT.has(block.type)) throw usage(noText(block.type), '이미지·파일의 설명과 주소는 웹 화면에서 고치세요', { latest: now });
      const details = { current: textOf(block), latest: now };
      if (find === undefined) throw missingOld(details, '지금 글(error.current)에서 바꿀 부분을');
      if (!find) throw usage('--old-value가 비어 있습니다', '바꿀 부분의 지금 글을 주세요', details);
      // 표 행은 칸마다, 그 밖은 블록 글에서 찾는다
      const keys = now.cells ? Object.keys(now.cells) : ['title'];
      const found = keys.map((key) => ({ key, before: block.properties?.[key] || [] })).map((x) => ({ ...x, ...replaceInRich(x.before, find, repl) }));
      const count = found.reduce((n, x) => n + x.count, 0);
      if (count === 0) throw conflict(`블록에 이전 값 ${JSON.stringify(find)}가 없어 바꾸지 않았습니다`, details);
      if (count > 1) throw usage(`${JSON.stringify(find)}가 ${count}곳에 있습니다`, '앞뒤 글을 더 넣어 한 곳으로 좁히세요', details);
      const { key, before, rich, mention } = found.find((x) => x.count === 1);
      if (mention) throw usage('멘션(‣)에 걸쳐 바꿀 수 없습니다', '멘션 앞뒤의 글만 바꾸세요');
      let after = rich;
      let undoable = true;
      if (md) {
        // 새 글의 Markdown 서식은 서버 MCP가 해석한다. 새 이름과 v0.1.92까지의 이름(before_text·replace_text)을 함께 보낸다
        const r = await ctx.client.mcpJson('replace_in_block', { block_id: id, oldValue: find, newValue: repl, before_text: find, replace_text: repl, replace_markdown: true });
        const text = r?.cells ? r.cells[key] : r?.text;
        after = toRich(text);
        // 서버는 바꿀 부분만 비교한다. 그사이 블록의 다른 곳이 바뀌었으면 되돌릴 때 그 편집을 덮으므로 기록하지 않는다
        undoable = onlyReplaced(plain(before), find, repl, text);
      } else if (key === 'title') {
        await patchBlock(ctx, id, { title: after, base_title: before }, textOf);
      } else {
        await patchBlock(ctx, id, { properties: { [key]: after }, base_properties: { [key]: before } }, textOf);
      }
      const label = `글 바꾸기: ${find.slice(0, 20)} → ${repl.slice(0, 20)}`;
      if (undoable) record(ctx, key === 'title' ? { op: 'set_text', id, before, after, label } : { op: 'props', id, before: { [key]: before }, after: { [key]: after }, label });
      ctx.out.ok({ id, text: plain(after), previous: plain(before), ...(undoable ? {} : { undoable }) }, (x) => `바꿨습니다: ${JSON.stringify(x.previous)} → ${JSON.stringify(x.text)}`);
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
    options: oldNew({ type: 'new-value' }),
    usage: 'set_block_type <block_id> --old-value <지금 종류> --new-value <text|header|sub_header|sub_sub_header|bulleted_list|numbered_list|to_do|toggle|quote|callout|code …>',
    summary: '블록 종류 바꾸기 (글·하위 블록은 그대로). 지금 종류가 --old-value와 같을 때만. session_undo로 되돌릴 수 있다',
    note: '지금 종류는 list_blocks·get_blocks의 type. 글 블록끼리만 바꾼다 (표·페이지·이미지 같은 구조 블록은 거절). 예전 이름 --type(새 값)도 받는다',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block_id, 'block_id');
      const type = normalizeType(needNew(opts));
      if (!TEXT_TYPES.includes(type)) throw usage(`바꿀 수 있는 종류가 아닙니다: ${type}`, `글 블록끼리만 바꿉니다: ${TEXT_TYPES.join(', ')}`);
      const d = await readNode(ctx, id);
      const before = d.page.type;
      if (!TEXT_TYPES.includes(before)) throw usage(`${before} 블록의 종류는 바꿀 수 없습니다`, `글 블록끼리만 바꿉니다: ${TEXT_TYPES.join(', ')}`, { latest: summarizeBlock(d.page) });
      checkOld(normalizeType(opts['old-value']), before, { latest: summarizeBlock(d.page) });
      if (before === type) {
        ctx.out.ok({ id, type: before, previous: before, changed: false }, () => `이미 ${before}입니다`);
        return;
      }
      // base_type은 새 서버만 비교한다 (v0.1.92까지는 무시하므로 위에서 먼저 비교)
      await patchBlock(ctx, id, { type, base_type: before }, (b) => b.type);
      record(ctx, { op: 'set_type', id, before, after: type, label: `종류 바꾸기: ${before} → ${type}` });
      ctx.out.ok({ id, type, previous: before, changed: true }, (x) => `종류: ${x.previous} → ${x.type}`);
    },
  },
  {
    path: ['batch_edit'],
    mcp: 'batch_edit',
    options: { edits: { type: 'string' }, file: { type: 'string' }, 'page-id': { type: 'string' } },
    usage: 'batch_edit (--edits <JSON 배열> | --file <경로|->) [--page-id <page_id|.>]',
    summary: '여러 수정을 한 번에 (최대 50개). 먼저 전부 검증하고 하나라도 틀리면 아무것도 바꾸지 않는다. 고치는 항목은 oldValue·newValue가 필수. 항목별 결과를 돌려준다',
    note: 'edits 항목 (MCP batch_edit와 같은 모양): 고치기 {op: replace|update_text|set_type|check, block_id, oldValue, newValue}, 그 밖 {op: insert_markdown|move|delete, …}. oldValue는 replace면 바꿀 부분, update_text면 글 전체, set_type이면 종류, check면 true/false. 예: [{"op":"replace","block_id":"…","oldValue":"지금 글","newValue":"새 글"},{"op":"check","block_id":"…","oldValue":false,"newValue":true}]. 파일은 배열 또는 {edits:[…]}. 예전 이름(before_text·replace_text, expect·text, type, checked)도 받지만 이전 값이 없으면 보내지 않는다. session_undo로는 되돌릴 수 없다 (list_page_history·restore_page_history로)',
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
      if (edits.length > 50) throw usage(`edits는 한 번에 최대 50개입니다: ${edits.length}개`);
      const a = { edits: await prepareEdits(ctx, edits) };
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
    options: oldNew({ checked: 'new-value' }),
    usage: 'check_block <block_id> --old-value <true|false> --new-value <true|false>',
    summary: '할 일 블록 체크(--new-value true)·해제(false). 지금 상태가 --old-value와 같을 때만',
    note: '지금 상태는 list_blocks·get_blocks의 checked. 할 일(to_do) 블록만 됩니다. 예전 이름 --checked(새 값)도 받는다',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.block_id, 'block_id');
      const checked = boolOpt(needNew(opts), 'new-value');
      const old = boolOpt(opts['old-value'], 'old-value');
      const d = await readNode(ctx, id);
      const latest = summarizeBlock(d.page);
      if (latest.type !== 'to_do') throw usage(`할 일 블록이 아닙니다: ${latest.type}`, undefined, { latest });
      checkOld(old, latest.checked, { latest });
      // base_checked·base_type은 새 서버만 비교한다 (v0.1.92까지는 무시하므로 위에서 먼저 비교)
      await patchBlock(ctx, id, { checked, base_checked: old, base_type: 'to_do' }, (b) => plain(b.properties?.checked) === 'Yes');
      record(ctx, { op: 'check', id, before: old, after: checked, label: `${checked ? '체크' : '체크 해제'}: ${titleOf(d.page).slice(0, 30)}` });
      ctx.out.ok({ id, checked, previous: old }, (x) => (x.checked ? '☑ 체크했습니다' : '☐ 체크를 풀었습니다'));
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
