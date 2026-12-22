# mynotions CLI

My Notions를 명령줄에서 다루는 CLI입니다. 사람도 쓰고, LLM 에이전트도 씁니다.
[CLI-Anything](https://github.com/HKUDS/CLI-Anything)의 원칙을 따랐습니다.

- 서버 로직을 다시 만들지 않습니다. 진짜 서버의 REST API만 부릅니다. 계약서는 서버의 `/llms.txt`입니다.
- 모든 명령에 `--json`이 있습니다.
- 대화형 REPL이 있습니다.
- 세션 파일에 되돌리기 기록을 남깁니다.
- 종료 코드가 정해져 있습니다.
- 에이전트용 `SKILL.md`가 있습니다.

Node.js 18.17 이상만 있으면 되고, 따로 설치할 의존성은 없습니다.

## Codex 플러그인으로 설치

Git, Node.js 18.17 이상, 플러그인을 지원하는 Codex CLI가 필요합니다. 임의의 폴더에서 GitHub 마켓을 등록하고 설치합니다.

```sh
codex plugin marketplace add zaruous/myNotionCli --ref main
codex plugin add mynotions@mynotions-tools --json
```

마지막 명령이 출력한 `installedPath`가 이 사용자의 플러그인 경로입니다. 첫 로그인은 해당 디렉터리로 이동해 아래 명령을 터미널에서 실행합니다. 접속할 My Notions 서버에 네트워크로 접근할 수 있어야 하며, 그 서버의 웹 설정에서 본인의 개인 토큰을 발급받습니다.

```sh
node bin/mynotions.js login
node bin/mynotions.js --json whoami
```

자체 서버를 쓰면 두 명령과 이후 Codex 실행 환경에 `MYN_SERVER`를 설정합니다. CLI는 서버별 로그인을 사용합니다. 번들 MCP의 접속 대상은 `https://kyj.taild9f5f3.ts.net/mcp`이며 MCP 연결 시 해당 서버의 토큰이 별도로 필요합니다. 새 Codex 대화에서 “My Notions에서 페이지 목록을 조회해 줘”라고 요청합니다.

개발 중인 체크아웃은 첫 명령 대신 저장소 루트에서 `codex plugin marketplace add .`로 등록할 수 있습니다.

## Codex 플러그인 삭제

터미널에서 다음 명령으로 플러그인과 설치 캐시를 삭제합니다.

```sh
codex plugin remove mynotions@mynotions-tools
```

GitHub 마켓 등록도 해제하려면 다음 명령을 추가로 실행합니다.

```sh
codex plugin marketplace remove mynotions-tools
```

## Claude Code 플러그인으로 설치 (권장)

이 저장소가 그대로 플러그인이자 마켓플레이스(`mynotions-tools`)입니다. Claude Code에서 다음을 실행합니다.

```
/plugin marketplace add zaruous/myNotionCli
/plugin install mynotions@mynotions-tools
```

설치하면 **서버 주소**와 **개인 토큰**을 묻습니다.

- 서버 주소의 기본값은 운영 서버입니다.
- 토큰은 필수입니다. 웹의 **설정 → 권한 · 외부 접근** 탭에서 발급합니다.
  - 쓰기와 업로드를 하려면 "페이지 만들기·내용 추가·수정" 권한도 체크해야 합니다.
  - 인증이 없는 로컬 개발 서버라면 아무 값이나 넣어도 됩니다.
- 나중에 바꾸려면 `/plugin configure mynotions@mynotions-tools`를 실행합니다.
- 토큰은 운영체제 보안 저장소에 보관됩니다.

| 들어오는 것 | 설명 |
|---|---|
| `mynotions` 명령 | 플러그인의 `bin/`이 Claude의 셸 PATH에 들어갑니다 (sh와 Windows용 `.cmd`) |
| 스킬 `cli-anything-mynotions` | Claude가 언제, 어떻게 CLI를 쓸지 정한 지침 (덮어쓰기 방지, 충돌 처리, 되돌리기) |
| MCP 서버 `mynotions` | 서버의 `/mcp` 도구 33개(부분 바꾸기 `replace_in_block`, 중간 삽입 `insert_markdown`, 블록 옮기기·종류 바꾸기 `move_block`·`set_block_type`, 여러 수정 한 번에 `batch_edit`, 되살리기 `restore_block`, 데이터베이스 행 추가·값 바꾸기 `add_database_row`·`update_database_row`, 휴지통·기록 보기 `list_trash`·`list_page_history`·`preview_page_history`, 기록 복원 `restore_page_history`, 편집 기다리기 `list_changes`의 `wait_seconds` 포함). 플러그인에 입력한 주소와 토큰으로 연결합니다 |
| SessionStart hook | 세션을 시작할 때 `mynotions plugin_sync`가 플러그인 설정을 CLI 로그인 파일에 맞춥니다. 그래서 `mynotions login`을 따로 하지 않아도 됩니다. 아무것도 출력하지 않습니다 |

**업데이트:** 새 버전이 나오면 `/plugin marketplace update mynotions-tools`를 실행합니다. `/plugin` → Marketplaces에서 자동 업데이트를 켤 수도 있습니다.

**릴리스할 때 (관리자):**

1. `package.json`, `.claude-plugin/plugin.json`, `plugin.json`, `src/cli.js`의 `VERSION`을 함께 올립니다. 테스트가 네 값이 같은지 확인합니다.
2. `claude plugin validate --strict .`를 실행합니다.
3. 푸시합니다.

버전을 올리지 않으면 사용자는 예전 복사본을 계속 씁니다.

## 직접 설치·실행 (Claude 밖에서)

```bash
git clone https://github.com/zaruous/myNotionCli.git
cd myNotionCli
npm link                     # 'mynotions' 명령 등록 (또는 node bin/mynotions.js …)
mynotions login              # 처음 한 번: 토큰 저장 (아래 '로그인')
mynotions whoami             # 인증 확인
mynotions                    # 터미널에서 인자 없이 실행하면 대화형 REPL
```

## 로그인

운영 서버는 개인 토큰(`mnt_…`)으로 인증합니다. 웹 로그인은 GitLab이라 CLI가 직접 로그인할 수 없으므로, 웹에서 토큰을 발급받아 CLI에 한 번 저장합니다.

1. `mynotions login`을 실행합니다. 브라우저가 서버를 엽니다.
2. 웹의 **설정 → 권한 · 외부 접근** 탭에서 외부 접근을 켭니다.
3. 쓸 기능 묶음을 고르고 토큰을 발급합니다.
4. 터미널에 토큰을 붙여 넣습니다. 화면에는 보이지 않습니다.
5. CLI가 서버에 토큰을 확인한 뒤 저장합니다.
   - 401이면 저장하지 않습니다.
   - 403이면 저장은 하지만, 기능 묶음 설정을 확인하라고 알립니다.

토큰은 서버별로 `~/.mynotions/credentials.json`에 저장됩니다. 파일 권한은 600이고, 위치는 `MYN_CREDENTIALS`로 바꿀 수 있습니다.

```bash
mynotions login                                   # 대화형 (숨김 입력)
mynotions login --token mnt_...                   # 바로 저장
echo mnt_... | mynotions login --with-token       # 표준 입력 (스크립트·에이전트)
mynotions whoami                                  # 서버, 토큰 출처(마스킹), 유효한지
mynotions logout                                  # 저장한 토큰 지우기
mynotions --server http://127.0.0.1:18899 login   # 서버마다 따로 저장
```

`logout`은 PC에 저장한 토큰만 지웁니다. 서버에서 토큰을 폐기하려면 웹 화면에서 합니다.

## 서버와 토큰

| 항목 | 정하는 순서 | 기본값 |
|---|---|---|
| 서버 | `--server` > `MYN_SERVER` | `https://kyj.taild9f5f3.ts.net` (운영) |
| 토큰 | `--token` > `MYN_TOKEN` > `login`으로 저장한 토큰(그 서버용) > `MY_NOTIONS_TOKEN` | 없음 |
| 세션 파일 | `--session` > `MYN_SESSION` | `~/.mynotions/session.json` |
| 로그인 파일 | `MYN_CREDENTIALS` | `~/.mynotions/credentials.json` |

`--server`도 `MYN_SERVER`도 없으면 플러그인 설정의 서버 주소를 쓰고, 그것도 없으면 운영 서버를 씁니다. 플러그인 설정의 주소는 로그인 파일의 `default_server`에 저장됩니다.

개발할 때는 `--server http://127.0.0.1:18899`처럼 로컬 서버를 지정합니다. 로컬 SQLite 모드는 토큰 없이 됩니다.

`MY_NOTIONS_TOKEN`은 로컬 에이전트 스킬이 쓰는 이름입니다. 그 서버용으로 `login`한 토큰이 없을 때만 씁니다. `--token`은 명령줄에 남아 프로세스 목록에 보이므로 환경 변수나 `login --with-token`을 권장합니다.

연결이 안 되면 `mynotions doctor --json`으로 원인을 나눠 봅니다.
- 원인은 인증 정보 없음, 네트워크, 토큰 무효(401), 권한(403) 중 하나로 나옵니다.
- 모든 읽기 요청이 403이면 원인을 하나로 정할 근거가 없어 "원인 미확정"으로 표시하고, 확인할 설정을 안내합니다. 가능한 원인은 외부 접근 꺼짐, 허용 IP 밖, 기능 묶음 없음입니다.
- 토큰 값은 출력하지 않습니다.

### 자체 호스팅 서버와 플러그인

- **Claude Code 플러그인**
  - MCP 주소는 플러그인 설정의 서버 주소(`${user_config.server}/mcp`)를 따릅니다. 그래서 자체 호스팅 서버도 설정에서 주소만 바꾸면 됩니다.
  - `.claude-plugin/plugin.json`의 `network.hosts`에는 기본 운영 도메인만 적혀 있습니다. 실행 환경이 이 목록으로 접속을 제한한다면 자체 호스팅 도메인을 직접 더해야 합니다.
- **Codex 플러그인**
  - 번들 `mcp.json`의 MCP 주소가 운영 서버(`https://kyj.taild9f5f3.ts.net/mcp`)로 고정되어 있습니다.
  - 자체 호스팅 서버의 MCP를 쓰려면 설치 경로(`installedPath`)의 `mcp.json`에서 주소를 바꿉니다.
  - CLI는 `MYN_SERVER`나 `--server`로 따로 정합니다.

## 명령

**이름 규칙 (0.2.0부터):** CLI 명령 이름은 서버 MCP 도구 이름과 같습니다 (예: `replace_in_block`, `read_page`). 옵션은 MCP 매개변수 이름의 `_`를 `-`로 바꾼 것입니다 (예: `parent_id` → `--parent-id`, `oldValue` → `--old-value`). 서버 REST 필드에 같은 뜻의 이름이 있으면 그 이름을 먼저 따릅니다 (`parent_id`·`after_id`·`edited_after`·`snapshot_id` 등).
- 대상 ID 하나는 위치 인자로 받습니다. `page_id`는 `.`(현재 페이지)로 쓸 수 있습니다.
- MCP의 boolean은 값으로 줍니다 (`--new-value false`, `--markdown true`).
- MCP에 없는 기능은 같은 snake_case 규칙의 CLI 전용 명령입니다 (`use_page`, `watch_changes`, `upload_file`, `session_undo` …).
- 예전 이름(`page show` 등)을 쓰면 새 이름을 알려 주고 종료 코드 2로 끝납니다.

| 묶음 | 명령 | 같은 MCP 도구 | 필요한 토큰 권한 |
|---|---|---|---|
| 시작 | `login [--token <토큰> \| --with-token(표준 입력)] [--no-browser] [--no-verify]` | CLI 전용 | - |
| 시작 | `logout` | CLI 전용 | - |
| 시작 | `whoami` | CLI 전용 | - |
| 시작 | `doctor` | CLI 전용 | - |
| 시작 | `info` | CLI 전용 | - |
| 찾기·읽기 | `search_pages [<query>] [--limit 1-100] [--parent-id <page_id\|.>] [--kind page\|folder\|group\|row] [--edited-after <시각>] [--edited-before <시각>] [--offset N]` | `search_pages` | `search` |
| 찾기·읽기 | `list_pages [--parent-id <page_id\|.>] [--limit N] [--offset N]` | `list_pages` | `pages_read` |
| 찾기·읽기 | `read_page [<page_id\|.>] [--heading <제목 일부> \| --from-block <block_id>] [--to-block <block_id>]` | `read_page` | `pages_read` |
| 찾기·읽기 | `list_blocks [<page_id\|.>] [--format text\|markdown] [--offset N] [--limit N]` | `list_blocks` | `pages_read` |
| 찾기·읽기 | `get_blocks <block_id> [<block_id> …] [--format text\|markdown]` | `get_blocks` | `pages_read` |
| 찾기·읽기 | `get_backlinks [<page_id\|.>]` | `get_backlinks` | `pages_read` |
| 페이지·블록 쓰기 | `use_page <page_id> \| use_page --clear` | CLI 전용 | `pages_read` |
| 페이지·블록 쓰기 | `create_page <title> [--parent-id <page_id\|.>] [--markdown <글> \| --file <경로\|->] [--use]` | `create_page` | `pages_write` |
| 페이지·블록 쓰기 | `append_markdown [<page_id\|.>] (--markdown <글> \| --file <경로\|->)` | `append_markdown` | `pages_write` |
| 페이지·블록 쓰기 | `insert_markdown [<page_id\|.>] (--markdown <글> \| --file <경로\|->) [--after-id <block_id> \| --before-id <block_id>]` | `insert_markdown` | `pages_write` |
| 페이지·블록 쓰기 | `add_block <page_id\|부모 block_id\|.> --text <글> [--type text\|to_do\|header\|bulleted_list\|…] [--after-id <block_id> \| --before-id <block_id>]` | CLI 전용 | `pages_write` |
| 페이지·블록 쓰기 | `update_block_text <block_id\|page_id> --old-value <지금 글 전체> --new-value <새 글> [--markdown true]` | `update_block_text` | `pages_write` |
| 페이지·블록 쓰기 | `replace_in_block <block_id> --old-value <바꿀 부분의 지금 글> --new-value <새 글> [--replace-markdown true]` | `replace_in_block` | `pages_write` |
| 페이지·블록 쓰기 | `move_block <block_id> (--after-id <block_id> \| --before-id <block_id> \| --parent-id <block_id\|page_id\|.> [--position end\|start])` | `move_block` | `pages_write` |
| 페이지·블록 쓰기 | `set_block_type <block_id> --old-value <지금 종류> --new-value <text\|header\|sub_header\|sub_sub_header\|bulleted_list\|numbered_list\|to_do\|toggle\|quote\|callout\|code …>` | `set_block_type` | `pages_write` |
| 페이지·블록 쓰기 | `batch_edit (--edits <JSON 배열> \| --file <경로\|->) [--page-id <page_id\|.>]` | `batch_edit` | `pages_write (delete 항목은 pages_delete)` |
| 페이지·블록 쓰기 | `check_block <block_id> --old-value <true\|false> --new-value <true\|false>` | `check_block` | `pages_write` |
| 페이지·블록 쓰기 | `move_page <page_id\|.> (--parent-id <page_id> \| --root)` | `move_page` | `pages_delete` |
| 페이지·블록 쓰기 | `delete_block <block_id\|page_id>` | `delete_block` | `pages_delete` |
| 페이지·블록 쓰기 | `restore_block <block_id>` | `restore_block` | `pages_delete` |
| 데이터베이스 | `list_databases` | `list_databases` | `databases_read` |
| 데이터베이스 | `read_database <database_id>` | `read_database` | `databases_read` |
| 데이터베이스 | `add_database_row <database_id> --title <제목> [--values <JSON 객체>] [--set <속성>=<값> …]` | `add_database_row` | `pages_write` |
| 데이터베이스 | `update_database_row <row_id> --old-value <JSON 객체> --new-value <JSON 객체> [--title <새 제목>] [--set <속성>=<새 값> …]   (새 값을 null·빈 글로 주면 지움)` | `update_database_row` | `pages_write` |
| 댓글 | `list_comments [<page_id\|.>] [--unresolved-only true]` | `list_comments` | `comments_read` |
| 댓글 | `add_comment <page_id\|.> --text <글> [--block-id <block_id>]` | `add_comment` | `comments_write` |
| 댓글 | `reply_comment <discussion_id> --text <글>` | `reply_comment` | `comments_write` |
| 댓글 | `resolve_comment <discussion_id> --old-value <true\|false> --new-value <true\|false>` | `resolve_comment` | `comments_manage (v0.1.92까지의 서버는 comments_read도)` |
| 댓글 | `edit_comment <comment_id> --old-value <지금 글 전체> --new-value <새 글> [--discussion-id <discussion_id> \| --page-id <page_id\|.>]` | `edit_comment` | `comments_manage (v0.1.92까지의 서버는 comments_read도)` |
| 댓글 | `delete_comment <comment_id> --old-value <지금 글 전체> [--discussion-id <discussion_id> \| --page-id <page_id\|.>]` | `delete_comment` | `comments_manage (v0.1.92까지의 서버는 comments_read도)` |
| 댓글 | `delete_discussion <discussion_id> --old-value <지금 댓글 글의 JSON 배열>` | CLI 전용 | `comments_manage`, `comments_read` |
| 휴지통·페이지 기록 | `list_trash [--limit 1-500] [--offset N]` | `list_trash` | `pages_read` |
| 휴지통·페이지 기록 | `list_page_history [<page_id\|.>] [--limit 1-500] [--offset N]` | `list_page_history` | `pages_read` |
| 휴지통·페이지 기록 | `preview_page_history [<page_id\|.>] --snapshot-id <기록 ID> [--max-chars 500-200000]` | `preview_page_history` | `pages_read` |
| 휴지통·페이지 기록 | `restore_page_history [<page_id\|.>] --snapshot-id <기록 ID>` | `restore_page_history` | `pages_delete` |
| 변경 알림·파일 | `list_changes [<since>] [--wait-seconds 0-30] [--page-id <page_id\|.>] [--include-own]` | `list_changes` | `pages_read` |
| 변경 알림·파일 | `watch_changes [--page-id <page_id\|.>] [--count N] [--wait 초] [--include-own]` | CLI 전용 | `pages_read` |
| 변경 알림·파일 | `upload_file <파일> [--name <표시 이름>]` | CLI 전용 | `pages_write` |
| 세션 | `session_status` | CLI 전용 | - |
| 세션 | `session_history [--limit N]` | CLI 전용 | - |
| 세션 | `session_undo [--steps N]` | CLI 전용 | - |
| 세션 | `session_clear --yes` | CLI 전용 | - |

- 세션 명령은 로컬에서만 동작합니다. 단, `session_undo`는 되돌리는 작업에 필요한 권한이 있어야 합니다.
- REST가 없는 도구(`move_block`·`batch_edit`·`list_trash`·페이지 기록·구역 읽기·`--format markdown`·Markdown 서식 쓰기)는 서버의 `/mcp`로 그 MCP 도구를 그대로 부릅니다. 그래서 결과가 MCP와 같습니다.
- 자세한 사용법은 `mynotions help`, `mynotions help <묶음|명령>`, `mynotions <명령> --help`로 봅니다. `--help --json`은 인자·옵션의 이름·타입·필수 여부와 같은 MCP 도구 이름(`mcp`)을 줍니다.
- 현재 페이지를 `use_page <page_id>`로 정해 두면, page_id 인자를 생략하거나 `.`으로 쓸 수 있습니다.

## 새 버전 알림

**LLM 세션을 시작할 때 한 번만** 알립니다. Claude Code 플러그인의 SessionStart hook(`plugin_sync`)이 이 일을 합니다.
- 일반 CLI 명령과 MCP 호출에서는 확인하지 않습니다.
- **세션 시작은 기다리지 않습니다.** hook은 네트워크를 쓰지 않고, 저장해 둔 확인 결과(`~/.mynotions/update.json`)만 읽습니다. 새 버전이 있을 때만 한 줄을 출력하고, 이 줄은 LLM 문맥에 들어가 LLM이 사용자에게 한 번 전합니다.
- **최신 버전은 분리된 백그라운드 프로세스(`update_check`)가 하루 한 번 받아 저장합니다.** hook은 띄우기만 하고 기다리지 않습니다. 그래서 새 버전이 나오면 그 다음 세션부터 알립니다. 같은 버전은 하루에 한 번만 알립니다.
- **접속이 안 되면** 시도 시각만 남기고 알리지 않습니다. 다시 시도하는 것은 하루 뒤입니다.
- **자동으로 설치하지 않습니다.** 설치 방식(Claude 플러그인·Codex·git 저장소)에 맞는 업데이트 방법만 안내합니다.
- 보내는 요청은 공개 저장소의 `package.json`을 읽는 GET 하나뿐입니다 (토큰·사용자 정보 없음).
- 끄기: `MYN_NO_UPDATE_CHECK=1`. 상태 파일 위치는 `MYN_UPDATE_STATE`로 바꿉니다.
- Codex 플러그인에는 세션 시작 hook이 없어 알림이 없습니다.

## 덮어쓰기 방지: 이전 값과 새 값 (0.3.0부터)

고치는 명령은 **이전 값(`--old-value`, 읽은 지금 값)과 새 값(`--new-value`)이 둘 다 필수**입니다. 지금 값이 이전 값과 같을 때만 고칩니다.
CLI는 빠진 이전 값을 방금 읽은 값으로 채우지 않습니다.

| 명령 | 이전 값·새 값 | 지금 값을 읽는 곳 | 예전 이름 (별칭) |
|---|---|---|---|
| `replace_in_block` | 바꿀 부분의 글 (블록 안에 한 번만) | `list_blocks`·`get_blocks`의 `text` | `--before-text`, `--replace-text` |
| `update_block_text` | 블록 글 전체 (페이지면 제목) | 위와 같음 | `--expect`, `--text` |
| `set_block_type` | 블록 종류 | `list_blocks`의 `type` | `--type`(새 값) |
| `check_block` | `true`/`false` | `list_blocks`의 `checked` | `--checked`(새 값) |
| `update_database_row` | `{"속성 이름": 값}` JSON. 바꾸는 속성은 이전 값에도 모두 | `read_database`의 `rows[].values` | `--values`(새 값). `--title`·`--set`도 새 값 |
| `resolve_comment` | `true`(해결)/`false` | `list_comments`의 `resolved` | `--resolved`(새 값) |
| `edit_comment` | 댓글 글 전체 | `list_comments`의 `comments[].text` | `--text`(새 값) |
| `delete_comment` | 이전 값만 (댓글 글 전체) | 위와 같음 | - |
| `delete_discussion` | 이전 값만. 토론의 댓글 글을 모두 순서대로 담은 JSON 배열 | 위와 같음 (그 토론의 `comments[].text`) | - |
| `batch_edit` | `replace`·`update_text`·`set_type`·`check` 항목마다 `oldValue`·`newValue` | 위와 같음 | `before_text`·`replace_text`, `expect`·`text`, `type`, `checked` |

```bash
mynotions replace_in_block <block_id> --old-value "바꿀 글" --new-value "새 글"
mynotions check_block <block_id> --old-value false --new-value true
mynotions update_database_row <row_id> --old-value '{"상태":"진행"}' --new-value '{"상태":"완료"}'
mynotions batch_edit --edits '[{"op":"set_type","block_id":"<block_id>","oldValue":"text","newValue":"quote"}]'
```

- 이전 값이 없으면 종료 코드 2, 지금 값과 다르면 5로 끝나고 아무것도 바꾸지 않습니다. `--json`의 `error.current`가 지금 값이고, 그대로 `--old-value`에 넣을 수 있습니다 (`replace_in_block`은 블록 글 전체, `batch_edit`은 `error.results[].current`).
- 기준 값은 서버에도 보냅니다. CLI가 읽고 쓰는 사이에 바뀌면 서버가 409로 거부합니다 (종료 코드 5). 서버 v0.1.92까지는 글과 행 값만 비교하므로, 종류·체크·해결 표시·댓글·토론 삭제는 CLI가 보내기 직전에 읽어 비교합니다. 이때는 비교와 저장·삭제 사이의 짧은 틈에 바뀐 것을 막지 못합니다 (토론 삭제라면 그 틈에 달린 답글도 함께 지워집니다).
- 서버 v0.1.92까지에서 `edit_comment`·`delete_comment`를 쓸 때, 댓글이 현재 페이지(`use_page`)에 없으면 `--discussion-id`나 `--page-id`로 있는 곳을 알려 줍니다.
- `delete_discussion`은 댓글의 개수·순서·글이 모두 같을 때만 지웁니다. `mynotions list_comments --json`에서 그 토론의 `comments[].text`를 순서대로 배열에 담습니다: `mynotions delete_discussion <discussion_id> --old-value '["첫 댓글","답글"]'`. 다르면 `error.current`가 지금 배열입니다.
- 블록 글은 서식을 뺀 **블록 자체의 글**(페이지·북마크는 제목)과 비교합니다. `list_blocks`가 글 대신 보여 주는 북마크 주소는 비교하는 값이 아닙니다 (제목이 없으면 이전 값은 `""`). 이미지·파일·구분선처럼 글이 없는 블록에는 글을 쓰지 않고, `set_block_type`은 글 블록끼리만 바꿉니다.
- `update_database_row`는 지금 값과 같은 새 값을 다시 쓰지 않습니다 (서식과 파일 링크가 남고, `changed`는 실제로 바뀐 개수). 다중 선택·관계의 이전 값은 순서와 상관없이 비교합니다. 새 값은 순서만 달라도 바꿉니다. 파일 속성은 비우기(`null`)만 됩니다.
- 새 값의 모양은 서버와 같습니다: 숫자는 유한한 십진수, 날짜는 `YYYY-MM-DD`나 `YYYY-MM-DDTHH:mm`, 관계는 행 ID.
- 토큰에 댓글 읽기 권한(`comments_read`)이 없으면 이전 값이 달라도 지금 댓글 글(`error.current`)을 받지 못합니다. 이때는 `error.comments_hidden`이나 종료 코드 4와 함께 필요한 권한을 알려 주고, 성공한 응답의 댓글 `text`는 `null`입니다.
- 빈 글은 `--old-value ""`입니다. 값이 `-`로 시작하면 `--old-value="- 글"`처럼 `=`로 붙입니다.
- **`--force`는 없앴습니다.** 주면 아무것도 바꾸지 않고 오류로 끝납니다. 지금 값을 확인하고 이전 값으로 보내세요.

**0.2.x에서 바꿀 것:** `check_block <id>`·`resolve_comment <id>`는 두 값을 모두 주고, `set_block_type`·`update_database_row`·`edit_comment`·`delete_comment`·`delete_discussion`·`update_block_text`에는 `--old-value`를 더합니다.

## 출력과 종료 코드

`--json`일 때 결과는 한 줄 JSON입니다. 오류도 stdout에 같은 꼴로 나옵니다.

- 성공: `{"ok":true,"data":…}`
- 실패: `{"ok":false,"error":{"code","message","exit","status?","hint?","latest?","current?"}}`

`watch_changes --json`은 예외로 JSON Lines를 냅니다. 이벤트마다 한 줄씩 나오고, 마지막 줄이 요약 봉투입니다.

| 코드 | 뜻 |
|---|---|
| 0 | 성공 |
| 1 | 그 밖의 오류 |
| 2 | 사용법 (인자·옵션) |
| 3 | 없음 (404) |
| 4 | 인증·권한 (401·403) |
| 5 | 충돌 (409, 그사이 바뀜) |
| 6 | 잠긴 페이지 (423) |
| 7 | 네트워크·시간 초과 |
| 8 | 서버 오류 (5xx) |
| 9 | 잘못된 요청 (400·413) |

## 되돌리기

쓰기 명령은 세션 파일에 기록을 남깁니다. 기록은 최근 50개까지 서버별로 따로 관리되며, `session_undo`로 되돌립니다. `batch_edit`·`restore_page_history`·댓글 고치기·지우기는 되돌리지 않습니다 (페이지 기록으로).

| 되돌리는 작업 | 되돌리는 방법 |
|---|---|
| 글 바꾸기 | 이전 글로 되돌림 (그사이 또 바뀌었으면 409) |
| 만들기 | 휴지통으로 옮김 |
| 지우기 | 휴지통에서 되살림 |
| 체크 | 이전 상태로 (그사이 또 바뀌었으면 멈춤) |
| 페이지·블록 옮기기 | 이전 위치로 (블록은 원래 앞 블록 뒤) |
| 종류 바꾸기 | 이전 종류로 (그사이 또 바뀌었으면 409) |
| DB 값 | 이전 값으로 (그사이 또 바뀌었으면 409) |
| 댓글·답글 | 지움 (그사이 답글이 달리거나 글이 바뀌었으면 멈춤) |
| 해결 표시 | 이전 상태로 (그사이 또 바뀌었으면 멈춤) |

## 파일 구성

```
bin/mynotions.js          실행 파일
src/cli.js                명령 찾기·인자·도움말·REPL
src/core/                 client(REST·SSE·MCP), errors(종료 코드), session, credentials(로그인), richtext, sse
src/commands/             auth(login·logout·whoami·doctor), plugin(plugin_sync), pages, blocks, databases, comments, history(휴지통·페이지 기록), changes(+upload_file), session
src/utils/output.js       사람용 출력 / --json 봉투
.claude-plugin/           plugin.json(플러그인), marketplace.json(마켓플레이스)
.mcp.json, hooks/         플러그인의 MCP 연결, SessionStart hook
bin/mynotions(.cmd)       플러그인 PATH용 실행 파일
skills/cli-anything-mynotions/SKILL.md   에이전트용 사용 지침
MYNOTIONS.md              명령 ↔ REST API 대응표
tests/                    core.test.js·oldvalue.test.js(단위), e2e.test.js(로컬 서버), TEST.md
```

## 테스트

```bash
npm test            # 단위 + E2E
npm run test:core   # 서버 없이
```

E2E는 My Notions 서버 바이너리를 임시 DB와 빈 포트로 띄웁니다. 운영 서버는 건드리지 않습니다.

바이너리는 다음 순서로 찾고, 없으면 E2E를 건너뜁니다.

1. `MYN_TEST_EXE`(실행 파일 경로)
2. `MYN_SERVER_REPO`(서버 저장소 경로)의 `target/{release,debug}/my_notions`
3. 바로 옆 폴더 `../my_notions`의 `target/{release,debug}/my_notions`
