// 데이터베이스 명령: 목록·내용·행 추가·값 바꾸기 (속성은 이름으로, 선택지는 이름으로 준다)
import { conflict, usage } from '../core/errors.js';
import { isUuid, plain, titleOf, toRich } from '../core/richtext.js';
import { table } from '../utils/output.js';
import { missingOld, needId, oldNew, pairs, patchBlock, readNode, record } from './common.js';

const schemaOf = (db) => db?.format?.collection_schema || {};

/** 속성 이름(또는 ID) → [속성 ID, 정의] */
function findProp(schema, name) {
  if (schema[name]) return [name, schema[name]];
  const hit = Object.entries(schema).find(([, p]) => p.name === name);
  if (!hit) throw usage(`속성을 찾을 수 없습니다: ${name}`, `있는 속성: ${Object.values(schema).map((p) => p.name).join(', ')}`);
  return hit;
}

/** 체크박스 값으로 받는 글 (read_database가 보여 주는 ☑ 포함). 모르는 글은 null */
function truth(s) {
  if (/^(1|true|yes|y|on|예|체크|☑)$/i.test(s.trim())) return true;
  return /^(|0|false|no|n|off|아니오|아니요)$/i.test(s.trim()) ? false : null;
}

/** 서버가 정하는 값이라 쓸 수 없는 속성 종류 (서버 MCP의 COMPUTED_TYPES) */
const COMPUTED = ['rollup', 'formula', 'created_by', 'last_edited_by', 'created_time', 'last_edited_time', 'auto_increment_id'];
/** 값이 여럿일 수 있는 종류 (쉼표로 이어 저장) */
const MULTI = ['multi_select', 'relation'];

const splitList = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
/** 십진수 글 → 수. 숫자가 아니거나 유한하지 않으면 NaN (Number()가 받는 0x10·빈 글도 숫자가 아니다) */
const toNumber = (s) => (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s.trim()) && Number.isFinite(Number(s)) ? Number(s) : NaN);

/** 날짜 속성의 저장 모양: YYYY-MM-DD, 시간이 있으면 T나 공백 뒤 HH:mm. 없는 날짜·시간은 거절 */
function isDate(s) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](?:[01]\d|2[0-3]):[0-5]\d)?$/.exec(s);
  const t = m && new Date(`${m[1]}T00:00:00Z`);
  return Boolean(t) && !Number.isNaN(t.getTime()) && t.toISOString().startsWith(m[1]);
}

/** 사람이 쓴 새 값(글, JSON 값) → 저장 모양 ([["값"]] 또는 null). 받는 값의 모양은 서버 MCP와 같다 */
export function encodeValue(prop, value) {
  const name = `'${prop.name}'`;
  if (COMPUTED.includes(prop.type)) throw usage(`${name}(${prop.type})는 자동으로 정해지는 값이라 쓸 수 없습니다`);
  const multi = MULTI.includes(prop.type);
  if (Array.isArray(value) && !multi) throw usage(`${name}(${prop.type})는 값 하나만 받습니다`);
  if ((Array.isArray(value) ? value : [value ?? '']).some((x) => x === null || typeof x === 'object')) throw usage(`${name}: 글·숫자·참거짓 값이 필요합니다`);
  const option = (s) => {
    const opt = (prop.options || []).find((o) => o.id === s || o.value === s || o.name === s);
    if (!opt) throw usage(`${name}의 선택지가 아닙니다: ${s}`, `선택지: ${(prop.options || []).map((o) => o.value ?? o.name).join(', ')}`);
    return opt.id;
  };
  if (multi) {
    const list = Array.isArray(value) ? value.map((x) => String(x).trim()).filter(Boolean) : splitList(asText(value ?? null));
    if (!list.length) return null;
    const bad = prop.type === 'relation' && list.find((x) => !isUuid(x));
    if (bad) throw usage(`${name}: 관계 값은 행 ID여야 합니다: ${bad}`);
    return [[(prop.type === 'relation' ? list : list.map(option)).join(',')]];
  }
  const raw = asText(value ?? null);
  const v = raw.trim();
  if (v === '') return raw && !['checkbox', 'select', 'status', 'number', 'date'].includes(prop.type) ? [[raw]] : null;
  switch (prop.type) {
    case 'checkbox':
      if (truth(v) === null) throw usage(`${name}: 체크박스는 true 또는 false입니다: ${v}`);
      return truth(v) ? [['Yes']] : null;
    case 'select':
    case 'status':
      return [[option(v)]];
    case 'number':
      if (Number.isNaN(toNumber(v))) throw usage(`${name}: 숫자가 필요합니다: ${v}`);
      return [[v]];
    case 'date':
      if (!isDate(v)) throw usage(`${name}: 날짜는 YYYY-MM-DD 또는 YYYY-MM-DDTHH:mm(T 대신 공백도 됨)입니다: ${v}`);
      return [[v]];
    default:
      return [[raw]];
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

/** {"속성": 값} 모양의 JSON 객체 옵션 */
function jsonObject(text, name) {
  let v;
  try { v = JSON.parse(text); } catch (e) { throw usage(`--${name}가 JSON이 아닙니다: ${e.message}`); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw usage(`--${name}는 {"속성": 값} 모양의 JSON 객체입니다`);
  return v;
}

const asText = (val) => (val === null ? '' : Array.isArray(val) ? val.join(',') : String(val));
const isTitle = ([id, prop]) => id === 'title' || prop.type === 'title';

/** 저장된 값 → 이전 값으로 그대로 보낼 수 있는 값 (서버 read_database의 format=values와 같은 모양: 빈 값은 null, 체크박스는 참거짓) */
export function currentValue(prop, raw) {
  const v = plain(raw);
  if (prop.type === 'checkbox') return v === 'Yes';
  if (!v) return null;
  return prop.type === 'multi_select' ? v.split(',').filter(Boolean).map((id) => decodeValue(prop, [[id]])) : decodeValue(prop, raw);
}

/** 선택지 ID·이름 목록 → 이름 목록 (가져온 행은 이름이 그대로 저장돼 있기도 하다) */
const optionNames = (prop, list) => list.map((x) => decodeValue({ ...prop, type: 'select' }, [[x]]));

/**
 * 사람이 준 값이 저장된 값과 같은지 (서버 update_database_row의 비교와 같다). read_database가 보여 준 글도 그대로 받는다.
 * 이전 값은 형식을 따지지 않고, 다중 선택·관계는 순서와 상관없이 본다 (개수·중복은 맞아야 함).
 * asNew(새 값이 지금 값 그대로인지 볼 때)면 순서와 글의 앞뒤 공백이 다른 것도 바꾸는 것으로 본다
 */
export function sameValue(prop, raw, given, { asNew = false } = {}) {
  const now = plain(raw);
  const multi = MULTI.includes(prop.type);
  if (Array.isArray(given) ? !multi || given.some((x) => x !== null && typeof x === 'object') : given !== null && typeof given === 'object') return false;
  const text = asText(given);
  if (!Array.isArray(given) && text === decodeValue(prop, raw)) return true;
  if (multi) {
    const list = Array.isArray(given) ? given.map((x) => String(x ?? '').trim()).filter(Boolean) : splitList(text);
    const [a, b] = [optionNames(prop, list), optionNames(prop, splitList(now))];
    if (!asNew) [a, b].forEach((x) => x.sort());
    return JSON.stringify(a) === JSON.stringify(b);
  }
  switch (prop.type) {
    case 'checkbox':
      return truth(text) === (now === 'Yes');
    case 'select':
    case 'status':
      return optionNames(prop, [text.trim()])[0] === optionNames(prop, [now])[0];
    case 'number':
      return text.trim() === now.trim() || toNumber(text) === toNumber(now);
    default:
      return asNew && !COMPUTED.includes(prop.type) && prop.type !== 'date' ? text === now : text.trim() === now.trim();
  }
}

/** --values(JSON 객체, MCP values와 같은 모양: 속성 이름·ID → 값, null이면 비움)와 --set 이름=값 → 저장 모양 */
function propsFrom(schema, list, valuesJson) {
  const entries = pairs(list);
  if (valuesJson !== undefined) for (const [k, val] of Object.entries(jsonObject(valuesJson, 'values'))) entries.push([k, val]);
  const out = {};
  for (const [name, value] of entries) {
    const [id, prop] = findProp(schema, name);
    if (isTitle([id, prop])) throw usage('제목은 --title로 줍니다');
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
    options: { ...oldNew({ values: 'new-value' }), title: { type: 'string' }, set: { type: 'string', multiple: true } },
    usage: 'update_database_row <row_id> --old-value <JSON 객체> --new-value <JSON 객체> [--title <새 제목>] [--set <속성>=<새 값> …]   (새 값을 null·빈 글로 주면 지움)',
    summary: '행의 제목·속성 값 바꾸기. 바꾸는 속성의 지금 값이 --old-value와 모두 같을 때만',
    note: '두 값 모두 {"속성 이름": 값} 모양의 JSON이고, --new-value에 준 속성만 바뀐다. 바꾸는 속성은 --old-value에도 모두 있어야 한다 (비어 있으면 null). 지금 값과 같은 새 값은 쓰지 않는다 (서식·파일 링크가 남는다). 다중 선택·관계의 이전 값은 순서와 상관없이 비교한다. 파일 속성은 비우기만 된다. 지금 값은 read_database의 rows[].values를 그대로 쓴다. 제목은 제목 속성 이름(또는 title)으로. --title·--set은 새 값을 짧게 쓰는 방법이고 이전 값은 역시 --old-value에 준다. 예전 이름 --values(새 값)도 받는다. 예: --old-value \'{"상태":"진행"}\' --new-value \'{"상태":"완료"}\'',
    run: async (ctx, { args, opts }) => {
      const id = needId(args.row_id, 'row_id');
      const given = opts['new-value'] === undefined ? {} : jsonObject(opts['new-value'], 'new-value');
      const old = opts['old-value'] === undefined ? {} : jsonObject(opts['old-value'], 'old-value');
      const sets = pairs(opts.set);
      if (opts.title === undefined && !sets.length && !Object.keys(given).length) throw usage('바꿀 값이 없습니다', '--new-value <JSON>, --title <새 제목> 또는 --set <속성>=<값>');
      const d = await readNode(ctx, id);
      if (!d.collection) throw usage('데이터베이스 행이 아닙니다', 'read_database로 row_id를 확인하세요');
      const schema = schemaOf(d.collection);
      const next = new Map();
      let title = opts.title;
      const seen = new Set(title === undefined ? [] : ['title']);
      for (const [name, value] of [...Object.entries(given), ...sets]) {
        const [key, prop] = findProp(schema, name);
        const k = isTitle([key, prop]) ? 'title' : key;
        if (seen.has(k)) throw usage(`같은 속성을 두 번 주었습니다: ${name}`);
        seen.add(k);
        if (k !== 'title') next.set(key, value);
        else if (typeof value === 'boolean' || (value !== null && typeof value === 'object')) throw usage(`'${name}': 제목은 글이어야 합니다`);
        else title = asText(value);
      }
      // 이전 값: 준 것은 모두 비교하고(바꾸지 않는 속성도), 바꾸는 속성에는 반드시 있어야 한다
      const base = {};
      const differs = [];
      const compared = new Map(); // 오류에 지금 값을 담을 속성: 이름 → [속성 ID, 정의]
      const currentOf = (page) => Object.fromEntries([...compared].map(([name, [key, prop]]) => [name, currentValue(prop, page.properties?.[key])]));
      const nameOf = (key, prop) => (findProp(schema, prop.name)[0] === key ? prop.name : key);
      for (const [name, value] of Object.entries(old)) {
        const [key, prop] = findProp(schema, name);
        const raw = d.page.properties?.[key];
        // 제목은 공백까지 글 그대로 비교한다
        if (!(isTitle([key, prop]) ? asText(value) === plain(raw) : sameValue(prop, raw, value))) differs.push(name);
        base[isTitle([key, prop]) ? 'title' : key] = raw ?? null;
        compared.set(nameOf(key, prop), [key, prop]);
      }
      const missing = [];
      for (const k of seen) {
        if (k in base) continue;
        const [key, prop] = k === 'title' ? Object.entries(schema).find(isTitle) || ['title', { name: 'title', type: 'title' }] : [k, schema[k]];
        const name = schema[key] ? nameOf(key, prop) : key;
        missing.push(name);
        compared.set(name, [key, prop]);
      }
      const details = { current: currentOf(d.page), latest: { id, title: titleOf(d.page) } };
      if (missing.length) {
        if (opts['old-value'] === undefined) throw missingOld(details);
        throw usage(`--old-value에 지금 값이 없는 속성이 있어 바꾸지 않았습니다: ${missing.join(', ')}`, '지금 값(error.current)을 확인하고 --old-value에 함께 넣어 다시 보내세요', details);
      }
      if (differs.length) throw conflict(`이전 값(--old-value)이 지금 값과 달라 바꾸지 않았습니다: ${differs.join(', ')}`, details);
      const { title: baseTitle, ...baseProps } = base;
      // 지금 값 그대로인 속성은 보내지 않는다: 평문으로 다시 쓰면 서식과 파일 링크가 지워진다 (기준 값으로만 쓴다)
      const properties = {};
      for (const [key, value] of next) {
        const prop = schema[key];
        if (sameValue(prop, baseProps[key], value, { asNew: true })) continue;
        if (prop.type === 'file' && ![null, ''].includes(value)) throw usage(`'${prop.name}': 파일 속성은 이름만 쓰면 링크를 잃어 바꿀 수 없습니다`, '파일은 웹 화면에서 바꾸세요. 비우기(null)는 됩니다', details);
        properties[key] = encodeValue(prop, value);
      }
      const hasTitle = title !== undefined && title !== plain(baseTitle);
      const beforeTitle = d.page.properties?.title || [];
      const keys = Object.keys(properties);
      if (!keys.length && !hasTitle) {
        ctx.out.ok({ id, changed: 0 }, () => '이미 같은 값이라 바꾼 것이 없습니다');
        return;
      }
      const body = {};
      if (hasTitle) body.title = toRich(title);
      if ('title' in base) body.base_title = baseTitle || [];
      if (keys.length) body.properties = properties;
      if (Object.keys(baseProps).length) body.base_properties = baseProps;
      await patchBlock(ctx, id, body, currentOf);
      record(ctx, {
        op: 'props',
        id,
        before: Object.fromEntries(keys.map((k) => [k, baseProps[k]])),
        after: properties,
        ...(hasTitle ? { before_title: beforeTitle, after_title: body.title } : {}),
        label: `값 바꾸기: ${hasTitle ? title : titleOf(d.page)}`,
      });
      const changed = keys.length + (hasTitle ? 1 : 0);
      ctx.out.ok({ id, changed, ...(hasTitle ? { title } : {}) }, (x) => `${x.changed}개 값을 바꿨습니다`);
    },
  },
];
