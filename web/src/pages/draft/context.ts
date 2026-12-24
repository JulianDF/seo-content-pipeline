import { createContext, type RefObject, useContext } from "react";
import type { ArticleDetail } from "./api.js";
import type { ArticleEditorHandle, CaretContext } from "./editor/ArticleEditor.js";
import type { DraftFields } from "./localCopy.js";
import type { PushWatch } from "./usePush.js";

/** Where the Images tab should land: an image that needs attention (alt text first). */
export type ImageFocus = {
  imageId: string | null;
  slot: string;
  src: string | null;
  /** Changes on every request, so asking for the same image twice still scrolls. */
  nonce: number;
};

export type RewritePrefill = { sectionKey: string | null; instruction?: string };

/** The select value for a rewrite of the whole article. */
export const WHOLE = "__whole__";

/**
 * What the person typed or chose in the Rewrite tab. It lives with the open draft, so switching
 * tabs, opening History or reloading the text does not lose it.
 */
export type RewriteInput = {
  /** A section key or WHOLE. Null until chosen: the tab then follows the caret. */
  target: string | null;
  followCaret: boolean;
  instruction: string;
  quote: string | null;
  adding: boolean;
  commentSection: string | null;
  commentBody: string;
  commentQuote: string | null;
};

export const EMPTY_REWRITE_INPUT: RewriteInput = {
  target: null,
  followCaret: true,
  instruction: "",
  quote: null,
  adding: false,
  commentSection: null,
  commentBody: "",
  commentQuote: null,
};

export type DraftContextValue = {
  detail: ArticleDetail;
  articleId: string;
  /** The article revision this editor last saved on (newer than detail after a save). */
  revision: () => number;
  /** The article can be changed now: its status allows it and no push is running. */
  editable: boolean;
  /** The push to WordPress. While `push.locked`, nothing about the article may change. */
  push: PushWatch;
  /** True when the text has unsaved changes. */
  dirty: boolean;
  editor: RefObject<ArticleEditorHandle | null>;
  fields: DraftFields;
  setFields: (patch: Partial<DraftFields>) => void;
  /** Saves pending changes. Shows a message and resolves false when that failed. */
  ensureSaved: () => Promise<boolean>;
  /** Reloads the article from the server into a fresh editor, keeping the caret's place. False when it could not be loaded. */
  reload: () => Promise<boolean>;
  caret: () => CaretContext | null;
  /** Section key the caret is in, or null. */
  currentSection: string | null;
  /** Scrolls to a section (and quote) and highlights it. */
  reveal: (sectionKey: string, quote?: string) => void;
  openRewrite: (prefill: RewritePrefill) => void;
  rewriteInput: RewriteInput;
  setRewriteInput: (patch: Partial<RewriteInput>) => void;
  imageFocus: ImageFocus | null;
  /** Opens the Images tab, at one image when given. */
  showImages: (target: Omit<ImageFocus, "nonce"> | null) => void;
  /** Current editor HTML (unsaved edits included). */
  html: () => string;
  /** Selected text in the article, when the selection sits inside one section. */
  selectedQuote: () => string | null;
  /** True when the narrow overlay panel should close after jumping to the text. */
  closePanelIfOverlay: () => void;
};

export const DraftContext = createContext<DraftContextValue | null>(null);

export function useDraft(): DraftContextValue {
  const v = useContext(DraftContext);
  if (!v) throw new Error("useDraft outside DraftContext");
  return v;
}
