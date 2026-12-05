// 새 버전 알림: LLM 세션을 시작할 때(SessionStart hook = plugin_sync) 딱 한 번만.
// - 세션 시작에서는 네트워크를 쓰지 않는다: 저장해 둔 확인 결과(update.json)만 읽어 새 버전이 있을 때 한 줄을 돌려준다
// - 최신 버전은 분리된 백그라운드 프로세스(update_check)가 하루 한 번 받아 저장한다. 세션 시작은 그 프로세스를 기다리지 않는다
// - 실패·오프라인이면 아무것도 저장하지 않고 알리지도 않는다. 자동 설치는 하지 않는다 (업데이트 방법만 안내)
// - 일반 CLI·MCP 호출에서는 확인하지 않는다. 끄기: MYN_NO_UPDATE_CHECK=1. 상태 파일: MYN_UPDATE_STATE > ~/.mynotions/update.json
// - 보내는 것은 공개 저장소의 package.json을 읽는 GET 하나뿐이다 (토큰·사용자 정보 없음)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LATEST_URL = 'https://raw.githubusercontent.com/zaruous/myNotionCli/main/package.json';
export const DAY_MS = 24 * 60 * 60 * 1000;

export const updateStatePath = (env = process.env) => env.MYN_UPDATE_STATE || path.join(os.homedir(), '.mynotions', 'update.json');
export const updateDisabled = (env = process.env) => /^(1|true|yes)$/i.test(String(env.MYN_NO_UPDATE_CHECK || ''));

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
  if (r.includes('/.claude/plugins/')) return 'Claude Code의 /plugin 메뉴에서 mynotions-tools 마켓플레이스를 업데이트한 뒤 새 세션을 여세요';
  if (/\/\.codex\//.test(r) || r.includes('/codex/')) return 'codex plugin marketplace add zaruous/myNotionCli --ref main 후 codex plugin add mynotions@mynotions-tools';
  if (fs.existsSync(path.join(root || '', '.git'))) return `저장소에서 git pull (${root})`;
  return 'https://github.com/zaruous/myNotionCli 에서 새 버전을 받으세요';
}

/**
 * 세션 시작용 (네트워크 없음, 바로 돌아온다): 저장된 최신 버전이 지금보다 새것이면 알릴 글, 아니면 null.
 * 같은 새 버전은 하루에 한 번만 알린다.
 */
export function sessionNotice({ current, env = process.env, now = Date.now(), root } = {}) {
  if (updateDisabled(env)) return null;
  const file = updateStatePath(env);
  const state = load(file);
  if (typeof state.latest !== 'string' || !newer(state.latest, current)) return null;
  if (state.notified_version === state.latest && now - (state.notified_at || 0) < DAY_MS) return null;
  state.notified_version = state.latest;
  state.notified_at = now;
  save(file, state);
  return `[mynotions] CLI 새 버전 ${state.latest}이 있습니다 (지금 ${current}). 업데이트 방법: ${howToUpdate(root)}. 사용자에게 한 번만 알려 주세요 (자동 설치하지 않음).`;
}

/** 백그라운드 확인이 필요한가 (하루 한 번, 실패한 시도도 하루에 한 번만) */
export function refreshDue({ env = process.env, now = Date.now() } = {}) {
  if (updateDisabled(env)) return false;
  const state = load(updateStatePath(env));
  return !state.attempted_at || now - state.attempted_at >= DAY_MS;
}

/** 백그라운드 프로세스(update_check)가 부른다: 최신 버전을 받아 저장. 실패하면 시도 시각만 남기고 조용히 끝난다 */
export async function refreshLatest({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now(), timeoutMs = 10000 } = {}) {
  if (updateDisabled(env)) return null;
  const file = updateStatePath(env);
  const state = load(file);
  state.attempted_at = now;
  save(file, state);
  try {
    const res = await fetchImpl(env.MYN_UPDATE_URL || LATEST_URL, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'mynotions-cli' } });
    if (!res.ok) return null;
    const latest = (await res.json())?.version;
    if (typeof latest !== 'string') return null;
    save(file, { ...load(file), latest, checked_at: now });
    return latest;
  } catch {
    return null;
  }
}

/** update_check를 분리된 프로세스로 띄운다 (기다리지 않는다. 실패해도 조용히) */
export function spawnRefresh(binPath, env = process.env) {
  try {
    const child = spawn(process.execPath, [binPath, 'update_check'], { detached: true, stdio: 'ignore', windowsHide: true, env });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
