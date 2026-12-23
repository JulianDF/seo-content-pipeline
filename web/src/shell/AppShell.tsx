import { Menu as MenuIcon, X } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useNavCounts } from "../api/navCounts.js";
import { NAV } from "../app/nav.js";
import { useBrand } from "../brand/useBrand.js";
import { t } from "../i18n/t.js";
import { IconButton } from "../ui/IconButton.js";
import { Spinner } from "../ui/Spinner.js";
import { TooltipProvider } from "../ui/Tooltip.js";
import s from "./AppShell.module.css";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { Logo } from "./Logo.js";
import { NotificationBell } from "./notifications/NotificationBell.js";
import { UserMenu } from "./UserMenu.js";

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const counts = useNavCounts();
  return (
    <nav aria-label={t("nav.label")} className={s.nav}>
      <ul className={s.navList}>
        {NAV.map((item) => {
          const Icon = item.icon;
          const count = counts[item.key];
          const label = t(item.label);
          return (
            <li key={item.key}>
              <NavLink to={item.to} className={s.navLink} onClick={onNavigate} title={label}>
                <Icon className={s.navIcon} aria-hidden="true" />
                <span className={s.navLabel}>{label}</span>
                {count !== undefined && count > 0 && (
                  <span className={s.count}>
                    <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
                    <span className="visually-hidden">, {t("nav.count", { count })}</span>
                  </span>
                )}
              </NavLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The authenticated frame: a rail with the logo, navigation and user menu, and a main column
 * that scrolls. Widths: rail with labels from 64rem, icon rail from 40rem, drawer below.
 */
export function AppShell() {
  const brand = useBrand();
  const location = useLocation();
  const drawer = useRef<HTMLDialogElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = drawer.current;
    if (!el) return;
    if (drawerOpen && !el.open) el.showModal();
    if (!drawerOpen && el.open) el.close();
  }, [drawerOpen]);

  // New page: scroll the main column to the top and close the drawer.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on path change only
  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
    setDrawerOpen(false);
  }, [location.pathname]);

  return (
    <TooltipProvider>
      <a className="skip-link" href="#main">
        {t("app.skipToContent")}
      </a>
      <div className={s.shell}>
        <header className={s.mobileBar}>
          <IconButton
            label={t("nav.openMenu")}
            icon={<MenuIcon />}
            onClick={() => setDrawerOpen(true)}
            aria-expanded={drawerOpen}
          />
          <Logo brand={brand} />
          <NotificationBell placement="bar" />
        </header>

        <aside className={s.rail}>
          <div className={s.logo}>
            <span className={s.logoFull}>
              <Logo brand={brand} />
            </span>
            <span className={s.logoCompact}>
              <Logo brand={brand} compact />
            </span>
          </div>
          <Navigation />
          <div className={s.railFoot}>
            <NotificationBell placement="rail" />
            <UserMenu />
          </div>
        </aside>

        {/* biome-ignore lint/a11y/useKeyWithClickEvents: backdrop click; Esc is handled by the native cancel event */}
        <dialog
          ref={drawer}
          className={s.drawer}
          aria-label={t("nav.label")}
          onCancel={(e) => {
            e.preventDefault();
            setDrawerOpen(false);
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div className={s.drawerInner}>
            <div className={s.drawerHead}>
              <Logo brand={brand} />
              <IconButton
                label={t("nav.closeMenu")}
                icon={<X />}
                onClick={() => setDrawerOpen(false)}
              />
            </div>
            {drawerOpen && <Navigation onNavigate={() => setDrawerOpen(false)} />}
            <div className={s.railFoot}>{drawerOpen && <UserMenu />}</div>
          </div>
        </dialog>

        <main id="main" ref={main} className={s.main} tabIndex={-1}>
          <ErrorBoundary resetKey={location.pathname}>
            <Suspense
              fallback={
                <div className={s.loading}>
                  <Spinner />
                </div>
              }
            >
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </TooltipProvider>
  );
}
