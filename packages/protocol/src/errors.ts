import { z } from 'zod';

/** A non-fatal note attached to a successful response (for example an untrusted cwd). */
export const WarningSchema = z.object({
  code: z.string(),
  message: z.string(),
});
export type Warning = z.infer<typeof WarningSchema>;

/** Every non-2xx body: `{ error: { code, message } }`. */
export const ErrorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
