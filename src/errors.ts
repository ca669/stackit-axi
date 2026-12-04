import { AxiError, exitCodeForError } from "axi-sdk-js";

export { AxiError, exitCodeForError };

/** A usage error: exit code 2 (the SDK maps only `VALIDATION_ERROR` to 2). */
export function usageError(message: string, suggestions: string[] = []): AxiError {
    return new AxiError(message, "VALIDATION_ERROR", suggestions);
}

export function axiError(message: string, code: string, suggestions: string[] = []): AxiError {
    return new AxiError(message, code, suggestions);
}

const ERRNO_TEXT: Readonly<Record<string, string>> = {
    ENOENT: "no such file",
    EACCES: "permission denied",
    EPERM: "permission denied",
    EISDIR: "it is a directory",
    ENOTDIR: "a parent path is not a directory",
    EROFS: "read-only file system",
    ENOSPC: "no space left on device",
};

/** The errno code of a Node.js file-system error, if it has one. */
export function errnoCode(error: unknown): string | undefined {
    return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

/** "permission denied" for EACCES and the like; the code itself for anything else. */
export function errnoText(error: unknown): string {
    const code = errnoCode(error);
    if (code === undefined) return error instanceof Error ? error.message : "unknown error";
    return ERRNO_TEXT[code] ?? code;
}
