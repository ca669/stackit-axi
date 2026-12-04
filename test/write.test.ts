import { describe, expect, it } from "vitest";
import { flag, flags, parseArgs, requireFlag } from "../src/args.js";
import { CONTEXT_FLAGS } from "../src/context.js";
import { AxiError } from "../src/errors.js";
import { resourceHelp } from "../src/resources.js";
import {
    assertUnmanaged,
    CONFIRM_FLAG,
    currentStateHelp,
    isManaged,
    LABEL_FLAG,
    labelsArg,
    named,
    parseLabels,
    passable,
    rerunCommand,
    showCommand,
    showHint,
    timeoutOption,
    WAIT_FLAGS,
    waitedText,
    waitSeconds,
    waitSwitches,
    waitText,
} from "../src/write.js";

function usage(fn: () => unknown): string {
    try {
        fn();
    } catch (error) {
        if (error instanceof AxiError && error.code === "VALIDATION_ERROR") return error.message;
        throw error;
    }
    throw new Error("expected a usage error");
}

describe("repeatable flags", () => {
    const specs = [LABEL_FLAG, { name: "--name" }];

    it("collects every occurrence in order", () => {
        const parsed = parseArgs(["--label", "a=1", "--label=b=2", "--name", "x"], specs, "cmd");
        expect(flags(parsed, "--label")).toEqual(["a=1", "b=2"]);
        expect(flags(parsed, "--other")).toEqual([]);
        expect(flag(parsed, "--name")).toBe("x");
    });

    it("requireFlag returns the value or names the flag and the usage", () => {
        const parsed = parseArgs(["--name", "x"], specs, "cmd");
        expect(requireFlag(parsed, "--name", "cmd --name <n>")).toBe("x");
        expect(usage(() => requireFlag(parseArgs([], specs, "cmd"), "--name", "cmd --name <n>"))).toBe(
            "--name is required",
        );
        try {
            requireFlag(parseArgs([], specs, "cmd"), "--name", "cmd --name <n>");
        } catch (error) {
            expect(error instanceof AxiError ? error.suggestions : []).toEqual(["usage: cmd --name <n>"]);
        }
    });

    it("non-repeatable flags still may only be given once", () => {
        expect(usage(() => parseArgs(["--name", "a", "--name", "b"], specs, "cmd"))).toBe(
            "--name may only be given once",
        );
    });
});

describe("waitSeconds", () => {
    const specs = [...WAIT_FLAGS];
    const seconds = (args: string[]): number => waitSeconds(parseArgs(args, specs, "cmd"));

    it("defaults to 600, 0 with --no-wait, --wait within 1-1200", () => {
        expect(seconds([])).toBe(600);
        expect(seconds(["--no-wait"])).toBe(0);
        expect(seconds(["--wait", "30"])).toBe(30);
        expect(seconds(["--wait", "1200"])).toBe(1200);
    });

    it.each([
        [["--wait", "0"], "--wait must be between 1 and 1200, got 0"],
        [["--wait", "1201"], "--wait must be between 1 and 1200, got 1201"],
        [["--wait", "abc"], "--wait must be a whole number, got 'abc'"],
        [["--wait", "30", "--no-wait"], "--wait and --no-wait cannot be combined"],
    ])("%j is a usage error", (args, message) => {
        expect(usage(() => seconds(args))).toBe(message);
    });

    it("maps seconds to switches and the process timeout", () => {
        expect(waitSwitches(0)).toEqual(["--async"]);
        expect(waitSwitches(30)).toEqual(["--async=false"]);
        expect(timeoutOption(0)).toEqual({});
        expect(timeoutOption(30)).toEqual({ timeoutMs: 60_000, waitSeconds: 30 });
        expect(timeoutOption(1200)).toEqual({ timeoutMs: 1_230_000, waitSeconds: 1200 });
    });

    it("words the result of a waited and a not waited action", () => {
        expect(waitText("stop", 30)).toBe("stop done");
        expect(waitText("stop", 0)).toBe("stop requested (not waited)");
        expect(waitedText("record set deleted", 30)).toBe("record set deleted");
        expect(waitedText("record set deleted", 0)).toBe("record set deleted (not waited)");
    });
});

describe("rerunCommand", () => {
    const specs = [...CONTEXT_FLAGS, CONFIRM_FLAG, ...WAIT_FLAGS, { name: "--hard", boolean: true }];

    it("drops --confirm, keeps the flags with their values and replaces the positional", () => {
        expect(
            rerunCommand(
                "stackit-axi server stop",
                ["web 1", "--confirm", "--wait", "30", "--project=p", "--no-wait"],
                specs,
                ["id-1"],
            ),
        ).toBe("stackit-axi server stop id-1 --wait 30 --project=p --no-wait");
    });

    it("does not take the token after a boolean flag as its value", () => {
        expect(rerunCommand("stackit-axi server reboot", ["--hard", "web-1"], specs, ["id-1"])).toBe(
            "stackit-axi server reboot --hard id-1",
        );
    });

    it("shell-quotes every token and keeps positionals without a replacement", () => {
        expect(rerunCommand("stackit-axi x", ["it's", "--region", "eu 01"], specs)).toBe(
            "stackit-axi x 'it'\\''s' --region 'eu 01'",
        );
    });

    it("drops -- and keeps the tokens after it as positionals, so the appended --confirm stays a flag", () => {
        expect(rerunCommand("stackit-axi x", ["--region", "eu01", "--", "a", "b"], specs, ["id-1"])).toBe(
            "stackit-axi x --region eu01 id-1 b",
        );
    });

    it("replaces the value of a flag in flagValues, in both spellings", () => {
        const withServer = [...specs, { name: "--server" }];
        expect(
            rerunCommand("stackit-axi volume attach", ["data-1", "--server", "web-1"], withServer, ["vol-id"], {
                "--server": "srv-id",
            }),
        ).toBe("stackit-axi volume attach vol-id --server srv-id");
        expect(
            rerunCommand("stackit-axi volume attach", ["data-1", "--server=web 1"], withServer, ["vol-id"], {
                "--server": "srv-id",
            }),
        ).toBe("stackit-axi volume attach vol-id --server=srv-id");
    });
});

describe("hints and values", () => {
    const context = { carry: " --project p" };

    it("names a resource by name and ID, or by ID alone", () => {
        expect(named("web-1", "id-1")).toBe("web-1 (id-1)");
        expect(named("", "id-1")).toBe("id-1");
    });

    it("builds the show command, its hint and the conflict help with the carry", () => {
        expect(showCommand("volume", "my vol", context)).toBe("stackit-axi volume show 'my vol' --project p");
        expect(showHint("server", "id-1", context)).toBe("Run `stackit-axi server show id-1 --project p`");
        expect(currentStateHelp("public-ip", "id-1", context)).toEqual([
            "Run `stackit-axi public-ip show id-1 --project p` to see the current state",
        ]);
    });

    it("passes a plain value and refuses one starting with '-'", () => {
        expect(passable("--description", "web tier")).toBe("web tier");
        expect(usage(() => passable("--description", "-x"))).toBe("--description may not start with '-'");
    });
});

describe("assertUnmanaged", () => {
    function managedMessage(noun: string, item: Record<string, unknown>): string {
        try {
            assertUnmanaged(noun, item);
        } catch (error) {
            if (error instanceof AxiError && error.code === "MANAGED_RESOURCE") return error.message;
            throw error;
        }
        throw new Error("expected MANAGED_RESOURCE");
    }

    it("names a resource by name, else by IP, else by ID", () => {
        const labels = { "lb.stackit.cloud": "x" };
        expect(managedMessage("server", { name: "web-1", id: "s1", labels })).toBe(
            "server 'web-1' (s1) is managed by StackIT (an SKE cluster or a load balancer); stackit-axi does not change it",
        );
        expect(managedMessage("public IP", { ip: "192.0.2.1", id: "p1", labels })).toBe(
            "public IP 192.0.2.1 (p1) is managed by StackIT (an SKE cluster or a load balancer); stackit-axi does not change it",
        );
        expect(managedMessage("public IP", { id: "p1", labels })).toBe(
            "public IP p1 is managed by StackIT (an SKE cluster or a load balancer); stackit-axi does not change it",
        );
    });

    it("passes an unmanaged resource", () => {
        expect(() => {
            assertUnmanaged("server", { name: "web-1", id: "s1" });
        }).not.toThrow();
    });
});

describe("isManaged", () => {
    it.each([
        { name: "shoot--proj--cluster-pool-z1" },
        { name: "pv-shoot--proj--pvc-1" },
        { name: "k8s-svc-ingress" },
        { name: "loadbalancer/abc" },
        { name: "x", labels: { "stackit.cloud/managed-by": "ske" } },
        { name: "x", labels: { "lb.stackit.cloud": "1" } },
        { name: "x", labels: { "cinder.csi.openstack.org/cluster": "c" } },
        { name: "x", labels: { "kubernetes.io-cluster-shoot--p--c": "owned" } },
    ])("managed: %j", (item) => {
        expect(isManaged(item)).toBe(true);
    });

    it.each([
        { name: "web-1" },
        { name: "web-1", labels: { env: "prod", "managed-by": "me" } },
        { name: "myshoot--x" },
    ])("not managed: %j", (item) => {
        expect(isManaged(item)).toBe(false);
    });
});

describe("labels", () => {
    it("parses key=value, splits at the first = and lets the last repeated key win", () => {
        expect(parseLabels(["env=prod", "a.b/c=x=y", "empty=", "env=stage"])).toEqual({
            env: "stage",
            "a.b/c": "x=y",
            empty: "",
        });
        expect(labelsArg(parseLabels(["env=prod", "team=web"]))).toBe("env=prod,team=web");
        expect(labelsArg({})).toBeUndefined();
    });

    it.each([
        ["noequals", "invalid label 'noequals' - expected key=value"],
        ["=v", "invalid label key ''"],
        ["-bad=v", "invalid label key '-bad'"],
        ["bad-=v", "invalid label key 'bad-'"],
        [`${"k".repeat(64)}=v`, `invalid label key '${"k".repeat(64)}'`],
        ["a=b,c", "label 'a=b,c' may not contain ',', '\"' or a line break"],
        ['a"b=c', "label 'a\"b=c' may not contain ',', '\"' or a line break"],
        ["a=b\nc", "label 'a=b\nc' may not contain ',', '\"' or a line break"],
        ["a=b\rc", "label 'a=b\rc' may not contain ',', '\"' or a line break"],
        [
            "stackit.cloud/managed-by=me",
            "label key 'stackit.cloud/managed-by' is reserved for resources managed by StackIT",
        ],
        ["lb.stackit.cloud=x", "label key 'lb.stackit.cloud' is reserved for resources managed by StackIT"],
        [
            "cinder.csi.openstack.org/cluster=c",
            "label key 'cinder.csi.openstack.org/cluster' is reserved for resources managed by StackIT",
        ],
        [
            "kubernetes.io-cluster-shoot=owned",
            "label key 'kubernetes.io-cluster-shoot' is reserved for resources managed by StackIT",
        ],
    ])("%s is a usage error", (raw, message) => {
        expect(usage(() => parseLabels([raw]))).toBe(message);
    });

    it("accepts a 63-character key", () => {
        expect(Object.keys(parseLabels([`${"k".repeat(63)}=v`]))).toEqual(["k".repeat(63)]);
    });
});

describe("resourceHelp", () => {
    it("without writes keeps the read-only layout", () => {
        expect(resourceHelp("thing", "<id>", "A note.", ["a", "b"], ["stackit-axi thing list"])).toBe(
            [
                "usage: stackit-axi thing <subcommand> [args] [flags]",
                "subcommands[2]:",
                "  list, show <id>",
                "flags{list}:",
                "  --limit <1-1000> (default 50), --full (complete objects), --fields <a,b,...> (add top-level fields to each row; not with --full), --project <project-id>, --region <region>",
                "flags{show}:",
                "  --full (complete object), --project <project-id>, --region <region>",
                "notes:",
                "  A note.",
                "  --fields for list: a, b",
                "examples[1]:",
                "  stackit-axi thing list",
                "",
            ].join("\n"),
        );
    });

    it("appends the write sections", () => {
        const help = resourceHelp("thing", "<id>", "A note.", ["a"], ["stackit-axi thing list"], {
            subcommands: ["delete <id>"],
            flags: [["delete", "--confirm"]],
            notes: ["Writes preview."],
            examples: ["stackit-axi thing delete x --confirm"],
        });
        expect(help).toContain("subcommands[3]:\n  list, show <id>, delete <id>\n");
        expect(help).toContain(
            "  --full (complete object), --project <project-id>, --region <region>\nflags{delete}:\n  --confirm\nnotes:\n",
        );
        expect(help).toContain("  --fields for list: a\n  Writes preview.\nexamples[2]:\n");
        expect(help.endsWith("  stackit-axi thing list\n  stackit-axi thing delete x --confirm\n")).toBe(true);
    });
});
