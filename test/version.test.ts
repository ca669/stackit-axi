import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tryFastPath } from "axi-sdk-js/fast-path";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";
import { run, useSandbox } from "./helpers.js";

useSandbox();

describe("version", () => {
    it("equals package.json's version", () => {
        const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf-8")) as {
            version: string;
        };
        expect(VERSION).toBe(pkg.version);
    });

    it.each(["-v", "-V", "--version"])("the fast path and the full CLI print the same for %s", async (flag) => {
        let fast = "";
        const handled = tryFastPath([flag], {
            version: VERSION,
            stdout: {
                write: (chunk: string) => {
                    fast += chunk;
                    return true;
                },
            },
        });
        expect(handled).toBe(true);
        expect(fast).toBe(`${VERSION}\n`);
        const full = await run([flag]);
        expect(full.stdout).toBe(fast);
        expect(full.exitCode).toBe(0);
    });

    it("the top-level help lists every command", async () => {
        const { stdout, exitCode } = await run(["--help"]);
        expect(exitCode).toBe(0);
        for (const command of ["project", "server", "volume", "dns", "secrets-manager", "context", "auth"]) {
            expect(stdout).toContain(command);
        }
    });
});
