// XDG config directory with env override, adapted from hetzner-axi (MIT).
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { type AxiError, axiError, errnoCode, errnoText } from "./errors.js";
import { type Json, obj } from "./render.js";
import { isRegion, isUuid } from "./validate.js";

export interface StoredContext {
    projectId?: string;
    region?: string;
}

/** The home directory from the passwd entry, which environment variables cannot redirect; `homedir()` when there is none. */
export function ownerHome(): string {
    try {
        return userInfo().homedir;
    } catch {
        return homedir();
    }
}

function configDir(): string {
    const override = process.env["STACKIT_AXI_CONFIG_DIR"];
    if (override) return override;
    const xdg = process.env["XDG_CONFIG_HOME"];
    return join(xdg && xdg !== "" ? xdg : join(homedir(), ".config"), "stackit-axi");
}

export function contextPath(): string {
    return join(configDir(), "context.json");
}

interface JsonFileErrors {
    /** Read errors that mean "no file" (the result is undefined). */
    missing: readonly string[];
    /** Any other read error. */
    unreadable: (error: unknown) => AxiError;
    /** The file is empty, not JSON or not an object. */
    invalid: (reason: string) => AxiError;
}

/** A JSON object file, or undefined when it is missing; every other problem throws. */
function readJsonObject(path: string, errors: JsonFileErrors): Json | undefined {
    let text: string;
    try {
        text = readFileSync(path, "utf-8");
    } catch (error) {
        const code = errnoCode(error);
        if (code !== undefined && errors.missing.includes(code)) return undefined;
        throw errors.unreadable(error);
    }
    if (text.trim() === "") throw errors.invalid("it is empty");
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw errors.invalid("it is not valid JSON");
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw errors.invalid("it is not a JSON object");
    }
    return obj(parsed);
}

function corruptContext(path: string, reason: string): AxiError {
    return axiError(`context file ${path} is corrupt: ${reason}`, "CONFIG_ERROR", [
        "Run `stackit-axi context clear` to remove it, then `stackit-axi context set --project <project-id>`",
    ]);
}

/** The stored context; a missing file reads as empty, an unreadable or corrupt one is a CONFIG_ERROR. */
export function readContext(): StoredContext {
    const path = contextPath();
    const record = readJsonObject(path, {
        missing: ["ENOENT"],
        unreadable: (error) => configError("read", path, error),
        invalid: (reason) => corruptContext(path, reason),
    });
    if (record === undefined) return {};
    const context: StoredContext = {};
    if (Object.hasOwn(record, "projectId")) {
        const projectId = record["projectId"];
        if (typeof projectId !== "string" || !isUuid(projectId)) {
            throw corruptContext(path, "projectId is not a project ID (UUID)");
        }
        context.projectId = projectId;
    }
    if (Object.hasOwn(record, "region")) {
        const region = record["region"];
        if (typeof region !== "string" || !isRegion(region)) {
            throw corruptContext(path, "region is not a region like eu01");
        }
        context.region = region;
    }
    return context;
}

function configError(action: string, path: string, error: unknown): AxiError {
    return axiError(`cannot ${action} ${path}: ${errnoText(error)}`, "CONFIG_ERROR", [
        `Check the permissions of ${configDir()}, or set STACKIT_AXI_CONFIG_DIR to a writable directory`,
    ]);
}

/** Written to a temp file and renamed over context.json, so a symlink there is replaced, never followed. */
export function writeContext(context: StoredContext): void {
    const path = contextPath();
    const temp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
        mkdirSync(configDir(), { recursive: true, mode: 0o700 });
        writeFileSync(temp, `${JSON.stringify(context, null, 2)}\n`, { flag: "wx", mode: 0o600 });
        renameSync(temp, path);
    } catch (error) {
        rmSync(temp, { force: true });
        throw configError("write", path, error);
    }
}

/** Removes the context file; returns false when there was none. */
export function clearContext(): boolean {
    const path = contextPath();
    if (!existsSync(path)) return false;
    try {
        rmSync(path);
    } catch (error) {
        throw configError("remove", path, error);
    }
    return true;
}

let ownerSettingsOverride: string | undefined;

/** Tests point the owner's settings file away from the real home; `undefined` restores it. */
export function setOwnerSettingsPathForTests(path: string | undefined): void {
    ownerSettingsOverride = path;
}

/** The owner's settings file, from the passwd entry: environment variables cannot redirect it. */
function ownerSettingsPath(): string {
    return ownerSettingsOverride ?? join(ownerHome(), ".config", "stackit-axi", "config.json");
}

function settingsError(path: string, reason: string): AxiError {
    return axiError(`settings file ${path} is invalid: ${reason}`, "CONFIG_ERROR", [
        `The owner fixes ${path}; it must be a JSON object such as {"readOnly": true}`,
    ]);
}

/**
 * `readOnly` in one settings file. Only a missing file (or a parent that is no directory) is
 * false; any other read error or an invalid file throws, so the mode fails closed.
 */
function readOnlyIn(path: string): boolean {
    const settings = readJsonObject(path, {
        missing: ["ENOENT", "ENOTDIR"],
        unreadable: (error) =>
            axiError(`cannot read settings file ${path}: ${errnoText(error)}`, "CONFIG_ERROR", [
                `Check the permissions of ${path}; read-only mode cannot be checked until it is readable`,
            ]),
        invalid: (reason) => settingsError(path, reason),
    });
    if (settings === undefined) return false;
    const readOnly = settings["readOnly"];
    if (readOnly !== undefined && typeof readOnly !== "boolean") {
        throw settingsError(path, '"readOnly" is not true or false');
    }
    return readOnly === true;
}

/**
 * The settings file that turns read-only mode on, or undefined when it is off. stackit-axi
 * only reads these files: config.json in the config dir, and the owner's one in the home directory.
 */
export function readOnlySource(): string | undefined {
    const paths = [...new Set([join(configDir(), "config.json"), ownerSettingsPath()])];
    return paths.find(readOnlyIn);
}
