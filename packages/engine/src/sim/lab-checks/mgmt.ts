/** P3c management facts read runtime storage interfaces, never a process display view. */
import type { FileSystemId } from '../../contracts/storage.js';
import type { LabFactName } from '../../contracts/scenario.js';
import type { FactReader } from './facts.js';

export const MGMT_FACT_READERS: Partial<Record<LabFactName, FactReader>> = {
  'storage.file': { type: 'number', source: 'device file-system listing (size in bytes)', read({ dev, subject }) {
    const match = /^(flash|usbflash0|nvram|files):(.+)$/.exec(subject ?? '');
    if (match === null) return { problem: 'storage.file needs a subject such as flash:backup.cfg or nvram:startup-config.' };
    const listing = dev.dir?.(match[1] as FileSystemId);
    return { value: listing === undefined ? undefined : [...listing.virtual, ...listing.files].find((file) => file.path === match[2])?.size };
  } },
  'device.imageVersion': { type: 'string', source: 'device running image', read: ({ dev }) => ({ value: dev.runningImage?.()?.version }) },
  'device.configRegister': { type: 'number', source: 'device current configuration register', read: ({ dev }) => ({ value: dev.configRegister?.()?.current }) },
};
