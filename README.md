# stackit-axi

An [AXI](https://axi.md/) CLI for the StackIT Cloud, built for agents: a view of projects, servers, volumes, networks, public IPs, security groups, SKE clusters, PostgreSQL Flex, DNS, Object Storage buckets and Secrets Manager instance metadata, plus write commands for servers, volumes, public IPs, security groups, DNS records and buckets that preview what they would do until `--confirm` is given.

It wraps the official [stackit CLI](https://github.com/stackitcloud/stackit-cli) and prints token-efficient [TOON](https://github.com/toon-format/toon) on stdout: short default rows, pre-computed counts, definitive empty states and `help[]` lines that name the next command. Errors are structured (`error:` / `code:` / `help[]`) and also go to stdout.

Status: prototype (0.1.0). The structure follows [hetzner-axi](https://github.com/cmosgh/hetzner-axi) (MIT).

## Requirements

- Node.js >= 20
- The stackit CLI on `PATH` (tested with 0.51.0 and 0.78.1; the write commands follow 0.78.1): `brew install stackit`, or set `STACKIT_AXI_CLI` to the absolute path of the binary (its file name must be `stackit` or `stackit.exe`)
- A StackIT login: `stackit-axi auth login` (browser) or `stackit-axi auth login --service-account-key-path <key.json>`

## Install

```sh
npm install -g stackit-axi
stackit-axi     # live overview of the project in use
```

From source:

```sh
git clone https://github.com/ca669/stackit-axi.git && cd stackit-axi
npm install
npm link        # puts `stackit-axi` on PATH (npm install also builds dist/ via `prepare`)
```

## Project and region

Each value is resolved separately; the first source that has one wins:

1. `--project <project-id>` / `--region <region>` on the command
2. the stackit-axi context file (`stackit-axi context set`)
3. the stackit CLI config (`stackit config list`: `project_id`, `region`), read at most once per process
4. region only: `eu01` (the project has no default)

The context file is `$STACKIT_AXI_CONFIG_DIR/context.json`, else `$XDG_CONFIG_HOME/stackit-axi/context.json`, else `~/.config/stackit-axi/context.json` (directory 0700, file 0600). It is written atomically (temp file and rename; a symlink at its place is replaced, not followed). A context file that is empty, not JSON or holds an invalid project ID or region is a `CONFIG_ERROR`, so a damaged file never falls back to another project silently; `stackit-axi context clear` removes it.

`--project` must be a UUID and `--region` look like `eu01`; both are checked before anything runs. Commands that need a project fail with `NO_PROJECT` before calling StackIT when none resolves.

## Commands

| Command                                                     | What it shows                                                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stackit-axi`                                               | Context (project and region with their sources) and an overview of counts per service                                                             |
| `project list` / `project show [<project-id\|name>]`        | id, name, state, parent; `show` defaults to the project in use                                                                                    |
| `server list` / `server show <id\|name>`                    | id, name, status, machine_type; status counts                                                                                                     |
| `volume list` / `volume show <id\|name>`                    | id, name, size_gb, server; total GB, attached/detached                                                                                            |
| `network list` / `network show <id\|name>`                  | id, name, prefixes, status                                                                                                                        |
| `public-ip list` / `public-ip show <id>`                    | id, ip, attached_to; unassigned count                                                                                                             |
| `security-group list` / `security-group show <id\|name>`    | id, name, rules, stateful; `show` adds the rules table                                                                                            |
| `ske list` / `ske show <cluster-name>`                      | name, state, version, nodepools                                                                                                                   |
| `postgresflex list` / `postgresflex show <id\|name>`        | id, name, state; `show` adds version, flavor, storage, replicas (v1), ACL, access scope, endpoint, retention, backup schedule, encryption, labels |
| `dns zone list` / `dns zone show <zone-id\|name\|dns-name>` | id, dns_name, state, records                                                                                                                      |
| `dns record list <zone-id\|name\|dns-name>`                 | name, type, ttl, records                                                                                                                          |
| `object-storage list` / `object-storage show <bucket>`      | name, region, url                                                                                                                                 |
| `secrets-manager list` / `secrets-manager show <id\|name>`  | id, name, state, secrets; whitelisted metadata and ACLs only                                                                                      |
| `context` / `context set` / `context clear`                 | The project and region in use; store or remove them                                                                                               |
| `auth login` / `auth status` / `auth logout`                | Log in (browser or service account key file), check, log out                                                                                      |
| `update` / `update --check`                                 | Reports the installed and the latest npm version; never installs anything (the human runs `npm install -g stackit-axi@<version>`)                 |
| `setup hooks` / `setup hooks --remove`                      | Installs (or removes) the SessionStart hook for the current directory; previews until `--confirm`                                                 |

PostgreSQL Flex supports both output versions of the stackit CLI (0.51.0 v1 models and 0.78.1 v3 models). Since stackit CLI 0.69 `postgresflex instance list` returns at most 100 instances (server-side page size); stackit-axi does not page; when the list reaches 100 the output says so (`cap:` on `postgresflex list`, `100+` on the home overview).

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

`auth login` without flags runs `stackit auth login`: it opens the browser and waits up to 5 minutes for a human to finish; the stackit CLI's stderr (with the login URL) is forwarded to stderr. With `--service-account-key-path <key.json>` (and optionally `--private-key-path <key.pem>`) it runs `stackit auth activate-service-account`; the files are checked before anything runs. Tokens on the command line (`--service-account-token`) are not supported. `auth login` and `auth logout` run directly, without `--confirm`; read-only mode refuses them. `auth status` checks the session with `stackit project list --limit 1` and never prints a token.

## Write commands

| Command                                                                                                                           | What it does                                                                                                                             | `--confirm`                  | Waits                                          |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------- |
| `server start <id\|name>`                                                                                                         | Starts a stopped server or allocates a deallocated one (billed again); no-op when it runs                                                | no (cannot destroy anything) | yes                                            |
| `server stop <id\|name>`                                                                                                          | Stops the server; no-op when stopped or deallocated                                                                                      | yes                          | yes                                            |
| `server reboot <id\|name> [--hard]`                                                                                               | Soft (or hard) reboot of a running server                                                                                                | yes                          | no (the stackit CLI returns after the request) |
| `server deallocate <id\|name>`                                                                                                    | Shuts the server down and releases its machine; no-op when deallocated                                                                   | yes                          | yes                                            |
| `server create --name … --machine-type … (--image <id> --boot-volume-size <GB> \| --boot-volume <id\|name>) --network <id\|name>` | Creates a server (`--security-group`, `--keypair`, `--availability-zone`, `--label`, `--user-data-file`, …); no-op when the name exists  | yes                          | yes                                            |
| `server delete <id\|name>`                                                                                                        | Deletes the server; the preview says which volumes and public IPs are kept                                                               | yes                          | yes                                            |
| `volume create --name … --size <GB> --availability-zone …` / `volume delete <id\|name>`                                           | Creates (no-op when the name exists) or deletes a volume; an attached volume must be detached first                                      | yes                          | yes                                            |
| `volume attach <id\|name> --server <id\|name>` / `volume detach <id\|name>`                                                       | Attaches or detaches a volume (not the boot volume); no-op when already so                                                               | yes                          | no                                             |
| `public-ip create` / `public-ip delete <id>`                                                                                      | Allocates or releases a public IP; an associated IP must be disassociated first                                                          | yes                          | no                                             |
| `public-ip associate <id> --server <id\|name>` / `public-ip disassociate <id>`                                                    | Associates the IP with a server (its first NIC) or removes it; no-op when already so                                                     | yes                          | no                                             |
| `security-group create --name …` / `security-group delete <id\|name>`                                                             | Creates (no-op when the name exists; `--stateless`) or deletes a group; the preview lists the servers using it                           | yes                          | no                                             |
| `security-group rule add <group> --direction … [--protocol --port --ip-range --remote-group --ethertype --icmp-type --icmp-code]` | Adds a rule; no-op when an equal rule exists                                                                                             | yes                          | no                                             |
| `security-group rule remove <group> (<rule-id> \| <rule flags>)`                                                                  | Removes a rule by ID (shown by `security-group show`) or by the same flags                                                               | yes                          | no                                             |
| `dns record create\|update\|delete <zone> <name> <TYPE> [--record <value>]… [--ttl] [--comment]`                                  | Record sets in existing zones; names are relative (`www`), `@` for the apex, or fully qualified; `delete --record` removes single values | yes                          | yes                                            |
| `object-storage create <bucket> [--object-lock]` / `object-storage delete <bucket>`                                               | Creates (no-op when it exists) or deletes a bucket; StackIT refuses a non-empty bucket                                                   | yes                          | yes                                            |

- **Preview:** without `--confirm` a write only reads (list/describe) and prints `preview:` with the project and region it acts on, what would change, the effect and `result: NOT executed - add --confirm`, then a help line with the exact command to run (the resource replaced by its ID, `--project` and `--region` pinned to the previewed ones). Exit 0.
- **No-op:** when nothing would change (stop on a stopped server, an existing name on create, an equal rule) the command prints `result: already … (no-op)` and calls nothing that writes.
- **Missing targets:** only `dns record delete` (no such record set) and `security-group rule remove` by rule flags (no matching rule; rules also match on `--ethertype`, default IPv4, or IPv6 with an IPv6 `--ip-range` or an IPv6-only protocol) treat a missing target as a no-op. Every other write addressed by ID or name ends with `NOT_FOUND` when the resource does not exist.
- **Waiting:** commands marked "waits" wait for StackIT to finish (default 600 s); `--wait <seconds>` (1-1200) changes the limit, `--no-wait` returns after the request. A timeout is `TIMEOUT` with a help line to the matching `show` command; StackIT may still be working on it. A create that times out says to check the list before running it again, because a blind retry can create a second (billed) resource.
- **Rule protocols:** `--protocol` takes a number 0-255 or one of the names the IaaS API accepts (`tcp`, `udp`, `icmp`, `ipv6-icmp`, `sctp`, `gre`, `esp`, …; `icmpv6` is taken as `ipv6-icmp`). The ethertype defaults to the `--ip-range` family, else IPv6 for an IPv6-only protocol (`ipv6-icmp`, `ipv6-route`, `ipv6-frag`, `ipv6-nonxt`, `ipv6-opts`), else IPv4; `icmp` is IPv4 only and an IPv6-only protocol cannot be IPv4. `--port 1-65535` is the same as no `--port` (the API omits the range then). `--port` needs tcp or udp; `--icmp-type` and `--icmp-code` go together and need `icmp` or `ipv6-icmp`.
- **DNS values:** the stackit CLI splits TXT values over 255 bytes into strings; a quoted TXT value over 255 bytes is refused (give it unquoted), and so is any TXT value over 4049 bytes. For no-op and delete by value, AAAA compares canonically, and CNAME/ALIAS/DNAME/NS/PTR and MX/SRV targets compare without case and trailing dot.
- **Names:** a name that matches several resources is a usage error (exit 2) listing the IDs; previews of destructive actions name the resource by ID and name.
- **Managed resources:** servers, volumes, public IPs and security groups that belong to an SKE cluster or a StackIT load balancer (names `shoot--…`, `pv-shoot--…`, `k8s-svc-…`, `loadbalancer/…`, or labels such as `stackit.cloud/managed-by`, `lb.stackit.cloud`, `cinder.csi.openstack.org/cluster`, `kubernetes.io-cluster-…`) are refused with `MANAGED_RESOURCE`, also as attach or associate targets; a network given to `server create --network` is refused too. DNS record sets owned by external-dns are refused the same way: a TXT record set whose value contains `heritage=external-dns`, and any record set with such an ownership TXT record at the same name or at `<type>-<name>` (e.g. `a-www.example.com.`). Setups with a custom `--txt-prefix`/`--txt-suffix`, encrypted ownership records (`--txt-encrypt-enabled`) or `--txt-wildcard-replacement` are not detected.

```sh
stackit-axi server stop web-1                      # preview
stackit-axi server stop web-1 --confirm            # stop and wait
stackit-axi server start web-1 --no-wait
stackit-axi volume attach data-1 --server web-1 --confirm
stackit-axi security-group rule add web --direction ingress --protocol tcp --port 443 --confirm
stackit-axi dns record create example.com www A --record 192.0.2.10 --ttl 300 --confirm
```

## Exit codes and error codes

Exit 0 = ok (also empty lists, previews, no-ops and the home view in every state), 1 = error, 2 = usage error (`VALIDATION_ERROR`: unknown flag or command, bad argument, ambiguous name, a request StackIT rejected with 400, or a state stackit-axi detects before calling StackIT, such as `volume delete` on an attached volume or `public-ip delete` on an associated IP: the help line names the command to run first).

| Code                  | Meaning                                                                                                                                                                                                                                                                                           | Help points to                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `VALIDATION_ERROR`    | Usage error (exit 2); unknown flags list the valid ones; also HTTP 400 from the API                                                                                                                                                                                                               | the command's `--help`                                               |
| `NO_PROJECT`          | No project resolved (checked before calling StackIT)                                                                                                                                                                                                                                              | `project list`, `context set --project`, `--project`                 |
| `AUTH_REQUIRED`       | Not logged in, the session or token expired, or HTTP 401                                                                                                                                                                                                                                          | `auth login` (browser or service account)                            |
| `INTERACTIVE_PROMPT`  | The stackit CLI wanted input (stdin is closed), e.g. a custom identity provider                                                                                                                                                                                                                   | run `stackit auth login` in a terminal                               |
| `CLI_NOT_FOUND`       | The stackit CLI is not installed or not on `PATH` (also reported instead of `NO_PROJECT` when the CLI config cannot be read)                                                                                                                                                                      | `brew install stackit`, `STACKIT_AXI_CLI`                            |
| `FORBIDDEN`           | HTTP 403 from the API; the API's own message is shown (clipped to 300 chars)                                                                                                                                                                                                                      | ask a project owner for a reader role (editor for writes); `context` |
| `NOT_FOUND`           | HTTP 404 or no item with that name; on a list: the project is missing or the service is not enabled                                                                                                                                                                                               | the matching `list` command, `project list`, `context`               |
| `SERVICE_NOT_ENABLED` | The stackit CLI says the service isn't enabled for the project                                                                                                                                                                                                                                    | the StackIT portal                                                   |
| `CONFLICT`            | HTTP 409: StackIT reports the resource as busy or in a state that forbids the change (e.g. a non-empty bucket, a group in use); the same state found by stackit-axi before the call is a usage error (exit 2)                                                                                     | the matching `show` command                                          |
| `QUOTA_EXCEEDED`      | The API says a quota is exhausted                                                                                                                                                                                                                                                                 | free resources, request a higher quota                               |
| `MANAGED_RESOURCE`    | A write on a resource owned by an SKE cluster, a load balancer or external-dns                                                                                                                                                                                                                    | change it through the cluster or Kubernetes object                   |
| `READ_ONLY`           | Read-only mode is on: writes, `server start`, `auth login`, `auth logout` and `setup hooks` are refused                                                                                                                                                                                           | the owner edits `config.json`                                        |
| `TIMEOUT`             | The stackit CLI did not finish in time: 60 s per call; 15 s per call on the home view, in `auth status` and for reading the stackit CLI config (`stackit config list`, on every command that needs it); 5 min for `auth login`; or the `--wait` limit (1-1200 s, default 600) for waiting writes  | retry, `auth status`                                                 |
| `STACKIT_ERROR`       | Any other failure, or unexpected output (the last `Error:` line, max 300 chars)                                                                                                                                                                                                                   | `auth status`                                                        |
| `CONFIG_ERROR`        | The context file could not be written or removed, the context file or `config.json` is corrupt, or `STACKIT_AXI_CLI` is not an absolute path to a `stackit` binary                                                                                                                                | `context clear`, the config directory's permissions                  |
| `NOT_ALLOWED`         | A call outside the allowlist (internal guard; should never happen)                                                                                                                                                                                                                                |                                                                      |
| `UPDATE_ERROR`        | `update` could not read the latest version from the npm registry, or got an invalid one                                                                                                                                                                                                           | `npm view stackit-axi version`                                       |
| `SETUP_ERROR`         | `setup hooks` could not install or remove the hook everywhere (the message names the files, the help lists each file's state); a target file is unreadable, not writable or not a JSON object (nothing is written then); it runs from a temporary npx copy or an executable hooks cannot point to | fix the named file; `npm install -g stackit-axi`                     |
| `UNKNOWN`             | An internal error (message `internal error: …`, never a stack trace)                                                                                                                                                                                                                              | re-run; report it if it persists                                     |

## Safety

- **Allowlist:** `src/stackit.ts` runs only these read command paths, each with a fixed set of extra flags, and refuses anything else before spawning: `config list`, `project list|describe`, `server|volume|network|public-ip|security-group list|describe`, `ske cluster list|describe`, `postgresflex instance list|describe`, `dns zone list|describe`, `dns record-set list`, `object-storage bucket list|describe`, `secrets-manager instance list|describe`, `image describe`, `key-pair describe`, and for login `auth login`, `auth activate-service-account`, `auth logout`. No `curl`, no `auth get-access-token`, no `secrets-manager user …`, no Secrets Manager writes. Positionals and flag values that start with `-` are refused.
- **Writes:** a separate list (`WRITE_ALLOWED`) names each write command path with its flags and switches; a write path is refused before spawning unless the call comes from an executed `--confirm` (only `runWrite` sets that). `--assume-yes` (the stackit CLI's own prompt; stdin is closed) is passed only on those calls; users cannot pass `-y`.
- **No prompts:** every child runs without a shell and with stdin closed. With an expired session the stackit CLI would otherwise wait for Enter and start a browser login; with stdin closed it fails with "not authenticated", which stackit-axi reports as `AUTH_REQUIRED`. Every call has a timeout and the child is killed when it expires.
- **No secret values:** Secrets Manager output goes through a strict field whitelist (also with `--full`, `--fields` and `--json`); secrets and users are never read. Server `userData` (cloud-init) is never printed, only `present (N chars, not shown)`. Strings over 1000 characters in default `show` output (and `--fields` values) are truncated with their total length; `--full` shows them untruncated.
- **User data:** `server create --user-data-file` checks the file before anything runs and never prints its content. userData is readable by every member of the project, so stackit-axi refuses a file that is larger than 49149 bytes (65535 bytes base64), binary, starts with a UTF-8 byte order mark, does not start like cloud-init input (`#cloud-config`, `#!`, `#cloud-boothook`, `#include`, `#part-handler`, `## template: jinja`, or a MIME header), contains a private key header (PEM, PGP or SSH2), or lies in a stackit CLI config directory. Symlinks are resolved first, and the checked bytes are what is uploaded: they go to the stackit CLI through a private temp file that is removed afterwards.
- **Credentials:** stackit-axi never prints passwords or tokens; the stackit CLI owns the session (on macOS in the login keychain).
- **Environment:** the stackit CLI gets an explicit environment instead of the inherited one: `PATH`, user, shell and terminal, locale, time zone, temp, proxy, display/desktop/keyring, WSL and Windows system variables. No `STACKIT_*` variable reaches it (they could point its API endpoints, and with them the bearer token, somewhere else), nor `XDG_CONFIG_HOME`, `BROWSER` or `SSL_CERT_*`; `HOME` comes from the user database, not the environment (on Windows also `USERPROFILE`, `APPDATA` and `LOCALAPPDATA`, derived from the user profile). So stackit-axi always uses the stackit CLI's own login and default config; authentication through `STACKIT_ACCESS_TOKEN`, `STACKIT_SERVICE_ACCOUNT_TOKEN` or a `STACKIT_CLI_PROFILE` does not work through stackit-axi.
- **Update:** `stackit-axi update` only reports versions; it never runs `npm install`.
- **Read-only mode:** with `{"readOnly": true}` in `~/.config/stackit-axi/config.json` (or in `config.json` next to the context file) every StackIT write command (`server start` included), `auth login`, `auth logout` and `setup hooks` is refused with `READ_ONLY` before any write is spawned, previews included (the reads a preview needs still run); reads keep working, and so do `context set` and `context clear`, which only change stackit-axi's own context file. `stackit-axi context` shows the mode. stackit-axi never writes this file and has no command to turn the mode off. The path under `~/.config` is taken from the user database, so environment variables (`HOME`, `XDG_CONFIG_HOME`, `STACKIT_AXI_CONFIG_DIR`) cannot move it away; a `config.json` that cannot be read or is not valid JSON is a `CONFIG_ERROR`.

### Not a security boundary

stackit-axi keeps an agent on previewed, allowlisted StackIT calls, but it cannot stop an agent that has a general shell: that agent runs as you and can call `stackit` directly (`stackit auth get-access-token`, `stackit curl`), read the session from the keychain (`security find-generic-password -s stackit-cli`), edit `config.json`, or point `STACKIT_AXI_CLI` or `PATH` at a program of its own. `--confirm` is passed by the agent itself. What actually limits the agent is what it may run and what the StackIT identity may do; see [Using it with an agent](#using-it-with-an-agent).

## Using it with an agent

stackit-axi is only as strong as the harness around it. To make it the agent's only way into StackIT:

1. **Harness rules:** allow `stackit-axi` and deny `stackit` and `security` (the macOS keychain tool), e.g. in Claude Code `permissions.allow` / `permissions.deny`. Check that the deny pattern for `stackit` does not also match `stackit-axi` in your harness (a deny usually wins over an allow), and that commands with an environment prefix (`STACKIT_AXI_CLI=… stackit-axi …`, `PATH=… stackit-axi …`) are not allowed. Without such rules, or with an unrestricted shell or file-write tool, treat the agent as having your full StackIT access.
2. **Least-privilege identity:** log the stackit CLI in with a StackIT service account that has only the role the agent needs, e.g. a reader role on one project for diagnosis, and an editor role only on the project the agent is meant to change: `stackit-axi auth login --service-account-key-path <key.json>`. Keep owner keys and your own user login out of the agent's reach.
3. **Read-only mode** (above) for sessions that should only look, when the agent cannot edit `~/.config/stackit-axi/config.json`.

API strings (names, labels, descriptions, error bodies) reach the agent verbatim; treat them as untrusted input like any other tool output.

### Session hook or skill

Two ways to make an agent reach for stackit-axi; one is enough.

- **Session hook** (recommended): in a repository that works with StackIT, run `stackit-axi setup hooks` (preview), then `stackit-axi setup hooks --confirm`. Every Claude Code, Codex and OpenCode session started in that directory then begins with the live overview of the project in use (`stackit-axi` without arguments) as context. It writes `.claude/settings.json`, `.codex/hooks.json` and `.opencode/plugins/…` in the current directory and turns on `[features].hooks` in `~/.codex/config.toml`; the preview names each file. The repository files are usually committed, so teammates get the hook too (it needs `stackit-axi` on their `PATH`; the preview warns when the hook command would be an absolute path on your machine). It refuses to run in your home directory, where it would hook every session, and from a temporary `npx` copy; it checks every file before writing, so a broken or read-only target stops it with nothing written. An OpenCode plugin file without the stackit-axi marker is left alone. When `CODEX_HOME` points somewhere else than `~/.codex`, set `[features].hooks = true` in that `config.toml` yourself; the preview says so. Hooks whose command contains `stackit-axi` count as stackit-axi's own; other hooks are kept. Repeating the command is a no-op and repairs a moved binary path; `stackit-axi setup hooks --remove --confirm` takes it out again. Read-only mode refuses both. The hook makes a few StackIT read calls at every session start.
- **Agent Skill:** `npx skills add ca669/stackit-axi --skill stackit-axi` installs `skills/stackit-axi/SKILL.md`, a short stub that loads on demand when a task touches StackIT and points the agent at `npx -y stackit-axi --help`. No per-session cost and no StackIT calls until it is used. The stub is generated (`npm run build:skill`); a test fails when the committed file is stale.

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

## Releasing

CI (`.github/workflows/ci.yml`) runs `npm run check` on Node 22 and 24 for every push to `main` and every pull request, and runs the built binary on Node 20. Actions are pinned by commit SHA; the runtime dependencies are pinned to exact versions (their own dependencies, such as `@toon-format/toon` under `axi-sdk-js`, still resolve within their declared ranges at install time).

A version tag stages the release on npm (`.github/workflows/release.yml`) through npm Trusted Publishing, with provenance and without an npm token in GitHub; it goes live once a maintainer approves it with 2FA:

```sh
npm version patch          # or minor / major: bumps package.json and src/version.ts, commits, tags v<version>
git push --follow-tags     # the tag starts the release workflow, which stages the version
npm stage list stackit-axi # npm 12+: shows the stage id
npm stage approve <stage-id>  # publishes it (2FA), or approve it on npmjs.com
```

The workflow fails when the tag does not match the version in `package.json`. Its `build` job runs `npm ci`, `npm run check` and `npm pack` without an OIDC token; only the `publish` job gets `id-token: write`, installs nothing from the project (npm pinned to an exact version) and stages the packed tarball.

## Open points

- An entry in the AXI catalog (`catalog.yaml` community list, `pnpm run docs:gen`).
- Fixtures recorded from a real project instead of synthetic ones.
- Secrets Manager users: left out because `stackit secrets-manager user describe` can print passwords.

## License

MIT
