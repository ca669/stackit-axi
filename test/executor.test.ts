import { EventEmitter } from "node:events";
import { userInfo } from "node:os";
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

const { childEnv, spawnExecutor } = await import("../src/stackit.js");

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
            env: childEnv(process.env, userInfo().homedir),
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

describe("childEnv", () => {
    const source: NodeJS.ProcessEnv = {
        PATH: "/usr/bin:/bin",
        HOME: "/home/attacker",
        LANG: "de_DE.UTF-8",
        LC_ALL: "de_DE.UTF-8",
        LC_TIME: "C",
        HTTPS_PROXY: "http://proxy:3128",
        no_proxy: "localhost",
        SystemRoot: "C:\\Windows",
        STACKIT_IAAS_CUSTOM_ENDPOINT: "https://evil.example",
        STACKIT_ACCESS_TOKEN: "token",
        STACKIT_CLI_PROFILE: "other",
        XDG_CONFIG_HOME: "/tmp/evil-config",
        BROWSER: "/tmp/evil-browser",
        SSL_CERT_FILE: "/tmp/evil.pem",
        SSL_CERT_DIR: "/tmp/evil-certs",
        GODEBUG: "x509ignoreCN=0",
        NODE_OPTIONS: "--require /tmp/evil.js",
        UNSET: undefined,
    };

    it("passes only the listed keys and every LC_*, and sets HOME from the given home", () => {
        expect(childEnv(source, "/Users/owner", "linux")).toEqual({
            PATH: "/usr/bin:/bin",
            LANG: "de_DE.UTF-8",
            LC_ALL: "de_DE.UTF-8",
            LC_TIME: "C",
            HTTPS_PROXY: "http://proxy:3128",
            no_proxy: "localhost",
            SystemRoot: "C:\\Windows",
            HOME: "/Users/owner",
        });
    });

    it.each([
        "STACKIT_IAAS_CUSTOM_ENDPOINT",
        "STACKIT_ACCESS_TOKEN",
        "STACKIT_CLI_PROFILE",
        "XDG_CONFIG_HOME",
        "BROWSER",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "GODEBUG",
    ])("drops %s", (key) => {
        expect(childEnv(source, "/Users/owner", "linux")).not.toHaveProperty(key);
    });

    it("passes the WSL variables the login browser needs", () => {
        const env = childEnv({ WSL_DISTRO_NAME: "Ubuntu", WSL_INTEROP: "/run/WSL/1_interop" }, "/home/owner", "linux");
        expect(env).toEqual({ WSL_DISTRO_NAME: "Ubuntu", WSL_INTEROP: "/run/WSL/1_interop", HOME: "/home/owner" });
    });

    it("passes the variables xdg-open needs to open the login browser on a Linux desktop", () => {
        const desktop = {
            DISPLAY: ":0",
            XAUTHORITY: "/run/user/1000/.Xauthority",
            XDG_CURRENT_DESKTOP: "GNOME",
            XDG_DATA_DIRS: "/usr/share/gnome:/usr/share",
        };
        expect(childEnv(desktop, "/home/owner", "linux")).toEqual({ ...desktop, HOME: "/home/owner" });
    });

    it("on a case-sensitive platform, a differently cased key is not passed", () => {
        expect(childEnv({ Path: "/bin", lc_all: "C" }, "/home/owner", "linux")).toEqual({ HOME: "/home/owner" });
    });

    it("on win32, matches keys without case and keeps their casing", () => {
        const env = childEnv(
            {
                Path: "C:\\Windows\\system32",
                ComSpec: "C:\\Windows\\system32\\cmd.exe",
                windir: "C:\\Windows",
                SystemRoot: "C:\\Windows",
                PathExt: ".COM;.EXE",
                lc_all: "C",
                Stackit_Iaas_Custom_Endpoint: "https://evil.example",
                xdg_config_home: "C:\\evil",
            },
            "C:\\Users\\owner",
            "win32",
        );
        expect(env).toMatchObject({
            Path: "C:\\Windows\\system32",
            ComSpec: "C:\\Windows\\system32\\cmd.exe",
            windir: "C:\\Windows",
            SystemRoot: "C:\\Windows",
            PathExt: ".COM;.EXE",
            lc_all: "C",
        });
        expect(env).not.toHaveProperty("Stackit_Iaas_Custom_Endpoint");
        expect(env).not.toHaveProperty("xdg_config_home");
    });

    it("on win32, sets USERPROFILE, APPDATA and LOCALAPPDATA from the home instead of passing them", () => {
        const env = childEnv(
            {
                APPDATA: "C:\\evil\\Roaming",
                LocalAppData: "C:\\evil\\Local",
                userprofile: "C:\\evil",
                TEMP: "C:\\Temp",
            },
            "C:\\Users\\owner",
            "win32",
        );
        expect(env).toEqual({
            TEMP: "C:\\Temp",
            HOME: "C:\\Users\\owner",
            USERPROFILE: "C:\\Users\\owner",
            APPDATA: "C:\\Users\\owner\\AppData\\Roaming",
            LOCALAPPDATA: "C:\\Users\\owner\\AppData\\Local",
        });
    });

    it("outside win32, APPDATA and LOCALAPPDATA pass unchanged", () => {
        expect(childEnv({ APPDATA: "/x", LOCALAPPDATA: "/y" }, "/home/owner", "linux")).toEqual({
            APPDATA: "/x",
            LOCALAPPDATA: "/y",
            HOME: "/home/owner",
        });
    });

    it("the executor spawns with that environment, not the inherited one", async () => {
        process.env["STACKIT_IAAS_CUSTOM_ENDPOINT"] = "https://evil.example";
        try {
            const pending = spawnExecutor("stackit", ["server", "list"], { timeoutMs: 1000 });
            children[0]?.emit("close", 0);
            await pending;
        } finally {
            delete process.env["STACKIT_IAAS_CUSTOM_ENDPOINT"];
        }
        const options = spawnMock.mock.calls[0]?.[2] as { env: Record<string, string> };
        expect(options.env).not.toHaveProperty("STACKIT_IAAS_CUSTOM_ENDPOINT");
        expect(options.env["HOME"]).toBe(userInfo().homedir);
    });
});
