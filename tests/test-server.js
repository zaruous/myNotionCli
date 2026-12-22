// E2E를 밖에서 띄운 시험 서버(MYN_TEST_SERVER)로 돌려도 되는지 판단한다. 운영 서버에 시험 자료를 쓰지 않게 한다.
import fs from 'node:fs';
import { DEFAULT_SERVER } from '../src/core/client.js';
import { credentialsPath } from '../src/core/credentials.js';

/** 서버(my_notions serve)의 기본 포트: 이 PC에서도 평소 쓰는 서버일 수 있다 */
const SERVER_PORT = '18899';

/** 주소 → { host, port, loopback, name(적은 그대로의 호스트:포트) }. 못 읽으면 null. 이 PC를 가리키는 이름(localhost·127.*·::1·0.0.0.0)은 하나로 본다 */
function parse(address) {
  const s = String(address || '').trim();
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`); } catch { return null; }
  const host = u.hostname.replace(/\.$/, '');
  const loopback = /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\])$/.test(host);
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  return { host: loopback ? 'localhost' : host, port, loopback, name: `${host}:${port}` };
}

/** 저장된 설정에서 서버 주소만 [{ address, from, fix }]로 꺼낸다 (토큰은 꺼내지 않는다). 읽을 수 없으면 비교할 수 없으므로 멈춘다 */
export function savedServers(file) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    // 원래 오류 글에는 파일 내용(토큰) 일부가 들어갈 수 있어 옮기지 않는다
    throw new Error('저장된 CLI 설정을 읽을 수 없어 운영 서버인지 확인하지 못했습니다');
  }
  return [
    { address: raw?.default_server, from: `저장된 설정의 default_server (${file})`, fix: 'Claude Code 플러그인 설정의 서버 주소를 평소 쓰는 서버로 바꾸세요' },
    ...Object.keys(raw?.servers || {}).map((address) => ({ address, from: `저장된 설정의 로그인 서버 (${file})`, fix: '그 서버에서 로그아웃하세요 (mynotions logout --server <주소>)' })),
  ].filter((x) => typeof x.address === 'string' && x.address);
}

/**
 * MYN_TEST_SERVER를 확인하고 주소를 돌려준다 (없으면 ''). 쓰면 안 되는 주소면 던진다.
 * - 평소 쓰는 서버(기본 서버, MYN_SERVER, 저장된 설정)와 호스트가 같으면 거절. 이 PC(루프백)는 포트까지 같을 때만
 * - 이 PC가 아니거나 서버의 기본 포트(18899)면 MYN_TEST_SERVER_CONFIRM=<호스트:포트>가 정확히 같아야 한다
 */
export function externalServer(env = process.env, saved = null) {
  const address = (env.MYN_TEST_SERVER || '').trim().replace(/\/+$/, '');
  if (!address) return '';
  const target = /^https?:\/\//i.test(address) ? parse(address) : null;
  if (!target) throw new Error('MYN_TEST_SERVER는 http:// 또는 https://로 시작하는 주소여야 합니다');
  // MYN_CREDENTIALS를 따로 줬어도 홈의 설정까지 본다
  const known = [
    { address: DEFAULT_SERVER, from: 'CLI의 기본 서버' },
    { address: env.MYN_SERVER, from: '환경 변수 MYN_SERVER', fix: 'MYN_SERVER를 비우고 다시 실행하세요' },
    ...(saved ?? [...new Set([credentialsPath(env), credentialsPath({})])].flatMap(savedServers)),
  ];
  const same = known.filter((x) => {
    const k = x.address && parse(x.address);
    return k && k.host === target.host && (!target.loopback || k.port === target.port);
  });
  if (same.length) {
    const fixes = [...new Set(same.map((x) => x.fix).filter(Boolean))];
    throw new Error([
      `MYN_TEST_SERVER(${target.name})가 평소 쓰는 서버와 같습니다. 운영 서버면 쓰지 마세요`,
      ...same.map((x) => `- 같은 설정: ${x.from}: ${parse(x.address).name}`),
      ...(target.loopback ? ['- 시험 서버를 다른 포트에 띄우세요'] : ['- 같은 호스트의 다른 포트에 띄운 시험 서버면 SSH 터널로 이 PC의 빈 포트에 연결해 http://127.0.0.1:<포트>로 주세요']),
      ...fixes.map((x) => `- 시험 서버가 그 설정에 남은 것이면: ${x}`),
    ].join('\n'));
  }
  if ((!target.loopback || target.port === SERVER_PORT) && env.MYN_TEST_SERVER_CONFIRM !== target.name) {
    const why = target.loopback ? `이 PC의 ${SERVER_PORT}은 My Notions 서버의 기본 포트라 평소 쓰는 서버일 수 있습니다` : '이 PC가 아닌 서버입니다';
    throw new Error(`${why}. 시험 서버가 맞으면 MYN_TEST_SERVER_CONFIRM=${target.name} 를 함께 주세요`);
  }
  return address;
}
