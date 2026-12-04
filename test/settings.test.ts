import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AxiError } from "../src/errors.js";
import { useSandbox } from "./helpers.js";

/** Counts reads per path while keeping the real file system. */
const reads = vi.hoisted(() => new Map<string, number>());

vi.mock("node:fs", async (importOriginal) => {
    const fs = await importOriginal<typeof import("node:fs")>();
    const readFileSync = ((path: unknown, ...rest: unknown[]) => {
        if (typeof path === "string") reads.set(path, (reads.get(path) ?? 0) + 1);
        return (fs.readFileSync as (...args: unknown[]) => unknown)(path, ...rest);
    }) as typeof fs.readFileSync;
    return { ...fs, readFileSync };
});

const { readOnlySource, setOwnerSettingsPathForTests, writeContext } = await import("../src/config.js");

const sandbox = useSandbox();
const configDir = (): string => join(sandbox.dir(), "config");
const configDirSettings = (): string => join(configDir(), "config.json");
const ownerSettings = (): string => join(sandbox.dir(), "owner", "config.json");

function writeSettings(path: string, content: string): void {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
}

function thrown(fn: () => unknown): AxiError {
    try {
        fn();
    } catch (error) {
        if (error instanceof AxiError) return error;
        throw error;
    }
    throw new Error("expected an AxiError");
}

describe("read-only settings files", () => {
    it("reads a file once when the owner path is the config dir path", () => {
        setOwnerSettingsPathForTests(configDirSettings());
        writeSettings(configDirSettings(), JSON.stringify({ readOnly: false }));
        reads.clear();
        expect(readOnlySource()).toBeUndefined();
        expect(reads.get(configDirSettings())).toBe(1);
    });

    it("is on from the config dir while the owner file is missing", () => {
        writeSettings(configDirSettings(), JSON.stringify({ readOnly: true }));
        expect(readOnlySource()).toBe(configDirSettings());
    });

    it("is on from the owner file while the config dir has none", () => {
        writeSettings(ownerSettings(), JSON.stringify({ readOnly: true }));
        expect(readOnlySource()).toBe(ownerSettings());
    });

    it("a corrupt first file throws even when the second says readOnly", () => {
        writeSettings(configDirSettings(), "{nope");
        writeSettings(ownerSettings(), JSON.stringify({ readOnly: true }));
        const error = thrown(readOnlySource);
        expect(error.code).toBe("CONFIG_ERROR");
        expect(error.message).toBe(`settings file ${configDirSettings()} is invalid: it is not valid JSON`);
        expect(error.suggestions).toEqual([
            `The owner fixes ${configDirSettings()}; it must be a JSON object such as {"readOnly": true}`,
        ]);
    });

    it("an empty file is invalid", () => {
        writeSettings(ownerSettings(), "");
        expect(thrown(readOnlySource).message).toBe(`settings file ${ownerSettings()} is invalid: it is empty`);
    });

    it("a directory at the settings path is CONFIG_ERROR (fails closed)", () => {
        mkdirSync(configDirSettings(), { recursive: true });
        const error = thrown(readOnlySource);
        expect(error.code).toBe("CONFIG_ERROR");
        expect(error.message).toBe(`cannot read settings file ${configDirSettings()}: it is a directory`);
    });

    it("a file where a parent directory should be (ENOTDIR) counts as missing", () => {
        writeSettings(join(sandbox.dir(), "owner"), "a file, not a directory");
        expect(readOnlySource()).toBeUndefined();
    });

    it.skipIf(process.getuid?.() === 0)("an unreadable settings dir (EACCES) is CONFIG_ERROR", () => {
        writeSettings(configDirSettings(), JSON.stringify({ readOnly: false }));
        chmodSync(configDir(), 0o000);
        try {
            const error = thrown(readOnlySource);
            expect(error.code).toBe("CONFIG_ERROR");
            expect(error.message).toBe(`cannot read settings file ${configDirSettings()}: permission denied`);
            expect(error.suggestions).toEqual([
                `Check the permissions of ${configDirSettings()}; read-only mode cannot be checked until it is readable`,
            ]);
        } finally {
            chmodSync(configDir(), 0o700);
        }
    });
});

describe("writeContext", () => {
    it("a failed rename (a directory at context.json) is CONFIG_ERROR and leaves no temp file", () => {
        mkdirSync(join(configDir(), "context.json"), { recursive: true });
        const error = thrown(() => {
            writeContext({ region: "eu02" });
        });
        expect(error.code).toBe("CONFIG_ERROR");
        expect(error.message).toContain(`cannot write ${join(configDir(), "context.json")}`);
        expect(readdirSync(configDir())).toEqual(["context.json"]);
    });
});
