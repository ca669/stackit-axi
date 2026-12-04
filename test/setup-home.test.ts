import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const homes = vi.hoisted(() => ({ homedir: "", passwd: "" }));

vi.mock("node:os", async (importOriginal) => {
    const os = await importOriginal<typeof import("node:os")>();
    return { ...os, homedir: () => homes.homedir, userInfo: () => ({ homedir: homes.passwd }) };
});

const { setSetupSeamsForTests } = await import("../src/commands/setup.js");
const { run, useSandbox } = await import("./helpers.js");

useSandbox();

let root = "";

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "stackit-axi-setup-home-")));
    homes.homedir = join(root, "os-home");
    homes.passwd = join(root, "passwd-home");
    mkdirSync(homes.homedir, { recursive: true });
    mkdirSync(homes.passwd, { recursive: true });
});

afterEach(() => {
    setSetupSeamsForTests(undefined);
    rmSync(root, { recursive: true, force: true });
});

describe("setup hooks home guard (production branch)", () => {
    const exec = (): string => join(root, "node_modules", "stackit-axi", "dist", "bin", "stackit-axi.js");

    it.each([
        ["os.homedir()", (): string => homes.homedir],
        ["the passwd home", (): string => homes.passwd],
        ["os.homedir() in another case", (): string => homes.homedir.toUpperCase()],
    ])("refuses %s as the project directory", async (_label, dir) => {
        if (dir() === homes.homedir.toUpperCase() && process.platform !== "darwin" && process.platform !== "win32")
            return;
        setSetupSeamsForTests({ projectDir: dir(), execPath: exec() });
        const { stdout, exitCode } = await run(["setup", "hooks", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("not in your home directory (that would hook every session)");
    });

    it("accepts a repository directory below the home directory", async () => {
        const repo = join(homes.homedir, "repo");
        mkdirSync(repo);
        setSetupSeamsForTests({ projectDir: repo, execPath: exec() });
        const { stdout, exitCode } = await run(["setup", "hooks"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(`${join(homes.homedir, ".codex", "config.toml")},hooks feature off`);
    });
});
