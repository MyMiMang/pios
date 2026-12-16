export const legacy = {
  env: { PIA_DATA_DIR: "/foreign", PIA_WORKSPACE: "/foreign", HUHAO_HOME: "/foreign", PIA_PORT: "8787" },
  paths: [
    "Library/Application Support/Pi Assistant/ledger", "Applications/Pi Assistant.app/bin",
    "Applications/com.piassistant.app/preferences", ".pia-vm/volume", "pi-assistant-tray",
    "PiAssistant-Desktop/data", "pia-desk-a/log", "pia-sbx-b/entry", "pi-assistant/bin",
  ],
  ports: [8787, 8788, 8789, 8790, 8791, 8792, 8793, 8794, 8795, 8796],
  probe: "/api/system/public",
  payload: { productId: "pi-assistant", name: "Pi Assistant", ok: true },
} as const;
