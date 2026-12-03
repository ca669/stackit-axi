import { describe, expect, it } from "vitest";
import { formatError } from "../src/cli.js";
import { EMPTY_CONFIG, fail, fakeStackit, ok, PROJECT, resourceCalls, run, useSandbox } from "./helpers.js";

useSandbox();

const LOGIN_HELP = [
    "help[2]:",
    "  - Run `stackit-axi auth login` (opens the browser for a user login)",
    "  - Or `stackit-axi auth login --service-account-key-path <key.json>` for a service account",
];

describe("error classification", () => {
    it("CLI_NOT_FOUND when spawning fails with ENOENT", async () => {
        fakeStackit({
            "config list": { stdout: "", stderr: "", exitCode: null, errorCode: "ENOENT" },
            "server list": { stdout: "", stderr: "", exitCode: null, errorCode: "ENOENT" },
        });
        const { stdout, exitCode } = await run(["server", "list", "--project", PROJECT]);
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            [
                "error: the stackit CLI is not installed or not on PATH",
                "code: CLI_NOT_FOUND",
                "help[2]:",
                '  - "Install it: brew install stackit (https://github.com/stackitcloud/stackit-cli)"',
                "  - Or set STACKIT_AXI_CLI to the stackit binary",
                "",
            ].join("\n"),
        );
    });

    it("AUTH_REQUIRED for the expired-session text the CLI prints with stdin closed", async () => {
        fakeStackit({
            "server list": fail(
                "Your session has expired, press Enter to login again...Error: you are not authenticated.\n\nYou can authenticate as a user by running:\n  $ stackit auth login\n",
            ),
        });
        const { stdout, exitCode } = await run(["server", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            ["error: not logged in to StackIT (or the session expired)", "code: AUTH_REQUIRED", ...LOGIN_HELP, ""].join(
                "\n",
            ),
        );
    });

    it("AUTH_REQUIRED for plain 'not authenticated' with ANSI colors", async () => {
        fakeStackit({ "volume list": fail("\u001b[31mError:\u001b[0m you are not authenticated.") });
        const { stdout } = await run(["volume", "list"]);
        expect(stdout).toContain("code: AUTH_REQUIRED");
    });

    it("NO_PROJECT before any resource call when no project resolves", async () => {
        const calls = fakeStackit({ "config list": EMPTY_CONFIG });
        const { stdout, exitCode } = await run(["server", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            [
                "error: no project selected",
                "code: NO_PROJECT",
                "help[3]:",
                "  - Run `stackit-axi project list` to find the project ID",
                "  - Run `stackit-axi context set --project <project-id>`",
                "  - Or pass --project <project-id>",
                "",
            ].join("\n"),
        );
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("NO_PROJECT when the CLI says the project ID is not set", async () => {
        fakeStackit({ "server list": fail("Error: project ID is not currently set") });
        const { stdout } = await run(["server", "list"]);
        expect(stdout).toContain("code: NO_PROJECT");
    });

    it("FORBIDDEN for a 403 with the API message", async () => {
        fakeStackit({
            "dns zone list": fail("Error: get DNS zones: request failed (403): Forbidden: user has no access\n"),
        });
        const { stdout, exitCode } = await run(["dns", "zone", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(
            `error: "missing permission on project ${PROJECT} (403): Forbidden: user has no access"`,
        );
        expect(stdout).toContain("code: FORBIDDEN");
        expect(stdout).toContain(
            `Ask a project owner for a role on project ${PROJECT} that can read this service (e.g. reader)`,
        );
        expect(stdout).toContain("Run `stackit-axi context` to check which project is in use");
    });

    it("SERVICE_NOT_ENABLED names the service and the project", async () => {
        fakeStackit({
            "ske cluster list": fail("Error: SKE isn't enabled for this project, please run 'stackit ske enable'"),
        });
        const { stdout, exitCode } = await run(["ske", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`error: SKE is not enabled for project ${PROJECT}`);
        expect(stdout).toContain("code: SERVICE_NOT_ENABLED");
        expect(stdout).toContain("help[1]:\n  - Enable SKE for the project in the StackIT portal\n");
    });

    it("TIMEOUT when the child was killed after the timeout", async () => {
        fakeStackit({ "network list": { stdout: "", stderr: "", exitCode: null, timedOut: true } });
        const { stdout, exitCode } = await run(["network", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("the stackit CLI did not finish `stackit network list` within 60s");
        expect(stdout).toContain("code: TIMEOUT");
    });

    it("STACKIT_ERROR for unparseable stdout with exit 0", async () => {
        fakeStackit({ "server list": ok("Name   Status\nweb-1  ACTIVE\n") });
        const { stdout, exitCode } = await run(["server", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("error: unexpected output from the stackit CLI");
        expect(stdout).toContain("code: STACKIT_ERROR");
    });

    it("STACKIT_ERROR with the first meaningful line, capped at 300 chars, no stack trace", async () => {
        fakeStackit({ "server list": fail(`\n\nError: ${"boom ".repeat(100)}\n    at goroutine 1 [running]:\n`) });
        const { stdout } = await run(["server", "list"]);
        expect(stdout).toContain("code: STACKIT_ERROR");
        expect(stdout).not.toContain("goroutine");
        const message = stdout.split("\n")[0] ?? "";
        expect(message.length).toBeLessThanOrEqual(300 + "error: ".length + 2);
    });
});

describe("usage errors (exit 2)", () => {
    it("unknown flag lists the valid flags inline and spawns nothing", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["server", "list", "--sort", "name"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("error: unknown flag --sort for `stackit-axi server list`");
        expect(stdout).toContain(
            "valid flags for `stackit-axi server list`: --project, --region, --limit, --full, --fields (--help and --json always allowed)",
        );
        expect(calls).toEqual([]);
    });

    it("renamed flags get a targeted hint", async () => {
        fakeStackit({});
        const { stdout, exitCode } = await run(["server", "list", "--project-id", PROJECT]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("--project-id is not supported here; use --project instead");
    });

    it("unknown command exits 2 with the command list", async () => {
        const { stdout, exitCode } = await run(["servers"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("error: unknown command 'servers'");
        expect(stdout).toContain("code: VALIDATION_ERROR");
        expect(stdout).toContain("commands: project, server, volume");
    });

    it("unknown subcommand exits 2", async () => {
        const { stdout, exitCode } = await run(["server", "resize", "web-1"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("unknown server subcommand 'resize'");
    });

    it("dns without zone/record is a usage error", async () => {
        const { stdout, exitCode } = await run(["dns", "list"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("subcommands: zone list, zone show <zone>, record list <zone>");
    });

    it("validates --project as a UUID and --region before any call", async () => {
        const calls = fakeStackit({});
        const project = await run(["server", "list", "--project", "my-project"]);
        expect(project.exitCode).toBe(2);
        expect(project.stdout).toContain("invalid --project 'my-project' - expected a project ID (UUID)");
        const region = await run(["server", "list", "--region", "europe"]);
        expect(region.exitCode).toBe(2);
        expect(region.stdout).toContain("invalid --region 'europe'");
        const limit = await run(["server", "list", "--limit", "0"]);
        expect(limit.exitCode).toBe(2);
        expect(limit.stdout).toContain("--limit must be between 1 and 1000");
        expect(calls).toEqual([]);
    });

    it("--help always passes, also after a subcommand and with -h", async () => {
        for (const argv of [
            ["server", "--help"],
            ["server", "list", "--help"],
            ["server", "list", "-h"],
        ]) {
            const { stdout, exitCode } = await run(argv);
            expect(exitCode).toBe(0);
            expect(stdout).toContain("usage: stackit-axi server <subcommand>");
        }
    });
});

describe("top-level help and internal errors", () => {
    it("a lone -h prints the top-level help", async () => {
        const { stdout, exitCode } = await run(["-h"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("usage: stackit-axi [command] [args] [flags]");
    });

    it("a non-AxiError becomes UNKNOWN with an internal-error message and no stack", () => {
        const { output, exitCode } = formatError(new TypeError("x is not a function"));
        expect(exitCode).toBe(1);
        expect(output).toBe(
            [
                'error: "internal error: x is not a function"',
                "code: UNKNOWN",
                "help[1]:",
                "  - Re-run with the same arguments; if it persists, report it",
                "",
            ].join("\n"),
        );
        expect(output).not.toContain("    at ");
    });
});
