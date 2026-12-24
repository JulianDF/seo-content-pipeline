import { z } from "zod";
import { type UserRole, userRoleSchema } from "./roles.js";

export const authUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  role: userRoleSchema,
});
export type AuthUserDto = z.infer<typeof authUserSchema>;

/**
 * The job types an editor may cancel and retry: those that a route open to editors starts.
 * Every other type (scheduled, admin-only or unknown) needs an admin. Add a type here only when
 * its start route uses `requireUser`.
 */
export const EDITOR_JOB_TYPES: readonly string[] = [
  "article.write", // POST /api/ideas/:id/accept, /api/articles, /api/articles/:id/retry
  "article.rewrite", // POST /api/articles/:id/rewrite
  "wordpress.push", // POST /api/articles/:id/push
  "ideas.generate", // POST /api/ideas/generate
  "images.generate", // POST /api/images/generate
  "images.catalogue", // POST /api/images, /api/images/:id/recatalogue
];

export function canControlJob(role: UserRole | undefined, jobType: string): boolean {
  return role === "admin" || (role === "editor" && EDITOR_JOB_TYPES.includes(jobType));
}

/** Postgres text cannot hold NUL, so it is rejected at the edge. */
const noNul = (v: string) => !v.includes("\u0000");
const NO_NUL_MESSAGE = "must not contain NUL characters";

export const loginRequestSchema = z.object({
  username: z.string().min(1).max(200).refine(noNul, NO_NUL_MESSAGE),
  password: z.string().min(1).max(1000).refine(noNul, NO_NUL_MESSAGE),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const authResponseSchema = z.object({ user: authUserSchema });
export type AuthResponse = z.infer<typeof authResponseSchema>;

export const apiErrorSchema = z.object({ error: z.string() });
export type ApiError = z.infer<typeof apiErrorSchema>;

export const PASSWORD_MIN_LENGTH = 12;
const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .max(1000)
  .refine(noNul, NO_NUL_MESSAGE);

export const userListItemSchema = authUserSchema.extend({
  createdAt: z.string(),
  disabled: z.boolean(),
});
export type UserListItem = z.infer<typeof userListItemSchema>;
export const userListResponseSchema = z.object({ users: z.array(userListItemSchema) });
export type UserListResponse = z.infer<typeof userListResponseSchema>;

export const createUserRequestSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9._@-]+$/, "letters, digits and . _ @ - only")
    .refine(noNul, NO_NUL_MESSAGE),
  password: newPasswordSchema,
  role: userRoleSchema,
});
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;

export const changePasswordRequestSchema = z.object({
  password: newPasswordSchema,
  /** Required when users change their own password. */
  currentPassword: z.string().max(1000).refine(noNul, NO_NUL_MESSAGE).optional(),
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;
