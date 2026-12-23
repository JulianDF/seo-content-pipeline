/**
 * Query keys. Every key starts with the domain, then a scope, then parameters:
 *   [domain]                      everything in that domain (invalidate after a mutation)
 *   [domain, "list", filters]     a list with its filters object
 *   [domain, "detail", id]        one item
 *   [domain, <name>]              other reads, e.g. ["ideas", "summary"]
 * Add your domain here; never write a key array inline in a component.
 */
export const qk = {
  auth: {
    me: () => ["auth", "me"] as const,
  },
  brand: {
    current: () => ["brand"] as const,
  },
  nav: {
    counts: () => ["nav", "counts"] as const,
  },
  jobs: {
    all: () => ["jobs"] as const,
    detail: (id: string) => ["jobs", "detail", id] as const,
    list: (filters: Record<string, string | undefined>) => ["jobs", "list", filters] as const,
  },
  ideas: {
    all: () => ["ideas"] as const,
    summary: () => ["ideas", "summary"] as const,
    list: (filters: Record<string, unknown>) => ["ideas", "list", filters] as const,
    detail: (id: string) => ["ideas", "detail", id] as const,
    clusters: () => ["ideas", "clusters"] as const,
  },
  articles: {
    all: () => ["articles"] as const,
    list: (filters: Record<string, unknown>) => ["articles", "list", filters] as const,
    detail: (id: string) => ["articles", "detail", id] as const,
    /** What a refresh would start with; `path` is its refresh route. */
    refresh: (path: string) => ["articles", "refresh", path] as const,
    /** Whether a model can write now. */
    writerReady: () => ["articles", "writer-ready"] as const,
    /** An article's experiment tags (`attributes.experiment`), read by the Published page. */
    experimentTags: (id: string) => ["articles", "experiment-tags", id] as const,
  },
  playbook: {
    all: () => ["playbook"] as const,
    rules: () => ["playbook", "rules"] as const,
    versions: () => ["playbook", "versions"] as const,
    version: (number: number) => ["playbook", "version", number] as const,
    diff: (a: number, b: number) => ["playbook", "diff", a, b] as const,
    proposals: (status: string) => ["playbook", "proposals", status] as const,
    proposal: (id: string) => ["playbook", "proposal", id] as const,
    research: () => ["playbook", "research"] as const,
    learning: () => ["playbook", "learning"] as const,
    observations: () => ["playbook", "observations"] as const,
    schedules: () => ["playbook", "schedules"] as const,
  },
  images: {
    all: () => ["images"] as const,
    list: (filters: Record<string, unknown>) => ["images", "list", filters] as const,
    detail: (id: string) => ["images", "detail", id] as const,
    capabilities: () => ["images", "capabilities"] as const,
  },
  styleGuide: {
    all: () => ["style-guide"] as const,
    guide: () => ["style-guide", "guide"] as const,
    proposals: (status: string) => ["style-guide", "proposals", status] as const,
    references: () => ["style-guide", "references"] as const,
  },
  settings: {
    all: () => ["settings"] as const,
    /** One read of the Settings page: ["settings", name, ...params]. */
    item: (name: string, ...params: unknown[]) => ["settings", name, ...params] as const,
  },
  siteHealth: {
    check: () => ["wordpress", "site-check"] as const,
  },
  site: {
    profile: () => ["site", "profile"] as const,
  },
  performance: {
    all: () => ["performance"] as const,
    summary: () => ["performance", "summary"] as const,
    connection: () => ["performance", "connection"] as const,
    pages: (days: number) => ["performance", "pages", days] as const,
    detail: (id: string, days: number) => ["performance", "detail", id, days] as const,
    beforeAfter: (id: string, date: string, window: number) =>
      ["performance", "before-after", id, date, window] as const,
  },
  experiments: {
    all: () => ["experiments"] as const,
    list: () => ["experiments", "list"] as const,
    results: (id: string) => ["experiments", "results", id] as const,
  },
  notifications: {
    all: () => ["notifications"] as const,
    unread: () => ["notifications", "unread"] as const,
    list: () => ["notifications", "list"] as const,
  },
  /** Reads of the draft editor. Keys start with the domain they belong to. */
  draft: {
    versions: (id: string) => ["articles", "versions", id] as const,
    version: (id: string, n: number) => ["articles", "version", id, n] as const,
    wordpress: () => ["wordpress", "connection", "draft"] as const,
    imageCapabilities: () => ["images", "capabilities", "draft"] as const,
    imageSuggest: (text: string, q: string) => ["images", "suggest", text, q] as const,
    imageJob: (jobId: string) => ["images", "generate", jobId] as const,
  },
} as const;
