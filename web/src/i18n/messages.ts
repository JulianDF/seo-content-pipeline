/**
 * Every interface string. Keys are grouped by area with a dot prefix. Placeholders use {name}.
 * Page engineers add their strings here under their page's prefix (for example "ideas.").
 * Article content never goes here.
 */
import { draftMessages } from "../pages/draft/messages.js";
import { draftsMessages } from "../pages/drafts/messages.js";
import { ideasMessages } from "../pages/ideas/messages.js";
import { imagesMessages } from "../pages/images/messages.js";
import { playbookMessages } from "../pages/playbook/messages.js";
import { publishedMessages } from "../pages/published/messages.js";
import { settingsMessages } from "../pages/settings/messages.js";
import { siteHealthMessages } from "../pages/site-health/messages.js";
import { voiceMessages } from "../pages/voice/messages.js";
import { notificationsMessages } from "../shell/notifications/messages.js";

export const messages = {
  "app.name": "SEO Content Pipeline",
  "app.skipToContent": "Skip to content",
  "app.loading": "Loading",

  "nav.label": "Main",
  "nav.ideas": "Ideas",
  "nav.drafts": "Drafts",
  "nav.published": "Published",
  "nav.playbook": "Playbook",
  "nav.styleGuide": "Style guide",
  "nav.images": "Images",
  "nav.siteHealth": "Site health",
  "nav.settings": "Settings",
  "nav.count": "{count} items",
  "nav.openMenu": "Open navigation",
  "nav.closeMenu": "Close navigation",

  "user.menu": "Account menu for {name}",
  "user.role.admin": "Admin",
  "user.role.editor": "Editor",
  "user.theme": "Theme",
  "user.theme.system": "Match system",
  "user.theme.light": "Light",
  "user.theme.dark": "Dark",
  "user.logout": "Log out",
  "user.logoutEverywhere": "Log out on all devices",

  "login.title": "Sign in",
  "login.lede": "Ideas, drafts and the playbook for your site.",
  "login.username": "Username",
  "login.password": "Password",
  "login.submit": "Sign in",
  "login.submitting": "Signing in",
  "login.error.invalid_credentials": "That username and password do not match.",
  "login.error.too_many_attempts": "Too many attempts. Wait a few minutes, then try again.",
  "login.error.busy": "The server is busy. Wait a few seconds, then try again.",
  "login.error.logout_everywhere":
    "Logging out on all devices failed, so other devices may still be signed in. Sign in and try again.",
  "login.error.generic": "Sign in failed. Check your connection and try again.",
  "login.footer": "Self-hosted. Your content stays on this server.",

  "auth.unreachable.title": "The server is not answering",
  "auth.unreachable.body":
    "The app could not reach its server. Check that it is running, then retry.",
  "auth.unreachable.retry": "Retry",

  "page.ideas.title": "Ideas",
  "page.ideas.empty": "Article ideas proposed from your search data will appear here.",
  "page.drafts.title": "Drafts",
  "page.drafts.empty": "Drafts in progress and waiting for review will appear here.",
  "page.draft.title": "Draft",
  "page.draft.empty": "The draft editor for a single article will live here.",
  "page.published.title": "Published",
  "page.published.empty": "Articles pushed to WordPress, with their search performance.",
  "page.playbook.title": "Playbook",
  "page.images.title": "Images",
  "page.images.empty": "Your image library, uploads and generated images.",
  "page.settings.title": "Settings",
  "page.settings.empty": "Site profile, connections, model providers, users and branding.",
  "page.placeholder.note": "This page is not built yet.",
  "page.styleguide.title": "Styleguide",

  "notFound.title": "Page not found",
  "notFound.body": "There is nothing at this address. It may have moved, or the link is wrong.",
  "notFound.action": "Go to Ideas",

  "error.title": "Something went wrong on this page",
  "error.body": "The rest of the app still works. Reload the page to try again.",
  "error.reload": "Reload page",
  "error.details": "Technical details",

  "common.close": "Close",
  "common.cancel": "Cancel",
  "common.siteLanguage": "Site language",
  "common.language": "Language",
  "common.language.help":
    "The language this article is written in. Leave on Site language to use the one in the site profile.",
  "common.confirm": "Confirm",
  "common.discard.title": "Discard what you typed?",
  "common.discard.body": "It has not been saved.",
  "common.discard.keep": "Keep editing",
  "common.discard.confirm": "Discard",
  "common.retry": "Retry",
  "common.undo": "Undo",
  "common.dismiss": "Dismiss",
  "common.copy": "Copy",
  "common.copied": "Copied",
  "common.copyFailed": "Could not copy",
  "common.loading": "Loading",
  "common.more": "More actions",
  "common.optional": "optional",
  "common.required": "required",
  "common.showPanel": "Show panel",
  "common.hidePanel": "Hide panel",

  "table.sortAscending": "sorted ascending",
  "table.sortDescending": "sorted descending",
  "table.loading": "Loading rows",
  "table.rowActions": "Actions for {name}",

  "pagination.label": "Pagination",
  "pagination.previous": "Previous",
  "pagination.next": "Next",
  "pagination.page": "Page {page}",
  "pagination.status": "Page {page} of {pages}",
  "pagination.range": "{from} to {to} of {total}",

  "file.drop": "Drop files here or {browse}",
  "file.browse": "choose files",
  "file.limits": "{types}. Up to {size} each.",
  "file.tooLarge": "{name} is larger than {size}.",
  "file.wrongType": "{name} is not an accepted type.",
  "file.uploaded": "Uploaded",
  "file.failed": "Failed",
  "file.uploading": "Uploading",

  "diff.inserted": "Added",
  "diff.deleted": "Removed",
  "diff.summary": "{inserted} words added, {deleted} words removed",
  "diff.noChanges": "No changes",

  "job.status.queued": "Waiting to start",
  "job.status.running": "In progress",
  "job.status.succeeded": "Done",
  "job.status.failed": "Failed",
  "job.status.cancelled": "Cancelled",
  "job.step.ai": "AI: {step}",
  "job.step.done": "done",
  "job.step.current": "in progress",
  "job.step.pending": "not started",
  "job.step.failed": "failed",
  "job.step.skipped": "skipped",
  "job.elapsed": "{time} elapsed",
  "job.took": "Took {time}",
  "job.attempt": "Attempt {attempt} of {max}",
  "job.queuedLong": "Still waiting. If this does not start soon, check that the worker is running.",
  "job.cancel": "Cancel",
  "job.cancelling": "Cancelling",
  "job.retry": "Try again",
  "job.stepsLabel": "Steps",
  "job.loadFailed": "Could not load the progress of this job.",

  "autosave.idle": "No unsaved changes",
  "autosave.dirty": "Unsaved changes",
  "autosave.saving": "Saving",
  "autosave.saved": "Saved {time}",
  "autosave.error": "Not saved. {reason}",
  "autosave.retry": "Save again",

  "leave.title": "Leave without saving?",
  "leave.body": "Your latest changes have not been saved and will be lost.",
  "leave.stay": "Stay on page",
  "leave.leave": "Leave page",

  "toast.region": "Notifications",

  "apiError.network_error": "Could not reach the server. Check your connection.",
  "apiError.unauthenticated": "Your session has ended. Sign in again.",
  "apiError.forbidden": "You do not have permission to do that.",
  "apiError.not_found": "That item no longer exists.",
  "apiError.invalid_request": "The request was not accepted. Check the form and try again.",
  "apiError.conflict": "Someone else changed this. Reload to see the latest version.",
  "apiError.push_running":
    "This article is being pushed to WordPress. Try again when the push has ended.",
  "apiError.has_edits":
    "Someone edited this article. To replace those edits, open the draft and choose Try again there.",
  "apiError.already_decided": "Someone else already decided this suggestion.",
  "apiError.too_many_attempts": "Too many attempts. Wait a few minutes, then try again.",
  "apiError.server_error": "The server had a problem. Try again in a moment.",
  "apiError.generic": "Something went wrong ({code}).",

  "time.justNow": "just now",

  // ui forms
  "ui.opensInNewTab": "(opens in a new tab)",
  "ui.charCount": "{count} / {max}",

  // ui data
  "tag.remove": "Remove {name}",
  "table.sortBy": "Sort by {name}",
  "table.details": "Details",
  "table.showDetails": "Show details for {name}",
  "table.hideDetails": "Hide details for {name}",
  "file.results": "Files",
  "file.announce": "{name}: {status}",
  "diff.end": "end of {what}",
  ...ideasMessages,
  ...playbookMessages,
  ...voiceMessages,
  ...draftsMessages,
  ...draftMessages,
  ...publishedMessages,
  ...notificationsMessages,
  ...settingsMessages,
  ...siteHealthMessages,
  ...imagesMessages,
} as const;

export type MessageKey = keyof typeof messages;
