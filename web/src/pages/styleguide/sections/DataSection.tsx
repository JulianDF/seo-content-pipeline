import { Coffee, Download, Inbox, Sprout } from "lucide-react";
import { useId, useState } from "react";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { CopyField } from "../../../ui/CopyField.js";
import { DiffText } from "../../../ui/DiffText.js";
import { EmptyState } from "../../../ui/EmptyState.js";
import { FileDrop, type FileDropResult } from "../../../ui/FileDrop.js";
import { KeyValue } from "../../../ui/KeyValue.js";
import { List, ListItem } from "../../../ui/List.js";
import { Pagination } from "../../../ui/Pagination.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { Table, type TableSort } from "../../../ui/Table.js";
import { Tag } from "../../../ui/Tag.js";
import type { Tone } from "../../../ui/tone.js";
import s from "./DataSection.module.css";

type Article = {
  id: string;
  title: string;
  status: "Draft" | "In review" | "Published";
  words: number;
  updated: string;
};

const ARTICLES: Article[] = [
  {
    id: "a1",
    title: "How to start a balcony herb garden",
    status: "Published",
    words: 1840,
    updated: "2026-11-02",
  },
  {
    id: "a2",
    title: "Pour-over coffee at home: a first month",
    status: "In review",
    words: 2210,
    updated: "2026-11-18",
  },
  {
    id: "a3",
    title: "Composting in a small kitchen",
    status: "Draft",
    words: 960,
    updated: "2026-12-01",
  },
  {
    id: "a4",
    title: "Choosing a grinder for home espresso",
    status: "Published",
    words: 2760,
    updated: "2026-10-12",
  },
  {
    id: "a5",
    title: "Raised beds versus containers",
    status: "Draft",
    words: 1320,
    updated: "2026-12-09",
  },
  {
    id: "a6",
    title: "Cold brew without the bitterness",
    status: "In review",
    words: 1475,
    updated: "2026-11-27",
  },
];

const STATUS_TONE: Record<Article["status"], Tone> = {
  Draft: "neutral",
  "In review": "warning",
  Published: "success",
};

const TONES: Tone[] = ["neutral", "accent", "info", "success", "warning", "danger"];

const BEFORE = `Growing herbs on a balcony is easy. Pick a sunny spot and start with basil, mint and chives in medium pots.

Water them every morning and trim the tips often so the plants stay bushy.`;
const AFTER = `Growing herbs on a balcony is simple. Pick a spot with six hours of sun and start with basil, mint and chives in deep pots.

Water them in the morning and pinch the tips often so the plants stay bushy and productive.`;

function sortRows(rows: Article[], sort: TableSort | null): Article[] {
  if (!sort) return rows;
  const dir = sort.direction === "asc" ? 1 : -1;
  const key = sort.key as keyof Article;
  return [...rows].sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
    return String(av).localeCompare(String(bv)) * dir;
  });
}

function Specimen({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className={s.specimen}>
      <h3 className={s.subhead}>{title}</h3>
      {children}
    </div>
  );
}

export function DataSection() {
  const headingId = useId();
  const [tags, setTags] = useState(["gardening", "coffee", "kitchen"]);
  const [banners, setBanners] = useState({
    info: true,
    success: true,
    warning: true,
    danger: true,
  });
  const [sort, setSort] = useState<TableSort | null>({ key: "updated", direction: "desc" });
  const [selected, setSelected] = useState("b");
  const [page, setPage] = useState(2);
  const [results, setResults] = useState<FileDropResult[]>([
    { name: "logo-light.png", size: 48_200, status: "done" },
    { name: "logo-dark.svg", size: 12_400, status: "uploading" },
    {
      name: "palette.pdf",
      size: 2_400_000,
      status: "error",
      message: "Only PNG, JPEG or WebP files are accepted.",
    },
  ]);

  return (
    <section aria-labelledby={headingId} className={s.section}>
      <h2 id={headingId} className={s.heading}>
        Data and feedback
      </h2>

      <Specimen title="Tag">
        <div className={s.row}>
          {TONES.map((tone) => (
            <Tag key={tone} tone={tone}>
              {tone}
            </Tag>
          ))}
        </div>
        <div className={s.row}>
          {tags.map((tag) => (
            <Tag key={tag} tone="accent" onRemove={() => setTags(tags.filter((x) => x !== tag))}>
              {tag}
            </Tag>
          ))}
          {tags.length === 0 && (
            <Button size="sm" onClick={() => setTags(["gardening", "coffee", "kitchen"])}>
              Reset tags
            </Button>
          )}
        </div>
      </Specimen>

      <Specimen title="Banner">
        <div className={s.stack}>
          {banners.info && (
            <Banner tone="info" title="Research runs every two weeks">
              The next run starts on Monday. You can start one by hand from the playbook page.
            </Banner>
          )}
          {banners.success && (
            <Banner
              tone="success"
              title="Draft pushed to WordPress"
              onDismiss={() => setBanners({ ...banners, success: false })}
            >
              It is waiting in your drafts.
            </Banner>
          )}
          {banners.warning && (
            <Banner
              tone="warning"
              title="Search data is three weeks old"
              action={<Button size="sm">Import new data</Button>}
            >
              Suggestions may lean on stale demand.
            </Banner>
          )}
          {banners.danger && (
            <Banner
              tone="danger"
              urgent
              title="WordPress rejected the credentials"
              action={<Button size="sm">Open settings</Button>}
              onDismiss={() => setBanners({ ...banners, danger: false })}
            >
              Nothing was published.
            </Banner>
          )}
          {Object.values(banners).some((v) => !v) && (
            <div>
              <Button
                size="sm"
                onClick={() =>
                  setBanners({ info: true, success: true, warning: true, danger: true })
                }
              >
                Restore banners
              </Button>
            </div>
          )}
        </div>
      </Specimen>

      <Specimen title="Empty state">
        <div className={s.pair}>
          <EmptyState
            icon={<Inbox />}
            title="No articles yet"
            action={<Button variant="primary">Propose ideas</Button>}
          >
            Ideas you accept will show up here as briefs.
          </EmptyState>
          <EmptyState align="center" icon={<Sprout />} title="Nothing matches your filter">
            Clear the filter to see every article.
          </EmptyState>
        </div>
      </Specimen>

      <Specimen title="Skeleton">
        <div className={s.pair}>
          <div className={s.stack} role="status" aria-label="Loading article">
            <Skeleton width="50" />
            <Skeleton variant="text" lines={3} />
            <Skeleton variant="block" />
          </div>
          <div className={s.row}>
            <Skeleton variant="circle" />
            <Skeleton width="25" />
            <Skeleton width="75" />
          </div>
        </div>
      </Specimen>

      <Specimen title="Table">
        <Table<Article>
          caption="Articles"
          columns={[
            { key: "title", header: "Title", cell: (r) => r.title, sortable: true, width: "wide" },
            {
              key: "status",
              header: "Status",
              cell: (r) => <StatusDot tone={STATUS_TONE[r.status]}>{r.status}</StatusDot>,
              sortable: true,
            },
            {
              key: "words",
              header: "Words",
              cell: (r) => r.words.toLocaleString("en"),
              sortable: true,
              numeric: true,
            },
            { key: "updated", header: "Updated", cell: (r) => r.updated, sortable: true },
          ]}
          rows={sortRows(ARTICLES, sort)}
          getRowId={(r) => r.id}
          getRowLabel={(r) => r.title}
          sort={sort}
          onSortChange={setSort}
          onRowClick={() => undefined}
          rowActions={(_, label) => (
            <Button size="sm" variant="quiet" aria-label={label}>
              Edit
            </Button>
          )}
          density="compact"
        />
        <h4 className={s.minor}>Loading</h4>
        <Table<Article>
          caption="Articles, loading"
          hideCaption
          loading
          columns={[
            { key: "title", header: "Title", cell: (r) => r.title },
            { key: "status", header: "Status", cell: (r) => r.status },
            { key: "words", header: "Words", cell: (r) => r.words, numeric: true },
          ]}
          rows={[]}
          getRowId={(r) => r.id}
        />
        <h4 className={s.minor}>Empty</h4>
        <Table<Article>
          caption="Articles, empty"
          hideCaption
          columns={[
            { key: "title", header: "Title", cell: (r) => r.title },
            { key: "status", header: "Status", cell: (r) => r.status },
          ]}
          rows={[]}
          getRowId={(r) => r.id}
          empty={
            <EmptyState icon={<Coffee />} title="No articles yet">
              Drafts you create will be listed here.
            </EmptyState>
          }
        />
      </Specimen>

      <Specimen title="List">
        <List aria-label="Inbox">
          <ListItem
            title="Balcony herb garden"
            description="Brief ready for review, 1,840 words planned"
            meta="Today"
            leading={<StatusDot tone="info">New</StatusDot>}
            onClick={() => setSelected("a")}
            selected={selected === "a"}
          />
          <ListItem
            title="Pour-over coffee at home"
            description="Draft needs your comments on two sections"
            meta="Yesterday"
            onClick={() => setSelected("b")}
            selected={selected === "b"}
            trailing={
              <Button size="sm" variant="quiet" icon={<Download aria-hidden="true" />}>
                Export
              </Button>
            }
          />
          <ListItem
            title="Composting in a small kitchen"
            description="Idea proposed from search data"
            meta="3 days ago"
            href="/styleguide"
          />
          <ListItem
            title="Static row without action"
            description="Not interactive"
            meta="12 words"
          />
        </List>
      </Specimen>

      <Specimen title="Pagination">
        <Pagination page={page} pageCount={9} onPageChange={setPage} total={173} pageSize={20} />
        <Pagination page={1} pageCount={1} onPageChange={() => undefined} />
      </Specimen>

      <Specimen title="File drop">
        <FileDrop
          accept={{ mime: ["image/png", "image/jpeg", "image/webp"], label: "PNG, JPEG or WebP" }}
          maxBytes={2 * 1024 * 1024}
          multiple
          results={results}
          onFiles={(files) =>
            setResults((prev) => [
              ...files.map((f): FileDropResult => ({ name: f.name, size: f.size, status: "done" })),
              ...prev,
            ])
          }
        />
        <div className={s.row}>
          <FileDrop
            accept={{ mime: ["text/csv"], label: "CSV" }}
            maxBytes={1024 * 1024}
            onFiles={() => undefined}
            disabled
          />
        </div>
      </Specimen>

      <Specimen title="Key value">
        <div className={s.pair}>
          <KeyValue
            items={[
              { label: "Site", value: "https://example.com" },
              { label: "Post id", value: "post_8f3a21", mono: true },
              { label: "Status", value: <StatusDot tone="success">Published</StatusDot> },
              { label: "Updated", value: "9 December 2026" },
            ]}
          />
          <KeyValue
            layout="stacked"
            items={[
              { label: "Site", value: "https://example.com" },
              { label: "Post id", value: "post_8f3a21", mono: true },
              { label: "Words", value: "1,320" },
            ]}
          />
        </div>
      </Specimen>

      <Specimen title="Copy field">
        <div className={s.narrow}>
          <CopyField
            label="Webhook address"
            help="Paste this into your WordPress settings."
            value="https://example.com/hooks/wp/3f9a1c"
          />
          <CopyField aria-label="API token" value="spc_live_5b2e9d41c7" />
        </div>
      </Specimen>

      <Specimen title="Diff text">
        <div className={s.serif}>
          <h4 className={s.minor}>Inline</h4>
          <DiffText before={BEFORE} after={AFTER} />
          <h4 className={s.minor}>After only</h4>
          <DiffText before={BEFORE} after={AFTER} mode="after" />
          <h4 className={s.minor}>HTML source</h4>
          <DiffText
            format="html"
            before="<p>Water the plants daily.</p><p>Keep them in the sun.</p>"
            after="<p>Water the plants every morning.</p><p>Keep them in the sun.</p>"
          />
          <h4 className={s.minor}>No changes</h4>
          <DiffText before="Same text." after="Same text." />
        </div>
      </Specimen>
    </section>
  );
}
