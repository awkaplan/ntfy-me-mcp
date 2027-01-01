import { expect, it } from "vitest";
import { start, startupFailure } from "./helpers/server.js";
import { createServer } from "node:http";
import { once } from "node:events";

it("rejects bad secrets and insecure public URLs at startup", async () => {
    const bad: Record<string, string>[] = [{ MCP_API_KEY: "abc" }, { NTFY_CALLBACK_PUBLIC_URL: "http://example.org" }];
    for (const env of bad) {
        expect((await startupFailure(env)).exitCode).toBe(1);
    }
});

it("restricts access and protects confirmation links, handles cancellation and failed sends", async () => {
    let path = "";
    const ntfy = createServer((req, res) => {
        req.resume();
        const [action] = JSON.parse(String(req.headers["x-actions"]));
        expect(action.action).toBe("view");
        path = new URL(action.url).pathname;
        res.writeHead(req.headers.title === "Fail" ? 403 : 200).end('{"event":"message","id":"xE73Iyuabi"}');
    }).listen(0, "127.0.0.1");
    await once(ntfy, "listening");
    const addr = ntfy.address();
    if (!addr || typeof addr === "string") throw new Error("Missing address");
    const proc = start({ NTFY_URL: `http://127.0.0.1:${addr.port}` });
    try {
        const url = await proc.ready;
        const headers = {
            Authorization: `Bearer ${proc.key}`,
            Accept: "application/json, text/event-stream",
            "Content-Type": "application/json",
        };
        expect((await fetch(url + "/healthz")).status).toBe(200);
        expect((await fetch(url + "/readyz")).status).toBe(200);
        expect((await fetch(url + "/mcp")).status).toBe(401);
        expect((await fetch(url + "/mcp", { headers: { ...headers, Origin: "https://bad.example" } })).status).toBe(
            403,
        );
        expect((await fetch(url + "/mcp", { headers })).status).toBe(405);
        const call = async (name: string, args: object = {}) => {
            const response = await fetch(url + "/mcp", {
                method: "POST",
                headers,
                body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "tools/call",
                    params: { name, arguments: args },
                }),
            });
            return (
                (await response.json()) as {
                    result: {
                        structuredContent: { notificationId: string; callbacks: { status: string }[] };
                        isError?: boolean;
                    };
                }
            ).result;
        };
        const input = {
            title: "Test",
            message: "Hello",
            callbackOptions: { delivery: "confirm" },
            actions: [{ action: "callback", label: "<OK>", value: "yes" }],
        };
        const sent = await call("ntfy_me", input);
        expect(await (await fetch(url + path)).text()).toContain("&lt;OK&gt;");
        const filter = { notificationIds: [sent.structuredContent.notificationId] };
        expect((await call("ntfy_me_callback_status", filter)).structuredContent.callbacks[0].status).toBe("pending");
        expect((await call("ntfy_me_callback_cancel", filter)).structuredContent.callbacks[0].status).toBe("cancelled");
        expect((await fetch(url + path, { method: "POST" })).status).toBe(410);
        expect((await call("ntfy_me", { ...input, title: "Fail" })).isError).toBe(true);
        expect((await fetch(url + path, { method: "POST" })).status).toBe(410);
        expect((await call("ntfy_me_callback_list")).structuredContent.callbacks).toHaveLength(2);
    } finally {
        await proc.close();
        ntfy.close();
    }
});
