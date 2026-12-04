import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { sep } from "node:path";
import { expectPositionals, flag, parseArgs } from "../args.js";
import { clearContext, contextPath, readContext, readOnlySource, type StoredContext, writeContext } from "../config.js";
import {
    CONTEXT_FLAGS,
    contextFlags,
    missingProjectError,
    resolveContext,
    type ResolvedContext,
    validateProject,
    validateRegion,
} from "../context.js";
import { type AxiError, usageError } from "../errors.js";
import { block, helpBlock, type Json, out } from "../render.js";
import { AUTH_HELP, CLI_NOT_FOUND_HELP, NO_PROJECT_HELP } from "../stackit.js";

export const CONTEXT_HELP = `usage: stackit-axi context [set|clear] [flags]
subcommands[3]:
  (none)=show the project and region in use and where each comes from, set, clear
flags{context}:
  --project <project-id>, --region <region> (to preview what a command with these flags would use)
flags{set}:
  --project <project-id>, --region <region> (at least one)
notes:
  Resolution order, per value: --project/--region on the command > the stackit-axi context file > the stackit CLI config (\`stackit config list\`) > region eu01. The project has no default.
  The context is never verified against StackIT; \`stackit-axi project show\` checks it.
examples[3]:
  stackit-axi context
  stackit-axi context set --project <project-id> --region eu01
  stackit-axi context clear
`;

function tilde(path: string): string {
    const home = homedir();
    return path === home || path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path;
}

export function contextBlock(context: ResolvedContext): Json {
    return {
        project: context.projectId ?? "not set",
        ...(context.projectName ? { project_name: context.projectName } : {}),
        project_source: context.projectSource,
        region: context.region,
        region_source: context.regionSource,
    };
}

/** The `stackit:` state shown instead of the context or overview when the stackit CLI cannot answer. */
export function stackitState(error: AxiError, projectId: string): { state: string; help: string[] } {
    switch (error.code) {
        case "AUTH_REQUIRED":
            return { state: "not logged in", help: AUTH_HELP };
        case "CLI_NOT_FOUND":
            return { state: "stackit CLI not found", help: CLI_NOT_FOUND_HELP };
        case "FORBIDDEN":
            return {
                state: `no permission on project ${projectId}`,
                help: error.suggestions,
            };
        default:
            return { state: `unavailable (${error.code}: ${error.message})`, help: error.suggestions };
    }
}

async function show(args: readonly string[]): Promise<string> {
    const command = "stackit-axi context";
    const parsed = parseArgs(args, CONTEXT_FLAGS, command);
    expectPositionals(parsed, 0, 0, command);
    const context = await resolveContext(contextFlags(parsed));
    const path = contextPath();
    const readOnly = readOnlySource();
    const settings = {
        context_file: existsSync(path) ? tilde(path) : `${tilde(path)} (not created)`,
        read_only: readOnly === undefined ? "off" : `on (${tilde(readOnly)})`,
    };
    const missing = context.projectId === undefined ? missingProjectError(context) : undefined;
    if (missing !== undefined && missing.code !== "NO_PROJECT") {
        const { state, help } = stackitState(missing, "");
        return out(block({ stackit: state, ...settings }), helpBlock(help));
    }
    return out(
        block({ ...contextBlock(context), ...settings }),
        helpBlock(context.projectId ? ["Run `stackit-axi` for the overview"] : NO_PROJECT_HELP),
    );
}

async function set(args: readonly string[]): Promise<string> {
    const command = "stackit-axi context set";
    const usage = `${command} --project <project-id> [--region <region>]`;
    const parsed = parseArgs(args, CONTEXT_FLAGS, command);
    expectPositionals(parsed, 0, 0, usage);
    const project = flag(parsed, "--project");
    const region = flag(parsed, "--region");
    if (project === undefined && region === undefined) {
        throw usageError("pass --project, --region or both", [`usage: ${usage}`]);
    }
    const stored = readContext();
    const next: StoredContext = { ...stored };
    if (project !== undefined) next.projectId = validateProject(project);
    if (region !== undefined) next.region = validateRegion(region);
    const unchanged = next.projectId === stored.projectId && next.region === stored.region;
    if (!unchanged) writeContext(next);
    const context = await resolveContext({});
    return out(
        block({
            result: unchanged ? "unchanged (no-op)" : "saved",
            ...contextBlock(context),
            context_file: tilde(contextPath()),
        }),
        helpBlock(["Run `stackit-axi` for the overview"]),
    );
}

function clear(args: readonly string[]): string {
    const command = "stackit-axi context clear";
    const parsed = parseArgs(args, [], command);
    expectPositionals(parsed, 0, 0, command);
    const removed = clearContext();
    return out(
        block({ result: removed ? `cleared (${tilde(contextPath())} removed)` : "no context file (no-op)" }),
        helpBlock(["Run `stackit-axi context` to see what is used now"]),
    );
}

export async function contextCommand(args: string[]): Promise<string> {
    const [sub, ...rest] = args;
    if (sub === undefined || sub.startsWith("-")) return show(args);
    if (sub === "set") return set(rest);
    if (sub === "clear") return clear(rest);
    throw usageError(`unknown context subcommand '${sub}'`, [
        "subcommands: (none), set, clear",
        "Run `stackit-axi context --help`",
    ]);
}
