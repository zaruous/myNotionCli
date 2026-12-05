// 서버 상태·검색·페이지 명령
import { plain, summarizeBlock, titleOf, toRich } from '../core/richtext.js';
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
    path: ['search'],
    args: [{ name: 'query', optional: true }],
    options: {
      limit: { type: 'string' },
      parent: { type: 'string' },
      kind: { type: 'string' },
      'edited-after': { type: 'string' },
      'edited-before': { type: 'string' },
      offset: { type: 'string' },
    },
    usage: 'search [<검색어>] [--limit 1-100] [--parent <페이지|.>] [--kind page|folder|group|row] [--edited-after <시각>] [--edited-before <시각>] [--offset N]',
    summary: '제목·본문 검색. 조건을 주면 서버가 거른 뒤 나눠 준다 ({hits,total,offset,has_more,next_offset}, MCP search_pages와 같음)',
    note: '시각: YYYY-MM-DD(서버 시간대의 그날 0시), RFC 3339 또는 밀리초. 조건만 주고 검색어를 비우면 조건에 맞는 페이지를 최근 수정 순으로',
    run: async (ctx, { args, opts }) => {
      // 1~100 (예전처럼 100을 넘으면 100으로)
      const limit = Math.min(100, intOpt(opts.limit, 'limit', { min: 1, def: 30 }));
      const q = new URLSearchParams({ q: args.query ?? '', limit: String(limit) });
      if (opts.parent !== undefined) q.set('parent_id', pageOf(ctx, opts.parent));
      if (opts.kind !== undefined) {
        if (!SEARCH_KINDS.includes(opts.kind)) throw usage(`--kind는 ${SEARCH_KINDS.join('|')} 중 하나입니다: ${opts.kind}`);
        q.set('kind', opts.kind);
      }
      if (opts['edited-after'] !== undefined) q.set('edited_after', opts['edited-after']);
      if (opts['edited-before'] !== undefined) q.set('edited_before', opts['edited-before']);
      if (opts.offset !== undefined) q.set('offset', String(intOpt(opts.offset, 'offset', { min: 0 })));
      const filtered = ['parent_id', 'kind', 'edited_after', 'edited_before', 'offset'].some((k) => q.has(k));
      if (!filtered && !args.query) throw usage('검색어나 조건을 주세요', 'search <검색어> 또는 --parent·--kind·--edited-after 등');
      const r = await ctx.client.get(`/api/search?${q}`);
      // 조건이 없으면 서버는 예전처럼 배열을 준다 (기존 JSON 형식 유지)
      const hits = Array.isArray(r) ? r : r?.hits || [];
      const columns = [
        { title: '페이지', get: (x) => x.page_title },
        { title: '내용', get: (x) => x.snippet },
        { title: '페이지 ID', get: (x) => x.page_id },
        { title: '블록 ID', get: (x) => x.block_id ?? '' },
      ];
      ctx.out.ok(r, () => {
        const body = table(hits, columns);
        if (Array.isArray(r)) return body;
        const more = r.has_more ? `  → 다음: --offset ${r.next_offset}` : '';
        const range = hits.length ? `${r.offset + 1}–${r.offset + hits.length}` : `${r.offset}번째 뒤로 없음`;
        return `${body}\n(${range} / 전체 ${r.total})${more}`;
      });
    },
  },
  {
    path: ['page', 'list'],
    summary: '모든 페이지 트리 (사이드바 순서)',
    run: async (ctx) => {
      const items = await ctx.client.get('/api/pages/tree');
      const data = items.map((p) => ({ id: p.id, title: p.title, parent: p.parent_page ?? null, kind: p.kind ?? null, favorite: p.favorite }));
      ctx.out.ok(data, (list) => {
        const depth = new Map();
        return list.map((p) => {
          const d = p.parent ? (depth.get(p.parent) ?? 0) + 1 : 0;
          depth.set(p.id, d);
          const mark = p.kind === 'folder' ? '📁 ' : p.kind === 'group' ? '▤ ' : '';
          return `${'  '.repeat(d)}${mark}${p.title || '(제목 없음)'}  (${p.id})`;
        }).join('\n') || '(페이지 없음)';
      });
    },
  },
  {
    path: ['page', 'show'],
    args: [{ name: 'page', optional: true }],
    options: { blocks: { type: 'boolean' }, heading: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } },
    usage: 'page show [<페이지|.>] [--blocks] [--heading <제목 일부> | --from <블록>] [--to <블록>]',
    summary: '페이지 본문을 Markdown으로 (--blocks면 블록 ID·종류 목록, --heading·--from·--to면 그 구역만)',
    note: '--heading: 그 글이 들어간 첫 제목부터 같은 수준 이하의 다음 제목 앞까지 (MCP read_page와 같음). 없으면 제목 목록을 오류로 알려 준다',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page);
      const part = opts.heading !== undefined || opts.from !== undefined || opts.to !== undefined;
      if (part) {
        if (opts.blocks) throw usage('--blocks와 --heading·--from·--to는 함께 쓸 수 없습니다');
        if (opts.heading !== undefined && (opts.from !== undefined || opts.to !== undefined)) throw usage('--heading과 --from·--to는 함께 쓸 수 없습니다');
        // 구역 읽기는 서버 MCP read_page로 (REST에는 구역을 Markdown으로 주는 경로가 없다)
        const a = { page_id: id };
        if (opts.heading !== undefined) a.heading = opts.heading;
        if (opts.from !== undefined) a.from_block = needId(opts.from, '--from 블록 ID');
        if (opts.to !== undefined) a.to_block = needId(opts.to, '--to 블록 ID');
        // 구역이면 read_page는 {page_id, markdown, blocks, range} JSON 글을 준다 (그대로 찍지 않고 풀어서)
        const text = await ctx.client.mcp('read_page', a);
        let r;
        try { r = JSON.parse(text); } catch { r = null; }
        const data = r && typeof r.markdown === 'string'
          ? { id, markdown: r.markdown, range: r.range ?? null, blocks: Array.isArray(r.blocks) ? r.blocks : [] }
          : { id, markdown: text, range: null, blocks: [] };
        ctx.out.ok(data, (x) => {
          const next = x.range?.next_block ? `\n\n(구역 ${x.range.block_count}/${x.range.total_blocks}블록, 다음 블록 ${x.range.next_block})` : '';
          return `${x.markdown}${next}`;
        });
        return;
      }
      if (opts.blocks) {
        const d = await readNode(ctx, id);
        const data = { id, title: titleOf(d.page), blocks: (d.descendants || []).map(summarizeBlock) };
        ctx.out.ok(data, (x) => `# ${x.title || '(제목 없음)'}  (${x.id})\n${blockLines(d.page, x.blocks)}`);
        return;
      }
      const markdown = await ctx.client.get(`/api/pages/${id}/markdown`);
      ctx.out.ok({ id, markdown }, (x) => x.markdown);
    },
  },
  {
    path: ['page', 'use'],
    args: [{ name: 'page', optional: true }],
    options: { clear: { type: 'boolean' } },
    usage: 'page use <페이지> | page use --clear',
    summary: '현재 페이지로 정한다 (이후 페이지 인자를 생략하거나 "."로)',
    run: async (ctx, { args, opts }) => {
      if (opts.clear) {
        ctx.session.data.currentPage = null;
        ctx.dirty = true;
        ctx.out.ok({ current_page: null }, () => '현재 페이지를 지웠습니다');
        return;
      }
      const id = needId(args.page, '페이지 ID');
      const d = await readNode(ctx, id);
      ctx.session.data.currentPage = id;
      ctx.dirty = true;
      ctx.out.ok({ current_page: id, title: titleOf(d.page) }, (x) => `현재 페이지: ${x.title || '(제목 없음)'} (${x.current_page})`);
    },
  },
  {
    path: ['page', 'create'],
    args: [{ name: 'title' }],
    options: { parent: { type: 'string' }, markdown: { type: 'string' }, file: { type: 'string' }, use: { type: 'boolean' } },
    usage: 'page create <제목> [--parent <페이지>] [--markdown <글> | --file <경로|->] [--use]',
    summary: '새 페이지 (본문 Markdown을 함께 넣을 수 있다)',
    run: async (ctx, { args, opts }) => {
      const parent = opts.parent ? pageOf(ctx, opts.parent) : null;
      const markdown = await readMarkdown(opts);
      const page = await ctx.client.post('/api/pages', { title: args.title, parent_id: parent });
      record(ctx, { op: 'create', ids: [page.id], label: `페이지 만들기: ${args.title}` });
      let count = 0;
      if (markdown) {
        try {
          const r = await ctx.client.post(`/api/pages/${page.id}/markdown`, { markdown });
          count = r?.blocks?.length ?? 0;
        } catch (e) {
          // 페이지는 이미 만들어졌다: 다시 만들지 말고 이 페이지에 이어서 넣도록 ID와 단계를 알려 준다 (#1)
          if (e instanceof CliError) {
            e.details = { ...(e.details || {}), page_id: page.id, stage: 'markdown' };
            e.hint = `페이지(${page.id})는 만들어졌고 본문 저장만 실패했습니다. 다시 만들지 말고 \`mynotions page append ${page.id} --file …\`로 이어서 넣으세요${e.hint ? ` (${e.hint})` : ''}`;
          }
          throw e;
        }
      }
      if (opts.use) {
        ctx.session.data.currentPage = page.id;
      }
      ctx.out.ok({ id: page.id, title: args.title, parent, blocks: count }, (x) => `만들었습니다: ${x.title} (${x.id})${x.blocks ? `, 블록 ${x.blocks}개` : ''}`);
    },
  },
  {
    path: ['page', 'append'],
    args: [{ name: 'page', optional: true }],
    options: { markdown: { type: 'string' }, file: { type: 'string' }, after: { type: 'string' }, before: { type: 'string' } },
    usage: 'page append [<페이지|.>] (--markdown <글> | --file <경로|->) [--after <블록> | --before <블록>]',
    summary: '페이지 끝(또는 블록 뒤·앞)에 Markdown을 블록으로 붙인다',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page);
      if (opts.after !== undefined && opts.before !== undefined) throw usage('--after와 --before는 함께 쓸 수 없습니다');
      const markdown = await readMarkdown(opts);
      if (!markdown) throw usage('넣을 내용이 없습니다', '--markdown <글> 또는 --file <경로|->');
      const body = { markdown };
      if (opts.after) body.after_id = needId(opts.after, '블록 ID');
      if (opts.before) body.before_id = needId(opts.before, '블록 ID');
      const r = await ctx.client.post(`/api/pages/${id}/markdown`, body);
      const ids = (r?.blocks || []).map((b) => b.id);
      record(ctx, { op: 'create', ids, label: `내용 붙이기 (${ids.length}블록)` });
      ctx.out.ok({ page: id, blocks: (r?.blocks || []).map(summarizeBlock) }, (x) => `블록 ${x.blocks.length}개를 붙였습니다`);
    },
  },
  {
    path: ['page', 'rename'],
    args: [{ name: 'page' }, { name: 'title' }],
    options: { force: { type: 'boolean' } },
    usage: 'page rename <페이지|.> <새 제목> [--force]',
    summary: '페이지 제목 바꾸기 (그사이 바뀌었으면 409, --force면 덮어씀)',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page);
      const d = await readNode(ctx, id);
      const before = d.page.properties?.title || [];
      const body = { title: toRich(args.title) };
      if (!opts.force) body.base_title = before;
      await ctx.client.patch(`/api/blocks/${id}`, body);
      record(ctx, { op: 'set_text', id, before, after: body.title, label: `제목 바꾸기: ${plain(before)} → ${args.title}` });
      ctx.out.ok({ id, title: args.title, previous: plain(before) }, (x) => `제목: ${x.previous} → ${x.title}`);
    },
  },
  {
    path: ['page', 'move'],
    args: [{ name: 'page' }],
    options: { parent: { type: 'string' }, root: { type: 'boolean' } },
    usage: 'page move <페이지|.> (--parent <새 상위> | --root)',
    summary: '페이지를 다른 페이지·폴더 아래(또는 최상위)로 옮긴다',
    run: async (ctx, { args, opts }) => {
      const id = pageOf(ctx, args.page);
      if (!opts.parent && !opts.root) throw usage('옮길 곳을 주세요', '--parent <페이지> 또는 --root');
      const d = await readNode(ctx, id);
      const before = d.page.parent_table === 'block' ? d.page.parent_id : null;
      const parent = opts.root ? null : needId(opts.parent, '상위 페이지 ID');
      await ctx.client.post(`/api/pages/${id}/move`, { parent_id: parent });
      record(ctx, { op: 'move', id, before, label: `페이지 옮기기: ${titleOf(d.page)}` });
      ctx.out.ok({ id, parent, previous: before }, (x) => `옮겼습니다 (${x.previous ?? '최상위'} → ${x.parent ?? '최상위'})`);
    },
  },
  {
    path: ['page', 'delete'],
    args: [{ name: 'page' }],
    usage: 'page delete <페이지>',
    summary: '페이지를 휴지통으로 (session undo 또는 웹 화면에서 되살릴 수 있다)',
    note: '잘못 지우지 않도록 현재 페이지 "."는 받지 않습니다. 페이지 ID를 그대로 주세요',
    run: async (ctx, { args }) => {
      if (args.page === '.') throw usage('page delete는 현재 페이지 "."를 받지 않습니다', '잘못 지우지 않도록 페이지 ID를 그대로 주세요 (session status로 현재 페이지 확인)');
      const id = needId(args.page, '페이지 ID');
      await ctx.client.del(`/api/blocks/${id}`);
      if (ctx.session.data.currentPage === id) ctx.session.data.currentPage = null;
      record(ctx, { op: 'delete', id, label: `휴지통으로: ${id}` });
      ctx.out.ok({ id, deleted: true }, () => '휴지통으로 옮겼습니다');
    },
  },
  {
    path: ['page', 'backlinks'],
    args: [{ name: 'page', optional: true }],
    usage: 'page backlinks [<페이지|.>]',
    summary: '이 페이지를 링크·멘션한 페이지',
    run: async (ctx, { args }) => {
      const id = pageOf(ctx, args.page);
      const links = await ctx.client.get(`/api/pages/${id}/backlinks`);
      ctx.out.ok(links, (l) => (Array.isArray(l) && l.length ? l.map((x) => `- ${x.title ?? x.page_title ?? ''} (${x.id ?? x.page_id})`).join('\n') : '(없음)'));
    },
  },
];
