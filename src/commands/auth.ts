import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { expectPositionals, flag, parseArgs } from "../args.js";
import { AxiError, errnoText, usageError } from "../errors.js";
import { block, helpBlock, out } from "../render.js";
import { AUTH_HELP, CLI_NOT_FOUND_HELP, runStackit, runStackitRaw } from "../stackit.js";

export interface Writer {
    write: (chunk: string) => unknown;
}

const LOGIN_TIMEOUT_MS = 5 * 60_000;
const STATUS_TIMEOUT_MS = 15_000;

export const AUTH_HELP_TEXT = `usage: stackit-axi auth <subcommand> [flags]
subcommands[3]:
  login, status, logout
flags{login}:
  --service-account-key-path <key.json>, --private-key-path <key.pem> (optional, with a key file)
notes:
  \`auth login\` without flags runs \`stackit auth login\`: it opens the browser and waits up to 5 minutes for a human to finish the login (the URL is also printed on stderr). stackit-axi itself never sees credentials; the stackit CLI stores the session.
  With --service-account-key-path it runs \`stackit auth activate-service-account\` with that key file. Tokens on the command line are not supported.
  \`auth status\` checks the session with a cheap read (\`stackit project list --limit 1\`) and never prints tokens.
  In read-only mode (shown by \`stackit-axi context\`) login and logout are refused; status keeps working.
examples[3]:
  stackit-axi auth status
  stackit-axi auth login
  stackit-axi auth login --service-account-key-path ~/keys/sa-key.json
`;

/** A readable regular file, or a usage error naming the path (checked before anything is spawned). */
function readableFile(name: string, raw: string): string {
    const path = raw.replace(/^~(?=\/)/, homedir());
    let reason: string | undefined;
    try {
        if (!statSync(path).isFile()) reason = "it is not a regular file";
        else accessSync(path, constants.R_OK);
    } catch (error) {
        reason = errnoText(error);
    }
    if (reason !== undefined) throw usageError(`cannot read ${name} '${raw}' - ${reason}`);
    return path;
}

async function login(args: readonly string[], stderr: Writer): Promise<string> {
    const command = "stackit-axi auth login";
    const parsed = parseArgs(args, [{ name: "--service-account-key-path" }, { name: "--private-key-path" }], command);
    expectPositionals(parsed, 0, 0, `${command} [--service-account-key-path <key.json>]`);
    const keyPath = flag(parsed, "--service-account-key-path");
    const privateKeyPath = flag(parsed, "--private-key-path");
    const done = helpBlock(["Run `stackit-axi` for the overview"]);
    if (keyPath === undefined) {
        if (privateKeyPath !== undefined) {
            throw usageError("--private-key-path needs --service-account-key-path", [
                `usage: ${command} --service-account-key-path <key.json> --private-key-path <key.pem>`,
            ]);
        }
        await runStackitRaw({
            command: "auth login",
            raw: true,
            verbosity: "info",
            timeoutMs: LOGIN_TIMEOUT_MS,
            onStderr: (chunk) => stderr.write(chunk),
            failure: {
                timeoutHelp: ["Run `stackit-axi auth login` again and finish the browser login within 5 minutes"],
            },
        });
        return out(block({ auth: "logged in (user)" }), done);
    }
    const flags: Record<string, string> = {
        "--service-account-key-path": readableFile("--service-account-key-path", keyPath),
    };
    if (privateKeyPath !== undefined) {
        flags["--private-key-path"] = readableFile("--private-key-path", privateKeyPath);
    }
    await runStackitRaw({ command: "auth activate-service-account", flags, raw: true, verbosity: "error" });
    return out(block({ auth: "logged in (service account)" }), done);
}

async function status(args: readonly string[]): Promise<string> {
    const command = "stackit-axi auth status";
    expectPositionals(parseArgs(args, [], command), 0, 0, command);
    const loggedIn = helpBlock(["Run `stackit-axi` for the overview"]);
    try {
        await runStackit({
            command: "project list",
            flags: { "--limit": "1" },
            timeoutMs: STATUS_TIMEOUT_MS,
            failure: { timeoutHelp: ["Check the network connection, then retry"] },
        });
    } catch (error) {
        if (!(error instanceof AxiError)) throw error;
        switch (error.code) {
            case "AUTH_REQUIRED":
                return out(block({ auth: "not logged in" }), helpBlock(AUTH_HELP));
            case "CLI_NOT_FOUND":
                return out(
                    block({ auth: "unknown (the stackit CLI is not installed or not on PATH)" }),
                    helpBlock(CLI_NOT_FOUND_HELP),
                );
            case "FORBIDDEN":
            case "NOT_FOUND":
                // The API answered with a status: the session is valid, it just cannot list projects.
                return out(block({ auth: "logged in", note: "cannot list projects with this login" }), loggedIn);
            default: {
                // Never point back to `auth status` itself.
                const help =
                    error.code === "STACKIT_ERROR"
                        ? ["Run `stackit project list` directly to see the stackit CLI's full error"]
                        : error.suggestions.filter((line) => !line.includes("auth status"));
                return out(block({ auth: `unknown (${error.code}: ${error.message})` }), helpBlock(help));
            }
        }
    }
    return out(block({ auth: "logged in" }), loggedIn);
}

async function logout(args: readonly string[]): Promise<string> {
    const command = "stackit-axi auth logout";
    expectPositionals(parseArgs(args, [], command), 0, 0, command);
    await runStackitRaw({ command: "auth logout", raw: true, verbosity: "error" });
    return out(block({ auth: "logged out" }), helpBlock(["Run `stackit-axi auth login` to log in again"]));
}

export async function authCommand(args: string[], stderr: Writer): Promise<string> {
    const [sub, ...rest] = args;
    switch (sub) {
        case "login":
            return login(rest, stderr);
        case "status":
            return status(rest);
        case "logout":
            return logout(rest);
        default:
            throw usageError(sub ? `unknown auth subcommand '${sub}'` : "missing auth subcommand", [
                "subcommands: login, status, logout",
                "Run `stackit-axi auth --help`",
            ]);
    }
}
