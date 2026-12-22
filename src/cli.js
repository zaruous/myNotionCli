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
import history from './commands/history.js';
import auth from './commands/auth.js';
import plugin from './commands/plugin.js';
import { Credentials, credentialsPath } from './core/credentials.js';


export const VERSION = '0.3.0';
// 명령 이름은 서버 MCP 도구 이름 (CLI 전용 명령도 같은 snake_case). 옵션은 서버 필드 > MCP 매개변수 > 예전 CLI 순으로 이름을 맞춘다
export const COMMANDS = [...auth, ...plugin, ...pages, ...blocks, ...databases, ...comments, ...history, ...changes, ...sessionCmds];

/** 0.1.x 명령 이름 → 새 이름 (알 수 없는 명령일 때 안내) */
export const RENAMED = {
  search: 'search_pages', 'page list': 'list_pages', 'page show': 'read_page (블록 목록은 list_blocks)', 'page use': 'use_page',
  'page create': 'create_page', 'page append': 'append_markdown (--after·--before는 insert_markdown --after-id·--before-id)',
  'page rename': 'update_block_text <page_id> --old-value <지금 제목> --new-value <새 제목>', 'page move': 'move_page', 'page delete': 'delete_block', 'page backlinks': 'get_backlinks',
  'block list': 'list_blocks', 'block get': 'get_blocks', 'block set-text': 'update_block_text', 'block replace': 'replace_in_block',
  'block set-type': 'set_block_type', 'block check': 'check_block (--off는 --old-value true --new-value false)', 'block add': 'add_block', 'block delete': 'delete_block',
  'block restore': 'restore_block', 'db list': 'list_databases', 'db show': 'read_database', 'db add-row': 'add_database_row', 'db set': 'update_database_row',
  'comment list': 'list_comments (--unresolved는 --unresolved-only true)', 'comment add': 'add_comment', 'comment reply': 'reply_comment',
  'comment resolve': 'resolve_comment (--reopen은 --old-value true --new-value false)', 'comment edit': 'edit_comment', 'comment delete': 'delete_comment',
  'comment delete-thread': 'delete_discussion', 'changes since': 'list_changes', 'changes watch': 'watch_changes', upload: 'upload_file',
  'session status': 'session_status', 'session history': 'session_history', 'session undo': 'session_undo', 'session clear': 'session_clear',
  'plugin sync': 'plugin_sync',
};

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
    // 같은 일을 하는 서버 MCP 도구 (CLI 전용 명령은 null)
    mcp: c.mcp ?? null,
    usage: usageOf(c),
    summary: c.summary || '',
    ...(c.note ? { note: c.note } : {}),
    args: (c.args || []).map((a) => ({ name: a.name, required: !a.optional, variadic: Boolean(a.variadic) })),
    options: Object.entries(c.options || {}).map(([name, o]) => ({
      name: `--${name}`,
      type: o.type,
      multiple: Boolean(o.multiple),
      ...(o.short ? { short: `-${o.short}` } : {}),
      ...(o.required ? { required: true } : {}),
      ...(o.alias_of ? { alias_of: `--${o.alias_of}` } : {}),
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

/** 없앤 --force를 주면 바꾸지 않고 알려 준다 (명령마다 따로 두지 않고 실행 전에 한 번에) */
function rejectForce(argv) {
  const end = argv.indexOf('--');
  if ((end < 0 ? argv : argv.slice(0, end)).some((a) => a === '--force' || a.startsWith('--force='))) {
    throw usage('--force는 없어진 옵션이라 아무것도 바꾸지 않았습니다', '지금 값을 확인하고 그 값을 이전 값(--old-value)으로, 새 값을 --new-value로 보내세요 (지금 값이 이전 값과 같을 때만 고칩니다)');
  }
}

/** 예전 이름(alias_of) 옵션을 새 이름으로 옮긴다. 같은 값을 두 이름으로 함께 주면 사용법 오류 */
export function foldAliases(cmd, values) {
  const from = {};
  for (const [name, o] of Object.entries(cmd.options || {})) {
    if (!o.alias_of || values[name] === undefined) continue;
    if (values[o.alias_of] !== undefined) throw usage(`--${from[o.alias_of] || o.alias_of}와 --${name}는 같은 값이라 하나만 줍니다`);
    values[o.alias_of] = values[name];
    from[o.alias_of] = name;
    delete values[name];
  }
  return values;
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

export const GROUPS = [
  ['시작', ['login', 'logout', 'whoami', 'doctor', 'info']],
  ['찾기·읽기', ['search_pages', 'list_pages', 'read_page', 'list_blocks', 'get_blocks', 'get_backlinks']],
  ['페이지·블록 쓰기', ['use_page', 'create_page', 'append_markdown', 'insert_markdown', 'add_block', 'update_block_text', 'replace_in_block', 'move_block', 'set_block_type', 'batch_edit', 'check_block', 'move_page', 'delete_block', 'restore_block']],
  ['데이터베이스', ['list_databases', 'read_database', 'add_database_row', 'update_database_row']],
  ['댓글', ['list_comments', 'add_comment', 'reply_comment', 'resolve_comment', 'edit_comment', 'delete_comment', 'delete_discussion']],
  ['휴지통·페이지 기록', ['list_trash', 'list_page_history', 'preview_page_history', 'restore_page_history']],
  ['변경 알림·파일', ['list_changes', 'watch_changes', 'upload_file']],
  ['세션', ['session_status', 'session_history', 'session_undo', 'session_clear']],
];

const commandLines = (list) => list.map((c) => `  mynotions ${usageOf(c)}\n      ${c.summary || ''}`).join('\n');

/** help [<묶음 이름|명령>] — 묶음 이름(예: 댓글)이나 명령 이름 */
export function helpText(prefix) {
  if (prefix) {
    const group = GROUPS.find(([title]) => title === prefix || title.includes(prefix));
    const list = group ? COMMANDS.filter((c) => group[1].includes(c.path[0])) : COMMANDS.filter((c) => c.path[0] === prefix || c.path[0].includes(prefix));
    return list.length ? commandLines(list) : null;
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
    for (const name of heads) {
      const c = COMMANDS.find((x) => x.path[0] === name);
      if (c) lines.push(`  ${usageOf(c)}`, `      ${c.summary || ''}`);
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
    '  -h, --help         도움말 (명령 뒤에 붙이면 그 명령의 도움말, --json이면 인자·옵션 구조와 같은 MCP 도구 이름)',
    '',
    '이름 규칙: 명령은 서버 MCP 도구 이름과 같고(예: replace_in_block), 옵션은 MCP 매개변수 이름의 _를 -로 바꾼 것(예: --parent-id, oldValue는 --old-value).',
    '          MCP boolean은 값으로 줍니다(예: --new-value false). page_id 인자는 "."(현재 페이지, use_page)로 쓸 수 있습니다.',
    '',
    '고치기:   고치는 명령은 이전 값(--old-value, 읽은 지금 값)과 새 값(--new-value)이 둘 다 필요하고, 지금 값이 이전 값과 같을 때만 바꿉니다.',
    '          없거나 다르면 바꾸지 않고 지금 값을 error.current로 알려 줍니다. 값이 -로 시작하면 --old-value="- 글"처럼 =로 붙입니다.',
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
        if (text === null) throw usage(`알 수 없는 명령 묶음·명령: ${words[1]}`, `묶음: ${GROUPS.map(([t]) => t).join(', ')}`);
        out.ok(out.json ? { commands: COMMANDS.map(commandSchema) } : text, (t) => t);
        return EXIT.OK;
      }
      // 0.1.x 이름이면 새 이름을 알려 준다 (명령 이름을 MCP 도구 이름으로 바꿨다)
      const old = RENAMED[words.slice(0, 2).join(' ')] || RENAMED[words[0]];
      if (old) throw usage(`명령 이름이 바뀌었습니다: ${words.slice(0, RENAMED[words.slice(0, 2).join(' ')] ? 2 : 1).join(' ')} → ${old}`, '명령 이름은 서버 MCP 도구 이름과 같습니다. `mynotions help`로 목록을 보세요');
      const sub = helpText(words[0]);
      throw usage(`알 수 없는 명령: ${words.join(' ')}`, sub ? `비슷한 명령:\n${sub}` : '`mynotions help`로 명령 목록을 보세요');
    }
    const { cmd, rest } = found;
    rejectForce(rest);
    let parsed;
    try {
      parsed = parseArgs({ args: rest, options: { ...GLOBAL_OPTIONS, ...(cmd.options || {}) }, allowPositionals: true, strict: true });
    } catch (e) {
      const dash = /ambiguous/.test(e.message) ? '값이 -로 시작하면 =로 붙여 쓰세요 (예: --old-value="- 글"). ' : '';
      throw usage(e.message.replace(/\. To specify.*$/s, ''), `${dash}사용법: mynotions ${usageOf(cmd)}`);
    }
    const opts = parsed.values;
    out = new Output({ json: Boolean(opts.json), stdout, stderr });
    if (opts.help) {
      out.ok(out.json ? commandSchema(cmd) : `mynotions ${usageOf(cmd)}\n  ${cmd.summary || ''}${cmd.note ? `\n  ${cmd.note}` : ''}`, (t) => t);
      return EXIT.OK;
    }
    foldAliases(cmd, opts);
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
  // 새 버전 확인은 일반 명령에서 하지 않는다 (세션 시작 hook plugin_sync에서만, src/core/update.js)
  return run(argv);
}
