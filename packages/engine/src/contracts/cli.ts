/**
 * CLI emulation subsystem (spec §7; ARCHITECTURE-P1 D2, D9, §3.10, §3.12–§3.13).
 *
 * Commands are DATA (§7.2): a tree of `CommandSpec`s with typed args, modes,
 * privilege levels and a handler id. From that one table the runtime derives
 * `?` help, tab completion, `%` error messages with a caret, and per-mode
 * availability.
 *
 * The line editor (history, ^A/^E/^W/^U, keystroke echo) lives in the
 * terminal adapter on the UI side. The engine receives WHOLE LINES via `exec`
 * and answers completion/help queries for partial lines. Command output that
 * arrives over sim time (ping replies) is streamed as `cliOutput` trace events
 * while the session is `busy`; `interrupt` implements ^Shift+6 / ^C.
 *
 * SCOPING (P0.5, D2): a spec is available iff its mode and privilege allow it AND the device's
 * `cli.grammar` ∈ `grammars` (default DEFAULT_GRAMMARS) AND every `requires` capability and at least
 * one `requiresAny` capability is in the device's EFFECTIVE capabilities (`DeviceRuntime.capabilities`)
 * AND (P2) no `excludesAny` capability is.
 * `portRequires` is evaluated against the session's selected interface: failing specs are hidden from
 * `?` and Tab, and a line typed in full returns `portRequires.mismatch ?? CLI_MESSAGES.portUnsupported`
 * at the column of the spec's first literal. (The P0 `kinds` gate was deleted at the P0.5 exit gate.)
 * Scope results are cached per (grammar, mode, privilege, capability set, portsVersion).
 *
 * LEGAL (spec §1.6): command SYNTAX may mirror IOS; help strings, error
 * messages, banners and `show` output wording MUST be original. Do not copy
 * vendor text verbatim.
 */
import type { DeviceId, PortId, PortRef, ProcessName, SessionId } from './ids.js';
import type { ConfigAst } from './config.js';
import type { Action, CliRemoteAction, ConfigOrigin, DebugEvent, ProcessRequest, RemoteCliAction, StateView } from './process.js';
import type { PortKind, PortView } from './port.js';
import type { RadioPortView } from './rf.js';
import type { AirView } from './medium.js';
import type { DeviceTables, TableName } from './tables.js';
import type { SimTime } from './time.js';
import type { DeviceCatalog, DeviceModel, DeviceRuntime } from './device.js';
import type { TraceEvent, TraceSink } from './trace.js';
import type { DeviceClockView } from './clock.js';
import type { EgressQueueView } from './link.js';
import type { PortSnapshot } from './snapshot.js';
import type { BuildStage, Capability, CliGrammar, DefaultsProfile, PortRole } from './catalog.js';
import type { FileSystemId, FileSystemListing, StoredFile, StoredFileMeta } from './storage.js';

export type CliMode =
  | 'user-exec'
  | 'priv-exec'
  | 'config'
  | 'config-if'
  | 'config-line'
  // ── P0.5 / P1 ──
  | 'login'
  | 'dhcp-config'
  | 'config-router'
  | 'config-subif'
  | 'config-vlan'
  // ── P2 (ARCHITECTURE-P2 §2.11) ──
  /** @since P2 `interface range …`: the session holds a port list and applies each line to each port. */
  | 'config-if-range'
  /** @since P2 `ipv6 dhcp pool <name>`. */
  | 'config-dhcpv6'
  /** @since P2 `ip access-list standard <name>`. */
  | 'config-std-nacl'
  /** @since P2 (wireless) `wlan <id> <profile> <ssid>` on the controller. */
  | 'config-wlan'
  /** @since P2 (wireless) `wlc-interface <name>` on the controller. */
  | 'config-wlc-if'
  // ── P3 (ARCHITECTURE-P3 §2.11; registered RESERVED in MODES until the cli item whose grammar enters them) ──
  /** @since P3 `ip access-list extended <name|number>`. */
  | 'config-ext-nacl'
  /** @since P3 `class-map [match-all|match-any] <name>`. */
  | 'config-cmap'
  /** @since P3 `policy-map <name>`. */
  | 'config-pmap'
  /** @since P3 `class <name>` under a policy-map. */
  | 'config-pmap-c'
  /** @since P3 [C1] `router eigrp <as>` (prompt `(config-router)#`, the refinement of router entries whose second token is eigrp). */
  | 'config-router-eigrp'
  /** @since P3 [C13] `crypto ikev2 keyring <name>`. */
  | 'config-ikev2-keyring'
  /** @since P3 [C13] `peer <name>` under a keyring. */
  | 'config-ikev2-keyring-peer'
  /** @since P3 [C13] `crypto ikev2 profile <name>`. */
  | 'config-ikev2-profile'
  /** @since P3 [C13] `crypto ipsec profile <name>`. */
  | 'config-ipsec-profile'
  // ── P3c (ARCHITECTURE-P3C §2.11; registered RESERVED in MODES until the W3a cli item whose grammar enters them) ──
  /** @since P3c [S6] `ipv6 router ospf <pid>` (prompt `(config-rtr)#`). */
  | 'config-rtr'
  /** @since P3c [S11] `ipv6 access-list <name>`. */
  | 'config-ipv6-acl'
  /** @since P3c [S14] `arp access-list <name>`. */
  | 'config-arp-nacl'
  /** @since P3c [S31] ROM monitor after a break in the boot window (prompt `rommon N >`, N counting the lines typed). */
  | 'rommon'
  | 'config-ra-guard'
  | 'config-dhcp-guard'
  | 'config-nd-inspection'
  | 'config-time-range'
  | 'config-ip-sla'
  | 'config-sec-zone'
  | 'config-sec-zone-pair'
  | 'config-app-policy'
  | 'config-cp'
  | 'config-cmap-inspect'
  | 'config-pmap-inspect'
  | 'config-pmap-inspect-c'
  | 'config-archive'
  | 'config-track'
  | 'config-route-map'
  | 'config-keychain'
  | 'config-keychain-key'
  | (string & {});

export type PrivilegeLevel = 0 | 1 | 15;

export type ArgType =
  | 'word' // any single token
  | 'int'
  | 'ipv4'
  | 'ipv4-mask' // dotted mask
  | 'ipv4-prefix' // a.b.c.d/len
  | 'mac'
  | 'interface' // short or long port name, completed from the device's ports
  | 'rest' // everything to end of line (banner text, description)
  | 'choice'
  // ── P1 ──
  | 'ipv6' // X:X:X:X::X, normalised to RFC 5952
  | 'ipv6-prefix' // X:X:X:X::X/<0-128>
  | 'ip' // IPv4 or IPv6
  | 'host' // IPv4, IPv6 or DNS name (ping, tracert, nslookup)
  | 'hostname' // DNS label / FQDN
  | 'url' // [S29] @since P3c also tftp://host/file, flash:name, nvram:startup-config (the name exists since P1)
  | 'hex'
  | 'secret' // the terminal may mask; stored hashed where the rule says so
  | 'int-range' // 1-4,7
  | 'quoted' // "text with spaces" or one token
  // ── P2 ──
  | 'vlan-list' // @since P2 10,20,30-35 (1-4094)
  | 'mac-any' // @since P2 aabb.cc00.0100 or aa:bb:cc:00:01:00, normalised to canonical
  | 'if-range'; // @since P2 fa0/1 - 12, gi0/1

/** Dynamic completion sources for args. */
export type CompletionSource = 'interfaces' | 'host-adapters' | 'virtual-interfaces' | 'ssids-seen' | 'dhcp-pools' | (string & {});

/** Per-port requirement evaluated against the session's selected interface (top `interface` context entry). */
export interface PortRequirement {
  /** Live effective role must be one of these (after `no switchport` etc.). */
  roles?: readonly PortRole[];
  kinds?: readonly PortKind[];
  /** Serial: the attached cable end must be DCE (true) or DTE (false) — `PortState.phy.dce`. */
  dce?: boolean;
  /** Original message printed when the command is typed in full on a non-matching port. */
  mismatch?: string;
}

export interface ArgSpec {
  type: ArgType;
  help: string;
  choices?: readonly string[];
  min?: number;
  max?: number;
  optional?: boolean;
  /** @since P0.5 Dynamic completion from device state. */
  completion?: CompletionSource;
  /** @since P0.5 Extra JS RegExp source (no flags) the token must fully match. */
  pattern?: string;
  /** @since P0.5 For 'interface' args: only ports satisfying this are valid and completed. */
  portFilter?: PortRequirement;
  /** @since P0.5 */
  maxLength?: number;
}

/**
 * A command. `path` tokens are literals unless wrapped in `<>` which names an
 * arg from `args`. Literals may be abbreviated by the user to any unambiguous
 * prefix (IOS behaviour). Example:
 *   { path: ['ip','address','<addr>','<mask>'], mode: 'config-if', ... }
 * `mode` may also name a class selector ('@exec' | '@config' | '@auth' | '@all') from P0.5.
 */
export interface CommandSpec {
  path: readonly string[];
  mode: CliMode | readonly CliMode[];
  privilege: PrivilegeLevel;
  /** Help shown for the LAST literal token of `path` in `?` listings. Original wording. */
  help: string;
  args?: Readonly<Record<string, ArgSpec>>;
  /** Executing this command changes the session mode (e.g. `configure terminal` → 'config'). */
  entersMode?: CliMode;
  /** Whether `no <path>` is accepted. */
  allowNo?: boolean;
  /** Handler id resolved by the CLI runtime's handler registry. */
  handler: string;
  /** Curriculum objective tags (spec §2.8). */
  objectives?: readonly string[];
  /** If true, this command is a NetForge extension, marked as non-standard in help (spec §7.6). */
  extension?: boolean;
  /** Output may be piped through `| section|include|exclude|begin <pattern>`; the parser handles the filter generically. */
  filterable?: boolean;
  /** Constant args merged into the handler's `args` (e.g. `debug ip icmp` → `{ category: 'ip icmp' }`), so several literal paths can share one handler. */
  fixedArgs?: Readonly<Record<string, string>>;
  /** When negated (`no <path>`), the command's args may be omitted (`no ip address`, `no description`). */
  noArgsOptional?: boolean;
  /** A shorter, complete negative form ending after exactly this many path tokens, including keywords. */
  noPrefixLength?: number;

  // ── P0.5 scoping and behaviour flags ──
  /** @since P0.5 Grammars the spec exists in (default DEFAULT_GRAMMARS). Host-shell specs: ['host']; network OS specs: ['nfos']. */
  grammars?: readonly CliGrammar[];
  /** @since P0.5 All of these effective capabilities are required. */
  requires?: readonly Capability[];
  /** @since P0.5 At least one of these effective capabilities is required. */
  requiresAny?: readonly Capability[];
  /**
   * @since P2 (optional by meaning) Absent = no exclusion (W7 fix, ARCHITECTURE-P2 §9.2 W7 item 29b, §2.15). None of
   * these effective capabilities may be present. The only negative gate: the wireless controller's capabilities are a
   * superset of a plain bridge's (`switching`), so the bare `switchport` line, which a bridge keeps, is scoped off the
   * controller (§2.2 `CONTROLLER_PORT_SWITCHPORT`: "the grammar accepts no switchport line there") only this way.
   */
  excludesAny?: readonly Capability[];
  /**
   * @since P3 (optional by meaning; ruling R59 (c), W7 integration, §9.2 item 44h) Absent = no process gate. At least
   * one of these daemons must be in the device's process list (`DeviceModel.processes`, what the model runs at its
   * catalog stage with its registry). The developer host's shell (`cli/grammar/devhost.ts`) is offered only where the
   * script host runs; no capability gate can say so, because a stage-P1/P2 NF-DEVHOST, or one whose registry lacks the
   * daemon, has the shipped model's capabilities (`programmable`'s only process row is `since: 'P3'`).
   */
  requiresAnyProcess?: readonly ProcessName[];
  /** @since P0.5 Selected-interface requirement (config-if family). */
  portRequires?: PortRequirement;
  /** @since P0.5 Starts a blocking job (ping, tracert, nslookup, renew); refused in headless configure. */
  job?: boolean;
  /** @since P1 May ask for input (password, confirm); refused in headless configure. */
  interactive?: boolean;
  /** @since P0.5 Changes session state beyond config (derives `do` blocking): 'enter-mode' | 'privilege' | 'close'. */
  sessionEffect?: 'enter-mode' | 'privilege' | 'close';
  /** @since P0.5 Executable but excluded from `?` listings (compatibility aliases). */
  hidden?: boolean;
  /** @since P0.5 Stage the spec ships in (grammar goldens per stage). */
  since?: BuildStage;
}

/** Grammars a spec applies to when `grammars` is omitted (P0 kind-less semantics). */
export const DEFAULT_GRAMMARS: readonly CliGrammar[] = ['nfos', 'host'];

export interface CliError {
  /** Original wording, e.g. "Unrecognized command", "Incomplete command", "Invalid input detected at the marked position". */
  message: string;
  /** 0-based column of the offending token, for the caret line. Undefined for incomplete-command errors. */
  column?: number;
}

/** @since P1 Input the session waits for (the next exec line is the answer; not parsed, not recorded in history). */
export interface CliInputRequest {
  kind: 'secret' | 'text' | 'confirm';
  /** Original wording, e.g. 'Password: '. */
  prompt: string;
}

export interface CliResult {
  /** Text to print (may be empty). No trailing prompt — the terminal adds it from `prompt`. */
  output: string;
  error?: CliError;
  mode: CliMode;
  prompt: string;
  /** True when the command started a job (ping) and the session waits for `cliDone`. */
  busy: boolean;
  /** Session was closed by this command (`exit` at user-exec / `logout`). */
  closed?: boolean;
  /** @since P1 The terminal must mask (secret) / expect y/n (confirm) for the next line. */
  input?: CliInputRequest;
}

export interface CliCompletionItem {
  token: string;
  help: string;
  /** Arg placeholders (e.g. `A.B.C.D`) are not completable. */
  isArg?: boolean;
}

export interface CliCompletion {
  /** Candidates for the current partial token. Empty when `error` is set. */
  items: CliCompletionItem[];
  /** If exactly one literal completes, the text to append to the line. */
  insert?: string;
  /** `<cr>` is a valid completion (the line is executable as-is). */
  cr?: boolean;
  /**
   * Set when `partial` cannot be parsed up to the cursor (unrecognized or
   * ambiguous token, wrong mode/privilege). `items` is then empty and the
   * terminal prints `message` with a caret at `column`, exactly as for `exec`
   * errors. Original wording (spec §1.6).
   */
  error?: CliError;
}

/** @since P0.5 A blocking job; `interrupt` sends `abort` to `process`. */
export interface CliJob {
  process: ProcessName;
  abort: ProcessRequest;
  /** Short label for the terminal status line, e.g. 'ping', 'tracert'. */
  label: string;
}

export interface CliSessionView {
  id: SessionId;
  device: DeviceId;
  via: 'console' | 'vty';
  mode: CliMode;
  privilege: PrivilegeLevel;
  prompt: string;
  busy: boolean;
  /** Interface selected in config-if mode. */
  iface?: PortId;
  history: string[];
  /** @since P0.5 Grammar of the session. */
  grammar: CliGrammar;
  /** @since P0.5 Mode path, outermost first (`[['interface','Gi0/0']]`, `[['ip','dhcp','pool','LAN']]`); absent in exec modes. */
  context?: string[][];
  /** @since P1 Pending input request. */
  input?: CliInputRequest;
  /** @since P0.5 Running job. */
  job?: { process: ProcessName; label: string };
  /** @since P3 (optional by meaning) [S25] `terminal monitor` is on: logs print on this vty session. */
  monitor?: boolean;
  /**
   * @since P3 (optional by meaning) [S13] This console session runs a remote session ("R1 via SSH", the terminal's chip),
   * set by the vty-client's `cliRemote` action.
   */
  remote?: string;
}

/** Constructor dependencies for `cli/runtime.ts` (`createCliRuntime(deps)`), supplied by the Simulation. */
export interface CliRuntimeDeps {
  device(id: DeviceId): DeviceRuntime | undefined;
  catalog: DeviceCatalog;
  trace: TraceSink;
  /** Current sim time (the `at` of the event being dispatched, or `Simulation.now` between events). */
  now(): SimTime;
  /** @since P0.5 Grammar injection (fragments, focused tests). Default: the full built-in grammar. */
  grammar?: readonly CommandSpec[];
  /** @since P0.5 Live RF view of a radio port (the link model's `radioPortView`); feeds `CommandCtx.radioView`. */
  radioView(ref: PortRef): RadioPortView | undefined;
  /** @since P0.5 RF view of a device's radios (the link model's `airView`); feeds `CommandCtx.air`. */
  airView(device: DeviceId): AirView;
  /**
   * @since P2 (optional by meaning) [S1] The session counters to resume from (ARCHITECTURE-P2 §2.13
   * `FacadeCounters`): the next console or vty session is `s_<sessions + 1>` and the next headless run
   * `h_<headless + 1>`, so a replay built from a journal's origin numbers its sessions exactly as the live world did.
   * Absent: both start at 0.
   */
  resume?: { sessions: number; headless: number };
  /**
   * @since P3 (optional by meaning) [S20] Ruling R32: the held queues of a scheduler port (the link model's
   * `egressQueues`), fed by the Simulation; feeds `CommandCtx.egressQueues`, so `show policy-map interface` and `show
   * interfaces` print the queue lines in a real world. Absent: no queue view (focused CLI harnesses).
   */
  egressQueues?(ref: PortRef): EgressQueueView | undefined;
}

/** @since P0.5 Options of a headless configure run (D9). */
export interface ConfigureOptions {
  /** Default: grammar nfos → 'config' (as after `enable` + `configure terminal`); grammar host → 'user-exec'. */
  startMode?: CliMode;
  startContext?: string[][];
  /** Pasted-config semantics: leading-space depth selects the context level before each line. */
  indentation?: boolean;
  /** Default true: lines after the first error are reported `skipped`. */
  stopOnError?: boolean;
  /** Revert every applied delta (inverse `diffTree` changes, applied through the runtime) when any line fails. Implies stopOnError. Default false. */
  atomic?: boolean;
  /**
   * @since P3 (optional by meaning) Who changes the configuration (D21): kept on the headless session and passed as the
   * fourth argument of `DeviceRuntime.applyConfigLine` for every line, so the runtime stamps it on `configChange`.
   */
  origin?: ConfigOrigin;
}

export interface ConfigureLineResult {
  index: number;
  line: string;
  ok: boolean;
  /** Captured handler output (never emitted as trace). */
  output: string;
  /** Parser/handler error with caret column (same wording as the console). */
  error?: CliError;
  /** Mode after the line. */
  mode: CliMode;
  /** Not run because an earlier line failed. */
  skipped?: boolean;
}

export interface ConfigureResult {
  /** True iff every line ran and succeeded. */
  ok: boolean;
  lines: ConfigureLineResult[];
  /** configChange events emitted for the device during the call (after any revert). */
  applied: number;
  /** Set when `atomic` reverted the applied changes (processes saw set-then-unset deltas). */
  reverted?: boolean;
  /** Mode the headless session ended in. */
  finalMode: CliMode;
}

/** Public surface used by the Simulation facade and the worker bridge. */
export interface CliRuntime {
  /**
   * Fed by the Simulation from `DeviceRuntimeDeps.cliSink`: asynchronous output for a
   * session (ping progress). Emits a `cliOutput` trace event.
   */
  onOutput(session: SessionId, text: string, now: SimTime): void;
  /** A job finished: unblock the session, emit `cliPrompt` (busy=false). */
  onDone(session: SessionId, now: SimTime): void;
  /**
   * Fed by the Simulation for every `debug` trace event: if any console/vty session on that
   * device has `debug <category>` enabled, print the line to those sessions (`cliOutput`).
   */
  onDebugEvent(ev: DebugEvent): void;
  /** Open a console/vty session. From P0.5 throws Error(CLI_MESSAGES.noShell) when `model.cli.shell === 'none'`. */
  open(device: DeviceId, via: 'console' | 'vty'): SessionId;
  close(id: SessionId): void;
  exec(id: SessionId, line: string): CliResult;
  /** Tab completion for `partial` (text before the cursor). Returns `error` instead of items if `partial` is not parseable. */
  complete(id: SessionId, partial: string): CliCompletion;
  /** `?` help for `partial`. Same shape as completion; `partial` ending in a space lists next tokens. Returns `error` (with column) for an unrecognized or ambiguous line. */
  help(id: SessionId, partial: string): CliCompletion;
  /** ^Shift+6 / ^C: send the job's abort request (P0: `icmp.abort` to icmpv4), clear pending input, unblock the session. */
  interrupt(id: SessionId): void;
  session(id: SessionId): CliSessionView | undefined;
  sessions(): CliSessionView[];
  /** @since P0.5 Whether a console/vty can be opened (shell 'none' → ok:false with CLI_MESSAGES.noShell). */
  canOpen(device: DeviceId, via: 'console' | 'vty'): { ok: true } | { ok: false; reason: string };
  /** @since P0.5 D9 headless configure (see `Simulation.configure`). */
  configure(device: DeviceId, commands: readonly string[], opts?: ConfigureOptions): ConfigureResult;
  /** @since P0.5 Module removal: sessions in a sub-mode of a removed port drop to 'config'. */
  onPortsRemoved(device: DeviceId, ports: readonly PortId[]): void;
  /** @since P2 [S1] Sessions opened (`s_<n>`) and headless runs (`h_<n>`) so far, counted from `CliRuntimeDeps.resume`. */
  counters(): { sessions: number; headless: number };

  // ── P3 (ARCHITECTURE-P3 §2.11; required since the P3a exit gate, W8 item 45, §2.15) ──
  /**
   * @since P3 [S24] Fed by the Simulation for every `log` trace event (the `sim/simulation.ts` trace-sink branch, like
   * `onDebugEvent`): console and `terminal monitor` printing in P3 worlds or after a typed `logging console` (D20).
   */
  onLogEvent(ev: Extract<TraceEvent, { kind: 'log' }>): void;
  /**
   * @since P3 [S13] Open a via-'vty' session for the vty daemon's connection `act.conn` on `device` (D14). Called only by
   * the Simulation's `remoteCli` event dispatch. The session's output is delivered to the device's vty daemon as
   * ProcessEvent `vty.output`, never as a `cliOutput` trace event.
   */
  openRemote(device: DeviceId, act: RemoteCliAction, now: SimTime): SessionId;
  /** @since P3 [S13] One line received on a remote connection (`remoteCli` op 'line'). */
  execRemote(device: DeviceId, act: RemoteCliAction, now: SimTime): void;
  /** @since P3 [S13] The remote connection closed (`remoteCli` op 'close'). */
  closeRemote(device: DeviceId, act: RemoteCliAction, now: SimTime): void;
  /** @since P3 [S13] The vty-client's view of a console session running a remote session (`cliRemote`). */
  setRemote(act: CliRemoteAction, now: SimTime): void;

  // ── P3c (ARCHITECTURE-P3C §2.9, §2.13) ──
  /**
   * @since P3c [S31] A break on console session `session` (the terminal's "Send break", Ctrl+Break): issues the
   * `cliBreak` journal op. Required since the W3b worker/terminal integration (rule 2).
   */
  sendBreak(session: SessionId): void;
}

/** @since P0.5 Options of `CommandCtx.enterMode`. */
export interface SetModeOptions {
  /** config-if family: the selected interface. */
  iface?: PortId;
  /** Append one context entry (e.g. ['ip','dhcp','pool','LAN']). */
  push?: readonly string[];
  /** Replace the whole context stack. */
  context?: readonly (readonly string[])[];
}

/** What a command handler can see and do. Handlers are synchronous; async work goes through process requests. */
export interface CommandCtx {
  readonly now: SimTime;
  readonly session: CliSessionView;
  readonly deviceId: DeviceId;
  readonly hostname: string;
  readonly model: DeviceModel;
  readonly ports: ReadonlyMap<PortId, PortView>;
  readonly tables: DeviceTables;
  readonly running: ConfigAst;
  readonly startup: ConfigAst | undefined;
  readonly uptime: SimTime;
  /** Process state snapshots by name. */
  processState(name: string): StateView | undefined;
  /**
   * Apply a config line. Default context is the session's context stack (P0: `[]` in exec/config,
   * `[['interface',iface]]` in config-if). `context` overrides it — used by the host shell, which has no
   * config modes, so `ip address A M [GW]` is stored in the same shape a router produces.
   * Pass-through to `DeviceRuntime.applyConfigLine(context, line, negate)`. Returns an error message on failure.
   */
  config(line: string[], negate: boolean, context?: string[][]): string | undefined;
  /** Resolve a port name typed by the user. */
  resolvePort(name: string): PortId | undefined;
  /** Ask a process to do something (ping, clear arp, ...). */
  request(to: string, req: ProcessRequest): void;
  /** Apply raw actions (rarely needed; prefer request). */
  act(actions: Action[]): void;
  /** Device-level operations. */
  device: {
    setHostname(name: string): void;
    saveConfig(): void; // copy running startup
    eraseStartup(): void;
    reload(): void;
    setPortAdmin(port: PortId, up: boolean): void;
    /** Clear a table by name (P0 runtime: 'arp' | 'cam'; P1 adds nd, dhcp-bindings, dns-cache). */
    clearTable(name: TableName): void;
    /** @since P0.5 `interface VlanN` / `LoopbackN`. */
    ensureVirtualPort(name: PortId): { ok: true; port: PortId; created: boolean } | { ok: false; error: string };
    /** @since P0.5 `no interface VlanN` / `LoopbackN`. */
    removeVirtualPort(name: PortId): { ok: boolean; error?: string };
    /** @since P0.5 `switchport` / `no switchport` (runtime special case; see ARCHITECTURE-P1 §3.10). */
    setPortRole(port: PortId, role: PortRole): { ok: boolean; error?: string };
  };
  /** Session-level operations. P0 form: `iface` only for config-if. */
  setMode(mode: CliMode, iface?: PortId): void;
  setPrivilege(level: PrivilegeLevel): void;
  /** Mark the session busy until a `cliDone` action arrives. No argument = P0 ping job {process:'icmpv4', abort: icmp.abort}. */
  block(job?: CliJob): void;
  closeSession(): void;

  // ── P0.5 ──
  /** @since P0.5 Grammar of the device (headless sessions use it even when shell is 'none'). */
  readonly grammar: CliGrammar;
  /** @since P0.5 Effective capabilities. */
  readonly capabilities: ReadonlySet<Capability>;
  /** @since P0.5 Current context stack, outermost first. */
  readonly context: readonly (readonly string[])[];
  /** @since P0.5 Selected interface in interface-context modes. */
  readonly iface?: PortView;
  /** @since P0.5 True inside `Simulation.configure`. */
  readonly headless: boolean;
  /** @since P0.5 Enter a mode with context (sub-modes beyond config-if). */
  enterMode(mode: CliMode, opts?: SetModeOptions): void;
  /** @since P0.5 Live RF view of one of this device's radio ports (band/channel in use, peer, signal, rate). */
  radioView(port: PortId): RadioPortView | undefined;
  /** @since P0.5 What this device's station radios hear right now (the same view daemons get as `ProcessCtx.air`). */
  readonly air: AirView;
  /** @since P1 Hash/verify secrets (`nf1$<16 hex>` = FNV-1a-64 of device-id salt + plain); deterministic. */
  readonly secrets: { hash(plain: string): string; verify(stored: string, plain: string): boolean };

  // ── P3 (ARCHITECTURE-P3 §2.9; required since the item that implemented each, the rest at the P3a exit gate, W8
  //    item 45; the members tagged "optional by meaning" keep their `?`, §2.15) ──
  /**
   * @since P3 The device clock (`show clock`, `show ntp status`, the [S24] timestamps render; D19). Required since W1
   * (§0 rule 2, §9.2 item 19).
   */
  clock(): DeviceClockView;
  /** @since P3 A port's QoS marking counters (display; M13). Required since the P3a exit gate (W8). */
  qosCounters(port: PortId): PortSnapshot['qos'];
  /**
   * @since P3 [S20] The held queues of a scheduler port (`show policy-map interface`). Required since the P3a exit gate
   * (W8).
   */
  egressQueues(port: PortId): EgressQueueView | undefined;
  /**
   * @since P3 (W2 fix, verified finding 8; a minimal additive contract member, optional by meaning) The world's defaults
   * profile (`DeviceRuntime.profile`), so a show handler can print a profile default (proxy ARP is off in a P1 world).
   * The CLI runtime always fills it; absent on a hand-built test context, where it reads as 'P1' (the Simulation's
   * default profile).
   */
  readonly profile?: DefaultsProfile;
  /**
   * @since P3 (W2 fix, the cli-b report's contract gap; minimal additive members, optional by meaning) [S25] Switch log
   * printing on this session on or off (`terminal monitor`); [S32] the files of the device's `files:` store and one
   * file of it (hosts only; empty elsewhere). cli/command-ctx-p3.ts `ctxP3` reads the same members.
   */
  setMonitor?(on: boolean): void;
  /** @since P3 (optional by meaning, like `setMonitor`; ruling R23) [S32] The files of the device's `files:` store. */
  files?(fs: FileSystemId): readonly StoredFileMeta[];
  /** @since P3 (optional by meaning, like `setMonitor`; ruling R23) [S32] One file of the device's `files:` store. */
  readFile?(fs: FileSystemId, path: string): StoredFile | undefined;
  /** @since P3c (optional by meaning) File-system capacity and virtual entries; absent without a file store. */
  dir?(fs: FileSystemId): FileSystemListing | undefined;
  /** @since P3c (optional by meaning) Active and next-boot registers; absent without NVRAM. */
  configRegister?(): { readonly current: number; readonly next: number } | undefined;
  /** @since P3c (optional by meaning) Immediate persistent register write; absent without NVRAM. */
  setConfigRegister?(value: number): boolean;
  /** @since P3c (optional by meaning) Start a boot from ROMMON; absent on devices without ROMMON. */
  rommonBoot?(): boolean;
  /** @since P3c (optional by meaning) The image actually booted; absent without image storage or while stopped. */
  runningImage?(): { readonly file: string; readonly version: string } | undefined;
  /** @since P3c (optional by meaning) Merge file text through the validated headless CLI; absent on standalone handler contexts. */
  mergeConfig?(text: string): ConfigureResult;
  readonly recovery?: import('./recovery.js').RecoveryStore;
  readonly diagnostics?: import('./diagnostics.js').DiagnosticsStore;
  prepareReplacement?(text: string): ConfigAst | string;
}

export interface CommandOutcome {
  output?: string;
  error?: string;
  /** @since P1 Ask for input and continue in `resume` (the next exec line is `answer`; `attempt` starts at 1). */
  ask?: { request: CliInputRequest; resume: (ctx: CommandCtx, answer: string, attempt: number) => CommandOutcome };
}

export type CommandHandler = (ctx: CommandCtx, args: Record<string, string>, negate: boolean) => CommandOutcome;

/** Prompt suffixes per mode (original but conventional). Derived from MODES for P0.5 modes. */
export const MODE_PROMPT: Readonly<Record<string, string>> = {
  'user-exec': '>',
  'priv-exec': '#',
  config: '(config)#',
  'config-if': '(config-if)#',
  'config-line': '(config-line)#',
  login: '>',
  'dhcp-config': '(dhcp-config)#',
  'config-router': '(config-router)#',
  'config-subif': '(config-subif)#',
  'config-vlan': '(config-vlan)#',
  // P2
  'config-if-range': '(config-if-range)#',
  'config-dhcpv6': '(config-dhcpv6)#',
  'config-std-nacl': '(config-std-nacl)#',
  'config-wlan': '(config-wlan)#',
  'config-wlc-if': '(config-wlc-if)#',
  // P3 (ARCHITECTURE-P3 §2.11; the MODES registry below holds them too, reserved until their grammar enters them)
  'config-ext-nacl': '(config-ext-nacl)#',
  'config-cmap': '(config-cmap)#',
  'config-pmap': '(config-pmap)#',
  'config-pmap-c': '(config-pmap-c)#',
  'config-router-eigrp': '(config-router)#',
  'config-ikev2-keyring': '(config-ikev2-keyring)#',
  'config-ikev2-keyring-peer': '(config-ikev2-keyring-peer)#',
  'config-ikev2-profile': '(config-ikev2-profile)#',
  'config-ipsec-profile': '(ipsec-profile)#',
  // P3c (ARCHITECTURE-P3C §2.11; the MODES registry below holds them too, reserved until their grammar enters them)
  'config-rtr': '(config-rtr)#',
  'config-ipv6-acl': '(config-ipv6-acl)#',
  'config-arp-nacl': '(config-arp-nacl)#',
  rommon: 'rommon N >',
  'config-ra-guard': '(config-ra-guard)#',
  'config-dhcp-guard': '(config-dhcp-guard)#',
  'config-nd-inspection': '(config-nd-inspection)#',
  'config-time-range': '(config-time-range)#',
  'config-ip-sla': '(config-ip-sla)#',
  'config-sec-zone': '(config-sec-zone)#',
  'config-sec-zone-pair': '(config-sec-zone-pair)#',
  'config-app-policy': '(config-app-policy)#',
  'config-cp': '(config-cp)#',
  'config-cmap-inspect': '(config-cmap-inspect)#',
  'config-pmap-inspect': '(config-pmap-inspect)#',
  'config-pmap-inspect-c': '(config-pmap-inspect-c)#',
  'config-archive': '(config-archive)#',
  'config-track': '(config-track)#',
  'config-route-map': '(config-route-map)#',
  'config-keychain': '(config-keychain)#',
  'config-keychain-key': '(config-keychain-key)#',
};

/** @since P0.5 Mode classes: `exit` pops a config-class mode to its parent; `end` returns to priv-exec; `do` works only in config class. */
export type ModeClass = 'exec' | 'config' | 'auth';
/** @since P0.5 Class selectors accepted in `CommandSpec.mode`. */
export type ModeClassSelector = '@exec' | '@config' | '@auth' | '@all';

/** @since P0.5 One CLI mode (replaces EXEC_MODES/CONFIG_MODES/ALL_MODES, isConfigMode, isSubConfigMode, DO_BLOCKED_HANDLERS). */
export interface ModeDef {
  name: CliMode;
  class: ModeClass;
  /** Mode `exit` returns to (config class). Exec-class `exit` closes the session (P0). */
  parent?: CliMode;
  /** Suffix appended to the hostname. */
  prompt: string;
  /** Head of the context entry pushed on entry: 'interface' | 'line' | 'ip dhcp pool' | 'router' | 'vlan'. */
  contextKey?: string;
  grammars: readonly CliGrammar[];
  /** Registered but unreachable until a grammar enters it. */
  reserved?: boolean;
}

export const MODES: Readonly<Record<string, ModeDef>> = Object.freeze({
  'user-exec': { name: 'user-exec', class: 'exec', prompt: '>', grammars: ['nfos', 'host'] },
  'priv-exec': { name: 'priv-exec', class: 'exec', parent: 'user-exec', prompt: '#', grammars: ['nfos'] },
  login: { name: 'login', class: 'auth', prompt: '>', grammars: ['nfos'] },
  config: { name: 'config', class: 'config', parent: 'priv-exec', prompt: '(config)#', grammars: ['nfos'] },
  'config-if': { name: 'config-if', class: 'config', parent: 'config', prompt: '(config-if)#', contextKey: 'interface', grammars: ['nfos'] },
  'config-line': { name: 'config-line', class: 'config', parent: 'config', prompt: '(config-line)#', contextKey: 'line', grammars: ['nfos'] },
  'dhcp-config': { name: 'dhcp-config', class: 'config', parent: 'config', prompt: '(dhcp-config)#', contextKey: 'ip dhcp pool', grammars: ['nfos'] },
  'config-router': { name: 'config-router', class: 'config', parent: 'config', prompt: '(config-router)#', contextKey: 'router', grammars: ['nfos'] },
  'config-subif': { name: 'config-subif', class: 'config', parent: 'config', prompt: '(config-subif)#', contextKey: 'interface', grammars: ['nfos'] },
  'config-vlan': { name: 'config-vlan', class: 'config', parent: 'config', prompt: '(config-vlan)#', contextKey: 'vlan', grammars: ['nfos'] },
  // ── P2 (ARCHITECTURE-P2 §2.11, §9.2 W2 item 12b). A mode is registered RESERVED until the cli item whose grammar
  // enters it drops the flag in that change, so the mode helpers (`modesOfClass`, pinned by cli.modes-rules.test.ts)
  // change only together with the grammar: config-vlan, config-subif (above) and config-if-range were entered by the
  // W2 cli item; config-dhcpv6 and config-std-nacl by the W3 cli item; config-wlan and config-wlc-if by the W5 cli item.
  // config-if-range is declared after config-if and is reached only through the `interface range …` refinement of
  // `modeForContextEntry`, so a plain 'interface' context entry still maps to config-if.
  'config-if-range': { name: 'config-if-range', class: 'config', parent: 'config', prompt: '(config-if-range)#', contextKey: 'interface', grammars: ['nfos'] },
  'config-dhcpv6': { name: 'config-dhcpv6', class: 'config', parent: 'config', prompt: '(config-dhcpv6)#', contextKey: 'ipv6 dhcp pool', grammars: ['nfos'] },
  'config-std-nacl': { name: 'config-std-nacl', class: 'config', parent: 'config', prompt: '(config-std-nacl)#', contextKey: 'ip access-list standard', grammars: ['nfos'] },
  'config-wlan': { name: 'config-wlan', class: 'config', parent: 'config', prompt: '(config-wlan)#', contextKey: 'wlan', grammars: ['nfos'] },
  'config-wlc-if': { name: 'config-wlc-if', class: 'config', parent: 'config', prompt: '(config-wlc-if)#', contextKey: 'wlc-interface', grammars: ['nfos'] },
  // ── P3 (ARCHITECTURE-P3 §2.11). Registered RESERVED, as P2 did: the cli item whose grammar enters a mode drops its
  // flag in that change, so the mode helpers (`modesOfClass`, pinned by cli.modes-rules.test.ts) change only together
  // with the grammar. `config-router` keeps its flag until the W2 cli item enters it (refined to ospf entries). ──
  'config-ext-nacl': { name: 'config-ext-nacl', class: 'config', parent: 'config', prompt: '(config-ext-nacl)#', contextKey: 'ip access-list extended', grammars: ['nfos'] },
  'config-cmap': { name: 'config-cmap', class: 'config', parent: 'config', prompt: '(config-cmap)#', contextKey: 'class-map', grammars: ['nfos'] },
  'config-pmap': { name: 'config-pmap', class: 'config', parent: 'config', prompt: '(config-pmap)#', contextKey: 'policy-map', grammars: ['nfos'] },
  'config-pmap-c': { name: 'config-pmap-c', class: 'config', parent: 'config-pmap', prompt: '(config-pmap-c)#', contextKey: 'class', grammars: ['nfos'] },
  // [C1]
  'config-router-eigrp': { name: 'config-router-eigrp', class: 'config', parent: 'config', prompt: '(config-router)#', contextKey: 'router eigrp', grammars: ['nfos'] },
  // [C13]
  'config-ikev2-keyring': { name: 'config-ikev2-keyring', class: 'config', parent: 'config', prompt: '(config-ikev2-keyring)#', contextKey: 'crypto ikev2 keyring', grammars: ['nfos'] },
  'config-ikev2-keyring-peer': { name: 'config-ikev2-keyring-peer', class: 'config', parent: 'config-ikev2-keyring', prompt: '(config-ikev2-keyring-peer)#', contextKey: 'peer', grammars: ['nfos'] },
  'config-ikev2-profile': { name: 'config-ikev2-profile', class: 'config', parent: 'config', prompt: '(config-ikev2-profile)#', contextKey: 'crypto ikev2 profile', grammars: ['nfos'] },
  'config-ipsec-profile': { name: 'config-ipsec-profile', class: 'config', parent: 'config', prompt: '(ipsec-profile)#', contextKey: 'crypto ipsec profile', grammars: ['nfos'] },
  // ── P3c (ARCHITECTURE-P3C §2.11, §7 W0). Registered RESERVED, unreachable until the W3a cli item whose grammar enters
  // a mode drops its flag in that change; no grammar names them in W0, so no help listing moves. `rommon` has no
  // parent and no context key: the W3a2 item that enters it renders `rommon N >` (N, the line counter) and gives it
  // its own class handling. ──
  'config-rtr': { name: 'config-rtr', class: 'config', parent: 'config', prompt: '(config-rtr)#', contextKey: 'ipv6 router ospf', grammars: ['nfos'] },
  'config-ipv6-acl': { name: 'config-ipv6-acl', class: 'config', parent: 'config', prompt: '(config-ipv6-acl)#', contextKey: 'ipv6 access-list', grammars: ['nfos'] },
  'config-arp-nacl': { name: 'config-arp-nacl', class: 'config', parent: 'config', prompt: '(config-arp-nacl)#', contextKey: 'arp access-list', grammars: ['nfos'] },
  rommon: { name: 'rommon', class: 'exec', prompt: 'rommon N >', grammars: ['nfos'] },
  'config-ra-guard': { name: 'config-ra-guard', class: 'config', parent: 'config', prompt: '(config-ra-guard)#', contextKey: 'ipv6 nd raguard policy', grammars: ['nfos'] },
  'config-dhcp-guard': { name: 'config-dhcp-guard', class: 'config', parent: 'config', prompt: '(config-dhcp-guard)#', contextKey: 'ipv6 dhcp guard policy', grammars: ['nfos'] },
  'config-nd-inspection': { name: 'config-nd-inspection', class: 'config', parent: 'config', prompt: '(config-nd-inspection)#', contextKey: 'ipv6 nd inspection policy', grammars: ['nfos'] },
  'config-time-range': { name: 'config-time-range', class: 'config', parent: 'config', prompt: '(config-time-range)#', contextKey: 'time-range', grammars: ['nfos'] },
  'config-ip-sla': { name: 'config-ip-sla', class: 'config', parent: 'config', prompt: '(config-ip-sla)#', contextKey: 'ip sla', grammars: ['nfos'] },
  'config-sec-zone': { name: 'config-sec-zone', class: 'config', parent: 'config', prompt: '(config-sec-zone)#', contextKey: 'zone security', grammars: ['nfos'] },
  'config-sec-zone-pair': { name: 'config-sec-zone-pair', class: 'config', parent: 'config', prompt: '(config-sec-zone-pair)#', contextKey: 'zone-pair security', grammars: ['nfos'] },
  'config-app-policy': { name: 'config-app-policy', class: 'config', parent: 'config', prompt: '(config-app-policy)#', contextKey: 'application-policy', grammars: ['nfos'] },
  'config-cp': { name: 'config-cp', class: 'config', parent: 'config', prompt: '(config-cp)#', contextKey: 'control-plane', grammars: ['nfos'] },
  'config-cmap-inspect': { name: 'config-cmap-inspect', class: 'config', parent: 'config', prompt: '(config-cmap-inspect)#', contextKey: 'class-map type inspect', grammars: ['nfos'] },
  'config-pmap-inspect': { name: 'config-pmap-inspect', class: 'config', parent: 'config', prompt: '(config-pmap-inspect)#', contextKey: 'policy-map type inspect', grammars: ['nfos'] },
  'config-pmap-inspect-c': { name: 'config-pmap-inspect-c', class: 'config', parent: 'config-pmap-inspect', prompt: '(config-pmap-inspect-c)#', contextKey: 'class type inspect', grammars: ['nfos'] },
  'config-archive': { name: 'config-archive', class: 'config', parent: 'config', prompt: '(config-archive)#', contextKey: 'archive', grammars: ['nfos'] },
  'config-track': { name: 'config-track', class: 'config', parent: 'config', prompt: '(config-track)#', contextKey: 'track', grammars: ['nfos'] },
  'config-route-map': { name: 'config-route-map', class: 'config', parent: 'config', prompt: '(config-route-map)#', contextKey: 'route-map', grammars: ['nfos'] },
  'config-keychain': { name: 'config-keychain', class: 'config', parent: 'config', prompt: '(config-keychain)#', contextKey: 'key chain', grammars: ['nfos'] },
  'config-keychain-key': { name: 'config-keychain-key', class: 'config', parent: 'config-keychain', prompt: '(config-keychain-key)#', contextKey: 'key', grammars: ['nfos'] },
});

/** @since P0.5 Debug categories are data (`debug <category>` grammar and validation derive from the registry). */
export interface DebugCategoryDef {
  category: string;
  help: string;
  requiresAny?: readonly Capability[];
  since?: BuildStage;
}

/** @since P0.5 Headless configure session ids are `${HEADLESS_SESSION_PREFIX}<n>` from a separate counter (P0 `s_<n>` ids unchanged). */
export const HEADLESS_SESSION_PREFIX = 'h_';

/** @since P0.5 Cross-module CLI wording (original). */
export const CLI_MESSAGES = Object.freeze({
  /** `cli.open` on a device whose shell is 'none'. */
  noShell: 'This device has no command line. Use its settings panel in the inspector instead.',
  /** A job or interactive command inside `Simulation.configure`. */
  notHeadless: 'This command waits for the network or asks questions, so it cannot run from a settings panel. Use a terminal.',
  /** A spec whose `portRequires` does not match the selected interface. */
  portUnsupported: '% This command does not apply to the selected interface.',
  /** `ip address` on a switched port of a multilayer switch. */
  switchedPort: '% This interface is switched. Enter "no switchport" first to give it an address.',
  /** `no switchport` on a port whose allowedRoles lack 'routed'. */
  roleLocked: '% This interface cannot change between switched and routed operation.',
  // ── P2 (ARCHITECTURE-P2 §2.11; `{…}` placeholders are filled by the handler) ──
  /** @since P2 `switchport access vlan <v>` created the missing VLAN. */
  vlanCreated: '% VLAN {vlan} did not exist, so it has been created.',
  /** @since P2 `ip address` on a subinterface without `encapsulation dot1Q`. */
  subifNeedsEncap: '% Give this subinterface an 802.1Q encapsulation (encapsulation dot1Q <vlan>) before an address.',
  /** @since P2 `encapsulation dot1Q` on a physical port. */
  encapNotHere: '% 802.1Q encapsulation belongs on a subinterface such as {port}.10.',
  /** @since P2 Two subinterfaces of one port for one VLAN. */
  duplicateVid: '% VLAN {vlan} is already carried by {other} on this interface.',
  /** @since P2 `switchport port-security` on a dynamic port. */
  securityNeedsStaticMode: '% Port security needs a fixed mode. Enter "switchport mode access" (or trunk) first.',
  /** @since P2 `switchport nonegotiate` on a dynamic port. */
  nonegotiateNeedsStaticMode: '% Negotiation can only be switched off on an access or trunk port.',
  /** @since P2 A switchport line on a port that is not switched. */
  notSwitchport: '% {port} is not a switched port.',
  /** @since P2 A spanning-tree line for a VLAN with no instance. */
  stpVlanMissing: '% There is no spanning tree for VLAN {vlan} on this switch.',
  /** @since P2 `channel-group <n>` created the Port-channel. */
  channelCreated: 'Port-channel{group} was created for this bundle.',
  /** @since P2 `no spanning-tree extend system-id` (refused; deviation (13)). */
  extendSystemIdFixed: '% This switch always adds the VLAN number to its bridge priority; that cannot be switched off.',
  /** @since P2 `spanning-tree portfast` on an operational trunk (the line is stored). */
  portfastOnTrunk: '% Note: {port} is trunking, so PortFast has no effect here until it stops trunking (or use "spanning-tree portfast trunk").',
  /** @since P2 `spanning-tree vlan <v> root primary` when the root already uses priority 0 (nothing stored). */
  rootPriorityExhausted: '% VLAN {vlan} cannot be won by priority alone: the current root already uses priority 0.',
  /** @since P2 (wireless) A WLAN names a controller interface that does not exist. */
  wlcInterfaceMissing: '% There is no controller interface named {name}. Create it first under "wlc-interface {name}".',
  /**
   * @since P2 [S2] A `standby` interface line on a port that is not a routed Ethernet interface, a subinterface or a VLAN
   * interface (architect ruling of 2026-09-23, ARCHITECTURE-P2 §9.2 item 20e): a standby group needs a shared LAN.
   */
  standbyNotHere: '% A standby group needs a shared LAN: use it on a routed Ethernet interface, a subinterface or a VLAN interface (on a switched port, enter "no switchport" first).',
  // ── P3 (ARCHITECTURE-P3 §2.11; original wording; `{…}` placeholders are filled by the handler) ──
  /** @since P3 A second `router ospf` process. */
  ospfOneProcess: '% This device runs one OSPF process; process {pid} is already configured. Remove it with "no router ospf {pid}" first.',
  /** @since P3 `router-id` changed while the process runs. */
  ospfRouterIdLater: '% The new router ID is used after "clear ip ospf process" or a reload.',
  /** @since P3 `router ospf` under `no ip routing`. */
  ospfNeedsIpRouting: '% OSPF needs IP routing. Enter "ip routing" first.',
  /** @since P3 A `network` line already in another area. */
  ospfNetworkOtherArea: '% {net} {wildcard} is already in area {area}. Remove that line first.',
  /** @since P3 A log: the process cannot pick a router id. */
  ospfNoRouterId: 'OSPF process {pid} cannot start: it has no router ID and no interface address to borrow one from.',
  /** @since P3 The interactive confirm of `clear ip ospf process`. */
  clearOspfConfirm: 'Restart every OSPF process and drop its neighbours? [no]: ',
  /** @since P3 An access-list number outside both ranges. */
  aclNumberRange: '% Standard lists use 1-99 or 1300-1999; extended lists use 100-199 or 2000-2699.',
  /** @since P3 `ip access-group` naming a list that does not exist (the line is stored). */
  aclUndefinedApplied: '% Note: access list {list} does not exist yet, so this interface lets every packet through.',
  /** @since P3 `ip access-group` on a switched port. */
  accessGroupSwitchport: '% Access lists filter routed interfaces; {port} is a switched port.',
  /** @since P3 `crypto key generate rsa` with the default hostname. */
  sshNeedsHostname: '% Give the device a name other than the default before creating a key.',
  /** @since P3 `crypto key generate rsa` without `ip domain-name`. */
  sshNeedsDomain: '% Set a domain name (ip domain-name) before creating a key.',
  /** @since P3 `ip ssh version 2` without a large enough key. */
  sshVersionNeedsKey: '% SSH version 2 needs an RSA key of at least 768 bits.',
  /** @since P3 A `class` naming a class-map that does not exist. */
  qosClassMissing: '% There is no class-map named {name}.',
  /** @since P3 `service-policy` on a port that is not a routed interface or subinterface. */
  qosPortUnsupported: '% Service policies attach to routed interfaces and subinterfaces; {port} is not one of them.',
  // [S20]/[S21] (the M13 `qosSetOnly` message is not added: S20 is approved, so it would be dead vocabulary)
  /** @since P3 [S20] A queueing policy attached as `service-policy input`. */
  qosQueueingOutputOnly: '% Queueing happens as packets leave. Attach this policy with "service-policy output".',
  /** @since P3 [S20] A queueing policy on a subinterface. */
  qosQueueingPhysicalOnly: '% Queueing needs a physical interface; on {port} a policy can only mark and police.',
  /** @since P3 [S20] The 75 % admission check. */
  qosAdmission: '% The priority and bandwidth classes ask for {asked} kb/s, more than 75% of the {bw} kb/s on {port}.',
  // [C1]
  /** @since P3 [C1] A second `router eigrp` autonomous system. */
  eigrpOneProcess: '% This device runs one EIGRP process; autonomous system {as} is already configured. Remove it with "no router eigrp {as}" first.',
  /** @since P3 [C1] `router eigrp` under `no ip routing`. */
  eigrpNeedsIpRouting: '% EIGRP needs IP routing. Enter "ip routing" first.',
  /** @since P3 [C1] `auto-summary` (refused). */
  eigrpAutoSummary: '% Automatic summarisation is not simulated: every subnet is advertised as it is.',
  // [C13]
  /** @since P3 [C13] `tunnel protection ipsec profile` naming a profile that does not exist (the line is stored). */
  ipsecProfileMissing: '% There is no IPsec profile named {name}.',
  /** @since P3 [C13] `tunnel protection` on a GRE-mode tunnel. */
  ipsecProtectionVtiOnly: '% Tunnel protection applies to IPsec tunnels here ("tunnel mode ipsec ipv4"); GRE over IPsec is not simulated.',
  /** @since P3 `restconf` without `ip http secure-server`. */
  restconfNeedsSecureServer: '% The API listens only when "ip http secure-server" is also configured.',
  /** @since P3 A flow longer than the cap (TRAFFIC_MAX_DURATION_MS). */
  trafficFlowCap: '% A flow lasts at most {minutes} minutes; give a smaller count or duration.',
  /** @since P3 A ninth flow on one device. */
  trafficTooManyFlows: '% This device already sends {max} flows. Stop one first (flow stop <id>).',
  // ── P3c (ARCHITECTURE-P3C §2.11; original wording, provisional: the implementing item writes the final text) ──
  /** @since P3c [S5] An OSPF simple password longer than 8 characters. */
  ospfAuthKeyTooLong: '% An OSPF password is at most 8 characters; only the first 8 would be sent.',
  /** @since P3c [S6] `ipv6 router ospf` with no router ID and no IPv4 address to borrow one from. */
  ospf6NeedsRouterId: '% OSPFv3 needs a router ID. Set one with "router-id A.B.C.D" (no IPv4 address can be borrowed).',
  /** @since P3c [S6] `ipv6 router ospf` without `ipv6 unicast-routing`. */
  ospf6NeedsUnicastRouting: '% OSPFv3 needs IPv6 routing. Enter "ipv6 unicast-routing" first.',
  /** @since P3c [S6] A second `ipv6 router ospf` process. */
  ospf6OneProcess: '% This device runs one OSPFv3 process; process {pid} is already configured. Remove it with "no ipv6 router ospf {pid}" first.',
  /** @since P3c [C7] `ip mtu` outside 68-1500. */
  ipMtuRange: '% The IP MTU must be between 68 and {max} bytes on {port}.',
  /** @since P3c [S15] `ip verify source port-security` without port security. */
  ipsgNeedsPortSecurity: '% Checking the source MAC needs port security on this port. Enter "switchport port-security" first.',
  /** @since P3c [S17a] A ping size outside the allowed range. */
  pingSizeRange: '% The datagram size must be between {min} and {max} bytes.',
  /** @since P3c [S29] A copy source that does not exist. */
  fileNotFound: '% There is no file named {file}.',
  /** @since P3c [S29] A copy that does not fit in flash. */
  flashFull: '% Not enough room in flash: the file needs {needed} bytes and {free} are free.',
  /** @since P3c [S29] A TFTP server that stopped answering. */
  tftpTimeout: '% The TFTP server {server} did not answer; the copy was abandoned.',
  /** @since P3c [S29] A TFTP server that refused the transfer. */
  tftpRefused: '% The TFTP server {server} refused the transfer: {reason}',
  /** @since P3c [S31] A break sent on a remote (vty) session. */
  breakNotOnVty: '% A break works only on the console line.',
  /** @since P3c [S31] A ROM monitor command that is not modelled. */
  rommonUnknown: 'Unknown command. Use confreg, reset or boot.',
  /** @since P3c [S33] `snmp-server … version 1`. */
  snmpV1Refused: '% SNMP version 1 is not simulated here; use version 2c.',
});
