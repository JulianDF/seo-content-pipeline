/** Strings of the Site health page. */
export const siteHealthMessages = {
  "siteHealth.title": "Site health",
  "siteHealth.description":
    "What your WordPress site does for every post: author, markup, share image and access for search engines.",
  "siteHealth.check.title": "Last check",
  "siteHealth.check.help":
    "Looks at your most recent published post and at robots.txt. Your theme or an SEO plugin handles these points, once for all posts. The check can miss an author line in an unusual theme and anything the page adds with scripts.",
  "siteHealth.never":
    "The check has not run yet. It runs by itself after the first WordPress sync.",
  "siteHealth.openSettings": "Open WordPress settings",
  "siteHealth.last": "Checked {time}:",
  "siteHealth.run": "Check again",
  "siteHealth.runFirst": "Check now",
  "siteHealth.adminOnly": "An admin can run the check.",
  "siteHealth.failed": "Could not check the site",
  "siteHealth.loadFailed": "Could not load this",
  "siteHealth.error":
    "The post could not be loaded: {reason} The check needs a site that is open on the public internet.",
  "siteHealth.status.ok": "in order",
  "siteHealth.status.missing": "to fix",
  "siteHealth.status.unknown": "could not tell",
  "siteHealth.byline": "Author name on the page",
  "siteHealth.byline.missing":
    "No author name was found. Turn on the author line in your theme's post settings and link it to an author page. If your posts are published under the brand on purpose, leave it.",
  "siteHealth.markup": "Article markup",
  "siteHealth.markup.missing":
    "The page has no Article markup. An SEO plugin such as Yoast SEO or Rank Math adds it; look for its schema setting for posts.",
  "siteHealth.markup.missingFields":
    "Missing in the Article markup: {details}. Look at the schema settings of your SEO plugin, and give the post an author and a featured image.",
  "siteHealth.og_image": "Preview image for shared links",
  "siteHealth.og_image.missing":
    "There is no og:image. Give posts a featured image, and turn on the social sharing data of your SEO plugin.",
  "siteHealth.indexable": "Open to search engines",
  "siteHealth.indexable.missing":
    "The page asks search engines not to list it (noindex). In WordPress, look at Settings, Reading, search engine visibility, and at the search settings for posts in your SEO plugin.",
  "siteHealth.robots": "robots.txt lets search crawlers in",
  "siteHealth.robots.missing":
    "robots.txt keeps out: {details}. Change it in the file editor of your SEO plugin, or in the bot settings of your host or security service.",
  "siteHealth.unknownHelp": "Look at it yourself, or run the check again later.",
  "siteHealth.rules.title": "Rules for your site",
  "siteHealth.rules.help":
    "From the SEO playbook: what the person who publishes takes care of. The writer does not get these rules.",
  "siteHealth.rules.edit": "Edit them in the playbook",
  "siteHealth.rules.view": "See them in the playbook",
  "siteHealth.rules.none": "The playbook has no rules for the person who publishes.",
} as const;
