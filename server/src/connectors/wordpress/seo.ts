import type { SeoPlugin } from "@scp/shared/site-profile";
import type { WordPressClient } from "./client.js";
import { WordPressError } from "./client.js";

export type SeoFields = {
  title: string;
  description: string;
  /** The article's target keyword, written as the plugin's focus keyphrase. */
  focusKeyword?: string;
};

/** `warnings` lists fields that were not stored although the title and description were. */
export type SeoWriteResult =
  { written: true; warnings?: string[] } | { written: false; reason: string };

export type SeoDetection = {
  /** The plugin's REST namespace is present. */
  installed: boolean;
  /** The plugin's SEO fields can be written through the REST API as installed. */
  writable: boolean;
};

/** Writes a post's SEO title and meta description through a specific SEO plugin. */
export interface SeoAdapter {
  name: SeoPlugin;
  detect(client: WordPressClient): Promise<SeoDetection>;
  write(client: WordPressClient, postId: number, fields: SeoFields): Promise<SeoWriteResult>;
}

/** Yoast SEO registers these as post meta with `show_in_rest`, so core `meta` writes work. */
export const YOAST_TITLE_KEY = "_yoast_wpseo_title";
export const YOAST_DESCRIPTION_KEY = "_yoast_wpseo_metadesc";
export const YOAST_FOCUS_KEYWORD_KEY = "_yoast_wpseo_focuskw";

export const yoastAdapter: SeoAdapter = {
  name: "yoast",

  async detect(client) {
    const index = await client.getIndex();
    const installed = index.namespaces.includes("yoast/v1");
    if (!installed) return { installed: false, writable: false };
    // The meta keys are only listed on a post. With no posts yet, trust the namespace.
    const { posts } = await client.listPosts({ status: "any", perPage: 1, context: "edit" });
    const first = posts[0];
    if (!first) return { installed, writable: true };
    return {
      installed,
      writable: YOAST_TITLE_KEY in first.meta && YOAST_DESCRIPTION_KEY in first.meta,
    };
  },

  async write(client, postId, fields) {
    const detection = await this.detect(client);
    if (!detection.installed) {
      return { written: false, reason: "Yoast SEO was not found on the connected site." };
    }
    if (!detection.writable) {
      return {
        written: false,
        reason:
          "This Yoast version does not expose its SEO fields in the REST API. Copy them into the Yoast box by hand.",
      };
    }
    const hasTitleOrDescription = fields.title !== "" || fields.description !== "";
    if (hasTitleOrDescription) {
      let post: Awaited<ReturnType<WordPressClient["updatePost"]>>;
      try {
        post = await client.updatePost(postId, {
          meta: { [YOAST_TITLE_KEY]: fields.title, [YOAST_DESCRIPTION_KEY]: fields.description },
        });
      } catch (err) {
        if (err instanceof WordPressError) {
          return { written: false, reason: `Yoast fields were not saved: ${err.message}` };
        }
        throw err;
      }
      // Read the values back. WordPress silently drops meta it does not know about.
      if (
        post.meta[YOAST_TITLE_KEY] !== fields.title ||
        post.meta[YOAST_DESCRIPTION_KEY] !== fields.description
      ) {
        return {
          written: false,
          reason:
            "WordPress accepted the request but did not store the Yoast fields. Copy them into the Yoast box by hand.",
        };
      }
    }
    const warnings: string[] = [];
    const keyword = fields.focusKeyword?.trim() ?? "";
    if (keyword !== "") {
      // A separate request: if this key is not registered for REST on the site, the title and
      // description above are still stored, and the keyword is reported instead of dropped.
      try {
        const post = await client.updatePost(postId, {
          meta: { [YOAST_FOCUS_KEYWORD_KEY]: keyword },
        });
        if (post.meta[YOAST_FOCUS_KEYWORD_KEY] !== keyword) {
          warnings.push(
            `WordPress did not store the Yoast focus keyphrase "${keyword}" (the field is not writable through the REST API on this site). Enter it in the Yoast box by hand.`,
          );
        }
      } catch (err) {
        if (!(err instanceof WordPressError)) throw err;
        warnings.push(
          `The Yoast focus keyphrase "${keyword}" was not saved: ${err.message} Enter it in the Yoast box by hand.`,
        );
      }
    }
    return { written: true, ...(warnings.length > 0 ? { warnings } : {}) };
  },
};

export const noneAdapter: SeoAdapter = {
  name: "none",
  async detect() {
    return { installed: false, writable: false };
  },
  async write() {
    return {
      written: false,
      reason:
        "No SEO plugin is selected in the site profile. Copy the SEO title, description and focus keyword by hand.",
    };
  },
};

const ADAPTERS: Record<SeoPlugin, SeoAdapter> = { none: noneAdapter, yoast: yoastAdapter };

export function getSeoAdapter(plugin: SeoPlugin): SeoAdapter {
  return ADAPTERS[plugin];
}
