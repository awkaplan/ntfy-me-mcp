import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
export const digest = (s) => createHash("sha256").update(s).digest("hex");
export class InputError extends Error {
}
const fields = "callbackId, notificationId, label, value, status, expiresAt, triggeredAt, mutuallyExclusive";
const describe = (r) => ({
    ...r,
    expiresAt: new Date(r.expiresAt).toISOString(),
    triggeredAt: r.triggeredAt === null ? null : new Date(r.triggeredAt).toISOString(),
    mutuallyExclusive: !!r.mutuallyExclusive,
});
export class Callbacks {
    db;
    listeners = new Set();
    cleanup;
    constructor(path) {
        this.db = new DatabaseSync(path);
        this.db.exec(`PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS callbacks (
                callbackId TEXT PRIMARY KEY, notificationId TEXT NOT NULL, owner TEXT NOT NULL,
                hash TEXT UNIQUE NOT NULL, label TEXT NOT NULL, value TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending', expiresAt INTEGER NOT NULL,
                triggeredAt INTEGER, mutuallyExclusive INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS groups_idx ON callbacks(owner,notificationId);
            CREATE INDEX IF NOT EXISTS expiry_idx ON callbacks(expiresAt);
            CREATE TRIGGER IF NOT EXISTS choose_one AFTER UPDATE OF status ON callbacks
            WHEN NEW.status='triggered' AND NEW.mutuallyExclusive=1 BEGIN
                UPDATE callbacks SET status='cancelled' WHERE owner=NEW.owner AND notificationId=NEW.notificationId AND status='pending';
            END;`);
        this.prune();
        this.cleanup = setInterval(() => this.prune(), 60000).unref();
    }
    prune() {
        this.db.prepare("DELETE FROM callbacks WHERE expiresAt < ?").run(Date.now() - 86400000);
    }
    ready() {
        return !!this.db.prepare("SELECT 1 FROM callbacks LIMIT 0").all();
    }
    stopping = false;
    stopWaiting() {
        this.stopping = true;
        this.changed();
    }
    close() {
        clearInterval(this.cleanup);
        this.db.close();
    }
    changed() {
        for (const wake of [...this.listeners])
            wake();
    }
    create(owner, choices, ttl, exclusive) {
        const notificationId = randomUUID();
        const expiresAt = Date.now() + ttl * 1000;
        const tokens = choices.map(() => randomBytes(32).toString("base64url"));
        const callbacks = choices.map(({ label, value }) => ({ callbackId: randomUUID(), label, value }));
        const insert = this.db.prepare(`INSERT INTO callbacks
            (callbackId,notificationId,owner,hash,label,value,expiresAt,mutuallyExclusive) VALUES (?,?,?,?,?,?,?,?)`);
        this.db.exec("BEGIN IMMEDIATE");
        try {
            callbacks.forEach((c, i) => insert.run(c.callbackId, notificationId, owner, digest(tokens[i]), c.label, c.value, expiresAt, Number(exclusive)));
            this.db.exec("COMMIT");
        }
        catch (err) {
            this.db.exec("ROLLBACK");
            throw err;
        }
        return { tokens, receipt: { notificationId, callbacks, expiresAt: new Date(expiresAt).toISOString() } };
    }
    label(token) {
        return this.db
            .prepare("SELECT label FROM callbacks WHERE hash=? AND status='pending' AND expiresAt>?")
            .get(digest(token), Date.now())?.label;
    }
    trigger(token) {
        const now = Date.now();
        const { changes } = this.db
            .prepare(`UPDATE callbacks SET status='triggered', triggeredAt=?
            WHERE hash=? AND status='pending' AND expiresAt>?`)
            .run(now, digest(token), now);
        if (changes)
            this.changed();
        return Boolean(changes);
    }
    rows(owner, filter) {
        const ids = [...new Set(filter?.callbackIds ?? [])];
        const groups = [...new Set(filter?.notificationIds ?? [])];
        if (filter && !ids.length && !groups.length)
            throw new InputError("Specify callbackIds or notificationIds.");
        const slots = (items) => items.map(() => "?").join(",");
        const where = filter
            ? `AND (callbackId IN (${slots(ids)}) OR notificationId IN (${slots(groups)}))`
            : "ORDER BY rowid DESC LIMIT 100";
        const rows = this.db
            .prepare(`SELECT ${fields} FROM callbacks WHERE owner=? ${where}`)
            .all(owner, ...ids, ...groups);
        if (ids.some((id) => !rows.some((r) => r.callbackId === id)) ||
            groups.some((id) => !rows.some((r) => r.notificationId === id)))
            throw new InputError("Unknown callback or notification.");
        for (const r of rows)
            if (r.status === "pending" && r.expiresAt <= Date.now())
                r.status = "expired";
        return rows;
    }
    status(owner, filter) {
        return { callbacks: this.rows(owner, filter).map(describe) };
    }
    cancel(owner, filter) {
        const ids = this.rows(owner, filter).map((r) => r.callbackId);
        this.db
            .prepare(`UPDATE callbacks SET status='cancelled' WHERE owner=? AND status='pending' AND expiresAt>? AND callbackId IN (${ids.map(() => "?")})`)
            .run(owner, Date.now(), ...ids);
        this.changed();
        return this.status(owner, filter);
    }
    async wait(owner, input, seconds, signal) {
        const deadline = Date.now() + seconds * 1000;
        for (;;) {
            const rows = this.rows(owner, input);
            const need = input.mode === "all" ? rows.length : input.mode === "any" ? 1 : input.count;
            const capacity = (items) => new Set(items.map((r) => (r.mutuallyExclusive ? r.notificationId : r.callbackId))).size;
            if (!need || need > capacity(rows) || (input.mode !== "count" && input.count !== undefined))
                throw new InputError("Invalid count or impossible wait: exclusive siblings allow only one response.");
            const events = rows
                .filter((r) => r.status === "triggered")
                .sort((a, b) => a.triggeredAt - b.triggeredAt)
                .map(describe);
            const possible = rows.filter((r) => r.status === "triggered" || r.status === "pending");
            const status = events.length >= need
                ? "triggered"
                : capacity(possible) < need
                    ? rows.some((r) => r.status === "expired")
                        ? "expired"
                        : "cancelled"
                    : this.stopping || signal.aborted || Date.now() >= deadline
                        ? "timeout"
                        : undefined;
            if (status)
                return { status, events, callbacks: rows.map(describe) };
            const next = Math.min(deadline, ...rows.filter((r) => r.status === "pending").map((r) => r.expiresAt));
            await new Promise((resolve) => {
                const wake = () => {
                    clearTimeout(timer);
                    signal.removeEventListener("abort", wake);
                    this.listeners.delete(wake);
                    resolve();
                };
                const timer = setTimeout(wake, Math.min(2147483647, next - Date.now()));
                this.listeners.add(wake);
                signal.addEventListener("abort", wake, { once: true });
            });
        }
    }
}
