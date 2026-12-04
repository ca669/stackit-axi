import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import { main } from "../src/cli.js";
import { setOwnerSettingsPathForTests } from "../src/config.js";
import { resetContextCacheForTests } from "../src/context.js";
import {
    ALLOWED_COMMANDS,
    type ExecOptions,
    type ExecResult,
    setExecutorForTests,
    WRITE_COMMANDS,
} from "../src/stackit.js";

export const PROJECT = "11111111-1111-4111-8111-111111111111";
export const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";

export interface Call {
    bin: string;
    args: string[];
    /** The allowlisted command path the args start with, e.g. "server list". */
    command: string;
    options: ExecOptions;
}

export type Route = ExecResult | ((call: Call) => ExecResult | Promise<ExecResult>);

export function fixture(name: string): string {
    return readFileSync(join(import.meta.dirname, "fixtures", `${name}.json`), "utf-8");
}

/** One element of an array fixture, as the JSON a describe call prints. */
export function fixtureItem(name: string, index: number): string {
    const items: unknown = JSON.parse(fixture(name));
    if (!Array.isArray(items)) throw new Error(`fixture ${name} is not an array`);
    return JSON.stringify(items[index]);
}

export function ok(stdout: string): ExecResult {
    return { stdout, stderr: "", exitCode: 0 };
}

export function fail(stderr: string, exitCode = 1): ExecResult {
    return { stdout: "", stderr, exitCode };
}

/** A write call's success without output (delete, stop, ...). */
export const DONE = ok("");

/** The arguments every call gets after its own: JSON output, quiet, project and region. */
export const TAIL = ["-o", "json", "--verbosity", "error", "-p", PROJECT, "--region", "eu01"];

/** A fixture object, or element `index` of an array fixture, as describe output with some fields replaced. */
export function describeWith(name: string, overrides: Record<string, unknown>, index?: number): ExecResult {
    const item = JSON.parse(index === undefined ? fixture(name) : fixtureItem(name, index)) as Record<string, unknown>;
    return ok(JSON.stringify({ ...item, ...overrides }));
}

/** `server describe` output for web-1 with some fields replaced, e.g. another status. */
export function serverWith(overrides: Record<string, unknown>): ExecResult {
    return describeWith("server-describe", overrides);
}

/** The `stackit config list` output with no project and no region set. */
export const EMPTY_CONFIG = ok(JSON.stringify({ project_id: "", project_name: "", region: "", verbosity: "info" }));

function commandOf(args: readonly string[]): string {
    const matches = ALLOWED_COMMANDS.filter((c) => {
        const words = c.split(" ");
        return words.every((w, i) => args[i] === w);
    });
    return matches.sort((a, b) => b.length - a.length)[0] ?? args.join(" ");
}

/**
 * Installs a fake stackit CLI. Routes are keyed by command path; `config list` defaults to the
 * fixture with project and region set. An unrouted command fails the test loudly.
 */
export function fakeStackit(routes: Record<string, Route>): Call[] {
    const calls: Call[] = [];
    setExecutorForTests(async (bin, args, options) => {
        const command = commandOf(args);
        const call: Call = { bin, args: [...args], command, options };
        calls.push(call);
        const route = routes[command] ?? (command === "config list" ? ok(fixture("config-list")) : undefined);
        if (route === undefined) throw new Error(`unexpected stackit call: ${args.join(" ")}`);
        return typeof route === "function" ? route(call) : route;
    });
    return calls;
}

/** Non-config calls, i.e. what the command actually asked StackIT. */
export function resourceCalls(calls: readonly Call[]): Call[] {
    return calls.filter((c) => c.command !== "config list");
}

/** The argv of every write call, in order. */
export function writeCalls(calls: readonly Call[]): string[][] {
    return calls.filter((c) => WRITE_COMMANDS.includes(c.command)).map((c) => c.args);
}

export interface RunResult {
    stdout: string;
    stderr: string;
    exitCode: number;
}

export async function run(argv: string[]): Promise<RunResult> {
    let stdout = "";
    let stderr = "";
    await main({
        argv,
        stdout: {
            write: (chunk: string) => {
                stdout += chunk;
                return true;
            },
        },
        stderr: {
            write: (chunk: string) => {
                stderr += chunk;
                return true;
            },
        },
    });
    const code = process.exitCode;
    return { stdout, stderr, exitCode: typeof code === "number" ? code : Number(code ?? 0) };
}

/**
 * Isolated config dir, owner settings file (`<dir>/owner/config.json`, never the real home),
 * fresh context cache and executor for every test.
 */
export function useSandbox(): { dir: () => string } {
    let dir = "";
    const previous = process.env["STACKIT_AXI_CONFIG_DIR"];
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "stackit-axi-test-"));
        process.env["STACKIT_AXI_CONFIG_DIR"] = join(dir, "config");
        setOwnerSettingsPathForTests(join(dir, "owner", "config.json"));
        resetContextCacheForTests();
        process.exitCode = undefined;
    });
    afterEach(() => {
        setExecutorForTests(undefined);
        setOwnerSettingsPathForTests(undefined);
        resetContextCacheForTests();
        process.exitCode = undefined;
        if (previous === undefined) delete process.env["STACKIT_AXI_CONFIG_DIR"];
        else process.env["STACKIT_AXI_CONFIG_DIR"] = previous;
        rmSync(dir, { recursive: true, force: true });
    });
    return { dir: () => dir };
}
