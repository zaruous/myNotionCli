// mynotions CLI 진입점: 명령 찾기 → 인자 해석 → 실행 → 세션 저장. 명령이 없고 터미널이면 REPL.
import readline from 'node:readline';
import { parseArgs } from 'node:util';
import { Client, DEFAULT_SERVER, fallbackToken, resolveServer, resolveTokenSource } from './core/client.js';
import { CliError, EXIT, usage } from './core/errors.js';
import { Session, sessionPath } from './core/session.js';
import { Output } from './utils/output.js';
import pages from './commands/pages.js';
import blocks from './commands/blocks.js';
import databases from './commands/databases.js';
import comments from './commands/comments.js';
import changes from './commands/changes.js';
import sessionCmds from './commands/session.js';
import auth from './commands/auth.js';
import plugin from './commands/plugin.js';
import { Credentials, credentialsPath } from './core/credentials.js';

export const VERSION = '0.1.5';
export const COMMANDS = [...auth, ...plugin, ...pages, ...blocks, ...databases, ...comments, ...changes, ...sessionCmds];

/** 모든 명령에 붙일 수 있는 옵션 */
export const GLOBAL_OPTIONS = {
  server: { type: 'string' },
  token: { type: 'string' },
  json: { type: 'boolean' },
  session: { type: 'string' },
  timeout: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
};
const VALUE_FLAGS = new Set(Object.entries(GLOBAL_OPTIONS).filter(([, o]) => o.type === 'string').map(([k]) => `--${k}`));

const usageOf = (c) => c.usage || c.path.join(' ');

/** 명령 하나의 구조 정보 (`<명령> --help --json`, #6): 에이전트가 인자·옵션의 타입과 필수 여부를 읽는다 */
export function commandSchema(c) {
  return {
    command: c.path.join(' '),
    usage: usageOf(c),
    summary: c.summary || '',
    ...(c.note ? { note: c.note } : {}),
    args: (c.args || []).map((a) => ({ name: a.name, required: !a.optional, variadic: Boolean(a.variadic) })),
    options: Object.entries(c.options || {}).map(([name, o]) => ({
      name: `--${name}`,
      type: o.type,
      multiple: Boolean(o.multiple),
      ...(o.short ? { short: `-${o.short}` } : {}),
    })),
    global_options: Object.entries(GLOBAL_OPTIONS).map(([name, o]) => ({ name: `--${name}`, type: o.type })),
  };
}

/** 앞쪽의 낱말(옵션 아닌 것)로 가장 길게 맞는 명령을 찾는다. 전역 값 옵션의 값은 건너뛴다 */
export function findCommand(argv) {
  const words = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--') break;
    if (a.startsWith('-')) {
      if (VALUE_FLAGS.has(a)) i += 1;
      continue;
    }
    words.push({ word: a, index: i });
    if (words.length >= 2) break;
  }
  for (const n of [2, 1]) {
    if (words.length < n) continue;
    const key = words.slice(0, n).map((w) => w.word);
    const cmd = COMMANDS.find((c) => c.path.length === n && c.path.every((p, j) => p === key[j]));
    if (cmd) {
      const rest = argv.filter((_, i) => !words.slice(0, n).some((w) => w.index === i));
      return { cmd, rest };
    }
  }
  return { cmd: null, words: words.map((w) => w.word) };
}

/** 위치 인자를 명령의 args 정의에 맞춘다 */
export function bindArgs(cmd, positionals) {
  const defs = cmd.args || [];
  const args = {};
  let i = 0;
  for (const d of defs) {
    if (d.variadic) {
      args[d.name] = positionals.slice(i);
      if (!args[d.name].length && !d.optional) throw usage(`<${d.name}>가 필요합니다`, `사용법: mynotions ${usageOf(cmd)}`);
      i = positionals.length;
    } else if (i < positionals.length) {
      args[d.name] = positionals[i];
      i += 1;
    } else if (!d.optional) {
      throw usage(`<${d.name}>가 필요합니다`, `사용법: mynotions ${usageOf(cmd)}`);
    }
  }
  if (i < positionals.length) throw usage(`인자가 너무 많습니다: ${positionals.slice(i).join(' ')}`, `사용법: mynotions ${usageOf(cmd)}`);
  return args;
}

const GROUPS = [
  ['시작', ['login', 'logout', 'whoami', 'doctor', 'info', 'search']],
  ['페이지', ['page']],
  ['블록', ['block']],
  ['데이터베이스', ['db']],
  ['댓글', ['comment']],
  ['변경 알림·파일', ['changes', 'upload']],
  ['세션', ['session']],
];

export function helpText(prefix) {
  if (prefix) {
    const list = COMMANDS.filter((c) => c.path[0] === prefix);
    if (!list.length) return null;
    return list.map((c) => `  mynotions ${usageOf(c)}\n      ${c.summary || ''}`).join('\n');
  }
  const lines = [
    `mynotions ${VERSION} — My Notions를 명령줄(과 LLM 에이전트)에서 다루는 CLI`,
    '',
    '사용법: mynotions [전역 옵션] <명령> [인자] [옵션]',
    '        mynotions            (터미널에서 인자 없이 → 대화형 REPL)',
    '',
  ];
  for (const [title, heads] of GROUPS) {
    lines.push(`${title}:`);
    for (const c of COMMANDS.filter((x) => heads.includes(x.path[0]))) {
      lines.push(`  ${usageOf(c)}`, `      ${c.summary || ''}`);
    }
    lines.push('');
  }
  lines.push(
    '전역 옵션:',
    `  --server <주소>    서버 (기본 ${DEFAULT_SERVER}, 환경 변수 MYN_SERVER). 개발: --server http://127.0.0.1:18899`,
    '  --token <토큰>     API 토큰 mnt_… (없으면 MYN_TOKEN → `mynotions login`으로 이 서버용으로 저장한 토큰 → MY_NOTIONS_TOKEN).',
    '                     명령줄 인자는 프로세스 목록에 보이므로 환경 변수나 `login --with-token`을 권장',
    '  --json             결과를 {"ok":true,"data":…} / {"ok":false,"error":…} 한 줄 JSON으로',
    '  --session <파일>   세션 파일 (기본 ~/.mynotions/session.json, 환경 변수 MYN_SESSION)',
    '  --timeout <초>     요청 시간 제한 (기본 30)',
    '  -h, --help         도움말 (명령 뒤에 붙이면 그 명령의 도움말)',
    '',
    '종료 코드: 0 성공, 1 오류, 2 사용법, 3 없음(404), 4 인증·권한, 5 충돌(409), 6 잠김(423), 7 네트워크, 8 서버(5xx), 9 잘못된 요청(400·413)',
  );
  return lines.join('\n');
}

/** 한 번의 명령 실행. 종료 코드를 돌려준다 */
export async function run(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, fetchImpl, state } = {}) {
  const jsonGuess = argv.includes('--json');
  let out = new Output({ json: jsonGuess, stdout, stderr });
  try {
    const found = findCommand(argv);
    if (!found.cmd) {
      const { values } = parseArgs({ args: argv, options: GLOBAL_OPTIONS, allowPositionals: true, strict: false });
      if (values.version) {
        out.ok({ version: VERSION }, (x) => x.version);
        return EXIT.OK;
      }
      const words = found.words;
      if (words[0] === 'help' || (!words.length && values.help) || !words.length) {
        const text = helpText(words[0] === 'help' ? words[1] : undefined);
        if (text === null) throw usage(`알 수 없는 명령 묶음: ${words[1]}`);
        out.ok(out.json ? { commands: COMMANDS.map(commandSchema) } : text, (t) => t);
        return EXIT.OK;
      }
      const sub = helpText(words[0]);
      throw usage(`알 수 없는 명령: ${words.join(' ')}`, sub ? `이 묶음의 명령:\n${sub}` : '`mynotions help`로 명령 목록을 보세요');
    }
    const { cmd, rest } = found;
    let parsed;
    try {
      parsed = parseArgs({ args: rest, options: { ...GLOBAL_OPTIONS, ...(cmd.options || {}) }, allowPositionals: true, strict: true });
    } catch (e) {
      throw usage(e.message.replace(/\. To specify.*$/s, ''), `사용법: mynotions ${usageOf(cmd)}`);
    }
    const opts = parsed.values;
    out = new Output({ json: Boolean(opts.json), stdout, stderr });
    if (opts.help) {
      out.ok(out.json ? commandSchema(cmd) : `mynotions ${usageOf(cmd)}\n  ${cmd.summary || ''}${cmd.note ? `\n  ${cmd.note}` : ''}`, (t) => t);
      return EXIT.OK;
    }
    const args = bindArgs(cmd, parsed.positionals);

    const credentials = Credentials.load(credentialsPath(env));
    const server = resolveServer(opts.server, env, credentials.data.default_server);
    let { token, source: tokenSource } = resolveTokenSource(opts.token, env);
    if (!token && cmd.path[0] !== 'login') {
      token = credentials.get(server);
      if (token) tokenSource = credentials.file;
      // 이 서버용 로그인도 없으면 로컬 에이전트 스킬의 MY_NOTIONS_TOKEN (#6)
      if (!token) ({ token, source: tokenSource } = fallbackToken(env));
    }
    const session = state?.session || Session.load(sessionPath(opts.session, env));
    const timeoutSec = opts.timeout !== undefined ? Number(opts.timeout) : 30;
    if (!(timeoutSec > 0)) throw usage(`--timeout은 양수(초)여야 합니다: ${opts.timeout}`);
    const client = new Client({ server, token, tabId: session.data.tabId, timeoutMs: timeoutSec * 1000, fetchImpl });
    const ctx = { client, session, out, server, token, tokenSource, credentials, dirty: false };
    let code;
    try {
      // 결과는 찍었지만 종료 코드로 상태를 알릴 명령(doctor)은 숫자를 돌려준다
      code = await cmd.run(ctx, { args, opts });
    } finally {
      if (ctx.dirty) session.save();
    }
    return typeof code === 'number' ? code : EXIT.OK;
  } catch (e) {
    if (!(e instanceof CliError) && process.env.MYN_DEBUG) stderr.write(`${e.stack}\n`);
    return out.fail(e);
  }
}

/** 따옴표를 지키며 한 줄을 낱말로 나눈다 ('…', "…", \ 이스케이프) */
export function splitLine(line) {
  const words = [];
  let cur = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) words.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
    }
  }
  if (quote) throw usage('따옴표가 닫히지 않았습니다');
  if (has || cur) words.push(cur);
  return words;
}

/** 대화형: 전역 옵션(--server 등)은 시작할 때 준 것을 매 줄에 붙인다 */
export async function repl(globalArgv, { env = process.env } = {}) {
  const session = Session.load(sessionPath(parseArgs({ args: globalArgv, options: GLOBAL_OPTIONS, strict: false }).values.session, env));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const server = resolveServer(parseArgs({ args: globalArgv, options: GLOBAL_OPTIONS, strict: false }).values.server, env, Credentials.load(credentialsPath(env)).data.default_server);
  process.stdout.write(`mynotions ${VERSION} — ${server}\n'help'로 명령 목록, 'exit'로 끝내기\n`);
  const prompt = () => {
    const p = session.data.currentPage;
    rl.setPrompt(`mynotions${p ? ` [${p.slice(0, 8)}]` : ''}> `);
    rl.prompt();
  };
  prompt();
  for await (const line of rl) {
    const t = line.trim();
    if (t === 'exit' || t === 'quit') break;
    if (t) {
      try {
        const words = splitLine(t);
        await run([...globalArgv, ...words], { env, state: { session } });
      } catch (e) {
        process.stderr.write(`오류: ${e.message}\n`);
      }
    }
    prompt();
  }
  rl.close();
  return EXIT.OK;
}

export async function main(argv) {
  const f = findCommand(argv);
  const asksHelp = argv.some((a) => ['-h', '--help', '--version'].includes(a));
  if (!f.cmd && !f.words.length && !asksHelp && process.stdin.isTTY && process.stdout.isTTY) {
    return repl(argv);
  }
  return run(argv);
}
