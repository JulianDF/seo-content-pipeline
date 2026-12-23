import { lazy, Suspense } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { t } from "../../i18n/t.js";
import { Page } from "../../shell/Page.js";
import { Spinner } from "../../ui/Spinner.js";
import { AdminOnly, useIsAdmin } from "./common.js";
import s from "./index.module.css";
import { SetupChecklist } from "./SetupChecklist.js";

export { SetupChecklist } from "./SetupChecklist.js";

const Site = lazy(() => import("./sections/Site.js"));
const Models = lazy(() => import("./sections/Models.js"));
const Usage = lazy(() => import("./sections/Usage.js"));
const WordPress = lazy(() => import("./sections/WordPress.js"));
const Audience = lazy(() => import("./sections/Audience.js"));
const Performance = lazy(() => import("./sections/Performance.js"));
const Writing = lazy(() => import("./sections/Writing.js"));
const Schedules = lazy(() => import("./sections/Schedules.js"));
const Notifications = lazy(() => import("./sections/Notifications.js"));
const Users = lazy(() => import("./sections/Users.js"));
const Activity = lazy(() => import("./sections/Activity.js"));
const Backup = lazy(() => import("./sections/Backup.js"));
const Brand = lazy(() => import("./sections/Brand.js"));

/*
 * The sections, in navigation order. `adminOnly` sections need endpoints only admins may call;
 * editors do not see them. A Brand kit section (path "brand") is added here later by another
 * engineer: add an entry and its lazy import, nothing else changes.
 */
const SECTIONS = [
  { path: "site", label: "settings.nav.site", adminOnly: false, Component: Site },
  { path: "models", label: "settings.nav.models", adminOnly: true, Component: Models },
  { path: "usage", label: "settings.nav.usage", adminOnly: true, Component: Usage },
  { path: "wordpress", label: "settings.nav.wordpress", adminOnly: false, Component: WordPress },
  { path: "audience", label: "settings.nav.audience", adminOnly: false, Component: Audience },
  {
    path: "performance",
    label: "settings.nav.performance",
    adminOnly: false,
    Component: Performance,
  },
  { path: "writing", label: "settings.nav.writing", adminOnly: true, Component: Writing },
  { path: "schedules", label: "settings.nav.schedules", adminOnly: true, Component: Schedules },
  {
    path: "notifications",
    label: "settings.nav.notifications",
    adminOnly: true,
    Component: Notifications,
  },
  { path: "brand", label: "settings.nav.brand", adminOnly: true, Component: Brand },
  { path: "users", label: "settings.nav.users", adminOnly: true, Component: Users },
  { path: "activity", label: "settings.nav.activity", adminOnly: false, Component: Activity },
  { path: "backup", label: "settings.nav.backup", adminOnly: true, Component: Backup },
] as const;

export default function SettingsPage() {
  const admin = useIsAdmin();
  const location = useLocation();
  const onLanding = location.pathname.replace(/\/+$/, "") === "/settings/site";
  const visible = SECTIONS.filter((x) => admin || !x.adminOnly);
  return (
    <Page title={t("page.settings.title")} description={t("settings.description")}>
      <div className={s.layout}>
        <nav className={s.nav} aria-label={t("settings.nav.label")}>
          <ul className={s.navList}>
            {visible.map((x) => (
              <li key={x.path}>
                <NavLink to={`/settings/${x.path}`} className={s.navLink}>
                  {t(x.label)}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className={s.content}>
          <SetupChecklist compact={!onLanding} />
          <Suspense
            fallback={
              <div className={s.fallback}>
                <Spinner />
              </div>
            }
          >
            <Routes>
              <Route index element={<Navigate to="site" replace />} />
              {SECTIONS.map(({ path, adminOnly, Component }) => (
                <Route
                  key={path}
                  path={path}
                  element={adminOnly && !admin ? <AdminOnly /> : <Component />}
                />
              ))}
              <Route path="*" element={<Navigate to="site" replace />} />
            </Routes>
          </Suspense>
        </div>
      </div>
    </Page>
  );
}
