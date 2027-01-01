// The install marker (see storedSession.ts): a small file in the app's documents folder, which,
// unlike the Keychain, is deleted together with the app.

import { File, Paths } from 'expo-file-system';
import type { InstallMarker } from './storedSession';

const markerFile = () => new File(Paths.document, 'beacon-install.json');

export const installMarker: InstallMarker = {
  exists: async () => markerFile().exists,
  create: async () => {
    const file = markerFile();
    if (!file.exists) file.create();
    await file.write(JSON.stringify({ installedAt: new Date().toISOString() }));
  },
};
