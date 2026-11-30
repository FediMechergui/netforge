/** Read-only ACL workbench projection. It never applies a filter or increments a hit counter. */
import type { DeviceRuntime } from '../contracts/device.js';
import type { AclBindingView, AclListView } from '../contracts/simulation.js';
import { aclKey, type AclRow } from '../contracts/tables.js';
import { aclImplicitText, readAcls } from '../core/acl.js';
import { ACL6_IMPLICIT_TAIL, readAcls6 } from '../core/acl6.js';
import { readAccessGroups, readTrafficFilters, readVtyAccessClasses, readVtyAccessClasses6 } from '../protocols/acl.js';

/** @since P3c [S10] Canonical list order, family-qualified counters and effective interface/VTY bindings. */
export function aclViews(device: DeviceRuntime): AclListView[] {
  const rows = device.tables.get<AclRow>('acl');
  const result: AclListView[] = [];
  for (const family of [4, 6] as const) {
    const bindings = new Map<string, AclBindingView[]>();
    const add = (name: string, iface: string, dir: 'in' | 'out'): void => {
      const entry = { device: device.spec.id, iface, dir };
      const previous = bindings.get(name);
      if (previous === undefined) bindings.set(name, [entry]);
      else previous.push(entry);
    };
    const groups = family === 4 ? readAccessGroups(device.running) : readTrafficFilters(device.running);
    // Match the daemon's canonical port order and case-insensitive stored names.
    const resolved = new Map<string, { readonly in?: string; readonly out?: string }>();
    for (const [name, group] of groups) {
      const port = [...device.ports.keys()].find((id) => id.toLowerCase() === name.toLowerCase());
      if (port !== undefined) resolved.set(port, group);
    }
    for (const port of device.ports.keys()) {
      const group = resolved.get(port);
      if (group?.in !== undefined) add(group.in, port, 'in');
      if (group?.out !== undefined) add(group.out, port, 'out');
    }
    if (device.model.processes.includes('vty')) {
      for (const name of family === 4 ? readVtyAccessClasses(device.running) : readVtyAccessClasses6(device.running)) add(name, 'vty', 'in');
    }
    const lists = family === 4 ? readAcls(device.running) : readAcls6(device.running);
    for (const list of lists.values()) {
      const entries: AclListView['entries'][number][] = list.entries.map(({ seq, text }) => ({
        seq, text, matches: rows?.get(aclKey(family, list.name, seq))?.matches ?? 0,
      }));
      if (list.type === 'ipv6') {
        for (const tail of ACL6_IMPLICIT_TAIL) entries.push({
          seq: null, text: tail.text, implicit: tail.implicit,
          matches: rows?.get(aclKey(family, list.name, tail.implicit === 'deny' ? 'implicit' : tail.implicit))?.matches ?? 0,
        });
      } else entries.push({ seq: null, text: aclImplicitText(list.type), implicit: 'deny', matches: rows?.get(aclKey(family, list.name, 'implicit'))?.matches ?? 0 });
      result.push({ name: list.name, family, type: list.type, entries, bindings: bindings.get(list.name) ?? [] });
    }
  }
  return result;
}
