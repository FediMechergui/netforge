import type {SecurityCommand} from '../../src/contracts/security.js';

export const responseCommands = [
  'policy protection on', 'policy allowlist add /bin/audit', 'policy allowlist add /bin/sync',
  'policy allowlist on', 'scan', 'systemctl start sync',
] as const;

export const branchAction = (command: string): SecurityCommand => ({
  kind: 'range.start', actor: 'responder', family: 'endpoint-command', source: 'ops', target: 'ops', input: {command},
});
