import { ConfigService } from "@/services/core/config.service";

export const HotFolderEnv = {
  // Boolean string (true/false), default false
  ENABLED: "HOT_FOLDER_ENABLED",
  // Absolute path of the watched folder (inside the container when running in Docker)
  PATH: "HOT_FOLDER_PATH",
  // Number, seconds between two scans
  POLL_INTERVAL_SECONDS: "HOT_FOLDER_POLL_INTERVAL_SECONDS",
  // Number, seconds a file must keep the same size and mtime before it is imported
  SETTLE_SECONDS: "HOT_FOLDER_SETTLE_SECONDS",
  // "delete" (default) or "move" (to the _importati subfolder)
  AFTER_IMPORT: "HOT_FOLDER_AFTER_IMPORT",
} as const;

export const HotFolderDefaults = {
  pollIntervalSeconds: 10,
  settleSeconds: 15,
  afterImport: "delete",
} as const;

export type HotFolderAfterImport = "delete" | "move";

export interface HotFolderConfig {
  enabled: boolean;
  path: string | null;
  pollIntervalMs: number;
  settleMs: number;
  afterImport: HotFolderAfterImport;
}

/**
 * Reads the hot folder configuration from environment variables.
 * Invalid values fall back to the defaults and are reported in `warnings`.
 */
export function loadHotFolderConfig(configService: ConfigService): { config: HotFolderConfig; warnings: string[] } {
  const warnings: string[] = [];

  const readSeconds = (key: string, defaultValue: number, allowZero: boolean) => {
    const raw = configService.get<string>(key);
    if (raw === undefined) return defaultValue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
      warnings.push(`Invalid ${key}="${raw}", using default ${defaultValue}`);
      return defaultValue;
    }
    return value;
  };

  const rawAfterImport = configService.get<string>(HotFolderEnv.AFTER_IMPORT)?.trim().toLowerCase();
  let afterImport: HotFolderAfterImport = HotFolderDefaults.afterImport;
  if (rawAfterImport === "delete" || rawAfterImport === "move") {
    afterImport = rawAfterImport;
  } else if (rawAfterImport !== undefined) {
    warnings.push(`Invalid ${HotFolderEnv.AFTER_IMPORT}="${rawAfterImport}", using default "${afterImport}"`);
  }

  const path = configService.get<string>(HotFolderEnv.PATH)?.trim();

  return {
    config: {
      enabled: configService.get<string>(HotFolderEnv.ENABLED, "false")?.trim().toLowerCase() === "true",
      path: path?.length ? path : null,
      pollIntervalMs:
        readSeconds(HotFolderEnv.POLL_INTERVAL_SECONDS, HotFolderDefaults.pollIntervalSeconds, false) * 1000,
      settleMs: readSeconds(HotFolderEnv.SETTLE_SECONDS, HotFolderDefaults.settleSeconds, true) * 1000,
      afterImport,
    },
    warnings,
  };
}
