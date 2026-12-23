import type { z } from "zod";

export type InvalidIssue = { path: string; message: string };

type AnyResult = { success: boolean; error?: z.ZodError | undefined };

const MAX_ISSUES = 20;
const MAX_MESSAGE = 200;

function pathText(path: readonly PropertyKey[]): string {
  return path.map((p) => String(p)).join(".");
}

/**
 * Field paths and fixed messages from a zod error. Never the submitted values: zod's own
 * messages name types and allowed options only, and unknown keys are reported by name with a
 * fixed text.
 */
export function issuesOf(error: z.ZodError): InvalidIssue[] {
  const out: InvalidIssue[] = [];
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        out.push({ path: pathText([...issue.path, key]), message: "Unknown field." });
      }
    } else {
      out.push({ path: pathText(issue.path), message: issue.message.slice(0, MAX_MESSAGE) });
    }
    if (out.length >= MAX_ISSUES) break;
  }
  return out.slice(0, MAX_ISSUES);
}

/** The 400 body for failed zod parses: `{ error: "invalid_request", issues: [{ path, message }] }`. */
export function invalidRequest(...results: AnyResult[]): {
  error: "invalid_request";
  issues: InvalidIssue[];
} {
  const issues: InvalidIssue[] = [];
  for (const r of results) {
    if (!r.success && r.error) issues.push(...issuesOf(r.error));
  }
  return { error: "invalid_request", issues: issues.slice(0, MAX_ISSUES) };
}
