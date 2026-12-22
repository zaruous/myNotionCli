// 이전 값 규칙 (0.3.0): 고치는 명령은 이전 값이 지금 값과 같을 때만 바꾼다. 가짜 서버(지금 서버·새 서버 모양)로 시험한다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EXIT } from '../src/core/errors.js';
import { plain } from '../src/core/richtext.js';
import { onlyReplaced } from '../src/commands/blocks.js';
import { currentValue, encodeValue, sameValue } from '../src/commands/databases.js';
import { COMMANDS, run } from '../src/cli.js';

const id = (n) => `${String(n).repeat(8)}-2222-4333-8444-555555555555`;
const J = JSON.stringify;
const [TEXT, TODO, ROW, CELLS, DISC, COMMENT, PAGE] = [1, 2, 3, 4, 5, 6, 7].map(id);
const EDITORS = ['replace_in_block', 'update_block_text', 'set_block_type', 'check_block', 'update_database_row', 'resolve_comment', 'edit_comment', 'delete_comment'];
const SCHEMA = {
  title: { name: '이름', type: 'title' },
  s: { name: '상태', type: 'select', options: [{ id: 'o1', value: '진행' }, { id: 'o2', value: '완료' }] },
  m: { name: '태그', type: 'multi_select', options: [{ id: 'a', value: '가' }, { id: 'b', value: '나' }] },
  c: { name: '확인', type: 'checkbox' },
  n: { name: '수', type: 'number' },
  t: { name: '메모', type: 'text' },
  f: { name: '파일', type: 'file' },
  d: { name: '마감', type: 'date' },
  x: { name: '만든 시각', type: 'created_time' },
};
const LINKED = [['a.pdf', [['a', '/files/a.pdf']]]];
const sink = () => { const s = { text: '', write(x) { s.text += x; return true; } }; return s; };

/**
 * 가짜 서버. modern이면 새 서버처럼 base_type·base_checked·base_text·base_resolved를 비교하고 MCP 도구가 oldValue를 받는다.
 * 아니면 v0.1.92처럼 그 기준을 무시한다. beforeWrite는 CLI가 읽은 뒤 쓰기 직전에 다른 사람이 고치는 일을 흉내 낸다
 */
function setup({ modern = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-old-'));
  const env = { MYN_SESSION: path.join(dir, 's.json'), MYN_CREDENTIALS: path.join(dir, 'c.json') };
  const blocks = {
    [TEXT]: { id: TEXT, type: 'text', parent_id: PAGE, properties: { title: [['지금 '], ['굵은', [['b']]], [' 글']] } },
    [TODO]: { id: TODO, type: 'to_do', parent_id: PAGE, properties: { title: [['할 일']] } },
    [ROW]: { id: ROW, type: 'page', properties: { title: [['행 제목']], s: [['o1']], m: [['a,b']], n: [['3']], t: [['굵은', [['b']]], [' 글']], f: LINKED } },
    [CELLS]: { id: CELLS, type: 'table_row', properties: { c1: [['사과']], c2: [['10']] } },
  };
  const disc = { id: DISC, block_id: PAGE, resolved: false, comments: [{ id: COMMENT, text: [['첫 댓글']] }] };
  const st = { blocks, disc, writes: [], beforeWrite: null, dir, env };
  const stale = (current) => Response.json({ error: 'conflict', current }, { status: 409 });
  const patchBlock = (b, body) => {
    const bad = (body.base_title && plain(body.base_title) !== plain(b.properties.title))
      || Object.entries(body.base_properties || {}).some(([k, v]) => plain(v) !== plain(b.properties[k]))
      || (modern && body.base_type !== undefined && body.base_type !== b.type)
      || (modern && body.base_checked !== undefined && body.base_checked !== (plain(b.properties.checked) === 'Yes'));
    if (bad) return Response.json({ error: 'conflict', block: b }, { status: 409 });
    if (body.title) b.properties.title = body.title;
    if (body.type) b.type = body.type;
    if (body.checked !== undefined) b.properties.checked = body.checked ? [['Yes']] : null;
    Object.assign(b.properties, body.properties);
    return Response.json(b);
  };
  const tool = (name, a) => {
    const text = (v, isError = false) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }], isError });
    const compact = (b) => ({ id: b.id, type: b.type, text: plain(b.properties.title) });
    // 새 서버는 새 이름을, v0.1.92는 예전 이름만 읽는다
    const old = modern ? a.oldValue : a.expect ?? a.before_text;
    const next = String(modern ? a.newValue : a.text ?? a.replace_text).replaceAll('*', '');
    const b = blocks[a.block_id];
    if (name === 'update_block_text') {
      if (plain(b.properties.title) !== old) return text(modern ? `지금 값이 oldValue와 달라(그사이 다른 편집이 있었을 수 있습니다) 바꾸지 않았습니다. 지금 블록을 보고 다시 판단하세요: ${JSON.stringify(compact(b))}` : `읽은 뒤에 다른 사람이 이 블록을 고쳐서 바꾸지 않았습니다. 최신 블록을 보고 다시 시도하세요: ${JSON.stringify(compact(b))}`, true);
      b.properties.title = [[next, [['b']]]];
      return text(compact(b));
    }
    if (name === 'replace_in_block') {
      b.properties.title = [[plain(b.properties.title).replace(old, next)]];
      return text(compact(b));
    }
    if (name === 'delete_comment') {
      const c = disc.comments.find((x) => x.id === a.comment_id);
      if (!c) return text(`404 record not found: ${a.comment_id}`, true);
      if (modern && plain(c.text) !== a.oldValue) return text(`oldValue가 지금 값과 달라 바꾸지 않았습니다. 지금 값: ${JSON.stringify(plain(c.text))}`, true);
      disc.comments = disc.comments.filter((x) => x !== c);
      return text({ discussion: disc.comments.length ? disc : null });
    }
    if (name === 'batch_edit' && st.batchError) return text(st.batchError, true);
    if (name === 'batch_edit') return text({ applied: a.edits.length, results: a.edits.map((e, index) => ({ index, op: e.op, ok: true })) });
    return text('unknown tool', true);
  };
  st.fetchImpl = async (url, init) => {
    const p = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : undefined;
    const key = p.split('/')[3];
    if (init.method === 'GET') {
      if (p === '/api/blocks') return Response.json({ blocks: new URL(url).searchParams.get('ids').split(',').map((x) => blocks[x]).filter(Boolean) });
      if (p === `/api/discussions/${DISC}`) return disc.comments.length ? Response.json(disc) : Response.json({ error: 'record not found' }, { status: 404 });
      if (p.endsWith('/discussions')) return Response.json(key === PAGE ? [disc] : []);
      if (blocks[key]) return Response.json({ page: blocks[key], ...(key === ROW ? { collection: { format: { collection_schema: SCHEMA } } } : {}), descendants: [] });
      return Response.json({ error: 'not found' }, { status: 404 });
    }
    if (p === '/mcp' && st.noMcp) return Response.json({ error: '계정 설정에서 허용하지 않은 API입니다.' }, { status: 403 });
    if (body?.method === 'tools/list') {
      const properties = modern ? { oldValue: {}, newValue: {} } : {};
      return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: EDITORS.map((name) => ({ name, inputSchema: { properties } })) } });
    }
    st.beforeWrite?.();
    st.writes.push({ method: init.method, path: p, body: body?.params ?? body });
    if (p === '/mcp') return Response.json({ jsonrpc: '2.0', id: 1, result: tool(body.params.name, body.params.arguments) });
    if (p.startsWith('/api/blocks/')) return patchBlock(blocks[key], body);
    const c = disc.comments.find((x) => x.id === key);
    if (init.method === 'DELETE') {
      if (p.startsWith('/api/discussions/')) {
        const now = disc.comments.map((x) => plain(x.text));
        if (modern && body?.base_texts && J(body.base_texts) !== J(now)) return stale(now);
        disc.comments = [];
      }
      if (modern && c && body?.base_text !== undefined && body.base_text !== plain(c.text)) return stale(plain(c.text));
      disc.comments = disc.comments.filter((x) => x !== c);
      return Response.json({ discussion: disc.comments.length ? disc : null });
    }
    if (p.startsWith('/api/comments/')) {
      if (modern && body.base_text !== undefined && body.base_text !== plain(c.text)) return stale(plain(c.text));
      c.text = [[body.text]];
      return Response.json(disc);
    }
    if (init.method === 'POST') { // 댓글 달기·답글
      const n = { id: id(disc.comments.length + 7), text: [[body.text]] };
      disc.comments.push(n);
      return Response.json(disc);
    }
    if (!disc.comments.length) return Response.json({ error: 'record not found' }, { status: 404 });
    if (modern && body.base_resolved !== undefined && body.base_resolved !== disc.resolved) return stale(disc.resolved);
    disc.resolved = body.resolved;
    return Response.json(disc);
  };
  // noRead: comments_read가 없는 토큰. 댓글 읽기는 403, 새 서버는 응답에서 댓글 글도 뺀다 (page_api::hide_comment_text)
  const full = st.fetchImpl;
  st.fetchImpl = async (url, init) => {
    const p = new URL(url).pathname;
    if (!st.noRead) return full(url, init);
    if (init.method === 'GET' && p.includes('/discussions')) return Response.json({ error: '계정 설정에서 허용하지 않은 API입니다.' }, { status: 403 });
    const res = await full(url, init);
    if (!modern || !/comment|discussion/.test(p + (init.body || '')) || p.startsWith('/api/blocks')) return res;
    const v = await res.json();
    const strip = (d) => d && { id: d.id, block_id: d.block_id, resolved: d.resolved, comments: d.comments.map((c) => ({ id: c.id })) };
    if (p === '/mcp') {
      const c = v.result.content?.[0];
      if (c && v.result.isError) c.text = c.text.replace(/ 지금 값: .*/, ' 댓글 읽기 권한이 없어 지금 값을 보여 줄 수 없습니다');
      else if (c) c.text = J({ discussion: strip(JSON.parse(c.text).discussion), comments_hidden: true });
      return Response.json(v);
    }
    if (res.status === 409 && typeof v.current !== 'boolean') return Response.json({ error: v.error, message: '댓글 읽기 권한(comments_read)이 없어 지금 값을 보여 줄 수 없습니다', comments_hidden: true }, { status: 409 });
    if (!res.ok) return Response.json(v, { status: res.status });
    return Response.json('discussion' in v ? { discussion: strip(v.discussion), comments_hidden: true } : { ...strip(v), comments_hidden: true });
  };
  st.cli = async (...argv) => {
    const out = sink();
    const code = await run([...argv, '--json', '--server', 'http://fake'], { stdout: out, stderr: sink(), env, fetchImpl: st.fetchImpl });
    const r = JSON.parse(out.text.trim());
    return { code, data: r.data, error: r.error };
  };
  return st;
}

/** 두 서버 모양에서 같은 시험을 한다 */
const both = (name, fn) => {
  for (const modern of [false, true]) test(`${name} [${modern ? '새 서버' : 'v0.1.92'}]`, async (t) => {
    const s = setup({ modern });
    t.after(() => fs.rmSync(s.dir, { recursive: true, force: true }));
    await fn(s, modern);
  });
};

// 명령마다: 이전 값 없음 → 종료 2, 다름 → 종료 5, 맞음 → 저장. old: 맞는 이전 값, alias: 예전 이름으로 준 같은 요청
const CASES = [
  { cmd: ['update_block_text', TEXT], old: '지금 굵은 글', wrong: '예전 글', next: '새 글', current: '지금 굵은 글', alias: ['--expect', '지금 굵은 글', '--text', '새 글'], sent: { title: [['새 글']], base_title: [['지금 굵은 글']] } },
  { cmd: ['replace_in_block', TEXT], old: '굵은', wrong: '없는 글', next: '진한', current: '지금 굵은 글', alias: ['--before-text', '굵은', '--replace-text', '진한'], sent: { title: [['지금 '], ['진한', [['b']]], [' 글']], base_title: [['지금 '], ['굵은', [['b']]], [' 글']] } },
  { cmd: ['replace_in_block', CELLS], old: '10', wrong: '11', next: '12', current: '사과 | 10', sent: { properties: { c2: [['12']] }, base_properties: { c2: [['10']] } } },
  { cmd: ['set_block_type', TEXT], old: 'text', wrong: 'quote', next: 'header', current: 'text', alias: ['--old-value', 'text', '--type', 'header'], sent: { type: 'header', base_type: 'text' } },
  { cmd: ['check_block', TODO], old: 'false', wrong: 'true', next: 'true', current: false, alias: ['--old-value', 'false', '--checked', 'true'], sent: { checked: true, base_checked: false, base_type: 'to_do' } },
  { cmd: ['update_database_row', ROW], old: J({ 상태: '진행' }), wrong: J({ 상태: '완료' }), next: J({ 상태: '완료' }), current: { 상태: '진행' }, alias: ['--old-value', J({ 상태: '진행' }), '--values', J({ 상태: '완료' })], sent: { properties: { s: [['o2']] }, base_properties: { s: [['o1']] } } },
  { cmd: ['resolve_comment', DISC], old: 'false', wrong: 'true', next: 'true', current: false, alias: ['--old-value', 'false', '--resolved', 'true'], sent: { resolved: true, base_resolved: false } },
  { cmd: ['edit_comment', COMMENT, '--page-id', PAGE], old: '첫 댓글', wrong: '다른 글', next: '고친 댓글', current: '첫 댓글', alias: ['--old-value', '첫 댓글', '--text', '고친 댓글'], sent: { text: '고친 댓글', base_text: '첫 댓글' } },
  { cmd: ['delete_comment', COMMENT, '--discussion-id', DISC], old: '첫 댓글', wrong: '다른 글', current: '첫 댓글' },
  { cmd: ['delete_discussion', DISC], old: J(['첫 댓글']), wrong: J(['첫 댓글', '답글']), current: ['첫 댓글'], sent: { base_texts: ['첫 댓글'] } },
];
for (const c of CASES) {
  const next = c.next === undefined ? [] : ['--new-value', c.next];
  both(`${c.cmd[0]}${c.cmd[1] === CELLS ? '(표 행)' : ''}: 이전 값 없음·다름·맞음·예전 이름`, async (s) => {
    const before = J([s.blocks, s.disc]);
    const none = await s.cli(...c.cmd, ...next);
    assert.equal(none.code, EXIT.USAGE);
    assert.match(none.error.message, /--old-value/);
    assert.match(none.error.hint, /--old-value/);
    assert.deepEqual(none.error.current, c.current);
    const wrong = await s.cli(...c.cmd, '--old-value', c.wrong, ...next);
    assert.deepEqual([wrong.code, wrong.error.code], [EXIT.CONFLICT, 'conflict']);
    assert.deepEqual(wrong.error.current, c.current);
    assert.match(wrong.error.hint, /--old-value/);
    assert.equal(J([s.blocks, s.disc]), before, '아무것도 바뀌지 않는다');
    s.writes.length = 0;
    const done = await s.cli(...c.cmd, '--old-value', c.old, ...next);
    assert.equal(done.code, EXIT.OK, J(done.error));
    assert.equal(s.writes.length, 1);
    if (c.sent) assert.deepEqual(s.writes[0].body, c.sent, '기준 값도 서버에 보낸다');
    assert.notEqual(J([s.blocks, s.disc]), before);
    if (c.alias) {
      const s2 = setup();
      assert.equal((await s2.cli(...c.cmd, ...c.alias)).code, EXIT.OK);
      assert.deepEqual(s2.writes[0].body, c.sent, '예전 이름도 같은 요청');
      const dup = await s2.cli(...c.cmd, ...c.alias, '--new-value', 'x');
      assert.equal(dup.code, EXIT.USAGE, '같은 값을 두 이름으로');
      fs.rmSync(s2.dir, { recursive: true, force: true });
    }
  });
}

test('새 서버: CLI가 읽은 뒤 쓰기 직전에 바뀌어도 409로 멈춘다', async () => {
  const change = {
    set_block_type: (s) => { s.blocks[TEXT].type = 'quote'; },
    check_block: (s) => { s.blocks[TODO].properties.checked = [['Yes']]; },
    update_block_text: (s) => { s.blocks[TEXT].properties.title = [['사용자가 고침']]; },
    replace_in_block: (s) => { s.blocks[TEXT].properties.title = [['사용자가 고침']]; },
    update_database_row: (s) => { s.blocks[ROW].properties.s = [['o2']]; },
    resolve_comment: (s) => { s.disc.resolved = true; },
    edit_comment: (s) => { s.disc.comments[0].text = [['사용자가 고침']]; },
    delete_comment: (s) => { s.disc.comments[0].text = [['사용자가 고침']]; },
    delete_discussion: (s) => { s.disc.comments.push({ id: id(9), text: [['사용자의 답글']] }); },
  };
  const late = { set_block_type: 'quote', check_block: true, update_block_text: '사용자가 고침', replace_in_block: '사용자가 고침', update_database_row: { 상태: '완료' }, resolve_comment: true, edit_comment: '사용자가 고침', delete_comment: '사용자가 고침', delete_discussion: ['첫 댓글', '사용자의 답글'] };
  for (const c of CASES.filter((x) => x.cmd[1] !== CELLS)) {
    const s = setup({ modern: true });
    s.beforeWrite = () => change[c.cmd[0]](s);
    const r = await s.cli(...c.cmd, '--old-value', c.old, ...(c.next === undefined ? [] : ['--new-value', c.next]));
    assert.equal(r.code, EXIT.CONFLICT, `${c.cmd[0]} ${J(r)}`);
    assert.deepEqual(r.error.current, late[c.cmd[0]], `${c.cmd[0]}: 저장할 때의 409에도 지금 값`);
    assert.ok(!fs.existsSync(s.env.MYN_SESSION), '실패한 작업은 기록하지 않는다');
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('--force: 어느 명령이든 요청 없이 거절한다', async () => {
  const s = setup();
  s.fetchImpl = () => assert.fail('요청하지 않는다');
  for (const c of COMMANDS) {
    for (const argv of [[...c.path, TEXT, '--force'], ['--force', ...c.path, TEXT], [...c.path, TEXT, '--force=true']]) {
      const r = await s.cli(...argv);
      assert.equal(r.code, EXIT.USAGE, argv.join(' '));
      assert.match(r.error.message, /--force는 없어진 옵션/);
      assert.match(r.error.hint, /지금 값을 확인하고 그 값을 이전 값\(--old-value\)/);
    }
  }
  fs.rmSync(s.dir, { recursive: true, force: true });
});

both('--markdown·--replace-markdown: 새 이름과 예전 이름을 함께 보낸다', async (s) => {
  assert.equal((await s.cli('update_block_text', TEXT, '--old-value', '틀림', '--new-value', 'x', '--markdown', 'true')).code, EXIT.CONFLICT);
  assert.equal(s.writes.length, 0, '보내기 전에 비교한다');
  assert.equal((await s.cli('update_block_text', TEXT, '--old-value', '지금 굵은 글', '--new-value', '**새** 글', '--markdown', 'true')).data.text, '새 글');
  assert.deepEqual(s.writes[0].body.arguments, { block_id: TEXT, oldValue: '지금 굵은 글', newValue: '**새** 글', expect: '지금 굵은 글', text: '**새** 글', markdown: true });
  const r = await s.cli('replace_in_block', TEXT, '--old-value', '새', '--new-value', '**헌**', '--replace-markdown', 'true');
  assert.deepEqual([r.data.text, r.data.undoable], ['헌 글', undefined]);
  assert.deepEqual(s.writes[1].body.arguments, { block_id: TEXT, oldValue: '새', newValue: '**헌**', before_text: '새', replace_text: '**헌**', replace_markdown: true });
  assert.equal((await s.cli('session_undo', '--steps', '2')).code, EXIT.OK);
  assert.deepEqual(s.blocks[TEXT].properties.title, [['지금 '], ['굵은', [['b']]], [' 글']]);
  // 읽고 쓰는 사이의 변경은 서버(MCP)가 막고, CLI는 그 오류를 종료 5로
  s.beforeWrite = () => { s.blocks[TEXT].properties.title = [['사용자가 고침']]; };
  const late = await s.cli('update_block_text', TEXT, '--old-value', '지금 굵은 글', '--new-value', 'x', '--markdown', 'true');
  assert.deepEqual([late.code, late.error.latest.text], [EXIT.CONFLICT, '사용자가 고침']);
  assert.equal(late.error.current, '사용자가 고침');
});

test('replace_in_block --replace-markdown: 그사이 다른 곳이 바뀌었으면 되돌리기 기록을 남기지 않는다', async () => {
  assert.ok(onlyReplaced('앞 나 뒤', '나', '**다**', '앞 다 뒤'));
  assert.ok(!onlyReplaced('앞 나 뒤', '나', '**다**', '앞 다 뒤!'));
  assert.ok(!onlyReplaced('앞 나 뒤', '나', '**다**', '앞 새다 뒤'));
  const s = setup();
  s.beforeWrite = () => { s.blocks[TEXT].properties.title = [['지금 굵은 글 + 사용자 편집']]; };
  const r = await s.cli('replace_in_block', TEXT, '--old-value', '굵은', '--new-value', '**진한**', '--replace-markdown', 'true');
  assert.deepEqual([r.code, r.data.undoable], [EXIT.OK, false]);
  assert.equal((await s.cli('session_undo')).error.code, 'nothing_to_undo');
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('이전 값 모양: 빈 글도 값, 여러 곳·표 행·할 일 아님은 거절, -로 시작하는 글 안내', async () => {
  const s = setup();
  s.blocks[TEXT].properties.title = [];
  assert.equal((await s.cli('update_block_text', TEXT, '--old-value', '', '--new-value', '- 글')).code, EXIT.USAGE);
  assert.match((await s.cli('update_block_text', TEXT, '--old-value', '', '--new-value', '- 글')).error.hint, /=로 붙여/);
  assert.equal((await s.cli('update_block_text', TEXT, '--old-value', '', '--new-value=- 글')).code, EXIT.OK);
  assert.equal((await s.cli('update_block_text', TEXT, '--old-value=- 글', '--new-value', '')).code, EXIT.OK, '비우기');
  assert.equal((await s.cli('update_block_text', TEXT, '--old-value', '')).code, EXIT.USAGE, '새 값 없음');
  assert.match((await s.cli('update_block_text', CELLS, '--old-value', '사과 | 10', '--new-value', 'x')).error.message, /replace_in_block/);
  assert.equal((await s.cli('check_block', TEXT, '--old-value', 'false', '--new-value', 'true')).code, EXIT.USAGE);
  s.blocks[CELLS].properties.c2 = [['사과']];
  const many = await s.cli('replace_in_block', CELLS, '--old-value', '사과', '--new-value', '배');
  assert.equal(many.code, EXIT.USAGE);
  assert.match(many.error.message, /2곳/);
  fs.rmSync(s.dir, { recursive: true, force: true });
});

test('update_database_row: 바꾸는 속성마다 이전 값, 읽은 값을 그대로, 준 이전 값은 모두 비교', async () => {
  const s = setup();
  const part = await s.cli('update_database_row', ROW, '--old-value', J({ 상태: '진행' }), '--new-value', J({ 상태: '완료', 확인: true }), '--title', '새 제목');
  assert.equal(part.code, EXIT.USAGE);
  assert.deepEqual(part.error.current, { 상태: '진행', 이름: '행 제목', 확인: false });
  // 바꾸지 않는 속성의 이전 값이 달라도 멈춘다 (서버 MCP와 같다)
  const extra = await s.cli('update_database_row', ROW, '--old-value', J({ 상태: '진행', 수: 4 }), '--new-value', J({ 상태: '완료' }));
  assert.deepEqual([extra.code, extra.error.current], [EXIT.CONFLICT, { 상태: '진행', 수: '3' }]);
  assert.equal(s.writes.length, 0);
  const all = J({ 이름: '행 제목', 상태: '진행', 태그: ['가', '나'], 확인: false, 수: 3 });
  assert.equal((await s.cli('update_database_row', ROW, '--old-value', all, '--new-value', J({ 이름: '새 제목', 확인: true, 태그: null }))).code, EXIT.OK);
  assert.deepEqual(s.writes[0].body, {
    title: [['새 제목']], base_title: [['행 제목']], properties: { c: [['Yes']], m: null }, base_properties: { s: [['o1']], m: [['a,b']], c: null, n: [['3']] },
  });
  assert.equal((await s.cli('session_undo')).code, EXIT.OK);
  assert.deepEqual([plain(s.blocks[ROW].properties.title), plain(s.blocks[ROW].properties.m), plain(s.blocks[ROW].properties.c)], ['행 제목', 'a,b', '']);
  assert.equal((await s.cli('update_database_row', ROW, '--old-value', all, '--title', 'x', '--new-value', J({ title: 'y' }))).code, EXIT.USAGE, '제목 두 번');
  assert.equal((await s.cli('update_database_row', ROW, '--old-value', '[]', '--title', 'x')).code, EXIT.USAGE, '객체 아님');
  // 값 비교: read_database가 보여 준 글과 error.current의 값을 모두 받는다
  const { s: sel, m, c, n } = SCHEMA;
  for (const [p, raw, yes, no] of [
    [sel, [['o1']], ['진행', 'o1'], ['완료', null, '']], [sel, null, [null, ''], ['진행']],
    [m, [['a,b']], ['가, 나', ['가', '나'], 'a,b', ['나', '가'], '나,가'], ['가', ['가', '가'], ['가', '나', '나'], [{ a: 1 }], null]], [m, null, [null, '', []], ['가']],
    [c, [['Yes']], [true, '☑', 'true'], [false, null, '글쎄']], [c, null, [false, null, ''], [true, '글쎄']],
    [n, [['3']], [3, '3', '3.0'], [4, null, '']], [n, null, [null, ''], [0]],
    [{ type: 'relation' }, [[`${TEXT},${TODO}`]], [[TODO, TEXT], `${TODO}, ${TEXT}`], [[TEXT], [TEXT, TEXT]]],
    [SCHEMA.d, [['어제쯤']], ['어제쯤'], ['2026-01-01']], [n, [['NaN']], ['NaN'], [0, '0x0']],
    [{ type: 'text' }, [['글']], ['글'], ['글 2', ['글'], { a: 1 }]],
  ]) {
    for (const v of [...yes, currentValue(p, raw)]) assert.ok(sameValue(p, raw, v), `${p.type} ${J(raw)} = ${J(v)}`);
    for (const v of no) assert.ok(!sameValue(p, raw, v), `${p.type} ${J(raw)} ≠ ${J(v)}`);
  }
  fs.rmSync(s.dir, { recursive: true, force: true });
});

both('edit_comment·delete_comment: 댓글이 있는 곳을 모를 때', async (s, modern) => {
  // 새 서버는 서버가 비교하므로 필요 없고, 지금 서버는 읽을 수 없으면 바꾸지 않는다
  const r = await s.cli('edit_comment', COMMENT, '--old-value', '첫 댓글', '--new-value', '고침');
  assert.equal(r.code, modern ? EXIT.OK : EXIT.USAGE);
  if (!modern) assert.match(r.error.hint, /--discussion-id나 --page-id/);
  assert.match((await s.cli('delete_comment', COMMENT)).error.hint, /list_comments/);
  assert.equal((await s.cli('delete_comment', COMMENT, '--old-value', modern ? '고침' : '첫 댓글')).code, modern ? EXIT.OK : EXIT.USAGE);
  assert.equal(s.disc.comments.length, modern ? 0 : 1);
});

both('batch_edit: 이전 값이 없거나 다르면 보내지 않고, 예전 이름을 함께 보낸다', async (s) => {
  const send = (...edits) => s.cli('batch_edit', '--edits', J(edits));
  const none = await send(
    { op: 'replace', block_id: TEXT, replace_text: 'x' }, { op: 'update_text', block_id: TEXT, newValue: 'x' },
    { op: 'set_type', block_id: TEXT, type: 'quote' }, { op: 'check', block_id: TODO, checked: true }, { op: 'delete', block_id: TODO },
  );
  assert.equal(none.code, EXIT.USAGE);
  assert.deepEqual(none.error.results.map((r) => [r.index, r.current]), [[0, '지금 굵은 글'], [1, '지금 굵은 글'], [2, 'text'], [3, false]]);
  assert.match(none.error.hint, /oldValue/);
  // v0.1.92가 비교하지 않는 종류·체크는 CLI가 비교한다. 앞 항목이 바꾼 값을 뒤 항목이 본다
  const wrong = await send({ op: 'set_type', block_id: TEXT, oldValue: 'text', newValue: 'quote' }, { op: 'set_type', block_id: TEXT, oldValue: 'text', newValue: 'header' }, { op: 'check', block_id: TODO, oldValue: true, newValue: false });
  assert.equal(wrong.code, EXIT.CONFLICT);
  assert.deepEqual(wrong.error.results.map((r) => [r.index, r.current]), [[1, 'quote'], [2, false]]);
  assert.equal((await send({ op: 'check', block_id: TODO, oldValue: 'false', newValue: true })).code, EXIT.USAGE, '참거짓이어야 함');
  assert.equal((await send({ op: 'replace', block_id: TEXT, oldValue: '지금', before_text: '굵은', newValue: 'x' })).code, EXIT.USAGE, '두 이름의 값이 다름');
  assert.equal((await send({ op: 'check', block_id: TEXT, oldValue: false, newValue: true })).code, EXIT.USAGE, '할 일 아님');
  assert.equal((await send(...Array(51).fill({ op: 'delete', block_id: TEXT }))).code, EXIT.USAGE);
  assert.equal(s.writes.length, 0, '하나도 보내지 않았다');
  const move = { op: 'move', block_id: TEXT, after_id: TODO };
  assert.equal((await send(
    { op: 'replace', block_id: TEXT, before_text: '굵은', replace_text: '진한' }, { op: 'update_text', block_id: TEXT, oldValue: '지금 진한 글', newValue: '' },
    { op: 'set_type', block_id: TEXT, oldValue: 'text', newValue: 'to_do' }, { op: 'check', block_id: TEXT, oldValue: false, newValue: true }, move,
  )).code, EXIT.OK);
  assert.deepEqual(s.writes[0].body.arguments.edits, [
    { op: 'replace', block_id: TEXT, before_text: '굵은', replace_text: '진한', oldValue: '굵은', newValue: '진한' },
    { op: 'update_text', block_id: TEXT, oldValue: '지금 진한 글', newValue: '', expect: '지금 진한 글', text: '' },
    { op: 'set_type', block_id: TEXT, oldValue: 'text', newValue: 'to_do', type: 'to_do' },
    { op: 'check', block_id: TEXT, oldValue: false, newValue: true, checked: true }, move,
  ]);
});

both('session_undo: 되돌리되 그사이 바뀐 것은 덮지 않는다', async (s) => {
  const undo = () => s.cli('session_undo');
  const edit = async (...argv) => assert.equal((await s.cli(...argv)).code, EXIT.OK, argv.join(' '));
  // 체크
  await edit('check_block', TODO, '--old-value', 'false', '--new-value', 'true');
  s.blocks[TODO].properties.checked = null;
  assert.equal((await undo()).code, EXIT.CONFLICT);
  s.blocks[TODO].properties.checked = [['Yes']];
  await edit('session_undo');
  assert.equal(plain(s.blocks[TODO].properties.checked), '');
  // 종류
  await edit('set_block_type', TEXT, '--old-value', 'text', '--new-value', 'quote');
  s.blocks[TEXT].type = 'header';
  assert.equal((await undo()).code, EXIT.CONFLICT);
  s.blocks[TEXT].type = 'quote';
  await edit('session_undo');
  assert.equal(s.blocks[TEXT].type, 'text');
  // 표 행의 칸
  await edit('replace_in_block', CELLS, '--old-value', '10', '--new-value', '12');
  await edit('session_undo');
  assert.equal(plain(s.blocks[CELLS].properties.c2), '10');
  // 해결 표시
  await edit('resolve_comment', DISC, '--old-value', 'false', '--new-value', 'true');
  s.disc.resolved = false;
  assert.equal((await undo()).code, EXIT.CONFLICT);
  s.disc.resolved = true;
  await edit('session_undo');
  assert.equal(s.disc.resolved, false);
  // 답글: 이 CLI로 고친 것은 되돌리고, 다른 사람이 고친 것은 지우지 않는다
  await edit('reply_comment', DISC, '--text', '답글');
  const reply = s.disc.comments[1];
  await edit('edit_comment', reply.id, '--old-value', '답글', '--new-value', '답글 2', '--discussion-id', DISC);
  reply.text = [['사용자가 고침']];
  assert.equal((await undo()).code, EXIT.CONFLICT);
  reply.text = [['답글 2']];
  await edit('session_undo');
  assert.equal(s.disc.comments.length, 1);
  // 새 토론: 답글이 달렸으면 지우지 않는다
  s.disc.comments = [];
  await edit('add_comment', PAGE, '--text', '새 토론');
  s.disc.comments.push({ id: id(9), text: [['사용자의 답글']] });
  assert.equal((await undo()).code, EXIT.CONFLICT);
  s.disc.comments.pop();
  await edit('session_undo');
  assert.equal(s.disc.comments.length, 0);
});

test('session_undo: 0.2.x 기록도 되돌리고, 확인할 수 없는 답글은 지우지 않는다', async () => {
  const s = setup();
  s.blocks[TODO].properties.checked = [['Yes']];
  s.disc.resolved = true;
  const server = 'http://fake';
  const history = [{ op: 'set_type', id: TEXT, before: 'quote', after: 'text', server }, { op: 'comment_add', id: DISC, server }, { op: 'comment_reply', id: COMMENT, server }, { op: 'resolve', id: DISC, before: false, server }, { op: 'check', id: TODO, before: false, server }];
  fs.writeFileSync(s.env.MYN_SESSION, J({ history }));
  assert.equal((await s.cli('session_undo', '--steps', '2')).code, EXIT.OK);
  assert.deepEqual([plain(s.blocks[TODO].properties.checked), s.disc.resolved], ['', false]);
  const r = await s.cli('session_undo');
  assert.equal(r.code, EXIT.CONFLICT);
  assert.match(r.error.hint, /delete_comment/);
  // 확인할 수 없는 기록은 빼서 앞 작업을 되돌릴 수 있다
  assert.match((await s.cli('session_undo')).error.hint, /delete_discussion/);
  assert.equal(s.disc.comments.length, 1);
  assert.equal((await s.cli('session_undo')).code, EXIT.OK);
  assert.equal(s.blocks[TEXT].type, 'quote');
  fs.rmSync(s.dir, { recursive: true, force: true });
});

both('update_database_row: 같은 값은 다시 쓰지 않아 서식·파일 링크가 남는다', async (s) => {
  const props = s.blocks[ROW].properties;
  const all = { 이름: '행 제목', 상태: '진행', 태그: ['가', '나'], 확인: false, 수: 3, 메모: '굵은 글', 파일: 'a.pdf', 마감: null, '만든 시각': null };
  const go = (next, old = all) => s.cli('update_database_row', ROW, '--old-value', J(old), '--new-value', J(next));
  const same = await go(all);
  assert.deepEqual([same.code, same.data.changed, s.writes.length], [EXIT.OK, 0, 0], '모두 같으면 쓰지 않는다');
  assert.equal(fs.existsSync(s.env.MYN_SESSION), false, '되돌릴 것도 없다');
  const one = await go({ ...all, 상태: '완료' });
  assert.equal(one.data.changed, 1);
  assert.deepEqual([s.writes[0].body.properties, 'title' in s.writes[0].body], [{ s: [['o2']] }, false]);
  assert.deepEqual(s.writes[0].body.base_properties.f, LINKED, '기준 값으로는 보낸다');
  assert.deepEqual([props.t, props.f], [[['굵은', [['b']]], [' 글']], LINKED]);
  await s.cli('session_undo');
  assert.equal(plain(props.s), 'o1');
  // 자동 값·파일은 바꿀 수 없고, 파일은 비울 수만 있다
  s.writes.length = 0;
  assert.equal((await go({ '만든 시각': '2026-01-01' })).code, EXIT.USAGE);
  assert.match((await go({ 파일: 'b.pdf' })).error.message, /링크/);
  assert.equal(s.writes.length, 0);
  assert.equal((await go({ 파일: null })).code, EXIT.OK);
  assert.equal(props.f, null);
  await s.cli('session_undo');
  assert.deepEqual(props.f, LINKED, '되돌리면 링크도 돌아온다');
  // 다중 선택: 이전 값은 순서와 상관없이 맞고, 새 값의 순서만 달라도 바꾸는 것이다
  s.writes.length = 0;
  assert.equal((await go({ 태그: ['나', '가'] }, { 태그: '나,가' })).data.changed, 1);
  assert.deepEqual(s.writes[0].body.properties, { m: [['b,a']] });
});

test('새 값의 모양: 숫자·날짜·객체를 서버와 같은 규칙으로 검사한다', () => {
  const ok = (p, v, stored) => assert.deepEqual(encodeValue(p, v), stored === null ? null : [[stored]], `${p.type} ${J(v)}`);
  const no = (p, v) => assert.throws(() => encodeValue(p, v), { exit: EXIT.USAGE }, `${p.type} ${J(v)}`);
  const { n, d, m, t, c } = SCHEMA;
  for (const [v, x] of [[3, '3'], ['3.0', '3.0'], [' -1.5e3 ', '-1.5e3'], [null, null], ['', null]]) ok(n, v, x);
  for (const v of ['abc', 'NaN', 'Infinity', '1e999', '0x10', '1,000', true, { a: 1 }, [1]]) no(n, v);
  for (const v of ['2026-12-22', '2026-12-22T10:00', '2026-12-22 23:59', '2028-02-29']) ok(d, v, v);
  for (const v of ['어제쯤', '2026-2-3', '2026-02-30', '2026-13-01', '2026-12-22T24:00', '2026-12-22T10:00:00', '2026-12-22  10:00']) no(d, v);
  ok(t, ' 글 ', ' 글 ');
  for (const v of [{ a: 1 }, ['글']]) no(t, v);
  ok(m, ['나', '가'], 'b,a');
  for (const v of [[{ a: 1 }], [null], ['없음']]) no(m, v);
  ok(c, false, null);
  no({ name: '관계', type: 'relation' }, ['행 이름']);
});

both('batch_edit: 서버가 이전 값 불일치로 거절하면 종료 5와 항목별 지금 값, 다른 검증 오류는 9', async (s, modern) => {
  const block = (o) => J({ id: TEXT, type: 'text', parent_id: PAGE, text: '사용자가: 고침', ...o });
  const missing = `${modern ? 'oldValue' : 'before_text'}를 찾지 못했습니다. 지금 블록: ${block()}`;
  const differs = modern ? `oldValue가 지금 값과 달라 바꾸지 않았습니다. 지금 블록: ${block()}` : `expect와 지금 글이 다릅니다. 지금 블록: ${block()}`;
  const late = modern ? `지금 값이 oldValue와 달라(그사이 다른 편집이 있었을 수 있습니다) 바꾸지 않았습니다. 지금 블록을 보고 다시 판단하세요: ${block({ type: 'to_do', checked: true })}` : `읽은 뒤에 다른 사람이 이 블록을 고쳐서 바꾸지 않았습니다. 최신 블록을 보고 다시 시도하세요: ${block()}`;
  const many = `${modern ? 'oldValue' : 'before_text'}가 2번 나옵니다. 앞뒤 글을 더 넣어 한 곳만 가리키게 하세요. 지금 블록: ${block()}`;
  const send = async (...errors) => {
    s.batchError = { applied: 0, message: '검증에 실패해 아무것도 바꾸지 않았습니다', results: errors.map(([op, error], index) => ({ index, op, ok: !error, ...(error ? { error } : {}) })) };
    return s.cli('batch_edit', '--edits', J([{ op: 'delete', block_id: TEXT }]));
  };
  const r = await send(['replace', missing], ['update_text', differs], ['delete']);
  assert.deepEqual([r.code, r.error.code, r.error.results.map((x) => x.current)], [EXIT.CONFLICT, 'conflict', ['사용자가: 고침', '사용자가: 고침', undefined]]);
  assert.match(r.error.hint, /error\.results\[\]\.current/);
  const mixed = await send(['replace', missing], ['replace', many]);
  assert.deepEqual([mixed.code, mixed.error.results[0].current], [EXIT.BAD_REQUEST, '사용자가: 고침'], '다른 검증 오류가 섞이면 9');
  assert.equal((await send(['replace', many])).code, EXIT.BAD_REQUEST);
  assert.equal((await send(['delete', `지워진 블록입니다: ${TEXT}`])).code, EXIT.BAD_REQUEST);
  // 적용하다 막힌 경우: 뒤 항목의 "적용하지 않았습니다"는 까닭으로 세지 않는다
  const raced = await send(['delete'], [modern ? 'check' : 'update_text', late], ['delete', '앞 항목이 실패해 적용하지 않았습니다']);
  assert.deepEqual([raced.code, raced.error.results[1].current], [EXIT.CONFLICT, modern ? true : '사용자가: 고침']);
});

test('글이 없는 블록에는 글을 쓰지 않고, 종류는 글 블록끼리만 바꾼다', async () => {
  const s = setup();
  s.blocks[TEXT] = { id: TEXT, type: 'image', properties: { source: [['/uploads/a.png']], caption: [['설명']] } };
  const tries = [
    ['update_block_text', TEXT, '--old-value', '', '--new-value', 'x'], ['replace_in_block', TEXT, '--old-value', '설명', '--new-value', 'x'],
    ['batch_edit', '--edits', J([{ op: 'update_text', block_id: TEXT, oldValue: '', newValue: 'x' }])],
    ['set_block_type', TEXT, '--old-value', 'image', '--new-value', 'text'], ['set_block_type', TODO, '--old-value', 'to_do', '--new-value', 'image'],
    ['set_block_type', ROW, '--old-value', 'page', '--new-value', 'text'], ['set_block_type', CELLS, '--old-value', 'table_row', '--new-value', 'text'],
  ];
  for (const argv of tries) assert.equal((await s.cli(...argv)).code, EXIT.USAGE, argv.join(' '));
  assert.equal(s.writes.length, 0);
  // 북마크는 제목 글이 있다. 비교하는 값은 list_blocks가 대신 보여 주는 주소가 아니라 제목이다
  s.blocks[TEXT] = { id: TEXT, type: 'bookmark', properties: { link: [['https://example.com']] } };
  const url = await s.cli('update_block_text', TEXT, '--old-value', 'https://example.com', '--new-value', '제목');
  assert.deepEqual([url.code, url.error.current], [EXIT.CONFLICT, '']);
  assert.equal((await s.cli('update_block_text', TEXT, '--old-value', '', '--new-value', '제목')).code, EXIT.OK);
  assert.equal((await s.cli('set_block_type', TODO, '--old-value', 'to_do', '--new-value', 'header4')).data.type, 'header_4');
  fs.rmSync(s.dir, { recursive: true, force: true });
});

both('session_undo: 이미 지워진 댓글·토론의 기록은 빼고 앞 작업을 되돌릴 수 있다', async (s) => {
  const edit = async (...argv) => assert.equal((await s.cli(...argv)).code, EXIT.OK, argv.join(' '));
  await edit('set_block_type', TEXT, '--old-value', 'text', '--new-value', 'quote');
  await edit('resolve_comment', DISC, '--old-value', 'false', '--new-value', 'true');
  await edit('reply_comment', DISC, '--text', '답글');
  const reply = s.disc.comments[1].id;
  await edit('delete_comment', reply, '--old-value', '답글', '--discussion-id', DISC);
  const direct = await s.cli('delete_comment', reply, '--old-value', '답글', '--discussion-id', DISC);
  assert.deepEqual([direct.code, direct.error.code], [EXIT.NOT_FOUND, 'not_found']);
  const gone = await s.cli('session_undo');
  assert.deepEqual([gone.code, gone.error.code], [EXIT.NOT_FOUND, 'not_found']);
  assert.match(gone.error.message, /이미 지워진/);
  await edit('delete_discussion', DISC, '--old-value', J(['첫 댓글']));
  if (!(await s.cli('session_undo')).error) assert.fail('토론이 없다');
  s.blocks[TEXT].type = 'quote';
  await edit('session_undo');
  assert.equal(s.blocks[TEXT].type, 'text');
});

both('delete_discussion·새 토론 되돌리기: 댓글이 모두 그대로일 때만 지운다', async (s) => {
  const del = (old) => s.cli('delete_discussion', DISC, '--old-value', old);
  s.disc.comments.push({ id: id(8), text: [['답글']] });
  for (const bad of ['첫 댓글', '{}', '[1]']) assert.equal((await del(bad)).code, EXIT.USAGE, bad);
  for (const wrong of [['첫 댓글'], ['답글', '첫 댓글'], ['첫 댓글', '답글 '], []]) {
    const r = await del(J(wrong));
    assert.deepEqual([r.code, r.error.current], [EXIT.CONFLICT, ['첫 댓글', '답글']], J(wrong));
    assert.match(r.error.hint, /--old-value/);
  }
  assert.equal(s.writes.length, 0);
  assert.equal((await del(J((await del('[]')).error.current))).code, EXIT.OK, '오류의 지금 값을 그대로 다시');
  // 되돌리기도 저장 직전에 달린 답글을 새 서버가 막는다
  await s.cli('add_comment', PAGE, '--text', '새 토론');
  s.disc.comments[0].text = [['사용자가 고침']];
  assert.equal((await s.cli('session_undo')).code, EXIT.CONFLICT);
  assert.equal(s.disc.comments.length, 1);
});

both('댓글 읽기 권한(comments_read)이 없는 토큰: 필요한 권한을 알리고, 틀린 안내나 빈 글을 주지 않는다', async (s, modern) => {
  s.noRead = true;
  const edit = (old, ...more) => s.cli('edit_comment', COMMENT, '--old-value', old, '--new-value', '고침', '--discussion-id', DISC, ...more);
  const del = (old) => s.cli('delete_comment', COMMENT, '--old-value', old, '--discussion-id', DISC);
  const told = (r, code, what) => {
    assert.equal(r.code, code, `${what}: ${J(r)}`);
    assert.match(r.error.hint, /comments_read/, what);
    assert.doesNotMatch(r.error.hint, /current/, `${what}: 없는 지금 값을 보라고 하지 않는다`);
    assert.equal(r.error.current, undefined, what);
    assert.ok(!J(r).includes('첫 댓글'), what);
  };
  // 이전 값이 다름: 새 서버는 저장할 때 비교해 409, 비교하지 않는 서버는 CLI가 읽지 못해 바꾸지 않는다
  const code = modern ? EXIT.CONFLICT : EXIT.AUTH;
  told(await edit('다른 글'), code, 'edit_comment');
  told(await del('다른 글'), code, 'delete_comment');
  told(await s.cli('edit_comment', COMMENT, '--new-value', '고침', '--discussion-id', DISC), EXIT.AUTH, '이전 값 없음');
  told(await s.cli('delete_discussion', DISC, '--old-value', J(['첫 댓글'])), EXIT.AUTH, 'delete_discussion');
  assert.equal(plain(s.disc.comments[0].text), '첫 댓글');
  if (!modern) {
    told(await edit('첫 댓글'), EXIT.AUTH, '맞는 값도 확인할 수 없으면');
    told(await s.cli('resolve_comment', DISC, '--old-value', 'false', '--new-value', 'true'), EXIT.AUTH, 'resolve_comment');
    assert.deepEqual([s.writes.length, s.disc.resolved], [0, false]);
    return;
  }
  // 해결 상태는 댓글 글이 아니라 그대로 알려 준다
  const wrong = await s.cli('resolve_comment', DISC, '--old-value', 'true', '--new-value', 'false');
  assert.deepEqual([wrong.code, wrong.error.current], [EXIT.CONFLICT, false]);
  // 맞으면 바뀌고, 받지 못한 글을 빈 글로 보이지 않는다
  const solved = await s.cli('resolve_comment', DISC, '--old-value', 'false', '--new-value', 'true');
  assert.deepEqual([solved.code, solved.data.comments[0].text, solved.data.comments_hidden], [EXIT.OK, null, true]);
  assert.equal((await edit('첫 댓글')).data.text, '고침');
  s.disc.comments.push({ id: id(8), text: [['남은 답글']] });
  const gone = await del('고침');
  assert.deepEqual([gone.code, gone.data.discussion.comments[0].text], [EXIT.OK, null]);
});

test('delete_discussion: 읽은 뒤 권한이 빠지고 글도 바뀌었으면 409에 필요한 권한을 알린다', async (t) => {
  const s = setup({ modern: true });
  t.after(() => fs.rmSync(s.dir, { recursive: true, force: true }));
  s.beforeWrite = () => { s.disc.comments[0].text = [['사용자가 고침']]; };
  const full = s.fetchImpl;
  s.fetchImpl = (url, init) => { if (init.method === 'DELETE') s.noRead = true; return full(url, init); };
  const r = await s.cli('delete_discussion', DISC, '--old-value', J(['첫 댓글']));
  assert.deepEqual([r.code, r.error.current, s.disc.comments.length], [EXIT.CONFLICT, undefined, 1]);
  assert.match(r.error.hint, /comments_read/);
});

both('댓글 명령의 다른 403(허용 IP 등)은 comments_read 부족이라고 하지 않고 서버의 까닭을 그대로 보인다', async (s) => {
  const full = s.fetchImpl;
  let why;
  s.fetchImpl = (url, init) => (init.method === 'GET' ? Response.json({ error: why }, { status: 403 }) : full(url, init));
  for (why of ['허용 IP 목록에 없는 주소입니다.', '계정 설정에서 외부 접근(API·MCP)이 꺼져 있습니다.']) {
    for (const cmd of [['delete_discussion', DISC, '--old-value', J(['첫 댓글'])], ['delete_comment', COMMENT, '--discussion-id', DISC], ['resolve_comment', DISC, '--new-value', 'true']]) {
      const r = await s.cli(...cmd);
      assert.deepEqual([r.code, r.error.code], [EXIT.AUTH, 'forbidden'], cmd[0]);
      assert.ok(r.error.message.includes(why), r.error.message);
      assert.doesNotMatch(J(r.error), /comments_read|읽기 권한/, cmd[0]);
    }
  }
  assert.equal(s.writes.length, 0);
});

both('delete_comment: MCP 도구를 못 쓰면 REST로 지우고, 그때도 base_text를 보내 새 서버가 비교한다', async (s, modern) => {
  s.noMcp = true;
  const del = () => s.cli('delete_comment', COMMENT, '--old-value', '첫 댓글', '--discussion-id', DISC);
  if (modern) {
    s.beforeWrite = () => { s.disc.comments[0].text = [['사용자가 고침']]; };
    const late = await del();
    assert.deepEqual([late.code, late.error.current, s.disc.comments.length], [EXIT.CONFLICT, '사용자가 고침', 1]);
    s.beforeWrite = null;
    s.disc.comments[0].text = [['첫 댓글']];
  }
  assert.equal((await del()).code, EXIT.OK);
  assert.deepEqual(s.writes.at(-1), { method: 'DELETE', path: `/api/comments/${COMMENT}`, body: { base_text: '첫 댓글' } });
  assert.equal(s.disc.comments.length, 0);
});
