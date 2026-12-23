/**
 * The instruction added to a structured call that may search. Providers do not combine hosted
 * search with a strict JSON format, so the JSON is asked for in words. It says plainly that
 * searching comes first: an earlier wording ("reply with one JSON object and nothing else") read
 * as "answer at once", and models skipped the search tool.
 */
export function searchJsonNote(schema: unknown, maxSearches: number): string {
  return `You have a web search tool in this call (up to ${maxSearches} search${maxSearches === 1 ? "" : "es"}). Use it first, as the task asks. When you have finished searching, give your final answer as one JSON object, with no code fence and no text before or after it. It must match this JSON schema:\n${JSON.stringify(schema)}`;
}
