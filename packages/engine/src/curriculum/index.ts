/**
 * curriculum/index.ts — the course catalogue the landing page lists (P2 course layer).
 *
 * The lessons of each course arrive as a skeleton (`ccnaN/lessons.ts`: order, titles, outcomes, lab links), the prose
 * as a map of bodies (`ccnaN/theory.ts`) and the videos as a map of verified links (`ccnaN/videos.ts`), all three
 * keyed by lesson id. `withContent` joins them, so a missing body or a lesson with no video degrades to an empty
 * theory and no video instead of breaking the catalogue. CCNA 2 is attached since P2 W7 (ARCHITECTURE-P2 §11.3), when
 * every lesson had its theory and every lab of the approved scope existed; CCNA 3 since P3 W7 (ARCHITECTURE-P3 §7 W7
 * course, §11.3), when its 40 lessons had their theory and the 21 labs of the approved plan existed. That change is
 * also the profile flip (§8.5 P15): `LATEST_DEFAULTS_PROFILE` became 'P3' with it, and the web's `profileForCourse`
 * reads `Course.profile` from then on. P4 and P5 roadmap courses follow the same plain-data contract: a course stays
 * planned until its first coherent slice is authored, becomes in progress during delivery, and becomes available only
 * after its release gate passes. Each in-progress course exposes only the lessons and labs registered below.
 *
 * `COURSES` is plain data all the way down and can be posted from the worker as is.
 *
 * ponytail: one flat exported list, like `SCENARIOS` — the landing page groups by `status` and `level` itself, and
 * a lookup only ever needs an id. Planned levels are listed with no modules rather than with invented lessons.
 * The content maps are joined at module scope, for CCNA 2 and CCNA 3 exactly as for CCNA 1: that is safe
 * (ARCHITECTURE-P2 §0 rule 12 guards against import cycles) because every `ccnaN/*` file imports only contract types
 * and its own siblings, so none of them can reach back into this module.
 */
import type { Course, CourseModule, Lesson, LessonTheoryMap, LessonVideoMap } from '../contracts/curriculum.js';
import { lessonsOf } from '../contracts/curriculum.js';
import { CCNA1_MODULES } from './ccna1/lessons.js';
import { CCNA1_THEORY } from './ccna1/theory.js';
import { CCNA1_VIDEOS } from './ccna1/videos.js';
import { CCNA2_MODULES } from './ccna2/lessons.js';
import { CCNA2_THEORY } from './ccna2/theory.js';
import { CCNA2_VIDEOS } from './ccna2/videos.js';
import { CCNA3_MODULES } from './ccna3/lessons.js';
import { CCNA3_OBJECTIVES } from './ccna3/objectives.js';
import { CCNA3_THEORY } from './ccna3/theory.js';
import { CCNA3_VIDEOS } from './ccna3/videos.js';
import { SECURITY_FOUNDATIONS_MODULES } from './security-foundations/lessons.js';
import { SECURITY_FOUNDATIONS_THEORY } from './security-foundations/theory.js';
import { SECURITY_OPERATIONS_MODULES } from './security-operations/lessons.js';
import { SECURITY_OPERATIONS_THEORY } from './security-operations/theory.js';
import { NETWORK_DEFENSE_MODULES } from './network-defense/lessons.js';
import { NETWORK_DEFENSE_THEORY } from './network-defense/theory.js';
import { ENARSI_MODULES } from './enarsi/lessons.js';
import { ENARSI_THEORY } from './enarsi/theory.js';
import { ENCOR_MODULES } from './encor/lessons.js';
import { ENCOR_THEORY } from './encor/theory.js';
import { ETHICAL_ASSESSMENT } from './ethical-assessment.js';
export { ETHICAL_ASSESSMENT_OBJECTIVES } from './ethical-assessment.js';
export { SECURITY_FOUNDATIONS_OBJECTIVES } from './security-foundations/objectives.js';
export { SECURITY_OPERATIONS_OBJECTIVES } from './security-operations/objectives.js';
export type { SecurityOperationsObjective } from './security-operations/objectives.js';
export type { SecurityBlueprintReference, SecurityCourseObjective, SecurityObjectiveFidelity } from './security-foundations/objectives.js';
export { NETWORK_DEFENSE_OBJECTIVES } from './network-defense/objectives.js';
export { ENARSI_OBJECTIVES } from './enarsi/objectives.js';
export type { EnarsiObjective } from './enarsi/objectives.js';
export type { NetworkDefenseObjective } from './network-defense/objectives.js';
export { ENCOR_OBJECTIVES } from './encor/objectives.js';
export type { EncorObjective } from './encor/objectives.js';

export { CCNA1_MODULES } from './ccna1/lessons.js';

/** Join a lesson skeleton with the theory bodies and videos written for it. */
export function withContent(
  modules: readonly CourseModule[],
  theory: LessonTheoryMap,
  videos: LessonVideoMap,
): readonly CourseModule[] {
  return modules.map((module) => ({
    ...module,
    lessons: module.lessons.map((lesson): Lesson => {
      const body = theory[lesson.id];
      const video = videos[lesson.id];
      return {
        ...lesson,
        theory: body ?? lesson.theory,
        ...(video === undefined ? {} : { video }),
      };
    }),
  }));
}

const CCNA1: Course = {
  id: 'ccna1',
  level: 'CCNA 1',
  title: 'Networks from the ground up',
  subtitle: 'Cables, addresses, routing and the services that sit on top',
  description:
    'Start with nothing and finish able to build a small routed network, hand out addresses, publish a name and a page, and find a fault instead of guessing at it. Every idea is explained in plain language, shown in a short video and then practised in a lab that grades itself.',
  status: 'available',
  modules: withContent(CCNA1_MODULES, CCNA1_THEORY, CCNA1_VIDEOS),
  // P3 (ARCHITECTURE-P3 D2, §7 W0 course, §9.2 W0 item 12): data since W0; read by the web's profileForCourse since the
  // W7 course flip, so a CCNA 1 lesson keeps opening classic worlds.
  profile: 'P1',
};

const CCNA2: Course = {
  id: 'ccna2',
  level: 'CCNA 2',
  title: 'Switching, routing and wireless at scale',
  subtitle: 'VLANs, spanning tree, redundancy, static routes and wireless controllers',
  description:
    'Grow from one switch to a campus: split it into VLANs and route between them, let spanning tree tame redundant links, bundle links and share a gateway, lock down the access ports, run many access points from one controller, and write every kind of static route and address translation. Every idea is explained in plain language, shown in a short video and practised in a lab that grades itself.',
  status: 'available',
  modules: withContent(CCNA2_MODULES, CCNA2_THEORY, CCNA2_VIDEOS),
  profile: 'P2',
};

const CCNA3: Course = {
  id: 'ccna3',
  level: 'CCNA 3',
  title: 'Wide area networks and automation',
  subtitle: 'Links between sites, access control and scripted configuration',
  description:
    'Run the network of a whole organisation: let OSPF and EIGRP find the routes for you, decide who may reach what with access lists, lock down device logins and the access ports, join distant sites over serial links, tunnels and IPsec, put voice ahead of bulk traffic, keep every clock and log in step, and change devices through their API and a short script. Every idea is explained in plain language, and most come with a short video and a lab that grades itself.',
  status: 'available',
  modules: withContent(CCNA3_MODULES, CCNA3_THEORY, CCNA3_VIDEOS),
  // P3 W7: read by the web's profileForCourse from this change on, so a CCNA 3 lesson opens a P3 world
  profile: 'P3',
};

const SECURITY_FOUNDATIONS: Course = {
  id: 'security-foundations',
  level: 'P4 · foundations',
  title: 'Security foundations',
  subtitle: 'Host hardening, access control, risk and incident basics',
  description: 'Learn security fundamentals through twelve graded case studies and contained endpoint exercises. This course remains in progress while its P4 release scope is completed.',
  status: 'in-progress',
  modules: withContent(SECURITY_FOUNDATIONS_MODULES, SECURITY_FOUNDATIONS_THEORY, {}),
  profile: 'P3',
};

const NETWORK_DEFENSE: Course = {
  id: 'network-security',
  level: 'P4 · defense',
  title: 'Network defense',
  subtitle: 'Identity, segmentation and resilient controls',
  description: 'Configure segmentation, IPv6 guards, reflexive access lists, zone policies, application and URL filters, inline prevention, SSH with RADIUS accounting, 802.1X admission and site VPNs. Place local and remote sensors, verify what reaches them, and contain endpoint incidents while keeping approved services running.',
  status: 'in-progress',
  modules: withContent(NETWORK_DEFENSE_MODULES, NETWORK_DEFENSE_THEORY, {}),
  profile: 'P3',
};

const SECURITY_OPERATIONS: Course = {
  id: 'cyberops',
  level: 'P4 · operations',
  title: 'Security operations',
  subtitle: 'Endpoint and network investigation',
  description: 'Investigate Linux and Windows events, reconstruct TCP sessions and collect sampled IPFIX records. Test detection rules, triage incidents, restore services and hand off verified reports.',
  status: 'in-progress',
  modules: withContent(SECURITY_OPERATIONS_MODULES, SECURITY_OPERATIONS_THEORY, {}),
  profile: 'P3',
};

const ENCOR: Course = {
  id: 'encor',
  level: 'CCNP · core',
  title: 'Enterprise core',
  subtitle: 'Enterprise architecture, routing, switching and automation',
  description: 'Design and troubleshoot enterprise networks. Current labs cover gateway tracking, chassis failover, graceful restart, LACP, per-VLAN spanning trees, campus isolation, OSPF area types, policy-based routing, conceptual MPLS label forwarding with preinstalled bindings, VXLAN/EVPN, LISP and SD-Access models, FlexConnect branch wireless, link recovery, authenticated time, management security, control-plane policing, configuration archives and timed rollback.',
  status: 'in-progress',
  modules: withContent(ENCOR_MODULES, ENCOR_THEORY, {}),
  profile: 'P3',
};

const ENARSI: Course = {
  id: 'enarsi',
  level: 'CCNP · routing',
  title: 'Advanced routing and services',
  subtitle: 'Advanced enterprise routing and troubleshooting',
  description: 'Diagnose route selection, OSPF, EIGRP, BGP, VPN, VRF, multicast, services and automation. Practice DUAL recovery, unequal-cost routing, recursive next hops, OSPF summaries, timed key rollover, NSSA translation, delayed path recovery and conditional packet tracing.',
  status: 'in-progress',
  modules: withContent(ENARSI_MODULES, ENARSI_THEORY, {}),
  profile: 'P3',
};

const ROADMAP_COURSES: readonly Course[] = [
  SECURITY_FOUNDATIONS,
  SECURITY_OPERATIONS,
  NETWORK_DEFENSE,
  ETHICAL_ASSESSMENT,
  ENCOR,
  ENARSI,
];

/** Every active and planned roadmap course, in learning order. */
export const COURSES: readonly Course[] = [CCNA1, CCNA2, CCNA3, ...ROADMAP_COURSES];

/** Keep each lesson's own lab and sequential navigation intact. Students can
 * also move between the introduction and the exercise that assesses it. */
export interface PracticeLink {
  readonly lesson: Lesson;
  readonly level: string;
  readonly objective: string;
  readonly direction: 'practice' | 'review';
}

export function practiceLinks(lessonId: string): readonly PracticeLink[] {
  const links: PracticeLink[] = [];
  const currentLab = lessonById(lessonId)?.lab;
  for (const row of CCNA3_OBJECTIVES) {
    if (!row.advancedObjectives || !row.lab) continue;
    const forward = row.lesson === lessonId;
    if (!forward && currentLab !== row.lab) continue;
    const target = forward ? ROADMAP_COURSES : [CCNA3];
    for (const course of target) {
      const lesson = lessonsOf(course).find(l => forward ? l.lab === row.lab : l.id === row.lesson);
      if (!lesson) continue;
      links.push({ lesson, level: course.level, objective: row.text, direction: forward ? 'practice' : 'review' });
      break;
    }
  }
  return links;
}

export function courseById(id: string): Course | undefined {
  if (id === 'security') return SECURITY_FOUNDATIONS;
  return COURSES.find((c) => c.id === id);
}

/** The lesson with this id, from whichever course holds it. */
export function lessonById(id: string): Lesson | undefined {
  for (const course of COURSES) {
    const lesson = lessonsOf(course).find((l) => l.id === id);
    if (lesson !== undefined) return lesson;
  }
  return undefined;
}
