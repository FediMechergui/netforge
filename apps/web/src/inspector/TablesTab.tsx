/**
 * The Tables tab of the device inspector (ARCHITECTURE-P2 §6 "NAT quadrant visualizer"; W3 web-inspector): on a
 * device that translates addresses (a `nat` extra table) the inside/outside × local/global quadrant heads the generic
 * tables and follows the selected packet; every other device shows the generic tables alone. Kept apart from
 * DeviceInspector.tsx so the tab can be rendered without the rest of the inspector tree.
 */
import type { DeviceSnapshot } from '@netforge/engine';
import { lazy, Suspense } from 'react';
import { hasNatTable, NatQuadrantForDevice } from './NatQuadrant';
import { TablesView, useTickNow } from './TablesView';
const AclView = lazy(() => import('./AclView').then((module) => ({ default: module.AclView })));

export function TablesTab({ device, highlight }: { device: DeviceSnapshot; highlight?: string | null }) {
  const now = useTickNow();
  return (
    <>
      {device.tables.extra?.some((table) => table.name === 'acl') && <Suspense fallback={<p>Loading the ACL workbench…</p>}><AclView key={device.id} device={device} focus={highlight ?? null} /></Suspense>}
      {hasNatTable(device) && <NatQuadrantForDevice device={device} now={now} />}
      <TablesView device={device} now={now} />
    </>
  );
}
