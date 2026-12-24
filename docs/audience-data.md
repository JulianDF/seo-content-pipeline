# Audience data

Audience data tells the app what your readers search for. The app turns it into topic groups and then into article ideas. Only admins can import or change audience data. Find it under Settings, Audience.

## Accepted files

| Type                   | Notes                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `.csv`, `.tsv`, `.txt` | Text tables. The delimiter (comma, semicolon, tab or pipe) is detected. UTF-8 and UTF-16 are read, with or without a byte order mark. |
| `.xlsx`                | The first sheet that has data is read.                                                                                                |

A file with a single column and no header is read as a list of keywords.

Limits:

- 10 MB per uploaded file.
- 50,000 data rows per source. A larger file is refused with a message to split it or keep the top rows.
- At most 60,000 rows, 200 columns and 3 million cells are read. A larger file is refused.
- A file that needs too much time (20 seconds) or memory to read is refused. `.xlsx` archives are checked for zip bombs before they are opened.
- Up to 30 extra columns and 500 characters per extra cell are kept as additional context for each row.

Other formats (for example PDF) are refused.

## The column mapping step

An upload is a two-step process. The preview step reads the file, shows the columns and a few sample rows, and proposes a mapping. You review it and confirm. Nothing is saved until you confirm.

A mapping tells the app which column is which:

| Field    | Meaning                                                                                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `term`   | Required. The column with the search term, topic, site or account                                                                                                       |
| `kind`   | The type of each row, from a column (with a map from its values) or one fixed value. Kinds are `keyword`, `question`, `topic`, `website`, `account`, `page` and `other` |
| `weight` | Optional. How strong the signal is. Scaled to 0 to 1                                                                                                                    |
| `volume` | Optional. Monthly search volume or a similar count                                                                                                                      |
| `url`    | Optional. A page address                                                                                                                                                |

Weight scales: `fraction` (already 0 to 1), `percent` (0 to 100), `rank` (no column, the row order sets a falling weight), or `auto`. With `auto`, values at or below 1 are read as fractions, and larger values are divided by the larger of the column maximum and 100.

How the proposed mapping is chosen, in this order:

1. A saved mapping, when a file with the same column headers was imported before.
2. A preset. One preset exists: files with the columns `Item`, `Affinity` and `Type` (in any letter case) map the term, weight and kind, and the kind is read from the values of `Type`.
3. A header-name match. The app looks for common names such as `keyword`, `search term`, `query`, `topic` or `question` for the term, and `volume`, `search volume`, `impressions` for volume, `affinity`, `score` or `relevance` for weight, and `url` or `landing page` for the address. Columns with names containing `difficult` are not used as weight.
4. A model, if the `fast` role is usable. A mapping the model proposes is checked against the real column names. If it fails, the preview says so.
5. No proposal. You build the mapping by hand.

On import, the app trims text, drops empty terms, removes duplicate terms ignoring case (the highest weight wins and the largest volume is kept), and turns keywords that look like questions into questions. Numbers like `1,200`, `1.200,5`, `12%` and `3k` are understood. `12.500` can mean 12500 or 12.5: the other numbers in the column decide, and if they do not show it, a volume is read as 12500 and a weight as 12.5.

## Sources

Each upload becomes a source with a name, a weight from 0 to 1 (default 1) and a row count. You can rename a source, change its weight, or delete it. Topic groups are recomputed by the `signals.rebuild` schedule (off by default) or by a rebuild request (`POST /api/signals/rebuild`). When the term count is large, only the best terms are grouped (default 600, adjustable between 20 and 5,000 in the audience settings).

## Topic groups and ideas

Rebuilding topic groups needs the `fast` role. With an `embeddings` model, terms are grouped by similarity of meaning. Without one, the `fast` model groups the terms. Each topic group gets a name, a one-line summary and a relevance score for your site, and groups about topics you listed under "topics to avoid" are flagged. At most 40 topic groups are kept. The score combines source weight, volume and breadth (default 0.5, 0.3 and 0.2).

Ideas are generated from the topic groups. Posts already on the site are used to avoid duplicates and to find overlap. A topic group whose terms are all estimates is marked as estimated in its evidence.

## With no file: seed topics

If you import no file, enter seed topics in the site profile. They are used in these ways:

- The `fast` model proposes related searches and questions for them. These are estimates and carry no volume. They are weighted below imported data.
- Optionally, search autocomplete suggestions are added. This uses an unofficial public suggest endpoint of a web search engine. It has no published terms and may change or block requests without notice, so it is off by default (`autocomplete_enabled` in the audience settings). Results are cached for 7 days.
- A seed topic with no audience data behind it gets a fixed score of 0.5.

The setup checklist counts audience data as present when there is at least one source or at least one seed topic.

## Documents

Separate from audience data, the site profile page accepts documents: a brand brief, a voice profile or other text. Accepted: `.txt`, `.md`, `.docx`, or text typed in. The text is limited to 500 KB. The brand brief and the voice profile are used by the writer. Their text is wrapped as untrusted content in prompts, like audience files.
