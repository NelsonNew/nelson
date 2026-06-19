// Design-system entry for /design-sync (claude.ai/design). The public
// presentational surface of the nelson dashboard — the components the design
// agent should build new screens from. NOT imported by the app itself (the app
// renders these directly); this barrel exists only so the converter
// (cfg.entry in .design-sync/config.json) can bundle them into _ds_bundle.js.
export { ReadinessGauge } from "./src/components/ReadinessGauge";
export { CreditGauge } from "./src/components/CreditGauge";
export { BriefView } from "./src/components/BriefView";
export { ErrorBanner, RetryButton } from "./src/components/ErrorBanner";
