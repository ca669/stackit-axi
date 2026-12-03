# stackit-axi

An [AXI](https://axi.md/) CLI for the StackIT Cloud: a read-only view of projects, servers, volumes, networks, public IPs, security groups, SKE clusters, PostgreSQL Flex, DNS, Object Storage buckets and Secrets Manager instance metadata, built for agents.

It wraps the official [stackit CLI](https://github.com/stackitcloud/stackit-cli) and prints token-efficient [TOON](https://github.com/toon-format/toon) on stdout: short default rows, pre-computed counts, definitive empty states and `help[]` lines that name the next command. Errors are structured (`error:` / `code:` / `help[]`) and also go to stdout.

Status: prototype (0.1.0, not yet on npm). The structure follows [hetzner-axi](https://github.com/cmosgh/hetzner-axi) (MIT).

## Requirements

- Node.js >= 20
- The stackit CLI on `PATH` (tested with 0.51.0): `brew install stackit`, or set `STACKIT_AXI_CLI` to the binary
- A StackIT login: `stackit-axi auth login` (browser) or `stackit-axi auth login --service-account-key-path <key.json>`

## Install

```sh
npm install
npm link        # puts `stackit-axi` on PATH (npm install also builds dist/ via `prepare`)
stackit-axi     # live overview of the project in use
```

## Project and region

Each value is resolved separately; the first source that has one wins:

1. `--project <project-id>` / `--region <region>` on the command
2. the stackit-axi context file (`stackit-axi context set`)
3. the stackit CLI config (`stackit config list`: `project_id`, `region`), read at most once per process
4. region only: `eu01` (the project has no default)

The context file is `$STACKIT_AXI_CONFIG_DIR/context.json`, else `$XDG_CONFIG_HOME/stackit-axi/context.json`, else `~/.config/stackit-axi/context.json` (directory 0700, file 0600). A corrupt file reads as empty.

`--project` must be a UUID and `--region` look like `eu01`; both are checked before anything runs. Commands that need a project fail with `NO_PROJECT` before calling StackIT when none resolves.

## Commands

| Command                                                     | What it shows                                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `stackit-axi`                                               | Context (project and region with their sources) and an overview of counts per service                   |
| `project list` / `project show [<project-id\|name>]`        | id, name, state, parent; `show` defaults to the project in use                                          |
| `server list` / `server show <id\|name>`                    | id, name, status, machine_type; status counts                                                           |
| `volume list` / `volume show <id\|name>`                    | id, name, size_gb, server; total GB, attached/detached                                                  |
| `network list` / `network show <id\|name>`                  | id, name, prefixes, status                                                                              |
| `public-ip list` / `public-ip show <id>`                    | id, ip, attached_to; unassigned count                                                                   |
| `security-group list` / `security-group show <id\|name>`    | id, name, rules, stateful; `show` adds the rules table                                                  |
| `ske list` / `ske show <cluster-name>`                      | name, state, version, nodepools                                                                         |
| `postgresflex list` / `postgresflex show <id\|name>`        | id, name, status; `show` adds flavor, storage, version, replicas, ACL                                   |
| `dns zone list` / `dns zone show <zone-id\|name\|dns-name>` | id, dns_name, state, records                                                                            |
| `dns record list <zone-id\|name\|dns-name>`                 | name, type, ttl, records                                                                                |
| `object-storage list` / `object-storage show <bucket>`      | name, region, url                                                                                       |
| `secrets-manager list` / `secrets-manager show <id\|name>`  | id, name, state, secrets; whitelisted metadata and ACLs only                                            |
| `context` / `context set` / `context clear`                 | The project and region in use; store or remove them                                                     |
| `auth login` / `auth status` / `auth logout`                | Log in (browser or service account key file), check, log out                                            |
| `update` / `update --check`                                 | Built into axi-sdk-js: installs `stackit-axi@latest` from npm (only meaningful after the first publish) |

Lists take `--limit <1-1000>` (default 50; the count then reads `50 of 130 total` and a help line names the command for all; at `--limit 1000` it reads `list capped at 1000 of N`), `--full` (complete objects), `--fields <a,b,...>` (adds top-level fields of the StackIT object to each default row, e.g. `server list --fields powerStatus,labels`; not with `--full`; an unknown field lists the available ones; Secrets Manager offers only its whitelisted keys and server `userData` is never available) and `--project`/`--region`. Shows take `--full`, `--project` and `--region`.

`--json` (JSON instead of TOON) is accepted anywhere in the command line; `--help`/`-h` after the command (e.g. `stackit-axi server list --help`). `stackit-axi --help` or `-h` alone is the top-level help, `-v`/`-V`/`--version` prints the version.

Default `show` output truncates strings over 1000 characters and then adds a help line with the same command plus `--full`; `--full` (on `show` and on lists) never truncates. Server `userData` stays hidden and Secrets Manager stays whitelisted with `--full` too.

`show` accepts an ID or an exact name (DNS zones also match the DNS name with or without the trailing dot, case-insensitively; SKE clusters and buckets are addressed by name; `public-ip show` takes an ID only). No match is `NOT_FOUND`; several matches are a usage error listing the candidate IDs.

```sh
stackit-axi
stackit-axi project list
stackit-axi context set --project <project-id>
stackit-axi server list --limit 10
stackit-axi server list --fields powerStatus,availabilityZone
stackit-axi server show web-1
stackit-axi security-group show default
stackit-axi dns record list example.com
stackit-axi ske show prod-cluster --full
stackit-axi volume list --project <project-id> --region eu01 --json
```

`auth login` without flags runs `stackit auth login`: it opens the browser and waits up to 5 minutes for a human to finish; the stackit CLI's stderr (with the login URL) is forwarded to stderr. With `--service-account-key-path <key.json>` (and optionally `--private-key-path <key.pem>`) it runs `stackit auth activate-service-account`; the files are checked before anything runs. Tokens on the command line (`--service-account-token`) are not supported. `auth status` checks the session with `stackit project list --limit 1` and never prints a token.

## Exit codes and error codes

Exit 0 = ok (also empty lists and the home view in every state), 1 = error, 2 = usage error (`VALIDATION_ERROR`: unknown flag or command, bad argument, ambiguous name).

| Code                  | Meaning                                                                                                                                                                                                                        | Help points to                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `VALIDATION_ERROR`    | Usage error (exit 2); unknown flags list the valid ones                                                                                                                                                                        | the command's `--help`                                       |
| `NO_PROJECT`          | No project resolved (checked before calling StackIT)                                                                                                                                                                           | `project list`, `context set --project`, `--project`         |
| `AUTH_REQUIRED`       | Not logged in, the session or token expired, or HTTP 401                                                                                                                                                                       | `auth login` (browser or service account)                    |
| `INTERACTIVE_PROMPT`  | The stackit CLI wanted input (stdin is closed), e.g. a custom identity provider                                                                                                                                                | run `stackit auth login` in a terminal                       |
| `CLI_NOT_FOUND`       | The stackit CLI is not installed or not on `PATH` (also reported instead of `NO_PROJECT` when the CLI config cannot be read)                                                                                                   | `brew install stackit`, `STACKIT_AXI_CLI`                    |
| `FORBIDDEN`           | HTTP 403 from the API                                                                                                                                                                                                          | ask a project owner for a reader role; `context`             |
| `NOT_FOUND`           | HTTP 404 or no item with that name; on a list: the project is missing or the service is not enabled                                                                                                                            | the matching `list` command, `project list`, `context`       |
| `SERVICE_NOT_ENABLED` | The stackit CLI says the service isn't enabled for the project                                                                                                                                                                 | the StackIT portal (stackit-axi is read-only)                |
| `TIMEOUT`             | The stackit CLI did not finish in time: 60 s per call; 15 s per call on the home view, in `auth status` and for reading the stackit CLI config (`stackit config list`, on every command that needs it); 5 min for `auth login` | retry, `auth status`                                         |
| `STACKIT_ERROR`       | Any other failure, or unexpected output (the last `Error:` line, max 300 chars)                                                                                                                                                | `auth status`                                                |
| `CONFIG_ERROR`        | The context file could not be written or removed                                                                                                                                                                               | the config directory's permissions, `STACKIT_AXI_CONFIG_DIR` |
| `NOT_ALLOWED`         | A call outside the allowlist (internal guard; should never happen)                                                                                                                                                             |                                                              |
| `UNKNOWN`             | An internal error (message `internal error: …`, never a stack trace)                                                                                                                                                           | re-run; report it if it persists                             |

## Safety

- **Allowlist:** `src/stackit.ts` runs only these stackit command paths, each with a fixed set of extra flags, and refuses anything else before spawning: `config list`, `project list|describe`, `server|volume|network|public-ip|security-group list|describe`, `ske cluster list|describe`, `postgresflex instance list|describe`, `dns zone list|describe`, `dns record-set list`, `object-storage bucket list|describe`, `secrets-manager instance list|describe`, and for login `auth login`, `auth activate-service-account`, `auth logout`. No mutations, no `curl`, no `auth get-access-token`, no `secrets-manager user …`. Positionals that start with `-` are refused, and `-y/--assume-yes` is never passed.
- **No prompts:** every child runs without a shell and with stdin closed. With an expired session the stackit CLI would otherwise wait for Enter and start a browser login; with stdin closed it fails with "not authenticated", which stackit-axi reports as `AUTH_REQUIRED`. Every call has a timeout and the child is killed when it expires.
- **No secret values:** Secrets Manager output goes through a strict field whitelist (also with `--full`, `--fields` and `--json`); secrets and users are never read. Server `userData` (cloud-init) is never printed, only `present (N chars, not shown)`. Strings over 1000 characters in default `show` output (and `--fields` values) are truncated with their total length; `--full` shows them untruncated.
- **Credentials:** stackit-axi never sees passwords or tokens; the stackit CLI owns the session.

## Development

```sh
npm run build         # tsc to dist/, chmod the bin
npm test              # vitest (no StackIT access needed: the executor is injectable)
npm run lint          # eslint, typescript-eslint strictTypeChecked, 0 warnings
npm run typecheck     # tsc --noEmit including tests
npm run format        # prettier --write
npm run format:check
npm run check         # all of the above
```

Tests drive `main({ argv, stdout, stderr })` with a fake executor fed from `test/fixtures/*.json` (synthetic, shaped like stackit CLI 0.51.0 JSON) and assert the exact argv passed to stackit.

## Open points

- Write commands with a preview and `--confirm` (as in hetzner-axi).
- Session hook / Agent Skill (`setup hooks`, a generated skill).
- An entry in the AXI catalog (`catalog.yaml` community list, `pnpm run docs:gen`).
- Fixtures recorded from a real project instead of synthetic ones.
- Secrets Manager users: left out because `stackit secrets-manager user describe` can print passwords.
- Publish on npm as `stackit-axi` (the name is free but not reserved; until the first publish, the built-in `update` would resolve that name on the public registry).

## License

MIT
