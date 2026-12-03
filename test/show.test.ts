import { describe, expect, it } from "vitest";
import { fail, fakeStackit, fixture, fixtureItem, ok, PROJECT, resourceCalls, run, useSandbox } from "./helpers.js";

useSandbox();

const WEB_1 = "aaaaaaaa-0000-4000-8000-000000000001";

describe("server show", () => {
    it("describes a server by UUID directly", async () => {
        const calls = fakeStackit({ "server describe": ok(fixture("server-describe")) });
        const { stdout, exitCode } = await run(["server", "show", WEB_1]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.args)).toEqual([
            ["server", "describe", WEB_1, "-o", "json", "--verbosity", "error", "-p", PROJECT, "--region", "eu01"],
        ]);
        expect(stdout).toContain(`id: ${WEB_1}`);
        expect(stdout).toContain("machine_type: g1.2");
        expect(stdout).toContain("nics[1]{network,ipv4,public_ip,security_groups}:");
        expect(stdout).toContain('user_data: "present (44 chars, not shown)"');
        expect(stdout).toContain("Run `stackit-axi volume list` for the volumes");
        expect(stdout).toContain("Run `stackit-axi security-group list` for the security groups");
    });

    it("resolves a name through the list, then describes the match", async () => {
        const calls = fakeStackit({
            "server list": ok(fixture("servers")),
            "server describe": ok(fixture("server-describe")),
        });
        const { stdout } = await run(["server", "show", "web-1"]);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["server list", "server describe"]);
        expect(resourceCalls(calls)[1]?.args[2]).toBe(WEB_1);
        expect(stdout).toContain("name: web-1");
    });

    it("truncates long strings by default and points to --full, which never truncates nor shows user data", async () => {
        fakeStackit({ "server describe": ok(fixture("server-describe")) });
        const short = await run(["server", "show", WEB_1]);
        expect(short.stdout).toContain("chars total)");
        expect(short.stdout).not.toContain("x".repeat(1001));
        expect(short.stdout).toContain(`Run \`stackit-axi server show ${WEB_1} --full\` for untruncated values`);
        const full = await run(["server", "show", WEB_1, "--full"]);
        expect(full.stdout).toContain("x".repeat(1500));
        expect(full.stdout).not.toContain("chars total)");
        expect(full.stdout).not.toContain("for untruncated values");
        for (const stdout of [short.stdout, full.stdout]) {
            expect(stdout).not.toContain("I2Nsb3VkLWNvbmZpZwpwYXNzd29yZDogaHVudGVyMg==");
        }
        expect(full.stdout).toContain('userData: "present (44 chars, not shown)"');
    });

    it("reports NOT_FOUND with the list command when no name matches", async () => {
        fakeStackit({ "server list": ok(fixture("servers")) });
        const { stdout, exitCode } = await run(["server", "show", "nope"]);
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            [
                `error: server 'nope' not found in project ${PROJECT} (eu01)`,
                "code: NOT_FOUND",
                "help[1]:",
                "  - Run `stackit-axi server list` to see what exists",
                "",
            ].join("\n"),
        );
    });

    it("lists candidate IDs when a name is ambiguous (usage error)", async () => {
        fakeStackit({ "server list": ok(fixture("servers-duplicate")) });
        const { stdout, exitCode } = await run(["server", "show", "web"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("code: VALIDATION_ERROR");
        expect(stdout).toContain("2 servers match 'web' - use an ID");
        expect(stdout).toContain("Run `stackit-axi server show aaaaaaaa-0000-4000-8000-000000000001`");
        expect(stdout).toContain("Run `stackit-axi server show aaaaaaaa-0000-4000-8000-000000000002`");
    });

    it("maps a 404 from describe to NOT_FOUND", async () => {
        fakeStackit({ "server describe": fail("Error: get server: request failed (404): server not found") });
        const { stdout, exitCode } = await run(["server", "show", WEB_1]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`server '${WEB_1}' not found in project ${PROJECT}`);
        expect(stdout).toContain("code: NOT_FOUND");
        expect(stdout).toContain("Run `stackit-axi server list` to see what exists");
    });

    it("requires exactly one argument", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["server", "show"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("usage: stackit-axi server show <id|name>");
        expect(calls).toEqual([]);
    });
});

describe("other shows", () => {
    it("volume show suggests the attached server", async () => {
        fakeStackit({ "volume list": ok(fixture("volumes")), "volume describe": ok(fixtureItem("volumes", 1)) });
        const { stdout } = await run(["volume", "show", "data"]);
        expect(stdout).toContain("size_gb: 100");
        expect(stdout).toContain("Run `stackit-axi server show aaaaaaaa-0000-4000-8000-000000000002`");
    });

    it("network show suggests the server list", async () => {
        fakeStackit({ "network list": ok(fixture("networks")), "network describe": ok(fixtureItem("networks", 0)) });
        const { stdout } = await run(["network", "show", "backend"]);
        expect(stdout).toContain('ipv4_prefixes: "10.0.0.0/24, 10.0.1.0/24"');
        expect(stdout).toContain("Run `stackit-axi server list` for the servers");
    });

    it("public-ip show needs an ID", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["public-ip", "show", "193.148.160.10"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("expected a UUID");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("security-group show includes a compact rules table", async () => {
        fakeStackit({
            "security-group list": ok(fixture("security-groups")),
            "security-group describe": ok(fixtureItem("security-groups", 0)),
        });
        const { stdout } = await run(["security-group", "show", "default"]);
        expect(stdout).toContain(
            [
                "rules[3]{id,direction,ethertype,protocol,port_range,remote}:",
                "  13131313-0000-4000-8000-0000000000443,ingress,IPv4,tcp,443-443,0.0.0.0/0",
                "  13131313-0000-4000-8000-000000000000,ingress,IPv4,any,any,cccccccc-0000-4000-8000-000000000001",
                "  13131313-0000-4000-8000-000000000000,egress,IPv4,any,any,any",
            ].join("\n"),
        );
    });

    it("ske show describes by name natively", async () => {
        const calls = fakeStackit({ "ske cluster describe": ok(fixture("ske-describe")) });
        const { stdout } = await run(["ske", "show", "prod-cluster"]);
        expect(resourceCalls(calls).map((c) => c.args.slice(0, 4))).toEqual([
            ["ske", "cluster", "describe", "prod-cluster"],
        ]);
        expect(stdout).toContain("state: STATE_HEALTHY");
        expect(stdout).toContain('maintenance_window: "02:00-04:00 UTC"');
        expect(stdout).toContain("nodepools[1]{name,machine_type,image,min,max,zones}:");
        expect(stdout).toContain("Run `stackit-axi ske list`");
    });

    it("ske show renders the placeholder-date maintenance window as time of day, else raw", async () => {
        const cluster = JSON.parse(fixture("ske-describe")) as { maintenance: { timeWindow: Record<string, string> } };
        cluster.maintenance.timeWindow = { start: "0000-01-01T04:00:00Z", end: "0000-01-01T04:30:00Z" };
        fakeStackit({ "ske cluster describe": ok(JSON.stringify(cluster)) });
        expect((await run(["ske", "show", "prod-cluster"])).stdout).toContain('maintenance_window: "04:00-04:30 UTC"');

        cluster.maintenance.timeWindow = { start: "04:00", end: "04:30" };
        fakeStackit({ "ske cluster describe": ok(JSON.stringify(cluster)) });
        expect((await run(["ske", "show", "prod-cluster"])).stdout).toContain('maintenance_window: "04:00 - 04:30"');

        cluster.maintenance.timeWindow = { start: "0000-01-01T04:00:00Z", end: "" };
        fakeStackit({ "ske cluster describe": ok(JSON.stringify(cluster)) });
        expect((await run(["ske", "show", "prod-cluster"])).stdout).toContain('maintenance_window: "from 04:00 UTC"');

        cluster.maintenance.timeWindow = { start: "garbage T04:00Z", end: "garbage T04:30Z" };
        fakeStackit({ "ske cluster describe": ok(JSON.stringify(cluster)) });
        expect((await run(["ske", "show", "prod-cluster"])).stdout).toContain(
            'maintenance_window: "garbage T04:00Z - garbage T04:30Z"',
        );
    });

    it("ske show maps a 404 to NOT_FOUND", async () => {
        fakeStackit({
            "ske cluster describe": fail("Error: get SKE cluster: request failed (404): cluster not found"),
        });
        const { stdout, exitCode } = await run(["ske", "show", "missing"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("SKE cluster 'missing' not found");
        expect(stdout).toContain("Run `stackit-axi ske list` to see what exists");
    });

    it("postgresflex show unwraps {item: …} and highlights flavor, storage, version, replicas, acl", async () => {
        fakeStackit({
            "postgresflex instance list": ok(fixture("postgresflex-instances")),
            "postgresflex instance describe": ok(fixture("postgresflex-describe")),
        });
        const { stdout } = await run(["postgresflex", "show", "orders-db"]);
        expect(stdout).toContain("state: Ready");
        expect(stdout).toContain("backup_schedule: 0 2 * * *");
        expect(stdout).toContain("flavor: 2 CPU / 4 GB RAM");
        expect(stdout).toContain("storage: premium-perf12-stackit 20 GB");
        expect(stdout).toContain('version: "16"');
        expect(stdout).toContain("replicas: 1");
        expect(stdout).toContain('acl: "193.148.160.0/24, 10.0.0.0/8"');
    });

    it("postgresflex show renders the v3 model: flavorId, network.acl, endpoint, encryption, labels, no replicas", async () => {
        fakeStackit({
            "postgresflex instance list": ok(fixture("postgresflex-instances-v3")),
            "postgresflex instance describe": ok(fixture("postgresflex-describe-v3")),
        });
        const { stdout } = await run(["postgresflex", "show", "billing-db"]);
        expect(stdout).toContain("state: READY");
        expect(stdout).toContain("backup_schedule: 0 2 * * *");
        expect(stdout).toContain('flavor: "2.4"');
        expect(stdout).toContain("storage: premium-perf12-stackit 20 GB");
        expect(stdout).toContain('version: "17"');
        expect(stdout).toContain('acl: "193.148.160.0/24, 10.0.0.0/8"');
        expect(stdout).toContain("access_scope: PUBLIC");
        expect(stdout).toContain('endpoint: "billing-db.example.postgresflex.invalid:5432"');
        expect(stdout).toContain("retention_days: 30");
        expect(stdout).toContain("encryption: kms key key-0000");
        expect(stdout).toContain('labels: "env=prod, team=billing"');
        expect(stdout).not.toContain("replicas");
    });

    it("postgresflex show renders missing v3 values as `-` or null", async () => {
        fakeStackit({
            "postgresflex instance list": ok(fixture("postgresflex-instances-v3")),
            "postgresflex instance describe": ok(fixture("postgresflex-describe-v3-minimal")),
        });
        const { stdout } = await run(["postgresflex", "show", "reports-db"]);
        expect(stdout).toContain('encryption: "-"');
        expect(stdout).toContain('labels: "-"');
        expect(stdout).toContain('access_scope: "-"');
        expect(stdout).toContain("retention_days: null");
        expect(stdout).not.toContain("replicas");
    });

    it("postgresflex show by name hints at the ID when the list reached the stackit CLI cap", async () => {
        const items = Array.from({ length: 100 }, (_, n) => ({
            id: `14141414-0000-4000-8000-${String(n).padStart(12, "0")}`,
            isDeletable: true,
            name: `db-${String(n).padStart(3, "0")}`,
            state: "READY",
        }));
        fakeStackit({ "postgresflex instance list": ok(JSON.stringify(items)) });
        const { stdout, exitCode } = await run(["postgresflex", "show", "missing-db"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(
            "Use the instance ID: the stackit CLI lists at most 100 instances, so a name lookup may miss it",
        );
    });

    it("postgresflex show by name gives no ID hint for a short list", async () => {
        fakeStackit({ "postgresflex instance list": ok(fixture("postgresflex-instances-v3")) });
        const { stdout } = await run(["postgresflex", "show", "missing-db"]);
        expect(stdout).not.toContain("Use the instance ID");
    });

    it("dns zone show matches the DNS name with a trailing dot and suggests the record list", async () => {
        const calls = fakeStackit({
            "dns zone list": ok(fixture("dns-zones")),
            "dns zone describe": ok(fixture("dns-zone-describe")),
        });
        const { stdout } = await run(["dns", "zone", "show", "example.com."]);
        expect(resourceCalls(calls)[1]?.args.slice(0, 4)).toEqual([
            "dns",
            "zone",
            "describe",
            "15151515-0000-4000-8000-000000000001",
        ]);
        expect(stdout).toContain("dns_name: example.com");
        expect(stdout).toContain(
            "Run `stackit-axi dns record list 15151515-0000-4000-8000-000000000001` for the record sets",
        );
    });

    it("object-storage show describes the bucket by name", async () => {
        const calls = fakeStackit({ "object-storage bucket describe": ok(fixture("bucket-describe")) });
        const { stdout } = await run(["object-storage", "show", "assets"]);
        expect(resourceCalls(calls)[0]?.args.slice(0, 4)).toEqual(["object-storage", "bucket", "describe", "assets"]);
        expect(stdout).toContain('url_path_style: "https://object.storage.eu01.onstackit.cloud/assets"');
    });

    it("project show defaults to the project in use", async () => {
        const calls = fakeStackit({ "project describe": ok(fixture("project-describe")) });
        const { stdout } = await run(["project", "show"]);
        expect(resourceCalls(calls)[0]?.args.slice(0, 3)).toEqual(["project", "describe", PROJECT]);
        expect(stdout).toContain("name: Analytics");
        expect(stdout).toContain("parent: ORGANIZATION 99999999-9999-4999-8999-999999999999");
    });
});

describe("secrets-manager show", () => {
    const POISON = /poison|password|"value"|^\s*value:|secret:/m;

    it("shows only whitelisted fields and ACLs in TOON", async () => {
        fakeStackit({
            "secrets-manager instance list": ok(fixture("secrets-manager-instances")),
            "secrets-manager instance describe": ok(fixture("secrets-manager-describe")),
        });
        const { stdout } = await run(["secrets-manager", "show", "app-secrets"]);
        expect(stdout).toContain("secret_count: 7");
        expect(stdout).toContain("acls[1]{id,cidr}:");
        expect(stdout).not.toMatch(POISON);
    });

    it("drops non-whitelisted keys with --full and --json", async () => {
        fakeStackit({ "secrets-manager instance describe": ok(fixture("secrets-manager-describe")) });
        for (const argv of [
            ["secrets-manager", "show", "18181818-0000-4000-8000-000000000001", "--full"],
            ["secrets-manager", "show", "18181818-0000-4000-8000-000000000001", "--json"],
            ["secrets-manager", "show", "18181818-0000-4000-8000-000000000001", "--full", "--json"],
        ]) {
            const { stdout } = await run(argv);
            expect(stdout).not.toMatch(POISON);
            expect(stdout).toContain("app-secrets");
        }
        const { stdout } = await run([
            "secrets-manager",
            "show",
            "18181818-0000-4000-8000-000000000001",
            "--full",
            "--json",
        ]);
        const parsed = JSON.parse(stdout) as Record<string, unknown>;
        expect(Object.keys(parsed).sort()).toEqual(
            [
                "acls",
                "apiUrl",
                "help",
                "creationFinishedDate",
                "creationStartDate",
                "id",
                "kmsKey",
                "name",
                "secretCount",
                "secretsEngine",
                "state",
                "updateFinishedDate",
                "updateStartDate",
            ].sort(),
        );
        expect(parsed["acls"]).toEqual([{ id: "19191919-0000-4000-8000-000000000001", cidr: "10.0.0.0/8" }]);
    });
});

describe("next steps after show", () => {
    it.each([
        [
            "public-ip",
            "public-ip describe",
            "public-ips",
            "12121212-0000-4000-8000-000000000001",
            ["Run `stackit-axi server list` for the servers", "Run `stackit-axi network list` for the networks"],
        ],
        [
            "security-group",
            "security-group describe",
            "security-groups",
            "cccccccc-0000-4000-8000-000000000001",
            ["Run `stackit-axi server list` for the servers"],
        ],
        [
            "secrets-manager",
            "secrets-manager instance describe",
            "secrets-manager-instances",
            "18181818-0000-4000-8000-000000000001",
            ["Run `stackit-axi secrets-manager list`"],
        ],
    ])("%s show", async (cmd, describeCommand, listFixture, id, help) => {
        fakeStackit({ [describeCommand]: ok(fixtureItem(listFixture, 0)) });
        const { stdout } = await run([cmd, "show", id]);
        for (const line of help) expect(stdout).toContain(line);
    });

    it("postgresflex and object-storage show point back to their lists", async () => {
        fakeStackit({
            "postgresflex instance describe": ok(fixture("postgresflex-describe")),
            "object-storage bucket describe": ok(fixture("bucket-describe")),
        });
        const pg = await run(["postgresflex", "show", "14141414-0000-4000-8000-000000000001"]);
        expect(pg.stdout).toContain("Run `stackit-axi postgresflex list`");
        const bucket = await run(["object-storage", "show", "assets"]);
        expect(bucket.stdout).toContain("Run `stackit-axi object-storage list`");
    });

    it("project show of the current project points to the overview, another one to context set", async () => {
        fakeStackit({ "project describe": ok(fixture("project-describe")) });
        const current = await run(["project", "show"]);
        expect(current.stdout).toContain("Run `stackit-axi` for the overview");
        const other = await run(["project", "show", "22222222-2222-4222-8222-222222222222"]);
        expect(other.stdout).toContain(
            "Run `stackit-axi context set --project 22222222-2222-4222-8222-222222222222` to use this project",
        );
    });

    it("dns record list points to the zone", async () => {
        fakeStackit({ "dns record-set list": ok(fixture("dns-record-sets")) });
        const { stdout } = await run(["dns", "record", "list", "15151515-0000-4000-8000-000000000001"]);
        expect(stdout).toContain("Run `stackit-axi dns zone show 15151515-0000-4000-8000-000000000001` for the zone");
    });
});

describe("project show wording", () => {
    it("an unknown name is not visible to this login", async () => {
        fakeStackit({ "project list": ok(fixture("projects")) });
        const { stdout, exitCode } = await run(["project", "show", "foo"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("error: no project named 'foo' visible to this login");
        expect(stdout).toContain("code: NOT_FOUND");
    });

    it("a 404 from describe says not found or not visible", async () => {
        fakeStackit({ "project describe": fail("Error: get project: request failed (404): not found") });
        const { stdout } = await run(["project", "show", PROJECT]);
        expect(stdout).toContain(`error: project ${PROJECT} not found or not visible to this login`);
    });

    it("a name resolves through project list", async () => {
        const calls = fakeStackit({
            "project list": ok(fixture("projects")),
            "project describe": ok(fixture("project-describe")),
        });
        const { exitCode } = await run(["project", "show", "Analytics"]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls)[1]?.args.slice(0, 3)).toEqual(["project", "describe", PROJECT]);
    });
});

describe("second review round", () => {
    it("a detached volume points to the volume list", async () => {
        fakeStackit({ "volume describe": ok(fixtureItem("volumes", 2)) });
        const { stdout } = await run(["volume", "show", "dddddddd-0000-4000-8000-000000000003"]);
        expect(stdout).toContain("server: detached");
        expect(stdout).toContain("Run `stackit-axi volume list`");
    });

    it("a 404 on project list says the projects could not be listed", async () => {
        fakeStackit({ "project list": fail("Error: list projects: request failed (404): not found") });
        const { stdout, exitCode } = await run(["project", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("error: projects could not be listed (404)");
        expect(stdout).toContain("Run `stackit-axi auth status`");
        expect(stdout).not.toContain("Run `stackit-axi project list`");
    });

    it("the same for project show <name>", async () => {
        fakeStackit({ "project list": fail("Error: list projects: request failed (404): not found") });
        const { stdout } = await run(["project", "show", "Analytics"]);
        expect(stdout).toContain("error: projects could not be listed (404)");
    });

    it.each(["", "null"])("project show with %j describe output is NOT_FOUND", async (output) => {
        fakeStackit({ "project describe": ok(output) });
        const { stdout, exitCode } = await run(["project", "show", PROJECT]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`error: project ${PROJECT} not found or not visible to this login`);
        expect(stdout).toContain("code: NOT_FOUND");
    });
});
