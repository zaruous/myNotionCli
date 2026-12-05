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
  const f = findCommand(['--server', 'http://x', 'block', 'get', 'a', 'b', '--json']);
  assert.deepEqual(f.cmd.path, ['block', 'get']);
  assert.deepEqual(f.rest, ['--server', 'http://x', 'a', 'b', '--json']);
  assert.deepEqual(bindArgs(f.cmd, ['a', 'b']), { ids: ['a', 'b'] });
  assert.equal(findCommand(['upload', 'x']).cmd.path[0], 'upload');
  assert.equal(findCommand(['nope']).cmd, null);
  assert.throws(() => bindArgs(findCommand(['block', 'get']).cmd, []), { exit: EXIT.USAGE });
  assert.throws(() => bindArgs(findCommand(['search']).cmd, ['a', 'b']), { exit: EXIT.USAGE });
});

test('REPL 줄 나누기', () => {
  assert.deepEqual(splitLine(`page create "새 페이지" --markdown '# 제목'`), ['page', 'create', '새 페이지', '--markdown', '# 제목']);
  assert.deepEqual(splitLine('a "" b\\ c'), ['a', '', 'b c']);
  assert.throws(() => splitLine('"열림'), { exit: EXIT.USAGE });
});

test('run: 사용법 오류는 종료 코드 2와 JSON 오류', async () => {
  const out = sink();
  const code = await run(['block', 'set-text', 'nope', 'x', '--json'], { stdout: out, stderr: sink(), env: { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json') } });
  assert.equal(code, EXIT.USAGE);
  assert.equal(JSON.parse(out.text).error.code, 'usage');
  const out2 = sink();
  assert.equal(await run(['block', 'list', '--bogus', '--json'], { stdout: out2, stderr: sink(), env: {} }), EXIT.USAGE);
  const noSession = { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json') };
  assert.equal(await run(['changes', 'watch', '--count', '0', '--json'], { stdout: sink(), stderr: sink(), env: noSession }), EXIT.USAGE);
  assert.equal(await run(['changes', 'watch', '--wait', '10s', '--json'], { stdout: sink(), stderr: sink(), env: noSession }), EXIT.USAGE);
  assert.equal(await run(['changes', 'since', '--page', '.', '--json'], { stdout: sink(), stderr: sink(), env: noSession }), EXIT.USAGE);
  assert.equal(await run(['db', 'set', ID, '--json'], { stdout: sink(), stderr: sink(), env: noSession }), EXIT.USAGE);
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
  const code = await run(['block', 'set-text', ID, '새 글', '--expect', '원래', '--json', '--server', 'http://fake'], {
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
  await run(['search', 'x', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl });
  await run(['search', 'x', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env: { ...env, MYN_TOKEN: 'mnt_env' }, fetchImpl });
  await run(['search', 'x', '--json', '--server', 'http://other'], { stdout: sink(), stderr: sink(), env, fetchImpl });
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
  assert.equal(await run(['db', 'set', ID, '--title', '새 제목', '--set', '상태=완료', '--json', '--server', 'http://fake'], { stdout: out, stderr: sink(), env, fetchImpl }), EXIT.OK);
  assert.equal(JSON.parse(out.text).data.changed, 2);
  assert.deepEqual(patches[0], {
    title: [['새 제목']],
    base_title: [['원래 제목']],
    properties: { s1: [['o2']] },
    base_properties: { s1: [['o1']] },
  });
  assert.equal(await run(['session', 'undo', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl }), EXIT.OK);
  assert.deepEqual(patches[1], {
    title: [['원래 제목']],
    base_title: [['새 제목']],
    properties: { s1: [['o1']] },
    base_properties: { s1: [['o2']] },
  });
  assert.equal(await run(['db', 'set', ID, '--title', '강제 제목', '--force', '--json', '--server', 'http://fake'], { stdout: sink(), stderr: sink(), env, fetchImpl }), EXIT.OK);
  assert.deepEqual(patches[2], { title: [['강제 제목']] });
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
  assert.equal(await code('session', 'undo', '--steps', 'abc'), EXIT.USAGE);
  assert.equal(await code('session', 'history', '--limit', '0'), EXIT.USAGE);
  assert.equal(await code('search', 'x', '--limit', 'many'), EXIT.USAGE);
  assert.equal(await code('search', 'x', '--offset', '-1'), EXIT.USAGE);
  assert.equal(await code('search', 'x', '--kind', 'table'), EXIT.USAGE);
  assert.equal(await code('search'), EXIT.USAGE, '검색어도 조건도 없음');
  assert.equal(await code('block', 'list', ID, '--limit', '0'), EXIT.USAGE);
  assert.equal(await code('page', 'delete', '.'), EXIT.USAGE);
  assert.equal(await code('page', 'append', ID, '--markdown', 'x', '--after', ID, '--before', ID), EXIT.USAGE);
  assert.equal(await code('upload', path.join(os.tmpdir(), 'myn-없는-파일.bin')), EXIT.USAGE);
});

test('search: 조건은 서버 매개변수로, 감싼 응답 그대로 (조건 없으면 예전 배열)', async () => {
  const urls = [];
  const wrapped = { hits: [{ page_id: ID, page_title: 'A', snippet: 's' }], total: 3, offset: 1, has_more: true, next_offset: 2 };
  const fetchImpl = async (url) => { urls.push(new URL(url)); return Response.json(urls.at(-1).searchParams.has('offset') ? wrapped : [{ page_id: ID }]); };
  const env = { MYN_SESSION: path.join(os.tmpdir(), 'myn-none.json'), MYN_CREDENTIALS: path.join(os.tmpdir(), 'myn-none-c.json') };
  const out = sink();
  assert.equal(await run(['search', '--parent', ID, '--kind', 'row', '--edited-after', '2026-12-01', '--offset', '1', '--limit', '1', '--json', '--server', 'http://fake'], { stdout: out, stderr: sink(), env, fetchImpl }), EXIT.OK);
  const q = urls[0].searchParams;
  assert.deepEqual([q.get('q'), q.get('parent_id'), q.get('kind'), q.get('edited_after'), q.get('offset'), q.get('limit')], ['', ID, 'row', '2026-12-01', '1', '1']);
  assert.deepEqual(JSON.parse(out.text).data, wrapped);
  const human = sink();
  await run(['search', '--parent', ID, '--offset', '1', '--server', 'http://fake'], { stdout: human, stderr: sink(), env, fetchImpl });
  assert.match(human.text, /2–2 \/ 전체 3\)  → 다음: --offset 2/);
  const plainOut = sink();
  await run(['search', 'x', '--json', '--server', 'http://fake'], { stdout: plainOut, stderr: sink(), env, fetchImpl });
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
  const go = (server, extra = {}) => run(['search', 'x', '--json', '--server', server], { stdout: sink(), stderr: sink(), env: { ...env, ...extra }, fetchImpl });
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
  assert.equal(await run(['db', 'set', '--help', '--json'], { stdout: out, stderr: sink(), env: {} }), EXIT.OK);
  const d = JSON.parse(out.text).data;
  assert.equal(d.command, 'db set');
  assert.deepEqual(d.args, [{ name: 'row', required: true, variadic: false }]);
  assert.deepEqual(d.options.find((o) => o.name === '--set'), { name: '--set', type: 'string', multiple: true });
  assert.deepEqual(d.options.find((o) => o.name === '--force'), { name: '--force', type: 'boolean', multiple: false });
  assert.ok(d.global_options.some((o) => o.name === '--server' && o.type === 'string'));
  const del = sink();
  await run(['page', 'delete', '--help', '--json'], { stdout: del, stderr: sink(), env: {} });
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
  const code = await run(['page', 'create', '제목', '--markdown', '# 본문', '--json', '--server', 'http://fake'], { stdout: out, stderr: sink(), env, fetchImpl });
  assert.equal(code, EXIT.BAD_REQUEST);
  const e = JSON.parse(out.text).error;
  assert.deepEqual([e.page_id, e.stage], [ID, 'markdown']);
  assert.match(e.hint, /page append/);
  // 페이지는 만들어졌으니 되돌리기 기록에는 남는다 (session undo로 지울 수 있게)
  assert.equal(JSON.parse(fs.readFileSync(env.MYN_SESSION, 'utf8')).history[0].ids[0], ID);
  fs.rmSync(dir, { recursive: true, force: true });
});
