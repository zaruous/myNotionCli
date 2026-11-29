// 세션 상태 (JSON 파일): 현재 페이지, 이 CLI의 탭 ID, 마지막으로 본 변경 번호, 되돌리기 기록.
// 토큰은 여기 넣지 않는다 (login 토큰은 credentials.js의 별도 파일). 저장은 임시 파일에 쓰고 이름을 바꿔 반쯤 쓴 파일이 남지 않게 한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const HISTORY_MAX = 50;

/** 세션 파일: --session > 환경 변수 MYN_SESSION > ~/.mynotions/session.json */
export const sessionPath = (flag, env = process.env) =>
  flag || env.MYN_SESSION || path.join(os.homedir(), '.mynotions', 'session.json');

export class Session {
  constructor(file, data) {
    this.file = file;
    this.data = data;
  }

  static load(file) {
    let raw = {};
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      /* 없거나 깨진 파일은 새로 시작 */
    }
    return new Session(file, {
      tabId: typeof raw.tabId === 'string' && raw.tabId ? raw.tabId : `cli-${crypto.randomUUID()}`,
      currentPage: raw.currentPage ?? null,
      // 서버마다 따로: { "<서버>": 번호 }
      lastSeq: raw.lastSeq && typeof raw.lastSeq === 'object' ? raw.lastSeq : {},
      history: Array.isArray(raw.history) ? raw.history : [],
    });
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  /** 되돌리기 기록 (서버 주소를 함께 남겨 다른 서버에서 되돌리지 않게 한다) */
  record(server, op) {
    this.data.history.push({ ...op, server, at: new Date().toISOString() });
    if (this.data.history.length > HISTORY_MAX) this.data.history.splice(0, this.data.history.length - HISTORY_MAX);
  }
}
