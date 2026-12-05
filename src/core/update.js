// 새 버전 알림: 하루 한 번 GitHub의 package.json 버전을 확인하고, 새 버전이 있으면 그 버전에 대해 한 번만 stderr로 알린다.
// - 자동 설치는 하지 않는다 (실행 중 코드가 바뀌면 작업이 깨질 수 있다). 업데이트 방법만 안내한다
// - 결과(--json)와 종료 코드는 건드리지 않는다. 실패·오프라인이면 조용히 넘어간다
// - 끄기: MYN_NO_UPDATE_CHECK=1. 상태 파일: MYN_UPDATE_STATE > ~/.mynotions/update.json
// - 보내는 것은 공개 저장소의 package.json을 읽는 GET 하나뿐이다 (사용자 정보·토큰 없음)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LATEST_URL = 'https://raw.githubusercontent.com/zaruous/myNotionCli/main/package.json';
export const DAY_MS = 24 * 60 * 60 * 1000;

export const updateStatePath = (env = process.env) => env.MYN_UPDATE_STATE || path.join(os.homedir(), '.mynotions', 'update.json');

/** a > b 인가 (x.y.z, 숫자만 비교) */
export function newer(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

function load(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; }
}

function save(file, state) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* 알림은 보조 기능: 저장 실패는 무시 */ }
}

/** 설치 방식에 맞는 업데이트 방법 */
export function howToUpdate(root) {
  const r = String(root || '').replace(/\\/g, '/');
  if (r.includes('/.claude/plugins/')) return 'Claude Code: /plugin 메뉴에서 mynotions-tools 마켓플레이스를 업데이트한 뒤 새 세션을 여세요';
  if (/\/\.codex\//.test(r) || r.includes('/codex/')) return 'Codex: codex plugin marketplace add zaruous/myNotionCli --ref main 후 codex plugin add mynotions@mynotions-tools';
  if (fs.existsSync(path.join(root || '', '.git'))) return `저장소에서 git pull (${root})`;
  return 'https://github.com/zaruous/myNotionCli 에서 새 버전을 받으세요';
}

/**
 * 알릴 글을 돌려준다 (없으면 null). 확인이 필요할 때만 네트워크를 쓴다 (하루 한 번).
 * 같은 새 버전은 하루에 한 번만 알린다.
 */
export async function checkForUpdate({ current, env = process.env, fetchImpl = globalThis.fetch, now = Date.now(), root, timeoutMs = 1500 } = {}) {
  if (/^(1|true|yes)$/i.test(String(env.MYN_NO_UPDATE_CHECK || ''))) return null;
  const file = updateStatePath(env);
  const state = load(file);
  if (!state.checked_at || now - state.checked_at >= DAY_MS || typeof state.latest !== 'string') {
    try {
      const res = await fetchImpl(env.MYN_UPDATE_URL || LATEST_URL, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'mynotions-cli' } });
      if (!res.ok) return null;
      const latest = (await res.json())?.version;
      if (typeof latest !== 'string') return null;
      state.latest = latest;
      state.checked_at = now;
      save(file, state);
    } catch {
      return null;
    }
  }
  if (!newer(state.latest, current)) return null;
  if (state.notified_version === state.latest && now - (state.notified_at || 0) < DAY_MS) return null;
  state.notified_version = state.latest;
  state.notified_at = now;
  save(file, state);
  return `ℹ mynotions 새 버전 ${state.latest}이 있습니다 (지금 ${current}). ${howToUpdate(root)}`;
}
