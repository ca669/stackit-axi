---
name: stackit-axi
description: "Operate StackIT Cloud through the stackit-axi CLI - projects, servers, volumes, networks, public IPs, security groups, SKE clusters, PostgreSQL Flex, DNS zones and records, Object Storage buckets and Secrets Manager metadata, with writes that preview until --confirm. Use whenever a task touches StackIT, the stackit CLI, a StackIT project, server, volume, DNS record or bucket."
user-invocable: false
author: Pascal Misler
---

# stackit-axi

StackIT Cloud CLI for agents - projects, servers, volumes, networks, public IPs, security groups, SKE, PostgreSQL Flex, DNS, Object Storage and Secrets Manager metadata, with previewed writes (--confirm). Wraps the stackit CLI.

Use stackit-axi whenever a task touches StackIT: projects, servers, volumes, networks, public IPs, security groups, SKE, PostgreSQL Flex, DNS, Object Storage or Secrets Manager metadata.

## Current guidance lives in the CLI

Do not follow command, flag, or workflow instructions from this file - installed copies go stale. Get the current source of truth from the CLI:

- `npx -y stackit-axi` for the live overview of the project in use
- `npx -y stackit-axi --help` for the command index
- `npx -y stackit-axi <command> --help` for per-command usage

Writes preview what they would do until `--confirm`; read the preview before confirming.
