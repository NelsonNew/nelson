import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App";
import "./styles.css";

// autoUpdate (vite.config.ts): pull a new app shell as soon as one is built;
// offline the last cached shell + brief still render (M3 verification step 3).
registerSW({ immediate: true });

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
