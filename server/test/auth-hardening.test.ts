import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureAdminUser } from "../src/auth/bootstrap.js";
import { HashQueue, HashQueueFullError } from "../src/auth/hash-queue.js";
import { hashPassword } from "../src/auth/password.js";
import {
  createSession,
  hashToken,
  resolveSession,
  SESSION_MAX_AGE_MS,
  SESSION_TTL_MS,
} from "../src/auth/sessions.js";
import {
  clientKeys,
  FREE_NAME_ATTEMPTS,
  LoginThrottle,
  MAX_DELAY_MS,
  MAX_FAILURES,
  MAX_FAILURES_PER_NETWORK,
  MAX_KEYS,
  WINDOW_MS,
} from "../src/auth/throttle.js";
import { parseConfig } from "../src/config.js";
import { createDb } from "../src/db/client.js";
import { ensureDefaultSite } from "../src/db/ensure-site.js";
import { databaseReady, runMigrations, waitForDatabase } from "../src/db/migrate.js";
import { events, sessions, users } from "../src/db/schema.js";
import { buildApp } from "../src/http/app.js";
import {
  ADMIN_PASSWORD,
  login,
  loginCookie,
  setupApp,
  type TestDb,
  testConfig,
} from "./auth-helpers.js";
import { createTestDb } from "./db.js";
import { until } from "./jobs-helpers.js";

const PASSWORD = "editor-password-1";
const DAY = 24 * 60 * 60 * 1000;

let t: TestDb;
let app: FastifyInstance;
let admin: string;
beforeAll(async () => {
  t = await createTestDb();
  ({ app } = await setupApp(t));
  admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
});
afterAll(async () => {
  await app.close();
  await t.cleanup();
});

const send = (cookie: string, method: "POST" | "DELETE" | "PUT", url: string, payload = {}) =>
  app.inject({ method, url, headers: { cookie }, payload });

async function addUser(username: string, role: "admin" | "editor") {
  const res = await send(admin, "POST", "/api/users", { username, password: PASSWORD, role });
  return (res.json() as { user: { id: string } }).user.id;
}

const eventsOf = (type: string) => t.db.select().from(events).where(eq(events.type, type));

describe("login throttle", () => {
  it("treats an IPv6 /64 as one client and an IPv4 address in IPv6 form as IPv4", () => {
    expect(clientKeys("2001:db8:1:2:aaaa::1")).toEqual(clientKeys("2001:db8:1:2::ffff"));
    expect(clientKeys("2001:db8:1:2::1").client).not.toBe(clientKeys("2001:db8:1:3::1").client);
    expect(clientKeys("::ffff:192.0.2.7")).toEqual({ client: "192.0.2.7" });
  });

  it("limits guesses from one /64 and from rotating /64s of one /48", () => {
    const one = new LoginThrottle(() => 1000);
    const same = Array.from({ length: 50 }, (_, i) =>
      one.reserve("admin", `2001:db8:1:2::${(i + 1).toString(16)}`),
    );
    expect(same.filter((r) => r.allowed)).toHaveLength(MAX_FAILURES);

    const many = new LoginThrottle(() => 1000);
    const rotating = Array.from({ length: 1000 }, (_, i) =>
      many.reserve("admin", `2001:db8:1:${i.toString(16)}::1`),
    );
    expect(rotating.filter((r) => r.allowed)).toHaveLength(MAX_FAILURES_PER_NETWORK);
    expect(many.reserve("admin", "2001:db8:2:1::1").allowed).toBe(true);
  });

  it("slows a name tried from many clients, up to a cap, and never refuses it", () => {
    let now = 1000;
    const throttle = new LoginThrottle(() => now);
    const delays = Array.from({ length: 500 }, (_, i) => {
      const r = throttle.reserve("Admin", `10.0.${i >> 8}.${i & 255}`);
      if (!r.allowed) throw new Error("refused");
      return r.delayMs;
    });
    expect(delays.slice(0, FREE_NAME_ATTEMPTS).every((d) => d === 0)).toBe(true);
    expect(delays[FREE_NAME_ATTEMPTS]).toBeGreaterThan(0);
    expect(Math.max(...delays)).toBe(MAX_DELAY_MS);
    // Other names are not slowed, and the window ends.
    expect(throttle.reserve("someone", "10.9.0.1")).toMatchObject({ allowed: true, delayMs: 0 });
    now += WINDOW_MS + 1;
    expect(throttle.reserve("admin", "10.9.0.2")).toMatchObject({ allowed: true, delayMs: 0 });
  });

  it("keeps a bounded number of counters", () => {
    const throttle = new LoginThrottle(() => 1000);
    for (let i = 0; i < MAX_KEYS + 500; i++) {
      throttle.reserve(`name${i}`, `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`);
    }
    expect(throttle.size).toBe(MAX_KEYS);
  });

  it("answers known and unknown names alike when both are under attack, and lets the owner in", async () => {
    const fresh = await buildApp({ config: testConfig(t), db: t.db });
    const answers: Record<string, string[]> = { admin: [], ghost: [] };
    for (const name of ["admin", "ghost"]) {
      for (let i = 0; i < FREE_NAME_ATTEMPTS + 2; i++) {
        const r = await login(fresh, name, "wrong-password-xx", `10.20.${name.length}.${i}`);
        answers[name]?.push(`${r.statusCode} ${r.body}`);
      }
    }
    expect(answers.admin).toEqual(answers.ghost);
    expect(new Set(answers.admin)).toEqual(new Set(['401 {"error":"invalid_credentials"}']));
    expect((await login(fresh, "admin", ADMIN_PASSWORD, "10.21.0.1")).statusCode).toBe(200);
    await fresh.close();
  });
});

describe("hash queue", () => {
  it("runs a few at a time, serves clean clients first and refuses the busiest when full", async () => {
    const queue = new HashQueue(2, 3);
    let running = 0;
    let most = 0;
    const order: string[] = [];
    const gates: (() => void)[] = [];
    const job = (name: string, rank: number) =>
      queue.run(rank, async () => {
        running += 1;
        most = Math.max(most, running);
        await new Promise<void>((r) => gates.push(r));
        order.push(name);
        running -= 1;
      });
    const first = [job("a", 0), job("b", 0)];
    const waiting = [job("bot1", 4), job("bot2", 9)];
    const refused = expect(waiting[1]).rejects.toBeInstanceOf(HashQueueFullError);
    waiting.push(job("clean1", 0), job("clean2", 0));
    await refused;
    while (order.length < 5) {
      gates.shift()?.();
      await new Promise((r) => setImmediate(r));
    }
    await Promise.all([...first, waiting[0], waiting[2], waiting[3]]);
    expect(most).toBe(2);
    expect(order).toEqual(["a", "b", "clean1", "clean2", "bot1"]);
  });

  it("frees its slot when the work fails", async () => {
    const queue = new HashQueue(1, 1);
    await expect(queue.run(0, () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    await expect(queue.run(0, async () => "ok")).resolves.toBe("ok");
  });
});

describe("https needs a proxy setting", () => {
  const env = {
    DATABASE_URL: "postgres://x",
    APP_SECRET: "x".repeat(32),
    ADMIN_PASSWORD,
  };
  it.each(["https://seo.example.com", "HTTPS://seo.example.com"])("refuses %s alone", (url) => {
    expect(() => parseConfig({ ...env, APP_BASE_URL: url })).toThrow(/TRUST_PROXY/);
    expect(() => parseConfig({ ...env, APP_BASE_URL: url, TRUST_PROXY: " " })).toThrow(/none/);
    const ok = parseConfig({ ...env, APP_BASE_URL: url, TRUST_PROXY: "1" });
    expect(ok.trustProxy).toBe(1);
    expect(ok.baseUrl).toBe("https://seo.example.com");
    expect(parseConfig({ ...env, APP_BASE_URL: url, TRUST_PROXY: "none" }).trustProxy).toBe(false);
  });

  it("accepts http without it, and no other scheme", () => {
    expect(parseConfig({ ...env, APP_BASE_URL: "http://localhost:4000" }).trustProxy).toBe(false);
    expect(() => parseConfig({ ...env, APP_BASE_URL: "ftp://example.com" })).toThrow(
      /APP_BASE_URL/,
    );
  });
});

describe("sessions", () => {
  it("gives no session when the password changed while it was being checked", async () => {
    const id = await addUser("race", "editor");
    const [before] = await t.db.select().from(users).where(eq(users.id, id));
    if (!before) throw new Error("no user");
    const newHash = await hashPassword("a-new-password-1");
    let commit: () => void = () => {};
    const held = new Promise<void>((r) => {
      commit = r;
    });
    let updated: () => void = () => {};
    const inFlight = new Promise<void>((r) => {
      updated = r;
    });
    const change = t.db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash: newHash }).where(eq(users.id, id));
      updated();
      await held;
    });
    await inFlight;
    const session = createSession(t.db, before);
    // It waits for the change instead of slipping in before it.
    expect(
      await Promise.race([session, new Promise((r) => setTimeout(() => r("waits"), 200))]),
    ).toBe("waits");
    commit();
    await change;
    expect(await session).toBeNull();
    expect(await t.db.select().from(sessions).where(eq(sessions.userId, id))).toHaveLength(0);

    await t.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, id));
    expect(await createSession(t.db, { id, passwordHash: newHash })).toBeNull();
  });

  it("ends 30 days after sign-in, however much it is used", async () => {
    const id = await addUser("longlived", "editor");
    const [user] = await t.db.select().from(users).where(eq(users.id, id));
    if (!user) throw new Error("no user");
    const start = Date.now();
    const made = await createSession(t.db, user, new Date(start));
    if (!made) throw new Error("no session");
    expect(made.expiresAt.getTime()).toBe(start + SESSION_TTL_MS);
    for (const day of [10, 20, 29]) {
      const r = await resolveSession(t.db, made.token, new Date(start + day * DAY));
      expect(r?.renewedUntil?.getTime()).toBe(
        Math.min(start + day * DAY + SESSION_TTL_MS, start + SESSION_MAX_AGE_MS),
      );
    }
    // Also when a row from before this limit has a later expiry.
    await t.db
      .update(sessions)
      .set({ expiresAt: new Date(start + 60 * DAY) })
      .where(eq(sessions.id, hashToken(made.token)));
    expect(await resolveSession(t.db, made.token, new Date(start + SESSION_MAX_AGE_MS))).toBeNull();
  });

  it("signs the environment admin out on all devices, and nobody else", async () => {
    await addUser("bystander", "editor");
    const other = await loginCookie(app, "bystander", PASSWORD);
    const one = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const two = await loginCookie(app, "admin", ADMIN_PASSWORD);
    const res = await send(one, "POST", "/api/auth/logout-everywhere");
    expect(res.statusCode).toBe(204);
    expect(String(res.headers["set-cookie"])).toMatch(/scp_session=;/);
    const me = async (cookie: string) =>
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode;
    expect([await me(one), await me(two), await me(admin), await me(other)]).toEqual([
      401, 401, 401, 200,
    ]);
    expect(await eventsOf("auth.logout_everywhere")).toHaveLength(1);
    expect((await send("", "POST", "/api/auth/logout-everywhere")).statusCode).toBe(401);
    admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
  });
});

describe("changing your own password", () => {
  it("limits wrong current passwords per session, from any address, and records them", async () => {
    const id = await addUser("selfie", "editor");
    const cookie = await loginCookie(app, "selfie", PASSWORD);
    const attempt = (c: string, currentPassword: string, ip: string) =>
      app.inject({
        method: "POST",
        url: `/api/users/${id}/password`,
        headers: { cookie: c },
        payload: { password: "another-password-1", currentPassword },
        remoteAddress: ip,
      });
    for (let i = 0; i < MAX_FAILURES; i++) {
      expect((await attempt(cookie, "wrong-secret-guess", `10.30.0.${i}`)).statusCode).toBe(403);
    }
    const blocked = await attempt(cookie, PASSWORD, "10.30.0.99");
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    const failed = await eventsOf("user.password_change_failed");
    expect(failed).toHaveLength(MAX_FAILURES);
    expect(JSON.stringify(failed)).not.toContain("wrong-secret-guess");
    // The owner is not locked out: a new session may change it.
    const again = await loginCookie(app, "selfie", PASSWORD);
    expect((await attempt(again, PASSWORD, "10.30.0.1")).statusCode).toBe(204);
  });
});

describe("audit log of settings", () => {
  it("records what was changed and by whom, without values", async () => {
    const key = "sk-test-secret-value-1234";
    const put = await send(admin, "PUT", "/api/settings/providers/anthropic?skip_test=true", {
      key,
    });
    expect(put.statusCode).toBe(200);
    await send(admin, "DELETE", "/api/settings/providers/anthropic");
    await send(admin, "PUT", "/api/settings/models/writing", {
      provider: "openai",
      model: "some-model-name",
      enabled: true,
    });
    await send(admin, "DELETE", "/api/settings/models/writing");
    await send(admin, "PUT", "/api/settings/usage_limit", { value: { monthly_usd: 987 } });
    // Refused changes are not recorded.
    await send(admin, "PUT", "/api/settings/usage_limit", { value: { monthly_usd: "x" } });
    const rows = (await t.db.select().from(events)).filter((e) => e.type.startsWith("settings."));
    expect(rows.map((e) => [e.type, e.data])).toEqual([
      ["settings.provider_key_saved", { provider: "anthropic", tested: false }],
      ["settings.provider_key_removed", { provider: "anthropic" }],
      ["settings.model_role_saved", { role: "writing" }],
      ["settings.model_role_reset", { role: "writing" }],
      ["settings.setting_saved", { key: "usage_limit" }],
    ]);
    expect(rows.every((e) => e.actorUserId !== null)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/sk-test|1234|some-model-name|987/);
  });
});

describe("the admin account of the environment", () => {
  it("stays disabled after a restart, until its password changes or no admin is left", async () => {
    const id = await addUser("backup-admin", "admin");
    const [row] = await t.db.select().from(users).where(eq(users.username, "admin"));
    const adminId = row?.id ?? "";
    const disabled = async () =>
      (await t.db.select().from(users).where(eq(users.id, adminId)))[0]?.disabledAt !== null;
    const disable = () =>
      t.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, adminId));
    const enabledEvents = async () => (await eventsOf("user.enabled")).length;

    await disable();
    expect(await ensureAdminUser(t.db, testConfig(t))).toMatchObject({
      reEnabled: false,
      stillDisabled: true,
    });
    expect(await disabled()).toBe(true);
    expect(await enabledEvents()).toBe(0);

    const changed = testConfig(t, { ADMIN_PASSWORD: "changed-in-the-environment" });
    expect(await ensureAdminUser(t.db, changed)).toMatchObject({
      passwordUpdated: true,
      reEnabled: true,
    });
    expect(await disabled()).toBe(false);
    expect(await enabledEvents()).toBe(1);

    await disable();
    await t.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, id));
    expect(await ensureAdminUser(t.db, changed)).toMatchObject({ reEnabled: true });
    expect(await disabled()).toBe(false);
    const recorded = await eventsOf("user.enabled");
    expect(recorded).toHaveLength(2);
    expect(recorded[0]?.data).toEqual({ username: "admin", source: "environment" });

    await t.db.update(users).set({ disabledAt: null }).where(eq(users.id, id));
    await ensureAdminUser(t.db, testConfig(t));
    admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
  });

  it("keeps one enabled admin when two admins delete each other at once", async () => {
    const [a, b] = [await addUser("twin-a", "admin"), await addUser("twin-b", "admin")];
    const cookieA = await loginCookie(app, "twin-a", PASSWORD);
    const cookieB = await loginCookie(app, "twin-b", PASSWORD);
    await t.db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(sql`${users.role} = 'admin' and ${users.id} not in (${a}, ${b})`);
    // Hold the admin lock, so both requests pass their guards and then queue behind it.
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let locked: () => void = () => {};
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    const holder = t.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('users.admins', 0))`);
      locked();
      await held;
    });
    await isLocked;
    const pending = Promise.all([
      send(cookieA, "DELETE", `/api/users/${b}`),
      send(cookieB, "DELETE", `/api/users/${a}`),
    ]);
    await until(async () => {
      const r = await t.pool.query(
        "select count(*)::int as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database()) and not granted",
      );
      return (r.rows[0]?.n ?? 0) >= 2;
    }, 15000);
    release();
    await holder;
    const results = await pending;
    expect(results.map((r) => r.statusCode).sort()).toEqual([204, 409]);
    expect(results.find((r) => r.statusCode === 409)?.json()).toEqual({ error: "last_admin" });
    await t.db.update(users).set({ disabledAt: null }).where(eq(users.username, "admin"));
    admin = await loginCookie(app, "admin", ADMIN_PASSWORD);
  });
});

describe("database connection and start order", () => {
  it("survives dropped connections, idle and inside a transaction", async () => {
    const onError = vi.fn();
    const { db, pool } = createDb(t.url, onError);
    const drop = (pid: unknown) => t.pool.query("select pg_terminate_backend($1)", [pid]);
    const pidOf = async (q: Pick<typeof db, "execute">) =>
      (await q.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0]?.pid;

    await drop(await pidOf(db));
    await until(async () => onError.mock.calls.length >= 1);
    const failed = db.transaction(async (tx) => {
      const before = onError.mock.calls.length;
      await drop(await pidOf(tx));
      await until(async () => onError.mock.calls.length > before);
      await tx.execute(sql`select 1`);
    });
    await expect(failed).rejects.toThrow();
    expect((await db.execute(sql`select 1 as one`)).rows).toEqual([{ one: 1 }]);
    await pool.end();
  });

  it("makes the worker wait for the newest migration and the site", async () => {
    const own = await createTestDb();
    try {
      await own.pool.query(
        "drop schema public cascade; drop schema drizzle cascade; create schema public",
      );
      const onWaiting = vi.fn();
      let done = false;
      const waiting = waitForDatabase(own.db, { onWaiting, pollMs: 20 }).then(() => {
        done = true;
      });
      const pause = () => new Promise((r) => setTimeout(r, 120));
      await pause();
      expect(done).toBe(false);
      await runMigrations(own.db);
      await pause();
      expect(done).toBe(false);
      await ensureDefaultSite(own.db);
      await waiting;
      expect(onWaiting).toHaveBeenCalledTimes(1);

      // An upgrade: the database lacks the newest migration of this version.
      await own.pool.query(
        "delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations)",
      );
      expect(await databaseReady(own.db)).toBe(false);
      const stop = new AbortController();
      const stopped = waitForDatabase(own.db, { onWaiting, signal: stop.signal });
      stop.abort();
      await expect(stopped).rejects.toThrow();
    } finally {
      await own.cleanup();
    }
  });

  it("answers health with 503 when the database does not answer", async () => {
    const { db, pool } = createDb(t.url);
    const own = await buildApp({ config: testConfig(t), db });
    const ok = await own.inject({ method: "GET", url: "/api/health" });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    await pool.end();
    const down = await own.inject({ method: "GET", url: "/api/health" });
    expect(down.statusCode).toBe(503);
    expect(down.json()).toMatchObject({ ok: true, db: false });
    await own.close();
  });
});

describe("backup and restore scripts", () => {
  const scripts = resolve(import.meta.dirname, "../../scripts");

  it("keeps the unpacked backup private while it runs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scp-backup-test-"));
    try {
      const bin = join(dir, "bin");
      await mkdir(bin);
      // Stands in for docker: answers what the script asks and notes the modes it sees.
      await writeFile(
        join(bin, "docker"),
        `#!/bin/sh
case "$*" in
  *"ps --status"*) echo db1 ;;
  *project*Labels*|*Labels*project*) echo proj ;;
  "volume ls"*) echo proj_media ;;
  *Config.Image*) echo postgres ;;
  *pg_dump*) echo dump ;;
  *psql*) echo "1|abc" ;;
  "run --rm"*) work=$(echo "$*" | sed 's/.*-v \\([^ ]*\\):\\/out.*/\\1/'); ls -ld "$work" "$work/db.dump" > "${dir}/modes"; echo media > "$work/media.tar" ;;
  *) echo 0.0.0 ;;
esac
`,
      );
      await chmod(join(bin, "docker"), 0o755);
      await promisify(execFile)(
        "sh",
        ["-c", `umask 022; exec sh "${join(scripts, "backup.sh")}" "${join(dir, "out")}"`],
        { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
      );
      const modes = (await readFile(join(dir, "modes"), "utf8")).trim().split("\n");
      expect(modes.map((l) => l.slice(0, 10))).toEqual(["drwx------", "-rw-------"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("restores under the same umask and drops login sessions before the swap", async () => {
    const text = await readFile(join(scripts, "restore.sh"), "utf8");
    const at = (s: string) => {
      const i = text.indexOf(s);
      expect(i, s).toBeGreaterThan(0);
      return i;
    };
    expect(at("umask 077")).toBeLessThan(at('mkdir -p "$WORK"'));
    expect(at("truncate table sessions")).toBeLessThan(
      at('"alter database $TMP_DB rename to scp"'),
    );
  });
});
