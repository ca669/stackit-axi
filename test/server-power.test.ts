import { describe, expect, it } from "vitest";
import {
    DONE,
    fail,
    fakeStackit,
    fixture,
    ok,
    OTHER_PROJECT,
    PROJECT,
    resourceCalls,
    run,
    serverWith,
    TAIL,
    useSandbox,
    writeCalls,
} from "./helpers.js";

useSandbox();

const WEB_1 = "aaaaaaaa-0000-4000-8000-000000000001";

const RUNNING = serverWith({});
const INACTIVE = serverWith({ status: "INACTIVE", powerStatus: "STOPPED" });
const LEGACY_STOPPED = serverWith({ status: "STOPPED", powerStatus: "STOPPED" });
const DEALLOCATED = serverWith({ status: "DEALLOCATED", powerStatus: "STOPPED" });

describe("server stop", () => {
    it("previews by name with only list/describe calls and a rerun line with the ID", async () => {
        const calls = fakeStackit({ "server list": ok(fixture("servers")), "server describe": RUNNING });
        const { stdout, exitCode } = await run(["server", "stop", "web-1"]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["server list", "server describe"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  server: web-1",
                `  id: ${WEB_1}`,
                "  status: ACTIVE (power RUNNING)",
                "  action: stop",
                '  effect: "stops the server; volumes, IPs and the machine stay allocated (deallocate releases the machine)"',
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi server stop ${WEB_1} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("keeps the other flags in the rerun line and drops --confirm", async () => {
        fakeStackit({ "server describe": RUNNING });
        const { stdout } = await run(["server", "stop", WEB_1, "--project", OTHER_PROJECT, "--wait", "30"]);
        expect(stdout).toContain(
            `Run \`stackit-axi server stop ${WEB_1} --project ${OTHER_PROJECT} --wait 30 --region eu01 --confirm\` to execute`,
        );
    });

    it("--confirm runs the exact argv and waits", async () => {
        const calls = fakeStackit({ "server describe": RUNNING, "server stop": DONE });
        const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([["server", "stop", WEB_1, "--assume-yes", "--async=false", ...TAIL]]);
        expect(resourceCalls(calls).find((c) => c.command === "server stop")?.options.timeoutMs).toBe(630_000);
        expect(stdout).toBe(
            [
                "server: web-1",
                `id: ${WEB_1}`,
                "result: stop done",
                "help[1]:",
                `  - Run \`stackit-axi server show ${WEB_1}\``,
                "",
            ].join("\n"),
        );
    });

    it("--no-wait passes --async and keeps the default process timeout", async () => {
        const calls = fakeStackit({ "server describe": RUNNING, "server stop": DONE });
        const { stdout } = await run(["server", "stop", WEB_1, "--confirm", "--no-wait"]);
        expect(writeCalls(calls)).toEqual([["server", "stop", WEB_1, "--assume-yes", "--async", ...TAIL]]);
        expect(resourceCalls(calls).find((c) => c.command === "server stop")?.options.timeoutMs).toBe(60_000);
        expect(stdout).toContain("result: stop requested (not waited)");
    });

    it("--wait 30 sets the process timeout to 30 s plus 30 s for the CLI's own calls", async () => {
        const calls = fakeStackit({ "server describe": RUNNING, "server stop": DONE });
        await run(["server", "stop", WEB_1, "--confirm", "--wait", "30"]);
        expect(resourceCalls(calls).find((c) => c.command === "server stop")?.options.timeoutMs).toBe(60_000);
    });

    it("--wait above 1200 is a usage error before any call", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--confirm", "--wait", "1201"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(`error: "--wait must be between 1 and 1200, got 1201"`);
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("--wait and --no-wait together are a usage error before any call", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--confirm", "--wait", "30", "--no-wait"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain('error: "--wait and --no-wait cannot be combined"');
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("a timed-out run is TIMEOUT with the show help", async () => {
        fakeStackit({
            "server describe": RUNNING,
            "server stop": { stdout: "", stderr: "", exitCode: null, timedOut: true },
        });
        const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--confirm", "--wait", "30"]);
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            [
                "error: the stackit CLI did not finish `stackit server stop` within 30s",
                "code: TIMEOUT",
                "help[2]:",
                "  - StackIT may still be working on it",
                `  - Run \`stackit-axi server show ${WEB_1}\` to check the state`,
                "",
            ].join("\n"),
        );
    });

    it.each([
        ["INACTIVE", INACTIVE],
        ["STOPPED", LEGACY_STOPPED],
        ["DEALLOCATED", DEALLOCATED],
    ])("is a no-op on a %s server, with the show help", async (status, describeResult) => {
        const calls = fakeStackit({ "server describe": describeResult });
        const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "server: web-1",
                `status: ${status} (power STOPPED)`,
                `result: already ${status} (no-op)`,
                "help[1]:",
                `  - Run \`stackit-axi server show ${WEB_1}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each(["REBOOTING", "STOPPING", "BACKING-UP", "RESIZING"])(
        "refuses a server in the transitional state %s with the retry text",
        async (status) => {
            const calls = fakeStackit({ "server describe": serverWith({ status }) });
            const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--confirm"]);
            expect(exitCode).toBe(2);
            expect(stdout).toContain(`error: web-1 is ${status}; retry once the current action finished`);
            expect(writeCalls(calls)).toEqual([]);
        },
    );

    it.each(["ERROR", "RESCUE", "PAUSED", "DELETED"])(
        "refuses a server in the state %s as not possible, with the show help",
        async (status) => {
            const calls = fakeStackit({ "server describe": serverWith({ status }) });
            const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--project", OTHER_PROJECT, "--confirm"]);
            expect(exitCode).toBe(2);
            expect(stdout).toBe(
                [
                    `error: web-1 is ${status}; stop is not possible in this state`,
                    "code: VALIDATION_ERROR",
                    "help[1]:",
                    `  - Run \`stackit-axi server show ${WEB_1} --project ${OTHER_PROJECT}\``,
                    "",
                ].join("\n"),
            );
            expect(writeCalls(calls)).toEqual([]);
        },
    );

    it("409 is CONFLICT with the show help", async () => {
        fakeStackit({
            "server describe": RUNNING,
            "server stop": fail(
                'Error: server stop: 409 Conflict, status code 409, Body: {"code":409,"msg":"server is locked"}',
            ),
        });
        const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            [
                'error: "conflict (409): server is locked"',
                "code: CONFLICT",
                "help[1]:",
                `  - Run \`stackit-axi server show ${WEB_1}\` to see the current state`,
                "",
            ].join("\n"),
        );
    });

    it("400 is a usage error (exit 2) with the API message", async () => {
        fakeStackit({
            "server describe": RUNNING,
            "server stop": fail(
                'Error: server stop: 400 Bad Request, status code 400, Body: {"code":400,"msg":"invalid machine type"}',
            ),
        });
        const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain('error: "StackIT rejected the request (400): invalid machine type"');
        expect(stdout).toContain("code: VALIDATION_ERROR");
    });

    it("an ambiguous name is a usage error without a write call", async () => {
        const calls = fakeStackit({ "server list": ok(fixture("servers-duplicate")) });
        const { stdout, exitCode } = await run(["server", "stop", "web", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("2 servers match 'web' - use an ID");
        expect(writeCalls(calls)).toEqual([]);
    });
});

describe("managed servers", () => {
    it.each([
        ["a shoot-- name", { name: "shoot--abc--pool-1" }, "shoot--abc--pool-1"],
        ["the stackit.cloud/managed-by label", { labels: { "stackit.cloud/managed-by": "ske" } }, "web-1"],
    ])("refuses %s with MANAGED_RESOURCE and no write call", async (_what, overrides, name) => {
        for (const action of ["start", "stop", "reboot", "deallocate"]) {
            const calls = fakeStackit({ "server describe": serverWith({ status: "INACTIVE", ...overrides }) });
            const confirm = action === "start" ? [] : ["--confirm"];
            const { stdout, exitCode } = await run(["server", action, WEB_1, ...confirm]);
            expect(exitCode).toBe(1);
            expect(stdout).toBe(
                [
                    `error: server '${name}' (${WEB_1}) is managed by StackIT (an SKE cluster or a load balancer); stackit-axi does not change it`,
                    "code: MANAGED_RESOURCE",
                    "help[1]:",
                    "  - Change it through the SKE cluster or the Kubernetes object that owns it",
                    "",
                ].join("\n"),
            );
            expect(writeCalls(calls)).toEqual([]);
        }
    });
});

describe("server start", () => {
    it("runs without --confirm and without --assume-yes", async () => {
        const calls = fakeStackit({ "server describe": INACTIVE, "server start": DONE });
        const { stdout, exitCode } = await run(["server", "start", WEB_1]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([["server", "start", WEB_1, "--async=false", ...TAIL]]);
        expect(stdout).toBe(
            [
                "server: web-1",
                `id: ${WEB_1}`,
                "result: start done",
                "help[1]:",
                `  - Run \`stackit-axi server show ${WEB_1}\``,
                "",
            ].join("\n"),
        );
    });

    it("notes that a deallocated server got its compute back", async () => {
        fakeStackit({ "server describe": DEALLOCATED, "server start": DONE });
        const { stdout } = await run(["server", "start", WEB_1]);
        expect(stdout).toContain("result: start done\nnote: compute was allocated again");
    });

    it("adds no compute note with --no-wait", async () => {
        fakeStackit({ "server describe": DEALLOCATED, "server start": DONE });
        const { stdout } = await run(["server", "start", WEB_1, "--no-wait"]);
        expect(stdout).toContain("result: start requested (not waited)");
        expect(stdout).not.toContain("compute was allocated again");
    });

    it("runs on an ACTIVE server whose power is not RUNNING", async () => {
        const calls = fakeStackit({ "server describe": serverWith({ powerStatus: "STOPPED" }), "server start": DONE });
        await run(["server", "start", WEB_1]);
        expect(writeCalls(calls)).toHaveLength(1);
    });

    it("runs from the legacy STOPPED status too", async () => {
        const calls = fakeStackit({ "server describe": LEGACY_STOPPED, "server start": DONE });
        await run(["server", "start", WEB_1]);
        expect(writeCalls(calls)).toEqual([["server", "start", WEB_1, "--async=false", ...TAIL]]);
    });

    it("is a no-op on a running server", async () => {
        const calls = fakeStackit({ "server describe": RUNNING });
        const { stdout, exitCode } = await run(["server", "start", WEB_1]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "server: web-1",
                "status: ACTIVE (power RUNNING)",
                "result: already running (no-op)",
                "help[1]:",
                `  - Run \`stackit-axi server show ${WEB_1}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("does not accept --confirm", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["server", "start", WEB_1, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("error: unknown flag --confirm for `stackit-axi server start`");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("refuses a server in a transitional state", async () => {
        fakeStackit({ "server describe": serverWith({ status: "DEALLOCATING" }) });
        const { stdout, exitCode } = await run(["server", "start", WEB_1]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("error: web-1 is DEALLOCATING; retry once the current action finished");
    });

    it("refuses a server in ERROR as not possible", async () => {
        const calls = fakeStackit({ "server describe": serverWith({ status: "ERROR" }) });
        const { stdout, exitCode } = await run(["server", "start", WEB_1]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("error: web-1 is ERROR; start is not possible in this state");
        expect(stdout).toContain(`Run \`stackit-axi server show ${WEB_1}\``);
        expect(writeCalls(calls)).toEqual([]);
    });
});

describe("server reboot", () => {
    it("previews the soft reboot", async () => {
        const calls = fakeStackit({ "server describe": RUNNING });
        const { stdout } = await run(["server", "reboot", WEB_1]);
        expect(stdout).toContain('  effect: "soft reboot: the OS restarts"');
        expect(stdout).toContain(
            `Run \`stackit-axi server reboot ${WEB_1} --project ${PROJECT} --region eu01 --confirm\` to execute`,
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("previews --hard and keeps it in the rerun line", async () => {
        fakeStackit({ "server list": ok(fixture("servers")), "server describe": RUNNING });
        const { stdout } = await run(["server", "reboot", "web-1", "--hard"]);
        expect(stdout).toContain("  effect: hard reboot like pressing reset - unsaved data may be lost");
        expect(stdout).toContain(
            `Run \`stackit-axi server reboot ${WEB_1} --hard --project ${PROJECT} --region eu01 --confirm\` to execute`,
        );
    });

    it("--confirm --hard runs the exact argv without waiting flags", async () => {
        const calls = fakeStackit({ "server describe": RUNNING, "server reboot": DONE });
        const { stdout, exitCode } = await run(["server", "reboot", WEB_1, "--hard", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([["server", "reboot", WEB_1, "--assume-yes", "--hard", ...TAIL]]);
        expect(stdout).toContain("result: reboot requested");
        expect(stdout).toContain(`Run \`stackit-axi server show ${WEB_1}\``);
    });

    it("a soft reboot passes only --assume-yes", async () => {
        const calls = fakeStackit({ "server describe": RUNNING, "server reboot": DONE });
        await run(["server", "reboot", WEB_1, "--confirm"]);
        expect(writeCalls(calls)).toEqual([["server", "reboot", WEB_1, "--assume-yes", ...TAIL]]);
    });

    it("does not accept wait flags", async () => {
        fakeStackit({});
        const { exitCode, stdout } = await run(["server", "reboot", WEB_1, "--no-wait"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("unknown flag --no-wait");
    });

    it.each(["CRASHED", "STOPPED", "ERROR"])("hard-reboots an ACTIVE server whose power is %s", async (power) => {
        const calls = fakeStackit({ "server describe": serverWith({ powerStatus: power }), "server reboot": DONE });
        const { exitCode } = await run(["server", "reboot", WEB_1, "--hard", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([["server", "reboot", WEB_1, "--assume-yes", "--hard", ...TAIL]]);
    });

    it.each([
        ["STOPPED", LEGACY_STOPPED],
        ["DEALLOCATED", DEALLOCATED],
    ])("on a %s server is a usage error pointing to start", async (status, describeResult) => {
        const calls = fakeStackit({ "server describe": describeResult });
        const { stdout, exitCode } = await run(["server", "reboot", WEB_1, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(`error: web-1 is ${status}; reboot needs a running server`);
        expect(stdout).toContain(`Run \`stackit-axi server start ${WEB_1}\``);
        expect(writeCalls(calls)).toEqual([]);
    });

    it("on an INACTIVE server is a usage error pointing to start", async () => {
        const calls = fakeStackit({ "server describe": INACTIVE });
        const { stdout, exitCode } = await run(["server", "reboot", WEB_1, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toBe(
            [
                "error: web-1 is INACTIVE; reboot needs a running server",
                "code: VALIDATION_ERROR",
                "help[1]:",
                `  - Run \`stackit-axi server start ${WEB_1}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });
});

describe("server deallocate", () => {
    it("previews from INACTIVE", async () => {
        fakeStackit({ "server describe": INACTIVE });
        const { stdout, exitCode } = await run(["server", "deallocate", WEB_1]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("  status: INACTIVE (power STOPPED)");
        expect(stdout).toContain("  action: deallocate");
        expect(stdout).toContain(
            "shuts the server down and releases its machine (CPU and RAM); volumes and IPs are kept; start allocates it again, which fails if the machine type has no capacity",
        );
    });

    it("--confirm runs the exact argv", async () => {
        const calls = fakeStackit({ "server describe": RUNNING, "server deallocate": DONE });
        const { stdout } = await run(["server", "deallocate", WEB_1, "--confirm"]);
        expect(writeCalls(calls)).toEqual([["server", "deallocate", WEB_1, "--assume-yes", "--async=false", ...TAIL]]);
        expect(stdout).toContain("result: deallocate done");
    });

    it("is a no-op on a DEALLOCATED server", async () => {
        const calls = fakeStackit({ "server describe": DEALLOCATED });
        const { stdout } = await run(["server", "deallocate", WEB_1, "--confirm"]);
        expect(stdout).toContain("result: already DEALLOCATED (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });
});

describe("server subcommands", () => {
    it("the unknown-subcommand hint lists the power subcommands", async () => {
        fakeStackit({});
        const { stdout, exitCode } = await run(["server", "resize"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("subcommands: list, show <id|name>, start, stop, reboot, deallocate");
    });
});
