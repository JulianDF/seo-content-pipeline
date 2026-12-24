import { setTimeout as sleep } from "node:timers/promises";
import ipaddr from "ipaddr.js";

/**
 * In-memory login throttle. Everything counts over a sliding WINDOW_MS.
 *
 * Limits that refuse are tied to the client, so nobody can lock another person's account:
 * - MAX_FAILURES attempts per username and client;
 * - MAX_FAILURES_PER_CLIENT attempts per client across all usernames;
 * - MAX_FAILURES_PER_NETWORK attempts per IPv6 /48, so changing the /64 does not help.
 * A client is one IPv4 address or one IPv6 /64.
 *
 * Guessing one username from many clients only slows that name down: after FREE_NAME_ATTEMPTS
 * each attempt waits a little, at most MAX_DELAY_MS, and is then checked as usual.
 *
 * An attempt is counted when it is reserved, before the password is verified, so parallel
 * guesses cannot all pass the check. A successful login gives its attempt back.
 * State is per process: a restart clears it and server instances do not share it.
 */
export const MAX_FAILURES = 5;
export const MAX_FAILURES_PER_CLIENT = 30;
export const MAX_FAILURES_PER_NETWORK = 100;
export const WINDOW_MS = 15 * 60 * 1000;
export const FREE_NAME_ATTEMPTS = 10;
export const FIRST_DELAY_MS = 250;
export const MAX_DELAY_MS = 2000;
/** Attempts that may wait out a delay at once. More than that skip it, never get refused. */
export const MAX_DELAYED = 200;
/** Counters kept per map. The oldest is dropped beyond this, so memory stays bounded. */
export const MAX_KEYS = 20_000;

export type Reservation =
  | {
      allowed: true;
      /** Earlier attempts of this client (or its IPv6 /48). A higher number is served later. */
      rank: number;
      delayMs: number;
      /** Waits out `delayMs`. */
      wait(): Promise<void>;
      /** Call after a correct password. */
      release(): void;
      /** Call when the password was not checked at all. */
      cancel(): void;
    }
  | { allowed: false; retryAfterSeconds: number };

/** The client an address belongs to, and for IPv6 the wider network around it. */
export function clientKeys(address: string): { client: string; network?: string } {
  if (!ipaddr.isValid(address)) return { client: address };
  // `process` turns an IPv4 address written as IPv6 (::ffff:1.2.3.4) back into IPv4.
  const ip = ipaddr.process(address);
  if (ip.kind() === "ipv4") return { client: ip.toString() };
  const parts = (ip as ipaddr.IPv6).parts.map((p) => p.toString(16));
  return {
    client: `${parts.slice(0, 4).join(":")}::/64`,
    network: `${parts.slice(0, 3).join(":")}::/48`,
  };
}

/** Timestamps per key over the sliding window, with a bounded number of keys. */
class Counter {
  private readonly map = new Map<string, number[]>();

  constructor(
    private readonly now: () => number,
    /** Timestamps kept per key. Counting beyond the limit has no use. */
    private readonly keep: number,
  ) {}

  recent(key: string): number[] {
    const cutoff = this.now() - WINDOW_MS;
    const list = (this.map.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length === 0) this.map.delete(key);
    else this.map.set(key, list);
    return list;
  }

  add(key: string, at: number): void {
    const list = this.recent(key);
    list.push(at);
    // Re-insert, so the first key of the map is the one used longest ago.
    this.map.delete(key);
    this.map.set(key, list.slice(-this.keep));
    if (this.map.size > MAX_KEYS) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }

  remove(key: string, at: number): void {
    const list = this.map.get(key);
    const i = list?.indexOf(at) ?? -1;
    if (!list || i < 0) return;
    list.splice(i, 1);
    if (list.length === 0) this.map.delete(key);
  }

  clear(key: string): void {
    this.map.delete(key);
  }

  get size(): number {
    return this.map.size;
  }
}

export class LoginThrottle {
  private readonly byPair: Counter;
  private readonly byClient: Counter;
  private readonly byNetwork: Counter;
  private readonly byName: Counter;
  private delayed = 0;

  constructor(private readonly now: () => number = Date.now) {
    this.byPair = new Counter(now, MAX_FAILURES);
    this.byClient = new Counter(now, MAX_FAILURES_PER_CLIENT);
    this.byNetwork = new Counter(now, MAX_FAILURES_PER_NETWORK);
    this.byName = new Counter(now, FREE_NAME_ATTEMPTS + 10);
  }

  /** Largest number of keys held in one counter (tests). */
  get size(): number {
    return Math.max(this.byPair.size, this.byClient.size, this.byNetwork.size, this.byName.size);
  }

  /**
   * Counts one attempt, or refuses it. `address` is the client's IP address, or another string
   * that names the client. Whether the username exists plays no part in any of this.
   */
  reserve(username: string, address: string): Reservation {
    const name = username.toLowerCase();
    const { client, network } = clientKeys(address);
    const pairKey = `${name}|${client}`;
    const limits: [number[], number][] = [
      [this.byPair.recent(pairKey), MAX_FAILURES],
      [this.byClient.recent(client), MAX_FAILURES_PER_CLIENT],
    ];
    if (network) limits.push([this.byNetwork.recent(network), MAX_FAILURES_PER_NETWORK]);
    const at = this.now();
    for (const [list, max] of limits) {
      if (list.length >= max) {
        const oldest = list[0] ?? at;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + WINDOW_MS - at) / 1000));
        return { allowed: false, retryAfterSeconds };
      }
    }

    // The wider network counts here, so a fresh /64 of a busy /48 does not jump the queue.
    const rank = Math.max(...limits.slice(1).map(([list]) => list.length));
    const over = this.byName.recent(name).length - FREE_NAME_ATTEMPTS;
    const delayMs = over < 0 ? 0 : Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** over);
    this.byPair.add(pairKey, at);
    this.byClient.add(client, at);
    if (network) this.byNetwork.add(network, at);
    this.byName.add(name, at);

    const cancel = () => {
      this.byPair.remove(pairKey, at);
      this.byClient.remove(client, at);
      if (network) this.byNetwork.remove(network, at);
      this.byName.remove(name, at);
    };
    return {
      allowed: true,
      rank,
      delayMs,
      wait: () => this.delay(delayMs),
      release: () => {
        cancel();
        // A correct password also clears this client's earlier failures for the name.
        this.byPair.clear(pairKey);
      },
      cancel,
    };
  }

  private async delay(ms: number): Promise<void> {
    if (ms === 0 || this.delayed >= MAX_DELAYED) return;
    this.delayed += 1;
    try {
      await sleep(ms);
    } finally {
      this.delayed -= 1;
    }
  }
}
