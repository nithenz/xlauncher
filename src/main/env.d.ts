/** Filled in when the app is built. See buildInfo in electron.vite.config.ts. */
declare const __BUILD__: { label: string; commit?: string };

interface ImportMetaEnv {
  readonly MAIN_VITE_AZURE_CLIENT_ID?: string;
}
