import { spawn, execFile, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const instances = new Map<string, { child: ChildProcess; cwd: string; env: Record<string, string> }>();
export async function launch(name: string, settings: Record<string, string>) {
    const socket = createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const address = socket.address();
    if (!address || typeof address === "string") throw new Error("Missing address");
    socket.close();
    const cwd = mkdtempSync(join(tmpdir(), "local-ntfy-"));
    const env: Record<string, string> = {
        PATH: process.env.PATH!,
        HOME: cwd,
        NTFY_LISTEN_HTTP: `127.0.0.1:${address.port}`,
    };
    for (const [key, value] of Object.entries(settings)) env[key] = value.replace(/^\/tmp\//, cwd + "/");
    const child = spawn(process.env.NTFY_E2E_BINARY!, ["serve"], { env, cwd, stdio: "inherit" });
    instances.set(name, { child, cwd, env });
    await once(child, "spawn");
    return `http://${env.NTFY_LISTEN_HTTP}`;
}
export async function stop(name: string) {
    const instance = instances.get(name);
    if (!instance) return;
    instances.delete(name);
    const { child, cwd } = instance;
    if (child.exitCode === null && child.kill()) await once(child, "exit");
    rmSync(cwd, { recursive: true, force: true });
}
export async function command(name: string, extra: Record<string, string>, args: string[]) {
    const { cwd, env } = instances.get(name)!;
    const { stdout, stderr } = await promisify(execFile)(process.env.NTFY_E2E_BINARY!, args, {
        cwd,
        env: { ...env, ...extra },
    });
    return stdout + stderr;
}
