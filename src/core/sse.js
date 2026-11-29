// Server-Sent Events 줄 파서 (서버의 /api/changes/stream). 조각난 입력을 이어 붙여 완성된 이벤트만 돌려준다
export class SseParser {
  constructor() {
    this.buf = '';
    this.event = null;
    this.data = [];
  }

  /** 받은 글자 조각을 넣고, 이번에 완성된 이벤트 목록 [{event, data}]을 돌려준다 */
  push(text) {
    this.buf += text;
    const out = [];
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      let line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line === '') {
        if (this.data.length) out.push({ event: this.event || 'message', data: this.data.join('\n') });
        this.event = null;
        this.data = [];
        continue;
      }
      if (line.startsWith(':')) continue; // 빈 신호(keep-alive) 주석
      const c = line.indexOf(':');
      const field = c < 0 ? line : line.slice(0, c);
      let value = c < 0 ? '' : line.slice(c + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') this.event = value;
      else if (field === 'data') this.data.push(value);
    }
    return out;
  }
}
