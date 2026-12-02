import { ConfigService } from "@/services/core/config.service";
import { loadHotFolderConfig } from "@/services/hot-folder/hot-folder.config";

const configFrom = (env: Record<string, string>) =>
  ({
    get: (key: string, defaultValue?: any) => env[key] ?? defaultValue,
  }) as ConfigService;

describe("loadHotFolderConfig", () => {
  it("is disabled by default with the documented defaults", () => {
    const { config, warnings } = loadHotFolderConfig(configFrom({}));

    expect(config).toEqual({
      enabled: false,
      path: null,
      pollIntervalMs: 10_000,
      settleMs: 15_000,
      afterImport: "delete",
    });
    expect(warnings).toEqual([]);
  });

  it("reads all variables", () => {
    const { config } = loadHotFolderConfig(
      configFrom({
        HOT_FOLDER_ENABLED: "TRUE",
        HOT_FOLDER_PATH: " /app/hotfolder ",
        HOT_FOLDER_POLL_INTERVAL_SECONDS: "5",
        HOT_FOLDER_SETTLE_SECONDS: "0",
        HOT_FOLDER_AFTER_IMPORT: "move",
      }),
    );

    expect(config).toEqual({
      enabled: true,
      path: "/app/hotfolder",
      pollIntervalMs: 5000,
      settleMs: 0,
      afterImport: "move",
    });
  });

  it("falls back to defaults on invalid values and reports them", () => {
    const { config, warnings } = loadHotFolderConfig(
      configFrom({
        HOT_FOLDER_POLL_INTERVAL_SECONDS: "0",
        HOT_FOLDER_SETTLE_SECONDS: "abc",
        HOT_FOLDER_AFTER_IMPORT: "archive",
      }),
    );

    expect(config.pollIntervalMs).toBe(10_000);
    expect(config.settleMs).toBe(15_000);
    expect(config.afterImport).toBe("delete");
    expect(warnings).toHaveLength(3);
  });
});
