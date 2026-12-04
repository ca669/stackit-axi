import { missingProjectError, resolveContext, type ResolvedContext } from "../context.js";
import { AxiError } from "../errors.js";
import { block, helpBlock, type Json, out } from "../render.js";
import { fetchList, overviewValue, type ResourceDef } from "../resources.js";
import { NO_PROJECT_HELP, runStackit } from "../stackit.js";
import { DNS_ZONE } from "./dns.js";
import { contextBlock, stackitState } from "./context.js";
import { NETWORK, PUBLIC_IP, SECURITY_GROUP, SERVER, VOLUME } from "./iaas.js";
import { OBJECT_STORAGE, POSTGRESFLEX, SECRETS_MANAGER, SKE } from "./services.js";

/** Agents often run the live overview first: keep each call short. */
const HOME_TIMEOUT_MS = 15_000;
const CONCURRENCY = 4;

/** Overview keys in output order; servers runs first and alone (it verifies the login). */
const REST: readonly [string, ResourceDef][] = [
    ["volumes", VOLUME],
    ["networks", NETWORK],
    ["public_ips", PUBLIC_IP],
    ["security_groups", SECURITY_GROUP],
    ["ske", SKE],
    ["postgresflex", POSTGRESFLEX],
    ["dns_zones", DNS_ZONE],
    ["object_storage", OBJECT_STORAGE],
    ["secrets_manager", SECRETS_MANAGER],
];

const HELP = [
    "Run `stackit-axi server list`",
    "Run `stackit-axi <command> --help` (writes preview until --confirm)",
    "Run `stackit-axi --help` for all commands",
];

function failureValue(error: unknown): string {
    if (error instanceof AxiError && error.code === "SERVICE_NOT_ENABLED") return "not enabled";
    if (error instanceof AxiError && error.code === "NOT_FOUND") return "not found (404)";
    return `unavailable (${error instanceof AxiError ? error.code : "ERROR"})`;
}

/** After a 404 on the server list: is the project itself missing? Any other outcome means it exists. */
async function projectMissing(projectId: string, region: string): Promise<boolean> {
    try {
        await runStackit({
            command: "project describe",
            positionals: [projectId],
            project: projectId,
            region,
            timeoutMs: HOME_TIMEOUT_MS,
            failure: { notFoundMessage: `project ${projectId} not found` },
        });
        return false;
    } catch (error) {
        return error instanceof AxiError && error.code === "NOT_FOUND";
    }
}

/** Runs `tasks` with at most `limit` in flight; results keep the input order. */
async function pooled<T>(tasks: readonly (() => Promise<T>)[], limit: number): Promise<T[]> {
    const results: T[] = new Array<T>(tasks.length);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < tasks.length) {
            const index = next++;
            const task = tasks[index];
            if (task) results[index] = await task();
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
    return results;
}

export async function homeCommand(): Promise<string> {
    let context: ResolvedContext;
    try {
        context = await resolveContext({}, HOME_TIMEOUT_MS);
    } catch (error) {
        // The overview exits 0 in every state: a corrupt or unreadable context file is shown, not thrown.
        if (!(error instanceof AxiError) || error.code !== "CONFIG_ERROR") throw error;
        return out(block({ context: `unavailable (${error.code}: ${error.message})` }), helpBlock(error.suggestions));
    }
    const header = block(contextBlock(context));
    const projectId = context.projectId;
    if (projectId === undefined) {
        const error = missingProjectError(context);
        if (error.code === "NO_PROJECT") return out(header, helpBlock(NO_PROJECT_HELP));
        // The stackit CLI is missing (or hung): that, not the project, is what needs fixing.
        const { state, help } = stackitState(error, "");
        return out(block({ stackit: state }), helpBlock(help));
    }

    const overview: Json = {};
    try {
        overview["servers"] = overviewValue(SERVER, await fetchList(SERVER, context, projectId, HOME_TIMEOUT_MS));
    } catch (error) {
        if (!(error instanceof AxiError)) throw error;
        if (error.code === "NOT_FOUND" && (await projectMissing(projectId, context.region))) {
            return out(
                header,
                block({ stackit: `project ${projectId} not found` }),
                helpBlock(["Run `stackit-axi project list`", "Run `stackit-axi context set --project <project-id>`"]),
            );
        }
        if (error.code === "SERVICE_NOT_ENABLED" || error.code === "NOT_FOUND") {
            overview["servers"] = failureValue(error);
        } else {
            const { state, help } = stackitState(error, projectId);
            return out(header, block({ stackit: state }), helpBlock(help));
        }
    }
    const values = await pooled(
        REST.map(([, def]) => async () => {
            try {
                return overviewValue(def, await fetchList(def, context, projectId, HOME_TIMEOUT_MS));
            } catch (error) {
                return failureValue(error);
            }
        }),
        CONCURRENCY,
    );
    REST.forEach(([key], index) => {
        overview[key] = values[index] ?? "unavailable";
    });
    return out(header, block({ overview }), helpBlock(HELP));
}
