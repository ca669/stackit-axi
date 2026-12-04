import { bool, expectPositionals, parseArgs } from "../args.js";
import { contextFlags, missingProjectError, resolveContext } from "../context.js";
import { axiError, usageError } from "../errors.js";
import {
    block,
    dig,
    hasLongString,
    helpBlock,
    type Json,
    obj,
    orDash,
    out,
    shellQuote,
    str,
    truncateDeep,
} from "../render.js";
import {
    assertRef,
    formatLabels,
    fullObject,
    LIST_FLAGS,
    listItems,
    listOptions,
    type MatchDef,
    matchOne,
    renderList,
    resourceHelp,
    SHOW_FLAGS,
    sortItems,
    unwrap,
} from "../resources.js";
import { runStackit } from "../stackit.js";
import { isUuid } from "../validate.js";

const projectId = (p: Json): string => str(p["projectId"]);

const PROJECT_FIELDS = [
    "containerId",
    "creationTime",
    "labels",
    "lifecycleState",
    "name",
    "parent",
    "projectId",
    "updateTime",
];

/** Name matching for `project show <name>`: projects carry `projectId`, not `id`. */
const PROJECT_MATCH: MatchDef = { cmd: "project", noun: "project", plural: "projects", id: projectId };

function projectRow(p: Json): Json {
    return {
        id: projectId(p),
        name: str(p["name"]),
        state: orDash(p["lifecycleState"]),
        parent: orDash(dig(p, "parent", "id")),
    };
}

function projectDetail(p: Json): Json {
    const parentId = str(dig(p, "parent", "id"));
    return {
        id: projectId(p),
        name: str(p["name"]),
        state: orDash(p["lifecycleState"]),
        parent: parentId ? `${str(dig(p, "parent", "type"))} ${parentId}`.trim() : "-",
        container_id: orDash(p["containerId"]),
        labels: formatLabels(p["labels"]),
        created_at: orDash(p["creationTime"]),
        updated_at: orDash(p["updateTime"]),
    };
}

export const PROJECT_HELP = resourceHelp(
    "project",
    "[<project-id|name>]",
    "project list needs no project; show defaults to the project in use (see `stackit-axi context`).",
    PROJECT_FIELDS,
    ["stackit-axi project list", "stackit-axi project show", "stackit-axi context set --project <project-id>"],
);

async function fetchProjects(region: string): Promise<Json[]> {
    const value = await runStackit({
        command: "project list",
        region,
        failure: {
            service: "Resource Manager",
            notFoundMessage: "projects could not be listed (404)",
            notFoundHelp: ["Run `stackit-axi auth status`"],
        },
    });
    return sortItems(listItems(value), (p) => str(p["name"]), projectId);
}

async function projectList(args: readonly string[]): Promise<string> {
    const command = "stackit-axi project list";
    const parsed = parseArgs(args, LIST_FLAGS, command);
    expectPositionals(parsed, 0, 0, command);
    const options = listOptions(parsed, PROJECT_FIELDS, command);
    const context = await resolveContext(contextFlags(parsed));
    const items = await fetchProjects(context.region);
    const current = context.projectId
        ? { current_project: `${context.projectId} (${context.projectSource})` }
        : undefined;
    return renderList({
        cmd: "project",
        plural: "projects",
        items,
        options,
        row: projectRow,
        fullRow: fullObject,
        emptyText: "0 projects visible to this login",
        emptyHelp: [
            "Ask an organization owner to add you to a project",
            "Run `stackit-axi auth status` to check the login",
        ],
        help: [
            "Run `stackit-axi context set --project <project-id>` to use a project",
            `Run \`stackit-axi project show <project-id>${context.carry}\` for details`,
        ],
        carry: context.carry,
        header: current,
    });
}

async function projectShow(args: readonly string[]): Promise<string> {
    const command = "stackit-axi project show";
    const parsed = parseArgs(args, SHOW_FLAGS, command);
    const [ref] = expectPositionals(parsed, 0, 1, `${command} [<project-id|name>]`);
    const context = await resolveContext(contextFlags(parsed));
    let id = ref ?? context.projectId;
    if (id === undefined) throw missingProjectError(context);
    assertRef("project", id);
    if (!isUuid(id)) {
        const match = matchOne(
            PROJECT_MATCH,
            await fetchProjects(context.region),
            id,
            context,
            `no project named '${id}' visible to this login`,
        );
        id = projectId(match);
    }
    const value = await runStackit({
        command: "project describe",
        positionals: [id],
        project: id,
        region: context.region,
        failure: {
            notFoundMessage: `project ${id} not found or not visible to this login`,
            listCommand: `stackit-axi project list${context.carry}`,
        },
    });
    const project = unwrap(value);
    if (Object.keys(project).length === 0) {
        throw axiError(`project ${id} not found or not visible to this login`, "NOT_FOUND", [
            `Run \`stackit-axi project list${context.carry}\` to see what exists`,
        ]);
    }
    const detail = projectDetail(project);
    const full = bool(parsed, "--full");
    const body = full ? fullObject(project) : obj(truncateDeep(detail));
    const help =
        id === context.projectId
            ? ["Run `stackit-axi` for the overview"]
            : [`Run \`stackit-axi context set --project ${shellQuote(id)}\` to use this project`];
    if (!full && hasLongString(detail)) {
        help.push(`Run \`stackit-axi project show ${shellQuote(id)}${context.carry} --full\` for untruncated values`);
    }
    return out(block(body), helpBlock(help));
}

export async function projectCommand(args: string[]): Promise<string> {
    const [sub, ...rest] = args;
    switch (sub) {
        case "list":
            return projectList(rest);
        case "show":
            return projectShow(rest);
        default:
            throw usageError(sub ? `unknown project subcommand '${sub}'` : "missing project subcommand", [
                "subcommands: list, show [<project-id|name>]",
                "Run `stackit-axi project --help`",
            ]);
    }
}
