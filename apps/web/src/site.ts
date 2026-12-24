/// <reference types="vite/client" />

// Only the dedicated staging build may redirect a hosted sign-in away from production.
export const siteOrigin =
  import.meta.env.MODE === "staging" ? "https://staging.hypo.graycard.app" : "https://hypo.graycard.app";
