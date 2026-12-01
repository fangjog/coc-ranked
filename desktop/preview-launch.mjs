import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function previewDirectories({ appData, localAppData, userDataOverride, useSavedProfile }) {
  const savedProfile = resolve(appData, "coc-ranked");
  const runtime = resolve(localAppData || appData, "coc-ranked-source-runtime");
  const previewSeparate = useSavedProfile && existsSync(resolve(savedProfile, "Local State"));
  const localProfile = previewSeparate ? runtime : userDataOverride || savedProfile;
  // The first preview run can create the shared encryption key. Its process lock
  // must still match the next launch after Chromium writes Local State.
  const lockDirectory = useSavedProfile ? runtime : localProfile;
  const dataDirectory = useSavedProfile ? savedProfile : localProfile;
  return { savedProfile, previewSeparate, localProfile, lockDirectory, dataDirectory };
}

export function createLaunchIntent(historyInitiallyRequested, rendererUrl) {
  let history = historyInitiallyRequested;
  return {
    wantsHistory: () => history,
    activate(window, request) {
      if (request?.openLegendHistory === true) {
        history = true;
        const contents = window?.webContents;
        if (contents && !contents.isDestroyed() && contents.mainFrame?.url === rendererUrl)
          contents.send("coc:open-legend-history");
      }
      if (window?.isMinimized()) window.restore();
      window?.focus();
    },
  };
}
