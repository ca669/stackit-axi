import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EMPTY_CONFIG, fakeStackit, ok, OTHER_PROJECT, PROJECT, resourceCalls, run, useSandbox } from "./helpers.js";

const sandbox = useSandbox();
const contextFile = (): string => join(sandbox.dir(), "config", "context.json");

describe("context", () => {
    it("shows the stackit CLI fallback with sources and the missing context file", async () => {
        fakeStackit({});
        const { stdout, exitCode } = await run(["context"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(`project: ${PROJECT}`);
        expect(stdout).toContain("project_name: Analytics");
        expect(stdout).toContain("project_source: stackit-cli");
        expect(stdout).toContain("region_source: stackit-cli");
        expect(stdout).toContain("(not created)");
    });

    it("shows `not set` and the default region when nothing is configured", async () => {
        fakeStackit({ "config list": EMPTY_CONFIG });
        const { stdout } = await run(["context"]);
        expect(stdout).toContain("project: not set");
        expect(stdout).toContain("project_source: not set");
        expect(stdout).toContain("region: eu01");
        expect(stdout).toContain("region_source: default");
        expect(stdout).toContain("Run `stackit-axi context set --project <project-id>`");
    });

    it("set writes the file (0600 in a 0700 dir), wins over the stackit CLI config and is idempotent", async () => {
        const calls = fakeStackit({});
        const first = await run(["context", "set", "--project", OTHER_PROJECT, "--region", "eu02"]);
        expect(first.exitCode).toBe(0);
        expect(first.stdout).toContain("result: saved");
        expect(first.stdout).toContain(`project: ${OTHER_PROJECT}`);
        expect(first.stdout).toContain("project_source: stackit-axi");
        expect(first.stdout).toContain("region: eu02");
        expect(first.stdout).toContain("Run `stackit-axi` for the overview");
        expect(JSON.parse(readFileSync(contextFile(), "utf-8"))).toEqual({ projectId: OTHER_PROJECT, region: "eu02" });
        expect(statSync(contextFile()).mode & 0o777).toBe(0o600);
        expect(statSync(join(sandbox.dir(), "config")).mode & 0o777).toBe(0o700);
        // Both values are stored: the stackit CLI config is not needed.
        expect(calls).toEqual([]);

        const again = await run(["context", "set", "--project", OTHER_PROJECT]);
        expect(again.stdout).toContain("result: unchanged (no-op)");
    });

    it("the stored context is used by commands, and --project still wins", async () => {
        const calls = fakeStackit({ "server list": ok("") });
        await run(["context", "set", "--project", OTHER_PROJECT]);
        await run(["server", "list"]);
        expect(resourceCalls(calls)[0]?.args).toContain(OTHER_PROJECT);
        await run(["server", "list", "--project", PROJECT]);
        expect(resourceCalls(calls)[1]?.args).toContain(PROJECT);
    });

    it("set needs at least one flag and validates the values", async () => {
        const none = await run(["context", "set"]);
        expect(none.exitCode).toBe(2);
        expect(none.stdout).toContain("pass --project, --region or both");
        const bad = await run(["context", "set", "--project", "nope"]);
        expect(bad.exitCode).toBe(2);
    });

    it("clear removes the file and is a no-op when there is none", async () => {
        fakeStackit({});
        await run(["context", "set", "--project", OTHER_PROJECT, "--region", "eu01"]);
        const cleared = await run(["context", "clear"]);
        expect(cleared.stdout).toContain("result: cleared");
        const again = await run(["context", "clear"]);
        expect(again.exitCode).toBe(0);
        expect(again.stdout).toContain("result: no context file (no-op)");
    });

    it("a corrupt context file reads as empty", async () => {
        mkdirSync(join(sandbox.dir(), "config"), { recursive: true });
        writeFileSync(contextFile(), "{not json");
        fakeStackit({});
        const { stdout, exitCode } = await run(["context"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("project_source: stackit-cli");
    });

    it("reads the stackit CLI config at most once per process", async () => {
        const calls = fakeStackit({ "server list": ok(""), "volume list": ok("") });
        await run(["server", "list"]);
        await run(["volume", "list"]);
        expect(calls.filter((c) => c.command === "config list")).toHaveLength(1);
        expect(calls.find((c) => c.command === "config list")?.args).toEqual([
            "config",
            "list",
            "-o",
            "json",
            "--verbosity",
            "error",
        ]);
    });
});

const MISSING_CLI = { stdout: "", stderr: "", exitCode: null, errorCode: "ENOENT" };

describe("missing stackit CLI without a project", () => {
    it("server list reports CLI_NOT_FOUND, not NO_PROJECT", async () => {
        const calls = fakeStackit({ "config list": MISSING_CLI });
        const { stdout, exitCode } = await run(["server", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: CLI_NOT_FOUND");
        expect(stdout).not.toContain("NO_PROJECT");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("context shows `stackit: stackit CLI not found` with the install help, exit 0", async () => {
        fakeStackit({ "config list": MISSING_CLI });
        const { stdout, exitCode } = await run(["context"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("stackit: stackit CLI not found");
        expect(stdout).not.toContain("project: not set");
        expect(stdout).toContain("Or set STACKIT_AXI_CLI to the stackit binary");
    });

    it("a timed-out config read is reported as TIMEOUT, not NO_PROJECT", async () => {
        fakeStackit({ "config list": { stdout: "", stderr: "", exitCode: null, timedOut: true } });
        const { stdout } = await run(["server", "list"]);
        expect(stdout).toContain("code: TIMEOUT");
    });

    it("with --project the missing CLI shows up on the resource call", async () => {
        fakeStackit({ "config list": MISSING_CLI, "server list": MISSING_CLI });
        const { stdout } = await run(["server", "list", "--project", PROJECT]);
        expect(stdout).toContain("code: CLI_NOT_FOUND");
    });
});

describe("region sources reach the stackit argv", () => {
    it("region from the context file", async () => {
        const calls = fakeStackit({ "server list": ok("") });
        await run(["context", "set", "--region", "eu02"]);
        await run(["server", "list"]);
        expect(resourceCalls(calls)[0]?.args.slice(-2)).toEqual(["--region", "eu02"]);
    });

    it("region from the stackit CLI config", async () => {
        const calls = fakeStackit({
            "config list": ok(JSON.stringify({ project_id: PROJECT, project_name: "", region: "eu03" })),
            "server list": ok(""),
        });
        const { stdout } = await run(["server", "list"]);
        expect(stdout).toContain(`0 servers in project ${PROJECT} (eu03)`);
        expect(resourceCalls(calls)[0]?.args.slice(-4)).toEqual(["-p", PROJECT, "--region", "eu03"]);
    });
});

describe("context file errors", () => {
    it.skipIf(process.getuid?.() === 0)("a write failure is CONFIG_ERROR with the path and reason", async () => {
        const dir = join(sandbox.dir(), "config");
        mkdirSync(dir, { recursive: true, mode: 0o500 });
        chmodSync(dir, 0o500);
        try {
            const { stdout, exitCode } = await run(["context", "set", "--project", OTHER_PROJECT]);
            expect(exitCode).toBe(1);
            expect(stdout).toContain(`cannot write ${join(dir, "context.json")}: permission denied`);
            expect(stdout).toContain("code: CONFIG_ERROR");
            expect(stdout).toContain("set STACKIT_AXI_CONFIG_DIR to a writable directory");
        } finally {
            chmodSync(dir, 0o700);
        }
    });

    it.skipIf(process.getuid?.() === 0)("a remove failure is CONFIG_ERROR", async () => {
        fakeStackit({});
        await run(["context", "set", "--project", OTHER_PROJECT]);
        const dir = join(sandbox.dir(), "config");
        chmodSync(dir, 0o500);
        try {
            const { stdout, exitCode } = await run(["context", "clear"]);
            expect(exitCode).toBe(1);
            expect(stdout).toContain("code: CONFIG_ERROR");
            expect(stdout).toContain(`cannot remove ${join(dir, "context.json")}: permission denied`);
        } finally {
            chmodSync(dir, 0o700);
        }
    });
});

describe("second review round", () => {
    it("a stackit binary that cannot be started (EACCES) is CLI_NOT_FOUND, also without a project", async () => {
        const eacces = { stdout: "", stderr: "", exitCode: null, errorCode: "EACCES" };
        fakeStackit({ "config list": eacces });
        const { stdout, exitCode } = await run(["server", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("error: the stackit CLI could not be started (EACCES)");
        expect(stdout).toContain("code: CLI_NOT_FOUND");
        expect(stdout).toContain("Or set STACKIT_AXI_CLI to the stackit binary");
    });

    it("context shows a timed-out config read as the stackit state, not `project: not set`", async () => {
        fakeStackit({ "config list": { stdout: "", stderr: "", exitCode: null, timedOut: true } });
        const { stdout, exitCode } = await run(["context"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(
            'stackit: "unavailable (TIMEOUT: the stackit CLI did not finish `stackit config list` within 15s)"',
        );
        expect(stdout).not.toContain("project: not set");
        expect(stdout).toContain("context_file:");
    });
});
