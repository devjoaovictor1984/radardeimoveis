async function configureSidePanel() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (error) {
    console.error('Falha ao configurar side panel:', error);
  }
}

async function ensureDefaults() {
  const defaults = {
    properties: [],
    propertyGroups: [],
    settings: {
      currency: 'BRL',
      defaultView: 'all',
      version: 2
    }
  };

  const current = await chrome.storage.local.get(['properties', 'propertyGroups', 'settings']);
  await chrome.storage.local.set({
    properties: Array.isArray(current.properties) ? current.properties : defaults.properties,
    propertyGroups: Array.isArray(current.propertyGroups) ? current.propertyGroups : defaults.propertyGroups,
    settings: current.settings || defaults.settings
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  await configureSidePanel();
  await ensureDefaults();
});

chrome.runtime.onStartup.addListener(async () => {
  await configureSidePanel();
});

configureSidePanel().catch(() => {});
