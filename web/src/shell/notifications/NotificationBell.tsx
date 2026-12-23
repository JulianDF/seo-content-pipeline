import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { formatRelative, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { cx } from "../../ui/cx.js";
import { IconButton } from "../../ui/IconButton.js";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/Popover.js";
import { Skeleton } from "../../ui/Skeleton.js";
import {
  linkPath,
  type NotificationRow,
  useNotificationList,
  useUnreadNotifications,
} from "./api.js";
import s from "./NotificationBell.module.css";

function Row({ n, onOpen }: { n: NotificationRow; onOpen: (n: NotificationRow) => void }) {
  return (
    <li>
      <Link
        to={linkPath(n.link, n.kind)}
        className={cx(s.item, n.read && s.read)}
        onClick={() => onOpen(n)}
      >
        <span className={s.itemTitle}>
          {!n.read && (
            <>
              <span className={s.dot} aria-hidden="true" />
              <span className="visually-hidden">{t("notifications.unread")}: </span>
            </>
          )}
          <span className={s.titleText}>{n.title}</span>
        </span>
        <span className={s.body}>{n.body}</span>
        <time className={s.time} dateTime={n.created_at}>
          {formatRelative(n.created_at)}
        </time>
      </Link>
    </li>
  );
}

/**
 * The bell with an unread count, and a popover list. Quiet: no toasts, no sound. The count is
 * polled every minute and refreshed when the window gets focus.
 */
export function NotificationBell({ placement }: { placement: "rail" | "bar" }) {
  const [open, setOpen] = useState(false);
  const unread = useUnreadNotifications();
  const list = useNotificationList(open);
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const count = unread.data?.unread_count ?? 0;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.notifications.all() });
  };
  const markOne = useMutation({
    mutationFn: (id: string) => api.send("POST", `/api/notifications/${id}/read`),
    onSuccess: refresh,
    onError: (err) => showError(err, { title: t("notifications.markFailed") }),
  });
  const markAll = useMutation({
    mutationFn: () => api.send("POST", "/api/notifications/read-all"),
    onSuccess: refresh,
    onError: (err) => showError(err, { title: t("notifications.markFailed") }),
  });

  const items = list.data?.items ?? [];
  const unreadItems = items.filter((n) => !n.read);
  const readItems = items.filter((n) => n.read);

  return (
    <div className={cx(s.wrap, placement === "bar" ? s.bar : s.rail)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger>
          <IconButton
            label={count > 0 ? t("notifications.bellUnread", { count }) : t("notifications.bell")}
            icon={<Bell aria-hidden="true" />}
            aria-expanded={open}
          />
        </PopoverTrigger>
        <PopoverContent
          className={s.content}
          align={placement === "bar" ? "end" : "start"}
          side={placement === "bar" ? "bottom" : "right"}
          aria-label={t("notifications.title")}
        >
          <div className={s.head}>
            <h2 className={s.heading}>{t("notifications.title")}</h2>
            <Button
              variant="quiet"
              size="sm"
              disabled={count === 0 || markAll.isPending}
              onClick={() => markAll.mutate()}
            >
              {t("notifications.markAll")}
            </Button>
          </div>
          <div className={s.scroll}>
            {list.isPending ? (
              <div className={s.state}>
                <Skeleton lines={3} />
              </div>
            ) : list.isError ? (
              <div className={s.state}>
                <strong>{t("notifications.loadFailed")}</strong>
                <Button variant="quiet" size="sm" onClick={() => void list.refetch()}>
                  {t("common.retry")}
                </Button>
              </div>
            ) : items.length === 0 ? (
              <div className={s.state}>
                <strong>{t("notifications.empty")}</strong>
                {t("notifications.emptyHelp")}
              </div>
            ) : (
              <>
                {unreadItems.length > 0 && (
                  <ul className={s.list}>
                    {unreadItems.map((n) => (
                      <Row
                        key={n.id}
                        n={n}
                        onOpen={(x) => {
                          markOne.mutate(x.id);
                          setOpen(false);
                        }}
                      />
                    ))}
                  </ul>
                )}
                {readItems.length > 0 && (
                  <>
                    {unreadItems.length > 0 && (
                      <p className={s.group}>{t("notifications.earlier")}</p>
                    )}
                    <ul className={s.list}>
                      {readItems.map((n) => (
                        <Row key={n.id} n={n} onOpen={() => setOpen(false)} />
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {count > 0 && (
        <span className={cx(s.badge, "num")} aria-hidden="true">
          {count > 99 ? "99+" : count}
        </span>
      )}
    </div>
  );
}
