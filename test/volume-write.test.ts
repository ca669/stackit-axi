import { describe, expect, it } from "vitest";
import {
    describeWith,
    DONE,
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
const VOL_BOOT = "dddddddd-0000-4000-8000-000000000001";
const VOL_DATA = "dddddddd-0000-4000-8000-000000000002";
const VOL_ARCHIVE = "dddddddd-0000-4000-8000-000000000003";
const NEW_VOL = "dddddddd-0000-4000-8000-0000000000ff";

const ARCHIVE = ok(fixtureItem("volumes", 2));
const DATA_ON_WEB_1 = describeWith("volumes", { serverId: WEB_1 }, 1);
const CREATE = ["volume", "create", "--name", "scratch", "--size", "50", "--availability-zone", "eu01-1"];

describe("volume create", () => {
    it("previews with only a list call and a rerun line without --confirm", async () => {
        const calls = fakeStackit({ "volume list": ok(fixture("volumes")) });
        const { stdout, exitCode } = await run([...CREATE, "--label", "env=dev"]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["volume list"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  name: scratch",
                "  size_gb: 50",
                "  availability_zone: eu01-1",
                "  performance_class: default",
                "  labels: env=dev",
                "  result: NOT executed - add --confirm",
                "help[2]:",
                `  - Run \`stackit-axi ${CREATE.join(" ")} --label env=dev --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "  - Billing starts when the volume is created",
                "",
            ].join("\n"),
        );
    });

    it("shows the given performance class and description in the preview", async () => {
        fakeStackit({ "volume list": ok("[]") });
        const { stdout } = await run([
            ...CREATE,
            "--performance-class",
            "storage_premium_perf4",
            "--description",
            "scratch space",
        ]);
        expect(stdout).toContain("  performance_class: storage_premium_perf4");
        expect(stdout).toContain("  description: scratch space");
    });

    it("--confirm runs the exact argv, waits and takes the id from the JSON", async () => {
        const calls = fakeStackit({ "volume list": ok("[]"), "volume create": ok(JSON.stringify({ id: NEW_VOL })) });
        const { stdout, exitCode } = await run([
            ...CREATE,
            "--performance-class",
            "storage_premium_perf4",
            "--description",
            "scratch space",
            "--label",
            "env=dev",
            "--label",
            "team=a",
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            [
                "volume",
                "create",
                "--name",
                "scratch",
                "--size",
                "50",
                "--availability-zone",
                "eu01-1",
                "--performance-class",
                "storage_premium_perf4",
                "--description",
                "scratch space",
                "--labels",
                "env=dev,team=a",
                "--assume-yes",
                "--async=false",
                ...TAIL,
            ],
        ]);
        expect(resourceCalls(calls).find((c) => c.command === "volume create")?.options.timeoutMs).toBe(630_000);
        expect(stdout).toBe(
            [
                "volume: scratch",
                `id: ${NEW_VOL}`,
                "result: create done",
                "help[1]:",
                `  - Run \`stackit-axi volume show ${NEW_VOL}\``,
                "",
            ].join("\n"),
        );
    });

    it("--no-wait passes --async and keeps the default process timeout", async () => {
        const calls = fakeStackit({ "volume list": ok("[]"), "volume create": ok(JSON.stringify({ id: NEW_VOL })) });
        const { stdout } = await run([...CREATE, "--confirm", "--no-wait"]);
        expect(writeCalls(calls)).toEqual([[...CREATE, "--assume-yes", "--async", ...TAIL]]);
        expect(resourceCalls(calls).find((c) => c.command === "volume create")?.options.timeoutMs).toBe(60_000);
        expect(stdout).toContain("result: create requested (not waited)");
    });

    it("a timed-out run is TIMEOUT with the show help by name", async () => {
        fakeStackit({
            "volume list": ok("[]"),
            "volume create": { stdout: "", stderr: "", exitCode: null, timedOut: true },
        });
        const { stdout, exitCode } = await run([...CREATE, "--confirm", "--wait", "30"]);
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            [
                "error: the stackit CLI did not finish `stackit volume create` within 30s",
                "code: TIMEOUT",
                "help[2]:",
                "  - StackIT may still be working on it",
                "  - Run `stackit-axi volume show scratch` to check the state",
                "",
            ].join("\n"),
        );
    });

    it("is a no-op when a volume with that name exists", async () => {
        const calls = fakeStackit({ "volume list": ok(fixture("volumes")) });
        const { stdout, exitCode } = await run([
            "volume",
            "create",
            "--name",
            "archive",
            "--size",
            "10",
            "--availability-zone",
            "eu01-1",
            "--confirm",
        ]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "volume: archive",
                `id: ${VOL_ARCHIVE}`,
                "size_gb: 500",
                "server: detached",
                "result: already exists (no-op)",
                "help[1]:",
                `  - Run \`stackit-axi volume show ${VOL_ARCHIVE}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("409 is CONFLICT", async () => {
        fakeStackit({
            "volume list": ok("[]"),
            "volume create": fail(
                'Error: volume create: 409 Conflict, status code 409, Body: {"code":409,"msg":"volume is locked"}',
            ),
        });
        const { stdout, exitCode } = await run([...CREATE, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "conflict (409): volume is locked"');
        expect(stdout).toContain("code: CONFLICT");
    });

    it("a quota error is QUOTA_EXCEEDED", async () => {
        fakeStackit({
            "volume list": ok("[]"),
            "volume create": fail(
                'Error: volume create: 400 Bad Request, status code 400, Body: {"code":400,"msg":"Quota exceeded for volumes"}',
            ),
        });
        const { stdout } = await run([...CREATE, "--confirm"]);
        expect(stdout).toContain("code: QUOTA_EXCEEDED");
    });

    it("400 is a usage error (exit 2) with the API message", async () => {
        fakeStackit({
            "volume list": ok("[]"),
            "volume create": fail(
                'Error: volume create: 400 Bad Request, status code 400, Body: {"code":400,"msg":"invalid performance class"}',
            ),
        });
        const { stdout, exitCode } = await run([...CREATE, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain('error: "StackIT rejected the request (400): invalid performance class"');
        expect(stdout).toContain("code: VALIDATION_ERROR");
    });

    it.each([
        ["a missing --name", ["--size", "50", "--availability-zone", "eu01-1"], "--name is required"],
        ["a missing --size", ["--name", "scratch", "--availability-zone", "eu01-1"], "--size is required"],
        ["a missing zone", ["--name", "scratch", "--size", "50"], "--availability-zone is required"],
        [
            "a bad name",
            ["--name", "-bad", "--size", "50", "--availability-zone", "eu01-1"],
            "invalid volume name '-bad'",
        ],
        [
            "a size of 0",
            ["--name", "scratch", "--size", "0", "--availability-zone", "eu01-1"],
            "--size must be between 1 and 10000, got 0",
        ],
        [
            "a size above 10000",
            ["--name", "scratch", "--size", "10001", "--availability-zone", "eu01-1"],
            "--size must be between 1 and 10000, got 10001",
        ],
        [
            "a bad zone",
            ["--name", "scratch", "--size", "50", "--availability-zone", "frankfurt"],
            "invalid --availability-zone 'frankfurt'",
        ],
        [
            "a bad label",
            ["--name", "scratch", "--size", "50", "--availability-zone", "eu01-1", "--label", "nokey"],
            "invalid label 'nokey' - expected key=value",
        ],
        [
            "an empty description",
            ["--name", "scratch", "--size", "50", "--availability-zone", "eu01-1", "--description", ""],
            "--description requires a non-empty value",
        ],
        [
            "a description starting with '-'",
            ["--name", "scratch", "--size", "50", "--availability-zone", "eu01-1", "--description=-x"],
            "--description may not start with '-'",
        ],
        [
            "a performance class starting with '-'",
            ["--name", "scratch", "--size", "50", "--availability-zone", "eu01-1", "--performance-class=--assume-yes"],
            "--performance-class may not start with '-'",
        ],
        [
            "a reserved label key",
            ["--name", "scratch", "--size", "50", "--availability-zone", "eu01-1", "--label", "lb.stackit.cloud=x"],
            "label key 'lb.stackit.cloud' is reserved for resources managed by StackIT",
        ],
        [
            "--wait above 1200",
            ["--name", "scratch", "--size", "50", "--availability-zone", "eu01-1", "--wait", "1201"],
            "--wait must be between 1 and 1200, got 1201",
        ],
        [
            "--wait with --no-wait",
            ["--name", "scratch", "--size", "50", "--availability-zone", "eu01-1", "--wait", "30", "--no-wait"],
            "--wait and --no-wait cannot be combined",
        ],
    ])("%s is a usage error before any call", async (_what, flagArgs, message) => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["volume", "create", ...flagArgs, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(message);
        expect(resourceCalls(calls)).toEqual([]);
    });
});

describe("volume delete", () => {
    it("previews by name with the ID in the rerun line and no write call", async () => {
        const calls = fakeStackit({ "volume list": ok(fixture("volumes")), "volume describe": ARCHIVE });
        const { stdout, exitCode } = await run(["volume", "delete", "archive"]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["volume list", "volume describe"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  volume: archive",
                `  id: ${VOL_ARCHIVE}`,
                "  size_gb: 500",
                "  status: AVAILABLE",
                "  effect: deletes the volume and its data permanently",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi volume delete ${VOL_ARCHIVE} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("--confirm runs the exact argv and waits", async () => {
        const calls = fakeStackit({ "volume describe": ARCHIVE, "volume delete": DONE });
        const { stdout, exitCode } = await run(["volume", "delete", VOL_ARCHIVE, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            ["volume", "delete", VOL_ARCHIVE, "--assume-yes", "--async=false", ...TAIL],
        ]);
        expect(resourceCalls(calls).find((c) => c.command === "volume delete")?.options.timeoutMs).toBe(630_000);
        expect(stdout).toBe(
            [
                "volume: archive",
                `id: ${VOL_ARCHIVE}`,
                "result: delete done",
                "help[1]:",
                "  - Run `stackit-axi volume list`",
                "",
            ].join("\n"),
        );
    });

    it("--no-wait passes --async and points to show", async () => {
        const calls = fakeStackit({ "volume describe": ARCHIVE, "volume delete": DONE });
        const { stdout } = await run(["volume", "delete", VOL_ARCHIVE, "--confirm", "--no-wait", "--project", PROJECT]);
        expect(writeCalls(calls)).toEqual([["volume", "delete", VOL_ARCHIVE, "--assume-yes", "--async", ...TAIL]]);
        expect(resourceCalls(calls).find((c) => c.command === "volume delete")?.options.timeoutMs).toBe(60_000);
        expect(stdout).toContain("result: delete requested (not waited)");
        expect(stdout).toContain(`Run \`stackit-axi volume show ${VOL_ARCHIVE} --project ${PROJECT}\``);
    });

    it("keeps the other flags in the rerun line", async () => {
        fakeStackit({ "volume describe": ARCHIVE });
        const { stdout } = await run(["volume", "delete", VOL_ARCHIVE, "--project", OTHER_PROJECT, "--wait", "30"]);
        expect(stdout).toContain(
            `Run \`stackit-axi volume delete ${VOL_ARCHIVE} --project ${OTHER_PROJECT} --wait 30 --region eu01 --confirm\` to execute`,
        );
    });

    it("a timed-out run is TIMEOUT with the show help", async () => {
        fakeStackit({
            "volume describe": ARCHIVE,
            "volume delete": { stdout: "", stderr: "", exitCode: null, timedOut: true },
        });
        const { stdout, exitCode } = await run(["volume", "delete", VOL_ARCHIVE, "--confirm", "--wait", "30"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: TIMEOUT");
        expect(stdout).toContain(`Run \`stackit-axi volume show ${VOL_ARCHIVE}\` to check the state`);
    });

    it("refuses an attached volume and points to detach", async () => {
        const calls = fakeStackit({ "volume describe": DATA_ON_WEB_1 });
        const { stdout, exitCode } = await run(["volume", "delete", VOL_DATA, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toBe(
            [
                `error: data is attached to server ${WEB_1}; detach it first`,
                "code: VALIDATION_ERROR",
                "help[1]:",
                `  - Run \`stackit-axi volume detach ${VOL_DATA}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("409 is CONFLICT with the show help", async () => {
        fakeStackit({
            "volume describe": ARCHIVE,
            "volume delete": fail(
                'Error: volume delete: 409 Conflict, status code 409, Body: {"code":409,"msg":"volume is in use"}',
            ),
        });
        const { stdout, exitCode } = await run(["volume", "delete", VOL_ARCHIVE, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "conflict (409): volume is in use"');
        expect(stdout).toContain(`Run \`stackit-axi volume show ${VOL_ARCHIVE}\` to see the current state`);
    });

    it("an ambiguous name is a usage error without a write call", async () => {
        const dup = JSON.parse(fixture("volumes")) as Record<string, unknown>[];
        const calls = fakeStackit({ "volume list": ok(JSON.stringify([...dup, { ...dup[2], id: NEW_VOL }])) });
        const { stdout, exitCode } = await run(["volume", "delete", "archive", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("2 volumes match 'archive' - use an ID");
        expect(writeCalls(calls)).toEqual([]);
    });
});

describe("volume attach", () => {
    const WEB = serverWith({});

    it("previews with only list/describe calls and no write", async () => {
        const calls = fakeStackit({
            "volume list": ok(fixture("volumes")),
            "volume describe": ARCHIVE,
            "server list": ok(fixture("servers")),
            "server describe": WEB,
        });
        const { stdout, exitCode } = await run(["volume", "attach", "archive", "--server", "web-1"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  volume: archive",
                `  id: ${VOL_ARCHIVE}`,
                `  server: web-1 (${WEB_1})`,
                "  delete_on_termination: no",
                "  effect: attaches the volume as an additional disk; the OS sees a new block device",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi volume attach ${VOL_ARCHIVE} --server ${WEB_1} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("previews --delete-on-termination", async () => {
        fakeStackit({ "volume describe": ARCHIVE, "server describe": WEB });
        const { stdout } = await run(["volume", "attach", VOL_ARCHIVE, "--server", WEB_1, "--delete-on-termination"]);
        expect(stdout).toContain("  delete_on_termination: yes - deleted with the server");
    });

    it("--confirm runs the exact argv without wait flags", async () => {
        const calls = fakeStackit({ "volume describe": ARCHIVE, "server describe": WEB, "server volume attach": DONE });
        const { stdout, exitCode } = await run(["volume", "attach", VOL_ARCHIVE, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            ["server", "volume", "attach", VOL_ARCHIVE, "--server-id", WEB_1, "--assume-yes", ...TAIL],
        ]);
        expect(stdout).toBe(
            [
                "volume: archive",
                `id: ${VOL_ARCHIVE}`,
                `server: web-1 (${WEB_1})`,
                "result: attached",
                "help[1]:",
                `  - Run \`stackit-axi volume show ${VOL_ARCHIVE}\``,
                "",
            ].join("\n"),
        );
    });

    it("--delete-on-termination is passed as a switch", async () => {
        const calls = fakeStackit({ "volume describe": ARCHIVE, "server describe": WEB, "server volume attach": DONE });
        await run(["volume", "attach", VOL_ARCHIVE, "--server", WEB_1, "--delete-on-termination", "--confirm"]);
        expect(writeCalls(calls)).toEqual([
            [
                "server",
                "volume",
                "attach",
                VOL_ARCHIVE,
                "--server-id",
                WEB_1,
                "--assume-yes",
                "--delete-on-termination",
                ...TAIL,
            ],
        ]);
    });

    it("does not accept wait flags", async () => {
        fakeStackit({});
        const { exitCode, stdout } = await run(["volume", "attach", VOL_ARCHIVE, "--server", WEB_1, "--no-wait"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("unknown flag --no-wait");
    });

    it("needs --server", async () => {
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["volume", "attach", VOL_ARCHIVE, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("--server is required");
        expect(resourceCalls(calls)).toEqual([]);
    });

    it("is a no-op when already attached to that server", async () => {
        const calls = fakeStackit({ "volume describe": DATA_ON_WEB_1, "server describe": WEB });
        const { stdout, exitCode } = await run(["volume", "attach", VOL_DATA, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "volume: data",
                `id: ${VOL_DATA}`,
                `server: web-1 (${WEB_1})`,
                "result: already attached to web-1 (no-op)",
                "help[1]:",
                `  - Run \`stackit-axi volume show ${VOL_DATA}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses a volume attached to another server", async () => {
        const calls = fakeStackit({ "volume describe": ok(fixtureItem("volumes", 1)), "server describe": WEB });
        const { stdout, exitCode } = await run(["volume", "attach", VOL_DATA, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(
            "error: data is attached to server aaaaaaaa-0000-4000-8000-000000000002; detach it first",
        );
        expect(stdout).toContain(`Run \`stackit-axi volume detach ${VOL_DATA}\``);
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses an availability zone mismatch", async () => {
        const calls = fakeStackit({
            "volume describe": describeWith("volumes", { availabilityZone: "eu01-2" }, 2),
            "server describe": WEB,
        });
        const { stdout, exitCode } = await run(["volume", "attach", VOL_ARCHIVE, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("volume is in eu01-2, server web-1 in eu01-1");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses a managed volume and a managed server", async () => {
        const managedVolume = fakeStackit({
            "volume describe": describeWith("volumes", { name: "pv-shoot--abc--pvc-1" }, 2),
            "server describe": WEB,
        });
        const first = await run(["volume", "attach", VOL_ARCHIVE, "--server", WEB_1, "--confirm"]);
        expect(first.exitCode).toBe(1);
        expect(first.stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(managedVolume)).toEqual([]);

        const managedServer = fakeStackit({
            "volume describe": ARCHIVE,
            "server describe": serverWith({ labels: { "stackit.cloud/managed-by": "ske" } }),
        });
        const second = await run(["volume", "attach", VOL_ARCHIVE, "--server", WEB_1, "--confirm"]);
        expect(second.exitCode).toBe(1);
        expect(second.stdout).toContain("error: server 'web-1'");
        expect(second.stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(managedServer)).toEqual([]);
    });

    it("an ambiguous server name is a usage error without a write call", async () => {
        const calls = fakeStackit({ "volume describe": ARCHIVE, "server list": ok(fixture("servers-duplicate")) });
        const { stdout, exitCode } = await run(["volume", "attach", VOL_ARCHIVE, "--server", "web", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("2 servers match 'web' - use an ID");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("409 is CONFLICT", async () => {
        fakeStackit({
            "volume describe": ARCHIVE,
            "server describe": WEB,
            "server volume attach": fail(
                'Error: server volume attach: 409 Conflict, status code 409, Body: {"code":409,"msg":"volume is busy"}',
            ),
        });
        const { stdout, exitCode } = await run(["volume", "attach", VOL_ARCHIVE, "--server", WEB_1, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('error: "conflict (409): volume is busy"');
        expect(stdout).toContain("code: CONFLICT");
    });
});

describe("volume detach", () => {
    const WEB = serverWith({});

    it("previews with the server by name and ID and no write", async () => {
        const calls = fakeStackit({ "volume describe": DATA_ON_WEB_1, "server describe": WEB });
        const { stdout, exitCode } = await run(["volume", "detach", VOL_DATA]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([]);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["volume describe", "server describe"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  volume: data",
                `  id: ${VOL_DATA}`,
                `  server: web-1 (${WEB_1})`,
                "  effect: detaches the volume; unmount it in the OS first or data may be lost",
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi volume detach ${VOL_DATA} --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("--confirm runs the exact argv without wait flags", async () => {
        const calls = fakeStackit({
            "volume describe": DATA_ON_WEB_1,
            "server describe": WEB,
            "server volume detach": DONE,
        });
        const { stdout, exitCode } = await run(["volume", "detach", VOL_DATA, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            ["server", "volume", "detach", VOL_DATA, "--server-id", WEB_1, "--assume-yes", ...TAIL],
        ]);
        expect(stdout).toBe(
            [
                "volume: data",
                `id: ${VOL_DATA}`,
                `server: web-1 (${WEB_1})`,
                "result: detached",
                "help[1]:",
                `  - Run \`stackit-axi volume show ${VOL_DATA}\``,
                "",
            ].join("\n"),
        );
    });

    it("is a no-op for a detached volume", async () => {
        const calls = fakeStackit({ "volume describe": ARCHIVE });
        const { stdout, exitCode } = await run(["volume", "detach", VOL_ARCHIVE, "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "volume: archive",
                `id: ${VOL_ARCHIVE}`,
                "server: detached",
                "result: already detached (no-op)",
                "help[1]:",
                `  - Run \`stackit-axi volume show ${VOL_ARCHIVE}\``,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses the boot volume of its server", async () => {
        const calls = fakeStackit({ "volume describe": ok(fixtureItem("volumes", 0)), "server describe": WEB });
        const { stdout, exitCode } = await run(["volume", "detach", VOL_BOOT, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain(`error: ${VOL_BOOT} is the boot volume of server web-1; it cannot be detached`);
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses a managed volume and a managed server", async () => {
        const managedVolume = fakeStackit({
            "volume describe": describeWith("volumes", { labels: { "lb.stackit.cloud": "x" } }, 1),
        });
        const first = await run(["volume", "detach", VOL_DATA, "--confirm"]);
        expect(first.exitCode).toBe(1);
        expect(first.stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(managedVolume)).toEqual([]);

        const managedServer = fakeStackit({
            "volume describe": DATA_ON_WEB_1,
            "server describe": serverWith({ name: "shoot--abc--pool-1" }),
        });
        const second = await run(["volume", "detach", VOL_DATA, "--confirm"]);
        expect(second.exitCode).toBe(1);
        expect(second.stdout).toContain("code: MANAGED_RESOURCE");
        expect(writeCalls(managedServer)).toEqual([]);
    });

    it("an ambiguous volume name is a usage error without a write call", async () => {
        const dup = JSON.parse(fixture("volumes")) as Record<string, unknown>[];
        const calls = fakeStackit({ "volume list": ok(JSON.stringify([...dup, { ...dup[1], id: NEW_VOL }])) });
        const { stdout, exitCode } = await run(["volume", "detach", "data", "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("2 volumes match 'data' - use an ID");
        expect(writeCalls(calls)).toEqual([]);
    });

    it("400 is a usage error (exit 2) with the API message", async () => {
        fakeStackit({
            "volume describe": DATA_ON_WEB_1,
            "server describe": WEB,
            "server volume detach": fail(
                'Error: server volume detach: 400 Bad Request, status code 400, Body: {"code":400,"msg":"volume is in use"}',
            ),
        });
        const { stdout, exitCode } = await run(["volume", "detach", VOL_DATA, "--confirm"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain('error: "StackIT rejected the request (400): volume is in use"');
    });
});

describe("volume subcommands", () => {
    it("the unknown-subcommand hint lists the write subcommands", async () => {
        fakeStackit({});
        const { stdout, exitCode } = await run(["volume", "resize"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("subcommands: list, show <id|name>, create, delete, attach, detach");
    });
});
