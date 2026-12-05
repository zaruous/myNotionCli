# 테스트 계획과 결과

## 실행

```bash
npm test             # 단위 + E2E
npm run test:core    # 단위만 (서버 필요 없음)
npm run test:e2e     # E2E만
```

## 단위 테스트 (`core.test.js`)

| 대상 | 확인하는 것 |
|---|---|
| `richtext` | 평문↔리치 텍스트 변환, 블록 요약(`checked`, `alive`, `table_row` 칸, `image`/`bookmark`/`code`) |
| `SseParser` | 조각난 입력, CRLF, 주석(keep-alive), 여러 줄 `data` |
| `fromHttp` | HTTP 상태별 종료 코드, 409의 `latest` |
| `resolveServer`·`resolveToken` | 우선순위(옵션 > 환경 변수 > 기본 운영 서버), 잘못된 주소 거부 |
| `Client` | Bearer·`X-Tab-Id` 헤더, 연결 실패 시 종료 코드 7 |
| `Session` | 저장·불러오기, 기록 50개 상한, 토큰 미저장 |
| `Credentials` | 서버별 저장·지우기, 토큰 모양, 마스킹 |
| 플러그인 | `plugin sync`: 설정 → 로그인 파일, 바뀔 때만 저장, 잘못된 값 무시. `default_server` 우선순위. `plugin.json`·`package.json`·`VERSION` 버전 일치 |
| `run` 토큰 출처 | `--token`·`MYN_TOKEN`이 없을 때만 저장한 토큰, 다른 서버에는 보내지 않음 |
| `encodeValue`·`decodeValue` | 선택지 이름↔ID, 다중 선택, 체크박스, 계산 속성 거부 |
| `Output` | `--json` 성공·실패 봉투 |
| `findCommand`·`bindArgs` | 전역 옵션 값 건너뛰기, 필수·가변 인자, 남는 인자 |
| `splitLine` | REPL 따옴표·이스케이프 |
| `run` | 사용법 오류(2: 잘못된 `--count`·`--wait`·빈 `db set` 포함), 가짜 서버의 409 → 종료 코드 5와 최신 내용, `db set --title/--set/--force` 및 `undo` 기준 값 전송, 실패한 작업 미기록 |

## E2E 테스트 (`e2e.test.js`)

- 빌드한 My Notions 서버를 임시 SQLite DB와 빈 포트로 띄웁니다. 서버는 다음 순서로 찾습니다.
  1. `MYN_TEST_EXE`
  2. `MYN_SERVER_REPO/target/{release,debug}/my_notions`
  3. 옆 폴더 `../my_notions`
  - 바이너리 경로는 `MYN_TEST_EXE`로 바꿀 수 있습니다.
  - 바이너리가 없으면 건너뜁니다.
- CLI는 `--server http://127.0.0.1:<포트> --json`과 임시 세션 파일로 실행합니다. 운영 서버에는 닿지 않습니다.

| 시나리오 | 확인하는 것 |
|---|---|
| `info` | 연결 상태 |
| `page create` + Markdown, `page use`, `page show`, `block list` | 본문이 블록으로 들어가는지 |
| `block set-text --expect` | 성공한 뒤 낡은 기준으로 다시 보내면 409(종료 5)와 `latest`, `session undo`로 원래 글 |
| `block check` / `add` / `delete` + `undo` | 휴지통에서 되살아나는지 |
| 댓글 | `add` → `reply` → `resolve` → `list` |
| `search` | 만든 페이지가 검색되는지 |
| `changes since` | 다른 탭(`X-Tab-Id: browser-tab`)의 PATCH는 보이는지 |
| `changes watch --count 1 --wait 10` | 외부 편집 한 건을 받고 요약 줄로 끝나는지 |
| 표·이미지 요약 및 `changes --page .` | `table_row`·`image` 요약, 중첩 표 행 편집 감지 및 다른 페이지 제외 (`since`·`watch`) |
| 데이터베이스 (`db`) | `db list`·`add-row`·`set --title --set`·`show`, `session undo` 복원, 외부 편집 시 `base_properties` 409 충돌 |
| `upload` | `/uploads/…` 주소, `absolute_url`, Markdown 조각 |
| 없는 ID | 종료 코드 3 |
| `login` / `whoami` / `logout` | 잘못된 모양은 종료 2, 저장·출처 표시·지우기 (로컬 모드라 서버 검사는 통과) |
| `page delete` + `undo` | 페이지가 되살아나는지 |

## 최근 결과 (2026-12-05, Windows, Node)

```
ℹ tests 30
ℹ pass 30
ℹ fail 0
```

## 다루지 않는 것

- 토큰 권한(403)은 서버의 `cargo test`(`token_paths_follow_enabled_categories`)에서 확인합니다.

## 플러그인 설치 확인 (수동, 2026-11-29)

1. `claude plugin validate --strict .`: 통과했습니다. 남은 항목(LICENSE, 아이콘, 개인정보 처리방침 URL)은 Anthropic 공식 디렉터리에 제출할 때만 필요합니다.
2. 로컬 경로로 마켓플레이스를 등록하고 설치했습니다.
   ```
   claude plugin marketplace add <이 폴더>
   claude plugin install mynotions@mynotions-tools
   ```
   스킬 1, hook 1, MCP 1, bin이 인식됐고, 항상 드는 비용은 약 200토큰입니다.
3. `claude -p`로 새 세션을 실행해 확인했습니다.
   - `command -v mynotions`가 플러그인의 `bin/mynotions`를 가리켰습니다.
   - SessionStart hook이 `default_server`를 로그인 파일에 기록했습니다.
   - `whoami`가 그 서버를 썼습니다.
4. 확인한 뒤 설치를 제거했습니다.
