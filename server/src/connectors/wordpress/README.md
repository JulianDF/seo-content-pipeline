# WordPress connector

REST client for WordPress (`client.ts`), SEO plugin adapters (`seo.ts`), an in-process mock for tests (`mock-server.ts`) and a throwaway local WordPress for live checks (`dev/`).

Auth is an Application Password (WordPress 5.6+, Users, Profile) sent as HTTP Basic. The user needs `edit_posts` and `upload_files` (Author or Editor). Refreshing a published post also needs `edit_published_posts`.

## What the connector does

- Reads published posts (incremental by `modified_after`), categories, tags and media. Posts are read by `offset`, with only the fields that are needed (`_fields`). A page over the 5 MB response limit is asked for again with half the page size; a single post over the limit is skipped and reported. When the total headers are missing, reading goes on while full pages come back.
- Creates posts only as `draft`. The client type does not allow `publish`.
- Uploads media. A file is found again by its slug, so a crash between upload and saving the media id does not upload twice. Its alt text and title are set again if they differ.
- Saves a proposed refresh of a published post without touching the live page (see below).
- Writes Yoast SEO title, meta description and focus keyphrase (the article's target keyword).

## How a push stays duplicate-safe

Unregistered post meta is silently dropped by WordPress, so a token cannot be stored as meta without a plugin. Instead:

1. Before any WordPress call, the job writes `articles.push_state` with a random token.
2. The token is added to the post content as an HTML comment (`<!-- scp-push-<token> -->`). It is invisible on the page and WordPress keeps it for every role.
3. On a retry the job looks the post up by the saved id, then by a REST search for the token (any status except trash), and updates that post. It never creates a second one. A post that was published in the meantime is not overwritten.
4. After each write to a draft, `push_state.fingerprint` holds a hash of the draft as WordPress returned it (raw title, content, excerpt, slug, categories, tags, featured image). If the draft no longer matches before the next update, a person edited it: it is left alone, a new token is saved, a new draft is created and the push result has a warning. The hash is cleared just before an update, so an update whose answer was lost is not taken for an edit.

The job payload holds what the person approved: the article's revision, version id and featured image. The job compares them at the start of every attempt and again, under the article's row lock, before it marks the article as pushed. If they differ it fails with `changed_since_push` and the article stays in review; pushing again updates the same draft. While a push is queued or running, changes to the text, details, images or status of the article answer 409 `push_running` (`modules/articles/edit-lock.ts`).

## Full sync

A full run lists the posts by id, so an edit during the run moves nothing. Stored posts that were not listed are asked for by id (`include`) before they are removed; if that request fails, the job fails and nothing is removed. Posts that ideas, articles or search data refer to are kept with status `removed`.

## Another address

Post and media ids belong to one WordPress site. When the saved address changes (`modules/wordpress/site-change.ts`), up to 5 of the oldest stored posts are looked up at the new address. If most have the same id and slug, it is the same site after a move and all ids are kept. Otherwise, and always with `skip_test=true`, the stored posts and ids are forgotten; pushed articles keep their links. Both cases queue a full sync. The change is refused with 409 `wordpress_busy` while a push, sync or media import is queued or running.

## Refresh of a published post

Before anything is saved, the live post must still have the slug it had at the last sync; otherwise the push fails and asks for a sync.

`POST /wp/v2/posts/<id>/autosaves` stores the proposal as an autosave revision of the post. Verified on a live site: the public page is byte-identical afterwards, the post's own title and content are unchanged, and the editor shows its "autosave newer than the saved version" notice. A second call by the same user replaces the first. SEO fields, featured image, categories and tags cannot be stored in a revision, so they are shown for manual copying.

If WordPress refuses autosaves (403, 404, old version), the job creates a separate draft titled `Refresh of "<original>" (post <id>): <new title>` and records mode `refresh_draft`.

## SEO plugins

Yoast SEO (checked with 29.x) registers `_yoast_wpseo_title` and `_yoast_wpseo_metadesc` as REST-writable post meta, so `POST /wp/v2/posts/<id>` with `{ "meta": { ... } }` works. The adapter reads the values back and reports `written: false` with a reason if WordPress did not store them. The focus keyphrase (`_yoast_wpseo_focuskw`) is written in a separate request, so a site that does not register it for REST still gets the title and description. If WordPress refuses the key or does not store it, the push finishes with a warning that names the keyphrase; it is never dropped silently. The connection test and `GET /api/wordpress/connection` report the plugins as `seo_plugins: { yoast, rank_math, aioseo }` (connections saved earlier stored `rankMath`; it is still read). Rank Math and AIOSEO are detected from their REST namespaces but have no adapter yet.

Tags and categories: the article's tag names are matched to the site's tags by name (case-insensitive) and missing tags are created; categories are matched by name and an unknown one is reported as a push warning, never created. Checked live: an Author account can create tags.

## Live check against a real WordPress

Needs Docker. The site is published on 127.0.0.1:8089 only and uses its own Compose project.

```
cd server/src/connectors/wordpress/dev
docker compose -p scp-wptest -f docker-compose.yml up -d
wp() { docker compose -p scp-wptest -f docker-compose.yml --profile cli run --rm -T cli wp "$@"; }
wp core install --url=http://127.0.0.1:8089 --title="SCP Test" --admin_user=admin \
  --admin_password=<choose one> --admin_email=a@example.test --skip-email
wp plugin install wordpress-seo --activate
wp rewrite structure '/%postname%/'
wp post create --post_title="Seed 1" --post_content="<p>x</p>" --post_status=publish   # repeat for 3 or more posts
WP_LIVE_APP_PASSWORD=$(wp user application-password create admin scp --porcelain 2>/dev/null | tail -1)
cd ../../../../..
WP_LIVE_APP_PASSWORD="$WP_LIVE_APP_PASSWORD" npx tsx server/scripts/wp-live-check.ts
docker compose -p scp-wptest -f server/src/connectors/wordpress/dev/docker-compose.yml down -v
```

`wp` is a shell function so that it works in zsh (the macOS default shell) as well as in bash; a command stored in a variable is not split into words by zsh. To create a post from a file, pass `-` and redirect the file: `wp post create - --post_title="..." --post_status=publish < post.html`.

The script refuses non-local addresses and never prints the password.
