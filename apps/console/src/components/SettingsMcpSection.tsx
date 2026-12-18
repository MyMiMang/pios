import type { McpExtensionView } from "@pios/contracts";
import type { PiSettingsActions } from "../state/usePiSettingsActions.ts";
import { McpStdioSection } from "./McpStdioSection.tsx";

interface SettingsMcpSectionProps {
  readonly extensions: readonly McpExtensionView[];
  readonly busyKey: string | null;
  readonly piSettings: PiSettingsActions;
  readonly onRemoveLegacyMcp: (id: string) => Promise<boolean>;
}

/** Unified single MCP extensions section covering both stdio commands and HTTP endpoints. */
export function SettingsMcpSection({
  extensions,
  busyKey,
  piSettings,
  onRemoveLegacyMcp,
}: SettingsMcpSectionProps) {
  return (
    <section className="set-card" id="settings-mcp-section">
      <McpStdioSection
        servers={piSettings.piMcpServers}
        legacyExtensions={extensions}
        busyKey={piSettings.piMcpBusyKey ?? busyKey}
        onRefresh={piSettings.refreshPiMcp}
        onSave={piSettings.savePiMcp}
        onRemove={piSettings.removePiMcp}
        onRemoveLegacy={onRemoveLegacyMcp}
        onTest={piSettings.testPiMcp}
      />
    </section>
  );
}
