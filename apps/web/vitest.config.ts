import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// Component tests run in jsdom. Kept separate from vite.config.ts so the PWA
// plugin (service worker / virtual modules) is not loaded under the test
// runner. globals:true lets Testing Library auto-register its afterEach
// cleanup between renders.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
  },
});
