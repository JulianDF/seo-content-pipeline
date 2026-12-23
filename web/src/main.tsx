import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import { createQueryClient } from "./api/queryClient.js";
import { router } from "./app/router.js";
import { applyCachedBrand } from "./brand/brand.js";
import { UI_LOCALE } from "./i18n/t.js";
import { ToastProvider } from "./ui/Toast.js";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/base.css";

document.documentElement.lang = UI_LOCALE;
applyCachedBrand();
const queryClient = createQueryClient();
const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
