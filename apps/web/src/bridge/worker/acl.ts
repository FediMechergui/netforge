/** ACL workbench reads from the displayed world, including a parked review world. */
import { aclListName, readTimeRanges, evaluateAcl, evaluateAcl6, parseIpv4, parseIpv6, readAcls, readAcls6 } from '@netforge/engine';
import type { AnyPacketTuple, DeviceId, Simulation } from '@netforge/engine';
import type { AclEvaluateResult, AclListsResult } from '../protocol';

function validateTuple(tuple: AnyPacketTuple): void {
  if (tuple.family !== 4 && tuple.family !== 6) throw new Error('Choose IPv4 or IPv6.');
  if (!Number.isInteger(tuple.proto)) throw new Error('The protocol must be an integer from 0 to 255.');
  const validAddress = (text: string): boolean => tuple.family === 4 ? parseIpv4(text) !== null : parseIpv6(text) !== null;
  if (!validAddress(tuple.src) || !validAddress(tuple.dst)) throw new Error(`Both addresses must be IPv${tuple.family} addresses.`);
  for (const [label, value, max] of [
    ['protocol', tuple.proto, 255], ['source port', tuple.srcPort, 65535], ['destination port', tuple.dstPort, 65535],
    ['ICMP type', tuple.icmpType, 255], ['ICMP code', tuple.icmpCode, 255], ['TCP flags', tuple.tcpFlags, 255],
    ['DSCP', tuple.family === 4 ? tuple.dscp : undefined, 63],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > max)) throw new Error(`The ${label} must be an integer from 0 to ${max}.`);
  }
  if (tuple.fragment !== undefined && tuple.fragment !== 'non-initial') throw new Error('Unknown fragment kind.');
}

export function createWorkerAcl(current: () => Simulation) {
  return {
    lists(device: DeviceId): AclListsResult {
      const sim = current();
      if (sim.device(device) === undefined) throw new Error(`There is no device "${device}".`);
      if (sim.aclLists === undefined) throw new Error('ACL inspection is unavailable in this engine.');
      const lists = sim.aclLists(device);
      const bindings = lists.flatMap((list) => list.bindings);
      return { lists, bindings: bindings.filter((binding, i) => bindings.findIndex((other) => other.iface === binding.iface && other.dir === binding.dir) === i) };
    },
    evaluate(device: DeviceId, rawName: string, tuple: AnyPacketTuple): AclEvaluateResult {
      validateTuple(tuple);
      const sim = current();
      const dev = sim.device(device);
      if (dev === undefined) throw new Error(`There is no device "${device}".`);
      const context = { timeRanges: readTimeRanges(dev.running), clock: dev.clockView(sim.now) };
      const name = tuple.family === 4 ? aclListName(rawName) : rawName;
      const list = this.lists(device).lists.find((entry) => entry.family === tuple.family && entry.name === name) ?? null;
      // The daemon permits an undefined or empty list; no implicit deny is counted in that case.
      if (tuple.family === 4) {
        const configured = readAcls(dev.running).get(name);
        const decision = configured === undefined || configured.entries.length === 0
          ? { action: 'permit' as const, seq: null, trail: [] }
          : evaluateAcl(configured, tuple, context);
        return { list, decision };
      }
      const configured = readAcls6(dev.running).get(name);
      return { list, decision: configured === undefined || configured.entries.length === 0
        ? { action: 'permit', seq: null, trail: [] } : evaluateAcl6(configured, tuple, context) };
    },
  };
}
