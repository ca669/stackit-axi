import { describe, expect, it } from "vitest";
import { classifyFailure, type CallSpec, type ExecResult } from "../src/stackit.js";
import { fail, fakeStackit, PROJECT, run, useSandbox } from "./helpers.js";

useSandbox();

const LIST: CallSpec = { command: "server list", project: PROJECT, failure: { service: "IaaS (servers)" } };
const SHOW: CallSpec = {
    command: "server describe",
    project: PROJECT,
    failure: { service: "IaaS (servers)", target: "server 'web-1'", listCommand: "stackit-axi server list" },
};

function classify(stderr: string, spec: CallSpec = LIST): { code: string; message: string; help: string[] } {
    const result: ExecResult = { stdout: "", stderr, exitCode: 1 };
    const error = classifyFailure(result, spec);
    return { code: error.code, message: error.message, help: error.suggestions };
}

describe("AUTH_REQUIRED texts of stackit-cli 0.51.0", () => {
    it.each([
        "Error: Session is expired. Please log in again first.",
        "Error: Access token is expired. Please log in again first.",
        "Error: session expired",
        "Your session has expired, press Enter to login again...Error: you are not authenticated.",
        "Error: get servers: token is invalid: jwt is expired",
        "Error: list servers: request failed (401): Unauthorized",
        'Error: list servers: 401 Unauthorized, status code 401, Body: {"message":"unauthorized"}',
    ])("%s", (stderr) => {
        const { code, help } = classify(stderr);
        expect(code).toBe("AUTH_REQUIRED");
        expect(help).toEqual([
            "Run `stackit-axi auth login` (opens the browser for a user login)",
            "Or `stackit-axi auth login --service-account-key-path <key.json>` for a service account",
        ]);
    });
});

describe("HTTP status classes", () => {
    it.each([
        ["Error: list servers: request failed (403): no access", "no access"],
        ['Error: list servers: 403 Forbidden, status code 403, Body: {"message":"no access"}', "no access"],
        ["Error: 403 Forbidden", "403 Forbidden"],
    ])("FORBIDDEN for %s", (stderr, text) => {
        const { code, message } = classify(stderr);
        expect(code).toBe("FORBIDDEN");
        expect(message).toBe(`missing permission on project ${PROJECT} (403): ${text}`);
    });

    it("NOT_FOUND on show keeps the target wording, also for a raw `status code 404`", () => {
        const { code, message, help } = classify(
            'Error: get server: 404 Not Found, status code 404, Body: {"message":"not found"}',
            SHOW,
        );
        expect(code).toBe("NOT_FOUND");
        expect(message).toBe(`server 'web-1' not found in project ${PROJECT}`);
        expect(help).toEqual(["Run `stackit-axi server list` to see what exists"]);
    });

    it("NOT_FOUND on a list names the project or the service", async () => {
        fakeStackit({ "ske cluster list": fail("Error: get SKE clusters: request failed (404): project not found") });
        const { stdout, exitCode } = await run(["ske", "list"]);
        expect(exitCode).toBe(1);
        expect(stdout).toContain(
            `error: "project ${PROJECT} not found, or SKE is not enabled for it in region eu01 (404)"`,
        );
        expect(stdout).toContain(
            [
                "help[3]:",
                "  - Run `stackit-axi project list`",
                "  - Run `stackit-axi context`",
                "  - Or pass `--region <region>` if the resources are in another region",
            ].join("\n"),
        );
    });

    it("NOT_FOUND on a list without a region keeps the plain wording and two help lines", () => {
        const { message, help } = classify("Error: list servers: request failed (404): project not found");
        expect(message).toBe(`project ${PROJECT} not found, or IaaS (servers) is not enabled for it (404)`);
        expect(help).toEqual(["Run `stackit-axi project list`", "Run `stackit-axi context`"]);
    });

    it("NOT_FOUND on a list with a region mentions the region", () => {
        const stderr =
            'Error: list servers: 404 Not Found, status code 404, Body: {"code":404,"msg":"resource not found: project"}';
        const { code, message, help } = classify(stderr, { ...LIST, region: "eu02" });
        expect(code).toBe("NOT_FOUND");
        expect(message).toBe(
            `project ${PROJECT} not found, or IaaS (servers) is not enabled for it in region eu02 (404)`,
        );
        expect(help).toEqual([
            "Run `stackit-axi project list`",
            "Run `stackit-axi context`",
            "Or pass `--region <region>` if the resources are in another region",
        ]);
    });
});

describe("FORBIDDEN message from a JSON body", () => {
    const PROJ = "00000000-0000-4000-8000-000000000000";
    const spec: CallSpec = { command: "server list", project: PROJ, failure: { service: "IaaS (servers)" } };

    it("uses the message field, also when the body is longer than the detail clip", () => {
        const longPath = `/v2/projects/${PROJ}/${"x".repeat(320)}`;
        const stderr = `Error: list servers: 403 Forbidden, status code 403, Body: {"path":"${longPath}","status":403,"error":"Forbidden","message":"Unauthorized"}`;
        expect(stderr.length).toBeGreaterThan(300);
        expect(classify(stderr, spec).message).toBe(`missing permission on project ${PROJ} (403): Unauthorized`);
    });

    it.each([
        ['{"msg":"only msg"}', "only msg"],
        ['{"message":"","error":"Forbidden"}', "Forbidden"],
        ['{"code":403}', '{"code":403}'],
    ])("body %s", (body, text) => {
        const stderr = `Error: list servers: 403 Forbidden, status code 403, Body: ${body}`;
        expect(classify(stderr, spec).message).toBe(`missing permission on project ${PROJ} (403): ${text}`);
    });

    it("clips a very long final message to 300 chars", () => {
        const stderr = `Error: list servers: request failed (403): ${"y".repeat(400)}`;
        const text = `${"y".repeat(297)}...`;
        expect(classify(stderr, spec).message).toBe(`missing permission on project ${PROJ} (403): ${text}`);
    });

    it("uses the message of the project details body", () => {
        const stderr = `Error: read project details: 403 Forbidden, status code 403, Body: {"timeStamp":"2026-12-03T21:44:15.250909861Z","path":"/v2/projects/${PROJ}","status":403,"error":"Forbidden","message":"You are not allowed to perform this action."}`;
        expect(classify(stderr, spec).message).toBe(
            `missing permission on project ${PROJ} (403): You are not allowed to perform this action.`,
        );
    });
});

describe("other classes", () => {
    it.each([
        "Error: This service isn't enabled for the current project.",
        "Error: SKE isn't enabled for this project, please run 'stackit ske enable'",
    ])("SERVICE_NOT_ENABLED for %s", (stderr) => {
        expect(classify(stderr).code).toBe("SERVICE_NOT_ENABLED");
    });

    it("INTERACTIVE_PROMPT when a prompt hit the closed stdin", () => {
        const { code, message, help } = classify("Error: read user response: EOF");
        expect(code).toBe("INTERACTIVE_PROMPT");
        expect(message).toBe("the stackit CLI wanted interactive input");
        expect(help).toEqual(["Run the stackit command directly in a terminal: `stackit auth login`"]);
    });

    it("the detail is the last `Error:` line, not the browser-login banner", () => {
        const { code, message } = classify(
            [
                "Your browser has been opened to visit:",
                "",
                "https://accounts.stackit.cloud/oauth/authorize?x=1",
                "",
                "Error: exchange authorization code: oauth2: cannot fetch token: 400 Bad Request",
            ].join("\n"),
            { command: "auth login", raw: true },
        );
        expect(code).toBe("STACKIT_ERROR");
        expect(message).toBe("exchange authorization code: oauth2: cannot fetch token: 400 Bad Request");
    });

    it("STACKIT_ERROR always has an actionable help line", () => {
        expect(classify("Error: something odd").help).toEqual(["Run `stackit-axi auth status` to check the login"]);
    });
});

describe("former false positives are plain STACKIT_ERROR now", () => {
    it.each([
        "Error: write config: open /Users/x/.stackit/cli-config.json: permission denied",
        "Error: request failed (500): internal error while checking permissions",
        "Error: http2: unencrypted HTTP/2 not enabled",
    ])("%s", (stderr) => {
        const { code, message } = classify(stderr);
        expect(code).toBe("STACKIT_ERROR");
        expect(message).toBe(stderr.replace(/^Error: /, ""));
    });
});

describe("write failures", () => {
    const STOP: CallSpec = {
        command: "server stop",
        project: PROJECT,
        failure: {
            target: "server 's1'",
            write: true,
            conflictHelp: ["Run `stackit-axi server show s1` to see the current state"],
            badRequestHelp: ["Run `stackit-axi server --help`"],
        },
    };

    it("QUOTA_EXCEEDED wins over the 403 it comes with", () => {
        const { code, message, help } = classify(
            'Error: volume create: 403 Forbidden, status code 403, Body: {"code":403,"msg":"quota exceeded for volumes"}',
            { command: "volume create", project: PROJECT, failure: { write: true } },
        );
        expect(code).toBe("QUOTA_EXCEEDED");
        expect(message).toBe("quota exceeded: quota exceeded for volumes");
        expect(help).toEqual(["Free unused resources or request a higher quota in the StackIT portal"]);
    });

    it("QUOTA_EXCEEDED uses quotaHelp when given", () => {
        const { help } = classify("Error: create server: Quota limit reached", {
            command: "server create",
            failure: { quotaHelp: ["Pick a smaller machine type"] },
        });
        expect(help).toEqual(["Pick a smaller machine type"]);
    });

    it("CONFLICT for a 409 with the conflict help", () => {
        const { code, message, help } = classify(
            'Error: server stop: 409 Conflict, status code 409, Body: {"code":409,"msg":"server is locked"}',
            STOP,
        );
        expect(code).toBe("CONFLICT");
        expect(message).toBe("conflict (409): server is locked");
        expect(help).toEqual(["Run `stackit-axi server show s1` to see the current state"]);
    });

    it("CONFLICT without conflictHelp has no help", () => {
        expect(classify("Error: x: request failed (409): busy", LIST)).toEqual({
            code: "CONFLICT",
            message: "conflict (409): busy",
            help: [],
        });
    });

    it.each([
        [
            'Error: server create: 400 Bad Request, status code 400, Body: {"code":400,"msg":"invalid machine type"}',
            "invalid machine type",
        ],
        [
            'Error: dns record-set create: 400 Bad Request, status code 400, Body: {"message":"invalid record"}',
            "invalid record",
        ],
        [
            'Error: object-storage bucket create: 400 Bad Request, status code 400, Body: {"detail":"invalid bucket name"}',
            "invalid bucket name",
        ],
        [
            "Error: create volume: request failed (400): encryption is not enabled for this performance class",
            "encryption is not enabled for this performance class",
        ],
    ])("VALIDATION_ERROR for the 400 %s", (stderr, text) => {
        const { code, message, help } = classify(stderr, STOP);
        expect(code).toBe("VALIDATION_ERROR");
        expect(message).toBe(`StackIT rejected the request (400): ${text}`);
        expect(help).toEqual(["Run `stackit-axi server --help`"]);
    });

    it("a 400 exits with 2 through the CLI", async () => {
        fakeStackit({
            "server list": fail(
                'Error: list servers: 400 Bad Request, status code 400, Body: {"code":400,"msg":"invalid filter"}',
            ),
        });
        const { stdout, exitCode } = await run(["server", "list"]);
        expect(exitCode).toBe(2);
        expect(stdout).toBe(
            ['error: "StackIT rejected the request (400): invalid filter"', "code: VALIDATION_ERROR", ""].join("\n"),
        );
    });

    it("FORBIDDEN on a write asks for a role that can change the service", () => {
        const { code, message, help } = classify(
            'Error: server stop: 403 Forbidden, status code 403, Body: {"code":403,"msg":"no access"}',
            STOP,
        );
        expect(code).toBe("FORBIDDEN");
        expect(message).toBe(`missing permission on project ${PROJECT} (403): no access`);
        expect(help).toEqual([
            `Ask a project owner for a role on project ${PROJECT} that can change this service (e.g. editor)`,
            "Run `stackit-axi context` to check which project is in use",
        ]);
    });

    it("FORBIDDEN on a read keeps the reader wording", () => {
        expect(classify("Error: list servers: request failed (403): no access").help[0]).toBe(
            `Ask a project owner for a role on project ${PROJECT} that can read this service (e.g. reader)`,
        );
    });

    it("reads the message from a `detail` body", () => {
        const stderr = 'Error: delete bucket: 403 Forbidden, status code 403, Body: {"detail":"bucket access denied"}';
        expect(classify(stderr).message).toBe(`missing permission on project ${PROJECT} (403): bucket access denied`);
    });
});
