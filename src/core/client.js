// My Notions REST API 호출. 서버 로직을 다시 만들지 않고 서버 API만 부른다 (서버의 /llms.txt가 계약서)
import { CliError, conflict, hiddenConflict, EXIT, fromHttp, usage } from './errors.js';
import { SseParser } from './sse.js';

/** 기본 서버 (운영). 개발할 때는 --server http://127.0.0.1:18899 처럼 바꾼다 */
export const DEFAULT_SERVER = 'https://kyj.taild9f5f3.ts.net';

/** 서버 주소: --server > 환경 변수 MYN_SERVER > 플러그인 설정(fallback) > 기본값 */
export function resolveServer(flag, env = process.env, fallback = null) {
  const s = String(flag || env.MYN_SERVER || fallback || DEFAULT_SERVER).trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/.test(s)) throw usage(`서버 주소는 http:// 또는 https://로 시작해야 합니다: ${s}`);
  return s;
}

/** 보조 토큰 환경 변수 (#6): 로컬 에이전트 스킬의 표준 이름. 서버별로 저장한 로그인이 없을 때만 쓴다 */
export const FALLBACK_TOKEN_ENV = 'MY_NOTIONS_TOKEN';

/**
 * 토큰과 출처. 순서: --token > MYN_TOKEN > (cli.js: 이 서버용으로 login한 토큰) > MY_NOTIONS_TOKEN
 * 여기서는 앞의 둘만 본다. MY_NOTIONS_TOKEN은 fallbackToken()으로 저장한 로그인 뒤에 본다
 */
export function resolveTokenSource(flag, env = process.env) {
  const f = String(flag || '').trim();
  if (f) return { token: f, source: '--token' };
  const v = String(env.MYN_TOKEN || '').trim();
  return v ? { token: v, source: 'MYN_TOKEN' } : { token: null, source: null };
}

/** 마지막 보조: MY_NOTIONS_TOKEN */
export function fallbackToken(env = process.env) {
  const v = String(env[FALLBACK_TOKEN_ENV] || '').trim();
  return v ? { token: v, source: FALLBACK_TOKEN_ENV } : { token: null, source: null };
}

/** 이전 값이 달라 바꾸지 않았다는 MCP 오류 (앞은 지금 규칙, 뒤는 v0.1.92까지의 글) */
const MCP_STALE = /^(oldValue가 지금 값과 달라|지금 값이 oldValue와 달라|그사이 행이 바뀌어|GitHub에서 이 댓글이 먼저 바뀌어|읽은 뒤에 다른 사람이|expect와 지금 글이 다릅니다|(oldValue|before_text)를 찾지 못했습니다)/;

/** 오류 글 끝의 지금 값(JSON) → { current: 비교한 값, latest?: 블록 }. 비교한 값은 종류·체크가 아니면 글이다 */
function staleDetails(text, op) {
  const m = /(?:블록|시도하세요|판단하세요|값): (.+)$/s.exec(text);
  if (!m) return undefined;
  try {
    const v = JSON.parse(m[1]);
    return v && typeof v === 'object' && v.id ? { current: op === 'set_type' ? v.type : op === 'check' ? v.checked : v.text, latest: v } : { current: v };
  } catch {
    return undefined;
  }
}

/** batch_edit 오류의 항목마다 지금 값을 붙이고, 실패한 까닭이 모두 이전 값 불일치인지 본다 (다른 검증 오류가 섞이면 false) */
function staleResults(results) {
  const failed = results.filter((r) => r?.ok === false && !/^앞 항목이 실패해/.test(r.error));
  const stale = (r) => r?.ok === false && MCP_STALE.test(r.error);
  return {
    allStale: failed.length > 0 && failed.every(stale),
    results: results.map((r) => (stale(r) ? { ...r, current: staleDetails(r.error, r.op)?.current } : r)),
  };
}

export const resolveToken = (flag, env = process.env) => resolveTokenSource(flag, env).token;

export class Client {
  constructor({ server, token = null, tabId = null, timeoutMs = 30000, fetchImpl = globalThis.fetch }) {
    this.server = server;
    this.token = token;
    this.tabId = tabId;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  headers(extra = {}) {
    const h = { Accept: 'application/json, text/plain;q=0.9', ...extra };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    // 서버 변경 알림에 실려 와서, changes watch가 이 CLI 세션의 변경을 거를 수 있다
    if (this.tabId) h['X-Tab-Id'] = this.tabId;
    return h;
  }

  networkError(e) {
    const reason = e?.name === 'TimeoutError' ? `${this.timeoutMs / 1000}초 안에 응답이 없습니다` : (e?.cause?.code || e?.message || String(e));
    return new CliError('network', `서버에 연결할 수 없습니다 (${this.server}): ${reason}`, {
      exit: EXIT.NETWORK,
      hint: '서버 주소(--server, 기본 운영 서버)와 네트워크(VPN·Tailscale)를 확인하세요',
    });
  }

  /** 요청 보내기. JSON 응답은 객체로, 그 밖(마크다운 등)은 문자열로, 204는 null */
  async request(method, path, { json, raw, contentType } = {}) {
    const extra = {};
    let body;
    if (raw !== undefined) {
      body = raw;
      extra['Content-Type'] = contentType || 'application/octet-stream';
    } else if (json !== undefined) {
      body = JSON.stringify(json);
      extra['Content-Type'] = 'application/json';
    }
    let res;
    try {
      res = await this.fetchImpl(this.server + path, {
        method,
        headers: this.headers(extra),
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw this.networkError(e);
    }
    const text = await res.text();
    let data = text;
    const type = res.headers.get('content-type') || '';
    if (text && type.includes('json')) {
      try { data = JSON.parse(text); } catch { /* JSON이 아닌 본문 */ }
    }
    if (!res.ok) throw fromHttp(res.status, data);
    return res.status === 204 || text === '' ? null : data;
  }

  /** 서버 MCP 도구 하나 부르기 (REST에 없는 구역 읽기 등, MCP와 결과를 맞출 때). 도구 오류는 CliError로 */
  async mcp(name, args = {}) {
    const r = await this.request('POST', '/mcp', { json: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
    if (r?.error) throw new CliError('mcp_error', `MCP ${name}: ${r.error.message || JSON.stringify(r.error)}`, { exit: EXIT.ERROR });
    const text = (r?.result?.content || []).map((c) => c?.text ?? '').join('');
    if (r?.result?.isError) {
      const denied = /접근을 허용하지 않았습니다/.test(text);
      // batch_edit 등은 오류도 {message, results} JSON 글로 준다: 메시지와 항목별 결과를 살린다
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { /* 평문 오류 */ }
      const message = (parsed && typeof parsed.message === 'string' && parsed.message) || text || `MCP ${name} 실패`;
      if (MCP_STALE.test(message) && /댓글 읽기 권한이 없어/.test(message.split('지금 값: ')[0])) throw hiddenConflict(message);
      if (MCP_STALE.test(message)) throw conflict(message, staleDetails(message));
      const { message: _m, ...rest } = parsed && typeof parsed === 'object' ? parsed : {};
      if (Array.isArray(rest.results)) {
        const { allStale, results } = staleResults(rest.results);
        rest.results = results;
        if (allStale) {
          const left = rest.not_rolled_back?.length ? '되돌리지 못한 항목(not_rolled_back)부터 확인하세요. ' : '';
          throw conflict(message, rest, `${left}항목마다 지금 값(error.results[].current)을 보고 고칠지 다시 판단하세요. 그래도 고쳐야 하면 그 값을 oldValue로, 새로 쓴 값을 newValue로 다시 보내세요`);
        }
      }
      throw new CliError(denied ? 'forbidden' : /^404\b|찾을 수 없|없습니다: [0-9a-f-]{36}|not found/i.test(message) ? 'not_found' : 'bad_request', message, {
        exit: denied ? EXIT.AUTH : /^404\b|찾을 수 없|not found/i.test(message) ? EXIT.NOT_FOUND : EXIT.BAD_REQUEST,
        hint: denied ? '설정 → 권한 · 외부 접근 탭에서 이 기능 묶음을 허용하세요' : undefined,
        details: Object.keys(rest).length ? rest : undefined,
      });
    }
    return text;
  }

  /**
   * 서버의 MCP 도구가 이 인자를 받는지 (tools/list). 이전 값을 서버가 직접 비교하는지 알아볼 때 쓴다.
   * 알 수 없으면(MCP 없음·권한 없음) false: 부르는 쪽이 CLI에서 비교한다
   */
  async toolTakes(name, param) {
    if (!this.tools) {
      try {
        const r = await this.request('POST', '/mcp', { json: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
        this.tools = r?.result?.tools || [];
      } catch (e) {
        if (e.exit === EXIT.NETWORK) throw e;
        this.tools = [];
      }
    }
    return Boolean(this.tools.find((t) => t.name === name)?.inputSchema?.properties?.[param]);
  }

  /** MCP 도구 결과를 JSON으로 (JSON이 아니면 글 그대로) */
  async mcpJson(name, args = {}) {
    const text = await this.mcp(name, args);
    try { return JSON.parse(text); } catch { return text; }
  }

  get(path) { return this.request('GET', path); }
  post(path, json) { return this.request('POST', path, { json: json ?? {} }); }
  patch(path, json) { return this.request('PATCH', path, { json }); }
  del(path, json) { return this.request('DELETE', path, { json }); }

  /** SSE 이벤트를 차례로 내보낸다. signal로 멈춘다 */
  async *events(path, { signal } = {}) {
    let res;
    try {
      res = await this.fetchImpl(this.server + path, { headers: this.headers({ Accept: 'text/event-stream' }), signal });
    } catch (e) {
      if (signal?.aborted) return;
      throw this.networkError(e);
    }
    if (!res.ok) throw fromHttp(res.status, await res.text());
    const parser = new SseParser();
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body) {
        for (const ev of parser.push(decoder.decode(chunk, { stream: true }))) yield ev;
      }
    } catch (e) {
      if (signal?.aborted) return;
      throw this.networkError(e);
    }
  }
}
