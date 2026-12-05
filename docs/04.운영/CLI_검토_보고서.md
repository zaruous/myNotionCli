# `my_notion_cli` 기능·파라미터 목록 및 검토 보고서

> **기록 문서 (v0.1.4 기준).** v0.2.0에서 명령 이름이 서버 MCP 도구 이름으로 바뀌어 이 문서의 명령 이름(`page show` 등)은 지금과 다릅니다. 지금 명령은 [CLI_기능_및_파라미터_목록.md](CLI_기능_및_파라미터_목록.md) §2를 보세요.

대상 버전: `cli-anything-mynotions` **v0.1.4** ([`src/cli.js`](../../src/cli.js#L18))  
메인 서버: `my_notions` (`src/server.rs`, `src/mcp.rs`, `src/llms.txt`)

---

## 1. 아키텍처 역할 분담 (`my_notions` ↔ `my_notion_cli`)

```mermaid
flowchart LR
    LLM["LLM 에이전트 (Claude Code / Codex / CLI)"]
    CLI["my_notion_cli (mynotions)"]
    MCP["POST /mcp (33개 도구)"]
    REST["REST API + SSE (/api/*)"]
    ENG["my_notions Engine (SQLite / PG)"]

    LLM -->|"쉘 실행 (--json)"| CLI
    LLM -->|"Streamable HTTP"| MCP
    CLI -->|"Bearer mnt_... + X-Tab-Id"| REST
    MCP -->|"내부 Router 직접 호출"| REST
    REST --> ENG
```

- **`my_notions` 서버**는 개인 API 토큰(`mnt_…`)에 대해 ① **허용된 REST 경로 화이트리스트**(`src/mcp.rs` `rest_category`)와 ② **내장 MCP 엔드포인트(`POST /mcp`, 33개 도구)**를 함께 제공합니다.
- **`my_notion_cli` 저장소**는 단순 바이너리만이 아니라 **CLI 실행 파일(`mynotions`) + 에이전트 스킬([`SKILL.md`](../../skills/cli-anything-mynotions/SKILL.md)) + MCP 연결 설정([`.mcp.json`](../../.mcp.json), [`mcp.json`](../../mcp.json)) + 동기화 훅(`plugin sync`)**을 묶은 통합 에이전트 패키지입니다.
- MCP가 연결된 환경에서는 정교한 편집을 MCP가 담당하고, CLI는 **파일 바이너리 업로드(`upload`)**, **30초 초과 장시간 SSE 변경 대기(`changes watch`)**, **다단계 로컬 되돌리기(`session undo`)**, **인증 관리(`login`/`whoami`)**를 보완합니다. 반면 **MCP 없이 CLI 단독으로 LLM이 호출하는 환경**에서는 아래 4장의 커버리지 격차가 직접 드러납니다.

---

## 2. 전역 파라미터 · 환경 변수 · 종료 코드

### 2.1 전역 옵션 ([`src/cli.js`](../../src/cli.js#L22-L30))

| 옵션 | 타입 | 우선순위 및 기본값 | 설명 |
|---|---|---|---|
| `--server <주소>` | `string` | `--server` > `MYN_SERVER` > `credentials.json`의 `default_server` > `https://kyj.taild9f5f3.ts.net` | 대상 My Notions 서버 주소 |
| `--token <토큰>` | `string` | `--token` > `MYN_TOKEN` > `credentials.json`의 서버별 토큰 | 개인 API 토큰(`mnt_…` / `mntt_…`) |
| `--json` | `boolean` | 기본 `false` | `{"ok":true,"data":…}` / `{"ok":false,"error":…}` 한 줄 JSON 출력 (`changes watch`는 JSONL) |
| `--session <파일>` | `string` | `--session` > `MYN_SESSION` > `~/.mynotions/session.json` | 현재 페이지(`currentPage`), `tabId`, `lastSeq`, `history`(최대 50건) 저장 |
| `--timeout <초>` | `string` | 기본 `30` (양수 초) | HTTP 요청 타임아웃 |
| `-h`, `--help` | `boolean` | - | 전체 또는 개별 명령 도움말 (`help <묶음>` 지원) |
| `--version` | `boolean` | - | CLI 버전 출력 (`0.1.4`) |

- **추가 환경 변수:** `MYN_CREDENTIALS`(기본 `~/.mynotions/credentials.json`), `MYN_DEBUG`(비-CliError 스택 출력), `CLAUDE_PLUGIN_OPTION_SERVER`, `CLAUDE_PLUGIN_OPTION_API_TOKEN`
- **대화형 REPL:** 인자 없이 TTY에서 `mynotions` 실행 시 진입 (`exit` / `quit` 종료)

### 2.2 종료 코드 ([`src/core/errors.js`](../../src/core/errors.js#L4-L15))

| 종료 코드 | 에러 코드 (`error.code`) | HTTP 상태 | 의미 |
|---:|---|---|---|
| `0` | - | 2xx | 성공 |
| `1` | `error` / `http_error` / `not_undoable` | 기타 | 일반 오류 |
| `2` | `usage` | - | 명령·인자·옵션 사용법 오류 |
| `3` | `not_found` / `nothing_to_undo` | 404 | 대상 ID 없음(휴지통 포함) 또는 되돌릴 기록 없음 |
| `4` | `unauthorized` / `forbidden` | 401, 403 | 토큰 누락·만료, 권한 묶음 미허용, IP 제한 |
| `5` | `conflict` | 409 | 동시 편집 충돌 (`error.latest`에 최신 블록 요약 포함) |
| `6` | `locked` | 423 | 잠긴 페이지 편집 시도 |
| `7` | `network` | - | 연결 실패 또는 시간 초과 |
| `8` | `server_error` | 5xx | 서버 내부 오류 |
| `9` | `bad_request` / `too_large` | 400, 413 | 잘못된 요청 형식 또는 본문 크기 초과 |

---

## 3. `my_notion_cli` 전체 기능 및 파라미터 목록 (8개 묶음, 총 40개 명령)

> [!NOTE]
> `<페이지|.>` 표기는 `mynotions page use <ID>`로 현재 페이지를 지정해 둔 경우 `.`으로 대체 가능함을 뜻하며, `[<페이지|.>]`처럼 대괄호로 감싼 명령은 인자 자체를 생략할 수 있습니다.

### 3.1 인증 및 플러그인 ([`src/commands/auth.js`](../../src/commands/auth.js), [`src/commands/plugin.js`](../../src/commands/plugin.js))

| 명령 | 위치 인자 | 명령별 옵션 | 호출 API | 권한 묶음 | Undo |
|---|---|---|---|---|---|
| `login` | 없음 | `--with-token`(stdin), `--no-browser`, `--no-verify` (+ 전역 `--token`) | `GET /api/changes` | - | - |
| `logout` | 없음 | 없음 | 로컬 파일 삭제 | - | - |
| `whoami` | 없음 | 없음 | `GET /getStatus`, `GET /api/changes` | - | - |
| `plugin sync` | 없음 | 없음 | 로컬 동기화 (Claude hook용 무출력) | - | - |

### 3.2 상태 · 검색 · 페이지 ([`src/commands/pages.js`](../../src/commands/pages.js))

| 명령 | 위치 인자 | 명령별 옵션 | 호출 API | 권한 묶음 | Undo |
|---|---|---|---|---|---|
| `info` | 없음 | 없음 | `GET /getStatus` | - | - |
| `search` | `<query>` | `--limit <1-100>` (기본 30) | `GET /api/search?q=&limit=` | `search` | - |
| `page list` | 없음 | 없음 | `GET /api/pages/tree` | `pages_read` | - |
| `page show` | `[<page\|.>]` | `--blocks` (블록 트리 요약 출력) | `GET /api/pages/:id/markdown` (또는 `?blocks=false`) | `pages_read` | - |
| `page use` | `[<page>]` | `--clear` | `GET /api/pages/:id?blocks=false` | `pages_read` | - |
| `page create` | `<title>` | `--parent <page\|.>`, `--markdown <글>`, `--file <경로\|->`, `--use` | `POST /api/pages` (+ `POST /api/pages/:id/markdown`) | `pages_write` | O (`create`) |
| `page append` | `[<page\|.>]` | `--markdown <글>` 또는 `--file <경로\|->` (필수 택1), `--after <block>` | `POST /api/pages/:id/markdown` | `pages_write` | O (`create`) |
| `page rename` | `<page\|.>` `<title>` | `--force` (기본은 `base_title` 비교) | `GET /api/pages/:id?blocks=false` → `PATCH /api/blocks/:id` | `pages_write` | O (`set_text`) |
| `page move` | `<page\|.>` | `--parent <새 상위>` 또는 `--root` (필수 택1) | `GET /api/pages/:id?blocks=false` → `POST /api/pages/:id/move` | `pages_delete` | O (`move`) |
| `page delete` | `<page>` (`.` 미지원) | 없음 | `DELETE /api/blocks/:id` | `pages_delete` | O (`delete`) |
| `page backlinks` | `[<page\|.>]` | 없음 | `GET /api/pages/:id/backlinks` | `pages_read` | - |

### 3.3 블록 ([`src/commands/blocks.js`](../../src/commands/blocks.js))

| 명령 | 위치 인자 | 명령별 옵션 | 호출 API | 권한 묶음 | Undo |
|---|---|---|---|---|---|
| `block list` | `[<page\|.>]` | 없음 | `GET /api/pages/:id?blocks=false` | `pages_read` | - |
| `block get` | `<ids...>` (최대 200) | 없음 | `GET /api/blocks?ids=…` | `pages_read` | - |
| `block set-text` | `<block>` `<text>` | `--expect <읽었던 글>`, `--force` | `GET /api/pages/:id?blocks=false` → `PATCH /api/blocks/:id` | `pages_write` | O (`set_text`) |
| `block check` | `<block>` | `--off` (체크 해제) | `GET /api/pages/:id?blocks=false` → `PATCH /api/blocks/:id` | `pages_write` | O (`check`) |
| `block add` | `<parent\|.>` `<text>` | `--type <종류>`(기본 `text`), `--after <block>`, `--before <block>` | `POST /api/pages/:parent/blocks` | `pages_write` | O (`create`) |
| `block delete` | `<block>` | 없음 | `DELETE /api/blocks/:id` | `pages_delete` | O (`delete`) |
| `block restore` | `<block>` | 없음 | `POST /api/blocks/:id/restore` (`{position:"end"}`) | `pages_delete` | X |

### 3.4 데이터베이스 ([`src/commands/databases.js`](../../src/commands/databases.js))

| 명령 | 위치 인자 | 명령별 옵션 | 호출 API | 권한 묶음 | Undo |
|---|---|---|---|---|---|
| `db list` | 없음 | 없음 | `GET /api/databases` | `databases_read` | - |
| `db show` | `<db>` | 없음 | `GET /api/databases/:id` | `databases_read` | - |
| `db add-row` | `<db>` | `--title <제목>` (필수), `--set <속성>=<값>` (반복 가능) | `GET /api/databases/:id` → `POST /api/pages/:db/blocks` | `pages_write` | O (`create`) |
| `db set` | `<row>` | `--set <속성>=<값>` (필수, 반복 가능, 빈 값이면 삭제) | `GET /api/pages/:id?blocks=false` → `PATCH /api/blocks/:id` | `pages_write` | O (`props`) |

### 3.5 댓글 ([`src/commands/comments.js`](../../src/commands/comments.js))

| 명령 | 위치 인자 | 명령별 옵션 | 호출 API | 권한 묶음 | Undo |
|---|---|---|---|---|---|
| `comment list` | `[<page\|.>]` | 없음 | `GET /api/pages/:id/discussions` | `comments_read` | - |
| `comment add` | `<page\|.>` `<text>` | `--block <block>` | `POST /api/pages/:id/discussions` | `comments_write` | O (`comment_add`) |
| `comment reply` | `<discussion>` `<text>` | 없음 | `POST /api/discussions/:id/comments` | `comments_write` | O (`comment_reply`) |
| `comment resolve` | `<discussion>` | `--reopen` | `PATCH /api/discussions/:id` | `comments_manage` | O (`resolve`) |
| `comment edit` | `<comment>` `<text>` | 없음 | `PATCH /api/comments/:id` | `comments_manage` | X |
| `comment delete` | `<comment>` | 없음 | `DELETE /api/comments/:id` | `comments_manage` | X |
| `comment delete-thread` | `<discussion>` | 없음 | `DELETE /api/discussions/:id` | `comments_manage` | X |

### 3.6 변경 알림 · 파일 업로드 ([`src/commands/changes.js`](../../src/commands/changes.js))

| 명령 | 위치 인자 | 명령별 옵션 | 호출 API | 권한 묶음 | Undo |
|---|---|---|---|---|---|
| `changes since` | `[<seq>]` | `--page <page>`, `--include-own` | `GET /api/changes` / `?since=` | `pages_read` | - |
| `changes watch` | 없음 | `--page <page>`, `--count <N>`, `--wait <초>`, `--include-own` | `GET /api/changes/stream` (SSE) | `pages_read` | - |
| `upload` | `<file>` | `--name <표시 이름>` | `POST /api/upload?name=` (raw bytes) | `pages_write` | X |

### 3.7 로컬 세션 ([`src/commands/session.js`](../../src/commands/session.js))

| 명령 | 위치 인자 | 명령별 옵션 | 동작 | Undo |
|---|---|---|---|---|
| `session status` | 없음 | 없음 | 서버, 토큰 유무, `tab_id`, `current_page`, `last_seq`, `history` 개수 확인 | - |
| `session history` | 없음 | `--limit <N>` (기본 20) | 로컬 세션 파일에 기록된 되돌리기 가능 작업 조회 | - |
| `session undo` | 없음 | `--steps <N>` (기본 1) | 현재 서버의 최근 작업을 역순으로 되돌림 (`base_title` 충돌 검사 포함) | - |
| `session clear` | 없음 | `--yes` (필수) | `history`와 `currentPage` 초기화 (`tabId` 유지) | - |

---

## 4. 심층 검토: 버그 · 불일치 · 기능 격차 분석

### 4.1 즉시 수정이 권장되는 버그 및 동작 결함 (High Priority)

> [!WARNING]
> 아래 3건은 LLM이 정상적인 추론으로 명령을 호출했을 때 오작동하거나 조용히 데이터를 놓치는 실제 결함입니다.

1. **`db set`의 잘못된 `--title` 유도 메시지 버그** ([`src/commands/databases.js`](../../src/commands/databases.js#L61-L63), [#2](https://github.com/zaruous/myNotionCli/issues/2))
   - `propsFrom()`을 `db add-row`와 `db set`이 공유하면서, `db set <row> --set 제목=새이름`(또는 `title=...`) 호출 시 `"제목은 --title로 줍니다"` 오류를 던집니다.
   - 그러나 정작 `db set`의 `options`에는 `--title`이 정의되어 있지 않아, 에이전트가 오류 안내를 따라 `db set <row> --title "새이름"`을 재실행하면 `strict: true` 파서에서 `Unknown option '--title'`(종료 코드 2)이 발생합니다.
   - **개선안:** MCP `update_database_row`처럼 `db set`에도 `--title <새 제목>` 옵션을 추가하고(`--set` 없이 `--title`만 단독 사용도 허용), `undo`에 제목 변경도 함께 기록합니다.

2. **`changes since` / `changes watch`의 `--page` 필터 결함 2가지** ([`src/commands/changes.js`](../../src/commands/changes.js#L15), [#3](https://github.com/zaruous/myNotionCli/issues/3))
   - **`.` 미해석:** 다른 모든 명령과 달리 `opts.page`에 `pageOf(ctx, opts.page)`를 적용하지 않아, 에이전트가 `mynotions changes watch --page .`을 실행하면 문자열 `'.'`과 UUID를 비교해 **영원히 이벤트를 수신하지 못합니다**.
   - **중첩 블록·표 셀 변경 누락:** 서버 `Change` 이벤트의 `parent`는 **직속 부모 블록 ID**만 담습니다(`block.parent_id`). 따라서 토글 하위 블록, 들여쓰기 목록, 특히 **표 행(`table_row` → 부모가 `table` 블록)**을 사용자가 수정하면 `c.block === page || c.parent === page`가 거짓이 되어 알림이 누락됩니다.
   - **개선안:** CLI에서 `opts.page`를 `pageOf`로 해석하고, 감시 시작 시 `readNode(ctx, page)`로 하위 블록 ID 집합(`Set`)을 캐시(새 블록 추가 시 `c.parent`가 집합에 있으면 집합에 편입)하거나, 서버 `Change` 구조체에 소유 페이지 필드를 추가하는 것이 정확합니다.

3. **표(`table_row`) 및 이미지(`image`) 블록 요약 시 내용 소실** ([`src/core/richtext.js`](../../src/core/richtext.js#L16-L23), [#4](https://github.com/zaruous/myNotionCli/issues/4))
   - CLI `summarizeBlock()`은 오직 `b.properties?.title`만 평문으로 추출합니다.
   - 그 결과 `block list`나 `block get`으로 표가 있는 문서를 조회하면 모든 `table_row`가 `{"type":"table_row","text":""}`로만 나와 LLM이 어떤 행인지 식별할 수 없습니다(반면 서버 `mcp.rs`의 `compact_block`은 `cells` 맵과 `" | "` 결합 문자열을 반환함). 이미지 블록의 URL/캡션 역시 `summarizeBlock`에서 빠집니다.

---

### 4.2 서버(`my_notions`)는 이미 지원하지만 CLI에서 빠진 기능 ([#5](https://github.com/zaruous/myNotionCli/issues/5))

에이전트가 MCP 없이 `mynotions` CLI만으로 작업할 때(`Codex` 단독 CLI 모드, 쉘 자동화 등), 서버에 이미 구현된 기능 중 아래 항목들이 CLI에 노출되어 있지 않습니다.

#### A. 서버 수정 없이 **CLI 코드만으로 즉시 추가 가능한 항목** (토큰 REST 화이트리스트 이미 허용됨)

| 영역 | 서버 지원 현황 | CLI 현황 | 권장 CLI 보강안 |
|---|---|---|---|
| **검색 필터·페이징** | `GET /api/search`가 `parent_id`, `kind`, `edited_after`, `edited_before`, `offset` 지원 | `--limit`만 지원 | `search`에 `--parent`, `--kind`, `--after`, `--before`, `--offset` 추가 |
| **Markdown 앞쪽 삽입** | `POST /api/pages/:id/markdown`이 `before_id` 지원 | `page append`에 `--after`만 있고 `--before` 없음 | `page append`(또는 `page insert`)에 `--before <block>` 추가 |
| **블록 종류 변경** | `PATCH /api/blocks/:id`가 `type` 변경 지원 | 미지원 | `block set-type <block> <type>` 추가 (undo 지원 포함) |
| **인라인 서식 보존·부분 수정** | MCP `replace_in_block`은 블록을 읽고 리치 텍스트 세그먼트 단위로 치환 후 `PATCH /api/blocks/:id` 호출 | `block set-text`가 평문 `[[text]]`로 덮어써 **굵게·링크·코드 서식이 모두 증발** | `block replace <block> <before> <after>` 추가 (`base_title` 동시 전송으로 충돌 방지) |
| **DB 속성 충돌 방지** | `PATCH /api/blocks/:id`가 `base_properties` 지원 | `db set`과 `undo(props)`가 `base_properties` 없이 덮어씀 | `db set`에서 읽은 `before`를 `base_properties`로 전송 (`--force` 시 생략) |
| **미해결 댓글 필터** | MCP `list_comments(unresolved_only)` 지원 | 전체 댓글만 출력 | `comment list --unresolved` 옵션 추가 |
| **긴 문서 부분 조회** | MCP `read_page(heading, from_block, to_block)` 및 `list_blocks(offset, limit)` 지원 | 항상 전체 문서/전체 블록 반환 (토큰 낭비) | `page show --heading <글> --from <id> --to <id>`, `block list --offset --limit` 추가 |

#### B. 서버 `rest_category` 토큰 화이트리스트 확장이 함께 필요한 항목 (`my_notions/src/mcp.rs`)

현재 서버에서 MCP(`/mcp`)로는 허용되지만 REST 토큰 직접 호출(`rest_category`)에서는 막혀 있어(`403`) CLI에 넣으려면 서버 화이트리스트에도 함께 열어야 하는 경로들입니다:

1. **블록 순서·부모 이동:** `POST /api/blocks/:id/move` → `Category::PagesWrite` (MCP `move_block` 대응)
2. **휴지통 목록 조회:** `GET /api/trash` → `Category::PagesRead` (MCP `list_trash` 대응 — 현재 CLI는 `block restore <id>`만 있고 휴지통에 어떤 ID가 있는지 조회할 방법이 없음)
3. **페이지 기록(스냅샷) 조회·미리보기·복원:** `GET /api/pages/:id/history`, `GET /api/pages/:id/history/:snap` (`PagesRead`), `POST /api/pages/:id/history/:snap/restore` (`PagesDelete`)
4. **블록 서식 포함 Markdown 추출:** `POST /api/blocks/markdown` (`PagesRead` — 읽기 전용인데 `POST`라 현재 막혀 있음; 열리면 CLI `block get --markdown` 구현 가능)
5. **YAML 머리말 포함 단일 요청 페이지 생성:** `POST /api/import/markdown` (`PagesWrite` — 현재 `page create --file`은 빈 페이지 생성 후 본문 추가 2단계로 동작해 YAML `front_matter`가 문서 헤더 블록으로 변환되지 않음)

---

### 4.3 에이전트 운용·보안·일관성 세부 검토 ([#6](https://github.com/zaruous/myNotionCli/issues/6))

1. **환경 변수 명칭 이원화 (`MYN_TOKEN` vs `MY_NOTIONS_TOKEN`)**
   - 외부 로컬 스킬(`my-notions`)은 `MY_NOTIONS_TOKEN`을 사용하고, `my_notion_cli`([`src/core/client.js`](../../src/core/client.js#L16))는 `MYN_TOKEN`을 사용합니다.
   - `resolveToken`에서 `env.MYN_TOKEN || env.MY_NOTIONS_TOKEN`을 함께 읽도록 하면 에이전트 간 환경 불일치를 줄일 수 있습니다.

2. **토큰 명령줄 노출 주의 유도**
   - 전역 `--token <토큰>`과 `login --token <토큰>`은 프로세스 인자(`ps`, 쉘 히스토리, 에이전트 트랜스크립트)에 토큰 원문이 남습니다. 에이전트용 도움말(`helpText`)에서는 `--token`보다 `MYN_TOKEN` 환경 변수나 `login --with-token`(stdin)을 우선 안내하는 편이 안전합니다.

3. **플러그인 매니페스트 호스트 고정 이슈**
   - Claude 플러그인 설정([`.claude-plugin/plugin.json`](../../.claude-plugin/plugin.json#L18-L37))은 `userConfig.server`로 사용자 지정 서버 주소를 입력받으면서도 `network.hosts`에는 `["kyj.taild9f5f3.ts.net"]`만 하드코딩되어 있고, OpenAI/Codex용 [`mcp.json`](../../mcp.json#L6)도 운영 서버 URL이 고정되어 있습니다. 자체 호스팅/로컬 서버 사용 시 제약 여부를 점검할 필요가 있습니다.

4. **위치 인자 `<page|.>` 생략 규칙 통일성**
   - 읽기류(`page show`, `block list`, `comment list`)와 `page append`는 페이지 인자 생략 시 `currentPage`를 쓰지만, `comment add <page|.> <text>`, `block add <parent|.> <text>`, `page move <page|.>`는 생략 불가(`.` 명시 필요)이고 `page delete <page>`는 `.`조차 거부합니다(`needId` 직접 호출). `page delete`의 `.` 거부는 오삭제 방지용으로 타당하나 `usage` 설명에 `(현재 페이지 '.' 사용 불가)`를 명시하면 에이전트의 시행착오(종료 코드 2)를 줄일 수 있습니다.

5. **`--help --json`의 스키마 정보 보강 여지** ([`src/cli.js`](../../src/cli.js#L156-L158))
   - 현재 `mynotions <명령> --help --json`은 `{ usage, summary }` 문자열만 반환합니다. 이미 각 명령 객체에 선언되어 있는 `args`와 `options` 메타데이터를 함께 내려주면 LLM이 사용법 오류(코드 2) 후 정확한 플래그 타입(`boolean` vs `string`, `multiple`)을 즉시 파악할 수 있습니다.
