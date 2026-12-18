import type {LabAssertion, ScenarioInfo} from '../../contracts/scenario.js';
import {OVERLAY_CASES, OVERLAY_LABS, type OverlayMode} from '../../core/overlay.js';
import {overlayPath} from '../../security/overlay-report.js';
import {device, PC, topology} from './kit.js';
import {planningDesk} from './planning.js';

const expr = (source: string): LabAssertion => ({kind: 'expression', source});

function lab(mode: OverlayMode): ScenarioInfo {
  const fabric = mode === 'fabric';
  const {name, title, label} = OVERLAY_LABS[mode];
  const cases = OVERLAY_CASES[mode];
  const seed = fabric ? 55115 : 55114;
  const path = overlayPath(mode);
  const edits = "endpoint('PLANNING').events.filter(e => e.target === '" + path
    + "' && e.outcome === 'allowed' && (e.action === '" + mode + ".save' || e.action === 'file.write' || e.action === 'file.remove'))";
  const description = fabric
    ? 'Trace a campus print job through SD-Access. Compare a missing registration, a transport failure and a group policy decision.'
    : 'Follow two tenants across a shared VXLAN network. Compare EVPN routes, LISP cache entries and underlay failures.';
  return {
    name, title, category:'ccnp-lab', labType:'guided', course:'Enterprise core',
    topic:fabric ? 'Campus fabric' : 'Network overlays', description, concept:mode, seed, version:1,
    requires:[PC], difficulty:2, estimatedMinutes:fabric ? 38 : 35,
    tags:fabric ? ['SD-Access','LISP','VXLAN','SGT','conceptual'] : ['EVPN','VXLAN','LISP','VNI','conceptual'],
    objectives:fabric ? [
      'Distinguish control node registration from transport between fabric edges.',
      'Locate group policy enforcement and the external border handoff.',
      'Identify the first failed lookup with an empty cache.',
    ] : [
      'Find the locator and segment used to encapsulate an Ethernet frame.',
      'Explain why an overlapping address does not bypass tenant isolation.',
      'Compare a stale LISP mapping with a missing route to a locator.',
    ],
    instructions:[
      '## Print service investigation', '', description, '',
      'Use the [' + label + '](concept:' + mode + ') to test five independent changes. The model uses supplied tables. PLANNING stores your decisions.',
      '', '## Record evidence', '',
      '1. Read the case. Follow the reference packet and predict the effect of the change.',
      '2. Run the change. Pause or select a numbered step. Switch between the reference and changed paths to compare them.',
      '3. On the changed path select the step that answers the request. Enter the observed number, address or decision. Use `DROP` when a lookup stops the packet.',
      '4. Select an explanation supported by the trace and save the evidence. Repeat for each case.',
      '5. Check your work. You can revise individual answers and export both traces with your report.',
      '', '## Review questions', '', ...cases.map(c => '- ' + c.question),
    ].join('\n'),
    build() {
      const desk = device('planning', PC, 'PLANNING', 420, 280);
      desk.endpoint = planningDesk(path);
      const world = topology(seed, [desk], [], [title], 'Open the ' + label + ' to trace the print job.', {profile:'P3'});
      world.schema = 'netforge.topology/1.5';
      world.security = {at:0};
      return world;
    },
    tasks:cases.map(c => ({
      id:c.id, title:c.label, points:20, description:c.question, hint:c.hint, feedbackOnFail:c.hint,
      assertions:[
        expr('(' + edits + ".map(e => e.action).at(-1) ?? '') === '" + mode + ".save'"),
        expr('(' + edits + ".map(e => e.reason).at(-1) ?? '').includes(' " + c.id + " ')"),
      ],
    })),
  };
}

export const encorOverlay = lab('overlay');
export const encorFabric = lab('fabric');
