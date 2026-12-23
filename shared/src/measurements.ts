/**
 * Measurements of an article, computed by code. They are facts for the AI editor and for the
 * person who reviews the article: counts and lists, never pass or fail. Models count words,
 * characters and links poorly, so these numbers come from here, not from a model.
 */

export type HeadingMeasure = { level: number; text: string };

export type LinkMeasure = { url: string; text: string; section_key: string };

/** A link that was not shown to load, with the reason. */
export type UnverifiedLink = { url: string; reason: string };

export type ImageMissingAlt = { image_id: string | null; slot: string; src: string | null };

/** Where the target keyword appears, by the app's language-aware matcher. */
export type KeywordMeasure = {
  keyword: string;
  in_title: boolean;
  in_meta_title: boolean;
  in_meta_description: boolean;
  in_slug: boolean;
  in_introduction: boolean;
  /** Subheadings that contain it. */
  headings_with_keyword: number;
  /** Matches of the exact phrase in the body text. */
  occurrences: number;
  /**
   * Close matches: a sentence (or heading, or title) that has every content word of the keyword,
   * in any order. Absent in measurements stored before these were added.
   */
  close_in_title?: boolean;
  close_in_introduction?: boolean;
  /** Body sentences with all the keyword's words. */
  close_occurrences?: number;
  /** Subheadings with all the keyword's words. */
  close_headings_with_keyword?: number;
  /** The longest run of the keyword's words, in order, that the body uses (2 or more words, shorter than the keyword); null when none. */
  longest_subphrase?: string | null;
  /** Body matches of that sub-phrase. */
  longest_subphrase_occurrences?: number;
};

export type Measurements = {
  /** The article revision and version the numbers were taken from. */
  revision: number;
  version_id: string | null;
  computed_at: string;
  language: string;
  /** Words of the article without its sources list. The one length compared with the requested length. */
  words: number;
  /** The plan's target length, a guide. Null without a plan. */
  target_words: number | null;
  /** The length the brief asked for, or null. */
  requested_words: number | null;
  /** Characters (grapheme clusters). */
  title_chars: number;
  meta_title_chars: number;
  meta_description_chars: number;
  /** Characters of the excerpt (grapheme clusters); 0 when there is none. */
  excerpt_chars: number;
  slug: string;
  slug_words: number;
  headings: HeadingMeasure[];
  /** h1 elements in the body (the theme adds the title as h1). */
  h1_in_body: number;
  paragraphs: number;
  /** Words of the longest paragraph. */
  longest_paragraph_words: number;
  keyword: KeywordMeasure | null;
  /** External links in the body of the article, not counting the sources list. */
  external_links: {
    total: number;
    by_host: { host: string; count: number }[];
    links: LinkMeasure[];
  };
  /**
   * The sources list at the end of the article (the last section, under the heading the writer
   * gave it). `heading` is null when the article has none; its links are not counted above.
   */
  sources_list: {
    heading: string | null;
    total: number;
    links: LinkMeasure[];
    /** Words of the list itself, not counted in `words`. Absent in measurements stored before it was added. */
    words?: number;
  };
  internal_links: { total: number; links: LinkMeasure[] };
  /** Links the editor's notes asked for, and whether the text has them. */
  requested_links: { url: string; title: string; present: boolean }[];
  /** Planned sections whose heading the text no longer has (matched by shared words). */
  planned_headings_missing: string[];
  images: { total: number; missing_alt: ImageMissingAlt[] };
  /** Links that are not a verified source or a known page of the site and did not load. */
  unverified_links: UnverifiedLink[];
};
