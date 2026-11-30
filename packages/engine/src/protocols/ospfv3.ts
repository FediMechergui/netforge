/** OSPFv3: the shared OSPF state machines with the IPv6 family adapter. Factory activation remains the W4b gate. */
import type { Process } from '../contracts/process.js';
import { createOspfProcess } from './ospf/engine.js';
import { createOspfFamilyV6 } from './ospf/family-v6.js';

export { OSPF6_DEBUG } from './ospf/family-v6.js';
export function createOspfv3(): Process { return createOspfProcess(createOspfFamilyV6()); }
