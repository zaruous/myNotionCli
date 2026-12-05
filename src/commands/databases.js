// 데이터베이스 명령: 목록·내용·행 추가·값 바꾸기 (속성은 이름으로, 선택지는 이름으로 준다)
import { usage } from '../core/errors.js';
import { plain, titleOf, toRich } from '../core/richtext.js';
import { table } from '../utils/output.js';
import { needId, pairs, readNode, record } from './common.js';

const schemaOf = (db) => db?.format?.collection_schema || {};

/** 속성 이름(또는 ID) → [속성 ID, 정의] */
function findProp(schema, name) {
  if (schema[name]) return [name, schema[name]];
  const hit = Object.entries(schema).find(([, p]) => p.name === name);
  if (!hit) throw usage(`속성을 찾을 수 없습니다: ${name}`, `있는 속성: ${Object.values(schema).map((p) => p.name).join(', ')}`);
  return hit;
}

/** 사람이 쓴 값 → 저장 모양 ([["값"]] 또는 null) */
export function encodeValue(prop, value) {
  const v = String(value);
  if (v === '') return null;
  switch (prop.type) {
    case 'checkbox':
      return /^(1|true|yes|y|on|예|체크)$/i.test(v) ? [['Yes']] : null;
    case 'select':
    case 'status': {
      const opt = (prop.options || []).find((o) => o.id === v || o.value === v || o.name === v);
      if (!opt) throw usage(`'${prop.name}'의 선택지가 아닙니다: ${v}`, `선택지: ${(prop.options || []).map((o) => o.value ?? o.name).join(', ')}`);
      return [[opt.id]];
    }
    case 'multi_select':
      return [[v.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
        const opt = (prop.options || []).find((o) => o.id === s || o.value === s || o.name === s);
        if (!opt) throw usage(`'${prop.name}'의 선택지가 아닙니다: ${s}`);
        return opt.id;
      }).join(',')]];
    case 'rollup':
    case 'formula':
      throw usage(`'${prop.name}'(${prop.type})는 계산 값이라 쓸 수 없습니다`);
    default:
      return [[v]];
  }
}

/** 저장 모양 → 사람이 읽는 값 (선택지 ID는 이름으로) */
export function decodeValue(prop, raw) {
  const v = plain(raw);
  if (!prop) return v;
  if (prop.type === 'checkbox') return v === 'Yes' ? '☑' : '';
  if (['select', 'status', 'multi_select'].includes(prop.type)) {
    return v.split(',').filter(Boolean).map((id) => {
      const o = (prop.options || []).find((x) => x.id === id);
      return o ? (o.value ?? o.name ?? id) : id;
    }).join(', ');
  }
  return v;
}

/** --values(JSON 객체, MCP values와 같은 모양: 속성 이름·ID → 값, null이면 비움)와 --set 이름=값 → 저장 모양 */
function propsFrom(schema, list, valuesJson) {
  const entries = pairs(list);
  if (valuesJson !== undefined) {
    let v;
    try { v = JSON.parse(valuesJson); } catch (e) { throw usage(`--values가 JSON이 아닙니다: ${e.message}`); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw usage('--values는 {"속성": 값} 모양의 JSON 객체입니다');
    for (const [k, val] of Object.entries(v)) entries.push([k, val === null ? '' : Array.isArray(val) ? val.join(',') : String(val)]);
  }
  const out = {};
  for (const [name, value] of entries) {
    const [id, prop] = findProp(schema, name);
    if (id === 'title' || prop.type === 'title') throw usage('제목은 --title로 줍니다');
    out[id] = encodeValue(prop, value);
  }
  return out;
}

export default [
  {
    path: ['list_databases'],
    mcp: 'list_databases',
    summary: '데이터베이스 목록',
    run: async (ctx) => {
      const list = await ctx.client.get('/api/databases');
      ctx.out.ok(list, (l) => table(l, [
        { title: '데이터베이스', get: (d) => d.title || '(제목 없음)' },
        { title: '들어 있는 페이지', get: (d) => d.page_title ?? '' },
        { title: 'ID', get: (d) => d.id },
      ]));
    },
  },
  {
    path: ['read_database'],
    mcp: 'read_database',
    args: [{ name: 'database_id' }],
    usage: 'read_database <database_id>',
    summary: '속성(열)과 행. 값은 사람이 읽는 형태로 (선택지는 이름)',
    run: async (ctx, { args }) => {
      const id = needId(args.database_id, 'database_id');
      const { database, rows } = await ctx.client.get(`/api/databases/${id}`);
      const schema = schemaOf(database);
      const columns = Object.entries(schema).map(([key, p]) => ({ id: key, name: p.name, type: p.type }));
      const data = {
        id,
        title: titleOf(database),
        columns,
        rows: (rows || []).filter((r) => r.alive !== false).map((r) => {
          const values = {};
          for (const c of columns) values[c.name] = c.id === 'title' ? titleOf(r) : decodeValue(schema[c.id], r.properties?.[c.id]);
          return { id: r.id, values };
        }),
      };
      ctx.out.ok(data, (x) => `# ${x.title || '(제목 없음)'}  (${x.id})\n${table(x.rows, [
        ...x.columns.map((c) => ({ title: c.name, get: (r) => r.values[c.name] })),
        { title: '행 ID', get: (r) => r.id },
      ])}`);
    },
  },
  {
    path: ['add_database_row'],
    mcp: 'add_database_row',
    args: [{ name: 'database_id' }],
    options: { title: { type: 'string' }, values: { type: 'string' }, set: { type: 'string', multiple: true } },
    usage: 'add_database_row <database_id> --title <제목> [--values <JSON 객체>] [--set <속성>=<값> …]',
    summary: '행 추가 (선택지는 이름으로, 체크박스는 true/false). --values는 MCP values와 같은 JSON, --set은 CLI용 한 줄 쓰기',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.database_id, 'database_id');
      if (!opts.title) throw usage('--title이 필요합니다');
      const { database } = await ctx.client.get(`/api/databases/${id}`);
      const properties = propsFrom(schemaOf(database), opts.set, opts.values);
      const row = await ctx.client.post(`/api/pages/${id}/blocks`, { type: 'page', title: toRich(opts.title), properties });
      record(ctx, { op: 'create', ids: [row.id], label: `행 추가: ${opts.title}` });
      ctx.out.ok({ id: row.id, title: opts.title }, (x) => `행을 넣었습니다: ${x.title} (${x.id})`);
    },
  },
  {
    path: ['update_database_row'],
    mcp: 'update_database_row',
    args: [{ name: 'row_id' }],
    options: { title: { type: 'string' }, values: { type: 'string' }, set: { type: 'string', multiple: true }, force: { type: 'boolean' } },
    usage: 'update_database_row <row_id> [--title <새 제목>] [--values <JSON 객체>] [--set <속성>=<값> …] [--force]   (값을 null·빈 글로 주면 지움)',
    summary: '행의 제목·속성 값 바꾸기 (그사이 바뀌었으면 409, --force면 덮어씀)',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.row_id, 'row_id');
      if (opts.title === undefined && !opts.set?.length && opts.values === undefined) throw usage('바꿀 값이 없습니다', '--title <새 제목>, --values <JSON> 또는 --set <속성>=<값>');
      const d = await readNode(ctx, id);
      if (!d.collection) throw usage('데이터베이스 행이 아닙니다', 'read_database로 row_id를 확인하세요');
      const properties = propsFrom(schemaOf(d.collection), opts.set, opts.values);
      const keys = Object.keys(properties);
      const hasTitle = opts.title !== undefined;
      const before = Object.fromEntries(keys.map((k) => [k, d.page.properties?.[k] ?? null]));
      const beforeTitle = d.page.properties?.title || [];
      const body = {};
      if (hasTitle) {
        body.title = toRich(opts.title);
        if (!opts.force) body.base_title = beforeTitle;
      }
      if (keys.length) {
        body.properties = properties;
        if (!opts.force) body.base_properties = before;
      }
      await ctx.client.patch(`/api/blocks/${id}`, body);
      record(ctx, {
        op: 'props',
        id,
        before,
        after: properties,
        ...(hasTitle ? { before_title: beforeTitle, after_title: body.title } : {}),
        label: `값 바꾸기: ${hasTitle ? opts.title : titleOf(d.page)}`,
      });
      const changed = keys.length + (hasTitle ? 1 : 0);
      ctx.out.ok({ id, changed, ...(hasTitle ? { title: opts.title } : {}) }, (x) => `${x.changed}개 값을 바꿨습니다`);
    },
  },
];
