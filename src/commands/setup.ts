import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import {
    detectInstallMethod,
    extractNpmShimScriptPath,
    installSessionStartHooks,
    type PortableHookCommandContext,
    resolvePortableHookCommand,
    type SessionStartHookStatus,
    sessionStartHookStatus,
    shouldInstallHooksForNodeAxiExecPath,
    uninstallSessionStartHooks,
} from "axi-sdk-js";
import { bool, expectPositionals, parseArgs } from "../args.js";
import { CONFIRM_FLAG } from "../write.js";
import { ownerHome } from "../config.js";
import { axiError, errnoText, usageError } from "../errors.js";
import { block, helpBlock, type Json, out } from "../render.js";
import { refuseInReadOnlyMode, samePath } from "../stackit.js";

const MARKER = "stackit-axi";
/** The home view makes several StackIT calls; the SDK default of 10 s is too short. */
const HOOK_TIMEOUT_SECONDS = 30;
const REMOVE_FLAG = { name: "--remove", boolean: true } as const;

export const SETUP_HELP = `usage: stackit-axi setup hooks [--remove] [--confirm]
subcommands[1]:
  hooks=install (or with --remove take out) a SessionStart hook for Claude Code, Codex and OpenCode in the current directory
flags[2]:
  --remove (take the hook out again), --confirm (write the files; preview without it)
notes:
  Opt-in. Without --confirm it only shows the files it would write and the command the hook would run.
  Project scope: <dir>/.claude/settings.json, <dir>/.codex/hooks.json and <dir>/.opencode/plugins/axi-stackit-axi.js; install also sets [features].hooks = true in the user's ~/.codex/config.toml (remove leaves it alone).
  The hook runs \`stackit-axi\` (the live StackIT overview) at the start of every session in <dir> and hands its output to the agent as context.
  Those repo files are usually committed, so teammates get the hook too. Hooks whose command contains \`stackit-axi\` are treated as stackit-axi's own; other hooks are kept.
  Refused: in the home directory, from a temporary npx copy and in read-only mode. An OpenCode plugin file without the stackit-axi marker is left alone. When CODEX_HOME points elsewhere, set [features].hooks = true in its config.toml yourself.
examples[3]:
  stackit-axi setup hooks
  stackit-axi setup hooks --confirm
  stackit-axi setup hooks --remove --confirm
`;

interface SetupSeams {
    homeDir?: string;
    execPath?: string;
    projectDir?: string;
}

let seams: SetupSeams = {};

/** Tests point the home directory, the executable and the project directory at a sandbox; `undefined` restores them. */
export function setSetupSeamsForTests(value: SetupSeams | undefined): void {
    seams = value ?? {};
}

interface Target {
    projectDir: string;
    homeDir: string;
    execPath: string;
    command: string;
}

const PLUGIN_MARKER = `axi-sdk-js managed opencode plugin: ${MARKER}`;
const UNMANAGED_PLUGIN_MESSAGE = /refusing to (overwrite|remove) unmanaged OpenCode plugin/;
const ABSOLUTE_PATH_WARNING =
    "the hook command is an absolute path on this machine; committed files will not work for teammates (install stackit-axi globally so PATH finds it)";

/** npx and `node_modules/.bin` directories on PATH are temporary or project-local: never a hook target. */
function isEphemeralPathEntry(entry: string): boolean {
    const path = entry.replaceAll("\\", "/").replace(/\/+$/, "");
    return path.includes("/_npx/") || path.endsWith("node_modules/.bin");
}

/** PATH lookup the way a hook shell would do it: the command is the bare name when PATH finds this executable. */
function pathContext(): PortableHookCommandContext {
    const rawPath = process.env["PATH"] ?? process.env["Path"] ?? "";
    return {
        pathEntries: rawPath
            .split(delimiter)
            .filter(Boolean)
            .filter((entry) => !isEphemeralPathEntry(entry)),
        pathExtensions:
            process.platform === "win32" ? ["", ...(process.env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";")] : [""],
        resolveRealPath: (path) => {
            try {
                return statSync(path).isFile() ? realpathSync(path) : undefined;
            } catch {
                return undefined;
            }
        },
        resolveShimTarget: (shimPath) => {
            try {
                const relative = extractNpmShimScriptPath(readFileSync(shimPath, "utf-8"));
                return relative === undefined ? undefined : realpathSync(resolve(dirname(shimPath), relative));
            } catch {
                return undefined;
            }
        },
    };
}

function execPath(): string {
    const raw = seams.execPath ?? process.argv[1] ?? "";
    try {
        return realpathSync(raw);
    } catch {
        return resolve(raw);
    }
}

function target(): Target {
    const path = execPath();
    return {
        projectDir: resolve(seams.projectDir ?? process.cwd()),
        // Codex reads its config from os.homedir(), whatever the passwd entry says.
        homeDir: seams.homeDir ?? homedir(),
        execPath: path,
        command: resolvePortableHookCommand(path, [MARKER], MARKER, pathContext()),
    };
}

/** The SDK writes the absolute exec path unless it is given the bare name to look for, so the written command equals the printed one. */
function binaryNames(t: Target): string[] {
    return t.command === MARKER ? [MARKER] : [];
}

interface Refusal {
    kind: "npx" | "policy";
    text: string;
}

/** Why the SDK would silently refuse to install for this executable, or undefined when it accepts it. */
function installRefusal(t: Target): Refusal | undefined {
    if (detectInstallMethod({ entry: t.execPath }).kind === "npx") {
        return { kind: "npx", text: "setup hooks needs an installed stackit-axi (npx copies are temporary)" };
    }
    const accepted = shouldInstallHooksForNodeAxiExecPath(t.execPath, {
        marker: MARKER,
        binaryNames: binaryNames(t),
        distEntrypoints: [`dist/bin/${MARKER}.js`],
    });
    return accepted
        ? undefined
        : { kind: "policy", text: `${t.execPath} is not a stackit-axi executable that hooks can point to` };
}

/** Whether `$CODEX_HOME/config.toml` is another file than the config.toml this command writes. */
function codexHomeElsewhere(t: Target): string | undefined {
    const codexHome = process.env["CODEX_HOME"];
    if (codexHome === undefined || codexHome === "") return undefined;
    return samePath(join(codexHome, "config.toml"), join(t.homeDir, ".codex", "config.toml")) ? undefined : codexHome;
}

function warningsOf(t: Target, remove: boolean): string[] {
    if (remove) return [];
    const refusal = installRefusal(t);
    const codexHome = codexHomeElsewhere(t);
    return [
        ...(refusal === undefined ? [] : [refusal.text]),
        ...(t.command === MARKER ? [] : [ABSOLUTE_PATH_WARNING]),
        ...(codexHome === undefined
            ? []
            : [`Codex reads $CODEX_HOME/config.toml (${codexHome}); set [features].hooks = true there yourself`]),
    ];
}

function warningFields(warnings: readonly string[]): Json {
    if (warnings.length === 0) return {};
    return warnings.length === 1 ? { warning: warnings[0] } : { warnings };
}

function status(t: Target): SessionStartHookStatus {
    return sessionStartHookStatus({ scope: "project", projectDir: t.projectDir, homeDir: t.homeDir, marker: MARKER });
}

type Text = { text: string } | { error: string } | undefined;

/** The content of a file: undefined when it does not exist, an error text when it exists but cannot be read. */
function readText(path: string): Text {
    if (!existsSync(path)) return undefined;
    try {
        return { text: readFileSync(path, "utf-8") };
    } catch (error) {
        return { error: errnoText(error) };
    }
}

/** Why a hook file is no JSON object, or undefined when it is one. */
function notJsonObject(text: string): string | undefined {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return "invalid JSON";
    }
    return value !== null && typeof value === "object" && !Array.isArray(value) ? undefined : "not a JSON object";
}

function isUnmanagedPlugin(path: string): boolean {
    const content = readText(path);
    return content !== undefined && "text" in content && !content.text.includes(PLUGIN_MARKER);
}

type Phase = "preview" | "after";

function hookFileState(path: string, installed: boolean, phase: Phase, remove: boolean): string {
    const content = readText(path);
    if (content !== undefined && "error" in content) return `unreadable (${content.error})`;
    const problem = content === undefined ? undefined : notJsonObject(content.text);
    if (problem !== undefined)
        return phase === "preview" ? `${problem} (${remove ? "remove" : "install"} will fail)` : problem;
    return installed ? "installed" : "not installed";
}

function files(s: SessionStartHookStatus, phase: Phase, remove: boolean): { file: string; state: string }[] {
    const pluginState = (): string => {
        if (isUnmanagedPlugin(s.opencode.path)) {
            return phase === "preview" ? "unmanaged file (skipped)" : "skipped (unmanaged file)";
        }
        const content = readText(s.opencode.path);
        if (content !== undefined && "error" in content) return `unreadable (${content.error})`;
        return s.opencode.installed ? "installed" : "not installed";
    };
    const toml = readText(s.codex.userFeaturePath);
    const tomlState =
        toml !== undefined && "error" in toml
            ? `unreadable (${toml.error})`
            : s.codex.userFeatureEnabled
              ? "hooks feature on"
              : "hooks feature off";
    return [
        { file: s.claude.path, state: hookFileState(s.claude.path, s.claude.installed, phase, remove) },
        { file: s.codex.path, state: hookFileState(s.codex.path, s.codex.installed, phase, remove) },
        { file: s.opencode.path, state: pluginState() },
        { file: s.codex.userFeaturePath, state: tomlState },
    ];
}

interface Integration {
    path: string;
    installed: boolean;
}

/** The integrations stackit-axi manages; an unmanaged OpenCode plugin is left out. */
function managed(s: SessionStartHookStatus): Integration[] {
    return [s.claude, s.codex, ...(isUnmanagedPlugin(s.opencode.path) ? [] : [s.opencode])];
}

/** "Claude Code, Codex and OpenCode", without OpenCode when its plugin file is left alone. */
function agentsText(s: SessionStartHookStatus): string {
    return isUnmanagedPlugin(s.opencode.path) ? "Claude Code and Codex" : "Claude Code, Codex and OpenCode";
}

function stop(message: string): never {
    throw axiError(`${message}; nothing was written`, "SETUP_ERROR", [
        "Fix the file or its permissions, then run the command again",
    ]);
}

/** The first existing ancestor of a path (the path itself when it exists). */
function nearestExisting(path: string): string {
    let current = path;
    while (!existsSync(current)) {
        const parent = dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return current;
}

function canAccess(path: string, mode: number): boolean {
    try {
        accessSync(path, mode);
        return true;
    } catch {
        return false;
    }
}

/** Every target must be readable, the hook files must be JSON objects and everything written must be writable: checked before the first write. */
function preflight(s: SessionStartHookStatus, remove: boolean): void {
    const hookFiles = [s.claude.path, s.codex.path];
    const pluginSkipped = isUnmanagedPlugin(s.opencode.path);
    const paths = [...hookFiles, s.opencode.path, ...(remove ? [] : [s.codex.userFeaturePath])];
    for (const path of paths) {
        const content = readText(path);
        if (content !== undefined && "error" in content) stop(`cannot read ${path}: ${content.error}`);
        const text = content?.text;
        const problem = text !== undefined && hookFiles.includes(path) ? notJsonObject(text) : undefined;
        if (problem !== undefined) stop(`${path} is not a JSON object (${problem})`);
    }
    const written = [
        ...hookFiles,
        ...(pluginSkipped ? [] : [s.opencode.path]),
        ...(remove ? [] : [s.codex.userFeaturePath]),
    ];
    for (const path of written) {
        if (remove && !existsSync(path)) continue;
        const writable = existsSync(path)
            ? canAccess(path, constants.W_OK) &&
              (!(remove && path === s.opencode.path) || canAccess(dirname(path), constants.W_OK | constants.X_OK))
            : canAccess(nearestExisting(path), constants.W_OK | constants.X_OK);
        if (!writable) stop(`cannot write ${path}: permission denied`);
    }
}

/** The content of every file the SDK may write, to tell a repeated install from a change. */
function snapshot(s: SessionStartHookStatus, remove: boolean): (string | undefined)[] {
    const paths = [s.claude.path, s.codex.path, s.opencode.path, ...(remove ? [] : [s.codex.userFeaturePath])];
    return paths.map((path) => {
        const content = readText(path);
        return content !== undefined && "text" in content ? content.text : undefined;
    });
}

function previewOutput(t: Target, remove: boolean): string {
    const before = status(t);
    const action = remove ? "remove" : "install";
    const agents = agentsText(before);
    const effect = remove
        ? `${agents} sessions started in ${t.projectDir} stop running \`${t.command}\`; the user-level config.toml is left alone`
        : `every ${agents} session started in ${t.projectDir} runs \`${t.command}\` (the live StackIT overview) and gets its output as context`;
    const note = remove
        ? "these repo files are usually committed, so removing the hook affects teammates too once committed"
        : "these repo files are usually committed, so teammates get the hook too";
    const body: Json = {
        action,
        directory: t.projectDir,
        ...(remove ? {} : { command: t.command }),
        files: files(before, "preview", remove),
        effect,
        note,
        ...warningFields(warningsOf(t, remove)),
        result: "NOT executed - add --confirm",
    };
    return out(
        block({ preview: body }),
        helpBlock([`Run \`stackit-axi setup hooks${remove ? " --remove" : ""} --confirm\` to execute`]),
    );
}

/** The path at the start of an SDK message (`<path>: <message>`), when it is one of the targets. */
function pathOfMessage(message: string, paths: readonly string[]): string | undefined {
    return paths.find((path) => message.startsWith(`${path}: `));
}

function setupError(problem: string, failing: readonly string[], messages: readonly string[], states: string[]): never {
    const detail = messages.length > 0 ? `: ${messages.join("; ")}` : "";
    throw axiError(`${problem} (${failing.join(", ")})${detail}`, "SETUP_ERROR", [
        "Fix the problem above and run the command again",
        ...states.map((line) => `State after the call: ${line}`),
    ]);
}

function execute(t: Target, remove: boolean): string {
    if (!remove) {
        const refusal = installRefusal(t);
        if (refusal !== undefined) {
            throw axiError(`stackit-axi could not install the hook: ${refusal.text}`, "SETUP_ERROR", [
                refusal.kind === "npx"
                    ? "Run `npm install -g stackit-axi`, then `stackit-axi setup hooks`"
                    : "Run the globally installed stackit-axi (`npm install -g stackit-axi`), not tsx or a source checkout",
            ]);
        }
    }
    const before = status(t);
    preflight(before, remove);
    const contentBefore = snapshot(before, remove);
    const skippedPlugin = isUnmanagedPlugin(before.opencode.path) ? before.opencode.path : undefined;
    const messages: string[] = [];
    const options = {
        scope: "project",
        projectDir: t.projectDir,
        homeDir: t.homeDir,
        marker: MARKER,
        execPath: t.execPath,
        onError: (message: string) => messages.push(message),
    } as const;
    if (remove) uninstallSessionStartHooks(options);
    else {
        installSessionStartHooks({
            ...options,
            binaryNames: binaryNames(t),
            distEntrypoints: [`dist/bin/${MARKER}.js`],
            timeoutSeconds: HOOK_TIMEOUT_SECONDS,
        });
    }
    const after = status(t);
    const real = messages.filter((message) => !UNMANAGED_PLUGIN_MESSAGE.test(message));
    const targets = [after.claude.path, after.codex.path, after.opencode.path, after.codex.userFeaturePath];
    const failing = [
        ...managed(after)
            .filter((integration) => integration.installed === remove)
            .map((integration) => integration.path),
        ...real.flatMap((message) => pathOfMessage(message, targets) ?? []),
    ];
    if (failing.length > 0 || real.length > 0) {
        setupError(
            remove
                ? "stackit-axi could not remove the hook from every integration"
                : "stackit-axi could not install the hook for every integration",
            [...new Set(failing)],
            real,
            files(after, "after", remove).map(({ file, state }) => `${file}: ${state}`),
        );
    }
    const unchanged = JSON.stringify(contentBefore) === JSON.stringify(snapshot(after, remove));
    const noop = unchanged && managed(before).every((integration) => integration.installed !== remove);
    const result = remove
        ? noop
            ? "nothing to remove (no-op)"
            : "removed"
        : noop
          ? "already installed (no-op)"
          : "installed";
    const help = remove
        ? [
              noop
                  ? `Run \`stackit-axi setup hooks --confirm\` to install it in ${t.projectDir}`
                  : `Run \`stackit-axi setup hooks --confirm\` to install it again in ${t.projectDir}`,
          ]
        : [
              `Restart the agent session in ${t.projectDir} to get the stackit-axi overview as context`,
              "Run `stackit-axi setup hooks --remove` to take it out again",
          ];
    if (skippedPlugin !== undefined) {
        help.push(`stackit-axi does not touch ${skippedPlugin}: it has no stackit-axi marker`);
    }
    return out(
        block({
            hooks: {
                action: remove ? "remove" : "install",
                directory: t.projectDir,
                ...(remove ? {} : { command: t.command }),
                files: files(after, "after", remove),
                ...warningFields(warningsOf(t, remove)),
                result,
            },
        }),
        helpBlock(help),
    );
}

export function setupCommand(args: string[]): Promise<string> {
    const command = "stackit-axi setup hooks";
    const parsed = parseArgs(args, [REMOVE_FLAG, CONFIRM_FLAG], command);
    const [subcommand] = expectPositionals(parsed, 1, 1, `${command} [--remove] [--confirm]`);
    if (subcommand !== "hooks") {
        throw usageError(`unknown setup subcommand '${subcommand ?? ""}'`, [
            `usage: ${command} [--remove] [--confirm]`,
            "Run `stackit-axi setup --help`",
        ]);
    }
    refuseInReadOnlyMode(command);
    const remove = bool(parsed, "--remove");
    const t = target();
    const homes = seams.homeDir === undefined ? [homedir(), ownerHome()] : [seams.homeDir];
    if (homes.some((home) => samePath(home, t.projectDir))) {
        throw usageError(
            "setup hooks installs per project; run it in a repository directory, not in your home directory (that would hook every session)",
            ["Run it from the repository directory: `cd <repo> && stackit-axi setup hooks`"],
        );
    }
    return Promise.resolve(bool(parsed, "--confirm") ? execute(t, remove) : previewOutput(t, remove));
}
