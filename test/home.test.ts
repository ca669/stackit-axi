import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EMPTY_CONFIG, fail, fakeStackit, fixture, ok, PROJECT, resourceCalls, run, useSandbox } from "./helpers.js";

const sandbox = useSandbox();

const AUTH_EXPIRED = fail("Your session has expired, press Enter to login again...Error: you are not authenticated.");

function capped(): { id: string; isDeletable: boolean; name: string; state: string }[] {
    return Array.from({ length: 100 }, (_, n) => ({
        id: `14141414-0000-4000-8000-${String(n).padStart(12, "0")}`,
        isDeletable: true,
        name: `db-${String(n).padStart(3, "0")}`,
        state: "READY",
    }));
}

function bodyOf(stdout: string): string {
    // The SDK prepends `bin:` and `description:`; the rest is ours.
    return stdout.split("\n").slice(2).join("\n");
}

describe("home view", () => {
    it("shows `project: not set` and the NO_PROJECT help without other calls", async () => {
        const calls = fakeStackit({ "config list": EMPTY_CONFIG });
        const { stdout, exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(stdout.startsWith("bin: ")).toBe(true);
        expect(stdout).toContain("description: ");
        expect(bodyOf(stdout)).toBe(
            [
                "project: not set",
                "project_source: not set",
                "region: eu01",
                "region_source: default",
                "help[3]:",
                "  - Run `stackit-axi project list` to find the project ID",
                "  - Run `stackit-axi context set --project <project-id>`",
                "  - Or pass --project <project-id>",
                "",
            ].join("\n"),
        );
        expect(calls.map((c) => c.command)).toEqual(["config list"]);
    });

    it("shows `stackit: not logged in` with the login help and exit 0 when the first call fails", async () => {
        const calls = fakeStackit({ "server list": AUTH_EXPIRED });
        const { stdout, exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(bodyOf(stdout)).toBe(
            [
                `project: ${PROJECT}`,
                "project_name: Analytics",
                "project_source: stackit-cli",
                "region: eu01",
                "region_source: stackit-cli",
                "stackit: not logged in",
                "help[2]:",
                "  - Run `stackit-axi auth login` (opens the browser for a user login)",
                "  - Or `stackit-axi auth login --service-account-key-path <key.json>` for a service account",
                "",
            ].join("\n"),
        );
        // Only the first list ran: no burst of failing calls.
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["server list"]);
        expect(resourceCalls(calls)[0]?.options.timeoutMs).toBe(15_000);
    });

    it("shows the state for a missing CLI and for a missing permission", async () => {
        fakeStackit({ "server list": { stdout: "", stderr: "", exitCode: null, errorCode: "ENOENT" } });
        const missing = await run([]);
        expect(missing.exitCode).toBe(0);
        expect(missing.stdout).toContain("stackit: stackit CLI not found");
        expect(missing.stdout).toContain("Or set STACKIT_AXI_CLI to the stackit binary");

        fakeStackit({ "server list": fail("Error: request failed (403): Forbidden") });
        const forbidden = await run([]);
        expect(forbidden.exitCode).toBe(0);
        expect(forbidden.stdout).toContain(`stackit: no permission on project ${PROJECT}`);
    });

    it("prints one overview block of counts; a failing resource never fails the view", async () => {
        const calls = fakeStackit({
            "server list": ok(fixture("servers")),
            "volume list": ok(fixture("volumes")),
            "network list": ok(fixture("networks")),
            "public-ip list": ok(fixture("public-ips")),
            "security-group list": ok(fixture("security-groups")),
            "ske cluster list": fail("Error: SKE isn't enabled for this project"),
            "postgresflex instance list": fail("Error: request failed (403): Forbidden"),
            "dns zone list": ok(fixture("dns-zones")),
            "object-storage bucket list": ok(""),
            "secrets-manager instance list": { stdout: "", stderr: "", exitCode: null, timedOut: true },
        });
        const { stdout, exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(bodyOf(stdout)).toBe(
            [
                `project: ${PROJECT}`,
                "project_name: Analytics",
                "project_source: stackit-cli",
                "region: eu01",
                "region_source: stackit-cli",
                "overview:",
                "  servers: 3 (2 ACTIVE; 1 INACTIVE)",
                "  volumes: 3 (620 GB; 1 detached)",
                "  networks: 1",
                "  public_ips: 2 (1 unassigned)",
                "  security_groups: 2",
                "  ske: not enabled",
                "  postgresflex: unavailable (FORBIDDEN)",
                "  dns_zones: 1",
                "  object_storage: 0",
                "  secrets_manager: unavailable (TIMEOUT)",
                "help[3]:",
                "  - Run `stackit-axi server list`",
                "  - Run `stackit-axi <command> --help` (writes preview until --confirm)",
                "  - Run `stackit-axi --help` for all commands",
                "",
            ].join("\n"),
        );
        const resource = resourceCalls(calls);
        expect(resource[0]?.command).toBe("server list");
        expect(resource).toHaveLength(10);
        expect(resource.every((c) => c.options.timeoutMs === 15_000)).toBe(true);
    });

    it("runs at most 4 lists at once after the server list", async () => {
        let inFlight = 0;
        let peak = 0;
        const slow = async (): Promise<{ stdout: string; stderr: string; exitCode: number }> => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            inFlight--;
            return { stdout: "", stderr: "", exitCode: 0 };
        };
        fakeStackit({
            "server list": ok(""),
            "volume list": slow,
            "network list": slow,
            "public-ip list": slow,
            "security-group list": slow,
            "ske cluster list": slow,
            "postgresflex instance list": slow,
            "dns zone list": slow,
            "object-storage bucket list": slow,
            "secrets-manager instance list": slow,
        });
        const { exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(peak).toBe(4);
    });
});

describe("home view edge cases", () => {
    const REST_OK = {
        "volume list": ok(""),
        "network list": ok(""),
        "public-ip list": ok(""),
        "security-group list": ok(""),
        "ske cluster list": ok(""),
        "postgresflex instance list": ok(""),
        "dns zone list": ok(""),
        "object-storage bucket list": ok(""),
        "secrets-manager instance list": ok(""),
    };

    it("tallies postgresflex v3 states on the overview", async () => {
        fakeStackit({
            ...REST_OK,
            "server list": ok(""),
            "postgresflex instance list": ok(fixture("postgresflex-instances-v3")),
        });
        const { stdout } = await run([]);
        expect(stdout).toContain("  postgresflex: 2 (1 PROGRESSING; 1 READY)");
    });

    it("shows `100+` for a postgresflex list that reached the stackit CLI cap", async () => {
        fakeStackit({
            ...REST_OK,
            "server list": ok(""),
            "postgresflex instance list": ok(JSON.stringify(capped())),
        });
        const { stdout } = await run([]);
        expect(stdout).toContain("  postgresflex: 100+ (100 READY)");
    });

    it("shows `stackit: stackit CLI not found` instead of `project: not set` when the CLI is missing", async () => {
        fakeStackit({ "config list": { stdout: "", stderr: "", exitCode: null, errorCode: "ENOENT" } });
        const { stdout, exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(bodyOf(stdout)).toBe(
            [
                "stackit: stackit CLI not found",
                "help[2]:",
                '  - "Install it: brew install stackit (https://github.com/stackitcloud/stackit-cli)"',
                "  - Or set STACKIT_AXI_CLI to the stackit binary",
                "",
            ].join("\n"),
        );
    });

    it("reports a missing project after a 404 on the server list when describe is 404 too", async () => {
        const calls = fakeStackit({
            "server list": fail("Error: list servers: request failed (404): project not found"),
            "project describe": fail("Error: get project: request failed (404): not found"),
        });
        const { stdout, exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(`stackit: project ${PROJECT} not found`);
        expect(stdout).toContain("Run `stackit-axi project list`");
        expect(stdout).toContain("Run `stackit-axi context set --project <project-id>`");
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["server list", "project describe"]);
        expect(resourceCalls(calls)[1]?.args.slice(0, 3)).toEqual(["project", "describe", PROJECT]);
    });

    it("continues with `servers: not found (404)` when the project exists", async () => {
        fakeStackit({
            "server list": fail("Error: list servers: request failed (404): not found"),
            "project describe": ok(fixture("project-describe")),
            ...REST_OK,
        });
        const { stdout, exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("  servers: not found (404)");
        expect(stdout).toContain("  volumes: 0");
    });

    it("continues with `servers: not enabled` when IaaS is not enabled", async () => {
        fakeStackit({
            "server list": fail("Error: This service isn't enabled for the current project."),
            ...REST_OK,
        });
        const { stdout, exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("  servers: not enabled");
        expect(stdout).toContain("  secrets_manager: 0");
    });
});

describe("home with a broken context file", () => {
    it.each([
        ["{not json", "it is not valid JSON"],
        ['{"projectId": "nope"}', "projectId is not a project ID (UUID)"],
    ])("shows the CONFIG_ERROR as the context state and exits 0 (%s)", async (content, reason) => {
        const dir = join(sandbox.dir(), "config");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "context.json"), content);
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(
            `context: "unavailable (CONFIG_ERROR: context file ${join(dir, "context.json")} is corrupt: ${reason})"`,
        );
        expect(stdout).toContain(
            "Run `stackit-axi context clear` to remove it, then `stackit-axi context set --project <project-id>`",
        );
        expect(stdout).not.toContain("overview");
        expect(calls).toEqual([]);
    });
});

describe("home with an unreadable context file", () => {
    it("shows the CONFIG_ERROR with the permissions help and exits 0", async () => {
        const dir = join(sandbox.dir(), "config");
        mkdirSync(join(dir, "context.json"), { recursive: true });
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run([]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(
            `context: "unavailable (CONFIG_ERROR: cannot read ${join(dir, "context.json")}: it is a directory)"`,
        );
        expect(stdout).toContain(
            `Check the permissions of ${dir}, or set STACKIT_AXI_CONFIG_DIR to a writable directory`,
        );
        expect(stdout).not.toContain("context clear");
        expect(calls).toEqual([]);
    });
});
