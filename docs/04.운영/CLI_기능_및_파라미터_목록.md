# `mynotions` CLI 기능 · 파라미터 목록 및 검토

> **v0.2.0에서 명령 이름이 서버 MCP 도구 이름으로 바뀌었습니다.** §2 표가 지금 명령입니다. §0·§3은 0.1.x 시점의 검토 기록이라 예전 이름(`page show` 등)이 남아 있습니다. 예전 이름 ↔ 새 이름은 `src/cli.js`의 `RENAMED`에 있고, CLI도 예전 이름을 쓰면 새 이름을 알려 줍니다.

- **기준 버전:** `cli-anything-mynotions` `v0.1.4` (`src/cli.js`)
- **대상 서버:** `my_notions` (`REST API` + `SSE` + `POST /mcp`)
- **작성일:** 2026-12-05

---

## 0. 기존 문서 기록 현황 점검

이 저장소(`my_notion_cli`)에는 기존에 `docs/` 디렉터리가 없었으며, 기능 관련 설명이 아래 4개 파일에 역할별로 분산되어 있었습니다.

| 기존 파일 | 이미 기록되어 있던 내용 | 누락되어 있던 내용 (본 문서에서 보완) |
|---|---|---|
| [`README.md`](../../README.md) | 설치법(Codex·Claude 플러그인), 서버·토큰 우선순위, 명령 요약표(`plugin sync` 제외 39개), 종료 코드, 되돌리기 요약 | 개별 명령의 세부 옵션(`--with-token`, `--no-browser`, `--no-verify`, `--clear`, `--before`, `--off`, `--reopen`, `--include-own`, `--name` 등), 인자 필수/생략 규칙 |
| [`MYNOTIONS.md`](../../MYNOTIONS.md) | 서버 호출 명령 34개의 REST API 경로 매핑, 세션 파일 구조 | 로컬 명령(`logout`, `plugin sync`, `session *`), CLI 인자·플래그 명세 |
| [`skills/cli-anything-mynotions/SKILL.md`](../../skills/cli-anything-mynotions/SKILL.md) | 에이전트 실행 절차, 주요 명령 예시, 서버 MCP 도구(33개) 사용 지침 | CLI 전체 명령·파라미터 레퍼런스 표 |
| [`tests/TEST.md`](../../tests/TEST.md) | 단위·E2E 테스트 시나리오 및 수동 플러그인 검증 기록 | 운영·기능 명세 및 서버 대비 커버리지 검토 |

---

## 1. 실행 구조 및 전역 설정

### 1.1 실행 진입점
- **명령어 이름:** `mynotions`, `cli-anything-mynotions` (`bin/mynotions.js`, Windows용 `bin/mynotions`, `bin/mynotions.cmd`)
- **단발 실행:** `mynotions [전역 옵션] <명령> [위치 인자] [명령 옵션]`
- **대화형 REPL:** 터미널(TTY)에서 명령어·도움말 옵션 없이 `mynotions`만 실행 시 진입 (`exit` 또는 `quit`으로 종료, 시작 시 준 전역 옵션을 매 줄에 유지)
- **내장 도움말:** `mynotions help`, `mynotions help <묶음>` (`login`, `page`, `block`, `db`, `comment`, `changes`, `upload`, `session`)

### 1.2 전역 옵션 (`GLOBAL_OPTIONS`)

| 옵션 | 단축 | 값 타입 | 기본값 / 결정 순서 | 설명 |
|---|---|---|---|---|
| `--server <주소>` | - | `string` | `--server` > `MYN_SERVER` > `credentials.json`의 `default_server` > `https://kyj.taild9f5f3.ts.net` | 접속할 My Notions 서버 URL (`http://` 또는 `https://` 필수) |
| `--token <토큰>` | - | `string` | `--token` > `MYN_TOKEN` > `credentials.json`의 해당 서버 토큰 > `MY_NOTIONS_TOKEN` | 개인 토큰(`mnt_` + 64자 hex) 또는 임시 토큰(`mntt_` + 64자 hex) |
| `--json` | - | `boolean` | `false` | 결과를 한 줄 JSON 봉투(`{"ok":true,"data":…}` / `{"ok":false,"error":…}`)로 stdout 출력 (`changes watch`만 JSON Lines) |
| `--session <파일>` | - | `string` | `--session` > `MYN_SESSION` > `~/.mynotions/session.json` | 세션 상태 및 되돌리기 기록 파일 경로 |
| `--timeout <초>` | - | `string` | `30` | 단일 HTTP 요청 제한 시간(양수 초) |
| `--help` | `-h` | `boolean` | `false` | 전체 도움말 또는 특정 명령의 사용법 출력 |
| `--version` | - | `boolean` | `false` | CLI 버전 출력 |

### 1.3 환경 변수 및 로컬 저장 파일

| 구분 | 이름 / 경로 | 용도 |
|---|---|---|
| 환경 변수 | `MYN_SERVER` | 기본 접속 서버 주소 |
| 환경 변수 | `MYN_TOKEN` | API 인증 토큰 (`login` 명령 제외 시 저장 토큰보다 우선) |
| 환경 변수 | `MY_NOTIONS_TOKEN` | 보조 토큰 (로컬 에이전트 스킬의 이름). 그 서버용 저장 토큰도 없을 때만 사용, `whoami`·`doctor`의 출처에 표시 (#6) |
| 환경 변수 | `MYN_SESSION` | 세션 JSON 파일 경로 재정의 |
| 환경 변수 | `MYN_CREDENTIALS` | 로그인 자격 증명 파일 경로 재정의 (기본 `~/.mynotions/credentials.json`, 권한 `0600`) |
| 환경 변수 | `MYN_DEBUG` | 예기치 않은 예외 발생 시 stderr에 스택 트레이스 출력 |
| 환경 변수 | `CLAUDE_PLUGIN_OPTION_SERVER`, `CLAUDE_PLUGIN_OPTION_API_TOKEN` | `plugin sync` 실행 시 Claude Code 플러그인 설정값을 `credentials.json`에 동기화 |
| 환경 변수 (테스트) | `MYN_TEST_EXE`, `MYN_SERVER_REPO` | E2E 테스트 시 `my_notions` 서버 바이너리 탐색 경로 |

### 1.4 종료 코드 규약 (`EXIT`)

| 코드 | 에러 코드 (`error.code`) | 대응 HTTP | 설명 |
|---:|---|---|---|
| `0` | - | `200`, `204` | 정상 완료 |
| `1` | `error`, `http_error`, `not_undoable` | 기타 | 분류되지 않은 일반 오류 |
| `2` | `usage` | - | 알 수 없는 명령, 필수 인자 누락, 잘못된 옵션·UUID·토큰 형식 |
| `3` | `not_found`, `nothing_to_undo` | `404` | 존재하지 않거나 휴지통에 있는 대상, 되돌릴 기록 없음 |
| `4` | `unauthorized`, `forbidden` | `401`, `403` | 토큰 없음·만료, 외부 접근 꺼짐, 기능 묶음 미허용, 허용 IP 불일치 |
| `5` | `conflict` | `409` | 읽은 뒤 다른 곳에서 수정됨 (`--json`의 `error.latest`에 최신 블록 요약 포함) |
| `6` | `locked` | `423` | 잠긴 페이지 편집 시도 |
| `7` | `network` | - | 서버 연결 실패 또는 타임아웃 |
| `8` | `server_error` | `5xx` | 서버 내부 오류 |
| `9` | `bad_request`, `too_large` | `400`, `413` | 잘못된 요청 본문 또는 허용 크기 초과 |

---

## 2. 전체 명령어 및 파라미터 명세

**이름 규칙 (0.2.0):** 명령 이름 = 서버 MCP 도구 이름. 옵션 이름은 서버(REST) 필드 > MCP 매개변수 > 예전 CLI 순으로 정하고 `_`를 `-`로 씁니다. MCP boolean은 값(`--new-value false`)으로 받습니다. 고치는 명령은 이전 값 `--old-value`가 필수입니다 (0.3.0, `--force`는 없앰). 대상 ID 하나는 위치 인자이고, `page_id`는 `.`(현재 페이지)를 받습니다 (`delete_block`은 실수를 막으려고 받지 않음).

<!-- 이 절은 src/cli.js의 COMMANDS에서 만든 표입니다 (v0.3.0). 명령을 바꾸면 다시 만드세요 -->

총 47개 명령 (`plugin_sync` 제외). 서버 MCP 도구 33개는 모두 같은 이름의 명령이 있습니다.

### 시작

| 명령 | 같은 MCP 도구 | 위치 인자 | 옵션 | 필요 권한 | Undo | 설명 |
|---|---|---|---|---|---|---|
| `login` | CLI 전용 | - | `--with-token` (플래그)<br>`--no-browser` (플래그)<br>`--no-verify` (플래그) | - | X | 개인 토큰을 확인해 이 서버용으로 저장 (이후 --token·MYN_TOKEN 없이 동작) |
| `logout` | CLI 전용 | - | - | - | X | 이 서버용으로 저장한 토큰을 지운다 (서버의 토큰 폐기는 웹 화면에서) |
| `whoami` | CLI 전용 | - | - | - | X | 지금 쓰는 인증 (서버, 토큰 출처, 유효한지) |
| `doctor` | CLI 전용 | - | - | - | X | 연결 진단: 인증 정보 유무, 네트워크, 토큰 인증(401)·권한(403)을 나눠 알려 준다 (토큰 값은 출력하지 않음). 문제가 있으면 종료 코드 7(네트워크)·4(인증·권한) — 읽기 권한(pages_read·search·databases_read)만 확인합니다. 쓰기 권한은 바꾸지 않고는 확인할 수 없어 보지 않습니다 |
| `info` | CLI 전용 | - | - | - | X | 서버 상태와 연결 정보 (먼저 실행해 연결·인증을 확인) |

### 찾기·읽기

| 명령 | 같은 MCP 도구 | 위치 인자 | 옵션 | 필요 권한 | Undo | 설명 |
|---|---|---|---|---|---|---|
| `search_pages` | `search_pages` | `<query>` (생략 가능) | `--limit` (값)<br>`--parent-id` (값)<br>`--kind` (값)<br>`--edited-after` (값)<br>`--edited-before` (값)<br>`--offset` (값) | `search` | X | 제목·본문 검색. 조건을 주면 서버가 거른 뒤 나눠 준다 ({hits,total,offset,has_more,next_offset}) — 시각: YYYY-MM-DD(서버 시간대의 그날 0시), RFC 3339 또는 밀리초. 조건만 주고 검색어를 비우면 조건에 맞는 페이지를 최근 수정 순으로 |
| `list_pages` | `list_pages` | - | `--parent-id` (값)<br>`--limit` (값)<br>`--offset` (값) | `pages_read` | X | 페이지 트리 (사이드바 순서, 데이터베이스 행 제외). --parent-id면 그 아래만, --offset이면 {pages,total,offset,has_more,next_offset} |
| `read_page` | `read_page` | `<page_id>` (생략 가능) | `--heading` (값)<br>`--from-block` (값)<br>`--to-block` (값) | `pages_read` | X | 페이지 본문을 Markdown으로. --heading·--from-block·--to-block이면 그 구역만 ({page_id, markdown, blocks, range}) — --heading: 그 글이 들어간 첫 제목부터 같은 수준 이하의 다음 제목 앞까지. 없으면 제목 목록을 오류로 알려 준다. 블록 ID·종류 목록은 list_blocks |
| `list_blocks` | `list_blocks` | `<page_id>` (생략 가능) | `--format` (값)<br>`--offset` (값)<br>`--limit` (값) | `pages_read` | X | 페이지의 블록 ID·종류·글 (고치기 전에 block_id를 찾는다). --format markdown이면 블록마다 서식이 남은 Markdown도 — 응답 모양은 MCP list_blocks와 같다 ({page_id, title, blocks, total?, offset?, has_more?, next_offset?}). 블록 항목에는 MCP보다 많이 담는다 (할 일 checked, 이미지 source·caption, 북마크 url, 코드 language) |
| `get_blocks` | `get_blocks` | `<block_ids…>` | `--format` (값) | `pages_read` | X | 블록 여러 개 읽기 (최대 200개, 지워진 블록은 alive: false). 응답은 MCP get_blocks와 같은 {blocks} |
| `get_backlinks` | `get_backlinks` | `<page_id>` (생략 가능) | - | `pages_read` | X | 이 페이지를 링크·멘션한 페이지 |

### 페이지·블록 쓰기

| 명령 | 같은 MCP 도구 | 위치 인자 | 옵션 | 필요 권한 | Undo | 설명 |
|---|---|---|---|---|---|---|
| `use_page` | CLI 전용 | `<page_id>` (생략 가능) | `--clear` (플래그) | `pages_read` | X | (CLI 전용) 현재 페이지로 정한다. 이후 page_id 인자를 생략하거나 "."로 |
| `create_page` | `create_page` | `<title>` | `--parent-id` (값)<br>`--markdown` (값)<br>`--file` (값)<br>`--use` (플래그) | `pages_write` | O (`create`) | 새 페이지. --markdown·--file로 본문을 함께 넣고(CLI 추가 기능), --use면 현재 페이지로 |
| `append_markdown` | `append_markdown` | `<page_id>` (생략 가능) | `--markdown` (값)<br>`--file` (값) | `pages_write` | O (`create`) | 페이지 끝에 Markdown을 블록으로 붙인다 |
| `insert_markdown` | `insert_markdown` | `<page_id>` (생략 가능) | `--markdown` (값)<br>`--file` (값)<br>`--after-id` (값)<br>`--before-id` (값) | `pages_write` | O (`create`) | 블록 바로 뒤(--after-id)나 앞(--before-id)에 Markdown을 블록으로 넣는다 (둘 다 없으면 맨 끝) |
| `add_block` | CLI 전용 | `<parent_id>` | `--text` (값)<br>`--type` (값)<br>`--after-id` (값)<br>`--before-id` (값) | `pages_write` | O (`create`) | (CLI 전용) 블록 하나 넣기. 여러 줄·서식은 append_markdown·insert_markdown이 편하다 |
| `update_block_text` | `update_block_text` | `<block_id>` | `--old-value` (값, 필수)<br>`--new-value` (값, 필수)<br>`--expect` (값, `--old-value`의 예전 이름)<br>`--text` (값, `--new-value`의 예전 이름)<br>`--markdown` (값) | `pages_write` | O (`set_text`) | 블록 글(페이지면 제목) 전체 바꾸기. 지금 글이 --old-value와 같을 때만 바꾼다. 일부만 고칠 때는 replace_in_block — --old-value는 읽은 지금 글 전체(list_blocks·get_blocks의 text, 빈 블록이면 ""). 서식을 뺀 블록 글과 비교하고, 글이 없는 블록(이미지·파일·구분선 등)은 거절한다. 북마크는 제목 글이고, 제목이 없어 list_blocks의 text에 주소가 나오면 이전 값은 ""다. --markdown true면 --new-value를 인라인 Markdown(**굵게**, [링크](주소) 등)으로. 아니면 평문이라 기존 서식이 지워진다. 예전 이름 --expect(이전 값)·--text(새 값)도 받는다 |
| `replace_in_block` | `replace_in_block` | `<block_id>` | `--old-value` (값, 필수)<br>`--new-value` (값, 필수)<br>`--before-text` (값, `--old-value`의 예전 이름)<br>`--replace-text` (값, `--new-value`의 예전 이름)<br>`--replace-markdown` (값) | `pages_write` | O (`set_text`) | 블록 글의 한 곳만 바꾼다. 다른 글자의 서식(굵게·링크·코드)은 그대로. 그사이 바뀌었으면 409 — --old-value는 블록 안에 정확히 한 번 있어야 합니다 (표 행이면 모든 칸을 통틀어 한 번. 여러 곳이면 앞뒤 글을 더 넣어 좁히세요). 멘션(‣)에 걸치면 바꾸지 않습니다. 지우려면 --new-value "". --replace-markdown true면 --new-value를 인라인 Markdown으로 (아니면 바꾸는 자리의 서식을 이어받음). 예전 이름 --before-text(이전 값)·--replace-text(새 값)도 받는다 |
| `move_block` | `move_block` | `<block_id>` | `--after-id` (값)<br>`--before-id` (값)<br>`--parent-id` (값)<br>`--position` (값) | `pages_write` | O (`move_block`) | 블록을 옮긴다. 블록 ID·댓글·서식·하위 블록이 그대로 남는다 (순서를 바꿀 때 지우고 다시 쓰지 않는다). 페이지는 move_page |
| `set_block_type` | `set_block_type` | `<block_id>` | `--old-value` (값, 필수)<br>`--new-value` (값, 필수)<br>`--type` (값, `--new-value`의 예전 이름) | `pages_write` | O (`set_type`) | 블록 종류 바꾸기 (글·하위 블록은 그대로). 지금 종류가 --old-value와 같을 때만. session_undo로 되돌릴 수 있다 — 지금 종류는 list_blocks·get_blocks의 type. 글 블록끼리만 바꾼다 (표·페이지·이미지 같은 구조 블록은 거절). 예전 이름 --type(새 값)도 받는다 |
| `batch_edit` | `batch_edit` | - | `--edits` (값)<br>`--file` (값)<br>`--page-id` (값) | `pages_write (delete 항목은 pages_delete)` | X | 여러 수정을 한 번에 (최대 50개). 먼저 전부 검증하고 하나라도 틀리면 아무것도 바꾸지 않는다. 고치는 항목은 oldValue·newValue가 필수. 항목별 결과를 돌려준다 — edits 항목 (MCP batch_edit와 같은 모양): 고치기 {op: replace\|update_text\|set_type\|check, block_id, oldValue, newValue}, 그 밖 {op: insert_markdown\|move\|delete, …}. oldValue는 replace면 바꿀 부분, update_text면 글 전체, set_type이면 종류, check면 true/false. 예: [{"op":"replace","block_id":"…","oldValue":"지금 글","newValue":"새 글"},{"op":"check","block_id":"…","oldValue":false,"newValue":true}]. 파일은 배열 또는 {edits:[…]}. 예전 이름(before_text·replace_text, expect·text, type, checked)도 받지만 이전 값이 없으면 보내지 않는다. session_undo로는 되돌릴 수 없다 (list_page_history·restore_page_history로) |
| `check_block` | `check_block` | `<block_id>` | `--old-value` (값, 필수)<br>`--new-value` (값, 필수)<br>`--checked` (값, `--new-value`의 예전 이름) | `pages_write` | O (`check`) | 할 일 블록 체크(--new-value true)·해제(false). 지금 상태가 --old-value와 같을 때만 — 지금 상태는 list_blocks·get_blocks의 checked. 할 일(to_do) 블록만 됩니다. 예전 이름 --checked(새 값)도 받는다 |
| `move_page` | `move_page` | `<page_id>` | `--parent-id` (값)<br>`--root` (플래그) | `pages_delete` | O (`move`) | 페이지를 다른 페이지·폴더 아래(또는 최상위)로 옮긴다 — MCP는 parent_id가 없으면 최상위로 옮기지만, CLI는 실수를 막으려고 --root를 따로 받는다 |
| `delete_block` | `delete_block` | `<block_id>` | - | `pages_delete` | O (`delete`) | 블록·페이지를 휴지통으로 (session_undo·restore_block으로 되살릴 수 있다) — 잘못 지우지 않도록 현재 페이지 "."는 받지 않습니다. ID를 그대로 주세요 |
| `restore_block` | `restore_block` | `<block_id>` | - | `pages_delete` | X | 휴지통의 블록·페이지를 되살린다 (부모의 맨 끝에). 휴지통의 페이지 ID는 list_trash로 |

### 데이터베이스

| 명령 | 같은 MCP 도구 | 위치 인자 | 옵션 | 필요 권한 | Undo | 설명 |
|---|---|---|---|---|---|---|
| `list_databases` | `list_databases` | - | - | `databases_read` | X | 데이터베이스 목록 |
| `read_database` | `read_database` | `<database_id>` | - | `databases_read` | X | 속성(열)과 행. 값은 사람이 읽는 형태로 (선택지는 이름) |
| `add_database_row` | `add_database_row` | `<database_id>` | `--title` (값)<br>`--values` (값)<br>`--set` (값, 여러 번) | `pages_write` | O (`create`) | 행 추가 (선택지는 이름으로, 체크박스는 true/false). --values는 MCP values와 같은 JSON, --set은 CLI용 한 줄 쓰기 |
| `update_database_row` | `update_database_row` | `<row_id>` | `--old-value` (값, 필수)<br>`--new-value` (값, 필수)<br>`--values` (값, `--new-value`의 예전 이름)<br>`--title` (값)<br>`--set` (값, 여러 번) | `pages_write` | O (`props`) | 행의 제목·속성 값 바꾸기. 바꾸는 속성의 지금 값이 --old-value와 모두 같을 때만 — 두 값 모두 {"속성 이름": 값} 모양의 JSON이고, --new-value에 준 속성만 바뀐다. 바꾸는 속성은 --old-value에도 모두 있어야 한다 (비어 있으면 null). 지금 값과 같은 새 값은 쓰지 않는다 (서식·파일 링크가 남는다). 다중 선택·관계의 이전 값은 순서와 상관없이 비교한다. 파일 속성은 비우기만 된다. 지금 값은 read_database의 rows[].values를 그대로 쓴다. 제목은 제목 속성 이름(또는 title)으로. --title·--set은 새 값을 짧게 쓰는 방법이고 이전 값은 역시 --old-value에 준다. 예전 이름 --values(새 값)도 받는다. 예: --old-value '{"상태":"진행"}' --new-value '{"상태":"완료"}' |

### 댓글

| 명령 | 같은 MCP 도구 | 위치 인자 | 옵션 | 필요 권한 | Undo | 설명 |
|---|---|---|---|---|---|---|
| `list_comments` | `list_comments` | `<page_id>` (생략 가능) | `--unresolved-only` (값) | `comments_read` | X | 페이지의 댓글 토론과 댓글 (--unresolved-only true면 해결되지 않은 토론만) |
| `add_comment` | `add_comment` | `<page_id>` | `--text` (값)<br>`--block-id` (값) | `comments_write` | O (`comment_add`) | 새 댓글 토론 (페이지 또는 그 안의 블록에) |
| `reply_comment` | `reply_comment` | `<discussion_id>` | `--text` (값) | `comments_write` | O (`comment_reply`) | 답글 (해결된 토론이면 다시 열린다) |
| `resolve_comment` | `resolve_comment` | `<discussion_id>` | `--old-value` (값, 필수)<br>`--new-value` (값, 필수)<br>`--resolved` (값, `--new-value`의 예전 이름) | `comments_manage (v0.1.92까지의 서버는 comments_read도)` | O (`resolve`) | 토론 해결 표시(--new-value true)·다시 열기(false). 지금 상태가 --old-value와 같을 때만 — 지금 상태는 list_comments의 resolved. 예전 이름 --resolved(새 값)도 받는다 |
| `edit_comment` | `edit_comment` | `<comment_id>` | `--old-value` (값, 필수)<br>`--new-value` (값, 필수)<br>`--text` (값, `--new-value`의 예전 이름)<br>`--discussion-id` (값)<br>`--page-id` (값) | `comments_manage (v0.1.92까지의 서버는 comments_read도)` | X | 댓글 고치기 (되돌릴 수 없다). 지금 글이 --old-value와 같을 때만 — 지금 글은 list_comments의 comments[].text. 예전 이름 --text(새 값)도 받는다. 이전 값을 비교하지 않는 서버(v0.1.92까지)에서는 CLI가 지금 글을 읽어 비교하므로, 댓글이 현재 페이지(use_page)에 없으면 --discussion-id나 --page-id로 있는 곳을 알려 줘야 한다 (둘 다 list_comments에서 확인) |
| `delete_comment` | `delete_comment` | `<comment_id>` | `--old-value` (값, 필수)<br>`--discussion-id` (값)<br>`--page-id` (값) | `comments_manage (v0.1.92까지의 서버는 comments_read도)` | X | 댓글 하나 지우기 (되돌릴 수 없다. 마지막 댓글이면 토론도 사라진다). 지금 글이 --old-value와 같을 때만 — 지금 글은 list_comments의 comments[].text. 이전 값을 비교하지 않는 서버(v0.1.92까지)에서는 CLI가 지금 글을 읽어 비교하므로, 댓글이 현재 페이지(use_page)에 없으면 --discussion-id나 --page-id로 있는 곳을 알려 줘야 한다 (둘 다 list_comments에서 확인) |
| `delete_discussion` | CLI 전용 | `<discussion_id>` | `--old-value` (값, 필수) | `comments_manage (v0.1.92까지의 서버는 comments_read도)` | X | (CLI 전용) 토론 전체 지우기 (되돌릴 수 없다). 지금 댓글이 --old-value와 모두 같을 때만 — --old-value는 그 토론의 댓글 글을 모두 순서대로 담은 JSON 배열: list_comments --json에서 그 토론의 comments[].text. 예: --old-value '["첫 댓글","답글"]' |

### 휴지통·페이지 기록

| 명령 | 같은 MCP 도구 | 위치 인자 | 옵션 | 필요 권한 | Undo | 설명 |
|---|---|---|---|---|---|---|
| `list_trash` | `list_trash` | - | `--limit` (값)<br>`--offset` (값) | `pages_read` | X | 휴지통의 페이지 (최근 지운 순: ID·제목·원래 부모·지운 시각). restore_block으로 되살린다 |
| `list_page_history` | `list_page_history` | `<page_id>` (생략 가능) | `--limit` (값)<br>`--offset` (값) | `pages_read` | X | 페이지 기록 목록 (편집 전 자동 저장·직접 저장·복원 직전 등: 기록 ID·시각·사유·그때 제목·블록 수) |
| `preview_page_history` | `preview_page_history` | `<page_id>` (생략 가능) | `--snapshot-id` (값)<br>`--max-chars` (값) | `pages_read` | X | 기록 하나의 그때 본문(Markdown)과 지금과 다른 블록 요약 (diff_summary·changes) |
| `restore_page_history` | `restore_page_history` | `<page_id>` (생략 가능) | `--snapshot-id` (값) | `pages_delete` | X | 페이지를 기록 시점으로 되돌린다. 서버가 복원 직전 상태를 먼저 기록하므로 응답의 before 기록으로 다시 되돌릴 수 있다 — 기록 이후 생긴 블록은 휴지통으로 간다. 잠긴 페이지는 거절한다. 사용자가 요청했을 때만 쓴다 (session_undo로는 되돌리지 않는다) |

### 변경 알림·파일

| 명령 | 같은 MCP 도구 | 위치 인자 | 옵션 | 필요 권한 | Undo | 설명 |
|---|---|---|---|---|---|---|
| `list_changes` | `list_changes` | `<since>` (생략 가능) | `--wait-seconds` (값)<br>`--page-id` (값)<br>`--include-own` (플래그) | `pages_read` | X | 마지막으로 본 뒤(또는 since 번호 뒤) 바뀐 블록 목록. 처음이면 지금 번호만 기억한다. --wait-seconds면 새 변경을 그만큼 기다린다 — --page-id·--include-own은 CLI 추가 기능 (이 CLI 세션의 변경은 기본으로 뺀다). 30초보다 오래 기다리려면 watch_changes |
| `watch_changes` | CLI 전용 | - | `--page-id` (값)<br>`--count` (값)<br>`--wait` (값)<br>`--include-own` (플래그) | `pages_read` | X | (CLI 전용) 실시간 변경 알림을 기다린다 (사용자의 편집을 기다렸다 이어서 작업할 때). --json이면 한 줄에 하나 |
| `upload_file` | CLI 전용 | `<file>` | `--name` (값) | `pages_write` | X | (CLI 전용) 파일·이미지 업로드 → 주소(url). 본문에는 append_markdown의 Markdown ![설명](url)로 넣는다 |

### 세션

| 명령 | 같은 MCP 도구 | 위치 인자 | 옵션 | 필요 권한 | Undo | 설명 |
|---|---|---|---|---|---|---|
| `session_status` | CLI 전용 | - | - | - | X | (CLI 전용) 세션 상태 (서버, 현재 페이지, 탭 ID, 변경 번호, 기록 수) |
| `session_history` | CLI 전용 | - | `--limit` (값) | - | X | (CLI 전용) 되돌릴 수 있는 작업 기록 (최근이 위) |
| `session_undo` | CLI 전용 | - | `--steps` (값) | - | X | (CLI 전용) 이 서버에서 한 마지막 작업을 되돌린다 (그사이 바뀌었으면 덮어쓰지 않고 멈춤) |
| `session_clear` | CLI 전용 | - | `--yes` (플래그) | - | X | (CLI 전용) 되돌리기 기록과 현재 페이지를 지운다 (탭 ID는 그대로) |

---

## 3. 서버(`my_notions`) 대비 검토 및 개선 과제

### 3.1 확인 및 수정 완료된 버그 3건 (#2, #3, #4)

1. **`db set`의 `--title` 안내 불일치 (`src/commands/databases.js`)**
   - `propsFrom()`에서 `title` 속성을 만나면 `"제목은 --title로 줍니다"` 오류를 발생시키지만, `db set` 명령의 `options`에는 `--title`이 정의되어 있지 않습니다.
   - LLM이 오류 힌트를 보고 `mynotions db set <row> --title "새 제목"`을 호출하면 `Unknown option '--title'`(종료 코드 2)에 빠집니다.
   - **조치안:** `db set`에도 `--title` 옵션을 지원하고 `undo` 기록에 제목 변경을 포함.

2. **`changes since` / `changes watch`의 `--page` 필터 누락 (`src/commands/changes.js`)**
   - `--page .` 전달 시 `pageOf()`를 거치지 않아 현재 페이지 UUID로 치환되지 않으며, 결과적으로 아무 이벤트도 매칭되지 않습니다.
   - 또한 서버 `Change` 이벤트의 `parent`는 **직속 부모 블록 ID**만 담으므로(`my_notions/src/changes.rs`), 토글 내부 블록·중첩 목록·표 행(`table_row`의 부모는 `table` 블록) 편집은 `c.block === page || c.parent === page` 조건을 통과하지 못해 누락됩니다.
   - **조치안:** `pageOf()`로 `.`을 치환하고, 페이지 하위 블록 ID 집합을 기준으로 필터링(또는 서버 `Change`에 소유 페이지 ID 포함).

3. **표(`table_row`) 및 이미지(`image`) 블록 요약 시 정보 손실 (`src/core/richtext.js`)**
   - `summarizeBlock()`이 `b.properties?.title`만 읽어 `table_row`의 셀 값(`properties`의 열별 데이터)과 `image`의 경로가 모두 빈 문자열(`text: ""`)로 표시됩니다.
   - **조치안:** 서버 `mcp.rs`의 `compact_block`과 동일하게 `table_row`의 `cells` 및 결합 문자열, `image`의 URL/캡션을 요약 결과에 포함.

### 3.2 MCP(33개 도구) 대비 CLI 단독 사용 시 기능 격차

#### A. 서버 변경 없이 CLI에만 추가 가능한 기능 (토큰 REST 경로 이미 허용됨) — 0.1.5에서 모두 추가 (#5)
- **`search` 조건·페이징:** 서버 `GET /api/search`가 이미 지원하는 `parent_id`, `kind`(`page|folder|group|row`), `edited_after`, `edited_before`, `offset` 옵션 노출
- **`page append --before <block>`:** 서버 `POST /api/pages/:id/markdown`의 `before_id` 지원 연동
- **`block set-type <block> <type>`:** `PATCH /api/blocks/:id`의 `type` 변경 노출
- **`block replace <block> <before> <after>`:** 기존 인라인 서식(굵게·링크·코드)을 깨뜨리지 않는 부분 문자열 치환 (`block set-text`는 평문으로 덮어써 기존 서식이 사라짐)
- **`db set` 충돌 방지:** 이미 읽고 있는 이전 속성값을 `PATCH /api/blocks/:id`의 `base_properties`로 함께 전송해 동시 편집 덮어쓰기 방지
- **`comment list --unresolved`:** 미해결 댓글 스레드만 필터링
- **긴 문서 부분 읽기 / 블록 페이징:** `page show`의 제목 구역(`--heading`)·범위 지정, `block list`의 `--offset`·`--limit`

#### B. 서버 `rest_category` 토큰 허용 목록 확장이 필요한 기능 (`my_notions/src/mcp.rs`) — 0.2.0에서 허용 목록을 넓히는 대신 CLI가 `/mcp`로 같은 MCP 도구를 부르게 해 모두 해결 (`move_block`·`list_trash`·`list_page_history`·`preview_page_history`·`restore_page_history`·`list_blocks --format markdown`). 머리말 보존 가져오기는 하지 않음
현재 서버 내부 MCP는 호출할 수 있으나 외부 REST 토큰(`rest_category`)에서는 `403`으로 막혀 있는 경로:
- `POST /api/blocks/:id/move` — 블록 순서·부모 이동 (`move_block`)
- `GET /api/trash` — 휴지통 목록 조회 (`list_trash`, 현재 CLI는 ID를 알아야만 `block restore` 가능)
- `GET /api/pages/:id/history`, `GET /api/pages/:id/history/:snap`, `POST /api/pages/:id/history/:snap/restore` — 페이지 기록 목록·미리보기·복원
- `POST /api/blocks/markdown` — 블록별 서식 포함 Markdown 원문 읽기
- `POST /api/import/markdown` — YAML 머리말(`front_matter`)을 보존하는 단일 요청 새 페이지 임포트

### 3.3 운영 및 에이전트 연동 체크포인트 — 0.1.5에서 반영 (#6)

- `MY_NOTIONS_TOKEN` 보조 인식(순서: `--token` > `MYN_TOKEN` > 저장 토큰 > `MY_NOTIONS_TOKEN`), `--help --json`의 `args`·`options`·`note`, `page delete`의 `.` 안내, 플러그인 호스트는 README "자체 호스팅 서버와 플러그인"에 정리했다.

- **환경 변수 호환성:** 외부 스킬(`my-notions`)에서 사용하는 `MY_NOTIONS_TOKEN`과 CLI의 `MYN_TOKEN`이 이원화되어 있으므로 CLI에서 `MY_NOTIONS_TOKEN`을 보조(fallback)로 인식하면 설정 마찰을 줄일 수 있습니다.
- **플러그인 호스트 설정:** `.claude-plugin/plugin.json`의 `network.hosts`와 Codex용 `mcp.json`의 `url`이 기본 운영 도메인(`kyj.taild9f5f3.ts.net`)으로 고정되어 있어, 별도 자체 호스팅 서버에서 플러그인 사용 시 수정이 필요할 수 있습니다.
- **도움말 JSON 스키마:** `mynotions <명령> --help --json`이 현재 `{ usage, summary }`만 반환하므로, `args`·`options` 정의를 함께 출력하면 에이전트의 자동 복구 정확도가 높아집니다.
