import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fail, fakeStackit, fixture, ok, run, useSandbox } from "./helpers.js";

const sandbox = useSandbox();

describe("auth login", () => {
    it("runs `stackit auth login` raw, forwards stderr live and waits up to 5 minutes", async () => {
        const calls = fakeStackit({
            "auth login": (call) => {
                call.options.onStderr?.(
                    "Your browser has been opened to visit:\n\nhttps://accounts.stackit.cloud/oauth?x=1\n",
                );
                return { stdout: "Successfully logged into STACKIT CLI.\n", stderr: "", exitCode: 0 };
            },
        });
        const { stdout, stderr, exitCode } = await run(["auth", "login"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            ["auth: logged in (user)", "help[1]:", "  - Run `stackit-axi` for the overview", ""].join("\n"),
        );
        expect(stderr).toContain("https://accounts.stackit.cloud/oauth?x=1");
        expect(calls).toHaveLength(1);
        expect(calls[0]?.args).toEqual(["auth", "login", "--verbosity", "info"]);
        expect(calls[0]?.options.timeoutMs).toBe(300_000);
    });

    it("reports TIMEOUT with a retry hint when the browser login is not finished", async () => {
        fakeStackit({ "auth login": { stdout: "", stderr: "", exitCode: null, timedOut: true } });
        const { stdout, exitCode } = await run(["auth", "login"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: TIMEOUT");
        expect(stdout).toContain("within 300s");
        expect(stdout).toContain("Run `stackit-axi auth login` again and finish the browser login within 5 minutes");
    });

    it("classifies a failed login as usual", async () => {
        fakeStackit({ "auth login": fail("Error: open browser: exec: no such file") });
        const { stdout, exitCode } = await run(["auth", "login"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: STACKIT_ERROR");
        expect(stdout).toContain("open browser: exec: no such file");
    });

    it("activates a service account from a readable key file", async () => {
        const key = join(sandbox.dir(), "sa-key.json");
        const pem = join(sandbox.dir(), "key.pem");
        writeFileSync(key, "{}");
        writeFileSync(pem, "pem");
        const calls = fakeStackit({ "auth activate-service-account": ok("") });
        const { stdout, exitCode } = await run([
            "auth",
            "login",
            "--service-account-key-path",
            key,
            "--private-key-path",
            pem,
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("auth: logged in (service account)");
        expect(calls[0]?.args).toEqual([
            "auth",
            "activate-service-account",
            "--service-account-key-path",
            key,
            "--private-key-path",
            pem,
            "--verbosity",
            "error",
        ]);
    });

    it("checks the key file before spawning (usage error naming the path)", async () => {
        const calls = fakeStackit({});
        const missing = await run(["auth", "login", "--service-account-key-path", "~/does-not-exist.json"]);
        expect(missing.exitCode).toBe(2);
        expect(missing.stdout).toContain(
            "cannot read --service-account-key-path '~/does-not-exist.json' - no such file",
        );

        const dir = await run(["auth", "login", "--service-account-key-path", sandbox.dir()]);
        expect(dir.exitCode).toBe(2);
        expect(dir.stdout).toContain("it is not a regular file");

        if (process.getuid?.() !== 0) {
            const locked = join(sandbox.dir(), "locked.json");
            writeFileSync(locked, "{}");
            chmodSync(locked, 0o000);
            const denied = await run(["auth", "login", "--service-account-key-path", locked]);
            expect(denied.exitCode).toBe(2);
            expect(denied.stdout).toContain("permission denied");
        }
        expect(calls).toEqual([]);
    });

    it("refuses --service-account-token with a hint to use a key file", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["auth", "login", "--service-account-token", "secret-token"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("pass a key file with --service-account-key-path instead");
        expect(stdout).not.toContain("secret-token");
        const print = await run(["auth", "login", "--only-print-access-token"]);
        expect(print.exitCode).toBe(2);
        expect(calls).toEqual([]);
    });

    it("--private-key-path alone is a usage error", async () => {
        const { stdout, exitCode } = await run(["auth", "login", "--private-key-path", "/tmp/x.pem"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("--private-key-path needs --service-account-key-path");
    });
});

describe("auth status", () => {
    it("reports logged in after a cheap project list without project or region", async () => {
        const calls = fakeStackit({ "project list": ok(fixture("projects")) });
        const { stdout, exitCode } = await run(["auth", "status"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("auth: logged in");
        expect(calls.map((c) => c.args)).toEqual([
            ["project", "list", "--limit", "1", "-o", "json", "--verbosity", "error"],
        ]);
    });

    it("reports not logged in with the login help and exit 0", async () => {
        fakeStackit({
            "project list": fail(
                "Your session has expired, press Enter to login again...Error: you are not authenticated.",
            ),
        });
        const { stdout, exitCode } = await run(["auth", "status"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "auth: not logged in",
                "help[2]:",
                "  - Run `stackit-axi auth login` (opens the browser for a user login)",
                "  - Or `stackit-axi auth login --service-account-key-path <key.json>` for a service account",
                "",
            ].join("\n"),
        );
    });

    it("shows the install help when the CLI is missing", async () => {
        fakeStackit({ "project list": { stdout: "", stderr: "", exitCode: null, errorCode: "ENOENT" } });
        const { stdout, exitCode } = await run(["auth", "status"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("auth: unknown (the stackit CLI is not installed or not on PATH)");
        expect(stdout).toContain("Or set STACKIT_AXI_CLI to the stackit binary");
    });
});

describe("auth logout", () => {
    it("runs `stackit auth logout`", async () => {
        const calls = fakeStackit({ "auth logout": ok("Successfully logged out of the STACKIT CLI.\n") });
        const { stdout, exitCode } = await run(["auth", "logout"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("auth: logged out");
        expect(calls[0]?.args).toEqual(["auth", "logout", "--verbosity", "error"]);
    });

    it("unknown auth subcommands are usage errors and never reach stackit", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["auth", "get-access-token"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("unknown auth subcommand 'get-access-token'");
        expect(calls).toEqual([]);
    });
});

describe("auth status for other probe results", () => {
    it.each([
        ["FORBIDDEN", "Error: list projects: request failed (403): Forbidden"],
        ["NOT_FOUND", "Error: list projects: request failed (404): not found"],
    ])("%s means logged in, but projects cannot be listed", async (_code, stderr) => {
        fakeStackit({ "project list": fail(stderr) });
        const { stdout, exitCode } = await run(["auth", "status"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("auth: logged in");
        expect(stdout).toContain("note: cannot list projects with this login");
    });

    it("TIMEOUT means unknown, with its help, exit 0", async () => {
        fakeStackit({ "project list": { stdout: "", stderr: "", exitCode: null, timedOut: true } });
        const { stdout, exitCode } = await run(["auth", "status"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(
            'auth: "unknown (TIMEOUT: the stackit CLI did not finish `stackit project list` within 15s)"',
        );
        expect(stdout).toContain("Check the network connection, then retry");
        expect(stdout).not.toContain("auth status");
    });

    it("any other error means unknown, exit 0", async () => {
        fakeStackit({
            "project list": fail("Error: dial tcp: lookup resource-manager.api.stackit.cloud: no such host"),
        });
        const { stdout, exitCode } = await run(["auth", "status"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain('auth: "unknown (STACKIT_ERROR: dial tcp:');
        expect(stdout).toContain("Run `stackit project list` directly to see the stackit CLI's full error");
        expect(stdout).not.toContain("auth status");
    });
});

describe("auth login reports the real error after the banner", () => {
    it("uses the last Error: line", async () => {
        fakeStackit({
            "auth login": fail(
                "Your browser has been opened to visit:\n\nhttps://accounts.stackit.cloud/x\n\nError: exchange authorization code: denied\n",
            ),
        });
        const { stdout, exitCode } = await run(["auth", "login"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "exchange authorization code: denied"');
    });

    it("INTERACTIVE_PROMPT when the login wanted input", async () => {
        fakeStackit({ "auth login": fail("Error: read user response: EOF") });
        const { stdout } = await run(["auth", "login"]);
        expect(stdout).toContain("code: INTERACTIVE_PROMPT");
    });
});
