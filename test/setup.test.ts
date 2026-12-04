import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSetupSeamsForTests } from "../src/commands/setup.js";
import { fakeStackit, run, useSandbox } from "./helpers.js";

const sandbox = useSandbox();

let root = "";
let project = "";
let home = "";
let exec = "";

const claude = (): string => join(project, ".claude", "settings.json");
const codex = (): string => join(project, ".codex", "hooks.json");
const opencode = (): string => join(project, ".opencode", "plugins", "axi-stackit-axi.js");
const toml = (): string => join(home, ".codex", "config.toml");

function use(execPath = exec): void {
    setSetupSeamsForTests({ homeDir: home, projectDir: project, execPath });
}

function write(path: string, content: string): void {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
}

function json(path: string): unknown {
    return JSON.parse(readFileSync(path, "utf-8"));
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "stackit-axi-setup-"));
    project = join(root, "project");
    home = join(root, "home");
    exec = join(root, "node_modules", "stackit-axi", "dist", "bin", "stackit-axi.js");
    mkdirSync(project, { recursive: true });
    use();
});

afterEach(() => {
    vi.unstubAllEnvs();
    setSetupSeamsForTests(undefined);
    rmSync(root, { recursive: true, force: true });
});

/** The hook command lines of a SessionStart settings file. */
function sessionStartCommands(path: string): string[] {
    const settings = json(path) as { hooks: { SessionStart: { hooks: { command: string; timeout?: number }[] }[] } };
    return settings.hooks.SessionStart.flatMap((group) => group.hooks.map((hook) => hook.command));
}

describe("setup hooks preview", () => {
    it("lists the files and the command and writes nothing", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["setup", "hooks"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "preview:",
                "  action: install",
                `  directory: ${project}`,
                `  command: ${exec}`,
                "  files[4]{file,state}:",
                `    ${claude()},not installed`,
                `    ${codex()},not installed`,
                `    ${opencode()},not installed`,
                `    ${toml()},hooks feature off`,
                `  effect: "every Claude Code, Codex and OpenCode session started in ${project} runs \`${exec}\` (the live StackIT overview) and gets its output as context"`,
                `  note: "these repo files are usually committed, so teammates get the hook too"`,
                "  warning: the hook command is an absolute path on this machine; committed files will not work for teammates (install stackit-axi globally so PATH finds it)",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                "  - Run `stackit-axi setup hooks --confirm` to execute",
                "",
            ].join("\n"),
        );
        expect(existsSync(join(project, ".claude"))).toBe(false);
        expect(existsSync(join(project, ".codex"))).toBe(false);
        expect(existsSync(join(project, ".opencode"))).toBe(false);
        expect(existsSync(home)).toBe(false);
        expect(calls).toEqual([]);
    });

    it("previews the removal", async () => {
        const { stdout, exitCode } = await run(["setup", "hooks", "--remove"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("  action: remove\n");
        expect(stdout).toContain("  result: NOT executed - add --confirm\n");
        expect(stdout).toContain("  - Run `stackit-axi setup hooks --remove --confirm` to execute");
        expect(existsSync(join(project, ".claude"))).toBe(false);
    });
});

describe("setup hooks --confirm", () => {
    it("installs into the sandbox and reports each file", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "hooks:",
                "  action: install",
                `  directory: ${project}`,
                `  command: ${exec}`,
                "  files[4]{file,state}:",
                `    ${claude()},installed`,
                `    ${codex()},installed`,
                `    ${opencode()},installed`,
                `    ${toml()},hooks feature on`,
                "  warning: the hook command is an absolute path on this machine; committed files will not work for teammates (install stackit-axi globally so PATH finds it)",
                "  result: installed",
                "help[2]:",
                `  - Restart the agent session in ${project} to get the stackit-axi overview as context`,
                "  - Run `stackit-axi setup hooks --remove` to take it out again",
                "",
            ].join("\n"),
        );
        expect(json(claude())).toEqual({
            hooks: { SessionStart: [{ matcher: "", hooks: [{ type: "command", command: exec, timeout: 30 }] }] },
        });
        expect(sessionStartCommands(codex())).toEqual([exec]);
        const plugin = readFileSync(opencode(), "utf-8");
        expect(plugin).toContain("axi-sdk-js managed opencode plugin: stackit-axi");
        expect(plugin).toContain(`const command = ${JSON.stringify(exec)};`);
        expect(plugin).toContain("const timeoutMs = 30000;");
        expect(readFileSync(toml(), "utf-8")).toBe("[features]\nhooks = true\n");
        expect(calls).toEqual([]);
    });

    it("keeps unrelated hooks and settings", async () => {
        write(
            claude(),
            JSON.stringify({
                permissions: { allow: ["Bash(ls)"] },
                hooks: { SessionStart: [{ matcher: "", hooks: [{ type: "command", command: "other-tool" }] }] },
            }),
        );
        const { exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(0);
        const settings = json(claude()) as { permissions: unknown };
        expect(settings.permissions).toEqual({ allow: ["Bash(ls)"] });
        expect(sessionStartCommands(claude())).toEqual(["other-tool", exec]);
    });

    it("is a no-op the second time", async () => {
        await run(["setup", "hooks", "--confirm"]);
        const before = [claude(), codex(), opencode(), toml()].map((p) => readFileSync(p, "utf-8"));
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("  result: already installed (no-op)\n");
        expect([claude(), codex(), opencode(), toml()].map((p) => readFileSync(p, "utf-8"))).toEqual(before);
    });

    it("repairs a changed executable path instead of reporting a no-op", async () => {
        await run(["setup", "hooks", "--confirm"]);
        const moved = join(root, "elsewhere", "node_modules", "stackit-axi", "dist", "bin", "stackit-axi.js");
        use(moved);
        const { stdout } = await run(["setup", "hooks", "--confirm"]);
        expect(stdout).toContain("  result: installed\n");
        expect(sessionStartCommands(claude())).toEqual([moved]);
    });

    it("fails with SETUP_ERROR when the SDK refuses the executable", async () => {
        use(join(root, "dist", "bin", "other.js"));
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: SETUP_ERROR");
        expect(stdout).toContain("is not a stackit-axi executable that hooks can point to");
        expect(existsSync(join(project, ".claude"))).toBe(false);
    });

    it.each([
        ["invalid JSON", "{ not json", "invalid JSON"],
        ["null", "null", "not a JSON object"],
        ["a primitive", "42", "not a JSON object"],
        ["an array", "[]", "not a JSON object"],
    ])("stops before any write when .claude/settings.json holds %s", async (_label, content, why) => {
        write(claude(), content);
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: SETUP_ERROR");
        expect(stdout).toContain(`${claude()} is not a JSON object (${why}); nothing was written`);
        expect(readFileSync(claude(), "utf-8")).toBe(content);
        expect(existsSync(codex())).toBe(false);
        expect(existsSync(opencode())).toBe(false);
        expect(existsSync(home)).toBe(false);
        const preview = await run(["setup", "hooks"]);
        expect(preview.stdout).toContain(`${claude()},${why} (install will fail)`);
    });

    it("names the failing file and lists every file's state when the SDK fails after writing", async () => {
        write(join(project, ".opencode"), "a file, not a directory");
        chmodSync(join(project, ".opencode"), 0o755);
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: SETUP_ERROR");
        const message = stdout.split("\n").find((line) => line.startsWith("error:")) ?? "";
        expect(message).toContain(`(${opencode()})`);
        expect(message).not.toContain(claude());
        expect(stdout).toContain(`State after the call: ${claude()}: installed`);
        expect(stdout).toContain(`State after the call: ${codex()}: installed`);
        expect(stdout).toContain(`State after the call: ${opencode()}: not installed`);
        expect(stdout).toContain(`State after the call: ${toml()}: hooks feature on`);
    });

    it.skipIf(process.getuid?.() === 0)("stops before any write when a target is not writable", async () => {
        write(claude(), "{}");
        chmodSync(claude(), 0o444);
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`cannot write ${claude()}: permission denied; nothing was written`);
        expect(existsSync(codex())).toBe(false);
        chmodSync(project, 0o555);
        chmodSync(claude(), 0o644);
        rmSync(claude());
        const again = await run(["setup", "hooks", "--confirm"]);
        chmodSync(project, 0o755);
        expect(again.stdout).toContain("permission denied; nothing was written");
        expect(existsSync(join(project, ".codex"))).toBe(false);
    });

    it("stops before any write when config.toml cannot be read, and shows it in the preview", async () => {
        mkdirSync(toml(), { recursive: true });
        const preview = await run(["setup", "hooks"]);
        expect(preview.stdout).toContain(`${toml()},unreadable (it is a directory)`);
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`cannot read ${toml()}: it is a directory; nothing was written`);
        expect(existsSync(claude())).toBe(false);
    });

    it("refuses an npx copy before writing anything", async () => {
        use(join(root, ".npm", "_npx", "abc", "node_modules", "stackit-axi", "dist", "bin", "stackit-axi.js"));
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: SETUP_ERROR");
        expect(stdout).toContain("setup hooks needs an installed stackit-axi (npx copies are temporary)");
        expect(stdout).toContain("Run `npm install -g stackit-axi`, then `stackit-axi setup hooks`");
        expect(existsSync(join(project, ".claude"))).toBe(false);
        expect(existsSync(home)).toBe(false);
        const preview = await run(["setup", "hooks"]);
        expect(preview.stdout).toContain("warning");
        expect(preview.stdout).toContain("npx copies are temporary");
    });

    it("refuses by the SDK policy even when the hooks are already installed", async () => {
        await run(["setup", "hooks", "--confirm"]);
        const before = readFileSync(claude(), "utf-8");
        use(join(root, "dist", "bin", "other.js"));
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: SETUP_ERROR");
        expect(readFileSync(claude(), "utf-8")).toBe(before);
        const preview = await run(["setup", "hooks"]);
        expect(preview.stdout).toContain("  warnings[2]: ");
        expect(preview.stdout).toContain("is not a stackit-axi executable");
    });

    it("stops with SETUP_ERROR when a target exists but cannot be read, before writing", async () => {
        mkdirSync(claude(), { recursive: true });
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: SETUP_ERROR");
        expect(stdout).toContain(`cannot read ${claude()}: it is a directory`);
        expect(existsSync(codex())).toBe(false);
        expect(existsSync(home)).toBe(false);
        const preview = await run(["setup", "hooks"]);
        expect(preview.stdout).toContain(`${claude()},unreadable (it is a directory)`);
    });

    it("leaves an unmanaged OpenCode plugin alone", async () => {
        write(opencode(), "export default {};\n");
        const preview = await run(["setup", "hooks"]);
        expect(preview.stdout).toContain(`${opencode()},unmanaged file (skipped)`);
        expect(preview.stdout).toContain("every Claude Code and Codex session started in");
        expect(preview.stdout).not.toContain("OpenCode session");
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(`${opencode()},skipped (unmanaged file)`);
        expect(stdout).toContain("  result: installed\n");
        expect(stdout).toContain(`stackit-axi does not touch ${opencode()}: it has no stackit-axi marker`);
        expect(readFileSync(opencode(), "utf-8")).toBe("export default {};\n");
        expect(sessionStartCommands(claude())).toEqual([exec]);
        const again = await run(["setup", "hooks", "--confirm"]);
        expect(again.stdout).toContain("  result: already installed (no-op)\n");
        const removed = await run(["setup", "hooks", "--remove", "--confirm"]);
        expect(removed.exitCode).toBe(0);
        expect(removed.stdout).toContain("  result: removed\n");
        expect(removed.stdout).toContain(`stackit-axi does not touch ${opencode()}`);
        expect(readFileSync(opencode(), "utf-8")).toBe("export default {};\n");
    });

    it("shows an invalid JSON target in the preview", async () => {
        write(codex(), "nope");
        const { stdout } = await run(["setup", "hooks"]);
        expect(stdout).toContain(`${codex()},invalid JSON (install will fail)`);
        const removal = await run(["setup", "hooks", "--remove"]);
        expect(removal.stdout).toContain(`${codex()},invalid JSON (remove will fail)`);
    });

    it("warns when Codex reads its config from CODEX_HOME", async () => {
        vi.stubEnv("CODEX_HOME", "/somewhere/codex");
        const warning =
            "Codex reads $CODEX_HOME/config.toml (/somewhere/codex); set [features].hooks = true there yourself";
        const preview = await run(["setup", "hooks"]);
        expect(preview.stdout).toContain(warning);
        const { stdout } = await run(["setup", "hooks", "--confirm"]);
        expect(stdout).toContain(warning);
        vi.stubEnv("CODEX_HOME", join(home, ".codex"));
        expect((await run(["setup", "hooks"])).stdout).not.toContain("CODEX_HOME");
        vi.unstubAllEnvs();
        expect((await run(["setup", "hooks", "--remove"])).stdout).not.toContain("CODEX_HOME");
    });
});

describe("setup hooks command resolution", () => {
    /** A PATH directory holding a `stackit-axi` symlink to the executable, which exists for real. */
    function pathDirWithLink(dir: string): string {
        write(exec, "#!/usr/bin/env node\n");
        mkdirSync(dir, { recursive: true });
        symlinkSync(exec, join(dir, "stackit-axi"));
        return dir;
    }

    it("uses the bare name when PATH finds this executable, without the absolute-path warning", async () => {
        vi.stubEnv("PATH", pathDirWithLink(join(root, "bin")));
        const { stdout } = await run(["setup", "hooks"]);
        expect(stdout).toContain("  command: stackit-axi\n");
        expect(stdout).not.toContain("warning");
        await run(["setup", "hooks", "--confirm"]);
        expect(sessionStartCommands(claude())).toEqual(["stackit-axi"]);
        vi.unstubAllEnvs();
    });

    it.each([
        [join("project", "node_modules", ".bin")],
        [join(".npm", "_npx", "abc", "node_modules", ".bin")],
        [join(".npm", "_npx", "abc", "bin")],
    ])("ignores the PATH entry %s", async (entry) => {
        vi.stubEnv("PATH", pathDirWithLink(join(root, entry)));
        const { stdout } = await run(["setup", "hooks"]);
        expect(stdout).toContain(`  command: ${realpathSync(exec)}\n`);
        expect(stdout).toContain("absolute path on this machine");
        await run(["setup", "hooks", "--confirm"]);
        const written = realpathSync(exec);
        expect(sessionStartCommands(claude())).toEqual([written]);
        expect(sessionStartCommands(codex())).toEqual([written]);
        expect(readFileSync(opencode(), "utf-8")).toContain(`const command = ${JSON.stringify(written)};`);
        vi.unstubAllEnvs();
    });
});

describe("setup hooks --remove", () => {
    it("removes only the managed entries and leaves config.toml alone", async () => {
        write(
            claude(),
            JSON.stringify({
                hooks: { SessionStart: [{ matcher: "", hooks: [{ type: "command", command: "other-tool" }] }] },
            }),
        );
        await run(["setup", "hooks", "--confirm"]);
        const { stdout, exitCode } = await run(["setup", "hooks", "--remove", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("  action: remove\n");
        expect(stdout).toContain(`    ${claude()},not installed`);
        expect(stdout).toContain(`    ${toml()},hooks feature on`);
        expect(stdout).toContain("  result: removed\n");
        expect(sessionStartCommands(claude())).toEqual(["other-tool"]);
        expect(existsSync(opencode())).toBe(false);
        expect(readFileSync(toml(), "utf-8")).toBe("[features]\nhooks = true\n");
    });

    it("reports a no-op when nothing is installed and offers to install, not to reinstall", async () => {
        const { stdout, exitCode } = await run(["setup", "hooks", "--remove", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("  result: nothing to remove (no-op)\n");
        expect(stdout).toContain(`Run \`stackit-axi setup hooks --confirm\` to install it in ${project}`);
        expect(stdout).not.toContain("again");
    });

    it("stops before any write when a hook file is no JSON object", async () => {
        await run(["setup", "hooks", "--confirm"]);
        write(codex(), "{ broken");
        const { stdout, exitCode } = await run(["setup", "hooks", "--remove", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: SETUP_ERROR");
        expect(stdout).toContain(`${codex()} is not a JSON object (invalid JSON); nothing was written`);
        expect(sessionStartCommands(claude())).toEqual([exec]);
        expect(existsSync(opencode())).toBe(true);
    });

    it("does not need config.toml", async () => {
        await run(["setup", "hooks", "--confirm"]);
        rmSync(toml());
        mkdirSync(toml());
        const { stdout, exitCode } = await run(["setup", "hooks", "--remove", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("  result: removed\n");
        expect(stdout).toContain(`${toml()},unreadable (it is a directory)`);
    });
});

describe("setup hooks guards", () => {
    it("refuses in read-only mode and writes nothing", async () => {
        const settings = join(sandbox.dir(), "owner", "config.json");
        write(settings, JSON.stringify({ readOnly: true }));
        for (const args of [
            ["setup", "hooks"],
            ["setup", "hooks", "--confirm"],
            ["setup", "hooks", "--remove", "--confirm"],
        ]) {
            const { stdout, exitCode } = await run(args);
            expect(exitCode).toBe(1);
            expect(stdout).toContain("code: READ_ONLY");
            expect(stdout).toContain("`stackit-axi setup hooks` is refused");
        }
        expect(existsSync(join(project, ".claude"))).toBe(false);
        expect(existsSync(home)).toBe(false);
    });

    it("refuses the home directory", async () => {
        setSetupSeamsForTests({ homeDir: home, projectDir: home, execPath: exec });
        mkdirSync(home, { recursive: true });
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("code: VALIDATION_ERROR");
        expect(stdout).toContain("not in your home directory (that would hook every session)");
        expect(stdout).toContain("Run it from the repository directory: `cd <repo> && stackit-axi setup hooks`");
        expect(existsSync(join(home, ".claude"))).toBe(false);
    });

    it.each([[["setup", "other"]], [["setup", "hooks", "--force"]], [["setup", "hooks", "extra"]]])(
        "keeps the usage error of %j at exit 2 in read-only mode",
        async (args) => {
            write(join(sandbox.dir(), "owner", "config.json"), JSON.stringify({ readOnly: true }));
            const { exitCode, stdout } = await run(args);
            expect(exitCode).toBe(2);
            expect(stdout).toContain("code: VALIDATION_ERROR");
        },
    );

    it.each([
        [["setup"], "missing argument"],
        [["setup", "other"], "unknown setup subcommand 'other'"],
        [["setup", "hooks", "extra"], "unexpected argument 'extra'"],
        [["setup", "hooks", "--force"], "unknown flag --force"],
    ])("%j is a usage error", async (args, message) => {
        const { stdout, exitCode } = await run(args);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("code: VALIDATION_ERROR");
        expect(stdout).toContain(message);
        expect(existsSync(join(project, ".claude"))).toBe(false);
    });

    it("has help", async () => {
        const { stdout, exitCode } = await run(["setup", "--help"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("usage: stackit-axi setup hooks [--remove] [--confirm]");
        expect(stdout).toContain("flags[2]:");
        const top = await run(["--help"]);
        expect(top.stdout).toContain("commands[16]:");
        expect(top.stdout).toContain("`stackit-axi setup hooks` installs a SessionStart hook for this directory");
    });
});
