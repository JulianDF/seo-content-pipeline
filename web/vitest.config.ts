import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // jsdom gives the paste cleaner a DOMParser and the API client a window.location.
    environment: "jsdom",
  },
});
