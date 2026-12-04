import { flag, type FlagSpec, type ParsedArgs } from "./args.js";
import { readContext } from "./config.js";
import { AxiError, axiError, usageError } from "./errors.js";
import { obj, shellQuote, str } from "./render.js";
import { NO_PROJECT_HELP, runStackit } from "./stackit.js";
import { isRegion, isUuid } from "./validate.js";

export type ContextSource = "flag" | "stackit-axi" | "stackit-cli" | "default" | "not set";

export interface ResolvedContext {
    projectId: string | undefined;
    projectSource: ContextSource;
    /** The project name from the stackit CLI config, when it describes the resolved project. */
    projectName: string | undefined;
    region: string;
    regionSource: ContextSource;
    /** ` --project <id>` / ` --region <r>` for help lines, when the user passed them on the command. */
    carry: string;
    /** Why the stackit CLI config could not be read, when it was needed. */
    cliError: AxiError | undefined;
}

export interface ContextFlags {
    project?: string | undefined;
    region?: string | undefined;
}

const DEFAULT_REGION = "eu01";
export const CONTEXT_FLAGS: readonly FlagSpec[] = [{ name: "--project" }, { name: "--region" }];

export function validateProject(value: string): string {
    if (!isUuid(value)) {
        throw usageError(`invalid --project '${value}' - expected a project ID (UUID)`, [
            "Run `stackit-axi project list` to find the project ID",
        ]);
    }
    return value.toLowerCase();
}

export function validateRegion(value: string): string {
    if (!isRegion(value)) throw usageError(`invalid --region '${value}' - expected a region like eu01`);
    return value;
}

/** `--project`/`--region` from parsed args, validated before any stackit call. */
export function contextFlags(parsed: ParsedArgs): ContextFlags {
    const project = flag(parsed, "--project");
    const region = flag(parsed, "--region");
    return {
        project: project === undefined ? undefined : validateProject(project),
        region: region === undefined ? undefined : validateRegion(region),
    };
}

interface CliConfig {
    projectId: string | undefined;
    projectName: string | undefined;
    region: string | undefined;
    /** Why the config could not be read; kept so a missing CLI is not reported as a missing project. */
    error: AxiError | undefined;
}

let cliConfig: Promise<CliConfig> | undefined;

/** `stackit config list`, read lazily and at most once per process; a failure reads as empty but is kept. */
function readCliConfig(timeoutMs: number): Promise<CliConfig> {
    cliConfig ??= runStackit({ command: "config list", timeoutMs }).then(
        (value) => {
            const config = obj(value);
            const pick = (key: string): string | undefined => (str(config[key]) === "" ? undefined : str(config[key]));
            return {
                projectId: pick("project_id"),
                projectName: pick("project_name"),
                region: pick("region"),
                error: undefined,
            };
        },
        (error: unknown) => ({
            projectId: undefined,
            projectName: undefined,
            region: undefined,
            error:
                error instanceof AxiError ? error : axiError("could not read the stackit CLI config", "STACKIT_ERROR"),
        }),
    );
    return cliConfig;
}

export function resetContextCacheForTests(): void {
    cliConfig = undefined;
}

/**
 * Project and region, each from the first source that has one: command flags, the
 * stackit-axi context file, the stackit CLI config; the region defaults to eu01.
 */
export async function resolveContext(flags: ContextFlags, timeoutMs = 15_000): Promise<ResolvedContext> {
    const stored = readContext();
    let projectId = flags.project ?? stored.projectId;
    let projectSource: ContextSource = flags.project ? "flag" : stored.projectId ? "stackit-axi" : "not set";
    let region = flags.region ?? stored.region;
    let regionSource: ContextSource = flags.region ? "flag" : stored.region ? "stackit-axi" : "default";
    let projectName: string | undefined;
    let cliError: AxiError | undefined;
    if (projectId === undefined || region === undefined) {
        const cli = await readCliConfig(timeoutMs);
        cliError = cli.error;
        if (projectId === undefined && cli.projectId !== undefined) {
            projectId = cli.projectId;
            projectSource = "stackit-cli";
        }
        if (region === undefined && cli.region !== undefined) {
            region = cli.region;
            regionSource = "stackit-cli";
        }
        if (projectId !== undefined && projectId === cli.projectId) projectName = cli.projectName;
    }
    const carry = `${flags.project ? ` --project ${shellQuote(flags.project)}` : ""}${flags.region ? ` --region ${shellQuote(flags.region)}` : ""}`;
    return {
        projectId,
        projectSource,
        projectName,
        region: region ?? DEFAULT_REGION,
        regionSource: region === undefined ? "default" : regionSource,
        carry,
        cliError,
    };
}

function noProjectError(): AxiError {
    return axiError("no project selected", "NO_PROJECT", NO_PROJECT_HELP);
}

/** stackit CLI failures that explain a missing project better than NO_PROJECT does. */
const PASSED_CLI_ERRORS: ReadonlySet<string> = new Set(["CLI_NOT_FOUND", "TIMEOUT", "CONFIG_ERROR"]);

/**
 * The error that explains a missing project: the stackit CLI itself is missing, hung or
 * misconfigured (reported as such), or no source has a project (NO_PROJECT).
 */
export function missingProjectError(context: ResolvedContext): AxiError {
    const code = context.cliError?.code;
    if (context.cliError !== undefined && code !== undefined && PASSED_CLI_ERRORS.has(code)) {
        return context.cliError;
    }
    return noProjectError();
}

/** The project ID, or an error before anything else is spawned. */
export function requireProject(context: ResolvedContext): string {
    if (context.projectId === undefined) throw missingProjectError(context);
    return context.projectId;
}
