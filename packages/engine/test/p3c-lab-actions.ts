/** Additional learner actions for the P3c labs; every grading/replay harness uses the same authored workflow. */
import type { Simulation } from '../src/contracts/simulation.js';
import { SEC } from '../src/contracts/time.js';
import { PLAYBOOK_LAB_FILES, PLAYBOOK_LAB_RUNS } from '../src/sim/scenarios/ccna3/automation.js';
import { MONITORING_LAB_ACTIONS } from '../src/sim/scenarios/ccna3/mgmt.js';
import { applyBackupLabActions } from './ccna3-file-actions.js';

export function applyP3cLabActions(sim: Simulation, labName: string): void {
  if (labName === 'ccna3-backup-and-upgrade') { applyBackupLabActions(sim); return; }
  if (labName === 'ccna3-playbook-vlans') {
    const dev = [...sim.devices()].find((d) => d.spec.name === 'DEV1')!;
    for (const file of PLAYBOOK_LAB_FILES) sim.hostRequest(dev.id, { app: 'file.write', path: file.path, content: file.content });
  }
  const actions = labName === 'ccna3-watch-the-network' ? MONITORING_LAB_ACTIONS : labName === 'ccna3-playbook-vlans' ? PLAYBOOK_LAB_RUNS : [];
  for (const action of actions) {
    const dev = [...sim.devices()].find((d) => d.spec.name === action.from)!;
    const session = sim.cli.open(dev.id, 'console');
    for (const line of action.lines) {
      const result = sim.cli.exec(session, line);
      if (result.error) throw new Error(`${action.from}: ${line}: ${result.error.message}`);
      sim.runFor(5 * SEC);
    }
    sim.cli.close(session);
  }
  if (actions.length > 0) sim.runToIdle();
}
