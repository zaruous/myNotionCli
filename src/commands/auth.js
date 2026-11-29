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
];
