// E2E: 진짜 My Notions 서버(MYN_TEST_EXE, 또는 MYN_SERVER_REPO·옆 폴더 ../my_notions의 target/{release,debug}/my_notions)를 임시 DB·빈 포트로 띄우고 CLI를 프로세스로 실행한다.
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

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = process.env.MYN_SERVER_REPO || path.resolve(here, '..', '..', 'my_notions');
const bin = path.join(here, '..', 'bin', 'mynotions.js');
const exe = process.env.MYN_TEST_EXE || ['release', 'debug']
  .map((p) => path.join(repo, 'target', p, `my_notions${process.platform === 'win32' ? '.exe' : ''}`))
  .find((p) => fs.existsSync(p));

let server;
let base;
let tmp;
const skip = exe ? false : 'my_notions 바이너리가 없습니다 (cargo build)';

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

before(async () => {
  if (skip) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'myn-e2e-'));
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
  server?.kill();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** CLI 실행 → { code, body(JSON 봉투), stdout } */
function cli(...args) {
  const r = spawnSync(process.execPath, [bin, ...args, '--server', base, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, MYN_SESSION: path.join(tmp, 'session.json'), MYN_CREDENTIALS: path.join(tmp, 'credentials.json'), MYN_TOKEN: '', MYN_SERVER: '' },
  });
  const first = r.stdout.trim().split('\n').at(-1);
  let body = null;
  try { body = JSON.parse(first); } catch { /* 글 출력 */ }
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
  const d = ok(cli('page', 'create', 'CLI 시험 페이지', '--markdown', '# 제목\n\n첫 문단\n\n- [ ] 할 일', '--use'));
  pageId = d.id;
  assert.ok(d.blocks >= 3);
  const show = ok(cli('page', 'show'));
  assert.match(show.markdown, /첫 문단/);
  blocks = ok(cli('block', 'list', '.')).blocks;
  assert.ok(blocks.some((b) => b.type === 'to_do'));
});

test('block set-text: 기준이 맞으면 저장, 낡은 --expect는 409(종료 5)', { skip }, () => {
  const para = blocks.find((b) => b.text === '첫 문단');
  ok(cli('block', 'set-text', para.id, '고친 문단', '--expect', '첫 문단'));
  const stale = cli('block', 'set-text', para.id, '또 고침', '--expect', '첫 문단');
  assert.equal(stale.code, 5);
  assert.equal(stale.body.error.code, 'conflict');
  assert.equal(stale.body.error.latest.text, '고친 문단');
  // 되돌리기: 마지막 작업(set-text)을 되돌린다
  ok(cli('session', 'undo'));
  assert.equal(ok(cli('block', 'get', para.id))[0].text, '첫 문단');
});

test('block check / add / delete + undo(되살리기)', { skip }, () => {
  const todo = blocks.find((b) => b.type === 'to_do');
  ok(cli('block', 'check', todo.id));
  assert.equal(ok(cli('block', 'get', todo.id))[0].checked, true);
  const added = ok(cli('block', 'add', '.', '추가한 줄', '--type', 'to_do'));
  assert.equal(added.type, 'to_do');
  ok(cli('block', 'delete', added.id));
  assert.equal(ok(cli('block', 'get', added.id))[0].alive, false);
  ok(cli('session', 'undo'));
  assert.notEqual(ok(cli('block', 'get', added.id))[0].alive, false);
});

test('댓글: 달기·답글·해결·목록', { skip }, () => {
  const d = ok(cli('comment', 'add', '.', '검토 부탁'));
  const r = ok(cli('comment', 'reply', d.id, '확인했습니다'));
  assert.notEqual(r.id, d.id, '답글 ID는 토론 ID가 아니라 새 댓글 ID');
  const e = ok(cli('comment', 'edit', r.id, '확인했습니다 (고침)'));
  assert.equal(e.text, '확인했습니다 (고침)');
  ok(cli('comment', 'resolve', d.id));
  let list = ok(cli('comment', 'list'));
  assert.equal(list[0].resolved, true);
  assert.equal(list[0].comments.length, 2);
  ok(cli('session', 'undo')); // 해결 표시 되돌리기
  ok(cli('session', 'undo')); // 답글 지우기
  list = ok(cli('comment', 'list'));
  assert.equal(list[0].resolved, false);
  assert.deepEqual(list[0].comments.map((c) => c.text), ['검토 부탁']);
});

test('search', { skip }, () => {
  const hits = ok(cli('search', 'CLI 시험'));
  assert.ok(hits.some((h) => h.page_id === pageId));
});

test('changes since: 다른 곳(사용자 화면)의 변경만 보인다', { skip }, async () => {
  ok(cli('changes', 'since')); // 시작 번호 기억 (처음이면)
  ok(cli('changes', 'since')); // 지금까지의 것 비우기
  ok(cli('block', 'add', '.', 'CLI가 쓴 줄'));
  const para = blocks.find((b) => b.type === 'text');
  const res = await fetch(`${base}/api/blocks/${para.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ title: [['사용자 편집']] }),
  });
  assert.ok(res.ok);
  const d = ok(cli('changes', 'since'));
  assert.ok(d.changes.some((c) => c.block === para.id), JSON.stringify(d));
  assert.ok(d.changes.every((c) => c.block !== undefined));
  // CLI 자신의 변경은 걸러졌다 (--include-own이면 보인다)
});

test('changes watch: 외부 편집을 기다렸다 받는다', { skip }, async () => {
  const para = blocks.find((b) => b.type === 'text');
  const child = spawn(process.execPath, [bin, 'changes', 'watch', '--count', '1', '--wait', '10', '--server', base, '--json'], {
    env: { ...process.env, MYN_SESSION: path.join(tmp, 'session.json'), MYN_CREDENTIALS: path.join(tmp, 'credentials.json'), MYN_TOKEN: '' },
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  const done = new Promise((r) => child.on('close', r));
  await new Promise((r) => setTimeout(r, 800));
  await fetch(`${base}/api/blocks/${para.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ title: [['실시간 편집']] }),
  });
  const code = await done;
  assert.equal(code, 0, out);
  const lines = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].event, 'change');
  assert.equal(lines.at(-1).data.received, 1);
});

test('표·이미지 요약 및 changes --page .(중첩 표 행 편집 감지·다른 페이지 제외)', { skip }, async () => {
  const appended = ok(cli('page', 'append', '.', '--markdown', '| 항목 | 값 |\n|---|---|\n| 사과 | 10 |\n\n![샘플](/uploads/sample.png)'));
  assert.ok(appended.blocks.length >= 2);
  const listed = ok(cli('block', 'list', '.')).blocks;
  const row = listed.find((b) => b.type === 'table_row' && b.text === '사과 | 10');
  const img = listed.find((b) => b.type === 'image');
  assert.ok(row && Object.values(row.cells).includes('사과'), JSON.stringify(listed));
  assert.equal(img?.source, '/uploads/sample.png');
  assert.equal(img?.caption, '샘플');

  const other = ok(cli('page', 'create', '다른 페이지', '--markdown', '무관한 글'));
  const otherBlock = ok(cli('block', 'list', other.id)).blocks[0];
  ok(cli('changes', 'since', '--page', '.')); // 기준 갱신

  const colKey = Object.keys(row.cells)[0];
  await fetch(`${base}/api/blocks/${otherBlock.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ title: [['다른 페이지 수정']] }),
  });
  await fetch(`${base}/api/blocks/${row.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ properties: { [colKey]: [['배']] } }),
  });
  const since = ok(cli('changes', 'since', '--page', '.'));
  assert.ok(since.changes.some((c) => c.block === row.id), JSON.stringify(since));
  assert.ok(since.changes.every((c) => c.block !== otherBlock.id), JSON.stringify(since));

  const child = spawn(process.execPath, [bin, 'changes', 'watch', '--page', '.', '--count', '1', '--wait', '10', '--server', base, '--json'], {
    env: { ...process.env, MYN_SESSION: path.join(tmp, 'session.json'), MYN_CREDENTIALS: path.join(tmp, 'credentials.json'), MYN_TOKEN: '' },
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  const done = new Promise((r) => child.on('close', r));
  await new Promise((r) => setTimeout(r, 800));
  await fetch(`${base}/api/blocks/${row.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' }, body: JSON.stringify({ properties: { [colKey]: [['포도']] } }),
  });
  assert.equal(await done, 0, out);
  const events = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(events[0].block, row.id);
});

test('db: 행 추가, --title·--set 수정, undo 복원 및 외부 편집 409 충돌', { skip }, async () => {
  const created = await fetch(`${base}/api/pages/${pageId}/blocks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'collection_view',
      title: [['작업 DB']],
      format: {
        collection_schema: {
          title: { name: '이름', type: 'title' },
          s1: { name: '상태', type: 'select', options: [{ id: 'o1', value: '진행' }, { id: 'o2', value: '완료' }] },
        },
        collection_views: [{ id: 'v1', type: 'table', name: '표' }],
      },
    }),
  }).then((r) => r.json());
  assert.ok(ok(cli('db', 'list')).some((d) => d.id === created.id));

  const row = ok(cli('db', 'add-row', created.id, '--title', '첫 작업', '--set', '상태=진행'));
  assert.equal(cli('db', 'set', row.id, '--set', '이름=틀린방식').code, 2);
  ok(cli('db', 'set', row.id, '--title', '고친 작업', '--set', '상태=완료'));

  let shown = ok(cli('db', 'show', created.id));
  assert.deepEqual(shown.rows[0].values, { 이름: '고친 작업', 상태: '완료' });

  ok(cli('session', 'undo'));
  shown = ok(cli('db', 'show', created.id));
  assert.deepEqual(shown.rows[0].values, { 이름: '첫 작업', 상태: '진행' });

  // 다시 고친 뒤 외부에서 값을 바꾸면 undo가 base_properties 불일치로 409(종료 5)로 멈춰 덮어쓰지 않는다
  ok(cli('db', 'set', row.id, '--set', '상태=완료'));
  await fetch(`${base}/api/blocks/${row.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-Tab-Id': 'browser-tab' },
    body: JSON.stringify({ properties: { s1: [['o1']] } }),
  });
  const conflict = cli('session', 'undo');
  assert.equal(conflict.code, 5);
  assert.equal(conflict.body.error.code, 'conflict');
});

test('upload: 주소와 Markdown 조각', { skip }, () => {
  const f = path.join(tmp, 'note.txt');
  fs.writeFileSync(f, '안녕');
  const d = ok(cli('upload', f));
  assert.match(d.url, /^\/uploads\//);
  assert.equal(d.absolute_url, base + d.url);
  assert.match(d.markdown, /^\[note\.txt\]\(/);
});

test('없는 ID는 종료 코드 3', { skip }, () => {
  const r = cli('page', 'show', '00000000-0000-4000-8000-000000000000');
  assert.equal(r.code, 3);
  assert.equal(r.body.error.code, 'not_found');
});

test('page delete + undo', { skip }, () => {
  ok(cli('page', 'delete', pageId));
  assert.equal(cli('page', 'show', pageId).code, 3);
  ok(cli('session', 'undo'));
  ok(cli('page', 'show', pageId));
});

test('login / whoami / logout (로컬 모드는 토큰을 검사하지 않아 형식만 본다)', { skip }, () => {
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
