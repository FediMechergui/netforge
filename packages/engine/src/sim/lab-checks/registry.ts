/**
 * sim/lab-checks/registry.ts — the grader's checker registry and the feedback envelope (ARCHITECTURE-P3 D5, §2.10,
 * §0 rule 12; §7 W1 sim).
 *
 * CHECKERS maps every `LabAssertion` kind to its checker and is exhaustive by type (`satisfies CheckerTable`): a kind
 * added to the contract without a checker does not compile. It is plain data whose entries read the checker modules
 * at call time (rule 12), so no module is read while this one evaluates. The P1 and P2 checkers (core, switching,
 * routing) are the P2 grader's functions moved verbatim; `neighbor` and `fact` run the data-driven frameworks of
 * facts.ts; `acl` and `aclDecision` run the W3 acl adapter (sim/lab-checks/acl.ts, a reviewed edit of this file);
 * the approved clone kinds — [S13] `service` (sim/lab-checks/service.ts), [S18] `path` with [C13] `tunnelAt`
 * (path.ts) and [S20] `traffic` (traffic.ts) — run through the clone host since the W5 sim item, a reviewed edit of
 * this file that replaced the W0 stubs. Like `connectivity` they need the live world's clone host: inside
 * `connectivity.then` (no host) each is refused with an original detail. UNAVAILABLE_KIND_DETAILS keeps the W0 stub
 * texts as a record; no checker gives them any more.
 *
 * `runCheck` is the one dispatch: an unknown kind fails with an original detail, any error a checker throws becomes
 * the failing detail (as the closed switch of the P2 grader did), and the envelope is applied. `checkStatic` is the
 * dispatch for the static checks of `connectivity.then`, graded in the clone itself (no clone host: a follow-up check
 * cannot ping again).
 *
 * The envelope (spec §12.4, `LabAssertionNotes`): a FAILING assertion that carries `feedback` shows it after its own
 * detail, so the learner reads what is wrong and then the author's advice; a passing one shows nothing. `misconception`
 * is an analytics tag and is never shown: since the W2 sim item (ruling R18) `evaluateLab` carries the tag of a failed
 * task's first failing assertion that has one in `LabCheckResult.misconception` (sim/lab-checks.ts `misconceptionOf`).
 * P1 and P2 labs carry no notes, so their status is byte-identical (`accept.p3.lab-status`).
 */
import type { LabAssertion, LabAssertionNotes } from '../../contracts/scenario.js';
import type { Simulation } from '../../contracts/simulation.js';
import {
  checkConfig,
  checkConnectivity,
  checkCounter,
  checkLink,
  checkPort,
  checkProcess,
  checkTable,
  checkTraceSeen,
  fail,
  type Check,
  type CloneHost,
} from './core.js';
import { checkAcl, checkAclDecision } from './acl.js';
import { checkFact, checkNeighbor } from './facts.js';
import { checkPath } from './path.js';
import { checkFhrp, checkNat, checkRoute } from './routing.js';
import { checkService } from './service.js';
import { checkEtherchannel, checkPortSecurity, checkStp, checkSwitchport, checkVlan } from './switching.js';
import { checkTraffic } from './traffic.js';
import { checkConvergence } from './convergence.js';
import { checkWebRequest } from './web-request.js';
import { checkFtpTransfer } from './ftp-transfer.js';
import { checkVpnAccess } from './vpn-access.js';
import { checkCaptureFlow, checkCaptureIpfix, checkCaptureIpfixTransport, checkCaptureStream, checkPacketSeen } from './capture.js';
import { checkExpression } from './expression.js';
import { ExpressionLimitError } from '../../core/expression.js';

/** @since P3 What a checker is given: the graded world and, for the live world, its clone host. */
export interface CheckContext {
  readonly sim: Simulation;
  /** The live world's clone host; undefined when `sim` is itself a clone (the static checks of `connectivity.then`). */
  readonly host: CloneHost | undefined;
}

/** @since P3 The checker of one assertion kind. */
export type Checker<K extends LabAssertion['kind']> = (ctx: CheckContext, a: Extract<LabAssertion, { kind: K }>) => Check;

/** @since P3 One checker per assertion kind. */
export type CheckerTable = { readonly [K in LabAssertion['kind']]: Checker<K> };

/**
 * @since P3 The W0 stub texts of the three approved clone kinds, kept as a record: since the W5 sim item no checker
 * gives them (CHECKERS runs service.ts, path.ts and traffic.ts).
 */
export const UNAVAILABLE_KIND_DETAILS = {
  service: 'Remote login checks are not available in this build.',
  path: 'Path checks are not available in this build.',
  traffic: 'Traffic flow checks are not available in this build.',
} as const satisfies Partial<Record<LabAssertion['kind'], string>>;

/**
 * @since P3c The historical W0 refusal texts, kept as public compatibility constants. Both kinds now have
 * operational W3b checkers; the registry no longer uses these messages. P3a's UNAVAILABLE_KIND_DETAILS stays separate.
 */
export const P3C_UNAVAILABLE_KIND_DETAILS = {
  convergence: 'Convergence checks are not available in this build.',
  packetSeen: 'Packet capture checks are not available in this build.',
} as const satisfies Partial<Record<LabAssertion['kind'], string>>;

/** The refusal of a ping inside `connectivity.then` (the text the P2 grader gives). */
const FOLLOW_UP_PING = 'A follow-up check reads state; it cannot ping again.';

/** @since P3 The refusals of the approved clone kinds inside `connectivity.then` (W5 sim, original wording). */
const FOLLOW_UP_SERVICE = 'A follow-up check reads state; it cannot open a remote login.';
const FOLLOW_UP_PATH = 'A follow-up check reads state; it cannot send a probe.';
const FOLLOW_UP_TRAFFIC = 'A follow-up check reads state; it cannot start traffic.';

/** @since P3 D5 The checker registry (file header). */
export const CHECKERS = {
  expression: (ctx, a) => checkExpression(ctx.sim, a),
  config: (ctx, a) => checkConfig(ctx.sim, a),
  port: (ctx, a) => checkPort(ctx.sim, a),
  table: (ctx, a) => checkTable(ctx.sim, a),
  process: (ctx, a) => checkProcess(ctx.sim, a),
  link: (ctx, a) => checkLink(ctx.sim, a),
  counter: (ctx, a) => checkCounter(ctx.sim, a),
  connectivity: (ctx, a) => (ctx.host === undefined ? fail(FOLLOW_UP_PING) : checkConnectivity(ctx.sim, ctx.host, a, checkStatic)),
  traceSeen: (ctx, a) => checkTraceSeen(ctx.sim, a),
  vlan: (ctx, a) => checkVlan(ctx.sim, a),
  switchport: (ctx, a) => checkSwitchport(ctx.sim, a),
  stp: (ctx, a) => checkStp(ctx.sim, a),
  etherchannel: (ctx, a) => checkEtherchannel(ctx.sim, a),
  portSecurity: (ctx, a) => checkPortSecurity(ctx.sim, a),
  route: (ctx, a) => checkRoute(ctx.sim, a),
  nat: (ctx, a) => checkNat(ctx.sim, a),
  fhrp: (ctx, a) => checkFhrp(ctx.sim, a),
  neighbor: (ctx, a) => checkNeighbor(ctx.sim, a),
  fact: (ctx, a) => checkFact(ctx.sim, a),
  acl: (ctx, a) => checkAcl(ctx.sim, a),
  aclDecision: (ctx, a) => checkAclDecision(ctx.sim, a),
  service: (ctx, a) => (ctx.host === undefined ? fail(FOLLOW_UP_SERVICE) : checkService(ctx.sim, ctx.host, a)),
  path: (ctx, a) => (ctx.host === undefined ? fail(FOLLOW_UP_PATH) : checkPath(ctx.sim, ctx.host, a)),
  traffic: (ctx, a) => (ctx.host === undefined ? fail(FOLLOW_UP_TRAFFIC) : checkTraffic(ctx.sim, ctx.host, a)),
  convergence: (ctx, a) => ctx.host === undefined ? fail('A follow-up check reads state; it cannot measure a new fault.') : checkConvergence(ctx.sim, ctx.host, a),
  packetSeen: (ctx, a) => ctx.host === undefined ? fail('A follow-up check reads state; it cannot capture new traffic.') : checkPacketSeen(ctx.sim, ctx.host, a),
  webRequest: (ctx, a) => ctx.host === undefined ? fail('Request checks need an isolated network.') : checkWebRequest(ctx.sim, ctx.host, a),
  ftpTransfer: (ctx, a) => ctx.host === undefined ? fail('Transfers need an isolated network.') : checkFtpTransfer(ctx.sim,ctx.host,a),
  vpnAccess: (ctx, a) => ctx.host === undefined ? fail('Portal checks need an isolated network.') : checkVpnAccess(ctx.sim,ctx.host,a),
  captureStream: (ctx, a) => ctx.host === undefined ? fail('A follow-up check reads state; it cannot capture and reconstruct a new stream.') : checkCaptureStream(ctx.sim, ctx.host, a),
  captureFlow: (ctx, a) => ctx.host === undefined ? fail('A follow-up check reads state; it cannot capture a new flow.') : checkCaptureFlow(ctx.sim, ctx.host, a),
  captureIpfix: (ctx, a) => ctx.host === undefined ? fail('A follow-up check reads state; it cannot capture and export a new IPFIX flow.') : checkCaptureIpfix(ctx.sim, ctx.host, a),
  captureIpfixTransport: (ctx, a) => ctx.host === undefined ? fail('A follow-up check reads state; it cannot capture and send IPFIX over UDP.') : checkCaptureIpfixTransport(ctx.sim, ctx.host, a),
} satisfies CheckerTable;

/** The checker of `kind`, or undefined for a kind this grader does not know (an untyped lab). */
function checkerOf(kind: string): ((ctx: CheckContext, a: LabAssertion) => Check) | undefined {
  if (!Object.prototype.hasOwnProperty.call(CHECKERS, kind)) return undefined;
  return (CHECKERS as unknown as Readonly<Record<string, (ctx: CheckContext, a: LabAssertion) => Check>>)[kind];
}

/** @since P3 The envelope (file header): a failing check with `feedback` shows it after its own detail. */
export function withNotes(r: Check, notes: LabAssertionNotes): Check {
  const feedback = notes.feedback?.trim();
  if (r.pass || feedback === undefined || feedback === '') return r;
  return {...r,detail:r.detail === undefined ? feedback : `${r.detail} ${feedback}`};
}

/** @since P3 Grade one assertion (file header): the registry's checker, errors as details, then the envelope. */
export function runCheck(ctx: CheckContext, a: LabAssertion): Check {
  let r: Check;
  try {
    const checker = checkerOf(a.kind);
    r = checker === undefined ? fail(`"${String((a as { kind: string }).kind)}" is not a check this grader knows.`) : checker(ctx, a);
  } catch (e) {
    r = {...fail(e instanceof Error ? e.message : String(e)),...(e instanceof ExpressionLimitError?{status:'needs-review' as const}:{})};
  }
  return withNotes(r, a);
}

/** @since P3 Every kind but `connectivity`, against `sim` (a clone, for `connectivity.then`). */
export function checkStatic(sim: Simulation, a: Exclude<LabAssertion, { kind: 'connectivity' }>): Check {
  return runCheck({ sim, host: undefined }, a);
}
