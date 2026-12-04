import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep, win32 } from "node:path";
import { ownerHome, readOnlySource } from "./config.js";
import { axiError, type AxiError, usageError } from "./errors.js";
import { obj } from "./render.js";

/** What one stackit CLI run produced. `errorCode` is set when the process could not start (e.g. ENOENT). */
export interface ExecResult {
    stdout: string;
    stderr: string;
    exitCode: number | null;
    errorCode?: string;
    timedOut?: boolean;
}

export interface ExecOptions {
    timeoutMs: number;
    /** Receives stderr chunks live (used by `auth login` so the human sees the browser URL). */
    onStderr?: (chunk: string) => void;
}

export type Executor = (bin: string, args: readonly string[], options: ExecOptions) => Promise<ExecResult>;

/**
 * The exact read-only stackit command paths stackit-axi may run, each with the extra value flags
 * it may pass (no switches). Anything else is refused before a process is spawned. `auth get-access-token`,
 * `curl` and `secrets-manager user …` are deliberately absent; mutations are in `WRITE_ALLOWED`.
 */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
    "config list": [],
    "project list": ["--limit"],
    "project describe": [],
    "server list": [],
    "server describe": [],
    "volume list": [],
    "volume describe": [],
    "network list": [],
    "network describe": [],
    "public-ip list": [],
    "public-ip describe": [],
    "security-group list": [],
    "security-group describe": [],
    "ske cluster list": [],
    "ske cluster describe": [],
    "postgresflex instance list": [],
    "postgresflex instance describe": [],
    "dns zone list": [],
    "dns zone describe": [],
    "dns record-set list": ["--zone-id"],
    "object-storage bucket list": [],
    "object-storage bucket describe": [],
    "image describe": [],
    "key-pair describe": [],
    "secrets-manager instance list": [],
    "secrets-manager instance describe": [],
    "auth login": [],
    "auth activate-service-account": ["--service-account-key-path", "--private-key-path"],
    "auth logout": [],
};

/** The value flags and the switches (passed verbatim, without a value) a write command path may pass. */
interface WriteAllowed {
    flags: readonly string[];
    switches: readonly string[];
}

/** Skips the stackit CLI's own confirmation prompt. */
const PROMPT = ["--assume-yes"];
/** Do not wait (`--async`), or wait even when the CLI config sets async=true (`--async=false`). */
const ASYNC = ["--async", "--async=false"];

/**
 * The stackit command paths that change something, each with the flags and switches it may
 * pass. `runStackit` refuses them unless the call carries `confirmed: true` (see `runWrite`).
 */
const WRITE_ALLOWED: Readonly<Record<string, WriteAllowed>> = {
    "server start": { flags: [], switches: ASYNC },
    "server stop": { flags: [], switches: [...PROMPT, ...ASYNC] },
    "server deallocate": { flags: [], switches: [...PROMPT, ...ASYNC] },
    "server delete": { flags: [], switches: [...PROMPT, ...ASYNC] },
    "server reboot": { flags: [], switches: [...PROMPT, "--hard"] },
    "server create": {
        flags: [
            "--name",
            "--machine-type",
            "--availability-zone",
            "--boot-volume-source-id",
            "--boot-volume-source-type",
            "--boot-volume-size",
            "--boot-volume-performance-class",
            "--keypair-name",
            "--labels",
            "--network-id",
            "--security-groups",
            "--user-data",
        ],
        switches: [...PROMPT, ...ASYNC, "--boot-volume-delete-on-termination"],
    },
    "volume create": {
        flags: ["--name", "--size", "--availability-zone", "--performance-class", "--description", "--labels"],
        switches: [...PROMPT, ...ASYNC],
    },
    "volume delete": { flags: [], switches: [...PROMPT, ...ASYNC] },
    "server volume attach": { flags: ["--server-id"], switches: [...PROMPT, "--delete-on-termination"] },
    "server volume detach": { flags: ["--server-id"], switches: PROMPT },
    "public-ip create": { flags: ["--labels"], switches: PROMPT },
    "public-ip delete": { flags: [], switches: PROMPT },
    "public-ip disassociate": { flags: [], switches: PROMPT },
    "server public-ip attach": { flags: ["--server-id"], switches: PROMPT },
    "object-storage bucket create": { flags: [], switches: [...PROMPT, ...ASYNC, "--object-lock-enabled"] },
    "object-storage bucket delete": { flags: [], switches: [...PROMPT, ...ASYNC] },
    "security-group create": {
        flags: ["--name", "--description", "--labels"],
        switches: [...PROMPT, "--stateful=false"],
    },
    "security-group delete": { flags: [], switches: PROMPT },
    "security-group rule create": {
        flags: [
            "--security-group-id",
            "--direction",
            "--description",
            "--ether-type",
            "--icmp-parameter-code",
            "--icmp-parameter-type",
            "--ip-range",
            "--port-range-max",
            "--port-range-min",
            "--remote-security-group-id",
            "--protocol-name",
            "--protocol-number",
        ],
        switches: PROMPT,
    },
    "security-group rule delete": { flags: ["--security-group-id"], switches: PROMPT },
    "dns record-set create": {
        flags: ["--zone-id", "--name", "--record", "--ttl", "--type", "--comment"],
        switches: [...PROMPT, ...ASYNC],
    },
    "dns record-set update": {
        flags: ["--zone-id", "--record", "--ttl", "--comment"],
        switches: [...PROMPT, ...ASYNC],
    },
    "dns record-set delete": { flags: ["--zone-id"], switches: [...PROMPT, ...ASYNC] },
};

export const WRITE_COMMANDS: readonly string[] = Object.keys(WRITE_ALLOWED);

/** Refused in read-only mode: every write and the commands that change the stackit CLI's login. */
const READ_ONLY_REFUSED: ReadonlySet<string> = new Set([
    ...WRITE_COMMANDS,
    "auth login",
    "auth activate-service-account",
    "auth logout",
]);

/** Read and write command paths. */
export const ALLOWED_COMMANDS: readonly string[] = [...Object.keys(ALLOWED), ...WRITE_COMMANDS];

const DEFAULT_TIMEOUT_MS = 60_000;

export const AUTH_HELP = [
    "Run `stackit-axi auth login` (opens the browser for a user login)",
    "Or `stackit-axi auth login --service-account-key-path <key.json>` for a service account",
];

export const NO_PROJECT_HELP = [
    "Run `stackit-axi project list` to find the project ID",
    "Run `stackit-axi context set --project <project-id>`",
    "Or pass --project <project-id>",
];

export const CLI_NOT_FOUND_HELP = [
    "Install it: brew install stackit (https://github.com/stackitcloud/stackit-cli)",
    "Or set STACKIT_AXI_CLI to the stackit binary",
];

/** Context for turning a failed run into a precise error. */
export interface FailureContext {
    /** Human service name for SERVICE_NOT_ENABLED, e.g. "SKE". */
    service?: string;
    /** What was asked for, for NOT_FOUND, e.g. "server 'web-1'". */
    target?: string;
    /** The list command that shows what exists, for NOT_FOUND help. */
    listCommand?: string;
    /** Help lines for a timeout, replacing the default ones. */
    timeoutHelp?: string[];
    /** The whole NOT_FOUND message, replacing the target wording. */
    notFoundMessage?: string;
    /** Help lines for NOT_FOUND, replacing the list-command hint. */
    notFoundHelp?: string[];
    /** The call changes something: a 403 asks for a role that can change the service. */
    write?: boolean;
    /** Help lines for CONFLICT (409). */
    conflictHelp?: string[];
    /** Help lines for a rejected request (400). */
    badRequestHelp?: string[];
    /** Help lines for QUOTA_EXCEEDED, replacing the default one. */
    quotaHelp?: string[];
}

export interface CallSpec {
    command: string;
    positionals?: readonly string[];
    /** Value flags; an array value repeats the flag once per element, in order. */
    flags?: Readonly<Record<string, string | readonly string[]>>;
    /** Switches passed verbatim after the flags, e.g. `--assume-yes` or `--async=false`. */
    switches?: readonly string[];
    /** Required for a write command path; set only by `runWrite`. */
    confirmed?: true;
    project?: string | undefined;
    region?: string | undefined;
    timeoutMs?: number;
    /** The `--wait` the user gave; a timeout reports it instead of the process timeout. */
    waitSeconds?: number;
    /** Auth commands: no `-o json`, no project or region, and stdout is not parsed. */
    raw?: boolean;
    /** Raw calls only: the `--verbosity` to pin (`info` for the login, which prints the browser URL as info). */
    verbosity?: "info" | "error";
    onStderr?: (chunk: string) => void;
    failure?: FailureContext;
}

/** A value that the stackit CLI would parse as a flag (or an empty one) must never be passed as an argument. */
export function looksLikeFlag(value: string): boolean {
    return value === "" || value.startsWith("-");
}

/**
 * Throws unless the command path, its flags, switches and positionals are on the allowlist,
 * and a write command path carries `confirmed: true`.
 */
export function assertAllowed(
    spec: Pick<CallSpec, "command" | "positionals" | "flags" | "switches" | "confirmed">,
): void {
    const { command } = spec;
    const isWrite = Object.hasOwn(WRITE_ALLOWED, command);
    const allowed: WriteAllowed | undefined = Object.hasOwn(ALLOWED, command)
        ? { flags: ALLOWED[command] ?? [], switches: [] }
        : isWrite
          ? WRITE_ALLOWED[command]
          : undefined;
    if (!allowed) {
        throw axiError(`refusing to run \`stackit ${command}\`: not on the stackit-axi allowlist`, "NOT_ALLOWED");
    }
    if (isWrite && spec.confirmed !== true) {
        throw axiError(`refusing to run \`stackit ${command}\` without --confirm`, "NOT_ALLOWED");
    }
    const flags = Object.entries(spec.flags ?? {});
    const badFlag =
        flags.map(([name]) => name).find((name) => !allowed.flags.includes(name)) ??
        (spec.switches ?? []).find((name) => !allowed.switches.includes(name));
    if (badFlag !== undefined) {
        throw axiError(
            `refusing to pass ${badFlag} to \`stackit ${command}\`: not on the stackit-axi allowlist`,
            "NOT_ALLOWED",
        );
    }
    const values = flags.flatMap(([, value]) => (typeof value === "string" ? [value] : value));
    const badValue = [...(spec.positionals ?? []), ...values].find(looksLikeFlag);
    if (badValue !== undefined) {
        throw axiError(`refusing to pass '${badValue}' as an argument to \`stackit ${command}\``, "NOT_ALLOWED");
    }
}

/** The argv for one run; `assertAllowed` has already checked its parts. */
export function buildArgv(spec: CallSpec): string[] {
    const argv = [...spec.command.split(" "), ...(spec.positionals ?? [])];
    for (const [name, value] of Object.entries(spec.flags ?? {})) {
        for (const one of typeof value === "string" ? [value] : value) argv.push(name, one);
    }
    argv.push(...(spec.switches ?? []));
    if (spec.raw) {
        if (spec.verbosity !== undefined) argv.push("--verbosity", spec.verbosity);
        return argv;
    }
    argv.push("-o", "json", "--verbosity", "error");
    if (spec.project) argv.push("-p", spec.project);
    if (spec.region) argv.push("--region", spec.region);
    return argv;
}

/** Passed to the stackit CLI when set, besides every `LC_*`; anything else (all `STACKIT_*` included) is dropped. */
const PASSED_ENV: ReadonlySet<string> = new Set([
    "PATH",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LANGUAGE",
    "TZ",
    "TERM",
    "NO_COLOR",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "SYSTEMROOT",
    "SystemRoot",
    "WINDIR",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
    "PATHEXT",
    "COMSPEC",
    "HOMEDRIVE",
    "HOMEPATH",
    // xdg-open needs these to reach the display and the default browser for `auth login` on Linux desktops.
    "XAUTHORITY",
    "XDG_CURRENT_DESKTOP",
    "XDG_DATA_DIRS",
    // The stackit CLI opens the login browser through these on WSL.
    "WSL_DISTRO_NAME",
    "WSL_INTEROP",
]);

/**
 * Set from the owner home on Windows instead of passed: Go's os.UserConfigDir() there is
 * %AppData%, so an inherited value would redirect the stackit config (and its endpoints).
 */
const WINDOWS_HOME_DIRS: readonly string[] = ["APPDATA", "LOCALAPPDATA", "USERPROFILE"];

/**
 * The stackit CLI's environment: only the passed keys, and HOME (on Windows also the profile
 * directories) from the caller. The CLI reads every `STACKIT_*` variable (custom endpoints would
 * receive the token) and finds its config via HOME. Windows keys keep their casing but match without it.
 */
export function childEnv(
    source: NodeJS.ProcessEnv,
    home: string,
    platform: NodeJS.Platform = process.platform,
): Record<string, string> {
    const windows = platform === "win32";
    const fold = (key: string): string => (windows ? key.toUpperCase() : key);
    const passed = new Set([...PASSED_ENV].map(fold));
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(source)) {
        const name = fold(key);
        if (value === undefined || (windows && WINDOWS_HOME_DIRS.includes(name))) continue;
        if (passed.has(name) || name.startsWith("LC_")) env[key] = value;
    }
    env["HOME"] = home;
    if (windows) {
        env["USERPROFILE"] = home;
        env["APPDATA"] = win32.join(home, "AppData", "Roaming");
        env["LOCALAPPDATA"] = win32.join(home, "AppData", "Local");
    }
    return env;
}

/** Whether `path` lies inside `dir`; on APFS and NTFS a differently cased path names the same file. */
export function isInsideDir(dir: string, path: string, platform: NodeJS.Platform = process.platform): boolean {
    const fold = (value: string): string =>
        platform === "darwin" || platform === "win32" ? value.toLowerCase() : value;
    return fold(path).startsWith(fold(`${dir}${sep}`));
}

/** The real path of `path`, or of its nearest existing ancestor with the rest appended; the path itself when nothing resolves. */
function realPathLoose(path: string): string {
    const absolute = resolve(path);
    try {
        return realpathSync.native(absolute);
    } catch {
        const parent = dirname(absolute);
        return parent === absolute ? absolute : join(realPathLoose(parent), basename(absolute));
    }
}

/** Whether two paths name the same file or directory; on APFS and NTFS a differently cased path is the same one. */
export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
    const fold = (value: string): string =>
        platform === "darwin" || platform === "win32" ? value.toLowerCase() : value;
    return fold(realPathLoose(a)) === fold(realPathLoose(b));
}

function realOrSelf(path: string): string {
    try {
        return realpathSync.native(path);
    } catch {
        return path;
    }
}

/** The stackit CLI's config directories, as real paths where they exist. */
function stackitConfigDirs(): string[] {
    const home = ownerHome();
    const xdg = process.env["XDG_CONFIG_HOME"];
    const appData = process.env["APPDATA"];
    return [
        join(home, "Library", "Application Support", "stackit"),
        join(home, ".config", "stackit"),
        ...(xdg ? [join(xdg, "stackit")] : []),
        join(home, ".stackit"),
        // On Windows the stackit CLI runs with APPDATA forced to this dir (see `childEnv`).
        join(home, "AppData", "Roaming", "stackit"),
        ...(appData ? [join(appData, "stackit")] : []),
    ].map(realOrSelf);
}

/** Whether a real path lies inside a stackit CLI config directory, which holds its credentials. */
export function inStackitConfigDir(realPath: string): boolean {
    return stackitConfigDirs().some((dir) => isInsideDir(dir, realPath));
}

/** Spawns the stackit CLI without a shell and with stdin closed, so it can never wait for input. */
export const spawnExecutor: Executor = (bin, args, options) =>
    new Promise((resolve) => {
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let timedOut = false;
        const child = spawn(bin, [...args], {
            stdio: ["ignore", "pipe", "pipe"],
            shell: false,
            windowsHide: true,
            env: childEnv(process.env, ownerHome()),
        });
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
        }, options.timeoutMs);
        child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
        child.stderr.on("data", (chunk: Buffer) => {
            stderr.push(chunk);
            options.onStderr?.(chunk.toString("utf-8"));
        });
        child.on("error", (error: NodeJS.ErrnoException) => {
            clearTimeout(timer);
            resolve({ stdout: "", stderr: "", exitCode: null, errorCode: error.code ?? "UNKNOWN" });
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            resolve({
                stdout: Buffer.concat(stdout).toString("utf-8"),
                stderr: Buffer.concat(stderr).toString("utf-8"),
                exitCode: code,
                timedOut,
            });
        });
    });

let executor: Executor = spawnExecutor;

/** Tests feed recorded outputs through this; `undefined` restores the real executor. */
export function setExecutorForTests(replacement: Executor | undefined): void {
    executor = replacement ?? spawnExecutor;
}

const BINARY_NAMES = ["stackit", "stackit.exe"];

/** `stackit` from PATH, or STACKIT_AXI_CLI when it is an absolute path to a binary named stackit. */
function stackitBinary(): string {
    const override = process.env["STACKIT_AXI_CLI"];
    if (override === undefined || override === "") return "stackit";
    if (!isAbsolute(override) || !BINARY_NAMES.includes(basename(override))) {
        throw axiError(
            `STACKIT_AXI_CLI '${override}' is not an absolute path to a binary named stackit or stackit.exe`,
            "CONFIG_ERROR",
            ["Set STACKIT_AXI_CLI to the absolute path of the stackit binary, or unset it to use `stackit` from PATH"],
        );
    }
    return override;
}

/** Throws READ_ONLY when the owner turned read-only mode on; `command` is the refused command, e.g. `stackit server stop`. */
export function refuseInReadOnlyMode(command: string): void {
    const source = readOnlySource();
    if (source === undefined) return;
    throw axiError(`read-only mode is on (${source}): \`${command}\` is refused`, "READ_ONLY", [
        `The owner turns it off by removing "readOnly" from ${source}`,
    ]);
}

/** Runs one allowlisted command and returns the raw result; a failed run throws a classified error. */
export async function runStackitRaw(spec: CallSpec): Promise<ExecResult> {
    assertAllowed(spec);
    if (READ_ONLY_REFUSED.has(spec.command)) refuseInReadOnlyMode(`stackit ${spec.command}`);
    const timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const options: ExecOptions = { timeoutMs };
    if (spec.onStderr) options.onStderr = spec.onStderr;
    const result = await executor(stackitBinary(), buildArgv(spec), options);
    if (result.errorCode !== undefined || result.timedOut === true || result.exitCode !== 0) {
        throw classifyFailure(result, spec);
    }
    return result;
}

/**
 * Runs one allowlisted command with `-o json` and returns the parsed output.
 * Empty stdout means an empty list (many list commands print "No … found" on stderr only).
 */
export async function runStackit(spec: CallSpec): Promise<unknown> {
    const result = await runStackitRaw(spec);
    const text = result.stdout.trim();
    if (text === "") return undefined;
    try {
        const parsed: unknown = JSON.parse(text);
        return parsed;
    } catch {
        throw axiError("unexpected output from the stackit CLI", "STACKIT_ERROR", [
            `It printed non-JSON output for \`stackit ${spec.command}\`; check the stackit CLI version (tested with 0.51.0 and 0.78.1)`,
        ]);
    }
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");

function stripAnsi(text: string): string {
    return text.replace(ANSI, "");
}

const SESSION_PROMPT = /^.*press Enter to login again\.*\s*/i;
const MAX_DETAIL = 300;

function clip(line: string): string {
    return line.length > MAX_DETAIL ? `${line.slice(0, MAX_DETAIL - 3)}...` : line;
}

/**
 * The error detail: the last line that starts with `Error:` (the stackit CLI prints its error
 * last, after banners such as the browser-login URL), else the first line that says something.
 */
function errorDetail(text: string): string {
    const lines = stripAnsi(text)
        .split(/\r?\n/)
        .map((raw) => raw.replace(SESSION_PROMPT, "").trim());
    const errorLine = lines.findLast((line) => /^Error:/i.test(line));
    if (errorLine !== undefined) {
        const detail = errorLine.replace(/^Error:\s*/i, "");
        if (detail !== "") return detail;
    }
    return lines.find((line) => line !== "") ?? "";
}

/** The HTTP status in the stackit CLI's error text (`request failed (404)`, `status code 404`, `403 Forbidden`). */
function httpStatus(text: string): number | undefined {
    const match = /request failed \((\d{3})\)/i.exec(text) ?? /status code (\d{3})/i.exec(text);
    if (match?.[1] !== undefined) return Number(match[1]);
    return /\b403 Forbidden\b/i.test(text) ? 403 : undefined;
}

/** The API's own message, without the stackit CLI's `…: request failed (403):` / `…, status code 403, Body:` wrapper. */
function apiMessage(detail: string): string {
    const message = detail
        .replace(/^.*?request failed \(\d{3}\):\s*/i, "")
        .replace(/^.*?status code \d{3}, Body:\s*/i, "")
        .trim();
    if (message === "") return clip(detail);
    const fromJson = jsonMessage(message);
    return clip(fromJson ?? message);
}

/** The first non-empty `message`, `msg`, `error` or `detail` string of a JSON object body, else undefined. */
function jsonMessage(body: string): string | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return undefined;
    }
    const fields = obj(parsed);
    for (const key of ["message", "msg", "error", "detail"]) {
        const value = fields[key];
        if (typeof value === "string" && value.trim() !== "") return value.trim();
    }
    return undefined;
}

const AUTH_TEXT = /not authenticated|session (has )?expired|session is expired|access token is expired|jwt is expired/i;
const PROJECT_NOT_SET = /project ID is not currently set/i;
const SERVICE_NOT_ENABLED = /isn't enabled for (the current|this) project/i;
const INTERACTIVE = /read user response/i;
const QUOTA = /quota/i;

const STACKIT_ERROR_HELP = ["Run `stackit-axi auth status` to check the login"];

/** Maps a failed run to an AXI error with the command that fixes it. Never includes a stack trace. */
export function classifyFailure(result: ExecResult, spec: CallSpec): AxiError {
    const failure = spec.failure ?? {};
    const project = spec.project;
    if (result.errorCode === "ENOENT") {
        return axiError("the stackit CLI is not installed or not on PATH", "CLI_NOT_FOUND", CLI_NOT_FOUND_HELP);
    }
    if (result.timedOut === true) {
        const seconds = spec.waitSeconds ?? Math.round((spec.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000);
        return axiError(
            `the stackit CLI did not finish \`stackit ${spec.command}\` within ${seconds}s`,
            "TIMEOUT",
            failure.timeoutHelp ?? ["Retry the command", "Run `stackit-axi auth status` to check the login"],
        );
    }
    if (result.errorCode !== undefined) {
        // EACCES, ENOEXEC, …: the binary exists but cannot run, which the same fix (install or point to it) solves.
        return axiError(
            `the stackit CLI could not be started (${result.errorCode})`,
            "CLI_NOT_FOUND",
            CLI_NOT_FOUND_HELP,
        );
    }
    const text = stripAnsi(`${result.stderr}\n${result.stdout}`);
    const rawDetail = errorDetail(result.stderr.trim() === "" ? result.stdout : result.stderr);
    const detail = clip(rawDetail);
    const status = httpStatus(text);
    if (INTERACTIVE.test(text)) {
        // stdin is closed on purpose: a prompt (e.g. a custom identity provider) cannot be answered here.
        return axiError("the stackit CLI wanted interactive input", "INTERACTIVE_PROMPT", [
            "Run the stackit command directly in a terminal: `stackit auth login`",
        ]);
    }
    if (AUTH_TEXT.test(text) || status === 401) {
        return axiError("not logged in to StackIT (or the session expired)", "AUTH_REQUIRED", AUTH_HELP);
    }
    if (PROJECT_NOT_SET.test(text)) {
        return axiError("no project selected", "NO_PROJECT", NO_PROJECT_HELP);
    }
    if (QUOTA.test(text)) {
        return axiError(
            `quota exceeded: ${apiMessage(rawDetail)}`,
            "QUOTA_EXCEEDED",
            failure.quotaHelp ?? ["Free unused resources or request a higher quota in the StackIT portal"],
        );
    }
    if (status === 404) {
        if (failure.notFoundMessage !== undefined || failure.target !== undefined) {
            const where = project ? ` in project ${project}` : "";
            return axiError(
                failure.notFoundMessage ?? `${failure.target ?? ""} not found${where}`,
                "NOT_FOUND",
                failure.notFoundHelp ??
                    (failure.listCommand ? [`Run \`${failure.listCommand}\` to see what exists`] : []),
            );
        }
        // A list call has no target: the project itself (or the service in it) is missing.
        const region = spec.region;
        const subject = project ? `project ${project} not found` : "not found";
        const where = region ? ` in region ${region}` : "";
        const service = failure.service ? `, or ${failure.service} is not enabled for it${where}` : "";
        return axiError(`${subject}${service} (404)`, "NOT_FOUND", [
            "Run `stackit-axi project list`",
            "Run `stackit-axi context`",
            ...(region ? ["Or pass `--region <region>` if the resources are in another region"] : []),
        ]);
    }
    if (status === 403) {
        const scope = project ? ` on project ${project}` : "";
        const role = failure.write ? "change this service (e.g. editor)" : "read this service (e.g. reader)";
        return axiError(`missing permission${scope} (403): ${apiMessage(rawDetail)}`, "FORBIDDEN", [
            `Ask a project owner for a role on project ${project ?? "<project-id>"} that can ${role}`,
            "Run `stackit-axi context` to check which project is in use",
        ]);
    }
    if (status === 409) {
        return axiError(`conflict (409): ${apiMessage(rawDetail)}`, "CONFLICT", failure.conflictHelp ?? []);
    }
    if (status === 400) {
        return usageError(`StackIT rejected the request (400): ${apiMessage(rawDetail)}`, failure.badRequestHelp ?? []);
    }
    if (SERVICE_NOT_ENABLED.test(text)) {
        const service = failure.service ?? "this service";
        return axiError(`${service} is not enabled for project ${project ?? "<project-id>"}`, "SERVICE_NOT_ENABLED", [
            `Enable ${service} for the project in the StackIT portal`,
        ]);
    }
    return axiError(
        detail === "" ? `\`stackit ${spec.command}\` failed (exit ${String(result.exitCode)})` : detail,
        "STACKIT_ERROR",
        STACKIT_ERROR_HELP,
    );
}
