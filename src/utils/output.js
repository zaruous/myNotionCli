// 출력: 기본은 사람이 읽는 글, --json이면 한 줄짜리 JSON 봉투 {"ok": true, "data": …} / {"ok": false, "error": …}
import { CliError, EXIT } from '../core/errors.js';

export class Output {
  constructor({ json = false, stdout = process.stdout, stderr = process.stderr } = {}) {
    this.json = json;
    this.stdout = stdout;
    this.stderr = stderr;
  }

  write(obj) {
    this.stdout.write(`${JSON.stringify(obj)}\n`);
  }

  line(text = '') {
    this.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  }

  /** 성공 결과. human(data)가 돌려준 글을 찍는다 (없으면 JSON을 보기 좋게) */
  ok(data, human) {
    if (this.json) {
      this.write({ ok: true, data });
      return;
    }
    if (human) {
      const text = human(data);
      if (text) this.line(text);
    } else if (data !== undefined && data !== null) {
      this.line(typeof data === 'string' ? data : JSON.stringify(data, null, 2));
    }
  }

  /** 스트림 이벤트 한 줄 (watch_changes). --json이면 JSON Lines */
  event(obj, human) {
    if (this.json) this.write(obj);
    else this.line(human ? human(obj) : JSON.stringify(obj));
  }

  /** 실패. 종료 코드를 돌려준다. --json이면 오류도 stdout의 JSON으로 (에이전트가 한곳만 읽게) */
  fail(err) {
    const e = err instanceof CliError ? err : new CliError('error', err?.message || String(err), { exit: EXIT.ERROR });
    if (this.json) {
      this.write({ ok: false, error: e.toJSON() });
    } else {
      this.stderr.write(`오류 [${e.code}${e.status ? ` ${e.status}` : ''}]: ${e.message}\n`);
      if (e.hint) this.stderr.write(`  → ${e.hint}\n`);
      if (e.details?.latest) this.stderr.write(`  최신 내용: ${JSON.stringify(e.details.latest.text)}\n`);
      if (e.details?.current !== undefined) this.stderr.write(`  지금 값: ${JSON.stringify(e.details.current)}\n`);
    }
    return e.exit;
  }
}

/** 간단한 표 (열 너비 맞춤, 한글은 두 칸으로 센다) */
export function table(rows, columns) {
  if (!rows.length) return '(없음)';
  const width = (s) => [...String(s)].reduce((n, ch) => n + (/[ᄀ-ᇿ　-鿿가-힯＀-￯]/.test(ch) ? 2 : 1), 0);
  const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - width(s)));
  const cells = rows.map((r) => columns.map((c) => String(c.get(r) ?? '')));
  const widths = columns.map((c, i) => Math.min(60, Math.max(width(c.title), ...cells.map((r) => width(r[i])))));
  const cut = (s, n) => {
    let out = '';
    for (const ch of s) {
      if (width(out + ch) > n) return `${out.slice(0, -1)}…`;
      out += ch;
    }
    return out;
  };
  const fmt = (r) => r.map((s, i) => pad(cut(s, widths[i]), widths[i])).join('  ').trimEnd();
  return [fmt(columns.map((c) => c.title)), fmt(widths.map((w) => '-'.repeat(w))), ...cells.map(fmt)].join('\n');
}
