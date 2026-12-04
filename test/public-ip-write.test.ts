import { describe, expect, it } from "vitest";
import {
    DONE,
    EMPTY_CONFIG,
    fail,
    fakeStackit,
    fixture,
    fixtureItem,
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
const NIC_WEB_1 = "ffffffff-0000-4000-8000-000000000001";
const IP_FREE = "12121212-0000-4000-8000-000000000002";
const IP_USED = "12121212-0000-4000-8000-000000000001";
const NEW_IP = "12121212-0000-4000-8000-0000000000ff";

const FREE = ok(fixtureItem("public-ips", 0));
const USED = ok(fixtureItem("public-ips", 1));
const WEB = serverWith({});

describe("public-ip create", () => {
    it("previews without any call besides config and no write", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["public-ip", "create", "--label", "role=web"]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls)).toEqual([]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  public_ip: new",
                "  labels: role=web",
                "  effect: allocates a new public IPv4 address; it is billed while it exists",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi public-ip create --label role=web --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("--confirm runs the exact argv and reports the IP from the JSON", async () => {
        const calls = fakeStackit({
            "public-ip create": ok(JSON.stringify({ id: NEW_IP, ip: "193.148.160.30" })),
        });
        const { stdout, exitCode } = await run(["public-ip", "create", "--label", "role=web", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([["public-ip", "create", "--labels", "role=web", "--assume-yes", ...TAIL]]);
        expect(resourceCalls(calls).find((c) => c.command === "public-ip create")?.options.timeoutMs).toBe(60_000);
        expect(stdout).toBe(
            [
                "public_ip: 193.148.160.30",
                `id: ${NEW_IP}`,
                "result: created",
                "help[1]:",
                `  - Run \`stackit-axi public-ip show ${NEW_IP}\``,
                "",
            ].join("\n"),
        );
    });

    it("a timeout says not to retry blindly and to check the list first", async () => {
        fakeStackit({ "public-ip create": { stdout: "", stderr: "", exitCode: null, timedOut: true } });
        const { stdout, exitCode } = await run(["public-ip", "create", "--region", "eu01", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: TIMEOUT");
        expect(stdout).toContain("Do not retry blindly: StackIT may have allocated the address");
        expect(stdout).toContain("Run `stackit-axi public-ip list --region eu01` and check before creating another");
        expect(stdout).not.toContain("Retry the command");
    });

    it("without labels passes only --assume-yes", async () => {
        const calls = fakeStackit({ "public-ip create": ok(JSON.stringify({ id: NEW_IP, ip: "193.148.160.30" })) });
        await run(["public-ip", "create", "--confirm"]);
        expect(writeCalls(calls)).toEqual([["public-ip", "create", "--assume-yes", ...TAIL]]);
    });

    it("does not accept wait flags", async () => {
        fakeStackit({});
        const { exitCode, stdout } = await run(["public-ip", "create", "--no-wait"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("unknown flag --no-wait");
    });

    it("a bad label is a usage error before any call", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["public-ip", "create", "--label", "nokey", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("invalid label 'nokey' - expected key=value");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("a quota error is QUOTA_EXCEEDED", async () => {
        fakeStackit({
            "public-ip create": fail(
                'Error: public-ip create: 400 Bad Request, status code 400, Body: {"code":400,"msg":"Quota exceeded for public IPs"}',
            ),
        });
        const { stdout } = await run(["public-ip", "create", "--confirm"]);
        expect(stdout).toContain("code: QUOTA_EXCEEDED");
    });

    it("409 is CONFLICT", async () => {
        fakeStackit({
            "public-ip create": fail(
                'Error: public-ip create: 409 Conflict, status code 409, Body: {"code":409,"msg":"busy"}',
            ),
        });
        const { stdout, exitCode } = await run(["public-ip", "create", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "conflict (409): busy"');
        expect(stdout).toContain("code: CONFLICT");
    });
});

describe("public-ip delete", () => {
    it("previews by ID with only a describe call", async () => {
        const calls = fakeStackit({ "public-ip describe": FREE });
        const { stdout, exitCode } = await run(["public-ip", "delete", IP_FREE]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["public-ip describe"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  public_ip: 193.148.160.20",
                `  id: ${IP_FREE}`,
                "  effect: releases the address permanently; it cannot be got back",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi public-ip delete ${IP_FREE} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("--confirm runs the exact argv", async () => {
        const calls = fakeStackit({ "public-ip describe": FREE, "public-ip delete": DONE });
        const { stdout, exitCode } = await run(["public-ip", "delete", IP_FREE, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([["public-ip", "delete", IP_FREE, "--assume-yes", ...TAIL]]);
        expect(stdout).toBe(
            [
                "public_ip: 193.148.160.20",
                `id: ${IP_FREE}`,
                "result: deleted",
                "help[1]:",
                "  - Run `stackit-axi public-ip list`",
                "",
            ].join("\n"),
        );
    });

    it("refuses an associated address and points to disassociate", async () => {
        const calls = fakeStackit({ "public-ip describe": USED });
        const { stdout, exitCode } = await run(["public-ip", "delete", IP_USED, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toBe(
            [
                `error: 193.148.160.10 is associated with network interface ${NIC_WEB_1}; disassociate it first`,
                "code: VALIDATION_ERROR",
                "help[1]:",
                `  - Run \`stackit-axi public-ip disassociate ${IP_USED}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("a name is not an ID", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["public-ip", "delete", "193.148.160.20", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("invalid public IP ID '193.148.160.20' - expected a UUID");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("refuses a managed address", async () => {
        const calls = fakeStackit({
            "public-ip describe": ok(
                JSON.stringify({ id: IP_FREE, ip: "193.148.160.20", labels: { "lb.stackit.cloud": "x" } }),
            ),
        });
        const { stdout, exitCode } = await run(["public-ip", "delete", IP_FREE, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`error: public IP 193.148.160.20 (${IP_FREE}) is managed by StackIT`);
        expect(stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("409 is CONFLICT with the show help", async () => {
        fakeStackit({
            "public-ip describe": FREE,
            "public-ip delete": fail(
                'Error: public-ip delete: 409 Conflict, status code 409, Body: {"code":409,"msg":"address in use"}',
            ),
        });
        const { stdout, exitCode } = await run(["public-ip", "delete", IP_FREE, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "conflict (409): address in use"');
        expect(stdout).toContain(`Run \`stackit-axi public-ip show ${IP_FREE}\` to see the current state`);
    });
});

describe("public-ip associate", () => {
    it("previews with the server by name and ID and no write", async () => {
        const calls = fakeStackit({
            "public-ip describe": FREE,
            "server list": ok(fixture("servers")),
            "server describe": WEB,
        });
        const { stdout, exitCode } = await run(["public-ip", "associate", IP_FREE, "--server", "web-1"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  public_ip: 193.148.160.20",
                `  id: ${IP_FREE}`,
                `  server: web-1 (${WEB_1})`,
                "  current_public_ip: 193.148.160.10",
                "  effect: makes the server reachable at 193.148.160.20; its security groups decide which ports are open",
                "  result: NOT executed - add --confirm",
                "help[2]:",
                `  - Run \`stackit-axi public-ip associate ${IP_FREE} --server ${WEB_1} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "  - The server already has a public IP; check that this is intended",
                "",
            ].join("\n"),
        );
    });

    it("previews a server without a public IP without the extra line, keeping --server=<id> in the rerun", async () => {
        const nic = { nicId: NIC_WEB_1, networkName: "backend" };
        fakeStackit({
            "public-ip describe": FREE,
            "server list": ok(fixture("servers")),
            "server describe": serverWith({ nics: [nic] }),
        });
        const { stdout } = await run(["public-ip", "associate", IP_FREE, "--server=web-1"]);
        expect(stdout).not.toContain("current_public_ip");
        expect(stdout).toContain(
            [
                "help[1]:",
                `  - Run \`stackit-axi public-ip associate ${IP_FREE} --server=${WEB_1} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("--confirm runs the exact argv", async () => {
        const calls = fakeStackit({
            "public-ip describe": FREE,
            "server describe": WEB,
            "server public-ip attach": DONE,
        });
        const { stdout, exitCode } = await run(["public-ip", "associate", IP_FREE, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            ["server", "public-ip", "attach", IP_FREE, "--server-id", WEB_1, "--assume-yes", ...TAIL],
        ]);
        expect(stdout).toBe(
            [
                "public_ip: 193.148.160.20",
                `id: ${IP_FREE}`,
                `server: web-1 (${WEB_1})`,
                "result: associated",
                "help[1]:",
                `  - Run \`stackit-axi public-ip show ${IP_FREE}\``,
                "",
            ].join("\n"),
        );
    });

    it("needs --server", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["public-ip", "associate", IP_FREE, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("--server is required");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("is a no-op when already associated with that server", async () => {
        const calls = fakeStackit({ "public-ip describe": USED, "server describe": WEB });
        const { stdout, exitCode } = await run(["public-ip", "associate", IP_USED, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "public_ip: 193.148.160.10",
                `id: ${IP_USED}`,
                `server: web-1 (${WEB_1})`,
                "result: already associated with web-1 (no-op)",
                "help[1]:",
                `  - Run \`stackit-axi public-ip show ${IP_USED}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses an address associated elsewhere", async () => {
        const calls = fakeStackit({
            "public-ip describe": ok(
                JSON.stringify({ id: IP_USED, ip: "193.148.160.10", networkInterface: "other-nic" }),
            ),
            "server describe": WEB,
        });
        const { stdout, exitCode } = await run(["public-ip", "associate", IP_USED, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(
            "error: 193.148.160.10 is associated with network interface other-nic; disassociate it first",
        );
        expect(stdout).toContain(`Run \`stackit-axi public-ip disassociate ${IP_USED}\``);
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses a server without a network interface", async () => {
        const calls = fakeStackit({ "public-ip describe": FREE, "server describe": serverWith({ nics: [] }) });
        const { stdout, exitCode } = await run(["public-ip", "associate", IP_FREE, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("error: web-1 has no network interface to associate 193.148.160.20 with");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses a managed address and a managed server", async () => {
        const managedIp = fakeStackit({
            "public-ip describe": ok(
                JSON.stringify({ id: IP_FREE, ip: "193.148.160.20", labels: { "lb.stackit.cloud": "x" } }),
            ),
            "server describe": WEB,
        });
        const first = await run(["public-ip", "associate", IP_FREE, "--server", WEB_1, "--confirm"]);
        expect(first.exitCode).toBe(1);
        expect(first.stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(managedIp)).toEqual([]);

        const managedServer = fakeStackit({
            "public-ip describe": FREE,
            "server describe": serverWith({ name: "shoot--abc--pool-1" }),
        });
        const second = await run(["public-ip", "associate", IP_FREE, "--server", WEB_1, "--confirm"]);
        expect(second.exitCode).toBe(1);
        expect(second.stdout).toContain("error: server 'shoot--abc--pool-1'");
        expect(second.stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(managedServer)).toEqual([]);
    });

    it("an ambiguous server name is a usage error without a write call", async () => {
        const calls = fakeStackit({ "public-ip describe": FREE, "server list": ok(fixture("servers-duplicate")) });
        const { stdout, exitCode } = await run(["public-ip", "associate", IP_FREE, "--server", "web", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("2 servers match 'web' - use an ID");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("400 is a usage error (exit 2) with the API message", async () => {
        fakeStackit({
            "public-ip describe": FREE,
            "server describe": WEB,
            "server public-ip attach": fail(
                'Error: server public-ip attach: 400 Bad Request, status code 400, Body: {"code":400,"msg":"nic has no external network"}',
            ),
        });
        const { stdout, exitCode } = await run(["public-ip", "associate", IP_FREE, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain('error: "StackIT rejected the request (400): nic has no external network"');
    });
});

describe("public-ip disassociate", () => {
    it("previews with the owning server and no write", async () => {
        const calls = fakeStackit({ "public-ip describe": USED, "server list": ok(fixture("servers")) });
        const { stdout, exitCode } = await run(["public-ip", "disassociate", IP_USED]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([]);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["public-ip describe", "server list"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  public_ip: 193.148.160.10",
                `  id: ${IP_USED}`,
                `  attached_to: "server api-1 (aaaaaaaa-0000-4000-8000-000000000003), nic ${NIC_WEB_1}"`,
                "  effect: the address is removed from the interface; connections to 193.148.160.10 drop",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi public-ip disassociate ${IP_USED} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("names a NIC that belongs to no server", async () => {
        fakeStackit({ "public-ip describe": USED, "server list": ok("[]") });
        const { stdout } = await run(["public-ip", "disassociate", IP_USED]);
        expect(stdout).toContain(`  attached_to: network interface ${NIC_WEB_1} (not a server NIC)`);
    });

    it("--confirm runs the exact argv", async () => {
        const calls = fakeStackit({
            "public-ip describe": USED,
            "server list": ok(fixture("servers")),
            // The real stackit CLI prints this sentence on stdout even with `-o json` (disassociate.go).
            "public-ip disassociate": ok(
                `Disassociated public IP "${IP_USED}" from the associated resource "${NIC_WEB_1}".\n`,
            ),
        });
        const { stdout, exitCode } = await run(["public-ip", "disassociate", IP_USED, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([["public-ip", "disassociate", IP_USED, "--assume-yes", ...TAIL]]);
        expect(stdout).toBe(
            [
                "public_ip: 193.148.160.10",
                `id: ${IP_USED}`,
                "attached_to: unassigned",
                "result: disassociated",
                "help[1]:",
                `  - Run \`stackit-axi public-ip show ${IP_USED}\``,
                "",
            ].join("\n"),
        );
    });

    it("is a no-op for an unassociated address", async () => {
        const calls = fakeStackit({ "public-ip describe": FREE });
        const { stdout, exitCode } = await run(["public-ip", "disassociate", IP_FREE, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "public_ip: 193.148.160.20",
                `id: ${IP_FREE}`,
                "result: not associated (no-op)",
                "help[1]:",
                `  - Run \`stackit-axi public-ip show ${IP_FREE}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses an address whose owning server is managed", async () => {
        const servers = JSON.parse(fixture("servers")) as Record<string, unknown>[];
        const managed = servers.map((server) => ({ ...server, name: `shoot--${String(server["name"])}` }));
        const calls = fakeStackit({ "public-ip describe": USED, "server list": ok(JSON.stringify(managed)) });
        const { stdout, exitCode } = await run(["public-ip", "disassociate", IP_USED, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses a managed address", async () => {
        const calls = fakeStackit({
            "public-ip describe": ok(
                JSON.stringify({
                    id: IP_USED,
                    ip: "193.148.160.10",
                    networkInterface: NIC_WEB_1,
                    labels: { "lb.stackit.cloud": "x" },
                }),
            ),
        });
        const { stdout, exitCode } = await run(["public-ip", "disassociate", IP_USED, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("409 is CONFLICT with the show help", async () => {
        fakeStackit({
            "public-ip describe": USED,
            "server list": ok(fixture("servers")),
            "public-ip disassociate": fail(
                'Error: public-ip disassociate: 409 Conflict, status code 409, Body: {"code":409,"msg":"nic is busy"}',
            ),
        });
        const { stdout, exitCode } = await run(["public-ip", "disassociate", IP_USED, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "conflict (409): nic is busy"');
        expect(stdout).toContain(`Run \`stackit-axi public-ip show ${IP_USED}\` to see the current state`);
    });
});

describe("public-ip subcommands", () => {
    it("the unknown-subcommand hint lists the write subcommands", async () => {
        fakeStackit({});
        const { stdout, exitCode } = await run(["public-ip", "move"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("subcommands: list, show <id>, create, delete, associate, disassociate");
    });
});

describe("previews pin the previewed project and region", () => {
    it("appends nothing when both came as flags", async () => {
        const calls = fakeStackit({});
        const { stdout } = await run(["public-ip", "create", "--project", PROJECT, "--region", "eu01"]);
        // Both values are given: the stackit CLI config (with the project name) is not read.
        expect(calls).toEqual([]);
        expect(stdout).toContain(`  project: ${PROJECT}\n`);
        expect(stdout).toContain(
            `Run \`stackit-axi public-ip create --project ${PROJECT} --region eu01 --confirm\` to execute`,
        );
    });

    it("pins the project and region from the context file, and shows the bare ID without a known name", async () => {
        fakeStackit({ "config list": EMPTY_CONFIG });
        await run(["context", "set", "--project", OTHER_PROJECT, "--region", "eu02"]);
        const { stdout } = await run(["public-ip", "create"]);
        expect(stdout).toContain(
            ["preview:", `  project: ${OTHER_PROJECT}`, "  region: eu02", "  public_ip: new"].join("\n"),
        );
        expect(stdout).toContain(
            `Run \`stackit-axi public-ip create --project ${OTHER_PROJECT} --region eu02 --confirm\` to execute`,
        );
    });

    it("pins only what did not come as a flag", async () => {
        fakeStackit({});
        const flagProject = await run(["public-ip", "create", "--project", OTHER_PROJECT]);
        expect(flagProject.stdout).toContain(`  project: ${OTHER_PROJECT}`);
        expect(flagProject.stdout).toContain(
            `Run \`stackit-axi public-ip create --project ${OTHER_PROJECT} --region eu01 --confirm\` to execute`,
        );
        const flagRegion = await run(["public-ip", "create", "--region", "eu02"]);
        expect(flagRegion.stdout).toContain("  region: eu02");
        expect(flagRegion.stdout).toContain(
            `Run \`stackit-axi public-ip create --region eu02 --project ${PROJECT} --confirm\` to execute`,
        );
    });
});
