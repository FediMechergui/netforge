/** Shared learner workflow for lab solutions, deterministic replay and grading acceptance. */
import type { Simulation } from '../src/contracts/simulation.js';
import { MS, SEC } from '../src/contracts/time.js';
import { BACKUP_LAB_ACTIONS } from '../src/sim/scenarios/ccna3/files.js';

export function applyBackupLabActions(sim: Simulation): void {
  const sessions = new Map<string, ReturnType<Simulation['cli']['open']>>();
  for (const action of BACKUP_LAB_ACTIONS) {
    const device = [...sim.devices()].find((d) => d.spec.name === action.device);
    if (!device) throw new Error(`Missing lab device ${action.device}`);
    if (action.op === 'power-cycle') {
      sim.setPower(device.id, false); sim.setPower(device.id, true);
    } else {
      let session = sessions.get(action.device);
      if (!session) { session = sim.cli.open(device.id, 'console'); sessions.set(action.device, session); }
      if (action.op === 'break') sim.cli.sendBreak!(session);
      else if (action.op === 'cli') for (const line of action.lines) {
        const result = sim.cli.exec(session, line);
        if (result.error) throw new Error(`${action.device}: ${line}: ${result.error.message}`);
        sim.runFor(5 * SEC);
      }
    }
    if (action.waitMs !== undefined) sim.runFor(action.waitMs * MS);
  }
  for (const session of sessions.values()) sim.cli.close(session);
  sim.runToIdle();
}
