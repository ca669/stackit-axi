import { afterEach, describe, expect, it, vi } from "vitest";

const userInfo = vi.fn<() => { homedir: string }>(() => ({ homedir: "/Users/owner" }));

vi.mock("node:os", async (importOriginal) => {
    const os = await importOriginal<typeof import("node:os")>();
    return { ...os, userInfo, homedir: () => "/home/from-homedir" };
});

const { ownerHome } = await import("../src/config.js");

afterEach(() => {
    userInfo.mockReset();
    userInfo.mockImplementation(() => ({ homedir: "/Users/owner" }));
});

describe("ownerHome", () => {
    it("is the passwd entry's home directory", () => {
        vi.stubEnv("HOME", "/tmp/redirected");
        try {
            expect(ownerHome()).toBe("/Users/owner");
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it("falls back to os.homedir() when there is no passwd entry", () => {
        userInfo.mockImplementation(() => {
            throw new Error("ENOENT: no passwd entry");
        });
        expect(ownerHome()).toBe("/home/from-homedir");
    });
});
