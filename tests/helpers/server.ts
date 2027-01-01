import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { randomBytes } from "node:crypto";

export type JsonRpcResponse = {
    id: number;
    result?: {
        tools?: Array<{
            name: string;
            inputSchema: { properties: Record<string, { enum?: string[]; type?: string; anyOf?: unknown }> };
        }>;
        isError?: boolean;
        content?: Array<{ text: string }>;
        instructions?: string;
    };
};
export function start(env: Record<string, string>, limitMs = 10000) {
    const cwd = mkdtempSync(join(tmpdir(), "ntfy-http-"));
    const key = randomBytes(32).toString("hex");
    const child = spawn(
        process.execPath,
        ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "../../build/index.js")],
        {
            cwd,
            env: {
                PATH: process.env.PATH,
                NTFY_URL: "http://127.0.0.1:9",
                NTFY_TOPIC: "tool_list_probe",
                MCP_API_KEY: key,
                PORT: "0",
                NTFY_CALLBACK_PUBLIC_URL: "https://example.invalid",
                ...env,
            },
        },
    );
    let log = "";
    const closed = once(child, "close").then(([code]) => {
        rmSync(cwd, { recursive: true, force: true });
        return code as number | null;
    });
    const ready = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error("Startup timed out"));
        }, limitMs);
        child.stderr.on("data", (chunk) => {
            log += chunk;
            const port = log.match(/Streamable HTTP listening on port (\d+)/)?.[1];
            if (port) {
                clearTimeout(timer);
                resolve(`http://127.0.0.1:${port}`);
            }
        });
        child.once("close", () => {
            clearTimeout(timer);
            reject(new Error(log));
        });
    });
    return {
        ready,
        closed,
        key,
        stderr: () => log.replace(/listening on port \d+/, "listening"),
        close: async () => {
            child.kill();
            await closed;
        },
    };
}
export async function exchange(
    env: Record<string, string>,
    requests: Array<{ method: string; params?: object }>,
    limitMs = 10000,
) {
    const proc = start(env, limitMs);
    const responses = new Map<number, JsonRpcResponse>();
    try {
        const url = await proc.ready;
        let id = 0;
        for (const request of [
            {
                method: "initialize",
                params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
            },
            ...requests,
        ]) {
            const response = await fetch(url + "/mcp", {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${proc.key}`,
                    Accept: "application/json, text/event-stream",
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ jsonrpc: "2.0", id: ++id, ...request }),
                signal: AbortSignal.timeout(limitMs),
            });
            responses.set(id, (await response.json()) as JsonRpcResponse);
        }
    } finally {
        await proc.close();
    }
    return { responses, stderr: proc.stderr() };
}
export async function startupFailure(env: Record<string, string>) {
    const proc = start(env);
    await proc.ready.catch(() => {});
    await proc.close();
    return { exitCode: await proc.closed, stdout: "", stderr: proc.stderr() };
}
