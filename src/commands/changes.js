// 변경 알림·업로드 명령. list_changes는 서버 MCP 도구 이름, watch_changes·upload_file은 CLI 전용
import fs from 'node:fs';
import path from 'node:path';
import { usage } from '../core/errors.js';
import { intOpt, pageOf, readNode } from './common.js';

const lastSeqOf = (ctx) => ctx.session.data.lastSeq[ctx.server] ?? null;
function setLastSeq(ctx, seq) {
  if (typeof seq === 'number') {
    ctx.session.data.lastSeq[ctx.server] = seq;
    ctx.dirty = true;
  }
}

/** 페이지와 그 안의 블록(중첩 블록·표 포함, 별도 하위 페이지 내부는 제외) ID 집합 */
async function pageScope(ctx, id) {
  const d = await readNode(ctx, id);
  return new Set([
    id,
    ...(d.descendants || [])
      .filter((b) => b.type !== 'page' && b.type !== 'collection_view')
      .map((b) => b.id),
  ]);
}

/** 이 페이지 범위에 속한 변경인가. 새로 생긴 하위 블록은 집합에 더해 손자 변경도 잡는다 */
function inScope(scope, c) {
  if (!scope) return true;
  if (scope.has(c.block) || (c.parent && scope.has(c.parent))) {
    if (!c.page) scope.add(c.block);
    return true;
  }
  return false;
}

const changeLine = (c) => `#${c.seq} 블록 ${c.block}${c.parent ? ` (부모 ${c.parent})` : ''}${c.page ? ' [페이지]' : ''}`;

/**
 * 실시간 알림을 받는다. 범위·자기 변경을 거른 변경마다 onChange, count건이거나 timeoutSec가 지나면 멈춘다.
 * 반환: { received, timedOut }
 */
async function streamChanges(ctx, { scope, includeOwn, count = Infinity, timeoutSec = 0, onChange, onReset }) {
  const ac = new AbortController();
  let timedOut = false;
  const timer = timeoutSec > 0 ? setTimeout(() => { timedOut = true; ac.abort(); }, timeoutSec * 1000) : null;
  const stop = () => ac.abort();
  process.once('SIGINT', stop);
  let received = 0;
  try {
    for await (const ev of ctx.client.events('/api/changes/stream', { signal: ac.signal })) {
      if (ev.event === 'reset') {
        onReset?.();
        continue;
      }
      if (ev.event !== 'change') continue;
      let c;
      try { c = JSON.parse(ev.data); } catch { continue; }
      setLastSeq(ctx, c.seq);
      if (!inScope(scope, c)) continue;
      if (!includeOwn && c.origin === ctx.session.data.tabId) continue;
      onChange?.(c);
      received += 1;
      if (received >= count) break;
    }
  } finally {
    if (timer) clearTimeout(timer);
    process.removeListener('SIGINT', stop);
    ac.abort();
  }
  return { received, timedOut };
}

/** since 뒤의 변경을 읽어 범위·자기 변경을 거른다 */
async function changesSince(ctx, since, page, includeOwn) {
  const r = await ctx.client.get(`/api/changes?since=${since}`);
  if (r.reset) return { seq: r.seq, reset: true, changes: [] };
  const all = r.changes || [];
  const scope = page && all.length ? await pageScope(ctx, page) : null;
  // 같은 응답 안에서 새로 생긴 블록의 하위 변경도 잡는다
  let grew = Boolean(scope);
  while (grew) {
    grew = false;
    for (const c of all) {
      if (!c.page && !scope.has(c.block) && c.parent && scope.has(c.parent)) {
        scope.add(c.block);
        grew = true;
      }
    }
  }
  const changes = all
    .filter((c) => inScope(scope, c))
    .filter((c) => includeOwn || c.origin !== ctx.session.data.tabId)
    .map(({ origin, ...c }) => c);
  return { seq: r.seq, changes };
}

export default [
  {
    path: ['list_changes'],
    mcp: 'list_changes',
    args: [{ name: 'since', optional: true }],
    options: { 'wait-seconds': { type: 'string' }, 'page-id': { type: 'string' }, 'include-own': { type: 'boolean' } },
    usage: 'list_changes [<since>] [--wait-seconds 0-30] [--page-id <page_id|.>] [--include-own]',
    summary: '마지막으로 본 뒤(또는 since 번호 뒤) 바뀐 블록 목록. 처음이면 지금 번호만 기억한다. --wait-seconds면 새 변경을 그만큼 기다린다',
    note: '--page-id·--include-own은 CLI 추가 기능 (이 CLI 세션의 변경은 기본으로 뺀다). 30초보다 오래 기다리려면 watch_changes',
    run: async (ctx, { args, opts }) => {
      const page = opts['page-id'] !== undefined ? pageOf(ctx, opts['page-id']) : null;
      const wait = intOpt(opts['wait-seconds'], 'wait-seconds', { min: 0, max: 30, def: 0 });
      const since = args.since !== undefined ? Number(args.since) : lastSeqOf(ctx);
      if (args.since !== undefined && (!Number.isInteger(since) || since < 0)) throw usage(`since는 0 이상의 정수여야 합니다: ${args.since}`);
      const includeOwn = Boolean(opts['include-own']);
      if (since === null) {
        const r = await ctx.client.get('/api/changes');
        setLastSeq(ctx, r.seq);
        ctx.out.ok({ seq: r.seq, changes: [], started: true }, (x) => `지금 변경 번호 ${x.seq}를 기억했습니다. 다음부터 이 뒤의 변경을 보여 줍니다`);
        return;
      }
      let r = await changesSince(ctx, since, page, includeOwn);
      if (!r.reset && !r.changes.length && wait > 0) {
        // 아직 없으면 실시간 알림으로 한 건을 기다린 뒤 다시 읽는다 (MCP wait_seconds와 같다)
        const scope = page ? await pageScope(ctx, page) : null;
        await streamChanges(ctx, { scope, includeOwn, count: 1, timeoutSec: wait });
        r = await changesSince(ctx, since, page, includeOwn);
      }
      setLastSeq(ctx, r.seq);
      if (r.reset) {
        ctx.out.ok(r, () => '보관 범위를 넘었거나 서버가 다시 시작됐습니다. 필요한 페이지를 다시 읽으세요');
        return;
      }
      ctx.out.ok(r, (x) => (x.changes.length ? x.changes.map(changeLine).join('\n') : `바뀐 것 없음 (번호 ${x.seq})`));
    },
  },
  {
    path: ['watch_changes'],
    options: { 'page-id': { type: 'string' }, count: { type: 'string' }, wait: { type: 'string' }, 'include-own': { type: 'boolean' } },
    usage: 'watch_changes [--page-id <page_id|.>] [--count N] [--wait 초] [--include-own]',
    summary: '(CLI 전용) 실시간 변경 알림을 기다린다 (사용자의 편집을 기다렸다 이어서 작업할 때). --json이면 한 줄에 하나',
    run: async (ctx, { opts }) => {
      const count = opts.count !== undefined ? Number(opts.count) : Infinity;
      if (opts.count !== undefined && (!Number.isInteger(count) || count < 1)) throw usage(`--count는 1 이상의 정수여야 합니다: ${opts.count}`);
      const timeoutSec = opts.wait !== undefined ? Number(opts.wait) : 0;
      if (opts.wait !== undefined && !(timeoutSec >= 0)) throw usage(`--wait는 0 이상의 초여야 합니다: ${opts.wait}`);
      const page = opts['page-id'] !== undefined ? pageOf(ctx, opts['page-id']) : null;
      const scope = page ? await pageScope(ctx, page) : null;
      const { received, timedOut } = await streamChanges(ctx, {
        scope,
        includeOwn: Boolean(opts['include-own']),
        count,
        timeoutSec,
        onReset: () => ctx.out.event({ event: 'reset' }, () => '⚠ 알림 일부를 놓쳤습니다. 필요한 페이지를 다시 읽으세요'),
        onChange: (c) => {
          const { origin, ...rest } = c;
          ctx.out.event({ event: 'change', ...rest }, changeLine);
        },
      });
      ctx.out.ok({ received, timed_out: timedOut, seq: lastSeqOf(ctx) }, (x) => `변경 ${x.received}건${x.timed_out ? ' (시간 초과로 멈춤)' : ''}`);
    },
  },
  {
    path: ['upload_file'],
    args: [{ name: 'file' }],
    options: { name: { type: 'string' } },
    usage: 'upload_file <파일> [--name <표시 이름>]',
    summary: '(CLI 전용) 파일·이미지 업로드 → 주소(url). 본문에는 append_markdown의 Markdown ![설명](url)로 넣는다',
    run: async (ctx, { args, opts }) => {
      let buf;
      try {
        buf = fs.readFileSync(args.file);
      } catch (e) {
        throw usage(`파일을 읽을 수 없습니다: ${args.file} (${e.code || e.message})`);
      }
      const name = opts.name || path.basename(args.file);
      const r = await ctx.client.request('POST', `/api/upload?name=${encodeURIComponent(name)}`, { raw: buf });
      const isImage = String(r?.mime || '').startsWith('image/');
      const absolute = /^https?:/.test(r.url) ? r.url : `${ctx.server}${r.url}`;
      const data = { ...r, absolute_url: absolute, markdown: isImage ? `![${r.name}](${r.url})` : `[${r.name}](${r.url})` };
      ctx.out.ok(data, (x) => `올렸습니다: ${x.url} (${x.size}바이트)\n본문에 넣기: ${x.markdown}`);
    },
  },
];
