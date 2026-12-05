// Claude Code 플러그인 연동: 플러그인 설정(서버 주소·토큰)을 CLI 로그인 파일에 맞춘다.
// hooks/hooks.json의 SessionStart에서 부른다 (LLM 세션을 시작할 때 한 번). 표준 출력은 Claude 문맥에 들어가므로
// 새 버전 알림 한 줄 말고는 아무것도 쓰지 않는다. 세션 시작을 늦추지 않도록 네트워크를 기다리지 않는다.
import { fileURLToPath } from 'node:url';
import { resolveServer } from '../core/client.js';
import { isTokenShape } from '../core/credentials.js';
import { refreshDue, refreshLatest, sessionNotice, spawnRefresh } from '../core/update.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BIN = fileURLToPath(new URL('../../bin/mynotions.js', import.meta.url));

/** 플러그인 설정 → 로그인 파일. 바뀐 것이 있을 때만 저장한다. 실패해도 세션 시작을 막지 않는다 */
export function syncFromPlugin(credentials, env = process.env) {
  const changed = [];
  let server = null;
  try {
    if (env.CLAUDE_PLUGIN_OPTION_SERVER) server = resolveServer(env.CLAUDE_PLUGIN_OPTION_SERVER, {});
  } catch { /* 잘못된 주소는 무시 */ }
  if (server && credentials.data.default_server !== server) {
    credentials.data.default_server = server;
    changed.push('server');
  }
  const token = String(env.CLAUDE_PLUGIN_OPTION_API_TOKEN || '').trim();
  const target = server || credentials.data.default_server;
  if (target && isTokenShape(token) && credentials.get(target) !== token) {
    credentials.data.servers[target] = { token, saved_at: new Date().toISOString(), from: 'plugin' };
    changed.push('token');
  }
  if (changed.length) credentials.save();
  return changed;
}

/**
 * 세션 시작의 새 버전 알림: 저장된 결과만 읽어 알릴 글을 돌려주고(네트워크 없음),
 * 하루가 지났으면 확인을 분리된 백그라운드 프로세스로 맡긴다 (기다리지 않는다)
 */
export async function sessionUpdate(env = process.env, { spawnImpl = spawnRefresh } = {}) {
  let notice = null;
  try {
    const { VERSION } = await import('../cli.js'); // cli.js가 이 파일을 불러오므로 실행할 때 가져온다
    notice = sessionNotice({ current: VERSION, env, root: ROOT });
    if (refreshDue({ env })) spawnImpl(BIN, env);
  } catch { /* 알림은 보조 기능: 세션 시작을 막지 않는다 */ }
  return notice;
}

export default [
  {
    path: ['plugin_sync'],
    usage: 'plugin_sync',
    summary: '(플러그인 SessionStart hook용) 플러그인 설정의 서버 주소·토큰을 로그인 파일에 맞춘다. 새 버전이 있을 때만 한 줄 알린다',
    run: async (ctx) => {
      try {
        const changed = syncFromPlugin(ctx.credentials);
        const notice = await sessionUpdate();
        if (ctx.out.json) ctx.out.ok({ changed, notice });
        else if (notice) ctx.out.line(notice);
      } catch (e) {
        process.stderr.write(`mynotions plugin_sync: ${e.message}\n`);
      }
    },
  },
  {
    path: ['update_check'],
    usage: 'update_check',
    summary: '(내부용) 최신 버전을 받아 ~/.mynotions/update.json에 저장한다. plugin_sync가 백그라운드로 띄운다. 아무것도 출력하지 않는다',
    run: async () => {
      await refreshLatest();
    },
  },
];
