import { z } from "zod";

export const USER_ROLES = ["admin", "editor"] as const;
export const userRoleSchema = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof userRoleSchema>;
