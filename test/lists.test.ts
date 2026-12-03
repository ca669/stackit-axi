import { describe, expect, it } from "vitest";
import { fakeStackit, fixture, ok, OTHER_PROJECT, PROJECT, resourceCalls, run, useSandbox } from "./helpers.js";

useSandbox();

describe("server list", () => {
    it("shows id, name, status, machine_type sorted by name, with count and status aggregate", async () => {
        const calls = fakeStackit({ "server list": ok(fixture("servers")) });
        const { stdout, exitCode } = await run(["server", "list"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "count: 3",
                "status: 2 ACTIVE; 1 INACTIVE",
                "servers[3]{id,name,status,machine_type}:",
                "  aaaaaaaa-0000-4000-8000-000000000003,api-1,ACTIVE,g1.4",
                "  aaaaaaaa-0000-4000-8000-000000000001,web-1,ACTIVE,g1.2",
                "  aaaaaaaa-0000-4000-8000-000000000002,worker-1,INACTIVE,c1.2",
                "help[1]:",
                "  - Run `stackit-axi server show <id|name>` for details",
                "",
            ].join("\n"),
        );
        const [call] = resourceCalls(calls);
        expect(call?.bin).toBe("stackit");
        expect(call?.args).toEqual([
            "server",
            "list",
            "-o",
            "json",
            "--verbosity",
            "error",
            "-p",
            PROJECT,
            "--region",
            "eu01",
        ]);
        expect(call?.options.timeoutMs).toBe(60_000);
    });

    it("caps rows with --limit, keeps aggregates over all items and hints the full list", async () => {
        fakeStackit({ "server list": ok(fixture("servers")) });
        const { stdout } = await run(["server", "list", "--limit", "1"]);
        expect(stdout).toContain("count: 1 of 3 total");
        expect(stdout).toContain("status: 2 ACTIVE; 1 INACTIVE");
        expect(stdout).toContain("servers[1]{id,name,status,machine_type}:");
        expect(stdout).toContain("Run `stackit-axi server list --limit 3` for all 3");
    });

    it("carries --project and --region into help lines and the stackit argv", async () => {
        const calls = fakeStackit({ "server list": ok(fixture("servers")) });
        const { stdout } = await run([
            "server",
            "list",
            "--project",
            OTHER_PROJECT,
            "--region",
            "eu02",
            "--limit",
            "2",
        ]);
        expect(stdout).toContain(
            `Run \`stackit-axi server list --limit 3 --project ${OTHER_PROJECT} --region eu02\` for all 3`,
        );
        expect(stdout).toContain(
            `Run \`stackit-axi server show <id|name> --project ${OTHER_PROJECT} --region eu02\` for details`,
        );
        expect(resourceCalls(calls)[0]?.args.slice(-4)).toEqual(["-p", OTHER_PROJECT, "--region", "eu02"]);
        // Both values came from flags: the stackit CLI config was never read.
        expect(calls.map((c) => c.command)).toEqual(["server list"]);
    });

    it("prints complete objects with --full but never the user data", async () => {
        fakeStackit({ "server list": ok(fixture("servers")) });
        const { stdout } = await run(["server", "list", "--full"]);
        expect(stdout).toContain("machineType: g1.2");
        expect(stdout).toContain('userData: "present (44 chars, not shown)"');
        expect(stdout).not.toContain("I2Nsb3VkLWNvbmZpZwpwYXNzd29yZDogaHVudGVyMg==");
    });

    it("treats empty stdout as a definitive empty state with exit 0", async () => {
        fakeStackit({ "server list": { stdout: "", stderr: "No servers found for project", exitCode: 0 } });
        const { stdout, exitCode } = await run(["server", "list"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                `servers: 0 servers in project ${PROJECT} (eu01)`,
                "help[1]:",
                "  - Run `stackit-axi context` to check which project and region are in use",
                "",
            ].join("\n"),
        );
    });

    it("prints JSON with --json anywhere in the argv", async () => {
        fakeStackit({ "server list": ok(fixture("servers")) });
        const { stdout } = await run(["server", "--json", "list", "--limit", "1"]);
        const parsed = JSON.parse(stdout) as Record<string, unknown>;
        expect(parsed).toEqual({
            count: "1 of 3 total",
            status: "2 ACTIVE; 1 INACTIVE",
            servers: [
                { id: "aaaaaaaa-0000-4000-8000-000000000003", name: "api-1", status: "ACTIVE", machine_type: "g1.4" },
            ],
            help: [
                "Run `stackit-axi server list --limit 3` for all 3",
                "Run `stackit-axi server show <id|name>` for details",
            ],
        });
    });
});

describe("other lists", () => {
    it("volume list shows size, attachment and totals", async () => {
        fakeStackit({ "volume list": ok(fixture("volumes")) });
        const { stdout } = await run(["volume", "list"]);
        expect(stdout).toContain("total_gb: 620");
        expect(stdout).toContain("attachment: 2 attached; 1 detached");
        expect(stdout).toContain("volumes[3]{id,name,size_gb,server}:");
        expect(stdout).toContain('  dddddddd-0000-4000-8000-000000000001,"-",20,aaaaaaaa-0000-4000-8000-000000000001');
        expect(stdout).toContain("  dddddddd-0000-4000-8000-000000000003,archive,500,detached");
    });

    it("network list joins the IPv4 prefixes", async () => {
        fakeStackit({ "network list": ok(fixture("networks")) });
        const { stdout } = await run(["network", "list"]);
        expect(stdout).toContain("networks[1]{id,name,prefixes,status}:");
        expect(stdout).toContain('bbbbbbbb-0000-4000-8000-000000000001,backend,"10.0.0.0/24, 10.0.1.0/24",CREATED');
    });

    it("public-ip list counts unassigned IPs and sorts by IP", async () => {
        fakeStackit({ "public-ip list": ok(fixture("public-ips")) });
        const { stdout } = await run(["public-ip", "list"]);
        expect(stdout).toContain("unassigned: 1");
        expect(stdout).toContain(
            [
                "public_ips[2]{id,ip,attached_to}:",
                "  12121212-0000-4000-8000-000000000001,193.148.160.10,ffffffff-0000-4000-8000-000000000001",
                "  12121212-0000-4000-8000-000000000002,193.148.160.20,unassigned",
            ].join("\n"),
        );
        expect(stdout).toContain("Run `stackit-axi public-ip show <id>` for details");
    });

    it("security-group list counts rules", async () => {
        fakeStackit({ "security-group list": ok(fixture("security-groups")) });
        const { stdout } = await run(["security-group", "list"]);
        expect(stdout).toContain("security_groups[2]{id,name,rules,stateful}:");
        expect(stdout).toContain("  cccccccc-0000-4000-8000-000000000001,default,3,true");
    });

    it("ske list wraps `stackit ske cluster list`", async () => {
        const calls = fakeStackit({ "ske cluster list": ok(fixture("ske-clusters")) });
        const { stdout } = await run(["ske", "list"]);
        expect(stdout).toContain("clusters[1]{name,state,version,nodepools}:");
        expect(stdout).toContain("  prod-cluster,STATE_HEALTHY,1.31.4,1");
        expect(stdout).toContain("Run `stackit-axi ske show <cluster-name>` for details");
        expect(resourceCalls(calls)[0]?.args.slice(0, 3)).toEqual(["ske", "cluster", "list"]);
    });

    it("postgresflex list shows id, name, state (v1 models)", async () => {
        fakeStackit({ "postgresflex instance list": ok(fixture("postgresflex-instances")) });
        const { stdout } = await run(["postgresflex", "list"]);
        expect(stdout).toContain("instances[2]{id,name,state}:");
        expect(stdout).toContain("  14141414-0000-4000-8000-000000000002,analytics-db,Progressing");
    });

    it("postgresflex list shows id, name, state (v3 models)", async () => {
        fakeStackit({ "postgresflex instance list": ok(fixture("postgresflex-instances-v3")) });
        const { stdout } = await run(["postgresflex", "list"]);
        expect(stdout).toContain("instances[2]{id,name,state}:");
        expect(stdout).toContain("  14141414-0000-4000-8000-000000000003,billing-db,READY");
        expect(stdout).toContain("  14141414-0000-4000-8000-000000000004,reports-db,PROGRESSING");
    });

    it("postgresflex list claims no total when the stackit CLI cap of 100 is reached", async () => {
        const items = Array.from({ length: 100 }, (_, n) => ({
            id: `14141414-0000-4000-8000-${String(n).padStart(12, "0")}`,
            isDeletable: true,
            name: `db-${String(n).padStart(3, "0")}`,
            state: "READY",
        }));
        fakeStackit({ "postgresflex instance list": ok(JSON.stringify(items)) });
        const { stdout } = await run(["postgresflex", "list"]);
        expect(stdout).toContain("count: 50\n");
        expect(stdout).toContain("cap: the stackit CLI returns at most 100 PostgreSQL Flex instances; more may exist");
        expect(stdout).not.toContain("total");
        expect(stdout).not.toContain("for all");
        expect(stdout).toContain("--limit 100");
        expect(stdout).toContain("for the first 100");
    });

    it("postgresflex list with `[]` gives the definitive empty state", async () => {
        fakeStackit({ "postgresflex instance list": ok("[]") });
        const { stdout } = await run(["postgresflex", "list"]);
        expect(stdout).toContain("0 instances");
    });

    it("dns zone list shows dns name, state and record count", async () => {
        fakeStackit({ "dns zone list": ok(fixture("dns-zones")) });
        const { stdout } = await run(["dns", "zone", "list"]);
        expect(stdout).toContain("zones[1]{id,dns_name,state,records}:");
        expect(stdout).toContain("  15151515-0000-4000-8000-000000000001,example.com,CREATE_SUCCEEDED,4");
    });

    it("object-storage list shows buckets by name", async () => {
        fakeStackit({ "object-storage bucket list": ok(fixture("buckets")) });
        const { stdout } = await run(["object-storage", "list"]);
        expect(stdout).toContain("buckets[2]{name,region,url}:");
        expect(stdout).toContain('  assets,eu01,"https://assets.object.storage.eu01.onstackit.cloud"');
    });

    it("secrets-manager list shows the secret count and never the poison keys, also with --full", async () => {
        fakeStackit({ "secrets-manager instance list": ok(fixture("secrets-manager-instances")) });
        const { stdout } = await run(["secrets-manager", "list"]);
        expect(stdout).toContain("instances[1]{id,name,state,secrets}:");
        expect(stdout).toContain("  18181818-0000-4000-8000-000000000001,app-secrets,active,7");
        const full = await run(["secrets-manager", "list", "--full"]);
        expect(full.stdout).toContain("app-secrets,active,7,kv-v2");
        expect(full.stdout).not.toMatch(/poison|password/);
    });

    it("project list needs no project and marks the current one", async () => {
        const calls = fakeStackit({ "project list": ok(fixture("projects")) });
        const { stdout, exitCode } = await run(["project", "list"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(`current_project: ${PROJECT} (stackit-cli)`);
        expect(stdout).toContain("projects[2]{id,name,state,parent}:");
        expect(stdout).toContain(`  ${PROJECT},Analytics,ACTIVE,99999999-9999-4999-8999-999999999999`);
        expect(stdout).toContain("Run `stackit-axi context set --project <project-id>` to use a project");
        const call = resourceCalls(calls)[0];
        expect(call?.args).toEqual(["project", "list", "-o", "json", "--verbosity", "error", "--region", "eu01"]);
    });

    it("dns record list resolves the zone by DNS name and lists record sets", async () => {
        const calls = fakeStackit({
            "dns zone list": ok(fixture("dns-zones")),
            "dns record-set list": ok(fixture("dns-record-sets")),
        });
        const { stdout } = await run(["dns", "record", "list", "example.com."]);
        expect(stdout).toContain("records[3]{name,type,ttl,records}:");
        expect(stdout).toContain('  example.com.,MX,3600,"10 mx1.example.com., 20 mx2.example.com."');
        const recordCall = calls.find((c) => c.command === "dns record-set list");
        expect(recordCall?.args.slice(0, 5)).toEqual([
            "dns",
            "record-set",
            "list",
            "--zone-id",
            "15151515-0000-4000-8000-000000000001",
        ]);
    });

    it("dns record list prints an empty state for a zone without record sets", async () => {
        fakeStackit({ "dns record-set list": ok("") });
        const { stdout, exitCode } = await run(["dns", "record", "list", "15151515-0000-4000-8000-000000000001"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("records: 0 record sets in zone 15151515-0000-4000-8000-000000000001");
    });

    it("accepts an {items: [...]} wrapper defensively", async () => {
        fakeStackit({ "network list": ok(JSON.stringify({ items: JSON.parse(fixture("networks")) as unknown })) });
        const { stdout } = await run(["network", "list"]);
        expect(stdout).toContain("count: 1");
    });
});
