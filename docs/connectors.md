# Connectors

Each connector below lists the setup steps, the calls the code makes, and what has and has not been checked against a live service. Connections are configured by an admin in Settings. Secrets are stored encrypted with a key derived from `APP_SECRET` and are never returned by the API.

Verification summary:

| Connector                         | Verified                                                                                                                                              |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| WordPress REST API with Yoast SEO | Exercised against a real WordPress site during development (a throwaway local WordPress with Yoast SEO 29.x, using `server/scripts/wp-live-check.ts`) |
| Google Search Console             | Written against documentation. Tested only against a local mock server                                                                                |
| Anthropic                         | Exercised against the real API during development (`server/scripts/live-check.ts`)                                                                    |
| OpenAI (text, embeddings, images) | Written against documentation. Never called live                                                                                                      |
| Google (images)                   | Written against documentation. Never called live                                                                                                      |
| SMTP email                        | Tested with an injected transport. Not tested against a real mail server                                                                              |
| Outgoing webhook                  | Tested with an injected transport. Not tested against a real receiver                                                                                 |

## WordPress

Direction: both ways. The connector reads published posts, categories, tags and media, creates draft posts, and uploads images.

### Setup

1. Use WordPress 5.6 or later. Application passwords must be available (some security plugins and hosts turn them off).
2. Create or choose a WordPress user with the Author or Editor role. The user needs the `edit_posts` and `upload_files` capabilities. Refreshing a published post also needs `edit_published_posts`.
3. In WordPress, open Users, then Profile for that user. Under Application Passwords, enter a name (for example `content pipeline`) and choose Add New Application Password. Copy the password. WordPress shows it once.
4. In the app, open Settings, WordPress. Enter the site base URL (for example `https://example.com`), the username and the application password. Run the connection test. The test reports the site name and which SEO plugins it found.
5. In the site profile, set the SEO plugin to Yoast if you use it.
6. Start a sync (Settings, WordPress, or wait for the daily `wordpress.sync`). The first sync stores your posts. Once at least five published posts are stored, the voice profile is distilled from them.

The base URL is set by an admin. It may point to localhost or a private network, so the WordPress client does not use the public-address guard that other fetches use. It accepts only `http` and `https`, rejects credentials inside the URL, strips trailing slashes, does not follow redirects (so credentials are never sent to another host), and downloads media only from the connected origin. Use HTTPS for any site that is not on a private network, because the application password is sent as HTTP Basic.

### Calls the code makes

Paths are under `/wp-json`. When the site uses plain permalinks, the client uses `?rest_route=` instead.

| Call                                                                                       | Purpose                                                                    |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `GET /`                                                                                    | Site name and REST namespaces (used to detect Yoast, Rank Math and AIOSEO) |
| `GET /wp/v2/users/me?context=edit`                                                         | Connection test and capability check                                       |
| `GET /wp/v2/posts`                                                                         | List posts, 100 per page, incremental with `modified_after`                |
| `GET /wp/v2/posts/<id>`                                                                    | Read one post                                                              |
| `GET /wp/v2/categories`, `GET /wp/v2/tags`                                                 | Read terms                                                                 |
| `POST /wp/v2/tags`                                                                         | Create a missing tag when pushing. Missing categories are never created    |
| `POST /wp/v2/posts`                                                                        | Create a post with status `draft`                                          |
| `POST /wp/v2/posts/<id>`                                                                   | Update a draft that this app created, and write Yoast meta                 |
| `POST /wp/v2/posts/<id>/autosaves`, `GET /wp/v2/posts/<id>/autosaves`                      | Store a proposed refresh of a published post as an autosave revision       |
| `POST /wp/v2/media`, `POST /wp/v2/media/<id>`, `GET /wp/v2/media`, `GET /wp/v2/media/<id>` | Upload images, set alt text, and find an upload again by slug              |

### Behaviour

- The client type does not allow the status `publish`. The app never publishes.
- Posts are pushed as drafts. A retry looks the post up again by the saved id, then by a token stored as an invisible HTML comment in the content, so it never creates a second post. A post that was published in WordPress in the meantime is not overwritten.
- A refresh of a published post is stored as an autosave revision. The public page stays unchanged and the WordPress editor shows its "newer autosave" notice. If WordPress refuses autosaves, the app creates a separate draft titled with the original post. SEO fields, featured image, categories and tags cannot be stored in a revision, so the app shows them for copying by hand.
- Yoast SEO: the title and meta description are written as the post meta `_yoast_wpseo_title` and `_yoast_wpseo_metadesc`. The adapter reads the values back and reports a failure with a reason when WordPress did not store them. Rank Math and AIOSEO are detected from their REST namespaces but have no adapter, so their fields are not written.
- Unregistered post meta is dropped by WordPress, which is why the push token is kept in the content.

### Verified live

A throwaway WordPress with Yoast SEO 29.x was used to check posting drafts, media upload, Yoast meta, autosaves and the duplicate-safe retry. Not covered: other WordPress versions, other SEO plugins, multisite, sites behind a login wall or a firewall that blocks the REST API.

To repeat the check yourself, see `server/src/connectors/wordpress/README.md`. It needs Docker and publishes the test site on `127.0.0.1:8089` only.

## Google Search Console

Direction: in. The app reads search performance of your site and never writes to Search Console. It measures Google Search results only. It does not measure visibility in AI answer engines.

### Setup

1. In the Google Cloud console, create a project or choose one.
2. Enable the Google Search Console API for that project (APIs and Services, Library).
3. Create a service account (IAM and Admin, Service Accounts).
4. Open the service account, then Keys, then Add key, then Create new key, type JSON. Download the file. Treat it as a secret.
5. Copy the service account email address (it ends in `iam.gserviceaccount.com`).
6. In Google Search Console, open the property, then Settings, Users and permissions, and add that email address as a user.
7. In the app, open Settings, Performance. Paste the whole content of the JSON key file. Enter the property exactly as Search Console lists it: a URL prefix property such as `https://example.com/` (with the trailing slash) or a domain property such as `sc-domain:example.com`.
8. Save. The app tests the connection first. If the property is not visible to the service account, the error lists the properties it can see.
9. Run a sync, or wait for the daily `performance.sync`. The first sync pulls up to 16 months of history in 30-day batches.

If you save another property later, the next sync deletes the stored search data and loads up to 16 months from the new one, because two properties report different numbers. The form says so before you save.

The app keeps only the fields it uses from the key file. The OAuth scope requested is `https://www.googleapis.com/auth/webmasters.readonly`.

### Calls the code makes

Base URL `https://www.googleapis.com/webmasters/v3`.

| Call                                                                              | Purpose                                                                 |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /sites`                                                                      | Connection test: is the property listed, and with what permission level |
| `POST /sites/<property>/searchAnalytics/query` with dimensions `date` and `page`  | Daily clicks, impressions, CTR and position per page                    |
| `POST /sites/<property>/searchAnalytics/query` with dimensions `page` and `query` | Top queries per page over a 28-day window                               |

Requests ask for final data (`dataState: final`), up to 25,000 rows per response, and use the default search type, which is web search. Dates follow Search Console's own time zone (Pacific Time). The client retries on rate limit and server errors.

Pages are matched to synced WordPress posts after normalising the address (case of host, scheme, trailing slash, tracking parameters, percent-escapes). Pages that match no synced post are stored without a link to a post.

### Verified live

Not verified live. The connector was written against the public documentation and tested only against a local mock server (`server/src/connectors/search-console/mock-server.ts`). The first real sync may reveal differences.

## Model providers

Direction: out. The app sends prompts to the provider you choose and receives text, structured output, search results, embeddings or images. The prompts contain your site profile, voice notes, draft text, audience terms and text of fetched pages.

Setup: add a key in Settings, Models (or set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GOOGLE_API_KEY`). The app tests a key when you save it. Then check the model chosen for each role. See the README for roles and defaults.

Verification: the Anthropic adapter was exercised against the real API. The OpenAI and Google adapters were written against documentation and never called live. The calls are made through the official SDKs (`@anthropic-ai/sdk`, `openai`, `@google/genai`) with their own retries switched off. The model layer resends a request at most twice after a rate limit, a server error or a dropped connection, and records each attempt that may be billed (`llm/providers/resend.ts`).

## SMTP email

Direction: out. Notification emails to a list of recipients.

Setup: Settings, Notifications, Email. Enter host, port, connection security (`starttls`, `tls` or `none`), the from address, the recipients and an optional login. Send the test message. Plain SMTP (`none`) is accepted only for localhost, unless you set `allow_private` to accept clear-text mail on a trusted private network. The saved login is only reused for the same host, port and connection security. When one of them changes, enter the login again or remove it.

Choose which notification kinds go to email, and whether email is sent at once or as an hourly digest. Defaults: draft ready, job failed, connection error and usage limit reached, sent at once. Delivery is tried up to 5 times with waits of 1, 5 and 30 minutes and 2 hours. A failing channel shows connection status `error`.

Not verified against a real mail server. Delivery was tested with an injected transport.

## Outgoing webhook

Direction: out. The app posts notification events to a URL you give. It has no endpoint that receives webhooks.

Setup: Settings, Notifications, Webhook. Enter the URL, choose the events (empty means every kind enabled in the notification settings) and save. The signing secret is generated by the server and shown once, again after you rotate it. By default the URL must resolve to public addresses. `allow_private` lets it reach a private network, for example a service in the same Docker network. Cloud metadata addresses stay blocked either way. Redirects are not followed, and the request times out after 10 seconds.

Request: a POST with a JSON body `{ id, kind, site, subject: { type, id, title? }, url, created_at }` and two headers:

- `X-SCP-Timestamp`: Unix time in seconds.
- `X-SCP-Signature`: `sha256=` followed by the hex HMAC-SHA256 of `<timestamp>.<raw body>`, keyed with the signing secret.

Verification example (Node.js). Use the raw request body, not a parsed and re-serialised object.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, headers, rawBody) {
  const ts = headers["x-scp-timestamp"];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = `sha256=${createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex")}`;
  const given = String(headers["x-scp-signature"] ?? "");
  return (
    given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  );
}
```

Reject requests whose timestamp is more than a few minutes old. To receive real webhooks from the app, your receiver needs an address the app's server can reach. To receive them from outside your network, it needs a public HTTPS address.

Not verified against a real receiver. Delivery was tested with an injected transport.

## File imports

Direction: in. Audience reports and documents are uploaded by an admin. See [audience-data.md](audience-data.md).

## Search autocomplete (optional, off by default)

If switched on in the audience settings, the app requests suggestions from `https://suggestqueries.google.com/complete/search`. This is an unofficial endpoint with no published terms. It may change, rate limit or block requests at any time. Results are cached for 7 days.
