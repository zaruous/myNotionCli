# My Notions CLI 분석·대응표 (SOP)

CLI-Anything에서 대상 소프트웨어를 분석한 문서에 해당합니다.
CLI가 부르는 서버 API와, 그 API의 동작 규칙을 정리했습니다. 서버 쪽 계약서는 서버가 내주는 `/llms.txt`입니다 (My Notions 서버 저장소의 `src/llms.txt`).

## 백엔드

- **서버:** Rust axum 서버 하나가 REST API, 변경 알림(SSE), MCP(`/mcp`)를 함께 제공합니다.
- **저장소:** SQLite(로컬)이나 PostgreSQL(여러 사용자)입니다.
- **인증:** 로컬 모드는 인증이 없습니다. GitLab 로그인 모드에서는 개인 토큰 `Authorization: Bearer mnt_…`이 필요합니다.
  토큰은 발급할 때 고른 기능 묶음 안의 경로만 쓸 수 있습니다 (`src/mcp.rs`의 `rest_category`).
- **데이터:** 블록 트리입니다. 블록 하나는 `{id, type, properties.title(리치 텍스트), parent_id, content[]}`로 이루어집니다.
  - 리치 텍스트는 `[["글", [서식…]], …]` 꼴이고, CLI는 평문 `[["글"]]`만 씁니다.
  - 할 일의 체크 상태는 `properties.checked = [["Yes"]]`로 저장됩니다.

## 명령 ↔ REST

| 명령 | 요청 | 비고 |
|---|---|---|
| `login` | `GET /api/changes` | 저장하기 전에 토큰 확인 (401 무효, 403 토큰은 맞음) |
| `whoami` | `GET /getStatus`, `GET /api/changes` | |
| `info` | `GET /getStatus` | 토큰 없이도 됨 |
| `search` | `GET /api/search?q=&limit=` | |
| `page list` | `GET /api/pages/tree` | |
| `page show` | `GET /api/pages/:id/markdown` | `--blocks`면 `GET /api/pages/:id?blocks=false` |
| `page use` | `GET /api/pages/:id?blocks=false` | 확인만 하고 세션에 저장 |
| `page create` | `POST /api/pages` | 본문이 있으면 이어서 `POST /api/pages/:id/markdown` |
| `page append` | `POST /api/pages/:id/markdown` | `{markdown, after_id?}` |
| `page rename` | `PATCH /api/blocks/:id` | `{title, base_title}` |
| `page move` | `POST /api/pages/:id/move` | `{parent_id}` |
| `page delete` | `DELETE /api/blocks/:id` | |
| `page backlinks` | `GET /api/pages/:id/backlinks` | |
| `block list` | `GET /api/pages/:id?blocks=false` | `descendants`는 문서 순서 |
| `block get` | `GET /api/blocks?ids=a,b` | 최대 200개 |
| `block set-text` | `PATCH /api/blocks/:id` | `{title, base_title}` |
| `block check` | `PATCH /api/blocks/:id` | `{checked}` |
| `block add` | `POST /api/pages/:parent/blocks` | `{type, text, after_id/before_id}` |
| `block delete` | `DELETE /api/blocks/:id` | |
| `block restore` | `POST /api/blocks/:id/restore` | `{position:"end"}` |
| `db list` | `GET /api/databases` | |
| `db show` | `GET /api/databases/:id` | `{database, rows}` |
| `db add-row` | `POST /api/pages/:db/blocks` | `{type:"page", title, properties}` |
| `db set` | `PATCH /api/blocks/:row` | `{title?, properties?, base_title?, base_properties?}` |
| `comment list` | `GET /api/pages/:id/discussions` | |
| `comment add` | `POST /api/pages/:id/discussions` | `{text, block_id?}` |
| `comment reply` | `POST /api/discussions/:id/comments` | |
| `comment resolve` | `PATCH /api/discussions/:id` | `{resolved}` |
| `comment edit` | `PATCH /api/comments/:id` | |
| `comment delete` | `DELETE /api/comments/:id` | |
| `comment delete-thread` | `DELETE /api/discussions/:id` | |
| `changes since` | `GET /api/changes?since=` | `{seq, changes[], reset?}` |
| `changes watch` | `GET /api/changes/stream` | SSE 이벤트 `change`, `reset` |
| `upload` | `POST /api/upload?name=` | 본문은 파일 바이트 그대로 |

## 동작 규칙

- **덮어쓰기 방지:** `PATCH /api/blocks/:id`에 `base_title`이나 `base_properties`를 넣을 수 있습니다.
  서버의 현재 값이 기준과 다르면 409 `{error:"conflict", block}`을 돌려주고 저장하지 않습니다.
- **탭 ID:** CLI는 모든 요청에 `X-Tab-Id: cli-<uuid>`를 붙입니다. 이 값은 세션 파일에 저장됩니다.
  - 서버는 이 값을 변경 알림의 `origin`에 실어 보냅니다.
  - CLI는 자기 `origin`과 같은 알림을 걸러, 사용자가 한 편집만 보여 줍니다.
- **잠긴 페이지:** 쓰기 요청은 423으로 거부됩니다.
- **지우기:** 휴지통으로 옮기는 동작입니다 (`alive=false`). `restore`로 되살릴 수 있습니다.

## 세션 파일 (`~/.mynotions/session.json`)

```json
{ "tabId": "cli-…", "currentPage": "<id>|null", "lastSeq": { "<서버>": 123 }, "history": [ { "op": "set_text", "id": "…", "before": [], "after": [], "server": "…", "at": "…" } ] }
```

- 토큰은 세션 파일에 넣지 않습니다. `login`으로 저장한 토큰은 `~/.mynotions/credentials.json`(권한 600, 서버별)에 따로 둡니다.
- 파일은 임시 파일에 먼저 쓴 다음 이름을 바꿔 저장합니다.
- 기록은 최근 50개까지 남습니다.
