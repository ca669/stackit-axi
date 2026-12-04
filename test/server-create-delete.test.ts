import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
    DONE,
    fail,
    fakeStackit,
    fixture,
    fixtureItem,
    ok,
    PROJECT,
    resourceCalls,
    run,
    TAIL,
    useSandbox,
    writeCalls,
} from "./helpers.js";

const sandbox = useSandbox();

const WEB_1 = "aaaaaaaa-0000-4000-8000-000000000001";
const NEW_ID = "aaaaaaaa-0000-4000-8000-0000000000aa";
const IMAGE = "eeeeeeee-0000-4000-8000-000000000001";
const NETWORK = "bbbbbbbb-0000-4000-8000-000000000001";
const SSH_GROUP = "cccccccc-0000-4000-8000-000000000002";
const BOOT_VOLUME = "dddddddd-0000-4000-8000-0000000000b0";

const NO_SERVERS = ok("null");
const CREATED = ok(fixture("server-create"));

function routes(overrides: Record<string, ReturnType<typeof ok>> = {}): Record<string, ReturnType<typeof ok>> {
    return {
        "server list": NO_SERVERS,
        "network list": ok(fixture("networks")),
        "network describe": ok(fixtureItem("networks", 0)),
        "security-group list": ok(fixture("security-groups")),
        "security-group describe": ok(fixtureItem("security-groups", 1)),
        "image describe": ok(fixture("image-describe")),
        "key-pair describe": ok(fixture("key-pair-describe")),
        "server create": CREATED,
        ...overrides,
    };
}

const IMAGE_ARGS = [
    "server",
    "create",
    "--name",
    "web-2",
    "--machine-type",
    "g2i.1",
    "--image",
    IMAGE,
    "--boot-volume-size",
    "64",
    "--network",
    "backend",
];

describe("server create validation", () => {
    it.each([
        [
            "no --name",
            ["--machine-type", "g2i.1", "--image", IMAGE, "--boot-volume-size", "64", "--network", "backend"],
            "--name is required",
        ],
        [
            "bad name",
            [
                "--name",
                "-web",
                "--machine-type",
                "g2i.1",
                "--image",
                IMAGE,
                "--boot-volume-size",
                "64",
                "--network",
                "backend",
            ],
            "invalid server name '-web'",
        ],
        [
            "no --machine-type",
            ["--name", "web-2", "--image", IMAGE, "--boot-volume-size", "64", "--network", "backend"],
            "--machine-type is required",
        ],
        [
            "no boot source",
            ["--name", "web-2", "--machine-type", "g2i.1", "--network", "backend"],
            "exactly one of --image and --boot-volume",
        ],
        [
            "both boot sources",
            [
                "--name",
                "web-2",
                "--machine-type",
                "g2i.1",
                "--image",
                IMAGE,
                "--boot-volume",
                "root",
                "--boot-volume-size",
                "64",
                "--network",
                "backend",
            ],
            "exactly one of --image and --boot-volume",
        ],
        [
            "image not a UUID",
            [
                "--name",
                "web-2",
                "--machine-type",
                "g2i.1",
                "--image",
                "ubuntu",
                "--boot-volume-size",
                "64",
                "--network",
                "backend",
            ],
            "invalid image ID 'ubuntu'",
        ],
        [
            "image without size",
            ["--name", "web-2", "--machine-type", "g2i.1", "--image", IMAGE, "--network", "backend"],
            "--boot-volume-size is required",
        ],
        [
            "size too small",
            [
                "--name",
                "web-2",
                "--machine-type",
                "g2i.1",
                "--image",
                IMAGE,
                "--boot-volume-size",
                "0",
                "--network",
                "backend",
            ],
            "--boot-volume-size must be between 1 and 10000",
        ],
        [
            "size too large",
            [
                "--name",
                "web-2",
                "--machine-type",
                "g2i.1",
                "--image",
                IMAGE,
                "--boot-volume-size",
                "10001",
                "--network",
                "backend",
            ],
            "--boot-volume-size must be between 1 and 10000",
        ],
        [
            "size with volume",
            [
                "--name",
                "web-2",
                "--machine-type",
                "g2i.1",
                "--boot-volume",
                "root",
                "--boot-volume-size",
                "64",
                "--network",
                "backend",
            ],
            "--boot-volume-size can only be used with --image",
        ],
        [
            "class with volume",
            [
                "--name",
                "web-2",
                "--machine-type",
                "g2i.1",
                "--boot-volume",
                "root",
                "--boot-volume-performance-class",
                "storage_premium_perf1",
                "--network",
                "backend",
            ],
            "--boot-volume-performance-class can only be used with --image",
        ],
        [
            "delete flag with volume",
            [
                "--name",
                "web-2",
                "--machine-type",
                "g2i.1",
                "--boot-volume",
                "root",
                "--delete-boot-volume-with-server",
                "--network",
                "backend",
            ],
            "--delete-boot-volume-with-server can only be used with --image",
        ],
        [
            "no --network",
            ["--name", "web-2", "--machine-type", "g2i.1", "--image", IMAGE, "--boot-volume-size", "64"],
            "--network is required",
        ],
        ["bad label", [...IMAGE_ARGS.slice(2), "--label", "novalue"], "invalid label 'novalue'"],
        [
            "reserved label key",
            [...IMAGE_ARGS.slice(2), "--label", "stackit.cloud/managed-by=me"],
            "label key 'stackit.cloud/managed-by' is reserved for resources managed by StackIT",
        ],
        [
            "machine type like a flag",
            [...IMAGE_ARGS.slice(2, 4), "--machine-type=-x", ...IMAGE_ARGS.slice(6)],
            "--machine-type may not start with '-'",
        ],
        ["keypair like a flag", [...IMAGE_ARGS.slice(2), "--keypair=-y"], "--keypair may not start with '-'"],
        [
            "zone like a flag",
            [...IMAGE_ARGS.slice(2), "--availability-zone=-z"],
            "--availability-zone may not start with '-'",
        ],
        [
            "performance class like a flag",
            [...IMAGE_ARGS.slice(2), "--boot-volume-performance-class=--assume-yes"],
            "--boot-volume-performance-class may not start with '-'",
        ],
        [
            "user data path starting with a quote",
            [...IMAGE_ARGS.slice(2), "--user-data-file", "'cloud-init.yaml"],
            "--user-data-file ''cloud-init.yaml' may not start or end with a quote",
        ],
        [
            "missing user data file",
            [...IMAGE_ARGS.slice(2), "--user-data-file", "/nonexistent/cloud-init.yaml"],
            "is not a readable regular file",
        ],
    ])("%s is a usage error before any call", async (_label, args, message) => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["server", "create", ...args]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(message);
        expect(calls).toEqual([]);
    });

    it("a user data path ending with a quote is a usage error, even for a readable file", async () => {
        const path = join(sandbox.dir(), 'cloud-init"');
        writeFileSync(path, "#cloud-config\n");
        const calls = fakeStackit({});
        const { exitCode, stdout } = await run([...IMAGE_ARGS, "--user-data-file", path]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("may not start or end with a quote");
        expect(calls).toEqual([]);
    });

    it("a missing --name names the usage", async () => {
        const calls = fakeStackit({});
        const { exitCode, stdout } = await run(["server", "create", "--machine-type", "g2i.1"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain('error: "--name is required"');
        expect(stdout).toContain("usage: stackit-axi server create --name <name> --machine-type <type>");
        expect(calls).toEqual([]);
    });

    it("a directory as user data file is a usage error", async () => {
        const calls = fakeStackit({});
        const { exitCode, stdout } = await run([...IMAGE_ARGS, "--user-data-file", sandbox.dir()]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("is not a readable regular file");
        expect(calls).toEqual([]);
    });
});

describe("server create", () => {
    it("is a no-op when a server with that name exists, with no other call", async () => {
        const calls = fakeStackit(routes({ "server list": ok(fixture("servers")) }));
        const { stdout, exitCode } = await run([
            ...IMAGE_ARGS.slice(0, 3),
            "web-1",
            ...IMAGE_ARGS.slice(4),
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["server list"]);
        expect(stdout).toBe(
            [
                "server: web-1",
                `id: ${WEB_1}`,
                "status: ACTIVE",
                "result: already exists (no-op)",
                "help[1]:",
                `  - Run \`stackit-axi server show ${WEB_1}\``,
                "",
            ].join("\n"),
        );
    });

    it("previews boot, network, security groups and keypair, without a write call or the user data", async () => {
        const file = join(sandbox.dir(), "cloud-init.yaml");
        writeFileSync(file, "#cloud-config\npassword: SECRET-TOKEN\n");
        const calls = fakeStackit(routes());
        const { stdout, exitCode } = await run([
            ...IMAGE_ARGS,
            "--security-group",
            "ssh",
            "--keypair",
            "deploy",
            "--label",
            "env=prod",
            "--label",
            "team=ops",
            "--user-data-file",
            file,
        ]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([]);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual([
            "server list",
            "network list",
            "network describe",
            "security-group list",
            "security-group describe",
            "image describe",
            "key-pair describe",
        ]);
        expect(stdout).not.toContain("SECRET-TOKEN");
        expect(stdout).toContain("preview:");
        expect(stdout).toContain("  name: web-2");
        expect(stdout).toContain("  machine_type: g2i.1");
        expect(stdout).toContain(
            `  boot: "image Ubuntu 24.04 (${IMAGE}), 64 GB, default class, kept after the server is deleted"`,
        );
        expect(stdout).toContain(`  network: backend (${NETWORK})`);
        expect(stdout).toContain("  security_groups: ssh");
        expect(stdout).toContain("  keypair: deploy");
        expect(stdout).toContain("  availability_zone: chosen by StackIT");
        expect(stdout).toContain('  labels: "env=prod, team=ops"');
        expect(stdout).toContain("not shown)");
        expect(stdout).toContain("  result: NOT executed - add --confirm");
        expect(stdout).toContain("Billing starts when the server is created");
        expect(stdout).toContain("--security-group ssh --keypair deploy");
        expect(stdout).toContain("` to execute");
    });

    it("previews the default security group and no keypair", async () => {
        fakeStackit(routes());
        const { stdout } = await run(IMAGE_ARGS);
        expect(stdout).toContain("  security_groups: default");
        expect(stdout).toContain("  keypair: none - no SSH key is installed");
        expect(stdout).not.toContain("labels:");
        expect(stdout).not.toContain("user_data:");
    });

    it("--confirm with an image runs the exact argv and waits", async () => {
        const file = join(sandbox.dir(), "cloud-init.yaml");
        writeFileSync(file, "#cloud-config\n");
        const calls = fakeStackit(routes());
        const { stdout, exitCode } = await run([
            ...IMAGE_ARGS,
            "--security-group",
            "ssh",
            "--keypair",
            "deploy",
            "--availability-zone",
            "eu01-2",
            "--boot-volume-performance-class",
            "storage_premium_perf2",
            "--delete-boot-volume-with-server",
            "--label",
            "env=prod",
            "--user-data-file",
            file,
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            [
                "server",
                "create",
                "--name",
                "web-2",
                "--machine-type",
                "g2i.1",
                "--boot-volume-source-type",
                "image",
                "--boot-volume-source-id",
                IMAGE,
                "--boot-volume-size",
                "64",
                "--boot-volume-performance-class",
                "storage_premium_perf2",
                "--network-id",
                NETWORK,
                "--security-groups",
                SSH_GROUP,
                "--keypair-name",
                "deploy",
                "--availability-zone",
                "eu01-2",
                "--labels",
                "env=prod",
                "--user-data",
                `@${file}`,
                "--assume-yes",
                "--boot-volume-delete-on-termination",
                "--async=false",
                ...TAIL,
            ],
        ]);
        expect(resourceCalls(calls).find((c) => c.command === "server create")?.options.timeoutMs).toBe(630_000);
        expect(stdout).toBe(
            [
                "server: web-2",
                `id: ${NEW_ID}`,
                "result: create done",
                "help[1]:",
                `  - Run \`stackit-axi server show ${NEW_ID}\``,
                "",
            ].join("\n"),
        );
    });

    it("--confirm with a boot volume passes the volume source and --no-wait", async () => {
        const volume = {
            id: BOOT_VOLUME,
            name: "root",
            bootable: true,
            serverId: "",
            status: "AVAILABLE",
            size: 20,
        };
        const calls = fakeStackit(
            routes({ "volume list": ok(JSON.stringify([volume])), "volume describe": ok(JSON.stringify(volume)) }),
        );
        const { stdout, exitCode } = await run([
            "server",
            "create",
            "--name",
            "web-2",
            "--machine-type",
            "g2i.1",
            "--boot-volume",
            "root",
            "--network",
            NETWORK,
            "--confirm",
            "--no-wait",
        ]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            [
                "server",
                "create",
                "--name",
                "web-2",
                "--machine-type",
                "g2i.1",
                "--boot-volume-source-type",
                "volume",
                "--boot-volume-source-id",
                BOOT_VOLUME,
                "--network-id",
                NETWORK,
                "--assume-yes",
                "--async",
                ...TAIL,
            ],
        ]);
        expect(resourceCalls(calls).find((c) => c.command === "server create")?.options.timeoutMs).toBe(60_000);
        expect(stdout).toContain("result: create requested (not waited)");
    });

    it("previews a boot volume", async () => {
        const volume = { id: BOOT_VOLUME, name: "root", bootable: true, serverId: "" };
        fakeStackit(
            routes({ "volume list": ok(JSON.stringify([volume])), "volume describe": ok(JSON.stringify(volume)) }),
        );
        const { stdout } = await run([
            "server",
            "create",
            "--name",
            "web-2",
            "--machine-type",
            "g2i.1",
            "--boot-volume",
            "root",
            "--network",
            NETWORK,
        ]);
        expect(stdout).toContain(`  boot: volume root (${BOOT_VOLUME})`);
    });

    it("refuses an attached boot volume and a volume that is not bootable", async () => {
        const attached = { id: BOOT_VOLUME, name: "root", bootable: true, serverId: WEB_1 };
        fakeStackit(routes({ "volume describe": ok(JSON.stringify(attached)) }));
        const first = await run([
            "server",
            "create",
            "--name",
            "web-2",
            "--machine-type",
            "g2i.1",
            "--boot-volume",
            BOOT_VOLUME,
            "--network",
            NETWORK,
        ]);
        expect(first.exitCode).toBe(2);
        expect(first.stdout).toContain("must be detached");
        const data = { id: BOOT_VOLUME, name: "data", bootable: false, serverId: "" };
        fakeStackit(routes({ "volume describe": ok(JSON.stringify(data)) }));
        const second = await run([
            "server",
            "create",
            "--name",
            "web-2",
            "--machine-type",
            "g2i.1",
            "--boot-volume",
            BOOT_VOLUME,
            "--network",
            NETWORK,
        ]);
        expect(second.exitCode).toBe(2);
        expect(second.stdout).toContain("is not bootable");
    });

    it("refuses a managed security group", async () => {
        const managed = [{ id: "cccccccc-0000-4000-8000-000000000009", name: "shoot--abc--def", labels: {} }];
        const calls = fakeStackit(
            routes({
                "security-group list": ok(JSON.stringify(managed)),
                "security-group describe": ok(JSON.stringify(managed[0])),
            }),
        );
        const { stdout, exitCode } = await run([...IMAGE_ARGS, "--security-group", "shoot--abc--def", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each([
        ["a name", { name: "shoot--x--y", labels: {} }],
        ["a label", { name: "backend", labels: { "kubernetes.io-cluster-abc": "1" } }],
    ])("refuses a managed network by %s, in the preview too", async (_what, overrides) => {
        const network = { ...(JSON.parse(fixtureItem("networks", 0)) as Record<string, unknown>), ...overrides };
        const calls = fakeStackit(routes({ "network describe": ok(JSON.stringify(network)) }));
        for (const extra of [[], ["--confirm"]]) {
            const { stdout, exitCode } = await run([...IMAGE_ARGS, ...extra]);
            expect(exitCode).toBe(1);
            expect(stdout).toContain("code: MANAGED_RESOURCE");
            expect(stdout).toContain("network ");
        }
        expect(writeCalls(calls)).toEqual([]);
    });

    it("a timed-out run is TIMEOUT with the show help by name", async () => {
        fakeStackit(routes({ "server create": { stdout: "", stderr: "", exitCode: null, timedOut: true } }));
        const { stdout, exitCode } = await run([...IMAGE_ARGS, "--confirm", "--wait", "30", "--region", "eu02"]);
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            [
                "error: the stackit CLI did not finish `stackit server create` within 30s",
                "code: TIMEOUT",
                "help[2]:",
                "  - StackIT may still be working on it",
                "  - Run `stackit-axi server show web-2 --region eu02` to check the state",
                "",
            ].join("\n"),
        );
    });

    it("a 409 is CONFLICT", async () => {
        fakeStackit(
            routes({
                "server create": fail(
                    'Error: server create: 409 Conflict, status code 409, Body: {"code":409,"msg":"name exists"}',
                ),
            }),
        );
        const { stdout, exitCode } = await run([...IMAGE_ARGS, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: CONFLICT");
    });

    it("a 400 is VALIDATION_ERROR with the create help", async () => {
        fakeStackit(
            routes({
                "server create": fail(
                    'Error: server create: 400 Bad Request, status code 400, Body: {"code":400,"msg":"bad machine type"}',
                ),
            }),
        );
        const { stdout, exitCode } = await run([...IMAGE_ARGS, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("code: VALIDATION_ERROR");
        expect(stdout).toContain("bad machine type");
        expect(stdout).toContain("stackit-axi server create --help");
    });

    it("an unknown image is NOT_FOUND", async () => {
        fakeStackit(
            routes({ "image describe": fail("Error: describe image: 404 Not Found, status code 404, Body: {}") }),
        );
        const { stdout, exitCode } = await run(IMAGE_ARGS);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`image '${IMAGE}'`);
        expect(stdout).toContain("code: NOT_FOUND");
    });
});

describe("server delete", () => {
    const VOLUME_LIST = ok(fixture("volumes"));

    it("previews a server whose boot volume is deleted with it", async () => {
        const calls = fakeStackit({
            "server list": ok(fixture("servers")),
            "server describe": ok(fixture("server-describe")),
            "volume list": VOLUME_LIST,
        });
        const { stdout, exitCode } = await run(["server", "delete", "web-1"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([]);
        expect(stdout).toBe(
            [
                "preview:",
                "  server: web-1",
                `  id: ${WEB_1}`,
                "  status: ACTIVE (power RUNNING)",
                "  effect: deletes the server permanently",
                "  boot_volume: dddddddd-0000-4000-8000-000000000001 - deleted with the server",
                "  volumes: none",
                "  public_ips: 193.148.160.10 - not deleted",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi server delete ${WEB_1} --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("previews a kept boot volume and other attached volumes by name", async () => {
        const server = {
            ...(JSON.parse(fixture("server-describe")) as Record<string, unknown>),
            bootVolume: { id: "dddddddd-0000-4000-8000-000000000001", deleteOnTermination: false },
            volumes: ["dddddddd-0000-4000-8000-000000000001", "dddddddd-0000-4000-8000-000000000002"],
            nics: [],
        };
        fakeStackit({ "server describe": ok(JSON.stringify(server)), "volume list": VOLUME_LIST });
        const { stdout } = await run(["server", "delete", WEB_1]);
        expect(stdout).toContain("  boot_volume: dddddddd-0000-4000-8000-000000000001 - kept (detached)");
        expect(stdout).toContain(
            '  volumes: "data (dddddddd-0000-4000-8000-000000000002) - detached and kept, unless they were attached with --delete-on-termination"',
        );
        expect(stdout).toContain("  public_ips: none");
    });

    it("--confirm runs the exact argv and waits", async () => {
        const calls = fakeStackit({ "server describe": ok(fixture("server-describe")), "server delete": DONE });
        const { stdout, exitCode } = await run(["server", "delete", WEB_1, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([["server", "delete", WEB_1, "--assume-yes", "--async=false", ...TAIL]]);
        expect(resourceCalls(calls).find((c) => c.command === "server delete")?.options.timeoutMs).toBe(630_000);
        expect(stdout).toBe(
            [
                "server: web-1",
                `id: ${WEB_1}`,
                "result: delete done",
                "help[1]:",
                "  - Run `stackit-axi server list`",
                "",
            ].join("\n"),
        );
    });

    it("a timed-out run is TIMEOUT with the show help by ID", async () => {
        fakeStackit({
            "server describe": ok(fixture("server-describe")),
            "server delete": { stdout: "", stderr: "", exitCode: null, timedOut: true },
        });
        const { stdout, exitCode } = await run(["server", "delete", WEB_1, "--confirm", "--wait", "60"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: TIMEOUT");
        expect(stdout).toContain(`  - Run \`stackit-axi server show ${WEB_1}\` to check the state`);
    });

    it("a disabled service names the IaaS server service", async () => {
        fakeStackit({
            "server describe": ok(fixture("server-describe")),
            "server delete": fail("Error: This service isn't enabled for the current project."),
        });
        const { stdout, exitCode } = await run(["server", "delete", WEB_1, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`error: IaaS (servers) is not enabled for project ${PROJECT}`);
        expect(stdout).toContain("code: SERVICE_NOT_ENABLED");
    });

    it("--no-wait passes --async", async () => {
        const calls = fakeStackit({ "server describe": ok(fixture("server-describe")), "server delete": DONE });
        const { stdout } = await run(["server", "delete", WEB_1, "--confirm", "--no-wait"]);
        expect(writeCalls(calls)).toEqual([["server", "delete", WEB_1, "--assume-yes", "--async", ...TAIL]]);
        expect(stdout).toContain("result: delete requested (not waited)");
    });

    it("refuses a managed server", async () => {
        const server = {
            ...(JSON.parse(fixture("server-describe")) as Record<string, unknown>),
            name: "shoot--abc--def",
        };
        const calls = fakeStackit({ "server describe": ok(JSON.stringify(server)) });
        const { stdout, exitCode } = await run(["server", "delete", WEB_1, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("an ambiguous name is a usage error", async () => {
        fakeStackit({ "server list": ok(fixture("servers-duplicate")) });
        const { exitCode } = await run(["server", "delete", "web", "--confirm"]);
        expect(exitCode).toBe(2);
    });
});
