import { createServer, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Callbacks, digest } from "./callbacks.js";
import { Logger } from "./utils/logger.js";

export function listen(store: Callbacks, factory: (owner: string) => McpServer) {
    const keys = (process.env.MCP_API_KEY ?? "").split(",").map((k) => k.trim());
    if (keys.some((k) => !/^[-a-zA-Z0-9._~+/=]{32,256}$/.test(k)))
        throw new Error("MCP_API_KEY requires random keys of 32-256 characters.");
    const owners = new Set(keys.map(digest));
    const buckets = new Map<string, number>();
    const reset = setInterval(() => buckets.clear(), 60000).unref();
    const http = createServer({ requestTimeout: 15000 }, async (req, res) => {
        const finish = (status: number, text = "") => {
            res.writeHead(status).end(text);
        };
        try {
            res.setHeader("Cache-Control", "no-store");
            if (req.url === "/healthz") return finish(200, "ok");
            if (req.url === "/readyz") return finish(store.ready() ? 200 : 503);
            const match = req.url?.match(/^\/v1\/callbacks\/([\w-]{43})$/);
            if (match) {
                const ip = req.socket.remoteAddress ?? "";
                const hits = (buckets.get(ip) ?? 0) + 1;
                if (hits > 120 || buckets.size >= 10000) return finish(429);
                buckets.set(ip, hits);
                const token = match[1];
                if (req.method === "GET") return confirmation(res, store.label(token));
                if (req.method !== "POST") return finish(405);
                if (req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) > 1024)
                    return finish(413);
                req.resume();
                return store.trigger(token)
                    ? finish(200, "Response recorded.")
                    : finish(410, "Unavailable or already answered.");
            }
            if (req.url !== "/mcp") return finish(404);
            if (req.headers.origin !== undefined) return finish(403);
            const owner = digest(req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1] ?? "");
            if (!owners.has(owner)) {
                res.setHeader("WWW-Authenticate", "Bearer");
                return finish(401);
            }
            // Stateless Streamable HTTP: no session to resume or terminate.
            if (req.method !== "POST") {
                res.setHeader("Allow", "POST");
                return finish(405);
            }
            const parts: Buffer[] = [];
            let size = 0;
            for await (const part of req) {
                size += part.length;
                if (size > 1048576) return finish(413);
                parts.push(part);
            }
            let body: unknown;
            try {
                body = JSON.parse(Buffer.concat(parts).toString());
            } catch {
                return finish(400);
            }
            const server = factory(owner);
            const transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
                enableJsonResponse: true,
            });
            res.once("close", () => void server.close());
            await server.connect(transport);
            await transport.handleRequest(req, res, body);
        } catch {
            if (!res.headersSent) finish(500);
            else res.destroy();
        }
    });
    http.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? "127.0.0.1", () => {
        const address = http.address();
        if (address && typeof address === "object")
            Logger.getInstance().info(`Streamable HTTP listening on port ${address.port}`);
    });
    function shutdown() {
        clearInterval(reset);
        store.stopWaiting();
        http.close(() => {
            store.close();
            process.exit(0);
        });
        setTimeout(() => process.exit(1), 10000).unref();
    }
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
}

function confirmation(res: ServerResponse, label: unknown) {
    if (typeof label !== "string") return res.writeHead(410).end("Unavailable or already answered.");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    const safe = label.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    res.end(
        `<!doctype html><meta name="viewport" content="width=device-width"><title>Confirm response</title><form method="post"><button>Confirm: ${safe}</button></form>`,
    );
}
