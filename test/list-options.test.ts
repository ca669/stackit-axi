import { describe, expect, it } from "vitest";
import { fakeStackit, fixture, ok, PROJECT, resourceCalls, run, useSandbox } from "./helpers.js";

useSandbox();

function servers(count: number): string {
    return JSON.stringify(
        Array.from({ length: count }, (_, i) => ({
            id: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, "0")}`,
            name: `srv-${String(i).padStart(4, "0")}`,
            status: "ACTIVE",
            machineType: "g1.1",
        })),
    );
}

describe("--limit hint", () => {
    it("says the list is capped instead of hinting when --limit is already 1000", async () => {
        fakeStackit({ "server list": ok(servers(1001)) });
        const { stdout } = await run(["server", "list", "--limit", "1000"]);
        expect(stdout).toContain("count: list capped at 1000 of 1001");
        expect(stdout).not.toContain("--limit 1000`");
        expect(stdout).toContain("Run `stackit-axi server show <id|name>` for details");
    });

    it("hints the first 1000 when there are more than 1000", async () => {
        fakeStackit({ "server list": ok(servers(1001)) });
        const { stdout } = await run(["server", "list"]);
        expect(stdout).toContain("count: 50 of 1001 total");
        expect(stdout).toContain("Run `stackit-axi server list --limit 1000` for the first 1000");
    });

    it("carries --full and --fields into the hint", async () => {
        fakeStackit({ "server list": ok(fixture("servers")) });
        const full = await run(["server", "list", "--limit", "1", "--full"]);
        expect(full.stdout).toContain("Run `stackit-axi server list --limit 3 --full` for all 3");
        const fields = await run(["server", "list", "--limit", "1", "--fields", "powerStatus,labels"]);
        expect(fields.stdout).toContain(
            "Run `stackit-axi server list --limit 3 --fields powerStatus,labels` for all 3",
        );
    });

    it("--all gets a targeted hint with the value", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["server", "list", "--all"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("--all is not supported here; use --limit 1000 instead");
        expect(calls).toEqual([]);
    });
});

describe("--fields", () => {
    it("adds the named top-level fields to the default row, in the requested order", async () => {
        fakeStackit({ "server list": ok(fixture("servers")) });
        const { stdout, exitCode } = await run(["server", "list", "--fields", "powerStatus,availabilityZone"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("servers[3]{id,name,status,machine_type,powerStatus,availabilityZone}:");
        expect(stdout).toContain("  aaaaaaaa-0000-4000-8000-000000000002,worker-1,INACTIVE,c1.2,STOPPED,eu01-1");
    });

    it("allows objects and arrays", async () => {
        fakeStackit({ "server list": ok(fixture("servers")) });
        const { stdout } = await run(["server", "list", "--fields", "labels", "--json"]);
        const parsed = JSON.parse(stdout) as { servers: { labels: unknown }[] };
        expect(parsed.servers[0]?.labels).toEqual({ env: "prod" });
    });

    it("rejects unknown fields with the available ones, also on an empty list and before any call", async () => {
        const calls = fakeStackit({ "server list": ok("") });
        const { stdout, exitCode } = await run(["server", "list", "--fields", "nope"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("unknown field: nope");
        expect(stdout).toContain("available --fields for `stackit-axi server list`: affinityGroup, availabilityZone");
        expect(calls).toEqual([]);
    });

    it("never offers server userData", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["server", "list", "--fields", "userData"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("unknown field: userData");
        expect(stdout.split("available --fields")[1]).not.toContain("userData");
        expect(calls).toEqual([]);
    });

    it("offers only whitelisted Secrets Manager keys and reads them from the whitelist", async () => {
        fakeStackit({ "secrets-manager instance list": ok(fixture("secrets-manager-instances")) });
        const bad = await run(["secrets-manager", "list", "--fields", "password"]);
        expect(bad.exitCode).toBe(2);
        const { stdout } = await run(["secrets-manager", "list", "--fields", "kmsKey,apiUrl"]);
        expect(stdout).toContain("kmsKey{keyId,keyRingId,keyVersion,serviceAccountEmail},apiUrl}:");
        expect(stdout).toContain("k1,ring1,1,sa@example.com");
        expect(stdout).not.toMatch(/poison|password/);
    });

    it("cannot be combined with --full", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["server", "list", "--fields", "labels", "--full"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("--fields and --full cannot be combined");
        expect(calls).toEqual([]);
    });

    it("offers Secrets Manager acls through the whitelist ({id, cidr} only)", async () => {
        fakeStackit({ "secrets-manager instance list": ok(`[${fixture("secrets-manager-describe")}]`) });
        const { stdout, exitCode } = await run(["secrets-manager", "list", "--fields", "acls", "--json"]);
        expect(exitCode).toBe(0);
        const parsed = JSON.parse(stdout) as { instances: { acls: unknown }[] };
        expect(parsed.instances[0]?.acls).toEqual([{ id: "19191919-0000-4000-8000-000000000001", cidr: "10.0.0.0/8" }]);
        expect(stdout).not.toMatch(/poison|password/);
    });

    it("--full on lists never truncates", async () => {
        const long = "y".repeat(1500);
        fakeStackit({
            "volume list": ok(
                JSON.stringify([{ id: "dddddddd-0000-4000-8000-000000000009", name: "v", description: long }]),
            ),
        });
        const full = await run(["volume", "list", "--full"]);
        expect(full.stdout).toContain(long);
    });

    it("works for dns record list and project list", async () => {
        fakeStackit({
            "dns record-set list": ok(fixture("dns-record-sets")),
            "project list": ok(fixture("projects")),
        });
        const records = await run([
            "dns",
            "record",
            "list",
            "15151515-0000-4000-8000-000000000001",
            "--fields",
            "state",
        ]);
        expect(records.stdout).toContain("records[3]{name,type,ttl,records,state}:");
        const projects = await run(["project", "list", "--fields", "containerId"]);
        expect(projects.stdout).toContain("projects[2]{id,name,state,parent,containerId}:");
    });
});

describe("sorting, matching and quoting", () => {
    it("sorts public IPs numerically by octet", async () => {
        fakeStackit({
            "public-ip list": ok(
                JSON.stringify([
                    { id: "12121212-0000-4000-8000-000000000001", ip: "10.0.0.100" },
                    { id: "12121212-0000-4000-8000-000000000002", ip: "10.0.0.20" },
                    { id: "12121212-0000-4000-8000-000000000003", ip: "9.0.0.1" },
                ]),
            ),
        });
        const { stdout } = await run(["public-ip", "list"]);
        const ips = stdout
            .split("\n")
            .filter((l) => l.startsWith("  12121212"))
            .map((l) => l.split(",")[1]);
        expect(ips).toEqual(["9.0.0.1", "10.0.0.20", "10.0.0.100"]);
    });

    it("matches DNS zones case-insensitively", async () => {
        const calls = fakeStackit({
            "dns zone list": ok(fixture("dns-zones")),
            "dns zone describe": ok(fixture("dns-zone-describe")),
        });
        const { exitCode } = await run(["dns", "zone", "show", "Example.COM."]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["dns zone list", "dns zone describe"]);
    });

    it("shell-quotes refs in help lines (a zone name with a space)", async () => {
        const zones = JSON.parse(fixture("dns-zones")) as Record<string, unknown>[];
        const spaced = zones.map((z) => ({ ...z, name: "my zone" }));
        fakeStackit({
            "dns zone list": ok(JSON.stringify(spaced)),
            "dns record-set list": ok(fixture("dns-record-sets")),
        });
        const { stdout } = await run(["dns", "record", "list", "my zone", "--limit", "1"]);
        expect(stdout).toContain("Run `stackit-axi dns record list 'my zone' --limit 3` for all 3");
        expect(stdout).toContain("Run `stackit-axi dns zone show 'my zone'` for the zone");
    });

    it("treats `null` stdout (a Go nil slice) as an empty list", async () => {
        fakeStackit({ "volume list": ok("null\n") });
        const { stdout, exitCode } = await run(["volume", "list"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain(`volumes: 0 volumes in project ${PROJECT} (eu01)`);
    });
});
