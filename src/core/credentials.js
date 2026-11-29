// 저장된 로그인 (서버별 토큰). gh·npm처럼 사용자 홈의 파일에 둔다.
// 파일: --credentials 없이 환경 변수 MYN_CREDENTIALS > ~/.mynotions/credentials.json (권한 600, 세션 파일과 따로)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const credentialsPath = (env = process.env) =>
  env.MYN_CREDENTIALS || path.join(os.homedir(), '.mynotions', 'credentials.json');

/** 개인 토큰 mnt_ + 64자리 16진수, 임시 토큰 mntt_ + 64자리 */
export const isTokenShape = (t) => /^mntt?_[0-9a-f]{64}$/i.test(String(t || '').trim());

/** 화면용: 앞 8글자와 끝 4글자만 */
export const maskToken = (t) => (t ? `${t.slice(0, 8)}…${t.slice(-4)}` : null);

export class Credentials {
  constructor(file, data) {
    this.file = file;
    this.data = data;
  }

  static load(file) {
    let raw = {};
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      /* 없거나 깨진 파일 */
    }
    return new Credentials(file, {
      // 플러그인 설정(plugin sync)이 정한 기본 서버. --server·MYN_SERVER가 없을 때 쓴다
      default_server: typeof raw.default_server === 'string' ? raw.default_server : null,
      servers: raw.servers && typeof raw.servers === 'object' ? raw.servers : {},
    });
  }

  get(server) {
    return this.data.servers[server]?.token || null;
  }

  set(server, token) {
    this.data.servers[server] = { token, saved_at: new Date().toISOString() };
    this.save();
  }

  remove(server) {
    const had = Boolean(this.data.servers[server]);
    delete this.data.servers[server];
    this.save();
    return had;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try { fs.chmodSync(this.file, 0o600); } catch { /* Windows: 홈 폴더 ACL에 맡긴다 */ }
  }
}
