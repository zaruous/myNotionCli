// 변경 알림·업로드 명령
import fs from 'node:fs';
import path from 'node:path';
import { usage } from '../core/errors.js';
import { pageOf, readNode } from './common.js';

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

export default [
  {
    path: ['changes', 'since'],
    args: [{ name: 'seq', optional: true }],
    options: { page: { type: 'string' }, 'include-own': { type: 'boolean' } },
    usage: 'changes since [<번호>] [--page <페이지|.>] [--include-own]',
    summary: '마지막으로 본 뒤(또는 그 번호 뒤) 바뀐 블록 목록. 처음이면 지금 번호만 기억한다',
    run: async (ctx, { args, opts }) => {
      const page = opts.page !== undefined ? pageOf(ctx, opts.page) : null;
      const since = args.seq !== undefined ? Number(args.seq) : lastSeqOf(ctx);
      if (args.seq !== undefined && !Number.isInteger(since)) throw usage(`번호는 정수여야 합니다: ${args.seq}`);
      if (since === null) {
        const r = await ctx.client.get('/api/changes');
        setLastSeq(ctx, r.seq);
        ctx.out.ok({ seq: r.seq, changes: [], started: true }, (x) => `지금 변경 번호 ${x.seq}를 기억했습니다. 다음부터 이 뒤의 변경을 보여 줍니다`);
        return;
      }
      const r = await ctx.client.get(`/api/changes?since=${since}`);
      setLastSeq(ctx, r.seq);
      if (r.reset) {
        ctx.out.ok({ seq: r.seq, reset: true, changes: [] }, () => '보관 범위를 넘었거나 서버가 다시 시작됐습니다. 필요한 페이지를 다시 읽으세요');
        return;
      }
      const all = r.changes || [];
      const scope = page && all.length ? await pageScope(ctx, page) : null;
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
        .filter((c) => opts['include-own'] || c.origin !== ctx.session.data.tabId)
        .map(({ origin, ...c }) => c);
      ctx.out.ok({ seq: r.seq, changes }, (x) => (x.changes.length
        ? x.changes.map((c) => `#${c.seq} 블록 ${c.block}${c.parent ? ` (부모 ${c.parent})` : ''}${c.page ? ' [페이지]' : ''}`).join('\n')
        : `바뀐 것 없음 (번호 ${x.seq})`));
    },
  },
  {
    path: ['changes', 'watch'],
    options: { page: { type: 'string' }, count: { type: 'string' }, wait: { type: 'string' }, 'include-own': { type: 'boolean' } },
    usage: 'changes watch [--page <페이지|.>] [--count N] [--wait 초] [--include-own]',
    summary: '실시간 변경 알림을 기다린다 (사용자의 편집을 기다렸다 이어서 작업할 때). --json이면 한 줄에 하나',
    run: async (ctx, { opts }) => {
      const count = opts.count !== undefined ? Number(opts.count) : Infinity;
      if (opts.count !== undefined && (!Number.isInteger(count) || count < 1)) throw usage(`--count는 1 이상의 정수여야 합니다: ${opts.count}`);
      const timeoutSec = opts.wait !== undefined ? Number(opts.wait) : 0;
      if (opts.wait !== undefined && !(timeoutSec >= 0)) throw usage(`--wait는 0 이상의 초여야 합니다: ${opts.wait}`);
      const page = opts.page !== undefined ? pageOf(ctx, opts.page) : null;
      const scope = page ? await pageScope(ctx, page) : null;
      const ac = new AbortController();
      let timedOut = false;
      const timer = timeoutSec > 0 ? setTimeout(() => { timedOut = true; ac.abort(); }, timeoutSec * 1000) : null;
      const stop = () => ac.abort();
      process.once('SIGINT', stop);
      let received = 0;
      try {
        for await (const ev of ctx.client.events('/api/changes/stream', { signal: ac.signal })) {
          if (ev.event === 'reset') {
            ctx.out.event({ event: 'reset' }, () => '⚠ 알림 일부를 놓쳤습니다. 필요한 페이지를 다시 읽으세요');
            continue;
          }
          if (ev.event !== 'change') continue;
          let c;
          try { c = JSON.parse(ev.data); } catch { continue; }
          setLastSeq(ctx, c.seq);
          if (!inScope(scope, c)) continue;
          if (!opts['include-own'] && c.origin === ctx.session.data.tabId) continue;
          const { origin, ...rest } = c;
          ctx.out.event({ event: 'change', ...rest }, (x) => `#${x.seq} 블록 ${x.block}${x.parent ? ` (부모 ${x.parent})` : ''}${x.page ? ' [페이지]' : ''}`);
          received += 1;
          if (received >= count) break;
        }
      } finally {
        if (timer) clearTimeout(timer);
        process.removeListener('SIGINT', stop);
        ac.abort();
      }
      ctx.out.ok({ received, timed_out: timedOut, seq: lastSeqOf(ctx) }, (x) => `변경 ${x.received}건${x.timed_out ? ' (시간 초과로 멈춤)' : ''}`);
    },
  },
  {
    path: ['upload'],
    args: [{ name: 'file' }],
    options: { name: { type: 'string' } },
    usage: 'upload <파일> [--name <표시 이름>]',
    summary: '파일·이미지 업로드 → 주소(url). 본문에는 page append의 Markdown ![설명](url)로 넣는다',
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
