import { describe, expect, it } from "vitest";
import { run, useSandbox } from "./helpers.js";

useSandbox();

/** Each write subcommand's flags block and at least one example, as `<resource> --help` prints them. */
const WRITE_HELP: Record<string, { flags: string[]; examples: string[] }> = {
    server: {
        flags: [
            "flags{start}:\n  --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            "flags{stop,deallocate}:\n  --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            "flags{reboot}:\n  --hard, --confirm (preview without it), --project, --region",
            "flags{create}:\n  --name <name>, --machine-type <type>, (--image <image-id> --boot-volume-size <GB> | --boot-volume <volume-id|name>), --network <id|name>, --security-group <id|name> (repeatable; default group when omitted), --keypair <name>, --availability-zone <zone>, --boot-volume-performance-class <class>, --delete-boot-volume-with-server (with --image), --label <key=value> (repeatable), --user-data-file <path> (content is never shown), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            "flags{delete}:\n  --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
        ],
        examples: [
            "stackit-axi server stop web-1",
            "stackit-axi server stop web-1 --confirm",
            "stackit-axi server start web-1",
            "stackit-axi server create --name web-2 --machine-type g2i.1 --image <image-id> --boot-volume-size 64 --network backend --keypair deploy",
            "stackit-axi server delete web-2 --confirm",
        ],
    },
    volume: {
        flags: [
            "flags{create}:\n  --name <name>, --size <1-10000 GB>, --availability-zone <zone, e.g. eu01-1> (all required), --performance-class <class>, --description <text>, --label <key=value> (repeatable), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            "flags{delete}:\n  --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            "flags{attach}:\n  --server <id|name> (required), --delete-on-termination, --confirm (preview without it), --project, --region",
            "flags{detach}:\n  --confirm (preview without it), --project, --region",
        ],
        examples: [
            "stackit-axi volume create --name data-1 --size 100 --availability-zone eu01-1",
            "stackit-axi volume create --name data-1 --size 100 --availability-zone eu01-1 --confirm",
            "stackit-axi volume attach data-1 --server web-1 --confirm",
            "stackit-axi volume detach data-1",
            "stackit-axi volume delete data-1 --confirm",
        ],
    },
    "public-ip": {
        flags: [
            "flags{create}:\n  --label <key=value> (repeatable), --confirm (preview without it), --project, --region",
            "flags{delete,disassociate}:\n  --confirm (preview without it), --project, --region",
            "flags{associate}:\n  --server <id|name> (required), --confirm (preview without it), --project, --region",
        ],
        examples: [
            "stackit-axi public-ip create",
            "stackit-axi public-ip create --label role=web --confirm",
            "stackit-axi public-ip associate <public-ip-id> --server web-1 --confirm",
            "stackit-axi public-ip disassociate <public-ip-id>",
            "stackit-axi public-ip delete <public-ip-id> --confirm",
        ],
    },
    "object-storage": {
        flags: [
            "flags{create}:\n  --object-lock (cannot be disabled later), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            "flags{delete}:\n  --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
        ],
        examples: [
            "stackit-axi object-storage create my-bucket",
            "stackit-axi object-storage create my-bucket --object-lock --confirm",
            "stackit-axi object-storage delete my-bucket --confirm",
        ],
    },
    "security-group": {
        flags: [
            "flags{create}:\n  --name <name> (required, 1-127 chars), --description <text>, --stateless (default: stateful), --label k=v (repeatable), --confirm (preview without it), --project, --region",
            "flags{delete}:\n  --confirm (preview without it), --project, --region",
            "flags{rule add,rule remove}:\n  --direction <ingress|egress> (required when adding or removing by flags), --protocol <name|0-255> (tcp, udp, icmp, ipv6-icmp (alias icmpv6), ah, dccp, egp, esp, gre, igmp, ipip, ipv6-encap, ipv6-frag, ipv6-nonxt, ipv6-opts, ipv6-route, ospf, pgm, rsvp, sctp, udplite, vrrp), --port <n|min-max> (tcp/udp only, needs --protocol), --ip-range <cidr> (a bare IP becomes /32 or /128), --remote-group <id|name> (not with --ip-range), --ethertype <IPv4|IPv6> (default IPv4; IPv6 with an IPv6 --ip-range or an IPv6-only protocol such as ipv6-icmp), --icmp-type <0-255> --icmp-code <0-255> (together; icmp/ipv6-icmp only), --confirm (preview without it), --project, --region",
            "flags{rule add}:\n  --description <text>",
            "flags{rule remove}:\n  <rule-id> instead of the rule flags (the ID `security-group show` prints)",
        ],
        examples: [
            "stackit-axi security-group create --name web --confirm",
            "stackit-axi security-group rule add web --direction ingress --protocol tcp --port 443 --confirm",
            "stackit-axi security-group rule add web --direction ingress --protocol tcp --port 22 --ip-range 10.0.0.0/8",
            "stackit-axi security-group rule remove web <rule-id> --confirm",
            "stackit-axi security-group rule remove web --direction ingress --protocol tcp --port 443 --confirm",
            "stackit-axi security-group delete web",
        ],
    },
    dns: {
        flags: [
            "flags{record create}:\n  --record <value> (required, repeatable), --ttl <60-2147483647>, --comment <text>, --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            "flags{record update}:\n  --record <value> (repeatable, replaces all values), --ttl, --comment (at least one of the three), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
            "flags{record delete}:\n  --record <value> (repeatable; removes only these values, else the whole record set), --confirm (preview without it), --no-wait, --wait <seconds> (1-1200, default 600), --project, --region",
        ],
        examples: [
            "stackit-axi dns record create example.com www A --record 192.0.2.10 --ttl 300",
            "stackit-axi dns record create example.com www A --record 192.0.2.10 --ttl 300 --confirm",
            "stackit-axi dns record update example.com www A --ttl 600 --confirm",
            "stackit-axi dns record delete example.com www A --record 192.0.2.10 --confirm",
        ],
    },
};

describe("write help", () => {
    it.each(Object.entries(WRITE_HELP))(
        "%s --help shows every write flags block and the write examples",
        async (cmd, help) => {
            const { stdout, exitCode } = await run([cmd, "--help"]);
            expect(exitCode).toBe(0);
            for (const block of help.flags) expect(stdout).toContain(`${block}\n`);
            for (const example of help.examples) expect(stdout).toContain(`  ${example}\n`);
        },
    );

    it("the security-group help counts its subcommands and examples", async () => {
        const { stdout } = await run(["security-group", "--help"]);
        expect(stdout).toContain(
            "subcommands[6]:\n  list, show <id|name>, create, delete <id|name>, rule add <group>, rule remove <group> [<rule-id>]\n",
        );
        expect(stdout).toContain("examples[8]:\n");
    });
});
