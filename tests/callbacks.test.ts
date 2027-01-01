import { it, expect, afterEach, vi } from "vitest";
import { Callbacks } from "../src/callbacks.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const choices = [
    { label: "A", value: "a" },
    { label: "B", value: "b" },
];
const signal = new AbortController().signal;
let db: Callbacks;
afterEach(() => {
    db.close();
    vi.useRealTimers();
});
it("survives restart, enforces ownership, handles taps before wait and excludes siblings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "callbacks-"));
    const file = join(dir, "db.sqlite");
    db = new Callbacks(file);
    const { tokens, receipt } = db.create("user", choices, 30, true);
    const filter = { notificationIds: [receipt.notificationId] };
    expect(db.label(tokens[0])).toBe("A");
    expect(() => db.cancel("other", filter)).toThrow(/Unknown/);
    expect(db.status("other").callbacks).toHaveLength(0);
    await expect(db.wait("user", { ...filter, mode: "all" }, 1, signal)).rejects.toThrow(/exclusive/);
    expect(db.trigger(tokens[0])).toBe(true);
    db.close();
    db = new Callbacks(file);
    expect(db.ready()).toBe(true);
    expect(db.trigger(tokens[1])).toBe(false);
    expect(await db.wait("user", { ...filter, mode: "any" }, 0, signal)).toMatchObject({
        status: "triggered",
        events: [{ value: "a" }],
    });
    db.close();
    db = new Callbacks(":memory:");
    rmSync(dir, { recursive: true });
});
it("waits for distinct callbacks across notifications, wakes simultaneous listeners and handles cancellation", async () => {
    db = new Callbacks(":memory:");
    const a = db.create("x", choices, 60, false),
        b = db.create("x", choices, 60, false);
    const filter = { notificationIds: [a.receipt.notificationId, b.receipt.notificationId] };
    const count = db.wait("x", { ...filter, mode: "count", count: 2 }, 2, signal);
    const all = db.wait("x", { ...filter, mode: "all" }, 2, signal);
    db.trigger(a.tokens[0]);
    db.trigger(b.tokens[1]);
    expect((await count).events).toHaveLength(2);
    db.cancel("x", { callbackIds: [a.receipt.callbacks[1].callbackId] });
    expect((await all).status).toBe("cancelled");
    expect((await db.wait("x", { mode: "all", notificationIds: [b.receipt.notificationId] }, 0, signal)).status).toBe(
        "timeout",
    );
    db.trigger(b.tokens[0]);
    expect((await db.wait("x", { mode: "all", notificationIds: [b.receipt.notificationId] }, 0, signal)).status).toBe(
        "triggered",
    );
});
it("wakes at expiration and cleans old records", async () => {
    vi.useFakeTimers();
    db = new Callbacks(":memory:");
    const { tokens, receipt } = db.create("x", choices, 1, true);
    const pending = db.wait("x", { notificationIds: [receipt.notificationId], mode: "any" }, 5, signal);
    await vi.advanceTimersByTimeAsync(1001);
    expect((await pending).status).toBe("expired");
    expect(db.trigger(tokens[0])).toBe(false);
    await vi.advanceTimersByTimeAsync(86500000);
    expect(db.status("x").callbacks).toHaveLength(0);
});
