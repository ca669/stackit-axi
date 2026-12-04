import { describe, expect, it } from "vitest";
import {
    fail,
    fakeStackit,
    fixture,
    ok,
    PROJECT,
    resourceCalls,
    run,
    TAIL,
    useSandbox,
    writeCalls,
} from "./helpers.js";

useSandbox();

const ZONE = "15151515-0000-4000-8000-000000000001";
const WWW_SET = "16161616-0000-4000-8000-743016876433";
const MX_SET = "16161616-0000-4000-8000-667333490231";

const READ = { "dns zone list": ok(fixture("dns-zones")), "dns record-set list": ok(fixture("dns-record-sets")) };

function recordSets(...sets: Record<string, unknown>[]): ReturnType<typeof ok> {
    return ok(JSON.stringify(sets));
}

function set(name: string, type: string, contents: string[], extra: Record<string, unknown> = {}) {
    return {
        id: "16161616-0000-4000-8000-000000000999",
        name,
        type,
        ttl: 300,
        comment: "",
        records: contents.map((content) => ({ content })),
        ...extra,
    };
}

describe("dns record create", () => {
    it("previews without a write call and replaces the zone with its ID in the rerun line", async () => {
        const calls = fakeStackit({ ...READ, "dns record-set list": recordSets() });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "a",
            "--record",
            "192.0.2.10",
        ]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["dns zone list", "dns record-set list"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  record: www.example.com. A",
                "  values: 192.0.2.10",
                "  ttl: zone default (3600)",
                "  effect: creates the record set",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi dns record create ${ZONE} www a --record 192.0.2.10 --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("--confirm runs the exact argv, de-duplicates values and reads the id from rrset", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(),
            "dns record-set create": ok(JSON.stringify({ rrset: { id: WWW_SET }, message: "ok" })),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.10",
            "--record",
            " 192.0.2.10 ",
            "--record",
            "192.0.2.11",
            "--ttl",
            "300",
            "--comment",
            "web",
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            [
                "dns",
                "record-set",
                "create",
                "--zone-id",
                ZONE,
                "--name",
                "www",
                "--type",
                "A",
                "--record",
                "192.0.2.10",
                "--record",
                "192.0.2.11",
                "--ttl",
                "300",
                "--comment",
                "web",
                "--assume-yes",
                "--async=false",
                ...TAIL,
            ],
        ]);
        expect(resourceCalls(calls).find((c) => c.command === "dns record-set create")?.options.timeoutMs).toBe(
            630_000,
        );
        expect(stdout).toBe(
            [
                "record: www.example.com. A",
                `id: ${WWW_SET}`,
                "result: create done",
                "help[1]:",
                "  - Run `stackit-axi dns record list example.com`",
                "",
            ].join("\n"),
        );
    });

    it("--no-wait passes --async", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(),
            "dns record-set create": ok(JSON.stringify({ rrset: { id: WWW_SET } })),
        });
        const { stdout } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.10",
            "--confirm",
            "--no-wait",
        ]);
        expect(writeCalls(calls)[0]).toContain("--async");
        expect(stdout).toContain("result: create requested (not waited)");
    });

    it.each([
        ["@", "example.com", "example.com."],
        ["example.com", "example.com", "example.com."],
        ["EXAMPLE.com.", "example.com", "example.com."],
        ["www.example.com", "www", "www.example.com."],
        ["WWW.Example.com.", "WWW", "WWW.example.com."],
        ["a.b", "a.b", "a.b.example.com."],
    ])("normalises the name %s", async (name, apiName, fqdn) => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(),
            "dns record-set create": ok(JSON.stringify({ rrset: { id: WWW_SET } })),
        });
        const { stdout } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            name,
            "TXT",
            "--record",
            "hello",
            "--confirm",
        ]);
        expect(writeCalls(calls)[0]?.slice(5, 7)).toEqual(["--name", apiName]);
        expect(stdout).toContain(`record: ${fqdn} TXT`);
    });

    it("refuses a name outside the zone", async () => {
        const calls = fakeStackit(READ);
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www.other.org.",
            "A",
            "--record",
            "192.0.2.10",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("www.other.org. is not in zone example.com");
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each([".www", "a b", ".www.example.com", "a b.example.com."])(
        "refuses the invalid relative name '%s'",
        async (name) => {
            fakeStackit(READ);
            const { stdout, exitCode } = await run([
                "dns",
                "record",
                "create",
                "example.com",
                name,
                "A",
                "--record",
                "192.0.2.10",
            ]);
            expect(exitCode).toBe(2);
            expect(stdout).toContain(`invalid record name '${name}'`);
        },
    );

    it("refuses a record name starting with '-' before any call", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "--record",
            "192.0.2.10",
            "example.com",
            "--",
            "-www",
            "A",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("record name may not start with '-'");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("refuses SOA below the apex", async () => {
        fakeStackit(READ);
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "SOA",
            "--record",
            "x",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("SOA records exist only at the zone apex, where StackIT DNS manages them");
    });

    it.each(["DELETE_SUCCEEDED", "DELETING", "DELETE_PENDING"])(
        "treats a record set in state %s as absent",
        async (state) => {
            fakeStackit({
                ...READ,
                "dns record-set list": recordSets(set("www.example.com.", "A", ["192.0.2.10"], { state })),
            });
            const { stdout, exitCode } = await run([
                "dns",
                "record",
                "create",
                "example.com",
                "www",
                "A",
                "--record",
                "192.0.2.10",
            ]);
            expect(exitCode).toBe(0);
            expect(stdout).toContain("  effect: creates the record set");
        },
    );

    it("treats a record set in state DELETE_FAILED as existing", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("www.example.com.", "A", ["192.0.2.10"], { state: "DELETE_FAILED" })),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.10",
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("result: already exists (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("is a no-op for a long TXT value stored in multi-string form", async () => {
        const long = `${"a".repeat(255)}${"b".repeat(45)}`;
        const stored = `"${"a".repeat(255)}" "${"b".repeat(45)}"`;
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", [stored])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "txt",
            "TXT",
            "--record",
            long,
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("result: already exists (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each(["SOA", "ns"])("refuses %s at the apex", async (type) => {
        const calls = fakeStackit(READ);
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "@",
            type,
            "--record",
            "x.example.com.",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(`${type.toUpperCase()} at the zone apex is managed by StackIT DNS`);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["dns zone list"]);
    });

    it("allows NS below the apex", async () => {
        fakeStackit({ ...READ, "dns record-set list": recordSets() });
        const { exitCode, stdout } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "sub",
            "NS",
            "--record",
            "ns.example.net.",
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("record: sub.example.com. NS");
    });

    it("refuses an unsupported type, a missing --record and a bad ttl", async () => {
        fakeStackit(READ);
        const type = await run(["dns", "record", "create", "example.com", "www", "BOGUS", "--record", "x"]);
        expect(type.exitCode).toBe(2);
        expect(type.stdout).toContain("unsupported record type 'BOGUS'");
        const none = await run(["dns", "record", "create", "example.com", "www", "A"]);
        expect(none.stdout).toContain("--record is required");
        const ttl = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "1.2.3.4",
            "--ttl",
            "59",
        ]);
        expect(ttl.stdout).toContain("--ttl must be between 60 and 2147483647, got 59");
    });

    it("refuses a CNAME with two values", async () => {
        const calls = fakeStackit(READ);
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "CNAME",
            "--record",
            "a.example.com.",
            "--record",
            "b.example.com.",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("a CNAME record set takes exactly one --record value");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("CSV-quotes a TXT value with a comma and a quote in the exact argv", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(),
            "dns record-set create": ok(JSON.stringify({ rrset: { id: WWW_SET } })),
        });
        await run([
            "dns",
            "record",
            "create",
            "example.com",
            "txt",
            "TXT",
            "--record",
            'v=1, say "hi"',
            "--record",
            "plain",
            "--confirm",
        ]);
        expect(writeCalls(calls)[0]).toEqual([
            "dns",
            "record-set",
            "create",
            "--zone-id",
            ZONE,
            "--name",
            "txt",
            "--type",
            "TXT",
            "--record",
            '"v=1, say ""hi"""',
            "--record",
            "plain",
            "--assume-yes",
            "--async=false",
            ...TAIL,
        ]);
    });

    it("is a no-op when the record set exists with the same values, order and TXT quotes aside", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", ['"hello"', "other"])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "txt",
            "TXT",
            "--record",
            "other",
            "--record",
            "hello",
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "record: txt.example.com. TXT",
                'values: "\\"hello\\" | other"',
                "result: already exists (no-op)",
                "help[1]:",
                "  - Run `stackit-axi dns record list example.com`",
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("matches the existing record set case-insensitively and checks ttl and comment when given", async () => {
        fakeStackit({ ...READ, "dns record-set list": recordSets(set("WWW.Example.com.", "A", ["192.0.2.10"])) });
        const same = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.10",
            "--ttl",
            "300",
        ]);
        expect(same.stdout).toContain("already exists (no-op)");
        const other = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.10",
            "--ttl",
            "600",
        ]);
        expect(other.exitCode).toBe(2);
    });

    it("a different existing record set is a usage error with the update command", async () => {
        const calls = fakeStackit(READ);
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.99",
            "--ttl",
            "120",
            "--confirm",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("www.example.com. A already exists with 193.148.160.10");
        expect(stdout).toContain(
            "Run `stackit-axi dns record update example.com www A --record 192.0.2.99 --ttl 120` to change it",
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("a DNS 400 with a message body is a validation error", async () => {
        fakeStackit({
            ...READ,
            "dns record-set list": recordSets(),
            "dns record-set create": fail(
                'Error: dns record-set create: 400 Bad Request, status code 400, Body: {"message":"invalid record content"}',
            ),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "nope",
            "--confirm",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("StackIT rejected the request (400): invalid record content");
    });

    it("a timed-out run is TIMEOUT with the record list help", async () => {
        fakeStackit({
            ...READ,
            "dns record-set list": recordSets(),
            "dns record-set create": { stdout: "", stderr: "", exitCode: null, timedOut: true },
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "1.2.3.4",
            "--confirm",
            "--wait",
            "30",
        ]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: TIMEOUT");
        expect(stdout).toContain("  - Run `stackit-axi dns record list example.com` to check the state");
    });

    it("resolves a zone given by ID with a describe call", async () => {
        const calls = fakeStackit({
            "dns zone describe": ok(fixture("dns-zone-describe")),
            "dns record-set list": recordSets(),
        });
        const { exitCode } = await run(["dns", "record", "create", ZONE, "www", "A", "--record", "1.2.3.4"]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["dns zone describe", "dns record-set list"]);
    });

    it("an ambiguous zone name is a usage error", async () => {
        const zones = JSON.parse(fixture("dns-zones")) as Record<string, unknown>[];
        const twin = { ...zones[0], id: "15151515-0000-4000-8000-000000000002" };
        fakeStackit({ "dns zone list": ok(JSON.stringify([zones[0], twin])) });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "1.2.3.4",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("2 zones match 'example.com' - use an ID");
    });
});

describe("dns record update", () => {
    const existing = recordSets(set("www.example.com.", "A", ["192.0.2.10"], { id: WWW_SET }));

    it("needs at least one of --record, --ttl, --comment", async () => {
        const calls = fakeStackit(READ);
        const { stdout, exitCode } = await run(["dns", "record", "update", "example.com", "www", "A"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("nothing to change");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("an unknown record set is NOT_FOUND with the create command", async () => {
        fakeStackit({ ...READ, "dns record-set list": recordSets() });
        const { stdout, exitCode } = await run(["dns", "record", "update", "example.com", "www", "A", "--ttl", "120"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: NOT_FOUND");
        expect(stdout).toContain("Run `stackit-axi dns record create example.com www A --record <value>` to create it");
    });

    it("is a no-op when nothing changes", async () => {
        const calls = fakeStackit({ ...READ, "dns record-set list": existing });
        const { stdout } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.10",
            "--ttl",
            "300",
            "--confirm",
        ]);
        expect(stdout).toBe(
            [
                "record: www.example.com. A",
                `id: ${WWW_SET}`,
                "result: already up to date (no-op)",
                "help[1]:",
                "  - Run `stackit-axi dns record list example.com`",
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("previews old and new values and only the changed ttl", async () => {
        const calls = fakeStackit({ ...READ, "dns record-set list": existing });
        const { stdout } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.20",
            "--ttl",
            "600",
            "--comment",
            "c",
        ]);
        expect(writeCalls(calls)).toEqual([]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  record: www.example.com. A",
                `  id: ${WWW_SET}`,
                "  values: 192.0.2.10 -> 192.0.2.20",
                "  ttl: 300 -> 600",
                '  comment: "- -> c"',
                "  effect: replaces the record set's values",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi dns record update ${ZONE} www A --record 192.0.2.20 --ttl 600 --comment c --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("shows the values and replaces them only when they change", async () => {
        fakeStackit({ ...READ, "dns record-set list": existing });
        const { stdout } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.10",
            "--ttl",
            "600",
        ]);
        expect(stdout).not.toContain("values:");
        expect(stdout).toContain("  ttl: 300 -> 600");
        expect(stdout).toContain("effect: updates the record set");
    });

    it("detects an unchanged long TXT value in multi-string form", async () => {
        const stored = `"${"a".repeat(255)}" "${"b".repeat(10)}"`;
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", [stored])),
        });
        const { stdout } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "txt",
            "TXT",
            "--record",
            `${"a".repeat(255)}${"b".repeat(10)}`,
            "--confirm",
        ]);
        expect(stdout).toContain("result: already up to date (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses to send a stored long TXT value back as given", async () => {
        const stored = "a".repeat(300);
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", [stored])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "txt",
            "TXT",
            "--record",
            stored,
            "--record",
            "other",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(
            "txt.example.com. TXT holds a TXT value over 255 bytes; update it with all values given as unquoted text, or delete the whole record set",
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each(["create", "update"])(
        "refuses a user multi-string TXT value over 255 bytes on %s, before any call",
        async (action) => {
            const calls = fakeStackit({});
            const { stdout, exitCode } = await run([
                "dns",
                "record",
                action,
                "example.com",
                "txt",
                "TXT",
                "--record",
                `"${"a".repeat(255)}" "${"b".repeat(10)}"`,
                "--confirm",
            ]);
            expect(exitCode).toBe(2);
            expect(stdout).toContain("TXT value in quoted form over 255 bytes; give the text unquoted");
            expect(resourceCalls(calls)).toEqual([]);
        },
    );

    it.each(["create", "update"])("refuses a TXT value over 4049 bytes on %s, before any call", async (action) => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            action,
            "example.com",
            "txt",
            "TXT",
            "--record",
            "a".repeat(4050),
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("over the stackit CLI limit of 4049 bytes");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("counts a non-ASCII TXT value by bytes: 200 characters of 2 bytes are long", async () => {
        const stored = "é".repeat(200);
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", [stored])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "txt",
            "TXT",
            "--record",
            stored,
            "--record",
            "other",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("holds a TXT value over 255 bytes");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("sends a short stored multi-string TXT value back unchanged on a partial delete", async () => {
        const stored = '"a" "b"';
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", [stored, "gone"], { id: WWW_SET })),
            "dns record-set update": ok(""),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "delete",
            "example.com",
            "txt",
            "TXT",
            "--record",
            "gone",
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("result: removed 1 value(s)");
        expect(writeCalls(calls)[0]).toContain('"""a"" ""b"""');
    });

    it("compares a TXT value whose 255-byte split cut a multi-byte character with the plain text", async () => {
        const plain = `${"a".repeat(253)}€${"b".repeat(44)}`;
        const stored = `"${"a".repeat(253)}\\xe2\\x82" "\\xac${"b".repeat(44)}"`;
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", [stored])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "txt",
            "TXT",
            "--record",
            plain,
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("result: already exists (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each([
        ["AAAA", "2001:DB8::1", "2001:db8::1"],
        ["CNAME", "Target.Example.com", "target.example.com."],
        ["MX", "10 Mail.example.com", "10  mail.example.com."],
    ])("create of %s %s is a no-op against the stored %s", async (type, given, stored) => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("www.example.com.", type, [stored])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            type,
            "--record",
            given,
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("result: already exists (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("delete by value removes the stored CNAME target with a trailing dot, sending the stored text", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(
                set("www.example.com.", "CNAME", ["target.example.com."], { id: WWW_SET }),
            ),
            "dns record-set delete": ok(""),
        });
        const { stdout } = await run([
            "dns",
            "record",
            "delete",
            "example.com",
            "www",
            "CNAME",
            "--record",
            "target.example.com",
            "--confirm",
        ]);
        expect(writeCalls(calls)[0]?.slice(0, 4)).toEqual(["dns", "record-set", "delete", WWW_SET]);
        expect(stdout).toContain("result: record set deleted");
    });

    it("a ttl-only update says it updates the record set", async () => {
        fakeStackit({ ...READ, "dns record-set list": existing });
        const { stdout } = await run(["dns", "record", "update", "example.com", "www", "A", "--ttl", "600"]);
        expect(stdout).toContain("effect: updates the record set");
        expect(stdout).not.toContain("values:");
    });

    it("--confirm runs the exact argv", async () => {
        const calls = fakeStackit({ ...READ, "dns record-set list": existing, "dns record-set update": ok("") });
        const { stdout } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.20",
            "--ttl",
            "600",
            "--confirm",
            "--no-wait",
        ]);
        expect(writeCalls(calls)).toEqual([
            [
                "dns",
                "record-set",
                "update",
                WWW_SET,
                "--zone-id",
                ZONE,
                "--record",
                "192.0.2.20",
                "--ttl",
                "600",
                "--assume-yes",
                "--async",
                ...TAIL,
            ],
        ]);
        expect(stdout).toContain("result: update requested (not waited)");
    });

    it("a DNS 409 with a detail body is a conflict", async () => {
        fakeStackit({
            ...READ,
            "dns record-set list": existing,
            "dns record-set update": fail(
                'Error: dns record-set update: 409 Conflict, status code 409, Body: {"detail":"zone is busy"}',
            ),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "www",
            "A",
            "--ttl",
            "600",
            "--confirm",
        ]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("conflict (409): zone is busy");
    });
});

describe("dns record delete", () => {
    it("is a no-op without a record set", async () => {
        const calls = fakeStackit({ ...READ, "dns record-set list": recordSets() });
        const { stdout } = await run(["dns", "record", "delete", "example.com", "www", "A", "--confirm"]);
        expect(stdout).toBe(["record: www.example.com. A", "result: no such record set (no-op)", ""].join("\n"));
        expect(writeCalls(calls)).toEqual([]);
    });

    it("is a no-op when none of the values are present", async () => {
        const calls = fakeStackit(READ);
        const { stdout } = await run([
            "dns",
            "record",
            "delete",
            "example.com",
            "www",
            "A",
            "--record",
            "9.9.9.9",
            "--confirm",
        ]);
        expect(stdout).toContain("result: none of these values are present (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("previews the whole-set delete", async () => {
        const calls = fakeStackit(READ);
        const { stdout } = await run(["dns", "record", "delete", "example.com", "www", "A"]);
        expect(writeCalls(calls)).toEqual([]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  record: www.example.com. A",
                `  id: ${WWW_SET}`,
                "  remove: 193.148.160.10",
                "  effect: deletes the whole record set",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi dns record delete ${ZONE} www A --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("--confirm deletes the whole set", async () => {
        const calls = fakeStackit({ ...READ, "dns record-set delete": ok("") });
        const { stdout } = await run(["dns", "record", "delete", "example.com", "www", "A", "--confirm"]);
        expect(writeCalls(calls)).toEqual([
            ["dns", "record-set", "delete", WWW_SET, "--zone-id", ZONE, "--assume-yes", "--async=false", ...TAIL],
        ]);
        expect(stdout).toContain("result: record set deleted");
    });

    it("removing every value deletes the whole set", async () => {
        const calls = fakeStackit({ ...READ, "dns record-set delete": ok("") });
        await run(["dns", "record", "delete", "example.com", "www", "A", "--record", "193.148.160.10", "--confirm"]);
        expect(writeCalls(calls)[0]?.slice(0, 3)).toEqual(["dns", "record-set", "delete"]);
    });

    it("removes a long TXT value given in full from its multi-string form", async () => {
        const stored = `"${"a".repeat(255)}" "${"b".repeat(10)}"`;
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", [stored], { id: WWW_SET })),
            "dns record-set delete": ok(""),
        });
        const { stdout } = await run([
            "dns",
            "record",
            "delete",
            "example.com",
            "txt",
            "TXT",
            "--record",
            `${"a".repeat(255)}${"b".repeat(10)}`,
            "--confirm",
        ]);
        expect(writeCalls(calls)[0]?.slice(0, 4)).toEqual(["dns", "record-set", "delete", WWW_SET]);
        expect(stdout).toContain("result: record set deleted");
    });

    it("refuses a partial delete that would send back a long TXT value, already in the preview", async () => {
        const stored = `"${"a".repeat(255)}" "${"b".repeat(10)}"`;
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", [stored, "short"])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "delete",
            "example.com",
            "txt",
            "TXT",
            "--record",
            "short",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("txt.example.com. TXT holds a TXT value over 255 bytes");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses a partial delete whose remaining value starts with '-', already in the preview", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", ["-dash", "keep"])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "delete",
            "example.com",
            "txt",
            "TXT",
            "--record",
            "keep",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("--record may not start with '-'");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("is a no-op for a record set that is being deleted", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(
                set("www.example.com.", "A", ["192.0.2.10"], { state: "DELETE_SUCCEEDED" }),
            ),
        });
        const { stdout } = await run(["dns", "record", "delete", "example.com", "www", "A", "--confirm"]);
        expect(stdout).toContain("result: no such record set (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("removing part of a set updates it with the remaining values", async () => {
        const calls = fakeStackit({ ...READ, "dns record-set update": ok("") });
        const preview = await run([
            "dns",
            "record",
            "delete",
            "example.com",
            "@",
            "MX",
            "--record",
            "10 mx1.example.com.",
        ]);
        expect(preview.stdout).toContain("remove: 10 mx1.example.com.");
        expect(preview.stdout).toContain("effect: keeps 1 other value(s)");
        expect(writeCalls(calls)).toEqual([]);
        const { stdout } = await run([
            "dns",
            "record",
            "delete",
            "example.com",
            "@",
            "MX",
            "--record",
            "10 mx1.example.com.",
            "--confirm",
            "--no-wait",
        ]);
        expect(writeCalls(calls)).toEqual([
            [
                "dns",
                "record-set",
                "update",
                MX_SET,
                "--zone-id",
                ZONE,
                "--record",
                "20 mx2.example.com.",
                "--assume-yes",
                "--async",
                ...TAIL,
            ],
        ]);
        expect(stdout).toContain("result: removed 1 value(s) (not waited)");
    });
});

describe("dns help and hints", () => {
    it("an unknown subcommand lists the write subcommands with their arguments", async () => {
        fakeStackit({});
        const { stdout, exitCode } = await run(["dns", "record", "frobnicate"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(
            "subcommands: zone list, zone show <zone>, record list <zone>, record create <zone> <name> <TYPE>, record update <zone> <name> <TYPE>, record delete <zone> <name> <TYPE>",
        );
    });

    it("the help counts six subcommands and seven examples", async () => {
        const { stdout } = await run(["dns", "--help"]);
        expect(stdout).toContain("subcommands[6]:");
        expect(stdout).toContain("record create <zone> <name> <TYPE>");
        expect(stdout).toContain("examples[7]:");
        expect(stdout).toContain("  stackit-axi dns record update example.com www A --ttl 600 --confirm\n");
    });

    it("the help names what the external-dns guard does not detect", async () => {
        const { stdout } = await run(["dns", "--help"]);
        expect(stdout).toContain(
            "record sets owned by external-dns (ownership TXT at the same name or <type>-<name>) are never changed; custom --txt-prefix/--txt-suffix setups, encrypted ownership records (--txt-encrypt-enabled) and --txt-wildcard-replacement are not detected.",
        );
    });
});

describe("dns value comparison and TXT decoding", () => {
    async function createNoop(type: string, stored: string, given: string, name = "www"): Promise<void> {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set(`${name}.example.com.`, type, [stored])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            name,
            type,
            "--record",
            given,
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("result: already exists (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    }

    it("keeps a leading BOM when decoding a stored TXT value, so it differs from the same text without it", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("txt.example.com.", "TXT", ['"\\xef\\xbb\\xbfabc"'])),
        });
        const { stdout, exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "txt",
            "TXT",
            "--record",
            '"abc"',
            "--confirm",
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).not.toContain("(no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("compares AAAA canonically", async () => {
        await createNoop("AAAA", "2001:db8::1", "2001:0db8:0:0::1");
    });

    it("keeps an AAAA with a zone id raw", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("www.example.com.", "AAAA", ["fe80::1%eth0"])),
        });
        const { stdout } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "AAAA",
            "--record",
            "FE80::1%eth0",
            "--confirm",
        ]);
        expect(stdout).not.toContain("(no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("decodes an octal \\NNN piece as a byte", async () => {
        await createNoop("TXT", '"a\\303\\251b"', "aéb", "txt");
    });

    it("falls back to the raw value when UTF-8 decoding fails", async () => {
        await createNoop("TXT", '"\\xff"', '"\\xff"', "txt");
    });

    it("accepts a quoted TXT value of exactly 255 bytes and a value of exactly 4049 bytes", async () => {
        for (const value of [`"${"a".repeat(253)}"`, "a".repeat(4049)]) {
            const calls = fakeStackit({ ...READ, "dns record-set list": recordSets() });
            const { exitCode, stdout } = await run([
                "dns",
                "record",
                "create",
                "example.com",
                "txt",
                "TXT",
                "--record",
                value,
            ]);
            expect(exitCode).toBe(0);
            expect(stdout).toContain("effect: creates the record set");
            expect(writeCalls(calls)).toEqual([]);
        }
    });

    it.each([
        ["SRV", "10 5 443 Target.Example.com", "10 5 443 target.example.com."],
        ["PTR", "Host.Example.com", "host.example.com."],
        ["NS", "NS1.Example.com.", "ns1.example.com"],
    ])("create of %s is a no-op despite case and trailing dot", async (type, given, stored) => {
        await createNoop(type, stored, given);
    });

    it("update of a CNAME with another case and trailing dot is a no-op", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("www.example.com.", "CNAME", ["target.example.com."])),
        });
        const { stdout } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "www",
            "CNAME",
            "--record",
            "Target.Example.com",
            "--confirm",
        ]);
        expect(stdout).toContain("result: already up to date (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("delete by value for MX ignores case and trailing dot", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(
                set("mail.example.com.", "MX", ["10 mail.example.com.", "20 other.example.com."], { id: MX_SET }),
            ),
            "dns record-set update": ok(""),
        });
        const { stdout } = await run([
            "dns",
            "record",
            "delete",
            "example.com",
            "mail",
            "MX",
            "--record",
            "10 Mail.Example.com",
            "--confirm",
        ]);
        expect(stdout).toContain("result: removed 1 value(s)");
        expect(writeCalls(calls)[0]).toContain("20 other.example.com.");
    });
});

describe("dns records owned by external-dns", () => {
    const OWNERSHIP = '"heritage=external-dns,external-dns/owner=ske-prod,external-dns/resource=ingress/web/www"';
    const HELP = "Change the Kubernetes object (Ingress, Service or DNSEndpoint) that external-dns syncs";
    const WRITES: Record<string, string[]> = {
        create: ["create", "example.com", "www", "A", "--record", "192.0.2.99"],
        update: ["update", "example.com", "www", "A", "--ttl", "600"],
        delete: ["delete", "example.com", "www", "A"],
    };

    async function refused(
        action: string,
        sets: Record<string, unknown>[],
        owner: string,
        label = "www.example.com. A",
    ) {
        const calls = fakeStackit({ ...READ, "dns record-set list": recordSets(...sets) });
        const { stdout, exitCode } = await run(["dns", "record", ...(WRITES[action] ?? []), "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(
            `error: ${label} is managed by external-dns (ownership record ${owner} TXT); stackit-axi does not change it`,
        );
        expect(stdout).toContain("code: MANAGED_RESOURCE");
        expect(stdout).toContain(HELP);
        expect(writeCalls(calls)).toEqual([]);
        // Refused before the preview, too.
        process.exitCode = undefined;
        const previewed = await run(["dns", "record", ...(WRITES[action] ?? [])]);
        expect(previewed.stdout).toContain("code: MANAGED_RESOURCE");
        expect(previewed.stdout).not.toContain("preview:");
    }

    it.each(["create", "update", "delete"])(
        "refuses %s when an ownership TXT sits at the same name",
        async (action) => {
            await refused(
                action,
                [set("www.example.com.", "A", ["192.0.2.10"]), set("www.example.com.", "TXT", [OWNERSHIP])],
                "www.example.com.",
            );
        },
    );

    it.each(["create", "update", "delete"])(
        "refuses %s when an ownership TXT sits at <type>-<name> (any case)",
        async (action) => {
            await refused(
                action,
                [
                    set("www.example.com.", "A", ["192.0.2.10"]),
                    set("A-WWW.example.com.", "TXT", [OWNERSHIP.replace("heritage", "HERITAGE")]),
                ],
                "A-WWW.example.com.",
            );
        },
    );

    it.each([
        ["create", ["create", "example.com", "www", "TXT", "--record", "v=spf1 -all"]],
        ["update", ["update", "example.com", "www", "TXT", "--ttl", "600"]],
        ["delete", ["delete", "example.com", "www", "TXT"]],
    ])("refuses %s of the ownership TXT record set itself", async (_action, args) => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(set("www.example.com.", "TXT", ['"v=spf1 -all"', OWNERSHIP])),
        });
        const { stdout, exitCode } = await run(["dns", "record", ...args, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(
            "error: www.example.com. TXT is managed by external-dns (ownership record www.example.com. TXT); stackit-axi does not change it",
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("ignores an ownership TXT that is being deleted, and one at another type's name", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(
                set("www.example.com.", "TXT", [OWNERSHIP], { state: "DELETING" }),
                set("cname-www.example.com.", "TXT", [OWNERSHIP]),
            ),
            "dns record-set create": ok(JSON.stringify({ rrset: { id: WWW_SET } })),
        });
        const { exitCode } = await run([
            "dns",
            "record",
            "create",
            "example.com",
            "www",
            "A",
            "--record",
            "192.0.2.99",
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toHaveLength(1);
    });

    it("a normal TXT record at the same name does not block anything", async () => {
        const calls = fakeStackit({
            ...READ,
            "dns record-set list": recordSets(
                set("www.example.com.", "A", ["192.0.2.10"], { id: WWW_SET }),
                set("www.example.com.", "TXT", ['"v=spf1 include:example.net -all"']),
            ),
            "dns record-set update": ok(""),
        });
        const { exitCode } = await run([
            "dns",
            "record",
            "update",
            "example.com",
            "www",
            "A",
            "--ttl",
            "600",
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toHaveLength(1);
    });
});
