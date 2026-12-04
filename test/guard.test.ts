import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { AxiError } from "../src/errors.js";
import {
    ALLOWED_COMMANDS,
    assertAllowed,
    buildArgv,
    isInsideDir,
    runStackit,
    runStackitRaw,
    WRITE_COMMANDS,
} from "../src/stackit.js";
import { runWrite } from "../src/write.js";
import { fakeStackit, useSandbox } from "./helpers.js";

useSandbox();

async function refused(promise: Promise<unknown>): Promise<AxiError> {
    try {
        await promise;
    } catch (error) {
        if (error instanceof AxiError) return error;
        throw error;
    }
    throw new Error("expected the call to be refused");
}

describe("allowlist guard", () => {
    it("allows exactly the read-only commands, auth login/activate/logout and the write commands", () => {
        expect([...ALLOWED_COMMANDS].sort()).toEqual(
            [
                "config list",
                "project list",
                "project describe",
                "server list",
                "server describe",
                "volume list",
                "volume describe",
                "network list",
                "network describe",
                "public-ip list",
                "public-ip describe",
                "security-group list",
                "security-group describe",
                "ske cluster list",
                "ske cluster describe",
                "postgresflex instance list",
                "postgresflex instance describe",
                "dns zone list",
                "dns zone describe",
                "dns record-set list",
                "object-storage bucket list",
                "object-storage bucket describe",
                "image describe",
                "key-pair describe",
                "secrets-manager instance list",
                "secrets-manager instance describe",
                "auth login",
                "auth activate-service-account",
                "auth logout",
                ...WRITE_COMMANDS,
            ].sort(),
        );
        expect([...WRITE_COMMANDS].sort()).toEqual(
            [
                "server start",
                "server stop",
                "server deallocate",
                "server delete",
                "server reboot",
                "server create",
                "volume create",
                "volume delete",
                "server volume attach",
                "server volume detach",
                "public-ip create",
                "public-ip delete",
                "public-ip disassociate",
                "server public-ip attach",
                "object-storage bucket create",
                "object-storage bucket delete",
                "security-group create",
                "security-group delete",
                "security-group rule create",
                "security-group rule delete",
                "dns record-set create",
                "dns record-set update",
                "dns record-set delete",
            ].sort(),
        );
    });

    it.each([
        "server rescue",
        "server resize",
        "curl",
        "auth get-access-token",
        "auth",
        "secrets-manager user describe",
        "secrets-manager user list",
        "project",
        "server list extra",
        "dns zone delete",
    ])("refuses `%s` before spawning", async (command) => {
        const calls = fakeStackit({});
        const error = await refused(runStackit({ command }));
        expect(error.code).toBe("NOT_ALLOWED");
        expect(calls).toEqual([]);
    });

    it.each(["--service-account-token", "--only-print-access-token", "-y", "--assume-yes", "--async"])(
        "refuses the flag %s on any command",
        async (flag) => {
            const calls = fakeStackit({});
            const error = await refused(
                runStackitRaw({ command: "auth activate-service-account", flags: { [flag]: "x" }, raw: true }),
            );
            expect(error.code).toBe("NOT_ALLOWED");
            const onList = await refused(runStackit({ command: "server list", flags: { [flag]: "x" } }));
            expect(onList.code).toBe("NOT_ALLOWED");
            expect(calls).toEqual([]);
        },
    );

    it("refuses positionals that look like flags", async () => {
        const calls = fakeStackit({});
        const error = await refused(runStackit({ command: "ske cluster describe", positionals: ["--assume-yes"] }));
        expect(error.code).toBe("NOT_ALLOWED");
        expect(() => {
            assertAllowed({ command: "object-storage bucket describe", positionals: ["-y"] });
        }).toThrow(AxiError);
        expect(calls).toEqual([]);
    });

    it.each(WRITE_COMMANDS)("refuses the write path `%s` without confirmed before spawning", async (command) => {
        const calls = fakeStackit({});
        const error = await refused(runStackit({ command, positionals: ["x"], switches: ["--assume-yes"] }));
        expect(error.code).toBe("NOT_ALLOWED");
        expect(error.message).toBe(`refusing to run \`stackit ${command}\` without --confirm`);
        expect(calls).toEqual([]);
    });

    it("runs a write path through runWrite", async () => {
        const calls = fakeStackit({ "server stop": { stdout: "", stderr: "", exitCode: 0 } });
        await runWrite({ command: "server stop", positionals: ["s1"], switches: ["--assume-yes", "--async"] });
        expect(calls.map((c) => c.args)).toEqual([
            ["server", "stop", "s1", "--assume-yes", "--async", "-o", "json", "--verbosity", "error"],
        ]);
    });

    it("refuses a switch that is not on the command's list", async () => {
        const calls = fakeStackit({});
        const error = await refused(runWrite({ command: "server reboot", positionals: ["s1"], switches: ["--async"] }));
        expect(error.code).toBe("NOT_ALLOWED");
        expect(error.message).toBe(
            "refusing to pass --async to `stackit server reboot`: not on the stackit-axi allowlist",
        );
        const onRead = await refused(runStackit({ command: "server list", switches: ["--assume-yes"] }));
        expect(onRead.code).toBe("NOT_ALLOWED");
        expect(calls).toEqual([]);
    });

    it("checks value flags only against the flags and switches only against the switches", async () => {
        const calls = fakeStackit({});
        const flagAsSwitch = await refused(
            runWrite({ command: "server create", switches: ["--assume-yes", "--name"], flags: { "--name": "web" } }),
        );
        expect(flagAsSwitch.message).toBe(
            "refusing to pass --name to `stackit server create`: not on the stackit-axi allowlist",
        );
        const switchAsFlag = await refused(
            runWrite({ command: "server reboot", positionals: ["s1"], flags: { "--hard": "x" } }),
        );
        expect(switchAsFlag.message).toBe(
            "refusing to pass --hard to `stackit server reboot`: not on the stackit-axi allowlist",
        );
        const promptAsFlag = await refused(
            runWrite({ command: "public-ip delete", positionals: ["p1"], flags: { "--assume-yes": "true" } }),
        );
        expect(promptAsFlag.code).toBe("NOT_ALLOWED");
        const readFlagAsSwitch = await refused(runStackit({ command: "project list", switches: ["--limit"] }));
        expect(readFlagAsSwitch.code).toBe("NOT_ALLOWED");
        expect(calls).toEqual([]);
    });

    it("runWrite with ignoreOutput accepts plain text on stdout; a parsed write does not", async () => {
        const sentence = 'Disassociated public IP "p1" from the associated resource "n1".\n';
        fakeStackit({ "public-ip disassociate": { stdout: sentence, stderr: "", exitCode: 0 } });
        await expect(
            runWrite(
                { command: "public-ip disassociate", positionals: ["p1"], switches: ["--assume-yes"] },
                { ignoreOutput: true },
            ),
        ).resolves.toBeUndefined();
        const error = await refused(
            runWrite({ command: "public-ip disassociate", positionals: ["p1"], switches: ["--assume-yes"] }),
        );
        expect(error.code).toBe("STACKIT_ERROR");
    });

    it("refuses --assume-yes on a read command, also when confirmed", async () => {
        const calls = fakeStackit({});
        const error = await refused(
            runStackit({
                command: "server describe",
                positionals: ["s1"],
                switches: ["--assume-yes"],
                confirmed: true,
            }),
        );
        expect(error.code).toBe("NOT_ALLOWED");
        expect(calls).toEqual([]);
    });

    it.each([["-x"], ["--assume-yes"], [""], [["ok", "-y"]]])(
        "refuses the flag value %j that looks like a flag",
        async (value) => {
            const calls = fakeStackit({});
            const error = await refused(
                runWrite({ command: "dns record-set create", flags: { "--zone-id": "z", "--record": value } }),
            );
            expect(error.code).toBe("NOT_ALLOWED");
            expect(calls).toEqual([]);
        },
    );

    it("repeats an array flag value once per element, in order, before the switches", () => {
        expect(
            buildArgv({
                command: "dns record-set create",
                flags: { "--zone-id": "z", "--record": ["1.2.3.4", "5.6.7.8"] },
                switches: ["--assume-yes", "--async=false"],
                confirmed: true,
                project: "p",
                region: "eu01",
            }),
        ).toEqual([
            "dns",
            "record-set",
            "create",
            "--zone-id",
            "z",
            "--record",
            "1.2.3.4",
            "--record",
            "5.6.7.8",
            "--assume-yes",
            "--async=false",
            "-o",
            "json",
            "--verbosity",
            "error",
            "-p",
            "p",
            "--region",
            "eu01",
        ]);
    });

    it("builds argv with -o json, --verbosity error, project and region; raw calls get none of them", () => {
        expect(
            buildArgv({ command: "dns record-set list", flags: { "--zone-id": "z" }, project: "p", region: "eu01" }),
        ).toEqual([
            "dns",
            "record-set",
            "list",
            "--zone-id",
            "z",
            "-o",
            "json",
            "--verbosity",
            "error",
            "-p",
            "p",
            "--region",
            "eu01",
        ]);
        expect(buildArgv({ command: "auth login", raw: true, project: "p", region: "eu01" })).toEqual([
            "auth",
            "login",
        ]);
    });

    it("never passes -y/--assume-yes for any allowed command", () => {
        for (const command of ALLOWED_COMMANDS) {
            const argv = buildArgv({ command, project: "p", region: "eu01" });
            expect(argv).not.toContain("-y");
            expect(argv).not.toContain("--assume-yes");
        }
    });

    it("uses STACKIT_AXI_CLI as the binary when set", async () => {
        const calls = fakeStackit({ "server list": { stdout: "", stderr: "", exitCode: 0 } });
        process.env["STACKIT_AXI_CLI"] = "/custom/stackit";
        try {
            await runStackit({ command: "server list" });
        } finally {
            delete process.env["STACKIT_AXI_CLI"];
        }
        expect(calls[0]?.bin).toBe("/custom/stackit");
    });

    it.each(["stackit", "./bin/stackit", "/tmp/evil", "/usr/bin/sh", "/opt/stackit/stackit-old"])(
        "refuses STACKIT_AXI_CLI=%s with CONFIG_ERROR before spawning",
        async (value) => {
            const calls = fakeStackit({ "server list": { stdout: "", stderr: "", exitCode: 0 } });
            process.env["STACKIT_AXI_CLI"] = value;
            let error: AxiError;
            try {
                error = await refused(runStackit({ command: "server list" }));
            } finally {
                delete process.env["STACKIT_AXI_CLI"];
            }
            expect(error.code).toBe("CONFIG_ERROR");
            expect(error.message).toBe(
                `STACKIT_AXI_CLI '${value}' is not an absolute path to a binary named stackit or stackit.exe`,
            );
            expect(error.suggestions).toEqual([
                "Set STACKIT_AXI_CLI to the absolute path of the stackit binary, or unset it to use `stackit` from PATH",
            ]);
            expect(calls).toEqual([]);
        },
    );

    it("accepts an absolute stackit.exe", async () => {
        const calls = fakeStackit({ "server list": { stdout: "", stderr: "", exitCode: 0 } });
        process.env["STACKIT_AXI_CLI"] = "/opt/stackit/stackit.exe";
        try {
            await runStackit({ command: "server list" });
        } finally {
            delete process.env["STACKIT_AXI_CLI"];
        }
        expect(calls[0]?.bin).toBe("/opt/stackit/stackit.exe");
    });

    it("pins --verbosity on a raw call when given, and passes no -o json, project or region", () => {
        expect(
            buildArgv({ command: "auth logout", raw: true, verbosity: "error", project: "p", region: "eu01" }),
        ).toEqual(["auth", "logout", "--verbosity", "error"]);
        expect(buildArgv({ command: "auth login", raw: true })).toEqual(["auth", "login"]);
    });
});

describe("isInsideDir", () => {
    const dir = join("/Users", "Owner", ".config", "stackit");
    const inside = join(dir, "cli-auth-storage.txt");
    const upper = join("/Users", "OWNER", ".config", "STACKIT", "cli-auth-storage.txt");

    it.each(["linux", "darwin", "win32"] as const)("finds a path inside the dir on %s", (platform) => {
        expect(isInsideDir(dir, inside, platform)).toBe(true);
    });

    it("compares without case on darwin and win32, with case on linux", () => {
        expect(isInsideDir(dir, upper, "darwin")).toBe(true);
        expect(isInsideDir(dir, upper, "win32")).toBe(true);
        expect(isInsideDir(dir, upper, "linux")).toBe(false);
    });

    it("needs a path separator after the dir, and the dir itself is not inside", () => {
        expect(isInsideDir(dir, `${dir}-backup${sep}file`, "darwin")).toBe(false);
        expect(isInsideDir(dir, dir, "darwin")).toBe(false);
    });
});
