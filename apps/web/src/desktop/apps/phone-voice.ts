import type { DeviceSnapshot } from '@netforge/engine';

/** The same uplink and CDP-before-LLDP precedence used by the phone's bridge. */
export function learnedVoiceVlan(device: Pick<DeviceSnapshot, 'capabilities' | 'ports' | 'tables'>): { vlan: number; source: 'CDP' | 'LLDP-MED'; neighbor: string; port: string } | undefined {
  if (!device.capabilities.includes('voice-endpoint')) return undefined;
  const uplink = device.ports.find((p) => p.group === 'uplink');
  if (uplink === undefined) return undefined;
  for (const [table, field, source] of [['cdp-neighbours', 'voiceVlan', 'CDP'], ['lldp-neighbours', 'medVlan', 'LLDP-MED']] as const) {
    for (const row of device.tables.extra?.find((t) => t.name === table)?.rows ?? []) {
      const vlan = row[field];
      if (row['localPort'] === uplink.id && typeof vlan === 'number' && vlan >= 1 && vlan <= 4094) return { vlan, source, neighbor: String(row['deviceId'] ?? row['systemName'] ?? row['chassisId'] ?? 'neighbour'), port: uplink.id };
    }
  }
  return undefined;
}
