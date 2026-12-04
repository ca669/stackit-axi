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

const LIST = { "object-storage bucket list": ok(fixture("buckets")) };

describe("object-storage create", () => {
    it("previews with only the list call", async () => {
        const calls = fakeStackit(LIST);
        const { stdout, exitCode } = await run(["object-storage", "create", "new-bucket"]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["object-storage bucket list"]);
        expect(stdout).toBe(
            [
                "preview:",
                `  project: Analytics (${PROJECT})`,
                "  region: eu01",
                "  bucket: new-bucket",
                "  object_lock: disabled",
                '  effect: "creates the bucket; bucket names are global across StackIT, so a name taken elsewhere fails with a conflict"',
                "  result: NOT executed - add --confirm",
                "help[1]:",
                `  - Run \`stackit-axi object-storage create new-bucket --project ${PROJECT} --region eu01 --confirm\` to execute`,
                "",
            ].join("\n"),
        );
    });

    it("previews object lock as permanent", async () => {
        fakeStackit(LIST);
        const { stdout } = await run(["object-storage", "create", "new-bucket", "--object-lock"]);
        expect(stdout).toContain("object_lock: enabled - cannot be disabled later");
        expect(stdout).toContain(`create new-bucket --object-lock --project ${PROJECT} --region eu01 --confirm`);
    });

    it("--confirm runs the exact argv and waits", async () => {
        const calls = fakeStackit({ ...LIST, "object-storage bucket create": ok("") });
        const { stdout, exitCode } = await run(["object-storage", "create", "new-bucket", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toEqual([
            ["object-storage", "bucket", "create", "new-bucket", "--assume-yes", "--async=false", ...TAIL],
        ]);
        expect(resourceCalls(calls).find((c) => c.command === "object-storage bucket create")?.options.timeoutMs).toBe(
            630_000,
        );
        expect(stdout).toBe(
            [
                "bucket: new-bucket",
                "region: eu01",
                "result: create done",
                "help[1]:",
                "  - Run `stackit-axi object-storage show new-bucket`",
                "",
            ].join("\n"),
        );
    });

    it("--object-lock and --no-wait add their switches", async () => {
        const calls = fakeStackit({ ...LIST, "object-storage bucket create": ok("") });
        const { stdout } = await run([
            "object-storage",
            "create",
            "new-bucket",
            "--object-lock",
            "--confirm",
            "--no-wait",
        ]);
        expect(writeCalls(calls)).toEqual([
            [
                "object-storage",
                "bucket",
                "create",
                "new-bucket",
                "--assume-yes",
                "--object-lock-enabled",
                "--async",
                ...TAIL,
            ],
        ]);
        expect(stdout).toContain("result: create requested (not waited)");
    });

    it("is a no-op when the bucket exists", async () => {
        const calls = fakeStackit(LIST);
        const { stdout, exitCode } = await run(["object-storage", "create", "assets", "--confirm"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                "bucket: assets",
                "region: eu01",
                'url: "https://assets.object.storage.eu01.onstackit.cloud"',
                "result: already exists (no-op)",
                "help[1]:",
                "  - Run `stackit-axi object-storage show assets`",
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each(["A-bucket", "ab", "abc-", "has_underscore", "x".repeat(64), "dot.name"])(
        "rejects the invalid name %s before any call",
        async (name) => {
            const calls = fakeStackit({});
            const { stdout, exitCode } = await run(["object-storage", "create", name]);
            expect(exitCode).toBe(2);
            expect(stdout).toContain("invalid bucket name");
            expect(resourceCalls(calls)).toEqual([]);
        },
    );

    it.each(["abc", "a-b", "x".repeat(63)])("accepts the valid name %s", async (name) => {
        fakeStackit(LIST);
        const { exitCode } = await run(["object-storage", "create", name]);
        expect(exitCode).toBe(0);
    });

    it("a 409 with a detail body is a conflict with the global-name hint", async () => {
        fakeStackit({
            ...LIST,
            "object-storage bucket create": fail(
                'Error: object-storage bucket create: 409 Conflict, status code 409, Body: {"detail":"bucket name already taken"}',
            ),
        });
        const { stdout, exitCode } = await run(["object-storage", "create", "new-bucket", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("conflict (409): bucket name already taken");
        expect(stdout).toContain("Bucket names are global across StackIT");
    });

    it("a timed-out run is TIMEOUT with the show help", async () => {
        fakeStackit({
            ...LIST,
            "object-storage bucket create": { stdout: "", stderr: "", exitCode: null, timedOut: true },
        });
        const { stdout } = await run(["object-storage", "create", "new-bucket", "--confirm", "--wait", "30"]);
        expect(stdout).toContain("code: TIMEOUT");
        expect(stdout).toContain("  - Run `stackit-axi object-storage show new-bucket` to check the state");
    });
});

describe("object-storage delete", () => {
    const describeAssets = ok(fixture("bucket-describe"));

    it("previews with only a describe call", async () => {
        const calls = fakeStackit({ "object-storage bucket describe": describeAssets });
        const { stdout, exitCode } = await run(["object-storage", "delete", "assets"]);
        expect(exitCode).toBe(0);
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["object-storage bucket describe"]);
        expect(stdout).toContain("bucket: assets");
        expect(stdout).toContain(
            "effect: deletes the bucket permanently; StackIT refuses a bucket that still holds objects",
        );
        expect(stdout).toContain("result: NOT executed - add --confirm");
        expect(stdout).toContain(
            `Run \`stackit-axi object-storage delete assets --project ${PROJECT} --region eu01 --confirm\` to execute`,
        );
    });

    it("--confirm runs the exact argv", async () => {
        const calls = fakeStackit({
            "object-storage bucket describe": describeAssets,
            "object-storage bucket delete": ok(""),
        });
        const { stdout } = await run(["object-storage", "delete", "assets", "--confirm"]);
        expect(writeCalls(calls)).toEqual([
            ["object-storage", "bucket", "delete", "assets", "--assume-yes", "--async=false", ...TAIL],
        ]);
        expect(stdout).toContain("bucket: assets");
        expect(stdout).toContain("result: delete done");
    });

    it("--no-wait passes --async", async () => {
        const calls = fakeStackit({
            "object-storage bucket describe": describeAssets,
            "object-storage bucket delete": ok(""),
        });
        const { stdout } = await run(["object-storage", "delete", "assets", "--confirm", "--no-wait"]);
        expect(writeCalls(calls)[0]).toContain("--async");
        expect(stdout).toContain("result: delete requested (not waited)");
    });

    it("an unknown bucket is NOT_FOUND", async () => {
        fakeStackit({ "object-storage bucket describe": fail("Error: describe: request failed (404): not found") });
        const { stdout, exitCode } = await run(["object-storage", "delete", "missing", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: NOT_FOUND");
    });

    it("a 409 with a detail body is a conflict with the empty-bucket help", async () => {
        fakeStackit({
            "object-storage bucket describe": describeAssets,
            "object-storage bucket delete": fail(
                'Error: object-storage bucket delete: 409 Conflict, status code 409, Body: {"detail":"bucket is not empty"}',
            ),
        });
        const { stdout, exitCode } = await run(["object-storage", "delete", "assets", "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("conflict (409): bucket is not empty");
        expect(stdout).toContain("Empty the bucket first (with an S3 client and Object Storage credentials)");
        expect(stdout).toContain("Run `stackit-axi object-storage show assets`");
    });

    it("the help lists the write subcommands", async () => {
        const { stdout } = await run(["object-storage", "--help"]);
        expect(stdout).toContain("subcommands[4]:");
        expect(stdout).toContain("create <bucket>, delete <bucket>");
    });
});
