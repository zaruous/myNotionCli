// Claude Code 플러그인 연동: 플러그인 설정(서버 주소·토큰)을 CLI 로그인 파일에 맞춘다.
// hooks/hooks.json의 SessionStart에서 부른다. 표준 출력은 Claude 문맥에 들어가므로 아무것도 쓰지 않는다.
import { resolveServer } from '../core/client.js';
import { isTokenShape } from '../core/credentials.js';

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

export default [
  {
    path: ['plugin', 'sync'],
    usage: 'plugin sync',
    summary: '(플러그인 hook용) 플러그인 설정의 서버 주소·토큰을 로그인 파일에 맞춘다. 아무것도 출력하지 않는다',
    run: async (ctx) => {
      try {
        const changed = syncFromPlugin(ctx.credentials);
        if (ctx.out.json) ctx.out.ok({ changed });
      } catch (e) {
        process.stderr.write(`mynotions plugin sync: ${e.message}\n`);
      }
    },
  },
];
