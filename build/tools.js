import { z } from "zod";
import { InputError } from "./callbacks.js";
import { callbackOptions, choice, selection, timeoutSeconds, waitInput } from "./schemas/callback.schema.js";
const result = (data) => ({
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
});
async function safe(run) {
    try {
        return await run();
    }
    catch (error) {
        return {
            ...result({
                success: false,
                error: error instanceof InputError ? error.message : "Callback operation failed.",
            }),
            isError: true,
        };
    }
}
export function register(server, store, owner, config, schema, send) {
    async function publish(input, signal, wait) {
        const actions = input.actions?.filter((a) => a.action === "callback");
        if (!actions?.length)
            return send(input);
        const { expiresInSeconds: ttl = config.ttl, exclusive = true } = input.callbackOptions ?? {};
        if (ttl > config.maxTtl)
            throw new InputError(`Maximum lifetime is ${config.maxTtl} seconds.`);
        if (input.url?.trim())
            throw new InputError("Callbacks require a configured server.");
        const { tokens, receipt } = store.create(owner, actions, ttl, exclusive);
        const filter = { notificationIds: [receipt.notificationId] };
        let sent;
        try {
            sent = await send(input, tokens.map((token) => `${config.origin}/v1/callbacks/${token}`));
        }
        finally {
            if (!sent || sent.isError)
                store.cancel(owner, filter);
        }
        if (sent.isError)
            return sent;
        const response = wait === undefined ? {} : await store.wait(owner, { ...filter, mode: "any" }, wait, signal);
        return result({ ...sent.structuredContent, ...receipt, ...response });
    }
    server.registerTool("ntfy_me", {
        description: "Send ntfy notification with optional view or callback buttons. Wait using returned IDs.",
        inputSchema: schema,
    }, (args, extra) => safe(() => publish(args, extra.signal)));
    const { actions: _, callbackOptions: __, ...common } = schema.shape;
    const ask = z.strictObject({
        ...common,
        choices: z.array(choice).min(1).max(3),
        expiresInSeconds: callbackOptions.shape.expiresInSeconds,
        delivery: callbackOptions.shape.delivery,
        timeoutSeconds,
    });
    server.registerTool("ntfy_me_ask", {
        description: "Send one exclusive question and wait. On timeout resume with ntfy_me_wait, do not resend.",
        inputSchema: ask,
    }, ({ choices, expiresInSeconds, delivery, timeoutSeconds, ...input }, extra) => safe(() => publish({
        ...input,
        actions: choices.map((c) => ({ ...c, action: "callback" })),
        callbackOptions: { expiresInSeconds, delivery },
    }, extra.signal, timeoutSeconds ?? config.timeout)));
    server.registerTool("ntfy_me_wait", {
        description: "Wait by callbackIds or notificationIds. any (default), all or count of distinct buttons. Includes previous taps; results are not consumed.",
        inputSchema: waitInput,
    }, (args, extra) => safe(async () => result(await store.wait(owner, args, args.timeoutSeconds ?? config.timeout, extra.signal))));
    server.registerTool("ntfy_me_callback_status", { description: "Inspect callbackIds or notificationIds without waiting.", inputSchema: selection }, (args) => safe(() => result(store.status(owner, args))));
    server.registerTool("ntfy_me_callback_cancel", { description: "Revoke pending callbackIds or notificationIds.", inputSchema: selection }, (args) => safe(() => result(store.cancel(owner, args))));
    server.registerTool("ntfy_me_callback_list", { description: "List the latest 100 callbacks for this API key.", inputSchema: z.strictObject({}) }, () => safe(() => result(store.status(owner))));
}
