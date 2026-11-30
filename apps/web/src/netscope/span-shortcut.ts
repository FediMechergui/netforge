import type { CaptureSpec, DeviceSnapshot, PortRef } from '@netforge/engine';
import { readSpanLines, spanPlan } from '@netforge/engine/pure';
import { walkConfigText } from '@netforge/engine/web';

export interface SpanCapturePoint {
  key: string;
  label: string;
  ref: PortRef;
  session: number;
  ready: boolean;
}
/** Mirror copies leave the switch's destination port; capture only that port's transmitted frames. */
export function spanCapturePoints(snapshot: { devices: readonly DeviceSnapshot[] } | null | undefined): SpanCapturePoint[] {
  const points: SpanCapturePoint[] = [];
  for (const device of snapshot?.devices ?? []) {
    if (!device.processes.some((p) => p.process === 'eth-switch')) continue;
    for (const [destination, session] of spanPlan(readSpanLines(walkConfigText(device.runningConfig))).destinations) {
      const port = device.ports.find((p) => p.id === destination);
      if (port === undefined || port.virtual || port.kind !== 'ethernet') continue;
      points.push({ key: `${device.id}/${session.id}`, label: `${device.name} · session ${session.id} · ${port.short || port.id}`, ref: { device: device.id, port: port.id }, session: session.id, ready: port.operUp });
    }
  }
  return points;
}
export function spanCaptureSpec(point: SpanCapturePoint): CaptureSpec {
  return { ports: [{ ...point.ref }], dir: 'tx', includeBackground: true, name: `SPAN ${point.label}` };
}
