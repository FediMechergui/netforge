/**
 * cli/grammar/ospf.ts — single-area OSPFv2 configuration and verification (ARCHITECTURE-P3 §5.1, §5.8, D7, D11; §7 W2
 * cli part 1).
 *
 * Configuration (§5.1, MUST):
 *   global         `router ospf <1-65535>` (mode `config-router`; refused under `no ip routing`; one process per device)
 *   config-router  `router-id <a>`, `network <a> <wildcard> area <area>`, `passive-interface <if>` / `passive-interface
 *                  default`, `auto-cost reference-bandwidth <1-4294967>`, `default-information originate [always]`,
 *                  `maximum-paths <1-4>`
 *   interface      `ip ospf <pid> area <area>`, `ip ospf cost|priority|hello-interval|dead-interval <n>`, `ip ospf network
 *                  point-to-point|broadcast`; `bandwidth <kbps>` is the serial fragment's spec, widened in this change to
 *                  routed Ethernet ports, subinterfaces and [S18] tunnels (cli/grammar/serial.ts `BANDWIDTH_PORT`).
 * Verification (§5.8, W2 part): `show ip ospf`, `show ip ospf neighbor`, `show ip ospf interface [brief|<if>]`, `show
 * ip route ospf` (the `show.ip-route` handler with the source filter `O`) and the interactive `clear ip ospf process`.
 * (W3, cli part 2): `show ip ospf neighbor detail`, `show ip ospf database [router|network|external]
 * [self-originate]`, `show ip protocols` (the OSPF section, and the [C1] EIGRP section when `router eigrp` runs) and the
 * five OSPF debug categories of §5.8 (`OSPF_DEBUG_CATEGORIES`, the strings the ospf daemon passes to `ctx.debug` and
 * `ctx.transition`). The ospf daemon reads the lines (protocols/ospf/config.ts); the shows read the `ospf-*` tables
 * and the ospf StateView (§2.6).
 *
 * Scope: the `routing` capability (routers and multilayer switches), written as a literal (rule 12: no module-scope
 * read of another module's derived lists). Help strings are original wording (spec §1.6).
 */
import { HMAC_ALGORITHMS } from '../../core/key-chain.js';
import type { ArgSpec, CommandSpec, PortRequirement } from '../../contracts/cli.js';
import type { Capability } from '../../contracts/catalog.js';
import { choiceArg, debugSpecs, type GrammarDebugCategory, ifaceArg, intArg, ipv4Arg, maskArg, NFOS_ONLY, restArg, secretArg, wordArg } from './core-exec.js';

/** Handler ids of the OSPF fragment. Never rename. */
export const OSPF_HANDLERS = {
  configRouterOspf: 'config.router-ospf',
  keyChain: 'config.key-chain',
  chainKey: 'key-chain.key',
  chainValue: 'key-chain.value',
  showKeyChain: 'show.key-chain',
  ospfRouterId: 'ospf.router-id',
  ospfNetwork: 'ospf.network',
  ospfPassiveInterface: 'ospf.passive-interface',
  ospfAutoCost: 'ospf.auto-cost',
  ospfDefaultInformation: 'ospf.default-information',
  ospfMaximumPaths: 'ospf.maximum-paths',
  ifIpOspf: 'if.ip-ospf',
  showIpOspf: 'show.ip-ospf',
  showIpOspfNeighbor: 'show.ip-ospf-neighbor',
  showIpOspfInterface: 'show.ip-ospf-interface',
  execClearIpOspf: 'exec.clear-ip-ospf-process',
  // W3 cli part 2
  showIpOspfDatabase: 'show.ip-ospf-database',
  showIpProtocols: 'show.ip-protocols',
  ospfAreaAuthentication: 'ospf.area-authentication',
  ospfRange: 'ospf.area-range',
  ospfStub: 'ospf.area-stub',
  ospfNssa: 'ospf.area-nssa',
  ospfStatic: 'ospf.redistribute-static',
  ospfFilter: 'ospf.area-filter',
  prefixList: 'config.ip-prefix-list',
  showPrefixList: 'show.ip-prefix-list',
  ifOspfAuthentication: 'ospf.if-authentication',
  showIpOspfBorderRouters: 'show.ip-ospf-border-routers',
} as const;

/** @since P3 Capabilities that run OSPF (the W4 catalog adds the daemon to `routing`, §2.1). */
export const OSPF_CAPABILITIES: readonly Capability[] = Object.freeze(['routing']);

/** @since P3 Arg (`fixedArgs`) naming which `ip ospf …` setting a spec writes. */
export const OSPF_IF_SETTING_ARG = 'setting';
/** @since P3 Values of OSPF_IF_SETTING_ARG, one per interface line. */
export const OSPF_IF_SETTINGS = Object.freeze(['area', 'cost', 'priority', 'hello-interval', 'dead-interval', 'network'] as const);
/** @since P3 Arg (`fixedArgs`) of `passive-interface default`. */
export const OSPF_PASSIVE_DEFAULT_ARG = 'default';
/** @since P3 Arg (`fixedArgs`) of the `show ip ospf interface` forms: `brief` lists one row per interface. */
export const OSPF_SHOW_BRIEF_ARG = 'brief';
/** @since P3 Arg (`fixedArgs`) of `show ip ospf neighbor detail`: one block per neighbour instead of the table. */
export const OSPF_SHOW_DETAIL_ARG = 'detail';
/** @since P3 Arg (`fixedArgs`) of the typed `show ip ospf database` forms: which LSA type to print in full. */
export const OSPF_DB_TYPE_ARG = 'type';
/** @since P3 Values of OSPF_DB_TYPE_ARG (§5.8): router (type 1), network (type 2) and external (type 5) LSAs. */
export const OSPF_DB_TYPES = Object.freeze(['router', 'network', 'external', 'summary', 'asbr-summary', 'nssa-external'] as const);
/** @since P3 Arg (`fixedArgs`) of `show ip ospf database … self-originate`: only the LSAs this router originated. */
export const OSPF_DB_SELF_ARG = 'self';
/** @since P3 The `show ip route` source filter value of `show ip route ospf` (`RouteRow.source`). */
export const OSPF_ROUTE_SOURCE = 'O';

/** The `show ip route` handler id and its source-filter arg (cli/grammar/show.ts `HANDLERS.showIpRoute`, `ROUTE_SOURCE_ARG`). */
const SHOW_IP_ROUTE_HANDLER = 'show.ip-route';
const SHOW_IP_ROUTE_SOURCE_ARG = 'source';

/** @since P3 Largest `maximum-paths` (§5.1). */
export const OSPF_CLI_MAXIMUM_PATHS = 4;
/** @since P3 Largest `auto-cost reference-bandwidth`, Mb/s (§5.1). */
export const OSPF_CLI_REFERENCE_MAX = 4_294_967;

const H = OSPF_HANDLERS;
const OBJ_ON = ['CCNA3.ospf.1'];
const OBJ_RID = ['CCNA3.ospf.7'];
const OBJ_PASSIVE = ['CCNA3.ospf.6'];
const OBJ_COST = ['CCNA3.ospf.5'];
const OBJ_DR = ['CCNA3.ospf.2', 'CCNA3.ospf.3'];
const OBJ_TIMERS = ['CCNA3.ospf.4'];
const OBJ_DEFAULT = ['CCNA3.ospf.13'];
const OBJ_LSDB = ['CCNA3.ospf.8', 'CCNA3.ospf.12'];
const OBJ_LSA_TYPE: Readonly<Record<(typeof OSPF_DB_TYPES)[number], readonly string[]>> = Object.freeze({
  router: ['CCNA3.ospf.12'],
  network: ['CCNA3.ospf.12'],
  external: ['CCNA3.ospf.13'],
  summary: ['CCNA3.ospf.12'],
  'asbr-summary': ['CCNA3.ospf.13'],
  'nssa-external': ['P5.ENARSI.ospf-nssa.export'],
});
const OBJ_PROTOCOLS = ['CCNA3.ospf.1', 'CCNA3.eigrp.1'];

/**
 * @since P3 The OSPF debug categories (§5.8, binding across the daemon and cli seam: protocols/ospf.ts `OSPF_DEBUG`
 * passes exactly these strings to `ctx.debug` and `ctx.transition`), offered where OSPF runs. Written as literals (rule
 * 12); cli.debug.p3.test.ts pins them to the daemon's constants.
 */
export const OSPF_DEBUG_CATEGORIES: readonly GrammarDebugCategory[] = Object.freeze([
  { category: 'ip ospf adj', help: 'Trace OSPF interface and neighbour state changes and the DR/BDR elections', requiresAny: OSPF_CAPABILITIES, since: 'P3' },
  { category: 'ip ospf hello', help: 'Trace OSPF hellos sent and received, and every refused hello with its reason', requiresAny: OSPF_CAPABILITIES, since: 'P3' },
  { category: 'ip ospf flood', help: 'Trace OSPF updates, requests and acknowledgements, and LSAs installed or flushed', requiresAny: OSPF_CAPABILITIES, since: 'P3' },
  { category: 'ip ospf spf', help: 'Trace OSPF shortest-path runs, their reasons and the route changes they make', requiresAny: OSPF_CAPABILITIES, since: 'P3' },
  { category: 'ip ospf packet', help: 'Trace every OSPF packet sent or received, one line each', requiresAny: OSPF_CAPABILITIES, since: 'P3' },
]);

/** @since P3 Objectives of the OSPF debug categories. */
export const OSPF_DEBUG_OBJECTIVES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'ip ospf adj': OBJ_DR,
  'ip ospf hello': OBJ_TIMERS,
  'ip ospf flood': OBJ_LSDB,
  'ip ospf spf': ['CCNA3.ospf.8'],
  'ip ospf packet': OBJ_ON,
});

const GLOBAL = {
  mode: 'config',
  privilege: 15,
  grammars: NFOS_ONLY,
  requiresAny: OSPF_CAPABILITIES,
  since: 'P3',
} as const;

const ROUTER = {
  mode: 'config-router',
  privilege: 15,
  allowNo: true,
  grammars: NFOS_ONLY,
  requiresAny: OSPF_CAPABILITIES,
  since: 'P3',
} as const;

/** Interface lines of OSPF: any port that holds an L3 address (routed, serial, subinterface, SVI, loopback). */
const OSPF_PORT: PortRequirement = Object.freeze<PortRequirement>({
  roles: ['routed', 'wan', 'subif', 'svi', 'virtual', 'tunnel'],
  mismatch: '% OSPF runs on routed interfaces; enter "no switchport" first or use the VLAN interface.',
});

const IF_LINE = {
  mode: ['config-if', 'config-subif'],
  privilege: 15,
  allowNo: true,
  grammars: NFOS_ONLY,
  requiresAny: OSPF_CAPABILITIES,
  portRequires: OSPF_PORT,
  since: 'P3',
} as const;

const PID_ARG: ArgSpec = intArg('OSPF process number (local to this device)', 1, 65535);
/**
 * The area: a number 0-4294967295 (kept as typed) or dotted (normalised) — the parser's dotted-or-number reading of an
 * `ipv4` arg with bounds (cli/parser.ts `ospfAreaArg`), written as data here so this fragment reads no other module at
 * load time (rule 12).
 */
const AREA_ARG: ArgSpec = Object.freeze({ type: 'ipv4', help: 'Area: a number (0 is the backbone) or a dotted id such as 0.0.0.0', min: 0, max: 4_294_967_295 });

/** `ip ospf <setting> <value>` specs. */
function ipOspf(setting: (typeof OSPF_IF_SETTINGS)[number], path: string[], help: string, args: Record<string, ArgSpec>, objectives: readonly string[]): CommandSpec {
  return { ...IF_LINE, path, help, args, handler: H.ifIpOspf, noArgsOptional: true, fixedArgs: { [OSPF_IF_SETTING_ARG]: setting }, objectives };
}

/**
 * The `show ip ospf database [router|network|external] [self-originate]` specs (§5.8): the plain form lists every LSA
 * by type, one line each; the typed forms print one block per LSA of that type.
 */
function ospfDatabaseSpecs(): CommandSpec[] {
  const base = { mode: '@exec', privilege: 1, handler: H.showIpOspfDatabase, filterable: true, grammars: NFOS_ONLY, requiresAny: OSPF_CAPABILITIES, since: 'P3' } as const;
  const self = { [OSPF_DB_SELF_ARG]: 'self-originate' };
  const out: CommandSpec[] = [
    { ...base, path: ['show', 'ip', 'ospf', 'database'], help: 'The link-state database: one line per LSA this router holds', objectives: OBJ_LSDB },
    { ...base, path: ['show', 'ip', 'ospf', 'database', 'self-originate'], help: 'Only the LSAs this router originated', fixedArgs: self, objectives: OBJ_LSDB },
  ];
  const typeHelp: Readonly<Record<(typeof OSPF_DB_TYPES)[number], string>> = {
    router: "Router LSAs (type 1) in full: each router's links and their costs",
    network: "Network LSAs (type 2) in full: each segment's mask and attached routers",
    external: 'External LSAs (type 5) in full: routes from outside OSPF, such as a default route',
    summary: 'Summary LSAs (type 3): networks reached through another area',
    'asbr-summary': 'ASBR summary LSAs (type 4): paths to AS boundary routers',
    'nssa-external': 'Type 7 routes within an NSSA, including the propagation bit and forwarding address',
  };
  for (const type of OSPF_DB_TYPES) {
    out.push({ ...base, since: type === 'nssa-external' ? 'P4' : type === 'summary' || type === 'asbr-summary' ? 'P3c' : 'P3', path: ['show', 'ip', 'ospf', 'database', type], help: typeHelp[type], fixedArgs: { [OSPF_DB_TYPE_ARG]: type }, objectives: OBJ_LSA_TYPE[type] });
    out.push({
      ...base,
      since: type === 'nssa-external' ? 'P4' : type === 'summary' || type === 'asbr-summary' ? 'P3c' : 'P3',
      path: ['show', 'ip', 'ospf', 'database', type, 'self-originate'],
      help: 'Only the LSAs this router originated',
      fixedArgs: { [OSPF_DB_TYPE_ARG]: type, ...self },
      objectives: OBJ_LSA_TYPE[type],
    });
  }
  return out;
}

const CHAIN = { ...GLOBAL, allowNo: true, since: 'P4', objectives: ['P5.ENARSI.ospf-auth'] } as const;
const KEY = { ...CHAIN, mode: 'config-keychain-key', noArgsOptional: true, handler: H.chainValue } as const;
const NAME = wordArg('Key chain name', { maxLength: 63 });

/** The OSPF command table. */
export const OSPF_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  { ...CHAIN, path: ['key', 'chain', '<name>'], args: { name: NAME }, help: 'Configure a chain of timed routing keys',
    entersMode: 'config-keychain', sessionEffect: 'enter-mode', handler: H.keyChain },
  { ...CHAIN, mode: 'config-keychain', path: ['key', '<id>'], args: { id: intArg('Key identifier', 1, 255) },
    help: 'Configure one key', entersMode: 'config-keychain-key', sessionEffect: 'enter-mode', handler: H.chainKey },
  { ...KEY, path: ['key-string', '<value>'], args: { value: secretArg('Shared simulation key', 128) },
    help: 'Set the shared key material', fixedArgs: { kind: 'key-string' } },
  { ...KEY, path: ['cryptographic-algorithm', '<value>'], args: { value: choiceArg('Authentication algorithm', HMAC_ALGORITHMS) },
    help: 'Select the message authentication algorithm', fixedArgs: { kind: 'cryptographic-algorithm' } },
  ...['send-lifetime', 'accept-lifetime'].map(kind => ({ ...KEY, path: [kind, '<value>'],
    args: { value: restArg('[local] time day month year, then infinite, duration seconds or end time and date', 100) },
    help: kind === 'send-lifetime' ? 'Limit when this key signs packets' : 'Limit when this key verifies packets', fixedArgs: { kind } })),
  { ...IF_LINE, since: 'P4', path: ['ip', 'ospf', 'authentication', 'key-chain', '<name>'], args: { name: NAME }, noArgsOptional: true,
    help: 'Authenticate OSPFv2 packets using timed keys', handler: H.ifOspfAuthentication, fixedArgs: { setting: 'key-chain' },
    objectives: CHAIN.objectives },
  { mode: '@exec', privilege: 1, grammars: NFOS_ONLY, requiresAny: OSPF_CAPABILITIES, since: 'P4', filterable: true,
    path: ['show', 'key', 'chain', '<name>'], args: { name: { ...NAME, optional: true } }, handler: H.showKeyChain,
    help: 'Inspect key identifiers, lifetimes and active send and receive keys', objectives: CHAIN.objectives },
  {
    ...GLOBAL, since: 'P4', allowNo: true,
    path: ['ip', 'prefix-list', '<name>', '<entry>'], handler: H.prefixList,
    help: 'Select IPv4 route prefixes in sequence order',
    args: { name: wordArg('Prefix list name', { maxLength: 63 }),
      entry: { ...restArg('[seq N] permit|deny A.B.C.D/L [ge MIN] [le MAX]', 110), optional: true } },
    objectives: ['P5.ENARSI.ospf-summary'],
  },
  {
    mode: '@exec', privilege: 1, grammars: NFOS_ONLY, requiresAny: OSPF_CAPABILITIES, since: 'P4', filterable: true,
    path: ['show', 'ip', 'prefix-list', '<name>', '<prefix>'], handler: H.showPrefixList,
    help: 'List route prefix rules or test a particular prefix',
    args: { name: wordArg('Prefix list name', { optional: true, maxLength: 63 }),
      prefix: wordArg('Route to test in A.B.C.D/L notation', { optional: true, maxLength: 18 }) },
    objectives: ['P5.ENARSI.ospf-summary'],
  },
  {
    ...ROUTER, since: 'P4', path: ['area', '<area>', 'nssa', '<options>'],
    args: { area: AREA_ARG, options: { ...restArg('[default-information-originate] [no-summary] [no-redistribution] [translate type7 [always] [suppress-fa]]', 200), optional: true } },
    help: 'Permit area-local external advertisements and configure border translation',
    handler: H.ospfNssa, objectives: ['P5.ENARSI.ospf-nssa.area', 'P5.ENARSI.ospf-nssa.translate'],
  },
  {
    ...ROUTER, since: 'P4', path: ['redistribute', 'static', '<options>'],
    args: { options: { ...restArg('[subnets] [metric 0-16777214] [metric-type 1|2] [tag number] [nssa-only]', 128), optional: true } },
    help: 'Advertise installed static routes in OSPF', handler: H.ospfStatic, objectives: ['P5.ENARSI.ospf-nssa.export'],
  },
  {
    ...ROUTER, since: 'P4', path: ['area', '<area>', 'stub', '<mode>'],
    args: { area: AREA_ARG, mode: choiceArg('On the border, advertise only a default into this area', ['no-summary'], true) },
    help: 'Exclude external LSAs from a non-backbone area', handler: H.ospfStub, fixedArgs: { kind: 'stub' }, objectives: ['P5.ENCOR.ospf-areas'],
  },
  {
    ...ROUTER, since: 'P4', path: ['area', '<area>', 'default-cost', '<cost>'], noArgsOptional: true,
    args: { area: AREA_ARG, cost: intArg('Default summary cost (default 1)', 0, 16777214) },
    help: 'Set the border router’s default cost for a stub area', handler: H.ospfStub, fixedArgs: { kind: 'default-cost' }, objectives: ['P5.ENCOR.ospf-areas'],
  },
  {
    ...ROUTER, since: 'P4', path: ['area', '<area>', 'range', '<network>', '<mask>', '<options>'],
    args: { area: AREA_ARG, network: ipv4Arg('First address of the aggregate'), mask: maskArg('Aggregate mask'),
      options: { ...restArg('[advertise | not-advertise] [cost N]', 55), optional: true } },
    help: 'Summarize intra-area routes at the area border', handler: H.ospfRange, objectives: ['P5.ENARSI.ospf-summary'],
  },
  {
    ...ROUTER, since: 'P4', path: ['area', '<area>', 'filter-list', 'prefix', '<name>', '<direction>'],
    args: { area: AREA_ARG, name: wordArg('IPv4 prefix list', { maxLength: 63 }),
      direction: choiceArg('Apply to type 3 advertisements entering or leaving the area', ['in', 'out']) },
    help: 'Filter inter-area network advertisements', handler: H.ospfFilter, objectives: ['P5.ENARSI.ospf-summary'],
  },
  { ...ROUTER, since: 'P3c', path: ['area', '<area>', 'authentication', '<type>'], args: { area: AREA_ARG, type: choiceArg('Authentication mode (plain password when omitted)', ['message-digest'], true) }, help: 'Require authentication on interfaces in this area', handler: H.ospfAreaAuthentication, objectives: OBJ_ON },
  { ...IF_LINE, since: 'P3c', path: ['ip', 'ospf', 'authentication', '<type>'], args: { type: choiceArg('Override the area authentication mode', ['message-digest', 'null'], true) }, help: 'Set interface OSPF authentication', handler: H.ifOspfAuthentication, fixedArgs: { setting: 'authentication' }, objectives: OBJ_ON },
  { ...IF_LINE, since: 'P3c', noArgsOptional: true, path: ['ip', 'ospf', 'authentication-key', '<key>'], args: { key: secretArg('Shared OSPF password; the first eight bytes are used') }, help: 'Set the OSPF plain-password key', handler: H.ifOspfAuthentication, fixedArgs: { setting: 'authentication-key' }, objectives: OBJ_ON },
  { ...IF_LINE, since: 'P3c', noArgsOptional: true, path: ['ip', 'ospf', 'message-digest-key', '<id>', 'md5', '<key>'], args: { id: intArg('Key identifier', 1, 255), key: secretArg('Shared OSPF keyed-MD5 secret') }, help: 'Add or replace an OSPF MD5 key', handler: H.ifOspfAuthentication, fixedArgs: { setting: 'message-digest-key' }, objectives: OBJ_ON },
  { ...IF_LINE, since: 'P3c', path: ['ip', 'ospf', 'message-digest-key', '<id>'], args: { id: intArg('Key identifier to remove with no', 1, 255) }, help: 'Remove this key with no; add md5 and a secret to configure it', handler: H.ifOspfAuthentication, fixedArgs: { setting: 'message-digest-key' }, objectives: OBJ_ON },
  { ...IF_LINE, since: 'P3c', path: ['ip', 'ospf', 'mtu-ignore'], help: 'Skip the received database-description MTU check', handler: H.ifOspfAuthentication, fixedArgs: { setting: 'mtu-ignore' }, objectives: OBJ_ON },
  { mode: '@exec', privilege: 1, grammars: NFOS_ONLY, requiresAny: OSPF_CAPABILITIES, since: 'P3c', filterable: true, path: ['show', 'ip', 'ospf', 'border-routers'], help: 'Reachable area and AS boundary routers with costs and next hops', handler: H.showIpOspfBorderRouters, objectives: OBJ_LSDB },
  {
    ...GLOBAL,
    path: ['router', 'ospf', '<pid>'],
    help: 'Start or configure the OSPF process',
    args: { pid: PID_ARG },
    handler: H.configRouterOspf,
    allowNo: true,
    entersMode: 'config-router',
    sessionEffect: 'enter-mode',
    objectives: OBJ_ON,
  },
  {
    // `router ospf <pid>` typed inside config-router: `router` would otherwise abbreviate `router-id` there, and the
    // line would never fall back to the global mode (cli/runtime.ts falls back on unrecognized lines only). Hidden.
    ...GLOBAL,
    mode: 'config-router',
    path: ['router', 'ospf', '<pid>'],
    help: 'Start or configure the OSPF process',
    args: { pid: PID_ARG },
    handler: H.configRouterOspf,
    allowNo: true,
    hidden: true,
    entersMode: 'config-router',
    sessionEffect: 'enter-mode',
    objectives: OBJ_ON,
  },
  {
    ...ROUTER,
    path: ['router-id', '<id>'],
    help: 'Fixed router ID, written like an IPv4 address',
    args: { id: ipv4Arg('Router ID') },
    handler: H.ospfRouterId,
    noArgsOptional: true,
    objectives: OBJ_RID,
  },
  {
    ...ROUTER,
    path: ['network', '<address>', '<wildcard>', 'area', '<area>'],
    help: 'Run OSPF on the interfaces whose address falls in this range',
    args: {
      address: ipv4Arg('Network address'),
      wildcard: ipv4Arg('Wildcard mask: 1 bits are ignored (0.0.0.255 = a /24, 0.0.0.0 = one address)'),
      area: AREA_ARG,
    },
    handler: H.ospfNetwork,
    noArgsOptional: true,
    objectives: OBJ_ON,
  },
  {
    ...ROUTER,
    path: ['passive-interface', '<iface>'],
    help: 'Stop sending hellos on an interface while still advertising its network',
    args: { iface: ifaceArg('Interface to keep silent') },
    handler: H.ospfPassiveInterface,
    objectives: OBJ_PASSIVE,
  },
  {
    ...ROUTER,
    path: ['passive-interface', 'default'],
    help: 'Keep every interface silent unless "no passive-interface <if>" names it',
    handler: H.ospfPassiveInterface,
    fixedArgs: { [OSPF_PASSIVE_DEFAULT_ARG]: 'default' },
    objectives: OBJ_PASSIVE,
  },
  {
    ...ROUTER,
    path: ['auto-cost', 'reference-bandwidth', '<mbps>'],
    help: 'Bandwidth that costs 1, in Mb/s (default 100); set it alike on every router',
    args: { mbps: intArg('Reference bandwidth in Mb/s', 1, OSPF_CLI_REFERENCE_MAX) },
    handler: H.ospfAutoCost,
    noArgsOptional: true,
    objectives: OBJ_COST,
  },
  {
    ...ROUTER,
    path: ['default-information', 'originate', '<always>'],
    help: 'Advertise this router\'s default route to the area',
    args: { always: choiceArg('always: advertise it even when this router has no default route', ['always'], true) },
    handler: H.ospfDefaultInformation,
    noArgsOptional: true,
    objectives: OBJ_DEFAULT,
  },
  {
    ...ROUTER,
    path: ['maximum-paths', '<paths>'],
    help: 'Equal-cost paths installed per destination (default 4)',
    args: { paths: intArg('Number of paths', 1, OSPF_CLI_MAXIMUM_PATHS) },
    handler: H.ospfMaximumPaths,
    noArgsOptional: true,
    objectives: OBJ_ON,
  },
  ipOspf('area', ['ip', 'ospf', '<pid>', 'area', '<area>'], 'Run OSPF on this interface in an area, whatever the network lines say', { pid: PID_ARG, area: AREA_ARG }, OBJ_ON),
  ipOspf('cost', ['ip', 'ospf', 'cost', '<cost>'], 'Fixed cost of this interface instead of the bandwidth-based one', { cost: intArg('Cost', 1, 65535) }, OBJ_COST),
  ipOspf('priority', ['ip', 'ospf', 'priority', '<priority>'], 'Priority in the designated router election (0 never becomes DR)', { priority: intArg('Priority (default 1)', 0, 255) }, OBJ_DR),
  ipOspf('hello-interval', ['ip', 'ospf', 'hello-interval', '<seconds>'], 'Seconds between hellos (default 10); must match the neighbours', { seconds: intArg('Seconds', 1, 65535) }, OBJ_TIMERS),
  ipOspf('dead-interval', ['ip', 'ospf', 'dead-interval', '<seconds>'], 'Seconds without a hello before a neighbour is declared down (default 4 x hello)', { seconds: intArg('Seconds', 1, 65535) }, OBJ_TIMERS),
  ipOspf('network', ['ip', 'ospf', 'network', '<type>'], 'Treat this interface as a point-to-point link or a broadcast segment', {
    type: choiceArg('point-to-point: no election; broadcast: elect a DR and a BDR', ['point-to-point', 'broadcast']),
  }, OBJ_DR),
  {
    path: ['show', 'ip', 'ospf'],
    mode: '@exec',
    privilege: 1,
    help: 'The OSPF process: router ID, timers, SPF runs and areas',
    handler: H.showIpOspf,
    filterable: true,
    grammars: NFOS_ONLY,
    requiresAny: OSPF_CAPABILITIES,
    since: 'P3',
    objectives: OBJ_ON,
  },
  {
    path: ['show', 'ip', 'ospf', 'neighbor'],
    mode: '@exec',
    privilege: 1,
    help: 'OSPF neighbours with their state, role and dead timer',
    handler: H.showIpOspfNeighbor,
    filterable: true,
    grammars: NFOS_ONLY,
    requiresAny: OSPF_CAPABILITIES,
    since: 'P3',
    objectives: OBJ_DR,
  },
  {
    path: ['show', 'ip', 'ospf', 'interface', '<iface>'],
    mode: '@exec',
    privilege: 1,
    help: 'OSPF settings and state of each interface (or one)',
    args: { iface: ifaceArg('Limit the output to one interface', { optional: true }) },
    handler: H.showIpOspfInterface,
    filterable: true,
    grammars: NFOS_ONLY,
    requiresAny: OSPF_CAPABILITIES,
    since: 'P3',
    objectives: OBJ_DR,
  },
  {
    path: ['show', 'ip', 'ospf', 'interface', 'brief'],
    mode: '@exec',
    privilege: 1,
    help: 'One line per OSPF interface',
    handler: H.showIpOspfInterface,
    fixedArgs: { [OSPF_SHOW_BRIEF_ARG]: 'brief' },
    filterable: true,
    grammars: NFOS_ONLY,
    requiresAny: OSPF_CAPABILITIES,
    since: 'P3',
    objectives: OBJ_DR,
  },
  {
    path: ['show', 'ip', 'ospf', 'neighbor', 'detail'],
    mode: '@exec',
    privilege: 1,
    help: 'Every OSPF neighbour in full: area, state, role, timers and queue',
    handler: H.showIpOspfNeighbor,
    fixedArgs: { [OSPF_SHOW_DETAIL_ARG]: 'detail' },
    filterable: true,
    grammars: NFOS_ONLY,
    requiresAny: OSPF_CAPABILITIES,
    since: 'P3',
    objectives: OBJ_DR,
  },
  ...ospfDatabaseSpecs(),
  {
    path: ['show', 'ip', 'protocols'],
    mode: '@exec',
    privilege: 1,
    help: 'The routing processes: what they advertise, their settings and where their routes come from',
    handler: H.showIpProtocols,
    filterable: true,
    grammars: NFOS_ONLY,
    requiresAny: OSPF_CAPABILITIES,
    since: 'P3',
    objectives: OBJ_PROTOCOLS,
  },
  {
    path: ['show', 'ip', 'route', 'ospf'],
    mode: '@exec',
    privilege: 1,
    help: 'Only the routes OSPF learned',
    handler: SHOW_IP_ROUTE_HANDLER,
    fixedArgs: { [SHOW_IP_ROUTE_SOURCE_ARG]: OSPF_ROUTE_SOURCE },
    filterable: true,
    grammars: NFOS_ONLY,
    requiresAny: OSPF_CAPABILITIES,
    since: 'P3',
    objectives: OBJ_ON,
  },
  {
    path: ['clear', 'ip', 'ospf', 'process'],
    mode: 'priv-exec',
    privilege: 15,
    help: 'Restart OSPF: drop every neighbour and use a new router ID',
    handler: H.execClearIpOspf,
    interactive: true,
    grammars: NFOS_ONLY,
    requiresAny: OSPF_CAPABILITIES,
    since: 'P3',
    objectives: OBJ_RID,
  },
  // W3 cli part 2: `debug ip ospf adj|hello|flood|spf|packet` (§5.8)
  ...debugSpecs(OSPF_DEBUG_CATEGORIES, OSPF_DEBUG_OBJECTIVES),
]);
