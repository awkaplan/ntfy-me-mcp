import { randomBytes } from "node:crypto";
import { start } from '../helpers/server.js';
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export interface McpSession {
    url: string;
    client: Client;
    /** Everything the server wrote to stderr so far. */
    stderr(): string;
    /** Transport/protocol errors, e.g. a non-JSON-RPC line on stdout. */
    errors: Error[];
    close(): Promise<void>;
}

export async function connect(env: Record<string, string>): Promise<McpSession> {
    if (!env.NTFY_URL) throw new Error('e2e sessions need an explicit NTFY_URL');
    const proc = start(env);
    const errors: Error[] = [];
    const client = new Client({ name: 'ntfy-me-e2e', version: '0.0.0' });
    client.onerror = error => errors.push(error);
    try {
        const url = await proc.ready;
        await client.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp'), {
            requestInit: { headers: { Authorization: `Bearer ${proc.key}` } }
        }));
        return { client, url, stderr: proc.stderr, errors, close: async () => {
            await client.close();
            await proc.close();
        }};
    } catch (error) { await proc.close(); throw error; }
}

export interface ToolResult {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
    structuredContent?: Record<string, unknown>;
}

export async function callTool(session: McpSession, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    return (await session.client.callTool({ name, arguments: args })) as ToolResult;
}

/** A topic no other test (or earlier run) uses. */
export function uniqueTopic(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
}

export interface NtfyMessage {
    id: string;
    event: string;
    topic: string;
    title?: string;
    message?: string;
    priority?: number;
    tags?: string[];
    content_type?: string;
    actions?: Array<{ action: string; label: string; url?: string }>;
    click?: string;
    icon?: string;
    attachment?: { name: string; url: string };
}

/** Reads a topic through ntfy's own API, independently of the server under test. */
export async function pollTopic(url: string, topic: string, token?: string): Promise<NtfyMessage[]> {
    const response = await fetch(`${url}/${topic}/json?poll=1&since=all`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
        throw new Error(`poll ${topic} failed: ${response.status}`);
    }
    return (await response.text())
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as NtfyMessage)
        .filter((message) => message.event === "message");
}

/** Publishes directly to ntfy (JSON body, so non-ASCII needs no header encoding). */
export async function publishDirect(
    url: string,
    message: { topic: string; message: string; title?: string; priority?: number; tags?: string[] }
): Promise<NtfyMessage> {
    const response = await fetch(url, { method: "POST", body: JSON.stringify(message) });
    if (!response.ok) {
        throw new Error(`publish to ${message.topic} failed: ${response.status}`);
    }
    return (await response.json()) as NtfyMessage;
}
