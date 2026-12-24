/**
 * Runs the slow password hashing a few at a time, so sign-in attempts cannot take all of the
 * CPU. Work with a lower `rank` goes first. When the queue is full the waiting entry with the
 * highest rank is refused. The rank says how often that client tried before, never which
 * account it tried, so a flood of guesses is refused before a person who has not failed.
 */
export const HASH_CONCURRENCY = 2;
export const HASH_QUEUE_LIMIT = 50;
/** Rank of work started by a signed-in user. It goes before every sign-in attempt. */
export const SIGNED_IN_RANK = -1;

/** The queue is full. The error handler answers 503. */
export class HashQueueFullError extends Error {
  constructor() {
    super("Too many password checks are waiting.");
    this.name = "HashQueueFullError";
  }
}

type Waiting = { rank: number; start: () => void; refuse: () => void };

export class HashQueue {
  private running = 0;
  private readonly waiting: Waiting[] = [];

  constructor(
    private readonly concurrency = HASH_CONCURRENCY,
    private readonly limit = HASH_QUEUE_LIMIT,
  ) {}

  async run<T>(rank: number, work: () => Promise<T>): Promise<T> {
    if (this.running < this.concurrency) this.running += 1;
    else await this.enqueue(rank);
    try {
      return await work();
    } finally {
      // The slot passes straight to the next entry, so `running` changes only without one.
      const next = this.waiting.shift();
      if (next) next.start();
      else this.running -= 1;
    }
  }

  private enqueue(rank: number): Promise<void> {
    return new Promise((resolve, reject) => {
      // Sorted by rank, then by arrival.
      const after = this.waiting.findIndex((w) => w.rank > rank);
      const entry = { rank, start: resolve, refuse: () => reject(new HashQueueFullError()) };
      this.waiting.splice(after < 0 ? this.waiting.length : after, 0, entry);
      if (this.waiting.length > this.limit) this.waiting.pop()?.refuse();
    });
  }
}
