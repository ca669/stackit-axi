import type { FetchLike } from "axi-sdk-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLatestVersionOptionsForTests } from "../src/commands/update.js";
import { VERSION } from "../src/version.js";
import { fakeStackit, run, useSandbox } from "./helpers.js";

useSandbox();

const npmView = vi.fn<(name: string) => Promise<string | null>>(() => Promise.resolve(null));

/** A registry that answers `version`, or fails with `status`. */
function registry(answer: { version: string } | { status: number }): FetchLike {
    return vi.fn<FetchLike>(() =>
        Promise.resolve(
            "version" in answer
                ? { ok: true, status: 200, json: () => Promise.resolve({ version: answer.version }) }
                : { ok: false, status: answer.status, json: () => Promise.resolve({}) },
        ),
    );
}

afterEach(() => {
    setLatestVersionOptionsForTests(undefined);
    npmView.mockClear();
});

describe("update", () => {
    it("reports up to date without a help line", async () => {
        const fetchImpl = registry({ version: VERSION });
        setLatestVersionOptionsForTests({ fetchImpl, npmView });
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["update"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe([`current: ${VERSION}`, `latest: ${VERSION}`, "status: up to date", ""].join("\n"));
        expect(fetchImpl).toHaveBeenCalledWith("https://registry.npmjs.org/stackit-axi/latest", expect.anything());
        expect(calls).toEqual([]);
        expect(npmView).not.toHaveBeenCalled();
    });

    it("reports an available update and tells the agent to ask the user, installing nothing", async () => {
        setLatestVersionOptionsForTests({ fetchImpl: registry({ version: "99.0.0" }), npmView });
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["update"]);
        expect(exitCode).toBe(0);
        expect(stdout).toBe(
            [
                `current: ${VERSION}`,
                "latest: 99.0.0",
                "status: update available",
                "help[1]:",
                "  - Ask the user to run `npm install -g stackit-axi@99.0.0`",
                "",
            ].join("\n"),
        );
        expect(calls).toEqual([]);
    });

    it.each(["99.0.0; rm -rf ~", "latest", "99.0.0`touch x`", "99.0.0\n", " 99.0.0"])(
        "refuses an invalid registry version %j without echoing it",
        async (version) => {
            setLatestVersionOptionsForTests({ fetchImpl: registry({ version }), npmView });
            fakeStackit({});
            const { stdout, exitCode } = await run(["update"]);
            expect(exitCode).toBe(1);
            expect(stdout).toBe(
                [
                    "error: the npm registry returned an invalid version",
                    "code: UPDATE_ERROR",
                    "help[1]:",
                    "  - Run `npm view stackit-axi version` to check manually",
                    "",
                ].join("\n"),
            );
        },
    );

    it("accepts --check as a no-op alias", async () => {
        setLatestVersionOptionsForTests({ fetchImpl: registry({ version: "99.0.0" }), npmView });
        fakeStackit({});
        const { stdout, exitCode } = await run(["update", "--check"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("status: update available");
    });

    it("passes a registry failure through as the SDK's AxiError", async () => {
        setLatestVersionOptionsForTests({ fetchImpl: registry({ status: 503 }), npmView });
        const calls = fakeStackit({});
        const { stdout, exitCode } = await run(["update"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain("error: Could not reach the npm registry to check for updates to stackit-axi");
        expect(stdout).toContain("code: UPDATE_ERROR");
        expect(npmView).toHaveBeenCalledWith("stackit-axi");
        expect(calls).toEqual([]);
    });

    it.each([[["--yes"]], [["now"]], [["--check", "extra"]]])("refuses %j as a usage error", async (args) => {
        const fetchImpl = registry({ version: "99.0.0" });
        setLatestVersionOptionsForTests({ fetchImpl, npmView });
        const { exitCode } = await run(["update", ...args]);
        expect(exitCode).toBe(2);
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("has its own help, and the top-level help lists it without the SDK's built-in block", async () => {
        const own = await run(["update", "--help"]);
        expect(own.stdout).toContain("usage: stackit-axi update [--check]");
        expect(own.stdout).toContain("it never installs anything");
        expect(own.stdout).toContain("\nflags[1]:\n");
        expect(own.stdout).toContain("--check (accepted for compatibility with other AXI tools; update only reports)");
        const short = await run(["update", "-h"]);
        expect(short.stdout).toContain("usage: stackit-axi update [--check]");
        const top = await run(["--help"]);
        expect(top.stdout).toContain("commands[16]:");
        expect(top.stdout).toContain("context, auth, setup, update");
        expect(top.stdout).toContain("it never installs anything");
        expect(top.stdout).not.toContain("built-in");
        expect(top.stdout).not.toContain("Upgrade");
    });
});
