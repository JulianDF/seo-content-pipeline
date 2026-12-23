import { type AuthUserDto, authResponseSchema } from "@scp/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { ApiError, api, setUnauthenticatedHandler } from "../api/client.js";
import { qk } from "../api/keys.js";
import { t } from "../i18n/t.js";
import { Button } from "../ui/Button.js";
import { EmptyState } from "../ui/EmptyState.js";
import { Spinner } from "../ui/Spinner.js";
import s from "./auth.module.css";

export function useMe() {
  return useQuery({
    queryKey: qk.auth.me(),
    retry: false,
    staleTime: 60_000,
    queryFn: async (): Promise<AuthUserDto | null> => {
      try {
        return (await api.get("/api/auth/me", authResponseSchema)).user;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
  });
}

const UserContext = createContext<AuthUserDto | null>(null);

/** The signed-in user. Only valid inside the authenticated part of the app. */
export function useCurrentUser(): AuthUserDto {
  const user = useContext(UserContext);
  if (!user) throw new Error("useCurrentUser must be used inside RequireAuth");
  return user;
}

/** Sends any 401 from the API back to the login page, remembering where the user was. */
export function useUnauthenticatedRedirect(): void {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    setUnauthenticatedHandler(() => {
      qc.setQueryData(qk.auth.me(), null);
      if (location.pathname !== "/login") {
        navigate("/login", { replace: true, state: { from: location.pathname + location.search } });
      }
    });
    return () => setUnauthenticatedHandler(undefined);
  }, [qc, navigate, location]);
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe();
  const location = useLocation();
  useUnauthenticatedRedirect();
  if (me.isPending) {
    return (
      <div className={s.center}>
        <Spinner size="lg" />
      </div>
    );
  }
  if (me.isError) {
    return (
      <div className={s.center}>
        <EmptyState
          title={t("auth.unreachable.title")}
          action={
            <Button variant="primary" onClick={() => void me.refetch()}>
              {t("auth.unreachable.retry")}
            </Button>
          }
        >
          {t("auth.unreachable.body")}
        </EmptyState>
      </div>
    );
  }
  if (!me.data) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  return <UserContext.Provider value={me.data}>{children}</UserContext.Provider>;
}
