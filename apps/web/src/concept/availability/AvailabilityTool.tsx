import { useEffect, useRef, useState } from 'react';
import {
  AVAILABILITY_CASES, AVAILABILITY_END, availabilityTrace,
  type AvailabilityExercise, type AvailabilityReport, type AvailabilityView,
} from '@netforge/engine/pure';
import { engine } from '../../bridge/client';
import { downloadFile } from '../../shared/download-file';
import { useStore } from '../../store/store';
import { isReviewing } from '../../timeline/timeline-client';
import { AvailabilityDiagram } from './AvailabilityDiagram';
import './availability.css';

const LAB = 'encor-availability-model';

export function AvailabilityTool() {
  const active = useStore(s => (s.lab?.active?.name ?? s.lab?.status?.lab) === LAB);
  const epoch = useStore(s => s.epoch);
  const reviewing = useStore(s => isReviewing(s.timeline?.review));
  return <Comparison key={`${epoch}-${active}-${reviewing}`} active={active} reviewing={reviewing} />;
}

export function reportForDownload(report: AvailabilityReport) {
  return {
    report,
    comparisons: report.answers.map(a => {
      const study = AVAILABILITY_CASES.find(c => c.id === a.id)!;
      return {
        id: study.id, title: study.title, original: study.baseline, alternative: study.alternative,
        question: study.question, selected: study.choices[a.outcome], explanation: study.reasons[a.reason],
        evidenceSecond: a.second, timeline: availabilityTrace(a.id),
      };
    }),
  };
}

function Options({ title, items, value, select }: {
  title: string; items: readonly string[]; value: number; select: (index: number) => void;
}) {
  return <fieldset>
    <legend>{title}</legend>
    {items.map((item, index) => <label key={item}>
      <input type="radio" name={title} checked={value === index} onChange={() => select(index)} />
      {item}
    </label>)}
  </fieldset>;
}

function Comparison({ active, reviewing }: { active: boolean; reviewing: boolean }) {
  const [view, setView] = useState<AvailabilityView>({experiments: []});
  const [study, setStudy] = useState(AVAILABILITY_CASES[0]!);
  const [second, setSecond] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [outcome, setOutcome] = useState(-1);
  const [reason, setReason] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const pane = useRef<HTMLDivElement>(null);
  const live = active && !reviewing;
  const ran = view.experiments.includes(study.id);
  const answers = view.report?.answers ?? [];
  const recorded = answers.find(a => a.id === study.id);
  const saved = recorded?.second === second && recorded.outcome === outcome && recorded.reason === reason;
  const next = AVAILABILITY_CASES.find(c => c.id !== study.id && !answers.some(a => a.id === c.id));

  useEffect(() => {
    if (!playing) return;
    if (second >= AVAILABILITY_END) { setPlaying(false); return; }
    const timer = setTimeout(() => setSecond(second + 1), 670);
    return () => clearTimeout(timer);
  }, [playing, second]);

  function seek(t: number) {
    setPlaying(false);
    setSecond(t);
  }

  function choose(item: AvailabilityExercise, data: AvailabilityView = view) {
    const entry = data.report?.answers.find(a => a.id === item.id);
    setStudy(item);
    seek(entry?.second ?? 0);
    setOutcome(entry?.outcome ?? -1);
    setReason(entry?.reason ?? -1);
    setError('');
    pane.current?.scrollTo(0, 0);
  }

  async function act(action: 'run' | 'open' | 'save' | 'export') {
    if (pending.current || reviewing || (!active && action !== 'run')) return;
    pending.current = true;
    setBusy(true);
    setPlaying(false);
    setError('');
    try {
      const verb = action === 'save'
        ? `save ${study.id} ${outcome} ${reason} ${second} ${view.report?.sha256 ?? '-'}`
        : action === 'run' ? 'run ' + study.id : 'open';
      let data = view;
      if (active) {
        const result = await engine.securityCommand({
          kind: 'endpoint-command', device: 'planning', principal: 'designer', command: 'availability ' + verb,
        });
        if (!result.ok || !result.output) throw new Error(result.reason ?? result.output ?? 'Could not read the report.');
        data = JSON.parse(result.output) as AvailabilityView;
      } else if (!ran) {
        data = {...view, experiments: [...view.experiments, study.id]};
      }
      if (!pane.current) return;
      setView(data);
      if (action === 'open') choose(study, data);
      if (action === 'export' && data.report) {
        downloadFile('availability-report.json', reportForDownload(data.report));
      }
      if (action === 'run') {
        setSecond(0);
        setPlaying(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the report. Reload saved decisions and try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <div className="ha" ref={pane}>
    <section className="ha-content" aria-label="Availability comparison">
      <header className="ha-row">
        <span className="ha-mark">Conceptual model</span>
        {live && <>
          <span role="status">{answers.length} of {AVAILABILITY_CASES.length} saved</span>
          <button className="btn" disabled={busy} onClick={() => void act('open')}>Reload saved decisions</button>
          <button className="btn" disabled={busy || !answers.length} onClick={() => void act('export')}>Export report</button>
        </>}
      </header>
      {reviewing ? <p>Return to the live simulation to run comparisons or record decisions.</p>
        : !active && <p>Explore freely here. Open “When does the service survive?” in Enterprise Core to save and grade decisions.</p>}
      <div className="ha-cases" role="group" aria-label="Failure cases">
        {AVAILABILITY_CASES.map((item, i) => <button key={item.id} disabled={busy} aria-label={item.label}
          aria-pressed={item.id === study.id} onClick={() => choose(item)}>
          <span>{answers.some(a => a.id === item.id) ? '✓' : i + 1}</span>{item.label}
        </button>)}
      </div>
      <div className="ha-work">
        <div className="ha-experiment">
          <h2>{study.title}</h2>
          <p>{study.setup}</p>
          <div className="ha-pair" data-playing={playing}>
            <AvailabilityDiagram study={study} second={second} alternative={false} />
            <AvailabilityDiagram study={study} second={second} alternative />
          </div>
          <div className="ha-row ha-controls">
            <button className="btn ha-primary" disabled={busy || reviewing} onClick={() => void act('run')}>Run comparison</button>
            <button className="btn" disabled={busy || !ran || reviewing} onClick={() => {
              if (second === AVAILABILITY_END) setSecond(0);
              setPlaying(!playing);
            }}>{playing ? 'Pause' : 'Play'}</button>
            <input type="range" min="0" max={AVAILABILITY_END} step="1" value={second}
              aria-label="Model second" aria-valuetext={second + ' seconds'} disabled={busy}
              onChange={e => seek(e.currentTarget.valueAsNumber)} />
            <output>{second} / {AVAILABILITY_END} s</output>
          </div>
          <div className="ha-row ha-jumps" role="group" aria-label="Jump to an event">
            <span>Event times</span>
            {study.checkpoints.map(t => <button className="btn" key={t} aria-pressed={second === t} disabled={busy}
              onClick={() => seek(t)}>{t} s</button>)}
          </div>
        </div>
        {live && <div className="ha-decision">
          <h3>{study.question}</h3>
          <div className="ha-pair">
            <Options title="Outcome" items={study.choices} value={outcome} select={setOutcome} />
            <Options title="Explanation" items={study.reasons} value={reason} select={setReason} />
          </div>
          <div className="ha-row ha-save">
            <button className="btn ha-primary" disabled={busy || !ran || outcome < 0 || reason < 0 || saved || playing}
              onClick={() => void act('save')}>Save decision</button>
            <span role="status">{saved ? `Decision saved at ${second} s.`
              : !ran ? 'Run this comparison before saving.'
              : playing ? 'Pause at a second that shows the difference.'
              : `Use the evidence from both designs at ${second} s.`}</span>
            {saved && (next ? <button className="btn" disabled={busy} onClick={() => choose(next)}>Next case</button>
              : <span>Use “Check my work” in Labs to see your score.</span>)}
          </div>
        </div>}
      </div>
      {(error || view.warning) && <p role="alert">{error || view.warning}</p>}
    </section>
  </div>;
}
