import { useNavigate } from "react-router-dom";
import { t } from "../i18n/t.js";
import { Button } from "../ui/Button.js";
import { EmptyState } from "../ui/EmptyState.js";
import { Page } from "./Page.js";

export function NotFoundPage() {
  const navigate = useNavigate();
  return (
    <Page title={t("notFound.title")} hideHeader>
      <EmptyState
        as="h2"
        title={t("notFound.title")}
        action={
          <Button variant="primary" onClick={() => navigate("/ideas")}>
            {t("notFound.action")}
          </Button>
        }
      >
        {t("notFound.body")}
      </EmptyState>
    </Page>
  );
}
