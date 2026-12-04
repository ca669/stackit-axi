import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeStackit, run, useSandbox } from "./helpers.js";

/** The passwd home the code sees: a directory in the test sandbox, never the real home. */
const home = vi.hoisted(() => ({ dir: "" }));

vi.mock("node:os", async (importOriginal) => {
    const os = await importOriginal<typeof import("node:os")>();
    return { ...os, userInfo: () => ({ ...os.userInfo(), homedir: home.dir }) };
});

const { inStackitConfigDir } = await import("../src/stackit.js");

const sandbox = useSandbox();

const IMAGE_ARGS = [
    "server",
    "create",
    "--name",
    "web-2",
    "--machine-type",
    "g2i.1",
    "--image",
    "eeeeeeee-0000-4000-8000-000000000001",
    "--boot-volume-size",
    "64",
    "--network",
    "backend",
];

beforeEach(() => {
    home.dir = join(sandbox.dir(), "home");
    mkdirSync(home.dir, { recursive: true });
});

/** A valid cloud-init file inside `<home>/<dir>`. */
function fileIn(...dir: string[]): string {
    const configDir = join(home.dir, ...dir);
    mkdirSync(configDir, { recursive: true });
    const path = join(configDir, "cli-auth-storage.txt");
    writeFileSync(path, "#cloud-config\n# SECRET\n");
    return path;
}

describe("--user-data-file inside a stackit CLI config dir under the owner's home", () => {
    it.each([[[".stackit"]], [[".config", "stackit"]], [["Library", "Application Support", "stackit"]]])(
        "refuses a file in ~/%j before any call",
        async (dir) => {
            const path = fileIn(...dir);
            const calls = fakeStackit({});
            const { stdout, exitCode } = await run([...IMAGE_ARGS, "--user-data-file", path]);
            expect(exitCode).toBe(2);
            expect(stdout).toContain(
                `--user-data-file '${path}' is inside a stackit CLI config directory, which holds its credentials`,
            );
            expect(stdout).not.toContain("SECRET");
            expect(calls).toEqual([]);
        },
    );

    it("counts ~/AppData/Roaming/stackit (the dir the stackit CLI uses on Windows)", () => {
        const path = realpathSync.native(fileIn("AppData", "Roaming", "stackit"));
        expect(inStackitConfigDir(path)).toBe(true);
    });

    it("does not count a file elsewhere in the home", () => {
        const path = realpathSync.native(fileIn("projects"));
        expect(inStackitConfigDir(path)).toBe(false);
    });
});
