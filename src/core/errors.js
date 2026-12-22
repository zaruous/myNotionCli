// 오류와 종료 코드. 에이전트가 종료 코드와 --json의 error.code만 보고도 다음 행동을 정할 수 있게 나눈다.
import { summarizeBlock } from './richtext.js';

export const EXIT = Object.freeze({
  OK: 0,
  ERROR: 1, // 그 밖의 오류
  USAGE: 2, // 명령·인자 오류
  NOT_FOUND: 3, // 404
  AUTH: 4, // 401·403 (토큰 없음, 허용하지 않은 기능 묶음, 허용 IP 밖)
  CONFLICT: 5, // 409 (그사이 다른 곳에서 바뀜)
  LOCKED: 6, // 423 (잠긴 페이지)
  NETWORK: 7, // 서버에 닿지 못함, 시간 초과
  SERVER: 8, // 5xx
  BAD_REQUEST: 9, // 400·413
});

export class CliError extends Error {
  constructor(code, message, { status = null, exit = EXIT.ERROR, hint, details } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.exit = exit;
    this.hint = hint;
    this.details = details;
  }

  toJSON() {
    const e = { code: this.code, message: this.message, exit: this.exit };
    if (this.status) e.status = this.status;
    if (this.hint) e.hint = this.hint;
    if (this.details) Object.assign(e, this.details);
    return e;
  }
}

export const usage = (message, hint, details) => new CliError('usage', message, { exit: EXIT.USAGE, hint, details });

const CONFLICT_HINT = '지금 값(current·latest)을 보고 고칠지 다시 판단하세요. 그래도 고쳐야 하면 그 지금 값을 --old-value로, 새로 쓴 값을 --new-value로 다시 보내세요';

/** 이전 값(--old-value)이 지금 값과 다르다. 서버의 409와 같은 종료 코드. details.current는 그대로 --old-value에 넣을 수 있는 지금 값 */
export const conflict = (message, details, hint = CONFLICT_HINT) => new CliError('conflict', message, { exit: EXIT.CONFLICT, hint, details });

const BY_STATUS = {
  400: ['bad_request', EXIT.BAD_REQUEST, '요청 형식이 잘못됐습니다'],
  401: ['unauthorized', EXIT.AUTH, '인증이 필요합니다', '`mynotions login`으로 토큰을 저장하세요 (또는 --token·MYN_TOKEN). 저장한 토큰이 폐기·만료됐으면 다시 login'],
  403: ['forbidden', EXIT.AUTH, '허용되지 않은 요청입니다',
    '설정 → 권한 · 외부 접근 탭에서 이 기능 묶음을 허용했는지, 허용 IP 안인지 확인하세요'],
  404: ['not_found', EXIT.NOT_FOUND, '찾을 수 없습니다 (없거나 휴지통에 있는 ID)'],
  409: ['conflict', EXIT.CONFLICT, '그사이 다른 곳(사용자 화면 등)에서 바뀌어 저장하지 않았습니다',
    CONFLICT_HINT],
  413: ['too_large', EXIT.BAD_REQUEST, '요청이 너무 큽니다'],
  423: ['locked', EXIT.LOCKED, '잠긴 페이지입니다', '사용자가 페이지 잠금을 푼 뒤 다시 하세요'],
};

/** HTTP 오류 응답 → CliError */
export function fromHttp(status, body) {
  const [code, exit, message, hint] = BY_STATUS[status]
    || (status >= 500 ? ['server_error', EXIT.SERVER, '서버 오류'] : ['http_error', EXIT.ERROR, `HTTP ${status}`]);
  let detail = '';
  if (typeof body === 'string') detail = body.trim().slice(0, 500);
  else if (body && typeof body.error === 'string' && body.error !== 'conflict') detail = body.error;
  let details;
  if (status === 409 && body && typeof body === 'object') {
    // 블록은 block, 댓글·토론은 current, GitHub와 맞춘 댓글은 github_body에 지금 값이 온다
    if (body.block) details = { latest: summarizeBlock(body.block) };
    else if (body.current !== undefined) details = { current: body.current };
    else if (body.github_body !== undefined) details = { current: body.github_body };
  }
  const err = new CliError(code, detail ? `${message}: ${detail}` : message, { status, exit, hint, details });
  // 고친 명령이 견준 값(글·종류·속성…)을 골라 details.current로 채운다 (common.js patchBlock). 출력에는 나가지 않는다
  if (status === 409 && body?.block) err.block = body.block;
  return err;
}
