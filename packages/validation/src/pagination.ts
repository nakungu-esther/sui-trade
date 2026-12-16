import { z } from "zod";

export const cursorPaginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(512).optional(),
});

export type CursorPaginationQuery = z.infer<typeof cursorPaginationQuery>;
