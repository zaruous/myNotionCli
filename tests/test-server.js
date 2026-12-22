// E2E를 밖에서 띄운 시험 서버(MYN_TEST_SERVER)로 돌려도 되는지 판단한다. 운영 서버에 시험 자료를 쓰지 않게 한다.
import fs from 'node:fs';
import { DEFAULT_SERVER } from '../src/core/client.js';
import { credentialsPath } from '../src/core/credentials.js';

/** 주소 → { host, port, loopback }. 못 읽으면 null. 이 PC를 가리키는 이름(localhost·127.*·::1·0.0.0.0)은 하나로 본다 */
function parse(address) {
  const s = String(address || '').trim();
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`); } catch { return null; }
  const host = u.hostname.replace(/\.$/, '');
  const loopback = /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\])$/.test(host);
  return { host: loopback ? 'localhost' : host, port: u.port || (u.protocol === 'https:' ? '443' : '80'), loopback };
}

/** 저장된 설정에서 서버 주소만 꺼낸다 (토큰은 꺼내지 않는다). 읽을 수 없으면 비교할 수 없으므로 멈춘다 */
export function savedServers(file) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    // 원래 오류 글에는 파일 내용(토큰) 일부가 들어갈 수 있어 옮기지 않는다
    throw new Error('저장된 CLI 설정을 읽을 수 없어 운영 서버인지 확인하지 못했습니다');
  }
  return [raw?.default_server, ...Object.keys(raw?.servers || {})].filter((x) => typeof x === 'string' && x);
}

/**
 * MYN_TEST_SERVER를 확인하고 주소를 돌려준다 (없으면 ''). 쓰면 안 되는 주소면 던진다.
 * - 평소 쓰는 서버(기본 서버, MYN_SERVER, 저장된 설정)와 호스트가 같으면 거절. 이 PC(루프백)는 포트까지 같을 때만
 * - 이 PC가 아니면 MYN_TEST_SERVER_CONFIRM=<호스트:포트>가 정확히 같아야 한다
 */
export function externalServer(env = process.env, saved = null) {
  const address = (env.MYN_TEST_SERVER || '').trim().replace(/\/+$/, '');
  if (!address) return '';
  const target = /^https?:\/\//i.test(address) ? parse(address) : null;
  if (!target) throw new Error('MYN_TEST_SERVER는 http:// 또는 https://로 시작하는 주소여야 합니다');
  // MYN_CREDENTIALS를 따로 줬어도 홈의 설정까지 본다
  const known = [DEFAULT_SERVER, env.MYN_SERVER, ...(saved ?? [...new Set([credentialsPath(env), credentialsPath({})])].flatMap(savedServers))];
  if (known.map(parse).some((k) => k && k.host === target.host && (!target.loopback || k.port === target.port))) {
    throw new Error('MYN_TEST_SERVER가 평소 쓰는 서버(기본 서버, MYN_SERVER, 저장된 설정)와 같습니다. 시험 서버만 쓰세요');
  }
  if (!target.loopback && env.MYN_TEST_SERVER_CONFIRM !== `${target.host}:${target.port}`) {
    throw new Error(`이 PC가 아닌 서버입니다. 시험 서버가 맞으면 MYN_TEST_SERVER_CONFIRM=${target.host}:${target.port} 를 함께 주세요`);
  }
  return address;
}
