# `mynotions` CLI 기능 · 파라미터 목록 및 검토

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

## 2. 전체 명령어 및 파라미터 명세 (8개 묶음, 40개 명령)

- **페이지 인자 규칙:** `page use <ID>`로 현재 페이지를 지정해 두면, `<page|.>` 표기 인자에 `.`을 넘길 수 있고 `[<page|.>]` 표기 인자는 아예 생략할 수 있습니다.

### 2.1 인증 · 플러그인 (`src/commands/auth.js`, `src/commands/plugin.js`)

| 명령 | 위치 인자 | 명령 옵션 | 호출 API | 필요 권한 | Undo | 동작 요약 |
|---|---|---|---|---|---|---|
| `login` | 없음 | `--with-token` (boolean, stdin에서 읽기)<br>`--no-browser` (boolean, 브라우저 열기 생략)<br>`--no-verify` (boolean, 서버 검증 생략)<br>*(전역 `--token` 함께 사용 가능)* | `GET /api/changes` | - | X | 토큰 형식(`mnt_`/`mntt_`)과 서버 유효성 확인 후 서버별로 `credentials.json`에 저장 (401 거부, 403은 경고 후 저장) |
| `logout` | 없음 | 없음 | 로컬 전용 | - | X | 현재 대상 서버의 저장된 토큰을 `credentials.json`에서 삭제 |
| `whoami` | 없음 | 없음 | `GET /getStatus`<br>`GET /api/changes` | - | X | 서버 인증 모드, 마스킹된 토큰, 토큰 출처(`--token`/`MYN_TOKEN`/파일/`MY_NOTIONS_TOKEN`), 유효 여부 확인 |
| `doctor` | 없음 | 없음 | `GET /getStatus`<br>`GET /api/pages/tree`·`/api/search`·`/api/databases` | - | X | 연결 진단: 인증 정보 없음·네트워크·401·403(전부면 원인 미확정, 일부면 기능 묶음)을 `problems[].cause`로 구분. 토큰 값 미출력. 문제 있으면 종료 코드 7·4 (#1) |
| `plugin sync` | 없음 | 없음 | 로컬 전용 | - | X | Claude 플러그인 환경 변수를 `credentials.json`에 동기화 (`SessionStart` hook용, 기본 무출력) |

### 2.2 서버 상태 · 검색 (`src/commands/pages.js`)

| 명령 | 위치 인자 | 명령 옵션 | 호출 API | 필요 권한 | Undo | 동작 요약 |
|---|---|---|---|---|---|---|
| `info` | 없음 | 없음 | `GET /getStatus` | - | X | 서버 상태, 인증 방식, 저장소 종류, 토큰 보유 여부, 현재 페이지, 세션 파일 경로 조회 |
| `search` | `[<query>]` (조건이 없으면 필수) | `--limit <1-100>` (기본 `30`)<br>`--parent <page\|.>`<br>`--kind page\|folder\|group\|row`<br>`--edited-after <시각>`<br>`--edited-before <시각>`<br>`--offset <N>` | `GET /api/search?q=&limit=&parent_id=&kind=&edited_after=&edited_before=&offset=` | `search` | X | 제목·본문 통합 검색. 조건이 없으면 예전 배열, 조건이 있으면 서버가 거른 뒤 `{hits,total,offset,has_more,next_offset}` (MCP `search_pages`와 같음) |

### 2.3 페이지 (`src/commands/pages.js`)

| 명령 | 위치 인자 | 명령 옵션 | 호출 API | 필요 권한 | Undo | 동작 요약 |
|---|---|---|---|---|---|---|
| `page list` | 없음 | 없음 | `GET /api/pages/tree` | `pages_read` | X | 사이드바 순서의 전체 페이지 트리(`id`, `title`, `parent`, `kind`, `favorite`) 조회 |
| `page show` | `[<page\|.>]` (생략 가능) | `--blocks` (boolean, 블록 목록으로 보기)<br>`--heading <제목 일부>` 또는 `--from <block>` `--to <block>` (구역만) | 기본: `GET /api/pages/:id/markdown`<br>`--blocks`: `GET /api/pages/:id?blocks=false`<br>구역: `POST /mcp` `read_page` | `pages_read` | X | 페이지 본문 Markdown 또는 블록 요약 목록. 구역 읽기는 서버 MCP `read_page`와 같은 결과 (없는 제목이면 제목 목록을 오류로) |
| `page use` | `[<page>]` (`--clear` 없을 때 필수, `.` 미지원) | `--clear` (boolean, 현재 페이지 해제) | `GET /api/pages/:id?blocks=false` | `pages_read` | X | 페이지 존재 확인 후 세션의 `currentPage`로 저장 (또는 해제) |
| `page create` | `<title>` (필수) | `--parent <page\|.>` (string)<br>`--markdown <글>` (string)<br>`--file <경로\|->` (string, `-`는 stdin)<br>`--use` (boolean, 생성 후 현재 페이지로 지정) | `POST /api/pages`<br>(본문 있을 때 `POST /api/pages/:id/markdown`) | `pages_write` | O (`create`) | 새 페이지 생성 및 선택적 Markdown 본문 블록 추가. 본문 저장만 실패하면 오류에 `page_id`·`stage: "markdown"`을 넣어 이어서 넣게 한다 (#1) |
| `page append` | `[<page\|.>]` (생략 가능) | `--markdown <글>` (string)<br>`--file <경로\|->` (string)<br>*(둘 중 하나 필수)*<br>`--after <block>` / `--before <block>` (string, 기준 블록 ID, 둘 중 하나) | `POST /api/pages/:id/markdown` (`after_id`·`before_id`) | `pages_write` | O (`create`) | 페이지 맨 끝 또는 특정 블록 바로 뒤·앞에 Markdown을 블록들로 변환해 추가 |
| `page rename` | `<page\|.>` (필수)<br>`<title>` (필수) | `--force` (boolean, 충돌 검사 생략) | `GET /api/pages/:id?blocks=false`<br>`PATCH /api/blocks/:id` | `pages_write` | O (`set_text`) | 페이지 제목 변경 (기본은 직전 `base_title`과 비교해 동시 수정 시 409) |
| `page move` | `<page\|.>` (필수) | `--parent <page>` (string)<br>`--root` (boolean)<br>*(둘 중 하나 필수)* | `GET /api/pages/:id?blocks=false`<br>`POST /api/pages/:id/move` | `pages_delete` | O (`move`) | 페이지를 다른 상위 페이지/폴더 아래 또는 최상위로 이동 |
| `page delete` | `<page>` (필수, `.` 미지원: 도움말 `note`에 안내, `.`이면 전용 오류) | 없음 | `DELETE /api/blocks/:id` | `pages_delete` | O (`delete`) | 페이지를 휴지통으로 이동 (현재 페이지였다면 `currentPage` 해제) |
| `page backlinks` | `[<page\|.>]` (생략 가능) | 없음 | `GET /api/pages/:id/backlinks` | `pages_read` | X | 해당 페이지를 링크·멘션한 페이지 목록 조회 |

### 2.4 블록 (`src/commands/blocks.js`)

| 명령 | 위치 인자 | 명령 옵션 | 호출 API | 필요 권한 | Undo | 동작 요약 |
|---|---|---|---|---|---|---|
| `block list` | `[<page\|.>]` (생략 가능) | `--offset <N>`<br>`--limit <N>` | `GET /api/pages/:id?blocks=false` | `pages_read` | X | 페이지 내 모든 하위 블록의 `id`, `type`, `text`, `parent_id`, `checked` 조회. 나눠 읽으면 `total`·`has_more`·`next_offset`도 |
| `block get` | `<ids...>` (가변 필수, 최대 200개) | 없음 | `GET /api/blocks?ids=…` | `pages_read` | X | 지정한 블록 ID들의 현재 내용 및 휴지통 여부(`alive`) 조회 |
| `block set-text` | `<block>` (필수)<br>`<text>` (필수) | `--expect <읽었던 글>` (string)<br>`--force` (boolean) | `GET /api/pages/:id?blocks=false`<br>`PATCH /api/blocks/:id` | `pages_write` | O (`set_text`) | 블록 텍스트 전체 교체 (`--expect` 지정 시 처음 읽은 글 기준 409 덮어쓰기 방지) |
| `block replace` | `<block>` (필수)<br>`<find>` (필수)<br>`<text>` (필수) | `--force` (boolean) | `GET /api/pages/:id?blocks=false`<br>`PATCH /api/blocks/:id` | `pages_write` | O (`set_text`) | 블록 글에서 한 곳만 바꾸고 다른 글자의 서식은 유지 (`base_title` 덮어쓰기 방지). 0곳·여러 곳·멘션에 걸침은 사용법 오류 |
| `block set-type` | `<block>` (필수)<br>`<type>` (필수) | 없음 | `GET /api/pages/:id?blocks=false`<br>`PATCH /api/blocks/:id` (`type`) | `pages_write` | O (`set_type`, 그사이 종류가 바뀌었으면 409) | 블록 종류 바꾸기 (`page`·`collection_view`는 제외) |
| `block check` | `<block>` (필수) | `--off` (boolean, 체크 해제) | `GET /api/pages/:id?blocks=false`<br>`PATCH /api/blocks/:id` | `pages_write` | O (`check`) | `to_do` 블록 체크 설정(기본) 또는 해제(`--off`) |
| `block add` | `<parent\|.>` (필수)<br>`<text>` (필수) | `--type <종류>` (string, 기본 `text`)<br>`--after <block>` (string)<br>`--before <block>` (string) | `POST /api/pages/:parent/blocks` | `pages_write` | O (`create`) | 페이지나 부모 블록(토글 등) 아래에 단일 평문 블록 추가 (`--after`가 `--before`보다 우선) |
| `block delete` | `<block>` (필수) | 없음 | `DELETE /api/blocks/:id` | `pages_delete` | O (`delete`) | 블록을 휴지통으로 이동 |
| `block restore` | `<block>` (필수) | 없음 | `POST /api/blocks/:id/restore` | `pages_delete` | X | 휴지통의 블록·페이지를 원래 부모의 맨 끝(`position: "end"`)으로 복원 |

### 2.5 데이터베이스 (`src/commands/databases.js`)

| 명령 | 위치 인자 | 명령 옵션 | 호출 API | 필요 권한 | Undo | 동작 요약 |
|---|---|---|---|---|---|---|
| `db list` | 없음 | 없음 | `GET /api/databases` | `databases_read` | X | 전체 데이터베이스 목록(`id`, `title`, `page_title`) 조회 |
| `db show` | `<db>` (필수) | 없음 | `GET /api/databases/:id` | `databases_read` | X | 스키마(`columns`)와 살아 있는 행(`rows`) 조회 (선택지 ID를 이름으로 디코딩) |
| `db add-row` | `<db>` (필수) | `--title <제목>` (string, 필수)<br>`--set <속성>=<값>` (string, 다중 지정 가능) | `GET /api/databases/:id`<br>`POST /api/pages/:db/blocks` | `pages_write` | O (`create`) | 데이터베이스에 새 행 추가 (속성명·선택지명 사용, 다중 선택은 쉼표 구분, 체크박스는 `true`/`false`) |
| `db set` | `<row>` (필수) | `--title <새 제목>` (string)<br>`--set <속성>=<값>` (string, 다중 지정 가능, `속성=`처럼 비우면 `null`로 삭제)<br>*(둘 중 하나 이상 필수)*<br>`--force` (boolean, 충돌 검사 생략) | `GET /api/pages/:id?blocks=false`<br>`PATCH /api/blocks/:id` | `pages_write` | O (`props`) | 데이터베이스 행의 제목·속성 값 변경 (`base_title`·`base_properties` 덮어쓰기 방지 포함) |

### 2.6 댓글 (`src/commands/comments.js`)

| 명령 | 위치 인자 | 명령 옵션 | 호출 API | 필요 권한 | Undo | 동작 요약 |
|---|---|---|---|---|---|---|
| `comment list` | `[<page\|.>]` (생략 가능) | `--unresolved` (boolean, 해결되지 않은 토론만) | `GET /api/pages/:id/discussions` | `comments_read` | X | 페이지의 댓글 토론 스레드 및 댓글 목록 조회 |
| `comment add` | `<page\|.>` (필수)<br>`<text>` (필수) | `--block <block>` (string, 특정 블록 지정) | `POST /api/pages/:id/discussions` | `comments_write` | O (`comment_add`) | 페이지 전체 또는 특정 블록에 새 댓글 토론 생성 |
| `comment reply` | `<discussion>` (필수)<br>`<text>` (필수) | 없음 | `POST /api/discussions/:id/comments` | `comments_write` | O (`comment_reply`) | 토론에 답글 작성 (해결된 토론이면 자동으로 다시 열림) |
| `comment resolve` | `<discussion>` (필수) | `--reopen` (boolean, 다시 열기) | `PATCH /api/discussions/:id` | `comments_manage` | O (`resolve`) | 토론을 해결됨으로 표시하거나 다시 열기(`--reopen`) |
| `comment edit` | `<comment>` (필수)<br>`<text>` (필수) | 없음 | `PATCH /api/comments/:id` | `comments_manage` | X | 개별 댓글 내용 수정 (되돌리기 불가) |
| `comment delete` | `<comment>` (필수) | 없음 | `DELETE /api/comments/:id` | `comments_manage` | X | 개별 댓글 영구 삭제 (마지막 댓글이면 토론도 함께 삭제, 되돌리기 불가) |
| `comment delete-thread` | `<discussion>` (필수) | 없음 | `DELETE /api/discussions/:id` | `comments_manage` | X | 댓글 토론 스레드 전체 영구 삭제 (되돌리기 불가) |

### 2.7 변경 알림 · 파일 업로드 (`src/commands/changes.js`)

| 명령 | 위치 인자 | 명령 옵션 | 호출 API | 필요 권한 | Undo | 동작 요약 |
|---|---|---|---|---|---|---|
| `changes since` | `[<seq>]` (정수, 생략 시 세션 `lastSeq`) | `--page <page\|.>` (string)<br>`--include-own` (boolean, 이 CLI 세션 변경 포함) | `GET /api/changes`<br>`GET /api/changes?since=` | `pages_read` | X | 기준 번호 이후 변경 블록 조회 (중첩 블록·표 행 포함, `X-Tab-Id`로 자기 변경 기본 제외) |
| `changes watch` | 없음 | `--page <page\|.>` (string)<br>`--count <N>` (string, 받을 건수)<br>`--wait <초>` (string, 대기 제한 초)<br>`--include-own` (boolean) | `GET /api/changes/stream` (SSE) | `pages_read` | X | 실시간 변경 이벤트 스트림 수신 (`--json` 시 이벤트별 JSONL 출력 후 마지막 줄에 요약 봉투 출력) |
| `upload` | `<file>` (로컬 파일 경로, 필수) | `--name <표시 이름>` (string, 기본 파일명) | `POST /api/upload?name=` | `pages_write` | X | 바이너리 파일·이미지 업로드 후 상대 `url`, `absolute_url`, 삽입용 `markdown` 조각 반환 |

### 2.8 로컬 세션 (`src/commands/session.js`)

| 명령 | 위치 인자 | 명령 옵션 | 호출 API | 필요 권한 | Undo | 동작 요약 |
|---|---|---|---|---|---|---|
| `session status` | 없음 | 없음 | 로컬 전용 | - | X | 대상 서버, 토큰 유무, 세션 파일 경로, `tab_id`, `current_page`, `last_seq`, `history` 수 출력 |
| `session history` | 없음 | `--limit <N>` (1 이상 정수, 기본 `20`) | 로컬 전용 | - | X | 세션에 기록된 되돌리기 가능 작업 내역(최대 50건 보관) 최신순 출력 |
| `session undo` | 없음 | `--steps <N>` (1~50 정수, 기본 `1`) | 역연산 REST API 호출 | 각 역연산 권한 | - | 현재 서버에서 수행한 최근 작업을 `N`단계 역순으로 되돌림 (`set_text`는 `base_title` 충돌 검사 유지) |
| `session clear` | 없음 | `--yes` (boolean, 필수) | 로컬 전용 | - | X | 세션 파일의 `history`와 `currentPage` 초기화 (`tabId`와 `lastSeq`는 유지) |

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

#### B. 서버 `rest_category` 토큰 허용 목록 확장이 필요한 기능 (`my_notions/src/mcp.rs`)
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
