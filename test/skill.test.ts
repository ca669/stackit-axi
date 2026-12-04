import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSkillMarkdown, MAX_SKILL_MARKDOWN_CHARS } from "../src/skill.js";

describe("skill stub", () => {
    it("matches the committed skills/stackit-axi/SKILL.md", () => {
        const committed = readFileSync(join(import.meta.dirname, "..", "skills", "stackit-axi", "SKILL.md"), "utf-8");
        expect(committed, "skills/stackit-axi/SKILL.md is out of date; run `npm run build:skill`").toBe(
            createSkillMarkdown(),
        );
    });

    it("stays a stub that defers to the CLI", () => {
        const markdown = createSkillMarkdown();
        expect(markdown.length).toBeLessThanOrEqual(MAX_SKILL_MARKDOWN_CHARS);
        expect(markdown).toContain("name: stackit-axi\n");
        expect(markdown).toContain("user-invocable: false\n");
        expect(markdown).toContain("npx -y stackit-axi --help");
    });
});
