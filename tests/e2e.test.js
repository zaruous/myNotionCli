// E2E: 진짜 My Notions 서버(MYN_TEST_EXE, 또는 MYN_SERVER_REPO·옆 폴더 ../my_notions의 target/{release,debug}/my_notions)를 임시 DB·빈 포트로 띄우고 CLI를 프로세스로 실행한다.
// 밖에서 띄운 시험 서버로 돌리려면 MYN_TEST_SERVER(주소)와 MYN_TEST_TOKEN(임시 토큰)을 준다 (이 PC가 아니면 MYN_TEST_SERVER_CONFIRM도, test-server.js). 그때는 서버를 띄우지 않고, 만든 페이지는 끝나면 휴지통으로 옮긴다.
// 운영 서버는 절대 건드리지 않는다. 바이너리가 없으면 건너뛴다 (cargo build 먼저).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { maskToken } from '../src/core/credentials.js';
import { externalServer } from './test-server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = process.env.MYN_SERVER_REPO || path.resolve(here, '..', '..', 'my_notions');
const bin = path.join(here, '..', 'bin', 'mynotions.js');
// release·debug 중 더 최근에 빌드한 것 (오래된 release가 남아 새 기능을 시험하지 못하는 일을 막는다)
const exe = process.env.MYN_TEST_EXE || ['release', 'debug']
  .map((p) => path.join(repo, 'target', p, `my_notions${process.platform === 'win32' ? '.exe' : ''}`))
  .filter((p) => fs.existsSync(p))
  .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];

let server;
let base;
let tmp;
const external = externalServer(); // 운영 서버로 보이면 여기서 멈춘다
const token = external ? (process.env.MYN_TEST_TOKEN || '').trim() : '';
const skip = exe || external ? false : 'my_notions 바이너리가 없습니다 (cargo build)';
const created = []; // 외부 서버에서 끝나고 치울 페이지

/** CLI를 거치지 않는 요청 (사용자 화면의 편집을 흉내 낸다) */
const api = (p, init = {}) => fetch(base + p, { ...init, headers: { ...init.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
/** CLI 프로세스의 환경: 개발자 PC의 토큰·설정은 쓰지 않는다. 시험 토큰은 명령줄에 남지 않게 환경 변수로 */
const cliEnv = () => ({ ...process.env, MYN_SESSION: path.join(tmp, 'session.json'), MYN_CREDENTIALS: path.join(tmp, 'credentials.json'), MYN_TOKEN: token, MY_NOTIONS_TOKEN: '', MYN_SERVER: '', MYN_NO_UPDATE_CHECK: '1' });

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

before(async () => {
  if (skip) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-e2e-'));
  if (external) {
    base = external;
    assert.ok((await fetch(`${base}/getStatus`)).ok, 'MYN_TEST_SERVER에 닿지 않습니다');
    return;
  }
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = { ...process.env };
  delete env.DATABASE_URL; // 있으면 PostgreSQL 모드가 된다
  let log = '';
  server = spawn(exe, ['--db', path.join(tmp, 'e2e.db'), 'serve', '--port', String(port)], { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'], env });
  server.stdout.on('data', (c) => { log += c; });
  server.stderr.on('data', (c) => { log += c; });
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${base}/getStatus`)).ok) return;
    } catch { /* 아직 안 떴음 */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`서버가 뜨지 않았습니다:
${log.slice(-2000)}`);
});

after(() => {
  if (external && base) for (const id of created) cli('delete_block', id);
  server?.kill();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** CLI 실행 → { code, body(JSON 봉투), stdout } */
function cli(...args) {
  const r = spawnSync(process.execPath, [bin, ...args, '--server', base, '--json'], {
    encoding: 'utf8',
    env: cliEnv(),
  });
  const first = r.stdout.trim().split('\n').at(-1);
  let body = null;
  try { body = JSON.parse(first); } catch { /* 글 출력 */ }
  if (args[0] === 'create_page' && body?.data?.id) created.push(body.data.id);
  return { code: r.status, body, stdout: r.stdout, stderr: r.stderr };
}
const ok = (r) => { assert.equal(r.code, 0, r.stdout + r.stderr); return r.body.data; };

let pageId;
let blocks;

test('info: 연결', { skip }, () => {
  const d = ok(cli('info'));
  assert.equal(d.server, base);
  assert.equal(d.status, 'running');
});

test('page create + Markdown 본문, page use, page show', { skip }, () => {
  const d = ok(cli('create_page', 'CLI 시험 페이지', '--markdown', '# 제목\n\n첫 문단\n\n- [ ] 할 일', '--use'));
  pageId = d.id;
  assert.ok(d.blocks >= 3);
  const show = ok(cli('read_page'));
  assert.match(show.markdown, /첫 문단/);
  blocks = ok(cli('list_blocks', '.')).blocks;
  assert.ok(blocks.some((b) => b.type === 'to_do'));
});

test('block set-text: 기준이 맞으면 저장, 낡은 이전 값은 409(종료 5)', { skip }, () => {
  const para = blocks.find((b) => b.text === '첫 문단');
  ok(cli('update_block_text', para.id, '--old-value', '첫 문단', '--new-value', '고친 문단'));
  const stale = cli('update_block_text', para.id, '--text', '또 고침', '--expect', '첫 문단');
  assert.equal(stale.code, 5);
  assert.equal(stale.body.error.code, 'conflict');
  assert.equal(stale.body.error.latest.text, '고친 문단');
  assert.equal(stale.body.error.current, '고친 문단');
  assert.equal(cli('update_block_text', para.id, '--new-value', '이전 값 없음').code, 2);
  assert.equal(cli('update_block_text', para.id, '--text', '강제', '--force').code, 2);
  assert.equal(ok(cli('get_blocks', para.id)).blocks[0].text, '고친 문단');
  // 되돌리기: 마지막 작업(set-text)을 되돌린다
  ok(cli('session_undo'));
  assert.equal(ok(cli('get_blocks', para.id)).blocks[0].text, '첫 문단');
});

test('block check / add / delete + undo(되살리기)', { skip }, () => {
  const todo = blocks.find((b) => b.type === 'to_do');
  ok(cli('check_block', todo.id, '--old-value', 'false', '--new-value', 'true'));
  assert.equal(cli('check_block', todo.id, '--old-value', 'false', '--new-value', 'true').code, 5, '이미 체크됨');
  assert.equal(ok(cli('get_blocks', todo.id)).blocks[0].checked, true);
  const added = ok(cli('add_block', '.', '--text', '추가한 줄', '--type', 'to_do'));
  assert.equal(added.type, 'to_do');
  ok(cli('delete_block', added.id));
  assert.equal(ok(cli('get_blocks', added.id)).blocks[0].alive, false);
  ok(cli('session_undo'));
  assert.notEqual(ok(cli('get_blocks', added.id)).blocks[0].alive, false);
});

test('댓글: 달기·답글·해결·목록', { skip }, () => {
  const d = ok(cli('add_comment', '.', '--text', '검토 부탁'));
  const r = ok(cli('reply_comment', d.id, '--text', '확인했습니다'));
  assert.notEqual(r.id, d.id, '답글 ID는 토론 ID가 아니라 새 댓글 ID');
  const wrong = cli('edit_comment', r.id, '--old-value', '다른 글', '--new-value', 'x');
  assert.deepEqual([wrong.code, wrong.body.error.current], [5, '확인했습니다']);
  assert.equal(cli('edit_comment', r.id, '--new-value', 'x').code, 2);
  const e = ok(cli('edit_comment', r.id, '--old-value', '확인했습니다', '--new-value', '확인했습니다 (고침)'));
  assert.equal(e.text, '확인했습니다 (고침)');
  ok(cli('resolve_comment', d.id, '--old-value', 'false', '--new-value', 'true'));
  const again = cli('resolve_comment', d.id, '--old-value', 'false', '--new-value', 'true');
  assert.deepEqual([again.code, again.body.error.current], [5, true]);
  let list = ok(cli('list_comments'));
  assert.equal(list[0].resolved, true);
  assert.equal(list[0].comments.length, 2);
  ok(cli('session_undo')); // 해결 표시 되돌리기
  ok(cli('session_undo')); // 답글 지우기
  list = ok(cli('list_comments'));
  assert.equal(list[0].resolved, false);
  assert.deepEqual(list[0].comments.map((c) => c.text), ['검토 부탁']);
  // 지우기: 없음·다름은 그대로, 맞으면 지운다
  const x = ok(cli('reply_comment', d.id, '--text', '지울 답글'));
  assert.equal(cli('delete_comment', x.id).body.error.current, '지울 답글');
  assert.equal(cli('delete_comment', x.id, '--old-value', '다른 글').code, 5);
  assert.equal(ok(cli('list_comments'))[0].comments.length, 2);
  ok(cli('delete_comment', x.id, '--old-value', '지울 답글'));
  assert.equal(ok(cli('list_comments'))[0].comments.length, 1);
  // 토론 전체: 댓글이 모두 같을 때만
  ok(cli('reply_comment', d.id, '--text', '답글'));
  const thread = cli('delete_discussion', d.id, '--old-value', '["검토 부탁"]');
  assert.deepEqual([thread.code, thread.body.error.current], [5, ['검토 부탁', '답글']]);
  ok(cli('delete_discussion', d.id, '--old-value', JSON.stringify(thread.body.error.current)));
  assert.equal(ok(cli('list_comments')).length, 0);
});

test('search', { skip }, () => {
  const hits = ok(cli('search_pages', 'CLI 시험'));
  assert.ok(hits.some((h) => h.page_id === pageId));
});

test('changes since: 다른 곳(사용자 화면)의 변경만 보인다', { skip }, async () => {
  ok(cli('list_changes')); // 시작 번호 기억 (처음이면)
  ok(cli('list_changes')); // 지금까지의 것 비우기
  ok(cli('add_block', '.', '--text', 'CLI가 쓴 줄'));
  const para = blocks.find((b) => b.type === 'text');
  const res = await api(`/api/blocks/${para.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ title: [['사용자 편집']] }),
  });
  assert.ok(res.ok);
  const d = ok(cli('list_changes'));
  assert.ok(d.changes.some((c) => c.block === para.id), JSON.stringify(d));
  assert.ok(d.changes.every((c) => c.block !== undefined));
  // CLI 자신의 변경은 걸러졌다 (--include-own이면 보인다)
});

test('changes watch: 외부 편집을 기다렸다 받는다', { skip }, async () => {
  const para = blocks.find((b) => b.type === 'text');
  const child = spawn(process.execPath, [bin, 'watch_changes', '--count', '1', '--wait', '10', '--server', base, '--json'], {
    env: cliEnv(),
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  const done = new Promise((r) => child.on('close', r));
  await new Promise((r) => setTimeout(r, 800));
  await api(`/api/blocks/${para.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ title: [['실시간 편집']] }),
  });
  const code = await done;
  assert.equal(code, 0, out);
  const lines = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].event, 'change');
  assert.equal(lines.at(-1).data.received, 1);
});

test('표·이미지 요약 및 changes --page .(중첩 표 행 편집 감지·다른 페이지 제외)', { skip }, async () => {
  const appended = ok(cli('append_markdown', '.', '--markdown', '| 항목 | 값 |\n|---|---|\n| 사과 | 10 |\n\n![샘플](/uploads/sample.png)'));
  assert.ok(appended.blocks.length >= 2);
  const listed = ok(cli('list_blocks', '.')).blocks;
  const row = listed.find((b) => b.type === 'table_row' && b.text === '사과 | 10');
  const img = listed.find((b) => b.type === 'image');
  assert.ok(row && Object.values(row.cells).includes('사과'), JSON.stringify(listed));
  assert.equal(img?.source, '/uploads/sample.png');
  assert.equal(img?.caption, '샘플');

  const other = ok(cli('create_page', '다른 페이지', '--markdown', '무관한 글'));
  const otherBlock = ok(cli('list_blocks', other.id)).blocks[0];
  ok(cli('list_changes', '--page-id', '.')); // 기준 갱신

  const colKey = Object.keys(row.cells)[0];
  await api(`/api/blocks/${otherBlock.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ title: [['다른 페이지 수정']] }),
  });
  await api(`/api/blocks/${row.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ properties: { [colKey]: [['배']] } }),
  });
  const since = ok(cli('list_changes', '--page-id', '.'));
  assert.ok(since.changes.some((c) => c.block === row.id), JSON.stringify(since));
  assert.ok(since.changes.every((c) => c.block !== otherBlock.id), JSON.stringify(since));

  const child = spawn(process.execPath, [bin, 'watch_changes', '--page-id', '.', '--count', '1', '--wait', '10', '--server', base, '--json'], {
    env: cliEnv(),
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  const done = new Promise((r) => child.on('close', r));
  await new Promise((r) => setTimeout(r, 800));
  await api(`/api/blocks/${row.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ properties: { [colKey]: [['포도']] } }),
  });
  assert.equal(await done, 0, out);
  const events = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(events[0].block, row.id);
});

test('db: 행 추가, --title·--set 수정, undo 복원 및 외부 편집 409 충돌', { skip }, async () => {
  const db = await api(`/api/pages/${pageId}/blocks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'collection_view',
      title: [['작업 DB']],
      format: {
        collection_schema: {
          title: { name: '이름', type: 'title' },
          t1: { name: '메모', type: 'text' },
          s1: { name: '상태', type: 'select', options: [{ id: 'o1', value: '진행' }, { id: 'o2', value: '완료' }] },
        },
        collection_views: [{ id: 'v1', type: 'table', name: '표' }],
      },
    }),
  }).then((r) => r.json());
  assert.ok(ok(cli('list_databases')).some((d) => d.id === db.id));

  const row = ok(cli('add_database_row', db.id, '--title', '첫 작업', '--set', '상태=진행'));
  assert.equal(cli('update_database_row', row.id, '--set', '이름=틀린방식').code, 2);
  const rich = [['굵은', [['b']]], [' 글']];
  assert.ok((await api(`/api/blocks/${row.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ properties: { t1: rich } }) })).ok);
  const none = cli('update_database_row', row.id, '--set', '상태=완료');
  assert.deepEqual([none.code, none.body.error.current], [2, { 상태: '진행' }]);
  const was = ok(cli('read_database', db.id)).rows[0].values;
  assert.equal(cli('update_database_row', row.id, '--old-value', '{"상태":"완료"}', '--new-value', '{"상태":"진행"}').code, 5);
  ok(cli('update_database_row', row.id, '--old-value', JSON.stringify(was), '--new-value', JSON.stringify({ ...was, 이름: '고친 작업', 상태: '완료' })));
  assert.deepEqual((await (await api(`/api/pages/${row.id}?blocks=false`)).json()).page.properties.t1, rich, '같은 값은 다시 쓰지 않아 서식이 남는다');

  let shown = ok(cli('read_database', db.id));
  assert.deepEqual(shown.rows[0].values, { 이름: '고친 작업', 메모: '굵은 글', 상태: '완료' });

  ok(cli('session_undo'));
  shown = ok(cli('read_database', db.id));
  assert.deepEqual(shown.rows[0].values, { 이름: '첫 작업', 메모: '굵은 글', 상태: '진행' });

  // 다시 고친 뒤 외부에서 값을 바꾸면 undo가 base_properties 불일치로 409(종료 5)로 멈춰 덮어쓰지 않는다
  ok(cli('update_database_row', row.id, '--old-value', '{"상태":"진행"}', '--new-value', '{"상태":"완료"}'));
  await api(`/api/blocks/${row.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' },
    body: JSON.stringify({ properties: { s1: [['o1']] } }),
  });
  const conflict = cli('session_undo');
  assert.equal(conflict.code, 5);
  assert.equal(conflict.body.error.code, 'conflict');
});

test('upload: 주소와 Markdown 조각', { skip }, () => {
  const f = path.join(tmp, 'note.txt');
  fs.writeFileSync(f, '안녕');
  const d = ok(cli('upload_file', f));
  assert.match(d.url, /^\/uploads\//);
  assert.equal(d.absolute_url, base + d.url);
  assert.match(d.markdown, /^\[note\.txt\]\(/);
});

test('없는 ID는 종료 코드 3', { skip }, () => {
  const r = cli('read_page', '00000000-0000-4000-8000-000000000000');
  assert.equal(r.code, 3);
  assert.equal(r.body.error.code, 'not_found');
});

test('page delete + undo', { skip }, () => {
  ok(cli('delete_block', pageId));
  assert.equal(cli('read_page', pageId).code, 3);
  ok(cli('session_undo'));
  ok(cli('read_page', pageId));
});

test('login / whoami / logout (로컬 모드는 토큰을 검사하지 않아 형식만 본다)', { skip: skip || (external ? '로컬 모드 서버에서만' : false) }, () => {
  const t = `mnt_${'c'.repeat(64)}`;
  assert.equal(cli('login', '--token', 'nope').code, 2);
  const d = ok(cli('login', '--token', t));
  assert.equal(d.token, maskToken(t));
  assert.ok(fs.readFileSync(path.join(tmp, 'credentials.json'), 'utf8').includes(t));
  const w = ok(cli('whoami'));
  assert.equal(w.token_source, path.join(tmp, 'credentials.json'));
  assert.equal(ok(cli('logout')).removed, true);
  assert.equal(ok(cli('whoami')).token, null);
});

test('에이전트 사용성: 구역 읽기·조건 검색·앞에 넣기·서식 보존 바꾸기·종류 바꾸기·블록 나눠 읽기·미해결 댓글·doctor', { skip }, () => {
  const p = ok(cli('create_page', '사용성 시험', '--markdown', '# 개요\n\n개요 문단 **굵은 글** 끝\n\n## 세부\n\n세부 문단\n\n# 부록\n\n부록 문단'));
  const child = ok(cli('create_page', '사용성 하위', '--parent-id', p.id));

  // page show --heading: 서버 MCP read_page와 같은 구역 (다음 같은 수준 제목 앞까지)
  const part = ok(cli('read_page', p.id, '--heading', '개요'));
  // markdown은 JSON 글이 아니라 Markdown 자체 (read_page의 구역 응답을 풀어서)
  assert.ok(part.markdown.startsWith('# 개요\n'), part.markdown);
  assert.equal(part.markdown, '# 개요\n\n개요 문단 **굵은 글** 끝\n\n## 세부\n\n세부 문단');
  assert.doesNotMatch(part.markdown, /부록 문단/);
  assert.equal(part.range.heading, '개요');
  assert.equal(part.blocks.length, 4);
  // --from·--to: 블록 범위
  const ids = ok(cli('list_blocks', p.id)).blocks;
  const sub = ok(cli('read_page', p.id, '--from-block', ids[2].id, '--to-block', ids[3].id));
  assert.equal(sub.markdown, '## 세부\n\n세부 문단');
  const missing = cli('read_page', p.id, '--heading', '없는 제목');
  assert.notEqual(missing.code, 0);
  assert.match(missing.body.error.message, /제목 목록/);

  // search: 조건·페이징 (서버가 거른 뒤 나눈다)
  const s = ok(cli('search_pages', '--parent-id', p.id, '--limit', '1'));
  assert.equal(s.total, 2, '이 페이지와 그 아래');
  assert.equal(s.hits.length, 1);
  assert.equal(s.has_more, true);
  const s2 = ok(cli('search_pages', '--parent-id', p.id, '--limit', '1', '--offset', String(s.next_offset)));
  assert.notEqual(s2.hits[0].page_id, s.hits[0].page_id);
  assert.equal(s2.has_more, false);
  assert.ok(ok(cli('search_pages', '사용성')).some((h) => h.page_id === child.id), '조건 없으면 예전 배열');

  // page append --before
  let list = ok(cli('list_blocks', p.id)).blocks;
  const appendix = list.find((b) => b.text === '부록');
  ok(cli('insert_markdown', p.id, '--markdown', '부록 앞 문단', '--before-id', appendix.id));
  list = ok(cli('list_blocks', p.id)).blocks;
  assert.equal(list[list.findIndex((b) => b.id === appendix.id) - 1].text, '부록 앞 문단');

  // block replace: 굵게 서식을 지키고 한 곳만, undo
  const para = list.find((b) => b.text.startsWith('개요 문단'));
  const r = ok(cli('replace_in_block', para.id, '--before-text', '굵은', '--replace-text', '진한'));
  assert.equal(r.text, '개요 문단 진한 글 끝');
  assert.match(ok(cli('read_page', p.id)).markdown, /\*\*진한 글\*\*/, '서식 보존');
  assert.equal(cli('replace_in_block', para.id, '--before-text', ' ', '--replace-text', '_').code, 2, '여러 곳이면 거부');
  ok(cli('session_undo'));
  assert.equal(ok(cli('get_blocks', para.id)).blocks[0].text, '개요 문단 굵은 글 끝');

  // block set-type + undo
  const t = ok(cli('set_block_type', para.id, '--old-value', 'text', '--type', 'quote'));
  assert.deepEqual([t.previous, t.type], ['text', 'quote']);
  assert.equal(ok(cli('get_blocks', para.id)).blocks[0].type, 'quote');
  ok(cli('session_undo'));
  assert.equal(ok(cli('get_blocks', para.id)).blocks[0].type, 'text');

  // block list --offset·--limit
  const all = ok(cli('list_blocks', p.id)).blocks;
  const pg = ok(cli('list_blocks', p.id, '--offset', '2', '--limit', '2'));
  assert.deepEqual(pg.blocks.map((b) => b.id), all.slice(2, 4).map((b) => b.id));
  assert.deepEqual([pg.total, pg.has_more, pg.next_offset], [all.length, true, 4]);

  // comment list --unresolved
  const open = ok(cli('add_comment', p.id, '--text', '열린 토론'));
  const done = ok(cli('add_comment', p.id, '--text', '닫을 토론'));
  ok(cli('resolve_comment', done.id, '--old-value', 'false', '--new-value', 'true'));
  assert.deepEqual(ok(cli('list_comments', p.id, '--unresolved-only', 'true')).map((d) => d.id), [open.id]);
  assert.equal(ok(cli('list_comments', p.id)).length, 2);

  // doctor: 로컬 모드는 인증이 필요 없다
  const doc = ok(cli('doctor'));
  assert.deepEqual([doc.ok, doc.network.ok, doc.auth.status], [true, true, token ? 'valid' : 'not_required']);
});

test('MCP와 같은 이름 (0.2.0): 블록 옮기기+undo·일괄 수정·휴지통·페이지 기록·변경 기다리기·Markdown 서식 쓰기', { skip }, async (t) => {
  const p = ok(cli('create_page', '이름 맞추기 시험', '--markdown', '첫째\n\n둘째\n\n셋째\n\n- [ ] 할 일'));
  const child = ok(cli('create_page', '지울 하위', '--parent-id', p.id));
  let list = ok(cli('list_blocks', p.id)).blocks;
  const [a, b, c] = ['첫째', '둘째', '셋째'].map((t) => list.find((x) => x.text === t).id);
  const order = () => ok(cli('list_blocks', p.id)).blocks.filter((x) => x.type === 'text').map((x) => x.text);

  // move_block: 셋째를 첫째 앞으로, undo면 원래 자리 (둘째 뒤)
  const moved = ok(cli('move_block', c, '--before-id', a));
  assert.equal(moved.id, c);
  assert.deepEqual(order(), ['셋째', '첫째', '둘째']);
  ok(cli('session_undo'));
  assert.deepEqual(order(), ['첫째', '둘째', '셋째']);
  assert.equal(cli('move_block', c).code, 2, '옮길 곳 없음');

  // batch_edit: 전부 검증한 뒤 적용, 틀린 항목이 있으면 아무것도 안 바뀜 (results를 오류에)
  const edits = JSON.stringify([
    { op: 'replace', block_id: a, oldValue: '첫', newValue: '1' },
    { op: 'set_type', block_id: b, oldValue: 'text', newValue: 'quote' },
  ]);
  const done = ok(cli('batch_edit', '--edits', edits));
  assert.equal(done.applied, 2);
  assert.equal(ok(cli('get_blocks', a)).blocks[0].text, '1째');
  assert.equal(ok(cli('get_blocks', b)).blocks[0].type, 'quote');
  const bad = cli('batch_edit', '--edits', JSON.stringify([{ op: 'replace', block_id: a, oldValue: '없는 글', newValue: 'x' }]));
  assert.equal(bad.code, 5);
  assert.deepEqual([bad.body.error.results[0].ok, bad.body.error.results[0].current], [false, '1째']);
  assert.equal(cli('batch_edit', '--edits', JSON.stringify([{ op: 'update_text', block_id: a, oldValue: '옛 글', newValue: 'x' }])).code, 5);
  assert.equal(cli('batch_edit', '--edits', JSON.stringify([{ op: 'delete', block_id: '00000000-0000-4000-8000-000000000000' }])).code, 9, '다른 검증 오류');
  assert.equal(cli('batch_edit', '--edits', JSON.stringify([{ op: 'replace', block_id: a, before_text: '1', replace_text: 'x' }, { op: 'set_type', block_id: b, type: 'text' }])).code, 2, '이전 값 없음');
  assert.equal(cli('batch_edit', '--edits', JSON.stringify([{ op: 'set_type', block_id: b, oldValue: 'text', newValue: 'header' }])).code, 5);
  assert.equal(ok(cli('get_blocks', a)).blocks[0].text, '1째', '틀린 일괄 수정은 아무것도 바꾸지 않는다');

  // update_block_text --markdown true / replace_in_block --replace-markdown true: 서식은 서버가 해석
  ok(cli('update_block_text', a, '--old-value', '1째', '--new-value', '**굵게** 첫째', '--markdown', 'true'));
  assert.match(ok(cli('read_page', p.id)).markdown, /\*\*굵게\*\* 첫째/);
  assert.equal(cli('update_block_text', a, '--old-value', '1째', '--new-value', 'x', '--markdown', 'true').code, 5);
  ok(cli('replace_in_block', c, '--before-text', '셋째', '--replace-text', '`코드` 셋째', '--replace-markdown', 'true'));
  assert.match(ok(cli('read_page', p.id)).markdown, /`코드` 셋째/);
  ok(cli('session_undo'));
  assert.equal(ok(cli('get_blocks', c)).blocks[0].text, '셋째', 'Markdown 바꾸기도 undo');

  // list_blocks --format markdown (MCP), check_block --checked true|false
  const md = ok(cli('list_blocks', p.id, '--format', 'markdown'));
  assert.ok(md.blocks.find((x) => x.id === a).markdown.includes('**굵게**'));
  const todo = list.find((x) => x.type === 'to_do').id;
  ok(cli('check_block', todo, '--old-value', 'false', '--new-value', 'true'));
  assert.equal(ok(cli('get_blocks', todo)).blocks[0].checked, true);
  ok(cli('check_block', todo, '--old-value', 'true', '--checked', 'false'));
  assert.equal(ok(cli('get_blocks', todo)).blocks[0].checked, false);

  // list_pages --parent-id·--offset, list_trash → restore_block
  const sub = ok(cli('list_pages', '--parent-id', p.id, '--offset', '0'));
  assert.deepEqual([sub.total, sub.pages[0].id], [1, child.id]);
  ok(cli('delete_block', child.id));
  const trash = ok(cli('list_trash', '--limit', '5'));
  assert.ok(trash.pages.some((x) => x.id === child.id), JSON.stringify(trash));
  ok(cli('restore_block', child.id));
  assert.ok(!ok(cli('list_trash')).pages.some((x) => x.id === child.id));

  // 페이지 기록 (토큰만으로 되는 범위): 목록 → 미리보기 → 있는 기록으로 되돌리기 → 되돌리기 전 기록(before)으로 다시.
  // 자동 기록은 10분에 한 번이라 방금 만든 페이지에는 첫 저장 전 기록만 있다. 되돌리면 아래 블록이 휴지통으로 가므로 따로 만든 페이지로 한다
  const q = ok(cli('create_page', '기록 E2E', '--markdown', '첫째\n\n둘째'));
  const [q1, q2] = ok(cli('list_blocks', q.id)).blocks.map((x) => x.id);
  ok(cli('update_block_text', q2, '--old-value', '둘째', '--new-value', '고친 둘째'));
  const auto = ok(cli('list_page_history', q.id)).snapshots;
  assert.ok(auto.length >= 1, '자동 기록이 없음');
  const old = auto.at(-1).id;
  const preview = (page, sid) => ok(cli('preview_page_history', page, '--snapshot-id', String(sid)));
  const was = preview(q.id, old).markdown;
  assert.doesNotMatch(was, /고친 둘째/);
  const back = ok(cli('restore_page_history', q.id, '--snapshot-id', String(old)));
  assert.equal(back.restored, old);
  assert.ok(ok(cli('list_page_history', q.id)).snapshots.some((x) => x.id === back.before), '되돌리기 전 상태가 기록됨');
  assert.doesNotMatch(ok(cli('read_page', q.id)).markdown, /고친 둘째/);
  const before = preview(q.id, back.before);
  assert.match(before.markdown, /첫째[^]*고친 둘째/);
  assert.ok(Object.values(before.diff_summary).some((n) => n >= 1), JSON.stringify(before.diff_summary));
  ok(cli('restore_page_history', q.id, '--snapshot-id', String(back.before)));
  assert.deepEqual(ok(cli('get_blocks', q1, q2)).blocks.map((x) => x.text), ['첫째', '고친 둘째']);
  assert.equal(cli('preview_page_history', q.id).code, 2, '--snapshot-id 필요');

  // 페이지 기록: 직접 저장 → 고침 → 미리보기 → 되돌리기. 직접 저장은 화면 로그인이 필요해 토큰이면 403이다
  const snap = await api(`/api/pages/${p.id}/history`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const noSnap = Boolean(token) && snap.status === 403;
  if (!noSnap) assert.ok(snap.ok, `기록 직접 저장 실패: HTTP ${snap.status}`);
  await t.test('직접 저장한 기록(manual)의 미리보기와 되돌리기', { skip: noSnap && '토큰으로는 페이지 기록을 직접 저장할 수 없음 (HTTP 403). 로컬 모드에서 시험' }, () => {
    ok(cli('update_block_text', b, '--expect', '둘째', '--text', '기록 뒤에 고침'));
    const hist = ok(cli('list_page_history', p.id));
    const sid = hist.snapshots.find((x) => x.reason === 'manual').id;
    const pv = preview(p.id, sid);
    assert.match(pv.markdown, /둘째/);
    assert.ok(pv.diff_summary.changed >= 1, JSON.stringify(pv.diff_summary));
    const rs = ok(cli('restore_page_history', p.id, '--snapshot-id', String(sid)));
    assert.equal(rs.restored, sid);
    assert.equal(ok(cli('get_blocks', b)).blocks[0].text, '둘째');
    assert.equal(cli('preview_page_history', p.id).code, 2, '--snapshot-id 필요');
  });

  // list_changes --wait-seconds: 다른 곳의 편집을 기다렸다 받는다
  ok(cli('list_changes'));
  ok(cli('list_changes'));
  setTimeout(() => api(`/api/blocks/${a}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ title: [['기다린 편집']] }),
  }), 700);
  const waited = await new Promise((resolve) => {
    const proc = spawn(process.execPath, [bin, 'list_changes', '--wait-seconds', '10', '--server', base, '--json'], {
      env: cliEnv(),
    });
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.on('close', (code) => resolve({ code, body: JSON.parse(out.trim().split('\n').at(-1)) }));
  });
  assert.equal(waited.code, 0);
  assert.ok(waited.body.data.changes.some((x) => x.block === a), JSON.stringify(waited.body));

  // resolve_comment --resolved false, list_comments --unresolved-only true
  const d = ok(cli('add_comment', p.id, '--text', '토론'));
  ok(cli('resolve_comment', d.id, '--old-value', 'false', '--new-value', 'true'));
  assert.equal(ok(cli('list_comments', p.id, '--unresolved-only', 'true')).length, 0);
  ok(cli('resolve_comment', d.id, '--old-value', 'true', '--resolved', 'false'));
  assert.equal(ok(cli('list_comments', p.id, '--unresolved-only', 'true')).length, 1);
});
