# My Notions CLI 분석·대응표 (SOP)

CLI-Anything에서 대상 소프트웨어를 분석한 문서에 해당합니다.
CLI가 부르는 서버 API와, 그 API의 동작 규칙을 정리했습니다. 서버 쪽 계약서는 서버가 내주는 `/llms.txt`입니다 (My Notions 서버 저장소의 `src/llms.txt`).

## 백엔드

- **서버:** Rust axum 서버 하나가 REST API, 변경 알림(SSE), MCP(`/mcp`)를 함께 제공합니다.
- **저장소:** SQLite(로컬)이나 PostgreSQL(여러 사용자)입니다.
- **인증:** 로컬 모드는 인증이 없습니다. GitLab 로그인 모드에서는 개인 토큰 `Authorization: Bearer mnt_…`이 필요합니다.
  토큰은 발급할 때 고른 기능 묶음 안의 경로만 쓸 수 있습니다 (`src/mcp.rs`의 `rest_category`).
- **데이터:** 블록 트리입니다. 블록 하나는 `{id, type, properties.title(리치 텍스트), parent_id, content[]}`로 이루어집니다.
  - 리치 텍스트는 `[["글", [서식…]], …]` 꼴입니다. CLI는 새 글을 평문 `[["글"]]`로 쓰고, `replace_in_block`은 다른 조각의 서식을 그대로 둡니다. 서식 있는 새 글은 MCP 쪽 Markdown 해석을 씁니다.
  - 할 일의 체크 상태는 `properties.checked = [["Yes"]]`로 저장됩니다.

## 명령 ↔ 서버 요청

명령 이름은 서버 MCP 도구 이름과 같습니다 (0.2.0). 고치는 명령은 이전 값 `--old-value`(MCP `oldValue`)가 필수입니다 (0.3.0). REST가 있으면 REST로 부르고(종료 코드·덮어쓰기 방지 유지), REST가 없거나 토큰 REST 허용 목록 밖이면 `POST /mcp`(JSON-RPC `tools/call`)로 그 MCP 도구를 부릅니다.

| 명령 | 요청 | 비고 |
|---|---|---|
| `login` | `GET /api/changes` | 저장하기 전에 토큰 확인 (401 무효, 403 토큰은 맞음) |
| `whoami` | `GET /getStatus`, `GET /api/changes` | |
| `doctor` | `GET /getStatus`, `GET /api/pages/tree`·`/api/search`·`/api/databases` | 읽기 권한만 확인 |
| `info` | `GET /getStatus` | 토큰 없이도 됨 |
| `search_pages` | `GET /api/search?q=&limit=&parent_id=&kind=&edited_after=&edited_before=&offset=` | 조건이 있으면 `{hits,total,offset,has_more,next_offset}` |
| `list_pages` | `GET /api/pages/tree` | 조건(`--parent-id`·`--limit`·`--offset`)이 있으면 MCP `list_pages` |
| `read_page` | `GET /api/pages/:id/markdown` | 구역(`--heading`·`--from-block`·`--to-block`)은 MCP `read_page` |
| `list_blocks` | `GET /api/pages/:id?blocks=false` | `descendants`는 문서 순서. `--format markdown`은 MCP `list_blocks` |
| `get_blocks` | `GET /api/blocks?ids=a,b` | 최대 200개. `--format markdown`은 MCP `get_blocks` |
| `get_backlinks` | `GET /api/pages/:id/backlinks` | |
| `use_page` | `GET /api/pages/:id?blocks=false` | 확인만 하고 세션에 저장 |
| `create_page` | `POST /api/pages` | 본문이 있으면 이어서 `POST /api/pages/:id/markdown` |
| `append_markdown` | `POST /api/pages/:id/markdown` | `{markdown}` |
| `insert_markdown` | `POST /api/pages/:id/markdown` | `{markdown, after_id? 또는 before_id?}` |
| `add_block` | `POST /api/pages/:parent/blocks` | `{type, text, after_id/before_id}` |
| `update_block_text` | `PATCH /api/blocks/:id` | `{title, base_title}`. `--markdown true`는 MCP `update_block_text` (`oldValue`·`newValue`와 예전 `expect`·`text`를 함께) |
| `replace_in_block` | `PATCH /api/blocks/:id` | CLI가 리치 텍스트를 부분 치환해 `{title, base_title}` (표 행은 `{properties, base_properties}`). `--replace-markdown true`는 MCP `replace_in_block` (새 이름과 예전 이름을 함께) |
| `move_block` | MCP `move_block` | 되돌리기용으로 `GET /api/pages/:id?blocks=false`·`GET /api/blocks?ids=<부모>`로 원래 자리를 기록 |
| `set_block_type` | `PATCH /api/blocks/:id` | `{type, base_type}` |
| `batch_edit` | MCP `batch_edit` | 보내기 전에 이전 값을 확인 (종류·체크는 `GET /api/blocks?ids=`로 읽어 비교). 새 이름과 예전 이름을 함께 보냄 |
| `check_block` | `PATCH /api/blocks/:id` | `{checked, base_checked, base_type}` |
| `move_page` | `POST /api/pages/:id/move` | `{parent_id}` |
| `delete_block` | `DELETE /api/blocks/:id` | 페이지도 |
| `restore_block` | `POST /api/blocks/:id/restore` | `{position:"end"}` |
| `list_databases` | `GET /api/databases` | |
| `read_database` | `GET /api/databases/:id` | `{database, rows}` |
| `add_database_row` | `POST /api/pages/:db/blocks` | `{type:"page", title, properties}` |
| `update_database_row` | `PATCH /api/blocks/:row` | `{title?, properties?, base_title?, base_properties?}`. 먼저 `GET /api/pages/:row`의 스키마로 이전 값을 비교. 지금 값과 같은 새 값은 기준 값으로만 보내고, 모두 같으면 `PATCH`하지 않음 |
| `list_comments` | `GET /api/pages/:id/discussions` | |
| `add_comment` | `POST /api/pages/:id/discussions` | `{text, block_id?}` |
| `reply_comment` | `POST /api/discussions/:id/comments` | |
| `resolve_comment` | `PATCH /api/discussions/:id` | `{resolved, base_resolved}`. 서버가 비교하지 않으면 먼저 `GET /api/discussions/:id` |
| `edit_comment` | `PATCH /api/comments/:id` | `{text, base_text}`. 서버가 비교하지 않으면 먼저 토론을 읽음 |
| `delete_comment` | MCP `delete_comment` `{comment_id, oldValue}` | 서버 도구가 `oldValue`를 받지 않으면 토론을 읽어 비교한 뒤 `DELETE /api/comments/:id` `{base_text}` (모르는 서버는 무시) |
| `delete_discussion` | `DELETE /api/discussions/:id` | `{base_texts}`(댓글 글을 순서대로). 먼저 `GET /api/discussions/:id`로 비교. `base_texts`를 모르는 서버는 무시한다 |
| `list_trash` | MCP `list_trash` | |
| `list_page_history` | MCP `list_page_history` | |
| `preview_page_history` | MCP `preview_page_history` | |
| `restore_page_history` | MCP `restore_page_history` | |
| `list_changes` | `GET /api/changes?since=` | `{seq, changes[], reset?}`. `--wait-seconds`면 비어 있을 때 `GET /api/changes/stream`으로 기다린 뒤 다시 읽음 |
| `watch_changes` | `GET /api/changes/stream` | SSE 이벤트 `change`, `reset` |
| `upload_file` | `POST /api/upload?name=` | 본문은 파일 바이트 그대로 |

## 동작 규칙

- **덮어쓰기 방지:** CLI는 이전 값(`--old-value`)을 지금 값과 비교한 뒤, 기준 값으로 서버에도 보냅니다.
  서버의 현재 값이 기준과 다르면 409를 돌려주고 저장하지 않습니다 (블록은 `{error:"conflict", block}`, 댓글·토론은 `{error:"conflict", current}`).

  | 기준 | 비교하는 서버 |
  |---|---|
  | `base_title`, `base_properties` | v0.1.92도 비교 |
  | `base_type`, `base_checked`, `base_text`(댓글), `base_resolved`(토론) | 그다음 버전부터. v0.1.92까지는 무시하므로 CLI의 비교만 있음 |

  댓글·토론은 `tools/list`에서 그 도구가 `oldValue`를 받는지 보고, 서버가 비교하면 맡기고 아니면 CLI가 먼저 읽습니다.
- **탭 ID:** CLI는 모든 요청에 `X-Tab-Id: cli-<uuid>`를 붙입니다. 이 값은 세션 파일에 저장됩니다.
  - 서버는 이 값을 변경 알림의 `origin`에 실어 보냅니다.
  - CLI는 자기 `origin`과 같은 알림을 걸러, 사용자가 한 편집만 보여 줍니다.
- **잠긴 페이지:** 쓰기 요청은 423으로 거부됩니다.
- **지우기:** 휴지통으로 옮기는 동작입니다 (`alive=false`). `restore_block`으로 되살릴 수 있습니다.

## 세션 파일 (`~/.mynotions/session.json`)

```json
{ "tabId": "cli-…", "currentPage": "<id>|null", "lastSeq": { "<서버>": 123 }, "history": [ { "op": "set_text", "id": "…", "before": [], "after": [], "server": "…", "at": "…" } ] }
```

- 토큰은 세션 파일에 넣지 않습니다. `login`으로 저장한 토큰은 `~/.mynotions/credentials.json`(권한 600, 서버별)에 따로 둡니다.
- 파일은 임시 파일에 먼저 쓴 다음 이름을 바꿔 저장합니다.
- 기록은 최근 50개까지 남습니다.
