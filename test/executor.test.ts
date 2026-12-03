import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

class FakeChild extends EventEmitter {
    stdout = new PassThrough();
    stderr = new PassThrough();
    kill = vi.fn((signal: string) => {
        queueMicrotask(() => this.emit("close", null, signal));
        return true;
    });
}

const children: FakeChild[] = [];
const spawnMock = vi.fn<(...args: unknown[]) => FakeChild>(() => {
    const child = new FakeChild();
    children.push(child);
    return child;
});

vi.mock("node:child_process", () => ({ spawn: spawnMock }));

const { spawnExecutor } = await import("../src/stackit.js");

afterEach(() => {
    spawnMock.mockClear();
    children.length = 0;
    vi.useRealTimers();
});

describe("spawnExecutor", () => {
    it("spawns without a shell and with stdin ignored, and collects stdout/stderr", async () => {
        const onStderr = vi.fn();
        const pending = spawnExecutor("stackit", ["server", "list", "-o", "json"], { timeoutMs: 1000, onStderr });
        const child = children[0];
        if (!child) throw new Error("no child spawned");
        child.stdout.write("[]");
        child.stderr.write("No servers found");
        await new Promise((resolve) => setImmediate(resolve));
        child.emit("close", 0);
        const result = await pending;
        expect(spawnMock).toHaveBeenCalledWith("stackit", ["server", "list", "-o", "json"], {
            stdio: ["ignore", "pipe", "pipe"],
            shell: false,
            windowsHide: true,
        });
        expect(result).toEqual({ stdout: "[]", stderr: "No servers found", exitCode: 0, timedOut: false });
        expect(onStderr).toHaveBeenCalledWith("No servers found");
    });

    it("kills the child on timeout and reports timedOut", async () => {
        vi.useFakeTimers();
        const pending = spawnExecutor("stackit", ["server", "list"], { timeoutMs: 500 });
        vi.advanceTimersByTime(500);
        vi.useRealTimers();
        const result = await pending;
        expect(children[0]?.kill).toHaveBeenCalledWith("SIGKILL");
        expect(result.timedOut).toBe(true);
    });

    it("reports a spawn error code such as ENOENT", async () => {
        const pending = spawnExecutor("missing-stackit", ["server", "list"], { timeoutMs: 1000 });
        const error: NodeJS.ErrnoException = new Error("spawn missing-stackit ENOENT");
        error.code = "ENOENT";
        children[0]?.emit("error", error);
        expect(await pending).toEqual({ stdout: "", stderr: "", exitCode: null, errorCode: "ENOENT" });
    });
});
