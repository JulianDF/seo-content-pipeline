# WordPress connector

REST client for WordPress (`client.ts`), SEO plugin adapters (`seo.ts`), an in-process mock for tests (`mock-server.ts`) and a throwaway local WordPress for live checks (`dev/`).

Auth is an Application Password (WordPress 5.6+, Users, Profile) sent as HTTP Basic. The user needs `edit_posts` and `upload_files` (Author or Editor). Refreshing a published post also needs `edit_published_posts`.

## What the connector does

- Reads published posts (paginated, incremental by `modified_after`), categories, tags and media.
- Creates posts only as `draft`. The client type does not allow `publish`.
- Uploads media. A file is found again by its slug, so a crash between upload and saving the media id does not upload twice.
- Saves a proposed refresh of a published post without touching the live page (see below).
- Writes Yoast SEO title, meta description and focus keyphrase (the article's target keyword).

## How a push stays duplicate-safe

Unregistered post meta is silently dropped by WordPress, so a token cannot be stored as meta without a plugin. Instead:

1. Before any WordPress call, the job writes `articles.push_state` with a random token.
2. The token is added to the post content as an HTML comment (`<!-- scp-push-<token> -->`). It is invisible on the page and WordPress keeps it for every role.
3. On a retry the job looks the post up by the saved id, then by a REST search for the token (any status except trash), and updates that post. It never creates a second one. A post that was published in the meantime is not overwritten.

The job payload holds what the person approved: the article's revision, version id and featured image. The job compares them at the start of every attempt and again, under the article's row lock, before it marks the article as pushed. If they differ it fails with `changed_since_push` and the article stays in review; pushing again updates the same draft. While a push is queued or running, changes to the text, details, images or status of the article answer 409 `push_running` (`modules/articles/edit-lock.ts`).

## Refresh of a published post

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
