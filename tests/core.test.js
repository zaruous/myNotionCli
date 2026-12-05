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
