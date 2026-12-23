import { useQueryClient } from "@tanstack/react-query";
import { ChevronsUpDown, LogOut, Monitor, Moon, Sun } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client.js";
import { qk } from "../api/keys.js";
import { useCurrentUser } from "../auth/auth.js";
import { type ThemeChoice, useTheme } from "../hooks/useTheme.js";
import { t } from "../i18n/t.js";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/Menu.js";
import s from "./UserMenu.module.css";

export function UserMenu() {
  const user = useCurrentUser();
  const [theme, setTheme] = useTheme();
  const qc = useQueryClient();
  const navigate = useNavigate();

  async function logout() {
    try {
      await api.send("POST", "/api/auth/logout");
    } finally {
      qc.clear();
      qc.setQueryData(qk.auth.me(), null);
      navigate("/login", { replace: true });
    }
  }

  const role = user.role === "admin" ? t("user.role.admin") : t("user.role.editor");
  return (
    <Menu>
      <MenuTrigger>
        <button
          type="button"
          className={s.trigger}
          aria-label={t("user.menu", { name: user.username })}
        >
          <span className={s.avatar} aria-hidden="true">
            {user.username.charAt(0).toUpperCase()}
          </span>
          <span className={s.who}>
            <span className={s.name}>{user.username}</span>
            <span className={s.role}>{role}</span>
          </span>
          <ChevronsUpDown className={s.chevron} aria-hidden="true" />
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="start" className={s.content}>
        <MenuLabel>{t("user.theme")}</MenuLabel>
        <MenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as ThemeChoice)}>
          <MenuRadioItem value="system">
            <Monitor className={s.itemIcon} aria-hidden="true" />
            {t("user.theme.system")}
          </MenuRadioItem>
          <MenuRadioItem value="light">
            <Sun className={s.itemIcon} aria-hidden="true" />
            {t("user.theme.light")}
          </MenuRadioItem>
          <MenuRadioItem value="dark">
            <Moon className={s.itemIcon} aria-hidden="true" />
            {t("user.theme.dark")}
          </MenuRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem icon={<LogOut />} onSelect={() => void logout()}>
          {t("user.logout")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
