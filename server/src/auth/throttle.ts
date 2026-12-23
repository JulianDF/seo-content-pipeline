/**
 * In-memory login throttle with two limits, both over a sliding WINDOW_MS:
 * - MAX_FAILURES attempts per username+IP pair;
 * - MAX_FAILURES_PER_IP attempts per IP across all usernames.
 * An attempt is counted when it is reserved, before the password is verified, so parallel
 * guesses cannot all pass the check. A successful login releases its reservation.
 * State is per process: it resets on restart and is not shared between server instances.
 */
export const MAX_FAILURES = 5;
export const MAX_FAILURES_PER_IP = 30;
export const WINDOW_MS = 15 * 60 * 1000;

export type Reservation =
  { allowed: true; release(): void } | { allowed: false; retryAfterSeconds: number };

export class LoginThrottle {
  private readonly byPair = new Map<string, number[]>();
  private readonly byIp = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  private recent(map: Map<string, number[]>, key: string): number[] {
    const cutoff = this.now() - WINDOW_MS;
    const list = (map.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length === 0) map.delete(key);
    else map.set(key, list);
    return list;
  }

  private wait(list: number[]): number {
    const oldest = list[0] ?? this.now();
    return Math.max(1, Math.ceil((oldest + WINDOW_MS - this.now()) / 1000));
  }

  /** Counts one attempt, or refuses it. Call `release()` after a successful login. */
  reserve(username: string, ip: string): Reservation {
    const pairKey = `${username.toLowerCase()}|${ip}`;
    const pair = this.recent(this.byPair, pairKey);
    const perIp = this.recent(this.byIp, ip);
    if (pair.length >= MAX_FAILURES) {
      return { allowed: false, retryAfterSeconds: this.wait(pair) };
    }
    if (perIp.length >= MAX_FAILURES_PER_IP) {
      return { allowed: false, retryAfterSeconds: this.wait(perIp) };
    }
    const at = this.now();
    pair.push(at);
    perIp.push(at);
    this.byPair.set(pairKey, pair);
    this.byIp.set(ip, perIp);
    if (this.byPair.size > 10_000 || this.byIp.size > 10_000) {
      for (const k of [...this.byPair.keys()]) this.recent(this.byPair, k);
      for (const k of [...this.byIp.keys()]) this.recent(this.byIp, k);
    }
    return {
      allowed: true,
      release: () => {
        // A correct password clears the pair's earlier failures and gives back this IP slot.
        this.byPair.delete(pairKey);
        const list = this.byIp.get(ip);
        if (!list) return;
        const i = list.indexOf(at);
        if (i >= 0) list.splice(i, 1);
        if (list.length === 0) this.byIp.delete(ip);
      },
    };
  }
}
