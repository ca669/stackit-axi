// CLI wiring, adapted from hetzner-axi (MIT).
import { runAxiCli } from "axi-sdk-js";
import { authCommand, AUTH_HELP_TEXT, type Writer } from "./commands/auth.js";
import { contextCommand, CONTEXT_HELP } from "./commands/context.js";
import { OBJECT_STORAGE_HELP, OBJECT_STORAGE_WRITES } from "./commands/bucket-write.js";
import { DNS_HELP, dnsWriteCommand } from "./commands/dns-write.js";
import { homeCommand } from "./commands/home.js";
import { NETWORK, NETWORK_HELP, PUBLIC_IP, SECURITY_GROUP, SERVER, VOLUME } from "./commands/iaas.js";
import { projectCommand, PROJECT_HELP } from "./commands/project.js";
import { PUBLIC_IP_HELP, PUBLIC_IP_WRITES } from "./commands/public-ip-write.js";
import { SECURITY_GROUP_HELP, SECURITY_GROUP_WRITES } from "./commands/security-group-write.js";
import { SERVER_HELP, SERVER_WRITES } from "./commands/server-write.js";
import {
    OBJECT_STORAGE,
    POSTGRESFLEX,
    POSTGRESFLEX_HELP,
    SECRETS_MANAGER,
    SECRETS_MANAGER_HELP,
    SKE,
    SKE_HELP,
} from "./commands/services.js";
import { SETUP_HELP, setupCommand } from "./commands/setup.js";
import { UPDATE_HELP, updateCommand } from "./commands/update.js";
import { VOLUME_HELP, VOLUME_WRITES } from "./commands/volume-write.js";
import { DESCRIPTION } from "./description.js";
import { AxiError, exitCodeForError } from "./errors.js";
import { renderErrorOutput, toJson } from "./render.js";
import { resourceCommand } from "./resources.js";
import { VERSION } from "./version.js";

const TOP_HELP = `usage: stackit-axi [command] [args] [flags]
commands[16]:
  (none)=live project overview, project, server, volume, network, public-ip, security-group, ske, postgresflex, dns, object-storage, secrets-manager, context, auth, setup, update
flags[7]:
  --project <project-id>, --region <region> (on every resource command), --confirm (writes; preview without it), --limit/--full/--fields (on lists), --json (JSON instead of TOON, anywhere), --help/-h (after the command; alone for this page), -v/-V/--version
notes:
  Every StackIT call goes through the stackit CLI and an allowlist of command paths and flags.
  Writes (server start|stop|reboot|deallocate|create|delete, volume create|delete|attach|detach, public-ip create|delete|associate|disassociate, security-group create|delete|rule add|rule remove, dns record create|update|delete, object-storage create|delete) preview what they would do until --confirm is given; only server start runs directly. Waiting writes take --no-wait or --wait <seconds> (default 600).
  Resources managed by SKE or a load balancer are never changed.
  Project and region come from --project/--region, then \`stackit-axi context set\`, then the stackit CLI config; region defaults to eu01.
  Read-only mode (set by the owner, shown by \`stackit-axi context\`) refuses every write and auth login/logout.
  \`stackit-axi setup hooks\` installs a SessionStart hook for this directory (opt-in, previews until --confirm).
  \`stackit-axi update\` reports whether a newer stackit-axi is published; it never installs anything.
examples:
  stackit-axi
  stackit-axi auth login
  stackit-axi project list
  stackit-axi context set --project <project-id>
  stackit-axi server list
  stackit-axi server show web-1
  stackit-axi dns record list example.com
  stackit-axi server stop web-1
  stackit-axi server stop web-1 --confirm
  stackit-axi server --help
`;

const COMMAND_HELP: Readonly<Record<string, string>> = {
    project: PROJECT_HELP,
    server: SERVER_HELP,
    volume: VOLUME_HELP,
    network: NETWORK_HELP,
    "public-ip": PUBLIC_IP_HELP,
    "security-group": SECURITY_GROUP_HELP,
    ske: SKE_HELP,
    postgresflex: POSTGRESFLEX_HELP,
    dns: DNS_HELP,
    "object-storage": OBJECT_STORAGE_HELP,
    "secrets-manager": SECRETS_MANAGER_HELP,
    context: CONTEXT_HELP,
    auth: AUTH_HELP_TEXT,
    setup: SETUP_HELP,
    update: UPDATE_HELP,
};

type Handler = (args: string[]) => Promise<string>;

function handlers(stderr: Writer): Readonly<Record<string, Handler>> {
    return {
        project: projectCommand,
        server: resourceCommand(SERVER, SERVER_WRITES),
        volume: resourceCommand(VOLUME, VOLUME_WRITES),
        network: resourceCommand(NETWORK),
        "public-ip": resourceCommand(PUBLIC_IP, PUBLIC_IP_WRITES),
        "security-group": resourceCommand(SECURITY_GROUP, SECURITY_GROUP_WRITES),
        ske: resourceCommand(SKE),
        postgresflex: resourceCommand(POSTGRESFLEX),
        dns: dnsWriteCommand,
        "object-storage": resourceCommand(OBJECT_STORAGE, OBJECT_STORAGE_WRITES),
        "secrets-manager": resourceCommand(SECRETS_MANAGER),
        context: contextCommand,
        auth: (args) => authCommand(args, stderr),
        setup: setupCommand,
        // Shadows the SDK's built-in `update`, which would install the latest version without asking.
        update: updateCommand,
    };
}

/** `-h` anywhere after the command prints its help (the SDK handles `--help`). */
function withShortHelp(name: string, handler: Handler): Handler {
    return async (args) => (args.includes("-h") ? (COMMAND_HELP[name] ?? "").trimEnd() : handler(args));
}

/** Structured error on stdout; never a stack trace. */
export function formatError(error: unknown): { output: string; exitCode: number } {
    const axi =
        error instanceof AxiError
            ? error
            : new AxiError(`internal error: ${error instanceof Error ? error.message : String(error)}`, "UNKNOWN", [
                  "Re-run with the same arguments; if it persists, report it",
              ]);
    return {
        output: `${renderErrorOutput(axi.message, axi.code, axi.suggestions)}\n`,
        exitCode: exitCodeForError(axi),
    };
}

export interface MainOptions {
    argv?: string[];
    stdout?: Writer;
    /** Where `auth login` forwards the stackit CLI's stderr (the browser URL). */
    stderr?: Writer;
}

export async function main(options: MainOptions = {}): Promise<void> {
    // Stripped here: the SDK rejects flags before the command, and --json may stand anywhere.
    const argv = options.argv ?? process.argv.slice(2);
    const json = argv.includes("--json");
    const withoutJson = json ? argv.filter((a) => a !== "--json") : argv;
    // A lone `-h` is the top-level help, like `--help` (the SDK only knows the long form).
    const forSdk = withoutJson.length === 1 && withoutJson[0] === "-h" ? ["--help"] : withoutJson;
    const stdout = options.stdout ?? process.stdout;
    const stderr = options.stderr ?? process.stderr;
    const commands = handlers(stderr);
    let buffered = "";
    await runAxiCli({
        argv: forSdk,
        stdout: json
            ? {
                  write: (chunk: string) => {
                      buffered += chunk;
                      return true;
                  },
              }
            : stdout,
        description: DESCRIPTION,
        version: VERSION,
        topLevelHelp: TOP_HELP,
        home: () => homeCommand(),
        commands: Object.fromEntries(
            Object.entries(commands).map(([name, handler]) => [name, withShortHelp(name, handler)]),
        ),
        getCommandHelp: (command) => COMMAND_HELP[command],
        renderUnknownCommand: (command) =>
            `${renderErrorOutput(`unknown command '${command}'`, "VALIDATION_ERROR", [
                `commands: ${Object.keys(commands).join(", ")} (no command = project overview)`,
                "Run `stackit-axi --help` for examples",
            ])}\n`,
        formatError,
    });
    if (!json) return;
    // The SDK only guards the stdout it writes to: `--json | head` must not crash on EPIPE either.
    if (stdout === process.stdout) {
        process.stdout.on("error", (error: NodeJS.ErrnoException) => {
            if (error.code !== "EPIPE") throw error;
        });
    }
    stdout.write(toJson(buffered));
}
