import { createBrowserRouter, Navigate, useRouteError } from "react-router-dom";
import { RequireAuth } from "../auth/auth.js";
import { LoginPage } from "../auth/LoginPage.js";
import { AppShell } from "../shell/AppShell.js";
import { ErrorView } from "../shell/ErrorBoundary.js";
import { NotFoundPage } from "../shell/NotFound.js";

/** Lazy route from a page folder's default export. */
function page(load: () => Promise<{ default: React.ComponentType }>) {
  return async () => ({ Component: (await load()).default });
}

/**
 * Shown while a lazy page loads on the first render. Without it React Router warns in the
 * console on every full page load. The shell around it is already visible.
 */
function PageLoading() {
  return null;
}

function RouteError() {
  return <ErrorView error={useRouteError()} />;
}

/**
 * Routes. Each page lives in web/src/pages/<name>/index.tsx with a default export and is
 * loaded on demand. Adding a page: create the folder, add a route here and, if it belongs in
 * the navigation, an entry in app/nav.ts.
 */
export const router = createBrowserRouter([
  { path: "/login", element: <LoginPage />, errorElement: <RouteError /> },
  {
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Navigate to="/ideas" replace /> },
      {
        path: "ideas",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/ideas/index.js")),
      },
      {
        path: "drafts",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/drafts/index.js")),
      },
      {
        path: "drafts/:id",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/draft/index.js")),
      },
      {
        path: "published",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/published/index.js")),
      },
      {
        path: "playbook",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/playbook/index.js")),
      },
      {
        path: "style-guide",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/voice/index.js")),
      },
      {
        path: "images",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/images/index.js")),
      },
      {
        path: "site-health",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/site-health/index.js")),
      },
      {
        path: "settings/*",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/settings/index.js")),
      },
      {
        path: "styleguide",
        HydrateFallback: PageLoading,
        lazy: page(() => import("../pages/styleguide/index.js")),
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);
