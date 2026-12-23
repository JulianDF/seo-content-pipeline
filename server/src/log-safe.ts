/** Cuts the part of a database error message that holds query parameters. */
function messageWithoutParams(message: string): string {
  const cut = message.search(/\r?\nparams:/i);
  return (cut >= 0 ? message.slice(0, cut) : message).slice(0, 500);
}

function stackFrames(err: Error): string {
  return (err.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line))
    .join("\n");
}

/**
 * Builds what is logged for an unexpected error: name, code, message and stack frames. Never
 * the `params`, `query` or other properties of the error, because a database error carries
 * the bound parameters (which can be passwords or tokens), and never the original `message`
 * of an error that embeds them.
 */
export function describeUnknownError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { name: typeof err };
  const code = (err as { code?: unknown }).code;
  const out: Record<string, unknown> = {
    name: err.name,
    ...(typeof code === "string" ? { code } : {}),
    message: messageWithoutParams(err.message),
    stack: stackFrames(err),
  };
  if (err.cause instanceof Error) {
    const causeCode = (err.cause as { code?: unknown }).code;
    out.cause = {
      name: err.cause.name,
      ...(typeof causeCode === "string" ? { code: causeCode } : {}),
      message: messageWithoutParams(err.cause.message),
    };
  }
  return out;
}
