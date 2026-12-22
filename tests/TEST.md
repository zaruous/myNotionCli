# 테스트 계획과 결과

## 실행

```bash
npm test             # 단위 + E2E
npm run test:core    # 단위만 (core·oldvalue, 서버 필요 없음)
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
| `run` | 사용법 오류(2: 잘못된 `--count`·`--wait`·빈 `update_database_row` 포함), 가짜 서버의 409 → 종료 코드 5와 최신 내용, `update_database_row --old-value/--title/--set` 및 `session_undo` 기준 값 전송, 실패한 작업 미기록 |
| `replaceInRich` (`replace_in_block`) | 서식 있는 조각 안·여러 조각에 걸친 일치, 빈 새 글, 0곳·여러 곳, 멘션 거부 |
| 정수 옵션 | `--steps`·`--limit`·`--offset`·`--kind` 잘못된 값, 검색어·조건 없음, `delete_block .`, `--after-id`+`--before-id`, 없는 업로드 파일 → 종료 2 |
| `search_pages` 조건 | `parent_id`·`kind`·`edited_after`·`offset`·`limit` 매개변수, 감싼 응답 그대로·사람용 범위 표시, 조건 없으면 배열 |
| 토큰 순서 (#6) | `MYN_TOKEN` > 서버별 저장 토큰 > `MY_NOTIONS_TOKEN`, `whoami`의 출처 |
| `--help --json` (#6) | `args`(필수·가변)·`options`(타입·다중)·`global_options`·`note`, `help --json` 전체 |
| `doctor` (#1) | 로컬(필요 없음), 인증 정보 없음, 401, 403 전부(원인 미확정)·일부(기능 묶음), 시간 초과 → 종료 0·4·7, 토큰 값 미노출 |
| `create_page` 실패 (#1) | 본문 저장 실패 시 `error.page_id`·`stage`, 되돌리기 기록 유지 |
| 새 버전 알림 | 세션 시작(`plugin_sync`)만: 저장된 결과로 바로 돌아옴(네트워크 없음, 1초 안), 백그라운드 확인은 하루 한 번(실패도 하루 한 번만 재시도, 알림 없음), 새 버전은 다음 세션에 한 번만·같은 날은 조용, 업데이트 후 조용, 끄기, 설치 방식별 안내. 일반 명령은 서버 말고 다른 곳에 요청하지 않음. E2E는 `MYN_NO_UPDATE_CHECK=1` |
| E2E 서버 확인 (`test-server.js`) | 평소 쓰는 서버와 같은 호스트 거절, 루프백은 포트까지 비교, 그 밖과 루프백 18899는 `MYN_TEST_SERVER_CONFIRM` 필요, 거절 까닭과 해결 방법, 설정을 못 읽으면 멈추고 토큰은 오류에 나오지 않음 |
| 이름 맞추기 (0.2.0) | 서버 MCP 도구 33개마다 같은 이름의 명령, 모든 매개변수가 위치 인자나 `--옵션`(_ → -)으로 있음. 예전 이름은 새 이름 안내(종료 2) |
| `move_block` + undo | 옮길 곳 하나만·`--position`은 `--parent-id`와, MCP `move_block` 인자, 원래 앞 블록 뒤로 되돌리기 |
| MCP 도구 오류 | `{message, results}` JSON 오류 풀기(종료 9, `error.results`), "not found" → 종료 3, 잘못된 `--edits` JSON·`--checked` 값 → 종료 2 |

## 이전 값 규칙 (`oldvalue.test.js`, 0.3.0)

가짜 서버를 두 모양(v0.1.92: 새 기준을 무시, 새 서버: 비교하고 MCP가 `oldValue`를 받음)으로 두고 시험합니다. 서버는 필요 없습니다.

| 대상 | 확인하는 것 |
|---|---|
| 고치는 명령 9개 (+표 행) | 이전 값 없음(2)·다름(5)이면 아무것도 안 바뀌고 `error.current`, 맞으면 기준 값과 함께 저장, 예전 이름 별칭, 같은 값을 두 이름으로 주면 거절 |
| 409 | CLI가 읽은 뒤 쓰기 직전에 바뀐 경우 명령마다 종료 5와 `error.current`, 기록하지 않음 |
| `--force` | 모든 명령에서 요청 없이 거절 |
| `batch_edit` | 이전 값 없음·다름이면 보내지 않음(`error.results[].current`), 앞 항목이 바꾼 종류·체크를 뒤 항목이 봄, 새 이름과 예전 이름을 함께 보냄. 서버의 불일치 오류는 종료 5와 항목별 `current`, 다른 검증 오류는 9 |
| `update_database_row` | 같은 값은 보내지 않아 서식·파일 링크가 남음(모두 같으면 쓰지 않음), 자동 속성·파일 거절, 다중 선택·관계의 순서, 바꾸는 속성마다 이전 값, 준 이전 값은 모두 비교, 값 모양(☑·`null`·배열·숫자) |
| 새 값의 모양 | 숫자·날짜·객체·배열·관계를 서버와 같은 규칙으로 검사 |
| 글이 없는 블록 | 글 쓰기 거절, 북마크는 제목으로 비교, 종류는 글 블록끼리만 |
| `delete_discussion` | 댓글의 개수·순서·글이 하나라도 다르면 지우지 않음, `error.current`를 그대로 다시 보낼 수 있음 |
| 댓글 읽기 권한이 없는 토큰 | 지금 글이 빠진 409·MCP 오류와 403에서 `comments_read`가 필요하다고 알림, 받지 못한 글은 `null`. 허용 IP 등 다른 403은 서버의 까닭 그대로 |
| `delete_comment`의 REST 삭제 | MCP 도구를 못 써도 `base_text`를 보내 새 서버가 비교 |
| `edit_comment`·`delete_comment` | 지워진 댓글은 종료 3. 댓글이 있는 곳을 모르면 v0.1.92에서는 바꾸지 않음 |
| `session_undo` | 체크·종류·표 행·해결·답글·새 토론을 되돌리되 그사이 바뀌었으면 멈춤, 0.2.x 기록. 이미 지워진 댓글·토론의 기록은 빼고 앞 작업을 되돌림 |

## E2E 테스트 (`e2e.test.js`)

- 빌드한 My Notions 서버를 임시 SQLite DB와 빈 포트로 띄웁니다. 서버는 다음 순서로 찾습니다.
  1. `MYN_TEST_EXE`
  2. `MYN_SERVER_REPO/target/{release,debug}/my_notions`
  3. 옆 폴더 `../my_notions`
  - 바이너리 경로는 `MYN_TEST_EXE`로 바꿀 수 있습니다.
  - 바이너리가 없으면 건너뜁니다.
- **밖에서 띄운 시험 서버**로 돌리려면 주소와 임시 토큰을 환경 변수로 줍니다. 그러면 바이너리를 찾거나 띄우지 않습니다.
  ```bash
  MYN_TEST_SERVER=http://<호스트:포트> MYN_TEST_SERVER_CONFIRM=<호스트:포트> MYN_TEST_TOKEN=<임시 토큰> npm run test:e2e
  ```
  - 토큰은 시험용 사용자의 것으로, 모든 권한이 있어야 합니다. 인증이 없는 서버면 비워 둡니다.
  - 평소 쓰는 서버(CLI 기본 서버, `MYN_SERVER`, 저장된 설정의 `default_server`·로그인 서버)와 호스트가 같으면 포트가 달라도 시작하지 않습니다. 이 PC(루프백)는 포트까지 같을 때만 막습니다. 거절하면 어느 설정 때문인지와 해결 방법을 알려 줍니다. 저장된 설정에서는 주소만 비교하고 토큰은 쓰지 않습니다.
  - 이 PC가 아닌 서버는 `MYN_TEST_SERVER_CONFIRM`이 `<호스트:포트>`와 정확히 같아야 합니다 (포트를 생략한 주소도 80·443을 적음). 이 PC의 포트면 필요 없지만, 서버의 기본 포트 18899만은 필요합니다 (예: `127.0.0.1:18899`).
  - 설정에 없는 다른 이름·주소나 SSH 터널 너머가 운영 서버인지는 알 수 없으니 주소를 꼭 확인하세요. 만든 페이지는 끝날 때 휴지통으로 옮깁니다.
  - `login`/`logout` 시나리오는 로컬 모드에서만 돌립니다. 토큰으로는 페이지 기록을 직접 저장할 수 없어(403) 그 하위 시험만 건너뛰고 까닭을 출력합니다. 자동 기록의 목록·미리보기·되돌리기는 그대로 시험합니다.
  - 주소와 토큰은 저장소에 적지 않습니다.
- CLI는 `--server http://127.0.0.1:<포트> --json`과 임시 세션 파일로 실행합니다. 운영 서버에는 닿지 않습니다.

| 시나리오 | 확인하는 것 |
|---|---|
| `info` | 연결 상태 |
| `create_page` + Markdown, `use_page`, `read_page`, `list_blocks` | 본문이 블록으로 들어가는지 |
| `update_block_text --old-value` | 성공한 뒤 낡은 기준으로 다시 보내면 409(종료 5)와 `latest`, `session_undo`로 원래 글 |
| `check_block` / `add_block` / `delete_block` + `session_undo` | 휴지통에서 되살아나는지 |
| 댓글 | `add` → `reply` → `resolve` → `list` |
| `search_pages` | 만든 페이지가 검색되는지 |
| `list_changes` | 다른 탭(`X-Tab-Id: browser-tab`)의 PATCH는 보이는지 |
| `watch_changes --count 1 --wait 10` | 외부 편집 한 건을 받고 요약 줄로 끝나는지 |
| 표·이미지 요약 및 `changes --page .` | `table_row`·`image` 요약, 중첩 표 행 편집 감지 및 다른 페이지 제외 (`since`·`watch`) |
| 데이터베이스 | `list_databases`·`add_database_row`·`update_database_row --title --set`·`read_database`, `session_undo` 복원, 외부 편집 시 `base_properties` 409 충돌 |
| `upload_file` | `/uploads/…` 주소, `absolute_url`, Markdown 조각 |
| 없는 ID | 종료 코드 3 |
| `login` / `whoami` / `logout` | 잘못된 모양은 종료 2, 저장·출처 표시·지우기 (로컬 모드라 서버 검사는 통과) |
| `delete_block`(페이지) + `session_undo` | 페이지가 되살아나는지 |
| 에이전트 사용성 (#5·#1·#6) | `read_page --heading`·`--from-block --to-block`(MCP `read_page`와 같은 구역, 없는 제목은 제목 목록), `search_pages --parent-id --limit --offset` 페이징, `insert_markdown --before-id`, `replace_in_block` 서식 보존·여러 곳 거부·`session_undo`, `set_block_type`+`session_undo`, `list_blocks --offset --limit`, `list_comments --unresolved-only true`, `doctor` |
| MCP와 같은 이름 (0.2.0) | `move_block`+`session_undo`, `batch_edit`(성공·검증 실패 시 아무것도 안 바뀜·`error.results`), `update_block_text --markdown true`·`replace_in_block --replace-markdown true`(+undo), `list_blocks --format markdown`, `check_block --old-value true --checked false`, `list_pages --parent-id --offset`, `list_trash`→`restore_block`, `list_page_history`→`preview_page_history`→`restore_page_history`(자동 기록과 `before`로 다시, 직접 저장한 기록), `list_changes --wait-seconds`, `resolve_comment --old-value true --resolved false` |

- 서버 바이너리는 `target/release`와 `target/debug` 중 **더 최근에 빌드한 것**을 씁니다 (오래된 release가 남아 새 서버 기능을 시험하지 못하는 일을 막는다).
- CLI 프로세스의 `MYN_TOKEN`·`MY_NOTIONS_TOKEN`·`MYN_SERVER`는 비워 실행합니다 (개발자 PC의 실제 토큰을 쓰지 않게. `MYN_TEST_SERVER`를 줬을 때만 `MYN_TEST_TOKEN`을 씀).

## 최근 결과

**2026-12-23, Linux(Ubuntu), Node 26, v0.3.0** — `npm run test:core` 81개 통과(실패 0). E2E는 테스트 서버에 띄운 서버 개발판(MR !36 `2c5b9dd`)에 SSH 터널로 붙여 `MYN_TEST_SERVER`로 돌렸습니다.

| 서버 | 결과 |
|---|---|
| PostgreSQL 모드(토큰, 임시 토큰으로 접속) | tests 17, pass 15, fail 0, skipped 2 (로컬 모드 전용 `login/whoami/logout`, 토큰으로는 막힌 직접 기록 저장) |
| 로컬 모드(SQLite) | tests 17, pass 16, fail 0, skipped 1 (`login/whoami/logout`: 시험이 직접 띄운 로컬 서버에서만 돈다) |

2026-12-22 Windows: `npm test` 98개(core 81 + E2E 17) 통과. E2E는 서버 v0.1.92와 그다음 개발판에서 각각 통과.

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
