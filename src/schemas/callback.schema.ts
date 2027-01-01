import { z } from "zod";

export const choice = z.strictObject({
    label: z.string().trim().min(1).max(80),
    value: z.string().trim().min(1).max(256),
    clear: z.boolean().optional(),
});
export const callbackAction = choice.extend({ action: z.literal("callback") });
export const callbackOptions = z.strictObject({
    expiresInSeconds: z.int().positive().optional(),
    exclusive: z.boolean().optional().describe("Default true: first tap cancels sibling callbacks."),
    delivery: z
        .enum(["http", "confirm"])
        .optional()
        .describe("Native POST (default) or open a browser confirmation form."),
});
const ids = z.array(z.uuid()).min(1).max(100).optional();
export const selection = z.strictObject({ callbackIds: ids, notificationIds: ids });
export const timeoutSeconds = z.int().min(0).max(300).optional();
export const waitInput = selection.extend({
    mode: z.enum(["any", "all", "count"]).default("any"),
    count: z.int().positive().optional(),
    timeoutSeconds,
});
export type Choice = z.infer<typeof choice>;
export type Selection = z.infer<typeof selection>;
export type Wait = z.infer<typeof waitInput>;
