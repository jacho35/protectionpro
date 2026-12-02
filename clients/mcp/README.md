# ProtectionPro MCP server

Lets an AI agent (Claude Desktop, Claude Code, any MCP client) read and update every
part of a ProtectionPro project and run every study. Two ways to connect, same tools:

- **Built in:** point the client at `<your server>/mcp` and sign in with OAuth (the app
  asks you to approve read only or read and edit). Nothing to install.
- **This package:** a local stdio server for clients without remote MCP. It is a relay:
  it signs you in (link, password or token, below) and forwards every call to the
  server's `/mcp`, where the tools live (`backend/mcp_server.py`). Its tool list,
  `protectionpro_mcp/tools.json`, is generated: `python clients/mcp/build_tools.py`.

## Tools

| Tool | |
|---|---|
| `list_projects`, `project_overview`, `list_components`, `get_component`, `list_component_types`, `list_revisions` | read the single line |
| `update_component_props`, `add_component`, `move_component`, `add_wire`, `delete_component`, `delete_wire`, `create_project`, `rename_project`, `create_revision` | edit the single line / projects |
| `project_sections`, `get_project_data`, `find_in_project` | read **any** part of a project: Demand (`reticulation`), plans (`planMarkup`), lighting, earth grids, TCC views, raceways, drawing sets, rates, saved results … by path (`reticulation.kiosks[0]`, `components[id=bus_3].props`, `/a/b/0`) |
| `set_project_data`, `delete_project_data` | write any part by path (replace / merge / append / insert) |
| `run_analysis` | any of the ~70 `/api/analysis/*` studies: on the saved project, or with a form `body` |
| `list_api_routes`, `describe_api_route`, `api_request` | every other app route: libraries, shared-library entries, reports (PDF), DXF import/export, plan images, folders … |
| `app_actions`, `app_run`, `app_eval`, `app_export` | **the app itself, headless** — what only exists as browser code: Demand's ADMD + earth + motor-start checks, BOQ, cable schedules, DB circuit check, lighting / street / road lighting calcs, Auto layout, solar, Calculate all, Issues, any single-line study as the Analyse menu runs it, and exports (BOQ xlsx/pdf, Demand report, plan PDF/PNG, SLD SVG/PNG/PDF/DXF, results CSV). `app_eval` runs your own JS against the app's modules |

Never available to an AI app: account, admin, sharing, e-mail settings, and deleting
projects, folders, revisions or library entries. Every edit saves a revision snapshot
first (restore it from the app's revision history). `app_run` / `app_eval` only keep what
they computed with `save=true`. `PROTECTIONPRO_READONLY=1` hides the edit tools and makes
the server read-only for every tool, including what a script in `app_eval` may do.
`app_export` files are written to `PROTECTIONPRO_EXPORT_DIR` (default
`./protectionpro-exports`; mount it when running in Docker) as well as returned.

The headless tools need the server's backend image with Chromium (the default build;
`--build-arg WITH_BROWSER=0` leaves it out). Docker's default seccomp profile stops
Chromium's sandbox: run the backend with a profile that allows user namespaces, or set
`PP_AUTOMATION_SANDBOX=0`.

## Install (Python ≥ 3.10)

```bash
pip install ./clients/python ./clients/mcp
```

## Configure

### Sign in with a link (default)

Set only the URL — no email or password:

```bash
claude mcp add protectionpro -e PROTECTIONPRO_URL=https://your-server -- protectionpro-mcp
```

The first tool call (or the `login` tool) returns a link such as
`https://your-server/#device=ABCD-EFGH`. Open it in the browser where you are
signed in to ProtectionPro, check the code matches, and press **Approve**; then
repeat the request. The token (7 days) is cached in
`~/.config/protectionpro-mcp/` (mode 0600) and the same link flow renews it.
The agent gets exactly the access of the account that approved.

### Fixed credentials (unattended use)

Create a dedicated user for the agent (admin-minted invite), then:

```bash
export PROTECTIONPRO_URL=http://localhost:8000
export PROTECTIONPRO_EMAIL=agent@example.com
export PROTECTIONPRO_PASSWORD=...        # logs in again automatically when the 7-day token expires
export PROTECTIONPRO_READONLY=1          # optional: hide the write tools
```

Share only the projects the agent should touch with that user (view or edit).

## Register with a client

Claude Code:
```bash
claude mcp add protectionpro -e PROTECTIONPRO_URL=... -e PROTECTIONPRO_EMAIL=... -e PROTECTIONPRO_PASSWORD=... -- protectionpro-mcp
```

Claude Desktop / other (`mcpServers` JSON):
```json
{"protectionpro": {"command": "protectionpro-mcp",
  "env": {"PROTECTIONPRO_URL": "http://localhost:8000",
          "PROTECTIONPRO_EMAIL": "agent@example.com",
          "PROTECTIONPRO_PASSWORD": "..."}}}
```
