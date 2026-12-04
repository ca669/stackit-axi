import { describe, expect, it } from "vitest";
import {
    type Call,
    fail,
    fakeStackit,
    fixture,
    ok,
    OTHER_PROJECT,
    PROJECT,
    resourceCalls,
    type Route,
    run,
    TAIL,
    useSandbox,
    writeCalls,
} from "./helpers.js";

useSandbox();

const WEB = "cccccccc-0000-4000-8000-000000000010";
const DB = "cccccccc-0000-4000-8000-000000000011";
const LB = "cccccccc-0000-4000-8000-000000000012";
const RULE_HTTPS = "14141414-0000-4000-8000-000000000001";
const RULE_HTTP = "14141414-0000-4000-8000-000000000002";
const RULE_HTTPS_AGAIN = "14141414-0000-4000-8000-000000000003";
const RULE_PING = "14141414-0000-4000-8000-000000000004";
const RULE_DB = "14141414-0000-4000-8000-000000000005";
const NEW_RULE = "14141414-0000-4000-8000-0000000000aa";

const GROUPS = JSON.parse(fixture("security-groups-write")) as Record<string, unknown>[];

/** `security-group describe <id|name>` answers with the fixture group of that ID. */
const DESCRIBE: Route = (call: Call) => {
    const group = GROUPS.find((g) => g["id"] === call.args[2]);
    return group === undefined
        ? fail("Error: security-group describe: 404 Not Found, status code 404", 1)
        : ok(JSON.stringify(group));
};

const ROUTES = {
    "security-group list": ok(JSON.stringify(GROUPS)),
    "security-group describe": DESCRIBE,
};

function commandsOf(calls: readonly Call[]): string[] {
    return resourceCalls(calls).map((c) => c.command);
}

describe("security-group create", () => {
    it("previews without a write call", async () => {
        const calls = fakeStackit(ROUTES);
        const { stdout, exitCode } = await run(["security-group", "create", "--name", "api"]);
        expect(exitCode).toBe(0);
        expect(commandsOf(calls)).toEqual(["security-group list"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  name: api",
                "  stateful: yes - return traffic is allowed automatically",
                "  effect: creates the security group; add rules with `security-group rule add`",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi security-group create --name api --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("a timeout says not to retry blindly and to check the list first", async () => {
        fakeStackit({ ...ROUTES, "security-group create": { stdout: "", stderr: "", exitCode: null, timedOut: true } });
        const { stdout, exitCode } = await run(["security-group", "create", "--name", "api", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: TIMEOUT");
        expect(stdout).toContain("Do not retry blindly: StackIT may have created the security group");
        expect(stdout).toContain("Run `stackit-axi security-group list` and check before creating another");
        expect(stdout).not.toContain("Retry the command");
    });

    it("previews a stateless group with description and labels", async () => {
        fakeStackit(ROUTES);
        const { stdout } = await run([
            "security-group",
            "create",
            "--name",
            "api",
            "--stateless",
            "--description",
            "API tier",
            "--label",
            "env=prod",
        ]);
        expect(stdout).toContain("stateful: no - every direction needs its own rule");
        expect(stdout).toContain("description: API tier");
        expect(stdout).toContain("labels: env=prod");
    });

    it("--confirm runs the exact argv and prints the new ID", async () => {
        const calls = fakeStackit({
            ...ROUTES,
            "security-group create": ok(JSON.stringify({ id: "cccccccc-0000-4000-8000-000000000020", name: "api" })),
        });
        const { stdout, exitCode } = await run([
            "security-group",
            "create",
            "--name",
            "api",
            "--description",
            "API tier",
            "--label",
            "env=prod",
            "--label",
            "team=a",
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            [
                "security-group",
                "create",
                "--name",
                "api",
                "--description",
                "API tier",
                "--labels",
                "env=prod,team=a",
                "--assume-yes",
                ...TAIL,
            ],
        ]);
        expect(stdout).toBe(
            [
                "security_group: api",
                "id: cccccccc-0000-4000-8000-000000000020",
                "result: created",
                "help[1]:",
                "  - Run `stackit-axi security-group show cccccccc-0000-4000-8000-000000000020`",
                "",
            ].join("\n"),
        );
    });

    it("--stateless passes --stateful=false and nothing else switches the default", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group create": ok(JSON.stringify({ id: DB })) });
        await run(["security-group", "create", "--name", "api", "--stateless", "--confirm"]);
        expect(writeCalls(calls)).toEqual([
            ["security-group", "create", "--name", "api", "--assume-yes", "--stateful=false", ...TAIL],
        ]);
    });

    it("is a no-op when a group with that name exists", async () => {
        const calls = fakeStackit(ROUTES);
        const { stdout, exitCode } = await run(["security-group", "create", "--name", "web", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "security_group: web",
                `id: ${WEB}`,
                "result: already exists (no-op)",
                "help[1]:",
                `  - Run \`stackit-axi security-group show ${WEB}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each([
        [["security-group", "create"], "--name is required"],
        [["security-group", "create", "--name=-x"], "invalid --name '-x'"],
        [["security-group", "create", "--name", "x".repeat(128)], "invalid --name"],
        [["security-group", "create", "--name", "a", "--label", "novalue"], "invalid label 'novalue'"],
        [["security-group", "create", "web"], "unexpected argument 'web'"],
    ])("usage error %j before any call", async (argv, message) => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(argv);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(message);
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("a description starting with '-' is a usage error before any call", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["security-group", "create", "--name", "api", "--description=-x"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("--description may not start with '-'");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("409 is CONFLICT", async () => {
        fakeStackit({
            ...ROUTES,
            "security-group create": fail(
                'Error: security-group create: 409 Conflict, status code 409, Body: {"code":409,"msg":"name taken"}',
            ),
        });
        const { stdout, exitCode } = await run(["security-group", "create", "--name", "api", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "conflict (409): name taken"');
        expect(stdout).toContain("code: CONFLICT");
    });
});

describe("security-group delete", () => {
    const SERVERS = fixture("servers").replaceAll("cccccccc-0000-4000-8000-000000000001", WEB);

    it("previews by name with the rule count and the servers that use it", async () => {
        const calls = fakeStackit({ ...ROUTES, "server list": ok(SERVERS) });
        const { stdout, exitCode } = await run(["security-group", "delete", "web"]);
        expect(exitCode).toBe(0);
        expect(commandsOf(calls)).toEqual(["security-group list", "security-group describe", "server list"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  security_group: web",
                `  id: ${WEB}`,
                "  rules: 6",
                '  used_by: "api-1, web-1, worker-1"',
                "  effect: deletes the group and its rules; StackIT refuses it while a server or another group's rule uses it",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi security-group delete ${WEB} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("says 'no server' when none uses the group", async () => {
        fakeStackit({ ...ROUTES, "server list": ok(fixture("servers")) });
        const { stdout } = await run(["security-group", "delete", DB]);
        expect(stdout).toContain("used_by: no server");
        expect(stdout).toContain("rules: 0");
    });

    it("--confirm runs the exact argv without a server lookup", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group delete": ok("") });
        const { stdout } = await run(["security-group", "delete", DB, "--confirm"]);
        expect(writeCalls(calls)).toEqual([["security-group", "delete", DB, "--assume-yes", ...TAIL]]);
        expect(commandsOf(calls)).not.toContain("server list");
        expect(stdout).toBe(
            [
                "security_group: db",
                `id: ${DB}`,
                "result: deleted",
                "help[1]:",
                "  - Run `stackit-axi security-group list`",
                "",
            ].join("\n"),
        );
    });

    it("409 points to the show command", async () => {
        fakeStackit({
            ...ROUTES,
            "security-group delete": fail(
                'Error: security-group delete: 409 Conflict, status code 409, Body: {"code":409,"msg":"security group is in use"}',
            ),
        });
        const { stdout, exitCode } = await run(["security-group", "delete", DB, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "conflict (409): security group is in use"');
        expect(stdout).toContain(`Run \`stackit-axi security-group show ${DB}\` to see what still uses the group`);
    });

    it("an ambiguous name is a usage error without a write call", async () => {
        const calls = fakeStackit({ "security-group list": ok(JSON.stringify([GROUPS[1], GROUPS[1]])) });
        const { stdout, exitCode } = await run(["security-group", "delete", "db", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("2 security_groups match 'db' - use an ID");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses a managed group", async () => {
        const calls = fakeStackit(ROUTES);
        const { stdout, exitCode } = await run(["security-group", "delete", "loadbalancer/abc", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`error: security group 'loadbalancer/abc' (${LB}) is managed by StackIT`);
        expect(stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(calls)).toEqual([]);
    });
});

describe("security-group rule add", () => {
    const add = (...rest: string[]): Promise<{ stdout: string; exitCode: number }> =>
        run(["security-group", "rule", "add", "web", ...rest]);

    it("previews an ingress rule from anywhere with the internet warning and the group ID in the rerun line", async () => {
        const calls = fakeStackit(ROUTES);
        const { stdout, exitCode } = await add("--direction", "ingress", "--protocol", "tcp", "--port", "8443");
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                `  security_group: web (${WEB})`,
                "  rule: ingress IPv4 tcp 8443 from anywhere",
                "  effect: allows matching inbound traffic to every server in the group",
                "  result: NOT executed - add --confirm",
                "help[2]:",
                `  - Run \`stackit-axi security-group rule add ${WEB} --direction ingress --protocol tcp --port 8443 --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "  - Ingress from anywhere opens the port to the internet",
                "",
            ].join("\n"),
        );
    });

    it("a timeout says not to retry blindly and to check the group first", async () => {
        fakeStackit({
            ...ROUTES,
            "security-group rule create": { stdout: "", stderr: "", exitCode: null, timedOut: true },
        });
        const { stdout, exitCode } = await add(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "8443",
            "--confirm",
        );
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: TIMEOUT");
        expect(stdout).toContain("Do not retry blindly: StackIT may have added the rule");
        expect(stdout).toContain(`Run \`stackit-axi security-group show ${WEB}\` and check before adding it again`);
        expect(stdout).not.toContain("Retry the command");
    });

    it("previews an egress rule to a range without the internet warning", async () => {
        fakeStackit(ROUTES);
        const { stdout } = await add(
            "--direction",
            "egress",
            "--protocol",
            "udp",
            "--port",
            "5000-5010",
            "--ip-range",
            "10.1.0.0/16",
        );
        expect(stdout).toContain("rule: egress IPv4 udp 5000-5010 to 10.1.0.0/16");
        expect(stdout).toContain("effect: allows matching outbound traffic from every server in the group");
        expect(stdout).not.toContain("opens the port to the internet");
    });

    it("--confirm runs the exact argv for a named protocol with a port", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule create": ok(JSON.stringify({ id: NEW_RULE })) });
        const { stdout, exitCode } = await add(
            "--direction",
            "ingress",
            "--protocol",
            "TCP",
            "--port",
            "8000-8100",
            "--ip-range",
            "10.2.0.0/16",
            "--description",
            "app",
            "--confirm",
        );
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            [
                "security-group",
                "rule",
                "create",
                "--security-group-id",
                WEB,
                "--direction",
                "ingress",
                "--protocol-name",
                "tcp",
                "--port-range-min",
                "8000",
                "--port-range-max",
                "8100",
                "--ip-range",
                "10.2.0.0/16",
                "--ether-type",
                "IPv4",
                "--description",
                "app",
                "--assume-yes",
                ...TAIL,
            ],
        ]);
        expect(stdout).toBe(
            [
                "security_group: web",
                "rule: ingress IPv4 tcp 8000-8100 from 10.2.0.0/16",
                `rule_id: ${NEW_RULE}`,
                "result: added",
                "help[1]:",
                `  - Run \`stackit-axi security-group show ${WEB}\``,
                "",
            ].join("\n"),
        );
    });

    it("a protocol number becomes --protocol-number, a name is lower-cased", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule create": ok(JSON.stringify({ id: NEW_RULE })) });
        await add("--direction", "egress", "--protocol", "47", "--confirm");
        await add("--direction", "egress", "--protocol", "ESP", "--confirm");
        const [number, name] = writeCalls(calls);
        expect(number).toEqual([
            "security-group",
            "rule",
            "create",
            "--security-group-id",
            WEB,
            "--direction",
            "egress",
            "--protocol-number",
            "47",
            "--ether-type",
            "IPv4",
            "--assume-yes",
            ...TAIL,
        ]);
        expect(name?.slice(6, 10)).toEqual(["egress", "--protocol-name", "esp", "--ether-type"]);
    });

    it("an IPv6 range infers the ethertype, a bare IP gets a host prefix", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule create": ok(JSON.stringify({ id: NEW_RULE })) });
        await add("--direction", "ingress", "--ip-range", "2001:DB8::1", "--confirm");
        await add("--direction", "ingress", "--ip-range", "192.0.2.7", "--ethertype", "IPv4", "--confirm");
        const [v6, v4] = writeCalls(calls);
        expect(v6).toEqual([
            "security-group",
            "rule",
            "create",
            "--security-group-id",
            WEB,
            "--direction",
            "ingress",
            "--ip-range",
            "2001:db8::1/128",
            "--ether-type",
            "IPv6",
            "--assume-yes",
            ...TAIL,
        ]);
        expect(v4).toContain("192.0.2.7/32");
    });

    it("a remote group is resolved by name and passed by ID", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule create": ok(JSON.stringify({ id: NEW_RULE })) });
        const { stdout } = await add(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "5432",
            "--remote-group",
            "db",
            "--confirm",
        );
        expect(writeCalls(calls)[0]).toEqual([
            "security-group",
            "rule",
            "create",
            "--security-group-id",
            WEB,
            "--direction",
            "ingress",
            "--protocol-name",
            "tcp",
            "--port-range-min",
            "5432",
            "--port-range-max",
            "5432",
            "--remote-security-group-id",
            DB,
            "--ether-type",
            "IPv4",
            "--assume-yes",
            ...TAIL,
        ]);
        expect(stdout).toContain("rule: ingress IPv4 tcp 5432 from group db");
    });

    it("takes icmpv6 as ipv6-icmp and passes it by name", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule create": ok(JSON.stringify({ id: NEW_RULE })) });
        const { stdout } = await add(
            "--direction",
            "ingress",
            "--protocol",
            "icmpv6",
            "--icmp-type",
            "128",
            "--icmp-code",
            "0",
            "--ip-range",
            "::/0",
            "--confirm",
        );
        expect(writeCalls(calls)[0]).toEqual([
            "security-group",
            "rule",
            "create",
            "--security-group-id",
            WEB,
            "--direction",
            "ingress",
            "--protocol-name",
            "ipv6-icmp",
            "--ip-range",
            "::/0",
            "--ether-type",
            "IPv6",
            "--icmp-parameter-type",
            "128",
            "--icmp-parameter-code",
            "0",
            "--assume-yes",
            ...TAIL,
        ]);
        expect(stdout).toContain('rule: "ingress IPv6 ipv6-icmp from ::/0"');
    });

    it.each(["ipv6-icmp", "icmpv6", "58", "ipv6-route", "ipv6-frag", "ipv6-nonxt", "ipv6-opts"])(
        "defaults the ethertype of the IPv6-only protocol %s to IPv6",
        async (protocol) => {
            fakeStackit(ROUTES);
            const { stdout } = await add("--direction", "ingress", "--protocol", protocol);
            expect(stdout).toContain("rule: ingress IPv6 ");
        },
    );

    it("keeps IPv4 as the default for ipv6-encap, which also runs over IPv4", async () => {
        fakeStackit(ROUTES);
        const { stdout } = await add("--direction", "ingress", "--protocol", "ipv6-encap");
        expect(stdout).toContain("rule: ingress IPv4 ipv6-encap");
    });

    it("treats --port 1-65535 as no port range: no port flags in the create call", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule create": ok(JSON.stringify({ id: NEW_RULE })) });
        await add(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "1-65535",
            "--ip-range",
            "192.0.2.0/24",
            "--confirm",
        );
        const args = writeCalls(calls)[0] ?? [];
        expect(args).not.toContain("--port-range-min");
        expect(args).not.toContain("--port-range-max");
    });

    it("--port 1-65535 matches a stored tcp rule without a port range (no-op)", async () => {
        const web = GROUPS.find((g) => g["id"] === WEB) ?? {};
        const rule = {
            id: NEW_RULE,
            direction: "ingress",
            ethertype: "IPv4",
            protocol: { name: "tcp", number: 6 },
            portRange: null,
            ipRange: "192.0.2.0/24",
        };
        const calls = fakeStackit({
            ...ROUTES,
            "security-group describe": ok(JSON.stringify({ ...web, rules: [rule] })),
        });
        const { stdout } = await add(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "1-65535",
            "--ip-range",
            "192.0.2.0/24",
            "--confirm",
        );
        expect(stdout).toContain("result: already present (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("matches a stored rule by its normalised protocol name", async () => {
        const web = GROUPS.find((g) => g["id"] === WEB) ?? {};
        const rule = {
            id: NEW_RULE,
            direction: "ingress",
            ethertype: "IPv6",
            protocol: { name: "IPv6-ICMP", number: 58 },
            ipRange: "::/0",
        };
        const calls = fakeStackit({
            ...ROUTES,
            "security-group describe": ok(JSON.stringify({ ...web, rules: [rule] })),
        });
        const { stdout } = await add(
            "--direction",
            "ingress",
            "--protocol",
            "icmpv6",
            "--ip-range",
            "::/0",
            "--confirm",
        );
        expect(stdout).toContain(`rule_id: ${NEW_RULE}`);
        expect(stdout).toContain("result: already present (no-op)");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("passes ICMP type and code", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule create": ok(JSON.stringify({ id: NEW_RULE })) });
        await add(
            "--direction",
            "ingress",
            "--protocol",
            "icmp",
            "--icmp-type",
            "3",
            "--icmp-code",
            "0",
            "--ip-range",
            "10.0.0.0/8",
            "--confirm",
        );
        expect(writeCalls(calls)[0]).toEqual([
            "security-group",
            "rule",
            "create",
            "--security-group-id",
            WEB,
            "--direction",
            "ingress",
            "--protocol-name",
            "icmp",
            "--ip-range",
            "10.0.0.0/8",
            "--ether-type",
            "IPv4",
            "--icmp-parameter-type",
            "3",
            "--icmp-parameter-code",
            "0",
            "--assume-yes",
            ...TAIL,
        ]);
    });

    it.each([
        [
            "an equal rule (the description is ignored)",
            [
                "--direction",
                "ingress",
                "--protocol",
                "tcp",
                "--port",
                "443",
                "--ip-range",
                "0.0.0.0/0",
                "--description",
                "other",
            ],
            "ingress IPv4 tcp 443 from 0.0.0.0/0",
            RULE_HTTPS,
        ],
        [
            "the same rule by protocol number and a bare-range spelling",
            ["--direction", "ingress", "--protocol", "6", "--port", "80", "--ip-range", "0.0.0.0/0"],
            "ingress IPv4 6 80 from 0.0.0.0/0",
            RULE_HTTP,
        ],
        [
            "an ICMP rule with its parameters",
            [
                "--direction",
                "ingress",
                "--protocol",
                "icmp",
                "--icmp-type",
                "8",
                "--icmp-code",
                "0",
                "--ip-range",
                "10.0.0.0/8",
            ],
            "ingress IPv4 icmp from 10.0.0.0/8",
            RULE_PING,
        ],
        [
            "a remote-group rule without protocol",
            ["--direction", "ingress", "--remote-group", "db"],
            "ingress IPv4 any from group db",
            RULE_DB,
        ],
        [
            "an IPv4 range with host bits set (compared as its network)",
            [
                "--direction",
                "ingress",
                "--protocol",
                "ICMP",
                "--icmp-type",
                "8",
                "--icmp-code",
                "0",
                "--ip-range",
                "10.1.2.3/8",
            ],
            "ingress IPv4 icmp from 10.1.2.3/8",
            RULE_PING,
        ],
    ])("is a no-op for %s", async (_what, flags, text, ruleId) => {
        const calls = fakeStackit(ROUTES);
        const { stdout, exitCode } = await add(...flags, "--confirm");
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "security_group: web",
                `rule: ${text}`,
                `rule_id: ${ruleId}`,
                "result: already present (no-op)",
                "help[1]:",
                `  - Run \`stackit-axi security-group show ${WEB}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("differs by port, ICMP type, ethertype and direction", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule create": ok(JSON.stringify({ id: NEW_RULE })) });
        await add(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "443-444",
            "--ip-range",
            "0.0.0.0/0",
            "--confirm",
        );
        await add(
            "--direction",
            "ingress",
            "--protocol",
            "icmp",
            "--icmp-type",
            "0",
            "--icmp-code",
            "0",
            "--ip-range",
            "10.0.0.0/8",
            "--confirm",
        );
        await add(
            "--direction",
            "egress",
            "--ethertype",
            "IPv4",
            "--ip-range",
            "::/0".replace("::/0", "0.0.0.0/0"),
            "--confirm",
        );
        await add("--direction", "egress", "--ip-range", "::/0", "--confirm");
        expect(writeCalls(calls)).toHaveLength(3);
    });

    it.each([
        [
            "a port without --protocol",
            ["--direction", "ingress", "--port", "443"],
            "--port requires --protocol tcp or udp",
        ],
        [
            "a port with icmp",
            ["--direction", "ingress", "--protocol", "icmp", "--port", "443"],
            "--port only works with --protocol tcp or udp, not 'icmp'",
        ],
        [
            "an out-of-range port",
            ["--direction", "ingress", "--protocol", "tcp", "--port", "70000"],
            "invalid --port '70000'",
        ],
        [
            "a reversed port range",
            ["--direction", "ingress", "--protocol", "tcp", "--port", "90-80"],
            "invalid --port '90-80'",
        ],
        [
            "--ip-range with --remote-group",
            ["--direction", "ingress", "--ip-range", "10.0.0.0/8", "--remote-group", "db"],
            "--ip-range and --remote-group cannot be combined",
        ],
        [
            "ICMP parameters with tcp",
            ["--direction", "ingress", "--protocol", "tcp", "--icmp-type", "8"],
            "--icmp-type and --icmp-code only work with --protocol icmp or ipv6-icmp",
        ],
        [
            "ICMP parameters without a protocol",
            ["--direction", "ingress", "--icmp-code", "0"],
            "--icmp-type and --icmp-code only work",
        ],
        [
            "an ICMP type above 255",
            ["--direction", "ingress", "--protocol", "icmp", "--icmp-type", "256"],
            "--icmp-type must be between 0 and 255",
        ],
        [
            "an IPv4 range with ethertype IPv6",
            ["--direction", "ingress", "--ip-range", "10.0.0.0/8", "--ethertype", "IPv6"],
            "--ethertype IPv6 does not match the IPv4 --ip-range '10.0.0.0/8'",
        ],
        [
            "an IPv6 range with ethertype IPv4",
            ["--direction", "ingress", "--ip-range", "::/0", "--ethertype", "IPv4"],
            "--ethertype IPv4 does not match the IPv6 --ip-range '::/0'",
        ],
        [
            "an IPv6-only protocol with ethertype IPv4",
            ["--direction", "ingress", "--protocol", "ipv6-icmp", "--ethertype", "IPv4"],
            "--protocol ipv6-icmp is IPv6 only",
        ],
        [
            "an IPv6-only protocol number with an IPv4 range",
            ["--direction", "ingress", "--protocol", "44", "--ip-range", "10.0.0.0/8"],
            "--protocol 44 is IPv6 only",
        ],
        [
            "icmp with ethertype IPv6",
            ["--direction", "ingress", "--protocol", "icmp", "--ethertype", "IPv6"],
            "--protocol icmp is IPv4 only",
        ],
        [
            "icmp with an IPv6 range",
            ["--direction", "ingress", "--protocol", "1", "--ip-range", "::/0"],
            "--protocol 1 is IPv4 only",
        ],
        ["an unknown ethertype", ["--direction", "ingress", "--ethertype", "ipx"], "invalid --ethertype 'ipx'"],
        ["a bad CIDR", ["--direction", "ingress", "--ip-range", "10.0.0.0/33"], "invalid --ip-range '10.0.0.0/33'"],
        ["a protocol number above 255", ["--direction", "ingress", "--protocol", "256"], "a protocol number is 0-255"],
        ["a missing direction", ["--protocol", "tcp"], "--direction is required"],
        ["a bad direction", ["--direction", "both"], "invalid --direction 'both'"],
        [
            "an unknown protocol name",
            ["--direction", "ingress", "--protocol", "quic"],
            "use a number 0-255 or one of: ah, dccp, egp, esp, gre, icmp, igmp, ipip, ipv6-encap, ipv6-frag, ipv6-icmp, ipv6-nonxt, ipv6-opts, ipv6-route, ospf, pgm, rsvp, sctp, tcp, udp, udplite, vrrp (icmpv6 is taken as ipv6-icmp)",
        ],
        [
            "a port with sctp",
            ["--direction", "ingress", "--protocol", "sctp", "--port", "80"],
            "--port only works with --protocol tcp or udp, not 'sctp'",
        ],
        [
            "--icmp-type without --icmp-code",
            ["--direction", "ingress", "--protocol", "icmp", "--icmp-type", "8"],
            "--icmp-type and --icmp-code must be given together",
        ],
        [
            "--icmp-code without --icmp-type",
            ["--direction", "ingress", "--protocol", "ipv6-icmp", "--icmp-code", "0"],
            "--icmp-type and --icmp-code must be given together",
        ],
        [
            "a description starting with '-'",
            ["--direction", "ingress", "--description=-x"],
            "--description may not start with '-'",
        ],
    ])("usage error for %s, before any call", async (_what, flags, message) => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await add(...flags, "--confirm");
        expect(exitCode).toBe(2);
        expect(stdout).toContain(message);
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("refuses a managed group and a managed remote group", async () => {
        const calls = fakeStackit(ROUTES);
        const target = await run([
            "security-group",
            "rule",
            "add",
            "loadbalancer/abc",
            "--direction",
            "egress",
            "--confirm",
        ]);
        expect(target.exitCode).toBe(1);
        expect(target.stdout).toContain(`security group 'loadbalancer/abc' (${LB}) is managed by StackIT`);
        const remote = await add("--direction", "ingress", "--remote-group", "loadbalancer/abc", "--confirm");
        expect(remote.exitCode).toBe(1);
        expect(remote.stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("an unknown remote group is NOT_FOUND", async () => {
        fakeStackit(ROUTES);
        const { stdout, exitCode } = await add("--direction", "ingress", "--remote-group", "nope", "--confirm");
        expect(exitCode).toBe(1);
        expect(stdout).toContain("security group 'nope' not found");
    });

    it("400 is a usage error with the API message", async () => {
        fakeStackit({
            ...ROUTES,
            "security-group rule create": fail(
                'Error: security-group rule create: 400 Bad Request, status code 400, Body: {"code":400,"msg":"invalid port range"}',
            ),
        });
        const { stdout, exitCode } = await add(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "9",
            "--confirm",
        );
        expect(exitCode).toBe(2);
        expect(stdout).toContain('error: "StackIT rejected the request (400): invalid port range"');
    });

    it("409 is CONFLICT with the show help", async () => {
        fakeStackit({
            ...ROUTES,
            "security-group rule create": fail(
                'Error: security-group rule create: 409 Conflict, status code 409, Body: {"code":409,"msg":"rule exists"}',
            ),
        });
        const { stdout, exitCode } = await add(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "9",
            "--confirm",
        );
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "conflict (409): rule exists"');
        expect(stdout).toContain(`Run \`stackit-axi security-group show ${WEB}\` to see the current rules`);
    });
});

describe("security-group rule remove", () => {
    const remove = (...rest: string[]): Promise<{ stdout: string; exitCode: number }> =>
        run(["security-group", "rule", "remove", "web", ...rest]);

    it("previews a removal by rule ID", async () => {
        const calls = fakeStackit(ROUTES);
        const { stdout, exitCode } = await remove(RULE_HTTP);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                `  security_group: web (${WEB})`,
                "  rule: ingress IPv4 tcp 80 from 0.0.0.0/0",
                `  rule_id: ${RULE_HTTP}`,
                "  effect: traffic this rule allowed is no longer allowed",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi security-group rule remove ${WEB} ${RULE_HTTP} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("finds a stored rule without a port range by --port 1-65535", async () => {
        const web = GROUPS.find((g) => g["id"] === WEB) ?? {};
        const rule = {
            id: NEW_RULE,
            direction: "ingress",
            ethertype: "IPv4",
            protocol: { name: "tcp", number: 6 },
            portRange: null,
            ipRange: "192.0.2.0/24",
        };
        fakeStackit({ ...ROUTES, "security-group describe": ok(JSON.stringify({ ...web, rules: [rule] })) });
        const { stdout } = await remove(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "1-65535",
            "--ip-range",
            "192.0.2.0/24",
        );
        expect(stdout).toContain(`rule_id: ${NEW_RULE}`);
    });

    it("finds a stored icmp rule with ethertype IPv6 by flags (no family check on remove)", async () => {
        const web = GROUPS.find((g) => g["id"] === WEB) ?? {};
        const rule = {
            id: NEW_RULE,
            direction: "ingress",
            ethertype: "IPv6",
            protocol: { name: "icmp", number: 1 },
        };
        fakeStackit({ ...ROUTES, "security-group describe": ok(JSON.stringify({ ...web, rules: [rule] })) });
        const { stdout, exitCode } = await remove(
            "--direction",
            "ingress",
            "--protocol",
            "icmp",
            "--ethertype",
            "IPv6",
        );
        expect(exitCode).toBe(0);
        expect(stdout).toContain(`rule_id: ${NEW_RULE}`);
    });

    it("--confirm by rule ID runs the exact argv", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule delete": ok("") });
        const { stdout } = await remove(RULE_HTTP, "--confirm");
        expect(writeCalls(calls)).toEqual([
            ["security-group", "rule", "delete", RULE_HTTP, "--security-group-id", WEB, "--assume-yes", ...TAIL],
        ]);
        expect(stdout).toBe(
            [
                "security_group: web",
                "rule: ingress IPv4 tcp 80 from 0.0.0.0/0",
                `rule_id: ${RULE_HTTP}`,
                "result: removed",
                "help[1]:",
                `  - Run \`stackit-axi security-group show ${WEB}\``,
                "",
            ].join("\n"),
        );
    });

    it("names the remote group of a rule removed by ID", async () => {
        fakeStackit(ROUTES);
        const { stdout } = await remove(RULE_DB);
        expect(stdout).toContain("rule: ingress IPv4 any from group db");
    });

    it("a rule ID that is not in the group is NOT_FOUND", async () => {
        const calls = fakeStackit(ROUTES);
        const missing = "14141414-0000-4000-8000-0000000000ff";
        const { stdout, exitCode } = await remove(missing, "--confirm");
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            [
                `error: rule ${missing} not found in security group web`,
                "code: NOT_FOUND",
                "help[1]:",
                `  - Run \`stackit-axi security-group show ${WEB}\` to see the rules`,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("removes by the same flags that add uses", async () => {
        const calls = fakeStackit({ ...ROUTES, "security-group rule delete": ok("") });
        const { stdout, exitCode } = await remove(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "80",
            "--ip-range",
            "0.0.0.0/0",
            "--confirm",
        );
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            ["security-group", "rule", "delete", RULE_HTTP, "--security-group-id", WEB, "--assume-yes", ...TAIL],
        ]);
        expect(stdout).toContain("result: removed");
    });

    it("previews a removal by flags with the matched rule ID", async () => {
        fakeStackit(ROUTES);
        const { stdout } = await remove("--direction", "egress", "--ip-range", "::/0");
        expect(stdout).toContain('rule: "egress IPv6 any to ::/0"');
        expect(stdout).toContain("rule_id: 14141414-0000-4000-8000-000000000006");
    });

    it("matches an IPv6 range in another spelling and with host bits set", async () => {
        fakeStackit(ROUTES);
        for (const range of ["0:0:0::0/0", "2001:DB8::1/0"]) {
            const { stdout } = await remove("--direction", "egress", "--ip-range", range);
            expect(stdout).toContain("rule_id: 14141414-0000-4000-8000-000000000006");
        }
    });

    it("by flags with no match is a no-op", async () => {
        const calls = fakeStackit(ROUTES);
        const { stdout, exitCode } = await remove(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "22",
            "--confirm",
        );
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "security_group: web",
                "rule: ingress IPv4 tcp 22 from anywhere",
                "result: no such rule (no-op)",
                "help[1]:",
                `  - Rules match on --ethertype too (default IPv4; IPv6 with an IPv6 --ip-range or an IPv6-only protocol); run \`stackit-axi security-group show ${WEB}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("by flags with several matches is a usage error listing the rule IDs", async () => {
        const calls = fakeStackit(ROUTES);
        const { stdout, exitCode } = await remove(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "443",
            "--ip-range",
            "0.0.0.0/0",
            "--confirm",
        );
        expect(exitCode).toBe(2);
        expect(stdout).toContain(
            'error: "2 rules match: ingress IPv4 tcp 443 from 0.0.0.0/0 - remove one by its rule ID"',
        );
        expect(stdout).toContain(
            `security-group rule remove ${WEB} ${RULE_HTTPS} --project ${PROJECT} --region eu01 --confirm`,
        );
        expect(stdout).toContain(
            `security-group rule remove ${WEB} ${RULE_HTTPS_AGAIN} --project ${PROJECT} --region eu01 --confirm`,
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("with several matches, the listed commands keep a --project flag and pin the region", async () => {
        fakeStackit(ROUTES);
        const { stdout } = await remove(
            "--direction",
            "ingress",
            "--protocol",
            "tcp",
            "--port",
            "443",
            "--ip-range",
            "0.0.0.0/0",
            "--project",
            PROJECT,
        );
        expect(stdout).toContain(
            `security-group rule remove ${WEB} ${RULE_HTTPS} --project ${PROJECT} --region eu01 --confirm`,
        );
        expect(stdout).not.toContain(`--project ${PROJECT} --project`);
    });

    it.each([
        ["neither a rule ID nor flags", [], "missing rule: give a rule ID or the rule flags"],
        [
            "both a rule ID and flags",
            [RULE_HTTP, "--direction", "ingress"],
            "give either a rule ID or rule flags, not both",
        ],
        ["a rule ID that is not a UUID", ["http"], "invalid rule ID 'http' - expected a UUID"],
        ["flags without --direction", ["--protocol", "tcp"], "--direction is required"],
        ["--description (add only)", ["--direction", "ingress", "--description", "x"], "unknown flag --description"],
        ["a port without tcp/udp", ["--direction", "ingress", "--port", "80"], "--port requires --protocol tcp or udp"],
    ])("usage error for %s, before any call", async (_what, rest, message) => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await remove(...rest, "--confirm");
        expect(exitCode).toBe(2);
        expect(stdout).toContain(message);
        expect(resourceCalls(calls)).toEqual([]);
    });

    it.each([
        ["a missing rule", []],
        ["a rule ID that is not a UUID", ["http"]],
    ])("the rule-ID hint for %s carries --project and --region", async (_what, rest) => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await remove(...rest, "--project", OTHER_PROJECT, "--region", "eu02", "--confirm");
        expect(exitCode).toBe(2);
        expect(stdout).toContain(
            `Run \`stackit-axi security-group show web --project ${OTHER_PROJECT} --region eu02\` to see the rule IDs`,
        );
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("refuses a managed group", async () => {
        const calls = fakeStackit(ROUTES);
        const { stdout, exitCode } = await run([
            "security-group",
            "rule",
            "remove",
            "loadbalancer/abc",
            RULE_HTTP,
            "--confirm",
        ]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("an unknown rule subcommand is a usage error", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["security-group", "rule", "update", "web"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("unknown security-group rule subcommand 'update'");
        expect(resourceCalls(calls)).toEqual([]);
    });
});
