/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** Sentry DSN baked in at build time (CI: the SENTRY_DSN secret). */
  readonly MAIN_VITE_SENTRY_DSN?: string
  /** The backend project's DSN (CI: SENTRY_BACKEND_DSN); falls back to MAIN_VITE_SENTRY_DSN. */
  readonly MAIN_VITE_SENTRY_BACKEND_DSN?: string
}
