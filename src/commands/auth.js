// 로그인 명령: 토큰을 확인해 서버별로 저장 / 지우기 / 지금 쓰는 인증 보기
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { Client } from '../core/client.js';
import { CliError, EXIT, usage } from '../core/errors.js';
import { isTokenShape, maskToken } from '../core/credentials.js';
import { readStdin } from './common.js';

/** 브라우저로 주소 열기 (실패해도 조용히 넘어간다) */
function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref();
  } catch { /* 브라우저 없음 */ }
}

/** 화면에 보이지 않게 한 줄 입력받기 (안내는 stderr로, stdout은 결과만) */
function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    let muted = false;
    rl._writeToOutput = (s) => { if (!muted || s.includes('\n')) process.stderr.write(muted ? '\n' : s); };
    rl.question(question, (answer) => { rl.close(); resolve(answer.trim()); });
    muted = true;
  });
}

/** 토큰 확인: 401이면 무효, 403이면 토큰은 맞지만 기능 묶음·IP·외부 접근 설정 문제 */
export async function verifyToken(ctx, token) {
  const c = new Client({ server: ctx.server, token, tabId: ctx.session.data.tabId, timeoutMs: ctx.client.timeoutMs, fetchImpl: ctx.client.fetchImpl });
  try {
    await c.get('/api/changes');
    return { valid: true, warning: null };
  } catch (e) {
    if (e.status === 401) return { valid: false, warning: e.message };
    if (e.status === 403) return { valid: true, warning: `${e.message} (토큰은 맞습니다. 변경 알림을 쓰려면 pages_read를 허용하세요)` };
    throw e;
  }
}

/** 토큰으로 읽어 보는 기능 묶음 (바꾸지 않는 요청만). 쓰기 권한은 변경 없이 확인할 수 없어 보지 않는다 */
const PROBES = [
  ['pages_read', '/api/pages/tree'],
  ['search', '/api/search?q=&limit=1'],
  ['databases_read', '/api/databases'],
];

/**
 * 연결 진단 (#1): 인증 정보 유무, 네트워크 실패, 서버가 확인해 준 인증·권한 오류를 나눈다.
 * 결과에는 토큰 값을 넣지 않는다 (가린 앞뒤 글자만). 반환: { report, exit }
 */
export async function diagnose(ctx) {
  const report = {
    server: ctx.server,
    token: { present: Boolean(ctx.token), source: ctx.tokenSource, masked: maskToken(ctx.token) },
    network: null,
    authentication: null,
    auth: null,
    permissions: {},
    problems: [],
    ok: false,
  };
  const problem = (cause, message, hint, exit) => {
    report.problems.push({ cause, message, ...(hint ? { hint } : {}) });
    return exit;
  };
  // 1. 서버에 닿는가 (/getStatus는 인증 없이 열린다)
  try {
    const s = await ctx.client.get('/getStatus');
    report.network = { ok: true };
    report.authentication = s?.authentication ?? 'none';
  } catch (e) {
    if (e.code === 'network') {
      report.network = { ok: false, reason: e.message };
      return { report, exit: problem('network', e.message, e.hint, EXIT.NETWORK) };
    }
    report.network = { ok: true, status: e.status ?? null };
    report.authentication = 'unknown';
  }
  // 2. 인증 정보
  if (!ctx.token) {
    if (report.authentication === 'none') {
      report.auth = { status: 'not_required' };
      report.ok = true;
      return { report, exit: EXIT.OK };
    }
    report.auth = { status: 'missing' };
    return { report, exit: problem('missing_token', '인증 정보가 없습니다', '`mynotions login`으로 토큰을 저장하거나 MYN_TOKEN·MY_NOTIONS_TOKEN을 정하세요', EXIT.AUTH) };
  }
  // 3. 서버가 확인해 준 인증·권한
  for (const [name, path] of PROBES) {
    try {
      await ctx.client.get(path);
      report.permissions[name] = 'ok';
    } catch (e) {
      if (e.code === 'network') {
        report.permissions[name] = 'network';
        return { report, exit: problem('network', e.message, e.hint, EXIT.NETWORK) };
      }
      report.permissions[name] = e.status === 401 ? 'unauthorized' : e.status === 403 ? 'forbidden' : `error_${e.status ?? e.code}`;
    }
  }
  const values = Object.values(report.permissions);
  let exit = EXIT.OK;
  if (values.includes('unauthorized')) {
    report.auth = { status: 'invalid' };
    exit = problem('invalid_token', '서버가 토큰을 받지 않았습니다 (401)', '토큰이 폐기·만료됐는지 확인하고 새로 발급해 `mynotions login`으로 저장하세요', EXIT.AUTH);
  } else if (values.every((v) => v === 'forbidden')) {
    // 403만으로는 외부 접근 꺼짐·허용 IP 밖·기능 묶음 없음을 가를 근거가 없다
    report.auth = { status: 'forbidden', cause: 'undetermined' };
    exit = problem('forbidden', '토큰은 있지만 모든 읽기 요청이 403입니다 (원인 미확정)',
      '설정 → 권한 · 외부 접근 탭에서 ① 외부 접근이 켜져 있는지 ② 지금 IP가 허용 IP 안인지 ③ 토큰에 기능 묶음이 허용됐는지 확인하세요', EXIT.AUTH);
  } else {
    report.auth = { status: 'valid' };
    const denied = Object.entries(report.permissions).filter(([, v]) => v === 'forbidden').map(([k]) => k);
    if (denied.length) {
      exit = problem('feature_denied', `이 토큰에 허용되지 않은 기능 묶음: ${denied.join(', ')}`, '쓰려면 설정 → 권한 · 외부 접근 탭에서 이 묶음을 허용하세요', EXIT.AUTH);
    }
    const other = Object.entries(report.permissions).filter(([, v]) => v.startsWith('error_'));
    if (other.length && exit === EXIT.OK) exit = problem('server_error', `확인 중 오류: ${other.map(([k, v]) => `${k}=${v}`).join(', ')}`, undefined, EXIT.ERROR);
  }
  report.ok = exit === EXIT.OK;
  return { report, exit };
}

export default [
  {
    path: ['login'],
    options: { 'with-token': { type: 'boolean' }, 'no-browser': { type: 'boolean' }, 'no-verify': { type: 'boolean' } },
    usage: 'login [--token <토큰> | --with-token(표준 입력)] [--no-browser] [--no-verify]',
    summary: '개인 토큰을 확인해 이 서버용으로 저장 (이후 --token·MYN_TOKEN 없이 동작)',
    run: async (ctx, { opts }) => {
      let token = opts.token;
      if (!token && opts['with-token']) token = (await readStdin()).trim();
      if (!token) {
        if (!process.stdin.isTTY) throw usage('토큰을 주세요', '--token <토큰> 또는 echo <토큰> | mynotions login --with-token');
        if (!opts['no-browser']) openBrowser(ctx.server);
        process.stderr.write([
          `1. 브라우저에서 ${ctx.server} 에 로그인`,
          '2. 설정 → 권한 · 외부 접근 탭: 외부 접근을 켜고, 쓸 기능 묶음을 고른 뒤 토큰 발급',
          '3. 받은 mnt_… 토큰을 아래에 붙여 넣기 (화면에 보이지 않습니다)',
          '',
        ].join('\n'));
        token = await askHidden('토큰: ');
      }
      token = String(token).trim();
      if (!isTokenShape(token)) throw usage('토큰 모양이 아닙니다 (mnt_ + 64자리)', '웹 화면에서 발급한 값을 그대로 붙여 넣으세요');
      let warning = null;
      if (!opts['no-verify']) {
        const r = await verifyToken(ctx, token);
        if (!r.valid) throw new CliError('unauthorized', `저장하지 않았습니다: ${r.warning}`, { status: 401, exit: EXIT.AUTH, hint: '토큰이 폐기·만료됐는지 확인하고 새로 발급하세요' });
        warning = r.warning;
      }
      ctx.credentials.set(ctx.server, token);
      ctx.out.ok({ server: ctx.server, token: maskToken(token), file: ctx.credentials.file, warning },
        (x) => `로그인했습니다: ${x.server} (${x.token})\n저장 위치: ${x.file}${x.warning ? `\n⚠ ${x.warning}` : ''}`);
    },
  },
  {
    path: ['logout'],
    usage: 'logout',
    summary: '이 서버용으로 저장한 토큰을 지운다 (서버의 토큰 폐기는 웹 화면에서)',
    run: async (ctx) => {
      const removed = ctx.credentials.remove(ctx.server);
      ctx.out.ok({ server: ctx.server, removed }, (x) => (x.removed ? `저장한 토큰을 지웠습니다: ${x.server}` : `저장한 토큰이 없습니다: ${x.server}`));
    },
  },
  {
    path: ['whoami'],
    usage: 'whoami',
    summary: '지금 쓰는 인증 (서버, 토큰 출처, 유효한지)',
    run: async (ctx) => {
      const s = await ctx.client.get('/getStatus');
      const auth = s?.authentication ?? 'none';
      const data = { server: ctx.server, authentication: auth, token: maskToken(ctx.token), token_source: ctx.tokenSource, valid: null, warning: null };
      if (ctx.token) Object.assign(data, await verifyToken(ctx, ctx.token));
      else if (auth === 'none') data.valid = true;
      ctx.out.ok(data, (x) => [
        `서버       ${x.server} (인증 ${x.authentication})`,
        `토큰       ${x.token ? `${x.token} (${x.token_source})` : auth === 'none' ? '필요 없음 (로컬 모드)' : '없음 → mynotions login'}`,
        x.token ? `상태       ${x.valid ? '유효' : '무효 → mynotions login으로 다시 저장'}` : null,
        x.warning ? `⚠ ${x.warning}` : null,
      ].filter(Boolean).join('\n'));
    },
  },
  {
    path: ['doctor'],
    usage: 'doctor',
    summary: '연결 진단: 인증 정보 유무, 네트워크, 토큰 인증(401)·권한(403)을 나눠 알려 준다 (토큰 값은 출력하지 않음). 문제가 있으면 종료 코드 7(네트워크)·4(인증·권한)',
    note: '읽기 권한(pages_read·search·databases_read)만 확인합니다. 쓰기 권한은 바꾸지 않고는 확인할 수 없어 보지 않습니다',
    run: async (ctx) => {
      const { report, exit } = await diagnose(ctx);
      const mark = (v) => (v === 'ok' ? '✔' : '✖');
      ctx.out.ok(report, (r) => [
        `서버       ${r.server}`,
        `토큰       ${r.token.present ? `${r.token.masked} (${r.token.source})` : '없음'}`,
        `네트워크   ${r.network?.ok ? '✔ 연결됨' : `✖ ${r.network?.reason ?? '연결 안 됨'}`}${r.authentication ? ` (인증 ${r.authentication})` : ''}`,
        r.auth ? `인증       ${{ valid: '✔ 유효', not_required: '✔ 필요 없음 (로컬 모드)', missing: '✖ 인증 정보 없음', invalid: '✖ 무효 (401)', forbidden: '✖ 403 (원인 미확정)' }[r.auth.status] ?? r.auth.status}` : null,
        Object.keys(r.permissions).length ? `읽기 권한  ${Object.entries(r.permissions).map(([k, v]) => `${mark(v)} ${k}`).join('  ')}` : null,
        ...r.problems.map((p) => `\n✖ ${p.message}${p.hint ? `\n  → ${p.hint}` : ''}`),
        r.ok ? '\n✔ 문제 없음' : null,
      ].filter((x) => x !== null).join('\n'));
      return exit;
    },
  },
];
