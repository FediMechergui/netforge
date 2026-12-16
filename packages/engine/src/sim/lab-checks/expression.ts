import type { LabAssertion } from '../../contracts/scenario.js';
import type { Simulation } from '../../contracts/simulation.js';
import type { TableName } from '../../contracts/tables.js';
import { evaluateExpression,ExpressionLimitError } from '../../core/expression.js';
import { deviceNamed,fail,type Check } from './core.js';

/** @since P3b A custom predicate can inspect structured state but cannot mutate the world or reach host APIs. */
export function checkExpression(sim:Simulation,a:Extract<LabAssertion,{kind:'expression'}>):Check{
  const snapshot = sim.snapshot();
  // Keep the reserved host identifier out of the evaluator. Only expose the simulated name and state.
  const devices = snapshot.devices.map(({ runningConfig: _, startupConfig: __, processes, ...device }) => ({
    ...device, processes: processes.map(({ process: name, state }) => ({ name, state })),
  }));
  const endpointViews=new Map<string,unknown>();
  let rangeView: ReturnType<typeof sim.rangeState>;
  const find=(name:string)=>{const value=deviceNamed(sim,name);if(!value)throw new Error('Expression device is unavailable: '+name);return value;};
  const pass=evaluateExpression(a.source,{
    devices,links:snapshot.links,now:snapshot.now,
    device:name=>{find(name);return devices.find(device=>device.name===name);},
    endpoint:name=>{if(endpointViews.has(name))return endpointViews.get(name);const value=sim.endpointState(find(name).id);endpointViews.set(name,value);return value;},
    range:()=>{
      if(rangeView!==undefined)return rangeView;
      const actor=sim.securityScope()?.learnerActor;
      if(actor===undefined)throw new Error('This exercise has no assigned range actor.');
      rangeView=sim.rangeState(actor);
      return rangeView;
    },
    config:(name,path)=>find(name).running.query(path).map(node=>node.args.join(' ')),
    table:(name,table)=>{const data=find(name).tables.get(table as TableName);if(!data)throw new Error('Expression table is unavailable: '+table);const rows=data.rows();if(rows.length>10000)throw new ExpressionLimitError('table exceeds 10,000 rows.');return rows;},
  });
  return pass?{pass:true,detail:'Expression passed.'}:fail('The structured-state expression is false.');
}
