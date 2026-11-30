import type { DeviceSnapshot, SimTime } from '@netforge/engine';
import { readTimeRanges, type AclEvaluationContext } from '@netforge/engine/pure';
import { parseConfigText } from '@netforge/engine/web';

/** Current displayed clock and config; seeking a replay uses that world's snapshot. */
export function aclSnapshotContext(device: DeviceSnapshot, now: SimTime | undefined): AclEvaluationContext {
  const timeRanges = readTimeRanges(parseConfigText(device.runningConfig));
  if (device.clock === undefined || now === undefined) return { timeRanges };
  const clock = device.clock, elapsed = now - clock.baseAt, ms = Math.floor(elapsed / 1_000_000);
  return { timeRanges, clock: { source: clock.source, authoritative: clock.source !== 'unset', unixMs: clock.baseUnixMs + ms, subMsNs: elapsed - ms * 1_000_000, tz: { name: clock.tzName ?? 'UTC', offsetMin: clock.tzOffsetMin } } };
}
