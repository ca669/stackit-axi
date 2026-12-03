// XDG config directory with env override, adapted from hetzner-axi (MIT).
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type AxiError, axiError, errnoText } from "./errors.js";
import { obj, str } from "./render.js";

export interface StoredContext {
    projectId?: string;
    region?: string;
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

/** The stored context; a missing or corrupt file reads as empty (it must never brick the CLI). */
export function readContext(): StoredContext {
    const path = contextPath();
    if (!existsSync(path)) return {};
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, "utf-8"));
    } catch {
        return {};
    }
    const record = obj(parsed);
    const context: StoredContext = {};
    const projectId = str(record["projectId"]);
    const region = str(record["region"]);
    if (projectId !== "") context.projectId = projectId;
    if (region !== "") context.region = region;
    return context;
}

function configError(action: string, path: string, error: unknown): AxiError {
    return axiError(`cannot ${action} ${path}: ${errnoText(error)}`, "CONFIG_ERROR", [
        `Check the permissions of ${configDir()}, or set STACKIT_AXI_CONFIG_DIR to a writable directory`,
    ]);
}

export function writeContext(context: StoredContext): void {
    const path = contextPath();
    try {
        mkdirSync(configDir(), { recursive: true, mode: 0o700 });
        writeFileSync(path, `${JSON.stringify(context, null, 2)}\n`, { mode: 0o600 });
        // `mode` applies only when the file is created; tighten a file that existed before.
        chmodSync(path, 0o600);
    } catch (error) {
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
