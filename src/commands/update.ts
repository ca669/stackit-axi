import { type FetchLatestOptions, fetchLatestVersion, isUpdateAvailable, parseSemver } from "axi-sdk-js";
import { expectPositionals, parseArgs } from "../args.js";
import { axiError } from "../errors.js";
import { block, helpBlock, out } from "../render.js";
import { VERSION } from "../version.js";

const PACKAGE_NAME = "stackit-axi";

export const UPDATE_HELP = `usage: stackit-axi update [--check]
flags[1]:
  --check (accepted for compatibility with other AXI tools; update only reports)
notes:
  Reports the installed and the latest published stackit-axi version; it never installs anything.
  When an update is available, ask the user to run the npm install command it prints.
examples[1]:
  stackit-axi update
`;

let latestOptions: FetchLatestOptions = {};

/** Tests replace the registry fetch and the `npm view` fallback; `undefined` restores them. */
export function setLatestVersionOptionsForTests(options: FetchLatestOptions | undefined): void {
    latestOptions = options ?? {};
}

export async function updateCommand(args: string[]): Promise<string> {
    const command = "stackit-axi update";
    const parsed = parseArgs(args, [{ name: "--check", boolean: true }], command);
    expectPositionals(parsed, 0, 0, `${command} [--check]`);
    const latest = await fetchLatestVersion(PACKAGE_NAME, latestOptions);
    // The value ends up in a command the user is asked to run: never echo anything but a version
    // (parseSemver trims, so surrounding whitespace is refused separately).
    if (parseSemver(latest) === null || latest !== latest.trim()) {
        throw axiError("the npm registry returned an invalid version", "UPDATE_ERROR", [
            `Run \`npm view ${PACKAGE_NAME} version\` to check manually`,
        ]);
    }
    const available = isUpdateAvailable(VERSION, latest);
    return out(
        block({ current: VERSION, latest, status: available ? "update available" : "up to date" }),
        available ? helpBlock([`Ask the user to run \`npm install -g ${PACKAGE_NAME}@${latest}\``]) : undefined,
    );
}
