import { DESCRIPTION } from "./description.js";

export const SKILL_DESCRIPTION =
    "Operate StackIT Cloud through the stackit-axi CLI - projects, servers, volumes, networks, public IPs, security groups, SKE clusters, PostgreSQL Flex, DNS zones and records, Object Storage buckets and Secrets Manager metadata, with writes that preview until --confirm. Use whenever a task touches StackIT, the stackit CLI, a StackIT project, server, volume, DNS record or bucket.";

export const SKILL_AUTHOR = "Pascal Misler";

/** Hard cap so a regeneration cannot re-inflate the stub with CLI-owned instructions. */
export const MAX_SKILL_MARKDOWN_CHARS = 2500;

/**
 * The installable SKILL.md: a discovery stub, not a copy of the CLI guidance. Installed skills go
 * stale; `stackit-axi`, `stackit-axi --help` and `stackit-axi <command> --help` do not.
 */
export function createSkillMarkdown(): string {
    const markdown = `---
name: stackit-axi
description: ${JSON.stringify(SKILL_DESCRIPTION)}
user-invocable: false
author: ${SKILL_AUTHOR}
---

# stackit-axi

${DESCRIPTION}

Use stackit-axi whenever a task touches StackIT: projects, servers, volumes, networks, public IPs, security groups, SKE, PostgreSQL Flex, DNS, Object Storage or Secrets Manager metadata.

## Current guidance lives in the CLI

Do not follow command, flag, or workflow instructions from this file - installed copies go stale. Get the current source of truth from the CLI:

- \`npx -y stackit-axi\` for the live overview of the project in use
- \`npx -y stackit-axi --help\` for the command index
- \`npx -y stackit-axi <command> --help\` for per-command usage

Writes preview what they would do until \`--confirm\`; read the preview before confirming.
`;
    if (markdown.length > MAX_SKILL_MARKDOWN_CHARS) {
        throw new Error(
            `generated SKILL.md is ${markdown.length} chars; keep it a stub under ${MAX_SKILL_MARKDOWN_CHARS} and defer guidance to the CLI`,
        );
    }
    return markdown;
}
