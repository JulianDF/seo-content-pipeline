import { lazy, Suspense, useEffect, useRef } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { UnsavedProvider } from "../../hooks/useUnsaved.js";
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
 * The sections, grouped, in navigation order. `adminOnly` sections need endpoints only admins
 * may call; editors do not see them, and a group with nothing to show is left out.
 */
const GROUPS = [
  {
    id: "site",
    label: "settings.nav.group.site",
    sections: [
      { path: "site", label: "settings.nav.site", adminOnly: false, Component: Site },
      { path: "brand", label: "settings.nav.brand", adminOnly: true, Component: Brand },
    ],
  },
  {
    id: "connections",
    label: "settings.nav.group.connections",
    sections: [
      {
        path: "wordpress",
        label: "settings.nav.wordpress",
        adminOnly: false,
        Component: WordPress,
      },
      {
        path: "performance",
        label: "settings.nav.performance",
        adminOnly: false,
        Component: Performance,
      },
      { path: "audience", label: "settings.nav.audience", adminOnly: false, Component: Audience },
      { path: "models", label: "settings.nav.models", adminOnly: true, Component: Models },
    ],
  },
  {
    id: "automation",
    label: "settings.nav.group.automation",
    sections: [
      { path: "writing", label: "settings.nav.writing", adminOnly: true, Component: Writing },
      { path: "schedules", label: "settings.nav.schedules", adminOnly: true, Component: Schedules },
      {
        path: "notifications",
        label: "settings.nav.notifications",
        adminOnly: true,
        Component: Notifications,
      },
    ],
  },
  {
    id: "admin",
    label: "settings.nav.group.admin",
    sections: [
      { path: "users", label: "settings.nav.users", adminOnly: true, Component: Users },
      { path: "usage", label: "settings.nav.usage", adminOnly: true, Component: Usage },
      { path: "activity", label: "settings.nav.activity", adminOnly: false, Component: Activity },
      { path: "backup", label: "settings.nav.backup", adminOnly: true, Component: Backup },
    ],
  },
] as const;

const SECTIONS = GROUPS.flatMap((g) => [...g.sections]);

/** On narrow screens the groups sit in one scrolling row: keep the current section in view. */
function useRevealCurrent(path: string) {
  const ref = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs again when the path changes.
  useEffect(() => {
    const nav = ref.current;
    const current = nav?.querySelector('[aria-current="page"]');
    if (!nav || !current) return;
    const box = nav.getBoundingClientRect();
    const item = current.getBoundingClientRect();
    // Horizontal only, so the page itself never jumps. Works in both text directions.
    if (item.left < box.left || item.right > box.right) {
      nav.scrollLeft += item.left - box.left - (box.width - item.width) / 2;
    }
  }, [path]);
  return ref;
}

export default function SettingsPage() {
  const admin = useIsAdmin();
  const location = useLocation();
  const onLanding = location.pathname.replace(/\/+$/, "") === "/settings/site";
  const groups = GROUPS.map((g) => ({
    ...g,
    visible: g.sections.filter((x) => admin || !x.adminOnly),
  })).filter((g) => g.visible.length > 0);
  const navRef = useRevealCurrent(location.pathname);
  return (
    <Page title={t("page.settings.title")} description={t("settings.description")}>
      <UnsavedProvider>
        <div className={s.layout}>
          <nav ref={navRef} className={s.nav} aria-label={t("settings.nav.label")}>
            {groups.map((g) => (
              <div key={g.id} className={s.navGroup}>
                <h2 className={s.navHeading} id={`settings-nav-${g.id}`}>
                  {t(g.label)}
                </h2>
                <ul className={s.navList} aria-labelledby={`settings-nav-${g.id}`}>
                  {g.visible.map((x) => (
                    <li key={x.path}>
                      <NavLink to={`/settings/${x.path}`} className={s.navLink}>
                        {t(x.label)}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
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
      </UnsavedProvider>
    </Page>
  );
}
