export const publishedMessages = {
  "published.description":
    "How the articles you pushed to WordPress, and the posts already on the site, do in Google Search.",
  "published.tab.articles": "Articles",
  "published.tab.experiments": "Experiments",
  "published.tabs": "Published sections",
  "published.scope":
    "Only Google Search is measured here, through Search Console. Visibility in AI answer engines, other search engines and social media is not measured.",
  "published.correlation":
    "Figures compare periods. They show what changed, not why: seasonality, ranking updates and your own edits all move them.",

  // summary
  "published.summary.title": "Last {days} days, all posts",
  "published.summary.clicks": "Clicks",
  "published.summary.impressions": "Impressions",
  "published.summary.vsPrevious": "against the {days} days before",
  "published.summary.posts": "Posts",
  "published.summary.postsValue": "{count} with search data",
  "published.summary.synced": "Last sync",
  "published.summary.neverSynced": "Not synced yet",
  "published.summary.period": "{from} to {to}",
  "published.summary.loadFailed": "Could not load the summary.",

  // connection
  "published.connection.connected": "Connected to Search Console",
  "published.connection.error": "Search Console connection has a problem",
  "published.connection.none": "Search Console not connected",
  "published.connection.property": "Property {property}",
  "published.banner.title": "Connect Search Console to see how these articles perform",
  "published.banner.body":
    "Connecting adds clicks, impressions, average position, the search queries each post ranks for, and the before and after comparison. Until then this page lists your pushed articles and synced posts.",
  "published.banner.action": "Connect Search Console",
  "published.banner.staleTitle": "Search Console is not connected",
  "published.banner.staleBody":
    "These figures were stored earlier and will not update. Connect Search Console in Settings to keep them current.",
  "published.banner.errorTitle": "The Search Console connection has a problem",
  "published.banner.errorAction": "Check the connection",
  "published.banner.waitingTitle": "Waiting for the first sync",
  "published.banner.waitingBody":
    "Search Console is connected, but no data has been stored yet. The first sync can take a few minutes.",

  // toolbar
  "published.search": "Search posts",
  "published.search.placeholder": "Search by title",
  "published.period": "Period",
  "published.period.28": "28 days",
  "published.period.90": "90 days",
  "published.slipping": "Slipping",
  "published.slipping.help":
    "Slipping: clicks down 30% or more and at least 20 clicks, against the period before, with enough data to trust it.",
  "published.slipping.only": "Show only slipping posts",

  // table
  "published.table.caption": "Published posts and their Google Search results",
  "published.table.title": "Post",
  "published.table.clicks": "Clicks",
  "published.table.impressions": "Impressions",
  "published.table.ctr": "CTR",
  "published.table.position": "Avg. position",
  "published.table.change": "Change in clicks",
  "published.table.empty": "No posts match these filters.",
  "published.table.emptyFiltered": "Clear the search or the Slipping filter to see all posts.",
  "published.table.clear": "Clear filters",
  "published.table.loadFailed": "Could not load the posts.",
  "published.origin.tool": "From this tool",
  "published.origin.existing": "Existing post",
  "published.origin.draftLink": "Open the draft",
  "published.meta.length": "{band} length",
  "published.meta.playbook": "Playbook {version}",
  "published.meta.pushed": "Published {date}",
  "published.positionBetter": "{n} places higher in results",
  "published.positionWorse": "{n} places lower in results",

  // change and confidence
  "published.confidence.low": "Low confidence",
  "published.confidence.medium": "Medium confidence",
  "published.confidence.high": "High confidence",
  "published.confidence.label": "Confidence",
  "published.change.tooLittle": "Too little data",
  "published.change.tooLittleHelp":
    "Fewer than 200 impressions in one of the two periods. A change this size can be chance.",
  "published.change.none": "No earlier data",
  "published.change.up": "up {percent} from the previous period",
  "published.change.down": "down {percent} from the previous period",
  "published.change.flat": "no change from the previous period",
  "published.change.clicks": "{n} clicks",

  // fallback lists
  "published.fallback.articles": "Articles pushed to WordPress",
  "published.fallback.posts": "Posts synced from WordPress",
  "published.fallback.articlesEmpty": "No article has been pushed yet.",
  "published.fallback.postsEmpty": "No posts have been synced from WordPress yet.",
  "published.fallback.pushed": "Pushed {when}",
  "published.fallback.published": "Published {date}",
  "published.empty.title": "Nothing published yet",
  "published.empty.body":
    "When you push an approved draft to WordPress it appears here, and its search results follow once Search Console is connected.",
  "published.empty.action": "Go to Drafts",

  // detail
  "published.detail.back": "All published posts",
  "published.detail.live": "Open the live post",
  "published.detail.draft": "Open the draft",
  "published.detail.refresh": "Propose a refresh",
  "published.detail.refreshHelp":
    "Adds a refresh idea for this post to the Ideas page, with the numbers behind it.",
  "published.detail.refresh.done": "Refresh idea added",
  "published.detail.refresh.view": "Open Ideas",
  "published.detail.refresh.failed": "Could not propose a refresh",
  "apiError.refresh_already_open":
    "A refresh for this post is already open. Finish or dismiss it on the Ideas page first.",
  "published.tags.title": "Experiment groups",
  "published.tags.help":
    "For experiments that compare custom groups: name the group this article belongs to. The experiment compares articles by that name.",
  "published.tags.group": "Group in {name}",
  "published.tags.save": "Save group",
  "published.tags.remove": "Remove from the experiment",
  "published.tags.saved": "Group saved",
  "published.tags.removed": "Removed from the experiment",
  "published.tags.failed": "Could not save the group",
  "published.tags.loadFailed": "Could not load the groups of this article.",
  "published.tags.none": "Not in a group",
  "published.tags.readOnly": "Only admins can set groups.",
  "published.tags.noExperiments":
    "No custom experiment exists yet. Create one under Experiments, then set the group here.",
  "published.detail.loadFailed": "Could not load this post.",
  "published.detail.notFound": "This post is not in the published list.",
  "published.detail.stats": "Last {days} days",
  "published.detail.previous": "Previous {days} days",
  "published.detail.position": "Average position",
  "published.detail.daysWithData": "Days with impressions",
  "published.detail.daysWithDataValue": "{count} of {total}",
  "published.detail.noSeries": "No daily data is stored for this post in this period.",

  // chart
  "published.chart.title": "Daily results",
  "published.chart.clicks": "Clicks per day",
  "published.chart.impressions": "Impressions per day",
  "published.chart.summary":
    "From {from} to {to}: {clicks} clicks and {impressions} impressions. Busiest day for clicks: {peakDay} with {peak}.",
  "published.chart.previousBand": "Earlier period",
  "published.chart.currentBand": "Current period",
  "published.chart.hint": "Use the left and right arrow keys, or hover, to read a day.",
  "published.chart.readout": "{date}: {clicks} clicks, {impressions} impressions",
  "published.chart.table": "Daily clicks and impressions",
  "published.chart.date": "Date",
  "published.chart.focusLabel": "Daily clicks and impressions chart. {hint}",

  // queries
  "published.queries.title": "Top search queries",
  "published.queries.caption": "Search queries this post ranks for",
  "published.queries.query": "Query",
  "published.queries.empty": "No query data is stored for this post.",
  "published.queries.note":
    "Query data covers the last 28 days and only the queries Google reports.",

  // before and after
  "published.ba.title": "Before and after",
  "published.ba.description":
    "Pick the day you changed something, such as the title, and compare the same number of days either side of it.",
  "published.ba.date": "Day of the change",
  "published.ba.window": "Days to compare",
  "published.ba.days": "{count} days",
  "published.ba.before": "Before",
  "published.ba.after": "After",
  "published.ba.change": "Change",
  "published.ba.range": "{from} to {to}",
  "published.ba.caption": "Results before and after {date}",
  "published.ba.caveat":
    "This compares two periods. It does not show that the change caused the difference.",
  "published.ba.notes": "Notes on the data",
  "published.ba.prompt": "Choose a day to compare.",
  "published.ba.loadFailed": "Could not load the comparison.",
  "published.ba.tooLittle": "Too little data",
  "published.ba.incomplete": "Window not complete yet",
  "published.ba.incomplete.body":
    "One of the two windows is not over, or has days without stored data, so no change is shown. Check back once the data covers both windows.",
  "published.ba.betterPosition": "{n} places higher",
  "published.ba.worsePosition": "{n} places lower",
  "published.ba.samePosition": "no change",
  "published.ba.metric": "Measure",

  // experiments
  "published.exp.title": "Experiments",
  "published.exp.description":
    "Group your new articles by one choice, such as length, and compare their first 28 days in Google Search.",
  "published.exp.new": "New experiment",
  "published.exp.empty": "No experiments yet",
  "published.exp.emptyBody":
    "An experiment compares groups of articles made with different choices. Create one to start.",
  "published.exp.adminOnly": "Only an admin can create experiments.",
  "published.exp.list": "Experiments",
  "published.exp.created": "Created {date}",
  "published.exp.compares": "Compares: {what}",
  "published.exp.loadFailed": "Could not load the experiments.",
  "published.exp.back": "All experiments",
  "published.exp.resultsFailed": "Could not load the results.",
  "published.exp.dialogTitle": "New experiment",
  "published.exp.dialogBody":
    "Pick what you want to compare. Articles are grouped by that choice automatically, except for a custom grouping.",
  "published.exp.customHelp":
    "With a custom grouping you name the group of each article yourself, on the article's page under Articles.",
  "published.exp.name": "Name",
  "published.exp.nameHelp": "For example: Long against short articles",
  "published.exp.dimension": "What is compared",
  "published.exp.notes": "Notes",
  "published.exp.create": "Create experiment",
  "published.exp.createFailed": "Could not create the experiment",
  "published.exp.nameRequired": "Enter a name.",
  "published.exp.dim.length_band": "Article length band",
  "published.exp.dim.intent": "Search intent",
  "published.exp.dim.cluster": "Topic group",
  "published.exp.dim.playbook_version": "Playbook version",
  "published.exp.dim.revised": "Revised after the review",
  "published.exp.dim.custom": "Custom grouping",
  "published.exp.verdict": "Result",
  "published.exp.verdict.not_enough_data": "Not enough data",
  "published.exp.verdict.likely_higher": "Likely higher",
  "published.exp.verdict.likely_lower": "Likely lower",
  "published.exp.verdict.note":
    "A difference between groups is not proof that the choice caused it.",
  "published.exp.measure": "Measured: {measure}",
  "published.exp.needs": "Needs {count} more",
  "published.exp.enough": "Enough articles",
  "published.exp.groups": "Groups",
  "published.exp.noGroups": "No group has an article with 28 days of data yet.",
  "published.exp.groupsCaption": "Groups in {name}",
  "published.exp.group": "Group",
  "published.exp.articles": "Articles",
  "published.exp.needed": "Still needed",
  "published.exp.medianClicks": "Median clicks",
  "published.exp.spread": "Middle half",
  "published.exp.vsBase": "Difference in median clicks",
  "published.exp.base": "Comparison base (largest group)",
  "published.exp.interval": "{diff} (95% interval {low} to {high})",
  "published.exp.lowConf": "{count} low confidence",
  "published.exp.excluded": "Left out",
  "published.exp.excludedRefresh": "{count} refresh articles",
  "published.exp.excludedWaiting": "{count} still waiting for 28 days of data",
  "published.exp.excludedUntagged": "{count} without a value for this choice",
  "published.exp.minGroup":
    "At least {count} articles per group are needed before a difference is reported.",
} as const;
