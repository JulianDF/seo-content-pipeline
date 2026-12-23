import {
  Activity,
  BookOpenCheck,
  FileText,
  Image,
  Lightbulb,
  type LucideIcon,
  PenLine,
  Send,
  Settings,
} from "lucide-react";
import type { MessageKey } from "../i18n/t.js";

export type NavKey =
  | "ideas"
  | "drafts"
  | "published"
  | "playbook"
  | "styleGuide"
  | "images"
  | "siteHealth"
  | "settings";

export type NavItem = { key: NavKey; to: string; label: MessageKey; icon: LucideIcon };

/** The main navigation, in order. */
export const NAV: NavItem[] = [
  { key: "ideas", to: "/ideas", label: "nav.ideas", icon: Lightbulb },
  { key: "drafts", to: "/drafts", label: "nav.drafts", icon: FileText },
  { key: "published", to: "/published", label: "nav.published", icon: Send },
  { key: "playbook", to: "/playbook", label: "nav.playbook", icon: BookOpenCheck },
  { key: "styleGuide", to: "/style-guide", label: "nav.styleGuide", icon: PenLine },
  { key: "images", to: "/images", label: "nav.images", icon: Image },
  { key: "siteHealth", to: "/site-health", label: "nav.siteHealth", icon: Activity },
  { key: "settings", to: "/settings", label: "nav.settings", icon: Settings },
];
