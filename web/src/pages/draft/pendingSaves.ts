/**
 * Saves that are on their way to the server, per article. A person can leave a draft while one
 * runs and come straight back: the page then waits for it before it loads the text, so the editor
 * never starts from the text the save is about to replace.
 */

const running = new Map<string, Promise<void>>();

/** A connection that hangs must not keep the page from loading. The revision check still guards. */
const MAX_WAIT_MS = 10_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Registers a save until it ends, whether it succeeds or fails. Returns the same promise. */
export function trackSave<T>(articleId: string, save: Promise<T>): Promise<T> {
  const settled = save.then(
    () => undefined,
    () => undefined,
  );
  running.set(articleId, settled);
  void settled.then(() => {
    if (running.get(articleId) === settled) running.delete(articleId);
  });
  return save;
}

/** Resolves when no save of the article is running any more, or after a limit. */
export async function savesSettled(articleId: string): Promise<void> {
  const deadline = Date.now() + MAX_WAIT_MS;
  let save = running.get(articleId);
  while (save && Date.now() < deadline) {
    await Promise.race([save, sleep(deadline - Date.now())]);
    // One tick: text typed during a save is saved by a second one right after it.
    await sleep(0);
    save = running.get(articleId);
  }
}
