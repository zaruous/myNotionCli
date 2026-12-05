// 서버 상태·검색·페이지 명령. 명령 이름은 서버 MCP 도구 이름, 옵션은 서버(REST) 필드 이름 > MCP 매개변수 이름 (_ → -)
import { summarizeBlock, titleOf } from '../core/richtext.js';
import { CliError, usage } from '../core/errors.js';
import { table } from '../utils/output.js';
import { intOpt, needId, pageOf, readMarkdown, readNode, record } from './common.js';

const SEARCH_KINDS = ['page', 'folder', 'group', 'row'];

/** 블록 목록을 들여쓰기한 줄로 (문서 순서, 부모 기준 깊이) */
export function blockLines(page, blocks) {
  const depth = new Map([[page.id, -1]]);
  return blocks.map((b) => {
    const d = (depth.get(b.parent_id) ?? -1) + 1;
    depth.set(b.id, d);
    const check = b.type === 'to_do' ? (b.checked ? '☑ ' : '☐ ') : '';
    return `${'  '.repeat(d)}[${b.type}] ${check}${b.text}  (${b.id})`;
  }).join('\n');
}

/** 페이지 트리 → 들여쓴 줄 (서버 필드 parent_page 기준) */
function pageLines(list) {
  const depth = new Map();
  return list.map((p) => {
    const d = p.parent_page && depth.has(p.parent_page) ? depth.get(p.parent_page) + 1 : 0;
    depth.set(p.id, d);
    const mark = p.kind === 'folder' ? '📁 ' : p.kind === 'group' ? '▤ ' : '';
    return `${'  '.repeat(d)}${mark}${p.title || '(제목 없음)'}  (${p.id})`;
  }).join('\n') || '(페이지 없음)';
}

const pagedNote = (r, n) => (r && !Array.isArray(r) && 'total' in r
  ? `\n(${n ? `${r.offset + 1}–${r.offset + n}` : `${r.offset}번째 뒤로 없음`} / 전체 ${r.total})${r.has_more ? `  → 다음: --offset ${r.next_offset}` : ''}`
  : '');

/** Markdown을 넣고 되돌리기 기록. after_id·before_id는 서버 필드 이름 그대로 */
async function putMarkdown(ctx, pageId, opts, label) {
  const markdown = await readMarkdown(opts);
  if (!markdown) throw usage('넣을 내용이 없습니다', '--markdown <글> 또는 --file <경로|->');
  const body = { markdown };
  if (opts['after-id'] !== undefined && opts['before-id'] !== undefined) throw usage('--after-id와 --before-id는 함께 쓸 수 없습니다');
  if (opts['after-id'] !== undefined) body.after_id = needId(opts['after-id'], 'after_id');
  if (opts['before-id'] !== undefined) body.before_id = needId(opts['before-id'], 'before_id');
  const r = await ctx.client.post(`/api/pages/${pageId}/markdown`, body);
  const ids = (r?.blocks || []).map((b) => b.id);
  record(ctx, { op: 'create', ids, label: `${label} (${ids.length}블록)` });
  ctx.out.ok({ page_id: pageId, blocks: (r?.blocks || []).map(summarizeBlock) }, (x) => `블록 ${x.blocks.length}개를 넣었습니다`);
}

const MARKDOWN_OPTS = { markdown: { type: 'string' }, file: { type: 'string' } };

export default [
  {
    path: ['info'],
    summary: '서버 상태와 연결 정보 (먼저 실행해 연결·인증을 확인)',
    run: async (ctx) => {
      const s = await ctx.client.get('/getStatus');
      const data = {
        server: ctx.server,
        status: s?.status ?? 'unknown',
        authentication: s?.authentication ?? 'none',
        storage: s?.storage ?? 'sqlite',
        token: Boolean(ctx.token),
        session: ctx.session.file,
        current_page: ctx.session.data.currentPage,
      };
      ctx.out.ok(data, (d) => [
        `서버       ${d.server} (${d.status})`,
        `인증       ${d.authentication}${d.authentication !== 'none' && !d.token ? '  ⚠ 토큰 없음: mynotions login' : ''}`,
        `저장소     ${d.storage}`,
        `현재 페이지 ${d.current_page ?? '(없음)'}`,
        `세션 파일  ${d.session}`,
      ].join('\n'));
    },
  },
  {
    path: ['search_pages'],
    mcp: 'search_pages',
    args: [{ name: 'query', optional: true }],
    options: {
      limit: { type: 'string' },
      'parent-id': { type: 'string' },
      kind: { type: 'string' },
      'edited-after': { type: 'string' },
      'edited-before': { type: 'string' },
      offset: { type: 'string' },
    },
    usage: 'search_pages [<query>] [--limit 1-100] [--parent-id <page_id|.>] [--kind page|folder|group|row] [--edited-after <시각>] [--edited-before <시각>] [--offset N]',
    summary: '제목·본문 검색. 조건을 주면 서버가 거른 뒤 나눠 준다 ({hits,total,offset,has_more,next_offset})',
    note: '시각: YYYY-MM-DD(서버 시간대의 그날 0시), RFC 3339 또는 밀리초. 조건만 주고 검색어를 비우면 조건에 맞는 페이지를 최근 수정 순으로',
    run: async (ctx, { args, opts }) => {
      // 1~100 (100을 넘으면 100으로)
      const limit = Math.min(100, intOpt(opts.limit, 'limit', { min: 1, def: 30 }));
      const q = new URLSearchParams({ q: args.query ?? '', limit: String(limit) });
      if (opts['parent-id'] !== undefined) q.set('parent_id', pageOf(ctx, opts['parent-id']));
      if (opts.kind !== undefined) {
        if (!SEARCH_KINDS.includes(opts.kind)) throw usage(`--kind는 ${SEARCH_KINDS.join('|')} 중 하나입니다: ${opts.kind}`);
        q.set('kind', opts.kind);
      }
      if (opts['edited-after'] !== undefined) q.set('edited_after', opts['edited-after']);
      if (opts['edited-before'] !== undefined) q.set('edited_before', opts['edited-before']);
      if (opts.offset !== undefined) q.set('offset', String(intOpt(opts.offset, 'offset', { min: 0 })));
      const filtered = ['parent_id', 'kind', 'edited_after', 'edited_before', 'offset'].some((k) => q.has(k));
      if (!filtered && !args.query) throw usage('검색어나 조건을 주세요', 'search_pages <query> 또는 --parent-id·--kind·--edited-after 등');
      const r = await ctx.client.get(`/api/search?${q}`);
      // 조건이 없으면 서버는 배열을 준다
      const hits = Array.isArray(r) ? r : r?.hits || [];
      ctx.out.ok(r, () => table(hits, [
        { title: '페이지', get: (x) => x.page_title },
        { title: '내용', get: (x) => x.snippet },
        { title: 'page_id', get: (x) => x.page_id },
        { title: 'block_id', get: (x) => x.block_id ?? '' },
      ]) + pagedNote(r, hits.length));
    },
  },
  {
    path: ['list_pages'],
    mcp: 'list_pages',
    options: { 'parent-id': { type: 'string' }, limit: { type: 'string' }, offset: { type: 'string' } },
    usage: 'list_pages [--parent-id <page_id|.>] [--limit N] [--offset N]',
    summary: '페이지 트리 (사이드바 순서, 데이터베이스 행 제외). --parent-id면 그 아래만, --offset이면 {pages,total,offset,has_more,next_offset}',
    run: async (ctx, { opts }) => {
      const a = {};
      if (opts['parent-id'] !== undefined) a.parent_id = pageOf(ctx, opts['parent-id']);
      if (opts.limit !== undefined) a.limit = intOpt(opts.limit, 'limit', { min: 1 });
      if (opts.offset !== undefined) a.offset = intOpt(opts.offset, 'offset', { min: 0 });
      // 조건이 없으면 REST 트리 (MCP list_pages와 같은 항목), 있으면 MCP list_pages (서버가 거르고 나눈다)
      const r = Object.keys(a).length ? await ctx.client.mcpJson('list_pages', a) : await ctx.client.get('/api/pages/tree');
      const list = Array.isArray(r) ? r : r?.pages || [];
      ctx.out.ok(r, () => pageLines(list) + pagedNote(r, list.length));
    },
  },
  {
    path: ['read_page'],
    mcp: 'read_page',
    args: [{ name: 'page_id', optional: true }],
    options: { heading: { type: 'string' }, 'from-block': { type: 'string' }, 'to-block': { type: 'string' } },
    usage: 'read_page [<page_id|.>] [--heading <제목 일부> | --from-block <block_id>] [--to-block <block_id>]',
    summary: '페이지 본문을 Markdown으로. --heading·--from-block·--to-block이면 그 구역만 ({page_id, markdown, blocks, range})',
    note: '--heading: 그 글이 들어간 첫 제목부터 같은 수준 이하의 다음 제목 앞까지. 없으면 제목 목록을 오류로 알려 준다. 블록 ID·종류 목록은 list_blocks',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page_id);
      const a = { page_id: id };
      if (opts.heading !== undefined) a.heading = opts.heading;
      if (opts['from-block'] !== undefined) a.from_block = needId(opts['from-block'], 'from_block');
      if (opts['to-block'] !== undefined) a.to_block = needId(opts['to-block'], 'to_block');
      if (a.heading !== undefined && (a.from_block || a.to_block)) throw usage('--heading과 --from-block·--to-block은 함께 쓸 수 없습니다');
      if (Object.keys(a).length === 1) {
        const markdown = await ctx.client.get(`/api/pages/${id}/markdown`);
        ctx.out.ok({ page_id: id, markdown }, (x) => x.markdown);
        return;
      }
      // 구역 읽기는 MCP read_page로 (REST에는 구역을 Markdown으로 주는 경로가 없다). {page_id, markdown, blocks, range} 그대로
      const r = await ctx.client.mcpJson('read_page', a);
      const data = r && typeof r === 'object' ? r : { page_id: id, markdown: String(r ?? '') };
      ctx.out.ok(data, (x) => `${x.markdown}${x.range?.next_block ? `\n\n(구역 ${x.range.block_count}/${x.range.total_blocks}블록, 다음 블록 ${x.range.next_block})` : ''}`);
    },
  },
  {
    path: ['use_page'],
    args: [{ name: 'page_id', optional: true }],
    options: { clear: { type: 'boolean' } },
    usage: 'use_page <page_id> | use_page --clear',
    summary: '(CLI 전용) 현재 페이지로 정한다. 이후 page_id 인자를 생략하거나 "."로',
    run: async (ctx, { args, opts }) => {
      if (opts.clear) {
        ctx.session.data.currentPage = null;
        ctx.dirty = true;
        ctx.out.ok({ current_page: null }, () => '현재 페이지를 지웠습니다');
        return;
      }
      const id = needId(args.page_id, 'page_id');
      const d = await readNode(ctx, id);
      ctx.session.data.currentPage = id;
      ctx.dirty = true;
      ctx.out.ok({ current_page: id, title: titleOf(d.page) }, (x) => `현재 페이지: ${x.title || '(제목 없음)'} (${x.current_page})`);
    },
  },
  {
    path: ['create_page'],
    mcp: 'create_page',
    args: [{ name: 'title' }],
    options: { 'parent-id': { type: 'string' }, ...MARKDOWN_OPTS, use: { type: 'boolean' } },
    usage: 'create_page <title> [--parent-id <page_id|.>] [--markdown <글> | --file <경로|->] [--use]',
    summary: '새 페이지. --markdown·--file로 본문을 함께 넣고(CLI 추가 기능), --use면 현재 페이지로',
    run: async (ctx, { args, opts }) => {
      const parent = opts['parent-id'] !== undefined ? pageOf(ctx, opts['parent-id']) : null;
      const markdown = await readMarkdown(opts);
      const page = await ctx.client.post('/api/pages', { title: args.title, parent_id: parent });
      record(ctx, { op: 'create', ids: [page.id], label: `페이지 만들기: ${args.title}` });
      let count = 0;
      if (markdown) {
        try {
          const r = await ctx.client.post(`/api/pages/${page.id}/markdown`, { markdown });
          count = r?.blocks?.length ?? 0;
        } catch (e) {
          // 페이지는 이미 만들어졌다: 다시 만들지 말고 이 페이지에 이어서 넣도록 ID와 단계를 알려 준다
          if (e instanceof CliError) {
            e.details = { ...(e.details || {}), page_id: page.id, stage: 'markdown' };
            e.hint = `페이지(${page.id})는 만들어졌고 본문 저장만 실패했습니다. 다시 만들지 말고 \`mynotions append_markdown ${page.id} --file …\`로 이어서 넣으세요${e.hint ? ` (${e.hint})` : ''}`;
          }
          throw e;
        }
      }
      if (opts.use) ctx.session.data.currentPage = page.id;
      ctx.out.ok({ id: page.id, title: args.title, parent_id: parent, blocks: count }, (x) => `만들었습니다: ${x.title} (${x.id})${x.blocks ? `, 블록 ${x.blocks}개` : ''}`);
    },
  },
  {
    path: ['append_markdown'],
    mcp: 'append_markdown',
    args: [{ name: 'page_id', optional: true }],
    options: MARKDOWN_OPTS,
    usage: 'append_markdown [<page_id|.>] (--markdown <글> | --file <경로|->)',
    summary: '페이지 끝에 Markdown을 블록으로 붙인다',
    run: async (ctx, { args, opts }) => putMarkdown(ctx, pageOf(ctx, args.page_id), opts, '내용 붙이기'),
  },
  {
    path: ['insert_markdown'],
    mcp: 'insert_markdown',
    args: [{ name: 'page_id', optional: true }],
    options: { ...MARKDOWN_OPTS, 'after-id': { type: 'string' }, 'before-id': { type: 'string' } },
    usage: 'insert_markdown [<page_id|.>] (--markdown <글> | --file <경로|->) [--after-id <block_id> | --before-id <block_id>]',
    summary: '블록 바로 뒤(--after-id)나 앞(--before-id)에 Markdown을 블록으로 넣는다 (둘 다 없으면 맨 끝)',
    run: async (ctx, { args, opts }) => putMarkdown(ctx, pageOf(ctx, args.page_id), opts, '내용 넣기'),
  },
  {
    path: ['move_page'],
    mcp: 'move_page',
    args: [{ name: 'page_id' }],
    options: { 'parent-id': { type: 'string' }, root: { type: 'boolean' } },
    usage: 'move_page <page_id|.> (--parent-id <page_id> | --root)',
    summary: '페이지를 다른 페이지·폴더 아래(또는 최상위)로 옮긴다',
    note: 'MCP는 parent_id가 없으면 최상위로 옮기지만, CLI는 실수를 막으려고 --root를 따로 받는다',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page_id);
      if (opts['parent-id'] === undefined && !opts.root) throw usage('옮길 곳을 주세요', '--parent-id <page_id> 또는 --root');
      if (opts['parent-id'] !== undefined && opts.root) throw usage('--parent-id와 --root는 함께 쓸 수 없습니다');
      const d = await readNode(ctx, id);
      const before = d.page.parent_table === 'block' ? d.page.parent_id : null;
      const parent = opts.root ? null : needId(opts['parent-id'], 'parent_id');
      await ctx.client.post(`/api/pages/${id}/move`, { parent_id: parent });
      record(ctx, { op: 'move', id, before, label: `페이지 옮기기: ${titleOf(d.page)}` });
      ctx.out.ok({ id, parent_id: parent, previous_parent_id: before }, (x) => `옮겼습니다 (${x.previous_parent_id ?? '최상위'} → ${x.parent_id ?? '최상위'})`);
    },
  },
  {
    path: ['get_backlinks'],
    mcp: 'get_backlinks',
    args: [{ name: 'page_id', optional: true }],
    usage: 'get_backlinks [<page_id|.>]',
    summary: '이 페이지를 링크·멘션한 페이지',
    run: async (ctx, { args }) => {
      const id = pageOf(ctx, args.page_id);
      const links = await ctx.client.get(`/api/pages/${id}/backlinks`);
      ctx.out.ok(links, (l) => (Array.isArray(l) && l.length ? l.map((x) => `- ${x.title ?? x.page_title ?? ''} (${x.id ?? x.page_id})`).join('\n') : '(없음)'));
    },
  },
];
