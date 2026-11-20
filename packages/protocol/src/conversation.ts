import { z } from 'zod';

/** One entry of a run's conversation: a message, or a tool call with its output. */
export const ConversationItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('message'),
    role: z.enum(['user', 'agent']),
    text: z.string(),
    at: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('step'),
    tool: z.string(),
    title: z.string(),
    input: z.string(),
    output: z.string().nullable(),
    output_truncated: z.boolean(),
    is_error: z.boolean(),
    at: z.string().nullable(),
  }),
]);
export type ConversationItem = z.infer<typeof ConversationItemSchema>;

export const ConversationSchema = z.object({
  /** The launch brief: the run's brief file when it still exists, else the launch prompt. */
  brief: z.string().nullable(),
  items: z.array(ConversationItemSchema),
  /** The agent finished its turn: the last item is agent text, not a step. */
  complete: z.boolean(),
});
export type Conversation = z.infer<typeof ConversationSchema>;

/** GET /v1/runs/{id}/conversation. `reason` explains a null conversation in plain words. */
export const ConversationResponseSchema = z.object({
  conversation: ConversationSchema.nullable(),
  reason: z.string().nullable(),
});
export type ConversationResponse = z.infer<typeof ConversationResponseSchema>;
