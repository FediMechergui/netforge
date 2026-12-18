import type { EndpointFile, EndpointFixture } from '../../contracts/security.js';

export function planningDesk(reportPath: string): EndpointFixture {
  const file = (path: string, directory: boolean): EndpointFile => ({
    path, kind: directory ? 'directory' : 'file', owner: directory ? 'admin' : 'designer',
    group: 'campus', mode: directory ? 0o755 : 0o600, classification: 0, content: '', acl: [], quarantined: false,
  });
  return {
    format: 'netforge.endpoint/1', os: 'linux', hostname: 'planning', groups: ['campus'],
    users: ['designer', 'admin'].map(id => ({
      id, name: id, groups: ['campus'], roles: [id], clearance: 0, administrator: id === 'admin', disabled: false, attributes: {},
    })),
    files: [file('/', true), file('/reports', true), file(reportPath, false)],
    policy: { accessModels: ['dac'], roleRules: [], attributeRules: [], applicationAllowlist: {enabled: false, paths: []},
      firewall: {enabled: true, defaultIn: 'deny', defaultOut: 'deny', rules: []}, protection: {enabled: true, quarantineOnExecute: true} },
    services: [], jobs: [],
  };
}
