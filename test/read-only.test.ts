import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DONE, fakeStackit, fixture, ok, resourceCalls, run, serverWith, useSandbox, writeCalls } from "./helpers.js";

const sandbox = useSandbox();

const WEB_1 = "aaaaaaaa-0000-4000-8000-000000000001";
const INACTIVE = serverWith({ status: "INACTIVE", powerStatus: "STOPPED" });

/** config.json next to the context file (honours STACKIT_AXI_CONFIG_DIR). */
const configDirSettings = (): string => join(sandbox.dir(), "config", "config.json");
/** The owner's settings file, which the sandbox points away from the real home. */
const ownerSettings = (): string => join(sandbox.dir(), "owner", "config.json");

function writeSettings(path: string, content: string): void {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
}

describe("read-only mode", () => {
    it.each([
        ["the config dir", configDirSettings],
        ["the owner's home", ownerSettings],
    ])("readOnly in %s refuses server start before spawning it", async (_label, path) => {
        writeSettings(path(), JSON.stringify({ readOnly: true }));
        const calls = fakeStackit({ "server describe": INACTIVE, "server start": DONE });
        const { stdout, exitCode } = await run(["server", "start", WEB_1]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`error: "read-only mode is on (${path()}): \`stackit server start\` is refused"`);
        expect(stdout).toContain("code: READ_ONLY");
        expect(stdout).toContain(`The owner turns it off by removing "readOnly" from ${path()}`);
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each([
        [["server", "stop", WEB_1], "stackit-axi server stop", { "server describe": serverWith({}) }],
        [["public-ip", "create"], "stackit-axi public-ip create", {}],
        [
            ["dns", "record", "create", "example.com", "www", "A", "--record", "192.0.2.99"],
            "stackit-axi dns record create",
            { "dns zone list": ok(fixture("dns-zones")), "dns record-set list": ok("[]") },
        ],
    ])("refuses the preview of %j before rendering anything", async (args, command, routes) => {
        writeSettings(ownerSettings(), JSON.stringify({ readOnly: true }));
        const calls = fakeStackit(routes);
        const { stdout, exitCode } = await run(args);
        expect(exitCode).toBe(1);
        expect(stdout).toBe(
            [
                `error: "read-only mode is on (${ownerSettings()}): \`${command}\` is refused"`,
                "code: READ_ONLY",
                "help[1]:",
                `  - The owner turns it off by removing "readOnly" from ${ownerSettings()}`,
                "",
            ].join("\n"),
        );
        expect(writeCalls(calls)).toEqual([]);
    });

    it("refuses a confirmed write before spawning it", async () => {
        writeSettings(ownerSettings(), JSON.stringify({ readOnly: true }));
        const calls = fakeStackit({ "server describe": serverWith({}), "server stop": DONE });
        const { stdout, exitCode } = await run(["server", "stop", WEB_1, "--confirm"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: READ_ONLY");
        expect(stdout).toContain("`stackit server stop` is refused");
        expect(writeCalls(calls)).toEqual([]);
    });

    it.each([
        [["auth", "login"], "auth login"],
        [["auth", "logout"], "auth logout"],
    ])("refuses %j without any call", async (args, command) => {
        writeSettings(configDirSettings(), JSON.stringify({ readOnly: true }));
        const calls = fakeStackit({ [command]: ok("") });
        const { stdout, exitCode } = await run(args);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`\`stackit ${command}\` is refused`);
        expect(stdout).toContain("code: READ_ONLY");
        expect(calls).toEqual([]);
    });

    it("refuses auth activate-service-account without any call", async () => {
        writeSettings(configDirSettings(), JSON.stringify({ readOnly: true }));
        const key = join(sandbox.dir(), "sa-key.json");
        writeFileSync(key, "{}");
        const calls = fakeStackit({ "auth activate-service-account": ok("") });
        const { stdout, exitCode } = await run(["auth", "login", "--service-account-key-path", key]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("`stackit auth activate-service-account` is refused");
        expect(calls).toEqual([]);
    });

    it("reads and auth status keep working", async () => {
        writeSettings(ownerSettings(), JSON.stringify({ readOnly: true }));
        const calls = fakeStackit({ "server list": ok(fixture("servers")), "project list": ok("[]") });
        const list = await run(["server", "list"]);
        expect(list.exitCode).toBe(0);
        expect(list.stdout).toContain("web-1");
        const status = await run(["auth", "status"]);
        expect(status.exitCode).toBe(0);
        expect(status.stdout).toContain("auth: logged in");
        expect(resourceCalls(calls).map((c) => c.command)).toEqual(["server list", "project list"]);
    });

    it("readOnly false or absent keeps writes allowed", async () => {
        writeSettings(configDirSettings(), JSON.stringify({ readOnly: false }));
        writeSettings(ownerSettings(), JSON.stringify({ other: 1 }));
        const calls = fakeStackit({ "server describe": INACTIVE, "server start": DONE });
        const { exitCode } = await run(["server", "start", WEB_1]);
        expect(exitCode).toBe(0);
        expect(writeCalls(calls)).toHaveLength(1);
    });

    it.each([
        ["not JSON", "{nope", "it is not valid JSON"],
        ["an array", "[true]", "it is not a JSON object"],
        ["a string readOnly", '{"readOnly": "yes"}', '\\"readOnly\\" is not true or false'],
    ])(
        "a config.json that is %s is CONFIG_ERROR when a write needs it (fail closed)",
        async (_label, content, reason) => {
            writeSettings(ownerSettings(), content);
            const calls = fakeStackit({ "server describe": INACTIVE, "server start": DONE });
            const { stdout, exitCode } = await run(["server", "start", WEB_1]);
            expect(exitCode).toBe(1);
            expect(stdout).toContain(`settings file ${ownerSettings()} is invalid: ${reason}`);
            expect(stdout).toContain("code: CONFIG_ERROR");
            expect(writeCalls(calls)).toEqual([]);
        },
    );

    it("a corrupt config.json does not affect reads", async () => {
        writeSettings(configDirSettings(), "{nope");
        fakeStackit({ "server list": ok(fixture("servers")) });
        const { exitCode } = await run(["server", "list"]);
        expect(exitCode).toBe(0);
    });

    it("context shows read_only on with the file, and off without one", async () => {
        fakeStackit({});
        const off = await run(["context"]);
        expect(off.stdout).toContain("read_only: off");
        writeSettings(ownerSettings(), JSON.stringify({ readOnly: true }));
        const on = await run(["context"]);
        expect(on.exitCode).toBe(0);
        expect(on.stdout).toContain(`read_only: on (${ownerSettings()})`);
    });

    it("context reports a corrupt config.json as CONFIG_ERROR", async () => {
        writeSettings(configDirSettings(), "[]");
        fakeStackit({});
        const { stdout, exitCode } = await run(["context"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("code: CONFIG_ERROR");
    });
});
