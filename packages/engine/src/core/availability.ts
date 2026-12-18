/** Conceptual chassis and routing timelines. All offsets are model seconds, independent of wall time. */
export const AVAILABILITY_END = 14;
export const AVAILABILITY_IDS = ['stack', 'split', 'forward', 'change', 'expiry'] as const;
export type AvailabilityId = typeof AVAILABILITY_IDS[number];
export interface AvailabilityExercise {
  id: AvailabilityId;
  label: string;
  title: string;
  setup: string;
  question: string;
  baseline: string;
  alternative: string;
  choices: readonly string[];
  reasons: readonly string[];
  checkpoints: readonly number[];
}
export const AVAILABILITY_CASES: readonly AvailabilityExercise[] = [
  {
    id: 'stack', label: 'Switch stack', title: 'The active member loses power',
    setup: 'A and B form one logical switch. A fails at 2 s. B takes control at 4 s. The service has a link on each member.',
    baseline: 'Client on A only', alternative: 'Client on A and B',
    question: 'After B takes over, what happens to the single-attached client before A returns?',
    choices: ['B restores every port', 'B leads but the client is cut off', 'A remains the active member'],
    reasons: ['The standby needs an election before each packet.', 'The service has a second uplink.', 'Control can move to B, but the only client port lost power.'],
    checkpoints: [0, 2, 4, 10, 12],
  },
  {
    id: 'split', label: 'Virtual chassis', title: 'Both chassis lose their peer link',
    setup: 'The virtual switching system (VSS) loses its last inter-chassis link at 2 s. Both boxes still have power. Compare an independent dual-active detector with no detector.',
    baseline: 'No independent detector', alternative: 'Detector available',
    question: 'Once the detector has had time to act, what is the risk in the first design?',
    choices: ['Both chassis claim the same identity', 'A is always isolated automatically', 'Both chassis lose all power'],
    reasons: ['The uplinks elect one shared owner automatically.', 'A lost peer link cannot tell B whether A stopped forwarding.', 'An extra path to the client makes detection unnecessary.'],
    checkpoints: [0, 2, 4, 5, 10, 12],
  },
  {
    id: 'forward', label: 'Forwarding', title: 'The routing process restarts',
    setup: 'A neighbor helps for up to 6 s during an OSPF restart. The routing process returns after 4 s. Compare a cleared forwarding table with nonstop forwarding (NSF).',
    baseline: 'Forwarding table cleared', alternative: 'Forwarding retained',
    question: 'While the neighbor is helping, what can the first router deliver?',
    choices: ['Newly learned destinations', 'All traffic without interruption', 'No traffic on the cleared path'],
    reasons: ['A helper keeps the adjacency, but the local forwarding entry is gone.', 'A helper copies its entire forwarding table to the restarting router.', 'The access switch has lost power.'],
    checkpoints: [0, 2, 4, 6],
  },
  {
    id: 'change', label: 'Topology change', title: 'A route changes during restart',
    setup: 'The restarting router retains forwarding entries. The helper sees a new advertisement affecting this route at 4 s. Recovery ends at 7 s. Compare the original path with a stable network.',
    baseline: 'Next hop withdrawn', alternative: 'Topology stable',
    question: 'What happens before the restart finishes when the original path is withdrawn?',
    choices: ['The timer extends indefinitely', 'The helper exits early', 'The original adjacency is guaranteed'],
    reasons: ['An old forwarding entry proves the next hop still works.', 'Only an expired timer can end assistance.', 'A relevant topology change invalidates the stable-path assumption.'],
    checkpoints: [0, 2, 4, 7],
  },
  {
    id: 'expiry', label: 'Grace timer', title: 'Recovery runs past the deadline',
    setup: 'The helper starts its 6 s grace timer at 2 s. The local forwarding table survives. Compare a 10 s restart with a 4 s restart. Both eventually finish.',
    baseline: '10 s restart', alternative: '4 s restart',
    question: 'What happens to the slow restart after the grace period ends?',
    choices: ['Normal withdrawal before relearning', 'The peer keeps helping until recovery', 'Both supervisors become active'],
    reasons: ['NSF suspends every neighbor timer.', 'The neighbor stops advertising the adjacency at the deadline.', 'The previously active chassis must lose power.'],
    checkpoints: [0, 2, 6, 8, 12],
  },
];

export interface AvailabilityFrame {
  second: number;
  left: string;
  right: string;
  /** The illustrated paths are conceptual service paths. */
  path: 'a' | 'b' | 'lost' | 'unsafe';
  interconnect: 'up' | 'down' | 'helping' | 'expired';
  detail: string;
  remaining?: number;
}

export interface AvailabilityAnswer {
  id: AvailabilityId;
  outcome: number;
  reason: number;
  second: number;
  observed: AvailabilityFrame;
  compared: AvailabilityFrame;
}
export interface AvailabilityReport {
  format: 'netforge.availability/1';
  author: string;
  at: number;
  answers: AvailabilityAnswer[];
  sha256: string;
}
export interface AvailabilityView {
  report?: AvailabilityReport;
  experiments: AvailabilityId[];
  warning?: string;
}

export function availabilityFrame(id: AvailabilityId, alternative: boolean, second: number): AvailabilityFrame {
  if (!AVAILABILITY_IDS.includes(id) || !Number.isInteger(second) || second < 0 || second > AVAILABILITY_END) {
    throw new Error('Select a valid experiment and a whole second within the timeline.');
  }
  const frame = (left: string, right: string, path: AvailabilityFrame['path'],
    interconnect: AvailabilityFrame['interconnect'], detail: string, remaining?: number): AvailabilityFrame =>
    ({second, left, right, path, interconnect, detail, ...(remaining === undefined ? {} : {remaining})});
  const chassis = id === 'stack' || id === 'split';
  if (second < 2) return chassis
    ? frame('Active', 'Standby', 'a', 'up', 'A owns the logical switch. B has synchronized control state.')
    : frame('Routing', 'Adjacent', 'a', 'up', 'The forwarding table and the neighbor agree on the service path.');
  if (id === 'stack') {
    if (second < 4) return frame('Offline', 'Taking over', 'lost', 'down', 'A lost power. B is taking control of the stack.');
    if (second < 10) return alternative
      ? frame('Offline', 'Active', 'b', 'down', 'The second client link reaches the service through B.')
      : frame('Offline', 'Active', 'lost', 'down', 'B is active. The client is still cabled only to the failed member.');
    if (second < 12) return frame('Joining', 'Active', alternative ? 'b' : 'lost', 'up', 'A is powered again. Its client port is still starting.');
    return frame('Standby', 'Active', alternative ? 'b' : 'a', 'up', 'A rejoins as standby. Its ports work again while B retains control.');
  }
  if (id === 'split') {
    if (second < 4) return frame('Active', 'Peer lost', 'a', 'down', 'The peer link failed. A still serves clients while B checks the failure.');
    if (second < 10) {
      if (alternative && second >= 5) return frame('Isolated', 'Active', 'b', 'down', 'Independent detection fences the original active chassis. B serves clients.');
      return frame('Active', 'Active', 'unsafe', 'down', 'Both claim the shared address. Delivery cannot be relied on.');
    }
    if (second < 12) return frame('Rejoining', 'Active', 'b', 'up', 'The link is repaired and the operator keeps A isolated while it synchronizes.');
    return frame('Standby', 'Active', 'b', 'up', 'A is synchronized again. Only B owns the logical identity.');
  }
  const restart = id === 'expiry' && !alternative ? 10 : id === 'change' ? 5 : 4;
  const retained = id !== 'forward' || alternative;
  const changed = id === 'change' && !alternative && second >= 4;
  const elapsed = second - 2;
  if (elapsed >= restart) return frame('Routing', 'Adjacent', 'a', 'up', changed
    ? 'Both routers have converged on the replacement path.' : 'Routing is synchronized again. The service is reachable.');
  if (changed) return frame('Stale path', 'Help ended', 'lost', 'expired', 'The withdrawal affects this path. The helper returns to ordinary routing.', 0);
  if (elapsed >= 6) return frame('Restarting', 'Expired', 'lost', 'expired', 'The grace interval expired. The neighbor withdrew the path until routing returns.', 0);
  return frame(retained ? 'Retained' : 'Table empty', 'Helping', retained ? 'a' : 'lost', 'helping',
    retained ? 'Existing entries forward along the unchanged path while routing restarts.'
      : 'The neighbor is helping, but the router has no local entry for this destination.', 6 - elapsed);
}

export function availabilityTrace(id: AvailabilityId) {
  return Array.from({length: AVAILABILITY_END + 1}, (_, second) => ({
    baseline: availabilityFrame(id, false, second), alternative: availabilityFrame(id, true, second),
  }));
}
