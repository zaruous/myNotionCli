// 단위 테스트: 서버 없이 도는 부분 (node --test tests/core.test.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plain, summarizeBlock, toRich, isUuid } from '../src/core/richtext.js';
import { SseParser } from '../src/core/sse.js';
import { EXIT, fromHttp } from '../src/core/errors.js';
import { DEFAULT_SERVER, resolveServer, resolveToken, Client } from '../src/core/client.js';
import { HISTORY_MAX, Session, sessionPath } from '../src/core/session.js';
import { encodeValue, decodeValue } from '../src/commands/databases.js';
import { Output } from '../src/utils/output.js';
import { Credentials, isTokenShape, maskToken } from '../src/core/credentials.js';
import { bindArgs, findCommand, run, splitLine } from '../src/cli.js';
import { externalServer, savedServers } from './test-server.js';

const sink = () => { const s = { text: '', write(x) { s.text += x; return true; } }; return s; };
const ID = '11111111-2222-4333-8444-555555555555';

test('리치 텍스트 변환', () => {
  assert.deepEqual(toRich('가'), [['가']]);
  assert.deepEqual(toRich(''), []);
  assert.equal(plain([['a', [['b']]], ['b']]), 'ab');
  assert.equal(plain(null), '');
  assert.deepEqual(
    summarizeBlock({ id: ID, type: 'to_do', parent_id: 'p', alive: false, properties: { title: [['x']], checked: [['Yes']] } }),
    { id: ID, type: 'to_do', text: 'x', parent_id: 'p', checked: true, alive: false },
  );
  assert.deepEqual(
    summarizeBlock({ id: ID, type: 'table_row', properties: { c10: [['뒤']], c2: [['앞', [['b']]]] } }),
    { id: ID, type: 'table_row', text: '앞 | 뒤', cells: { c2: '앞', c10: '뒤' } },
  );
  assert.deepEqual(
    summarizeBlock({ id: ID, type: 'image', properties: { source: [['/uploads/a.png']], caption: [['조감도']] } }),
    { id: ID, type: 'image', text: '조감도 (/uploads/a.png)', source: '/uploads/a.png', caption: '조감도' },
  );
  assert.deepEqual(
    summarizeBlock({ id: ID, type: 'code', properties: { title: [['let x = 1;']], language: [['rust']] } }),
    { id: ID, type: 'code', text: 'let x = 1;', language: 'rust' },
  );
  assert.deepEqual(
    summarizeBlock({ id: ID, type: 'bookmark', properties: { link: [['https://example.com']] } }),
    { id: ID, type: 'bookmark', text: 'https://example.com', url: 'https://example.com' },
  );
  assert.ok(isUuid(ID));
  assert.ok(!isUuid('abc'));
});

test('SSE 파서: 조각난 입력, CRLF, 주석', () => {
  const p = new SseParser();
  assert.deepEqual(p.push(': keep-alive\n\nevent: cha'), []);
  assert.deepEqual(p.push('nge\r\ndata: {"seq":1}\r\n\r\n'), [{ event: 'change', data: '{"seq":1}' }]);
  assert.deepEqual(p.push('data: a\ndata: b\n\n'), [{ event: 'message', data: 'a\nb' }]);
});

test('HTTP 상태 → 종료 코드', () => {
  assert.equal(fromHttp(401, '').exit, EXIT.AUTH);
  assert.equal(fromHttp(403, '').exit, EXIT.AUTH);
  assert.equal(fromHttp(404, '').exit, EXIT.NOT_FOUND);
  assert.equal(fromHttp(423, '').exit, EXIT.LOCKED);
  assert.equal(fromHttp(413, '').exit, EXIT.BAD_REQUEST);
  assert.equal(fromHttp(502, '').exit, EXIT.SERVER);
  const c = fromHttp(409, { error: 'conflict', block: { id: ID, type: 'text', properties: { title: [['최신']] } } });
  assert.equal(c.exit, EXIT.CONFLICT);
  assert.equal(c.toJSON().latest.text, '최신');
  assert.match(c.hint, /--old-value/);
  assert.doesNotMatch(c.hint, /--force/);
  // 댓글·토론의 409는 지금 값만 온다 (false도 값이다)
  assert.equal(fromHttp(409, { error: 'conflict', current: false }).toJSON().current, false);
  assert.equal(fromHttp(409, { error: 'github_conflict', github_body: '밖에서 고침' }).toJSON().current, '밖에서 고침');
});

test('서버·토큰 결정 순서', () => {
  assert.equal(resolveServer(undefined, {}), DEFAULT_SERVER);
  assert.equal(resolveServer(undefined, { MYN_SERVER: 'http://127.0.0.1:1/' }), 'http://127.0.0.1:1');
  assert.equal(resolveServer('http://a:2', { MYN_SERVER: 'http://b:3' }), 'http://a:2');
  assert.throws(() => resolveServer('ftp://x', {}), { exit: EXIT.USAGE });
  assert.equal(resolveToken(undefined, { MYN_TOKEN: ' t ' }), 't');
  assert.equal(resolveToken(undefined, {}), null);
});

test('클라이언트: 인증·탭 헤더, 연결 실패는 종료 코드 7', async () => {
  let seen;
  const c = new Client({ server: 'http://x', token: 'mnt_a', tabId: 'cli-1', fetchImpl: async (url, init) => {
    seen = { url, init };
    return new Response('{"a":1}', { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  assert.deepEqual(await c.get('/p'), { a: 1 });
  assert.equal(seen.init.headers.Authorization, 'Bearer mnt_a');
  assert.equal(seen.init.headers['X-Tab-Id'], 'cli-1');
  const bad = new Client({ server: 'http://x', fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(bad.get('/p'), { exit: EXIT.NETWORK });
});

test('세션: 저장·불러오기, 기록 상한, 토큰은 저장하지 않음', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const file = path.join(dir, 'sub', 's.json');
  assert.equal(sessionPath(undefined, { MYN_SESSION: file }), file);
  const s = Session.load(file);
  assert.match(s.data.tabId, /^cli-/);
  for (let i = 0; i < HISTORY_MAX + 5; i += 1) s.record('http://x', { op: 'check', id: String(i) });
  s.save();
  const again = Session.load(file);
  assert.equal(again.data.tabId, s.data.tabId);
  assert.equal(again.data.history.length, HISTORY_MAX);
  assert.equal(again.data.history.at(-1).id, String(HISTORY_MAX + 4));
  assert.ok(!fs.readFileSync(file, 'utf8').includes('token'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('데이터베이스 값 변환', () => {
  const sel = { name: '상태', type: 'select', options: [{ id: 'o1', value: '진행' }, { id: 'o2', value: '완료' }] };
  assert.deepEqual(encodeValue(sel, '완료'), [['o2']]);
  assert.throws(() => encodeValue(sel, '없음'), { exit: EXIT.USAGE });
  assert.deepEqual(encodeValue({ ...sel, type: 'multi_select' }, '진행, 완료'), [['o1,o2']]);
  assert.deepEqual(encodeValue({ type: 'checkbox' }, 'true'), [['Yes']]);
  assert.equal(encodeValue({ type: 'checkbox' }, 'false'), null);
  assert.deepEqual(encodeValue({ type: 'checkbox' }, '☑'), [['Yes']], 'read_database가 보여 준 값');
  assert.throws(() => encodeValue({ name: '완료', type: 'checkbox' }, '글쎄'), { exit: EXIT.USAGE });
  assert.equal(encodeValue({ type: 'text' }, ''), null);
  assert.throws(() => encodeValue({ name: 'f', type: 'formula' }, '1'), { exit: EXIT.USAGE });
  assert.equal(decodeValue(sel, [['o1']]), '진행');
  assert.equal(decodeValue({ type: 'checkbox' }, [['Yes']]), '☑');
});

test('출력: --json 봉투', () => {
  const out = sink();
  const o = new Output({ json: true, stdout: out });
  o.ok({ a: 1 });
  assert.deepEqual(JSON.parse(out.text), { ok: true, data: { a: 1 } });
  out.text = '';
  assert.equal(o.fail(fromHttp(404, '')), EXIT.NOT_FOUND);
  const e = JSON.parse(out.text);
  assert.equal(e.ok, false);
  assert.equal(e.error.code, 'not_found');
});

test('명령 찾기와 인자 맞추기', () => {
  const f = findCommand(['--server', 'http://x', 'get_blocks', 'a', 'b', '--json']);
  assert.deepEqual(f.cmd.path, ['get_blocks']);
  assert.deepEqual(f.rest, ['--server', 'http://x', 'a', 'b', '--json']);
  assert.deepEqual(bindArgs(f.cmd, ['a', 'b']), { block_ids: ['a', 'b'] });
  assert.equal(findCommand(['upload_file', 'x']).cmd.path[0], 'upload_file');
  assert.equal(findCommand(['nope']).cmd, null);
  assert.throws(() => bindArgs(findCommand(['get_blocks']).cmd, []), { exit: EXIT.USAGE });
  assert.throws(() => bindArgs(findCommand(['search_pages']).cmd, ['a', 'b']), { exit: EXIT.USAGE });
});

test('REPL 줄 나누기', () => {
  assert.deepEqual(splitLine(`page create "새 페이지" --markdown '# 제목'`), ['page', 'create', '새 페이지', '--markdown', '# 제목']);
  assert.deepEqual(splitLine('a "" b\\ c'), ['a', '', 'b c']);
  assert.throws(() => splitLine('"열림'), { exit: EXIT.USAGE });
});

test('run: 사용법 오류는 종료 코드 2와 JSON 오류', async () => {
  const out = sink();
  const code = await run(['update_block_text', 'nope', '--text', 'x', '--json'], { stdout: out, stderr: sink(), env: { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json') } });
  assert.equal(code, EXIT.USAGE);
  assert.equal(JSON.parse(out.text).error.code, 'usage');
  const out2 = sink();
  assert.equal(await run(['list_blocks', '--bogus', '--json'], { stdout: out2, stderr: sink(), env: {} }), EXIT.USAGE);
  const noSession = { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json') };
  assert.equal(await run(['watch_changes', '--count', '0', '--json'], { stdout: sink(), stderr: sink(), env: noSession }), EXIT.USAGE);
  assert.equal(await run(['watch_changes', '--wait', '10s', '--json'], { stdout: sink(), stderr: sink(), env: noSession }), EXIT.USAGE);
  assert.equal(await run(['list_changes', '--page-id', '.', '--json'], { stdout: sink(), stderr: sink(), env: noSession }), EXIT.USAGE);
  assert.equal(await run(['update_database_row', ID, '--json'], { stdout: sink(), stderr: sink(), env: noSession }), EXIT.USAGE);
});

test('run: 가짜 서버로 409 충돌 → 종료 코드 5와 최신 내용', async () => {
  const fetchImpl = async (url, init) => {
    if (init.method === 'GET') {
      return Response.json({ page: { id: ID, type: 'text', properties: { title: [['원래']] } }, descendants: [] });
    }
    return Response.json({ error: 'conflict', block: { id: ID, type: 'text', properties: { title: [['사용자가 고침']] } } }, { status: 409 });
  };
  const out = sink();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const code = await run(['update_block_text', ID, '--new-value', '새 글', '--old-value', '원래', '--json', '--server', 'http://fake'], {
    stdout: out, stderr: sink(), fetchImpl, env: { MYN_SESSION: path.join(dir, 's.json') },
  });
  assert.equal(code, EXIT.CONFLICT);
  assert.equal(JSON.parse(out.text).error.latest.text, '사용자가 고침');
  assert.ok(!fs.existsSync(path.join(dir, 's.json')), '실패한 작업은 기록하지 않는다');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('저장된 로그인: 서버별 저장·지우기, 토큰 모양', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const file = path.join(dir, 'c', 'credentials.json');
  const t = `mnt_${'a'.repeat(64)}`;
  assert.ok(isTokenShape(t));
  assert.ok(isTokenShape(`mntt_${'0'.repeat(64)}`));
  assert.ok(!isTokenShape('mnt_short'));
  assert.equal(maskToken(t), 'mnt_aaaa…aaaa');
  const c = Credentials.load(file);
  c.set('http://a', t);
  assert.equal(Credentials.load(file).get('http://a'), t);
  assert.equal(Credentials.load(file).get('http://b'), null);
  assert.equal(c.remove('http://a'), true);
  assert.equal(Credentials.load(file).get('http://a'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('run: 저장된 토큰을 쓴다 (--token·MYN_TOKEN이 없을 때만)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const env = { MYN_SESSION: path.join(dir, 's.json'), MYN_CREDENTIALS: path.join(dir, 'c.json') };
  const stored = `mnt_${'b'.repeat(64)}`;
  new Credentials(env.MYN_CREDENTIALS, { servers: { 'http://fake': { token: stored } } }).save();
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push(init.headers.Authorization); return Response.json([]); };
  await run(['search_pages', 'x', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl });
  await run(['search_pages', 'x', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env: { ...env, MYN_TOKEN: 'mnt_env' }, fetchImpl });
  await run(['search_pages', 'x', '--json', '--server', 'http://other'], { stdout: sink(), stderr: sink(), env, fetchImpl });
  assert.deepEqual(seen, [`Bearer ${stored}`, 'Bearer mnt_env', undefined]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('플러그인: 설정 → 로그인 파일 동기화 (바뀔 때만 저장), 버전 일치', async () => {
  const { syncFromPlugin } = await import('../src/commands/plugin.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const file = path.join(dir, 'c.json');
  const t = `mnt_${'e'.repeat(64)}`;
  const c = Credentials.load(file);
  assert.deepEqual(syncFromPlugin(c, { CLAUDE_PLUGIN_OPTION_SERVER: 'http://dev:1/', CLAUDE_PLUGIN_OPTION_API_TOKEN: t }), ['server', 'token']);
  const again = Credentials.load(file);
  assert.equal(again.data.default_server, 'http://dev:1');
  assert.equal(again.get('http://dev:1'), t);
  assert.deepEqual(syncFromPlugin(again, { CLAUDE_PLUGIN_OPTION_SERVER: 'http://dev:1', CLAUDE_PLUGIN_OPTION_API_TOKEN: t }), []);
  assert.deepEqual(syncFromPlugin(again, { CLAUDE_PLUGIN_OPTION_SERVER: 'ftp://bad', CLAUDE_PLUGIN_OPTION_API_TOKEN: 'nope' }), []);
  assert.equal(resolveServer(undefined, {}, again.data.default_server), 'http://dev:1');
  assert.equal(resolveServer(undefined, { MYN_SERVER: 'http://env:2' }, 'http://dev:1'), 'http://env:2');
  fs.rmSync(dir, { recursive: true, force: true });

  const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const plug = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  const { VERSION } = await import('../src/cli.js');
  assert.equal(plug.version, pkg.version, 'plugin.json과 package.json 버전');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8')).version, pkg.version, 'Codex plugin.json 버전');
  assert.equal(VERSION, pkg.version, 'cli.js VERSION');
});

test('db set: --title·--set 동시 수정, base_title·base_properties 전송, undo 충돌 검사', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const env = { MYN_SESSION: path.join(dir, 's.json'), MYN_CREDENTIALS: path.join(dir, 'c.json') };
  const patches = [];
  const fetchImpl = async (url, init) => {
    if (init.method === 'GET') {
      return Response.json({
        page: { id: ID, type: 'page', properties: { title: [['원래 제목']], s1: [['o1']] } },
        collection: { format: { collection_schema: { title: { name: '이름', type: 'title' }, s1: { name: '상태', type: 'select', options: [{ id: 'o1', value: '진행' }, { id: 'o2', value: '완료' }] } } } },
        descendants: [],
      });
    }
    patches.push(JSON.parse(init.body));
    return Response.json({ id: ID });
  };
  const out = sink();
  assert.equal(await run(['update_database_row', ID, '--old-value', '{"이름":"원래 제목","상태":"진행"}', '--title', '새 제목', '--set', '상태=완료', '--json', '--server', 'http://fake'], { stdout: out, stderr: sink(), env, fetchImpl }), EXIT.OK);
  assert.equal(JSON.parse(out.text).data.changed, 2);
  assert.deepEqual(patches[0], {
    title: [['새 제목']],
    base_title: [['원래 제목']],
    properties: { s1: [['o2']] },
    base_properties: { s1: [['o1']] },
  });
  assert.equal(await run(['session_undo', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl }), EXIT.OK);
  assert.deepEqual(patches[1], {
    title: [['원래 제목']],
    base_title: [['새 제목']],
    properties: { s1: [['o1']] },
    base_properties: { s1: [['o2']] },
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- #1·#5·#6: 에이전트 사용성

test('block replace: 한 곳만, 서식 보존, 여러 조각에 걸친 일치, 멘션 거부', async () => {
  const { replaceInRich } = await import('../src/core/richtext.js');
  const rich = [['앞 '], ['굵은 글', [['b']]], [' 뒤 '], ['링크', [['a', 'https://x']]]];
  // 서식 있는 조각 안: 서식을 지킨다
  assert.deepEqual(replaceInRich(rich, '굵은', '진한').rich, [['앞 '], ['진한', [['b']]], [' 글', [['b']]], [' 뒤 '], ['링크', [['a', 'https://x']]]]);
  // 조각에 걸친 일치: 시작 조각의 서식을 따르고 나머지 조각은 잘린 채 남는다
  assert.deepEqual(replaceInRich(rich, '앞 굵', 'X').rich, [['X'], ['은 글', [['b']]], [' 뒤 '], ['링크', [['a', 'https://x']]]]);
  // 지우기(빈 새 글)
  assert.deepEqual(replaceInRich([['abc']], 'b', '').rich, [['a'], ['c']]);
  assert.equal(replaceInRich(rich, '없음', 'x').count, 0);
  assert.equal(replaceInRich([['a a']], 'a', 'b').count, 2);
  const m = replaceInRich([['보러 '], ['‣', [['p', ID]]], [' 가기']], ' ‣ ', 'x');
  assert.equal(m.mention, true);
  assert.equal(m.rich, undefined);
});

test('run: 정수 옵션 검사 (NaN이 조용히 흘러가지 않음)', async () => {
  const env = { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json'), MYN_CREDENTIALS: path.join(os.tmpdir(), 'myn-none-c.json') };
  const code = async (...argv) => run([...argv, '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl: async () => Response.json([]) });
  assert.equal(await code('session_undo', '--steps', 'abc'), EXIT.USAGE);
  assert.equal(await code('session_history', '--limit', '0'), EXIT.USAGE);
  assert.equal(await code('search_pages', 'x', '--limit', 'many'), EXIT.USAGE);
  assert.equal(await code('search_pages', 'x', '--offset', '-1'), EXIT.USAGE);
  assert.equal(await code('search_pages', 'x', '--kind', 'table'), EXIT.USAGE);
  assert.equal(await code('search_pages'), EXIT.USAGE, '검색어도 조건도 없음');
  assert.equal(await code('list_blocks', ID, '--limit', '0'), EXIT.USAGE);
  assert.equal(await code('delete_block', '.'), EXIT.USAGE);
  assert.equal(await code('insert_markdown', ID, '--markdown', 'x', '--after-id', ID, '--before-id', ID), EXIT.USAGE);
  assert.equal(await code('upload_file', path.join(os.tmpdir(), 'myn-없는-파일.bin')), EXIT.USAGE);
});

test('search: 조건은 서버 매개변수로, 감싼 응답 그대로 (조건 없으면 예전 배열)', async () => {
  const urls = [];
  const wrapped = { hits: [{ page_id: ID, page_title: 'A', snippet: 's' }], total: 3, offset: 1, has_more: true, next_offset: 2 };
  const fetchImpl = async (url) => { urls.push(new URL(url)); return Response.json(urls.at(-1).searchParams.has('offset') ? wrapped : [{ page_id: ID }]); };
  const env = { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json'), MYN_CREDENTIALS: path.join(os.tmpdir(), 'myn-none-c.json') };
  const out = sink();
  assert.equal(await run(['search_pages', '--parent-id', ID, '--kind', 'row', '--edited-after', '2026-12-01', '--offset', '1', '--limit', '1', '--json', '--server', 'http://fake'], { stdout: out, stderr: sink(), env, fetchImpl }), EXIT.OK);
  const q = urls[0].searchParams;
  assert.deepEqual([q.get('q'), q.get('parent_id'), q.get('kind'), q.get('edited_after'), q.get('offset'), q.get('limit')], ['', ID, 'row', '2026-12-01', '1', '1']);
  assert.deepEqual(JSON.parse(out.text).data, wrapped);
  const human = sink();
  await run(['search_pages', '--parent-id', ID, '--offset', '1', '--server', 'http://fake'], { stdout: human, stderr: sink(), env, fetchImpl });
  assert.match(human.text, /2–2 \/ 전체 3\)  → 다음: --offset 2/);
  const plainOut = sink();
  await run(['search_pages', 'x', '--json', '--server', 'http://fake'], { stdout: plainOut, stderr: sink(), env, fetchImpl });
  assert.ok(Array.isArray(JSON.parse(plainOut.text).data), '조건 없으면 배열 그대로');
  assert.equal(urls[2].searchParams.get('limit'), '30');
});

test('토큰 순서: --token > MYN_TOKEN > 이 서버용 login > MY_NOTIONS_TOKEN (#6)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const env = { MYN_SESSION: path.join(dir, 's.json'), MYN_CREDENTIALS: path.join(dir, 'c.json'), MY_NOTIONS_TOKEN: 'mnt_skill' };
  const stored = `mnt_${'d'.repeat(64)}`;
  new Credentials(env.MYN_CREDENTIALS, { servers: { 'http://saved': { token: stored } } }).save();
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push(init.headers.Authorization); return Response.json([]); };
  const go = (server, extra = {}) => run(['search_pages', 'x', '--json', '--server', server], { stdout: sink(), stderr: sink(), env: { ...env, ...extra }, fetchImpl });
  await go('http://saved');
  await go('http://other');
  await go('http://other', { MYN_TOKEN: 'mnt_env' });
  assert.deepEqual(seen, [`Bearer ${stored}`, 'Bearer mnt_skill', 'Bearer mnt_env']);
  // whoami는 출처를 MY_NOTIONS_TOKEN으로 알려 준다
  const out = sink();
  const status = async (url) => (url.endsWith('/getStatus') ? Response.json({ authentication: 'token' }) : Response.json({ seq: 1 }));
  await run(['whoami', '--json', '--server', 'http://other'], { stdout: out, stderr: sink(), env, fetchImpl: status });
  assert.equal(JSON.parse(out.text).data.token_source, 'MY_NOTIONS_TOKEN');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('<명령> --help --json: 인자·옵션 구조 (#6)', async () => {
  const out = sink();
  assert.equal(await run(['update_database_row', '--help', '--json'], { stdout: out, stderr: sink(), env: {} }), EXIT.OK);
  const d = JSON.parse(out.text).data;
  assert.equal(d.command, 'update_database_row');
  assert.equal(d.mcp, 'update_database_row');
  assert.deepEqual(d.args, [{ name: 'row_id', required: true, variadic: false }]);
  assert.deepEqual(d.options.find((o) => o.name === '--set'), { name: '--set', type: 'string', multiple: true });
  assert.deepEqual(d.options.find((o) => o.name === '--old-value'), { name: '--old-value', type: 'string', multiple: false, required: true });
  assert.deepEqual(d.options.find((o) => o.name === '--values'), { name: '--values', type: 'string', multiple: false, alias_of: '--new-value' });
  assert.ok(!d.options.some((o) => o.name === '--force'));
  assert.ok(d.global_options.some((o) => o.name === '--server' && o.type === 'string'));
  const del = sink();
  await run(['delete_block', '--help', '--json'], { stdout: del, stderr: sink(), env: {} });
  assert.match(JSON.parse(del.text).data.note, /"\."는 받지 않습니다/);
  const all = sink();
  await run(['help', '--json'], { stdout: all, stderr: sink(), env: {} });
  assert.ok(JSON.parse(all.text).data.commands.every((c) => Array.isArray(c.args) && Array.isArray(c.options)));
});

test('doctor: 인증 정보 없음·401·403(전부/일부)·시간 초과를 나누고 토큰은 드러내지 않는다 (#1)', async () => {
  const token = `mnt_${'f'.repeat(64)}`;
  const env = { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json'), MYN_CREDENTIALS: path.join(os.tmpdir(), 'myn-none-c.json') };
  const doctor = async (fetchImpl, extra = []) => {
    const out = sink();
    const code = await run(['doctor', '--json', '--server', 'http://fake', ...extra], { stdout: out, stderr: sink(), env, fetchImpl });
    return { code, text: out.text, data: JSON.parse(out.text).data };
  };
  const server = (auth, byPath = {}) => async (url) => {
    const p = new URL(url).pathname;
    if (p === '/getStatus') return Response.json({ authentication: auth });
    const status = byPath[p] ?? 200;
    return status === 200 ? Response.json([]) : Response.json({ error: 'x' }, { status });
  };
  let r = await doctor(server('none'));
  assert.equal(r.code, EXIT.OK);
  assert.equal(r.data.auth.status, 'not_required');
  r = await doctor(server('token'));
  assert.deepEqual([r.code, r.data.auth.status, r.data.problems[0].cause], [EXIT.AUTH, 'missing', 'missing_token']);
  r = await doctor(server('token', { '/api/pages/tree': 401, '/api/search': 401, '/api/databases': 401 }), ['--token', token]);
  assert.deepEqual([r.code, r.data.auth.status], [EXIT.AUTH, 'invalid']);
  assert.ok(!r.text.includes(token), '토큰 값은 출력하지 않는다');
  assert.equal(r.data.token.masked, maskToken(token));
  r = await doctor(server('token', { '/api/pages/tree': 403, '/api/search': 403, '/api/databases': 403 }), ['--token', token]);
  assert.deepEqual([r.code, r.data.auth.status, r.data.auth.cause], [EXIT.AUTH, 'forbidden', 'undetermined']);
  r = await doctor(server('token', { '/api/databases': 403 }), ['--token', token]);
  assert.deepEqual([r.code, r.data.auth.status, r.data.problems[0].cause], [EXIT.AUTH, 'valid', 'feature_denied']);
  assert.deepEqual(r.data.permissions, { pages_read: 'ok', search: 'ok', databases_read: 'forbidden' });
  r = await doctor(server('token'), ['--token', token]);
  assert.deepEqual([r.code, r.data.ok], [EXIT.OK, true]);
  const timeout = async () => { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; };
  r = await doctor(timeout, ['--token', token]);
  assert.deepEqual([r.code, r.data.network.ok, r.data.problems[0].cause], [EXIT.NETWORK, false, 'network']);
  assert.ok(!r.text.includes(token));
});

test('page create: 본문 저장이 실패하면 만든 페이지 ID와 단계를 알려 준다 (#1)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const env = { MYN_SESSION: path.join(dir, 's.json'), MYN_CREDENTIALS: path.join(dir, 'c.json') };
  const fetchImpl = async (url) => (new URL(url).pathname === '/api/pages'
    ? Response.json({ id: ID })
    : Response.json({ error: 'markdown too large' }, { status: 413 }));
  const out = sink();
  const code = await run(['create_page', '제목', '--markdown', '# 본문', '--json', '--server', 'http://fake'], { stdout: out, stderr: sink(), env, fetchImpl });
  assert.equal(code, EXIT.BAD_REQUEST);
  const e = JSON.parse(out.text).error;
  assert.deepEqual([e.page_id, e.stage], [ID, 'markdown']);
  assert.match(e.hint, /append_markdown/);
  // 페이지는 만들어졌으니 되돌리기 기록에는 남는다 (session undo로 지울 수 있게)
  assert.equal(JSON.parse(fs.readFileSync(env.MYN_SESSION, 'utf8')).history[0].ids[0], ID);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('이름 맞추기: 서버 MCP 도구마다 같은 이름의 명령, 매개변수는 위치 인자나 --옵션(_ → -)으로 (0.2.0)', async () => {
  const { COMMANDS } = await import('../src/cli.js');
  // 서버 MCP 도구 33개 (my_notions src/mcp.rs)와 매개변수 (고치는 도구는 새 이름 oldValue·newValue와 예전 이름)
  const TOOLS = {
    search_pages: ['edited_after', 'edited_before', 'kind', 'limit', 'offset', 'parent_id', 'query'],
    list_pages: ['limit', 'offset', 'parent_id'], read_page: ['from_block', 'heading', 'page_id', 'to_block'],
    list_blocks: ['format', 'limit', 'offset', 'page_id'], get_blocks: ['block_ids', 'format'], list_databases: [],
    read_database: ['database_id'], list_comments: ['page_id', 'unresolved_only'], get_backlinks: ['page_id'],
    create_page: ['parent_id', 'title'], append_markdown: ['markdown', 'page_id'], insert_markdown: ['after_id', 'before_id', 'markdown', 'page_id'],
    update_block_text: ['block_id', 'expect', 'markdown', 'newValue', 'oldValue', 'text'], replace_in_block: ['before_text', 'block_id', 'newValue', 'oldValue', 'replace_markdown', 'replace_text'],
    move_block: ['after_id', 'before_id', 'block_id', 'parent_id', 'position'], set_block_type: ['block_id', 'newValue', 'oldValue', 'type'], batch_edit: ['edits', 'page_id'],
    check_block: ['block_id', 'checked', 'newValue', 'oldValue'], add_database_row: ['database_id', 'title', 'values'], update_database_row: ['newValue', 'oldValue', 'row_id', 'title', 'values'],
    add_comment: ['block_id', 'page_id', 'text'], reply_comment: ['discussion_id', 'text'], resolve_comment: ['discussion_id', 'newValue', 'oldValue', 'resolved'],
    delete_block: ['block_id'], restore_block: ['block_id'], list_changes: ['since', 'wait_seconds'], list_trash: ['limit', 'offset'],
    list_page_history: ['limit', 'offset', 'page_id'], preview_page_history: ['max_chars', 'page_id', 'snapshot_id'],
    restore_page_history: ['page_id', 'snapshot_id'], edit_comment: ['comment_id', 'newValue', 'oldValue', 'text'], delete_comment: ['comment_id', 'oldValue'], move_page: ['page_id', 'parent_id'],
  };
  for (const [tool, params] of Object.entries(TOOLS)) {
    const c = COMMANDS.find((x) => x.mcp === tool);
    assert.ok(c, `${tool} 명령이 없음`);
    assert.deepEqual(c.path, [tool], '명령 이름 = MCP 도구 이름');
    const have = new Set([...(c.args || []).map((a) => a.name), ...Object.keys(c.options || {}).map((k) => k.replace(/-/g, '_'))]);
    for (const p of params) assert.ok(have.has(p.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`)), `${tool}.${p}`);
  }
  // 예전 이름은 새 이름을 알려 준다
  const out = sink();
  assert.equal(await run(['block', 'replace', 'x', '--json'], { stdout: out, stderr: sink(), env: {} }), EXIT.USAGE);
  assert.match(JSON.parse(out.text).error.message, /block replace → replace_in_block/);
});

test('move_block: 옮기기 전 자리를 기록하고 session_undo로 되돌린다 (MCP move_block)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const env = { MYN_SESSION: path.join(dir, 's.json'), MYN_CREDENTIALS: path.join(dir, 'c.json') };
  const PARENT = '99999999-2222-4333-8444-555555555555';
  const PREV = '88888888-2222-4333-8444-555555555555';
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    if (u.pathname === '/mcp') {
      const body = JSON.parse(init.body);
      calls.push(body.params);
      return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ id: ID, parent_id: PARENT, text: '글', type: 'text' }) }], isError: false } });
    }
    if (u.pathname === `/api/pages/${ID}`) return Response.json({ page: { id: ID, type: 'text', parent_id: PARENT }, descendants: [] });
    if (u.pathname === '/api/blocks') return Response.json({ blocks: [{ id: PARENT, content: [PREV, ID] }] });
    return Response.json({}, { status: 404 });
  };
  const go = (...a) => run([...a, '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl });
  assert.equal(await go('move_block', ID, '--after-id', PARENT, '--before-id', PREV), EXIT.USAGE, '하나만');
  assert.equal(await go('move_block', ID, '--before-id', PREV, '--position', 'start'), EXIT.USAGE, '--position은 --parent-id와');
  assert.equal(await go('move_block', ID, '--parent-id', PARENT, '--position', 'start'), EXIT.OK);
  assert.deepEqual(calls[0], { name: 'move_block', arguments: { block_id: ID, parent_id: PARENT, position: 'start' } });
  assert.equal(await go('session_undo'), EXIT.OK);
  assert.deepEqual(calls[1], { name: 'move_block', arguments: { block_id: ID, after_id: PREV } }, '원래 앞 블록 뒤로');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('MCP 도구 오류: {message, results} JSON 오류를 풀고, 404 글은 종료 코드 3', async () => {
  const env = { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json'), MYN_CREDENTIALS: path.join(os.tmpdir(), 'myn-none-c.json') };
  const reply = (text) => async () => Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }], isError: true } });
  let out = sink();
  const failed = JSON.stringify({ applied: 0, message: '검증에 실패해 아무것도 바꾸지 않았습니다', results: [{ index: 0, ok: false, op: 'replace', error: 'before_text가 2번 나옵니다. 앞뒤 글을 더 넣어 한 곳만 가리키게 하세요' }] });
  assert.equal(await run(['batch_edit', '--edits', '[{"op":"delete"}]', '--json', '--server', 'http://fake'], { stdout: out, stderr: sink(), env, fetchImpl: reply(failed) }), EXIT.BAD_REQUEST);
  const e = JSON.parse(out.text).error;
  assert.equal(e.message, '검증에 실패해 아무것도 바꾸지 않았습니다');
  assert.match(e.results[0].error, /2번 나옵니다/);
  out = sink();
  assert.equal(await run(['list_trash', '--json', '--server', 'http://fake'], { stdout: out, stderr: sink(), env, fetchImpl: reply('404 record not found: x') }), EXIT.NOT_FOUND);
  assert.equal(await run(['batch_edit', '--edits', 'not json', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl: reply('') }), EXIT.USAGE);
  assert.equal(await run(['check_block', ID, '--old-value', 'false', '--checked', 'maybe', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl: reply('') }), EXIT.USAGE);
});

test('새 버전 알림: 세션 시작에만, 네트워크 없이 저장된 결과로 / 확인은 백그라운드 하루 한 번 / 실패는 조용히', async () => {
  const { sessionNotice, refreshDue, refreshLatest, newer, DAY_MS, howToUpdate } = await import('../src/core/update.js');
  const { sessionUpdate } = await import('../src/commands/plugin.js');
  assert.ok(newer('0.2.1', '0.2.0') && newer('0.10.0', '0.9.9') && !newer('0.2.0', '0.2.0') && !newer('0.1.9', '0.2.0'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-'));
  const env = { MYN_UPDATE_STATE: path.join(dir, 'update.json'), MYN_UPDATE_URL: 'http://fake/package.json' };
  const t0 = Date.UTC(2026, 11, 5);
  // 처음: 저장된 결과가 없으니 알릴 것 없음, 백그라운드 확인이 필요
  assert.equal(sessionNotice({ current: '0.2.0', env, now: t0, root: dir }), null);
  assert.equal(refreshDue({ env, now: t0 }), true);
  // 세션 시작 hook: 백그라운드만 띄우고 기다리지 않는다 (네트워크 없음)
  const spawned = [];
  const started = Date.now();
  assert.equal(await sessionUpdate(env, { spawnImpl: (bin) => { spawned.push(bin); return true; } }), null);
  assert.ok(Date.now() - started < 1000, '세션 시작을 늦추지 않는다');
  assert.ok(spawned[0].endsWith(path.join('bin', 'mynotions.js')));
  // 백그라운드 확인: 실패(오프라인)면 시도 시각만 남기고 알림 없음, 하루 동안 다시 시도하지 않음
  const offline = async () => { throw new Error('offline'); };
  assert.equal(await refreshLatest({ env, fetchImpl: offline, now: t0 }), null);
  assert.equal(refreshDue({ env, now: t0 + 1000 }), false);
  assert.equal(sessionNotice({ current: '0.2.0', env, now: t0 + 1000, root: dir }), null, '접속이 안 되면 알리지 않는다');
  // 하루 뒤 성공: 다음 세션 시작에 한 번 알림, 같은 날 다음 세션은 조용히
  assert.equal(refreshDue({ env, now: t0 + DAY_MS }), true);
  assert.equal(await refreshLatest({ env, fetchImpl: async () => Response.json({ version: '0.3.0' }), now: t0 + DAY_MS }), '0.3.0');
  const notice = sessionNotice({ current: '0.2.0', env, now: t0 + DAY_MS + 1, root: dir });
  assert.ok(notice.includes('새 버전 0.3.0이 있습니다 (지금 0.2.0)'), notice);
  assert.match(notice, /한 번만 알려 주세요/);
  assert.equal(sessionNotice({ current: '0.2.0', env, now: t0 + DAY_MS + 2, root: dir }), null);
  assert.equal(sessionNotice({ current: '0.3.0', env, now: t0 + 3 * DAY_MS, root: dir }), null, '업데이트했으면 조용히');
  // 끄기
  assert.equal(refreshDue({ env: { ...env, MYN_NO_UPDATE_CHECK: '1' }, now: t0 + 9 * DAY_MS }), false);
  assert.equal(await refreshLatest({ env: { ...env, MYN_NO_UPDATE_CHECK: '1' }, fetchImpl: () => assert.fail('끄면 요청하지 않는다') }), null);
  // 설치 방식별 안내
  assert.ok(howToUpdate('C:/Users/x/.claude/plugins/cache/mynotions').includes('/plugin'));
  assert.ok(howToUpdate(dir).includes('github.com/zaruous/myNotionCli'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('일반 명령은 새 버전을 확인하지 않는다 (네트워크 요청은 서버로만)', async () => {
  const urls = [];
  const fetchImpl = async (url) => { urls.push(String(url)); return Response.json([]); };
  const env = { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json'), MYN_CREDENTIALS: path.join(os.tmpdir(), 'myn-none-c.json') };
  await run(['search_pages', 'x', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl });
  assert.ok(urls.every((u) => u.startsWith('http://fake/')), JSON.stringify(urls));
});

test('E2E 외부 서버 확인: 평소 쓰는 서버는 거절, 이 PC가 아니면 CONFIRM이 정확히 같아야 한다', () => {
  const go = (MYN_TEST_SERVER, env = {}, saved = []) => externalServer({ MYN_TEST_SERVER, ...env }, saved.map((address) => ({ address, from: '저장된 설정', fix: '로그아웃' })));
  const same = (...a) => assert.throws(() => go(...a), /평소 쓰는 서버/, a[0]);
  assert.equal(externalServer({}, []), '');
  // 평소 쓰는 서버: 포트·대소문자가 달라도, CONFIRM을 줘도 거절
  const { host } = new URL(DEFAULT_SERVER);
  for (const a of [DEFAULT_SERVER, `${DEFAULT_SERVER}/`, `http://${host.toUpperCase()}:9000`, `https://${host}.`]) same(a, { MYN_TEST_SERVER_CONFIRM: `${host}:443` });
  same('http://notes.example:9000', { MYN_SERVER: 'http://notes.example:8080', MYN_TEST_SERVER_CONFIRM: 'notes.example:9000' });
  same('http://notes.example:9000', { MYN_TEST_SERVER_CONFIRM: 'notes.example:9000' }, ['https://notes.example']);
  // 이 PC: 이름이 달라도 같은 곳으로 보고 포트까지 비교
  for (const a of ['http://127.0.0.1:8080', 'http://localhost:8080', 'http://[::1]:8080', 'http://0.0.0.0:8080']) same(a, {}, ['http://localhost:8080']);
  assert.equal(go('http://127.0.0.1:9000/', {}, ['http://localhost:8080']), 'http://127.0.0.1:9000');
  // 그 밖의 서버: <호스트:포트>를 한 번 더
  for (const c of [undefined, '', '1', 'test.example', 'test.example:90', 'http://test.example:9000']) assert.throws(() => go('http://test.example:9000', { MYN_TEST_SERVER_CONFIRM: c }), /MYN_TEST_SERVER_CONFIRM=test\.example:9000/, String(c));
  assert.equal(go('http://test.example:9000', { MYN_TEST_SERVER_CONFIRM: 'test.example:9000' }, ['http://other.example']), 'http://test.example:9000');
  assert.throws(() => go('https://test.example', { MYN_TEST_SERVER_CONFIRM: 'test.example' }), /test\.example:443/);
  assert.throws(() => go('127.0.0.1:9000'), /http:\/\//);
  // 이 PC라도 서버의 기본 포트면 한 번 더. 평소 쓰는 서버로 저장돼 있으면 CONFIRM을 줘도 거절
  for (const h of ['127.0.0.1', 'localhost', '[::1]']) {
    const [url, name] = [`http://${h}:18899`, `${h}:18899`];
    assert.throws(() => go(url), (e) => e.message.includes(`MYN_TEST_SERVER_CONFIRM=${name}`) && /기본 포트/.test(e.message), h);
    assert.equal(go(url, { MYN_TEST_SERVER_CONFIRM: name }), url);
    same(url, { MYN_TEST_SERVER_CONFIRM: name }, ['http://localhost:18899']);
  }
});

test('E2E 외부 서버 확인: 저장된 설정에서는 주소만 읽고, 깨진 파일이면 내용을 드러내지 않고 멈춘다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-guard-'));
  const file = path.join(dir, 'credentials.json');
  assert.deepEqual(savedServers(file), []);
  fs.writeFileSync(file, JSON.stringify({ default_server: 'http://a.example', servers: { 'http://b.example': { token: 'SECRET' } } }));
  assert.deepEqual(savedServers(file).map((x) => x.address), ['http://a.example', 'http://b.example']);
  // 거절할 때 어느 설정 때문인지와 해결 방법을 알리고, 토큰은 내보내지 않는다
  const refused = (url, extra = {}) => {
    try { externalServer({ MYN_TEST_SERVER: url, MYN_CREDENTIALS: file, ...extra }, savedServers(file)); } catch (e) { return e.message; }
    return assert.fail(url);
  };
  assert.match(refused('http://a.example:9000'), /default_server[^]*플러그인 설정/);
  assert.doesNotMatch(refused('http://a.example:9000'), /로그인 서버|MYN_SERVER/);
  assert.match(refused('http://b.example:9000'), /로그인 서버[^]*터널[^]*logout --server/);
  assert.match(refused('http://c.example', { MYN_SERVER: 'http://c.example' }), /환경 변수 MYN_SERVER/);
  assert.ok(refused('http://b.example').includes(file) && !/SECRET/.test(refused('http://b.example')));
  fs.writeFileSync(file, 'SECRET');
  assert.throws(() => savedServers(file), (e) => !/SECRET/.test(e.message) && !e.cause);
  fs.rmSync(dir, { recursive: true, force: true });
});
