import {useEffect, useRef, useState} from 'react';
import {OVERLAY_CASES, OVERLAY_LABS, traceOverlay, validOverlayValue,
  type OverlayCase, type OverlayMode, type OverlayReport, type OverlayView} from '@netforge/engine/pure';
import {engine} from '../../bridge/client';
import {downloadFile} from '../../shared/download-file';
import {useStore} from '../../store/store';
import {isReviewing} from '../../timeline/timeline-client';
import {OverlayDiagram} from './OverlayDiagram';
import './overlay.css';

export function overlayDownload(report: OverlayReport) {
  return {report, traces:report.answers.map(a => {
    const item = OVERLAY_CASES[report.mode].find(c => c.id === a.id)!;
    return {id:a.id, setup:item.setup, question:item.question, explanation:item.reasons[a.reason],
      operation:a.step + 1, output:a.output, reference:traceOverlay(item.before), changed:traceOverlay(item.after)};
  })};
}

export function OverlayTool({mode}: {mode:OverlayMode}) {
  const active = useStore(s => (s.lab?.active?.name ?? s.lab?.status?.lab) === OVERLAY_LABS[mode].name);
  const epoch = useStore(s => s.epoch);
  const reviewing = useStore(s => isReviewing(s.timeline?.review));
  return <Explorer key={[mode,epoch,active,reviewing].join('-')} mode={mode} active={active} reviewing={reviewing}/>;
}

function Explorer({mode, active, reviewing}: {mode:OverlayMode; active:boolean; reviewing:boolean}) {
  const items = OVERLAY_CASES[mode];
  const lab = OVERLAY_LABS[mode];
  const [view, setView] = useState<OverlayView>({runs:[]});
  const [item, setItem] = useState(items[0]!);
  const [changed, setChanged] = useState(false);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [output, setOutput] = useState('');
  const [reason, setReason] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pane = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const live = active && !reviewing;
  const ran = view.runs.includes(item.id);
  const answers = view.report?.answers ?? [];
  const saved = answers.find(r => r.id === item.id);
  const recorded = changed && saved?.step === step && saved.reason === reason && saved.output === output;
  const next = items.find(c => c.id !== item.id && !answers.some(a => a.id === c.id));
  const trace = traceOverlay(changed ? item.after : item.before);
  const count = trace.steps.length;
  const last = step + 1 === count;
  const canSave = ran && changed && validOverlayValue(output) && reason >= 0 && !recorded;

  useEffect(() => {
    if (!playing) return;
    if (last) { setPlaying(false); return; }
    const timer = setTimeout(() => setStep(step + 1), 1800);
    return () => clearTimeout(timer);
  }, [playing, step, last]);

  function seek(i: number) {setPlaying(false); setStep(i);}
  function select(c: OverlayCase, data: OverlayView = view) {
    const prior = data.report?.answers.find(a => a.id === c.id);
    setItem(c);
    setChanged(!!prior);
    seek(prior?.step ?? 0);
    setOutput(prior?.output ?? '');
    setReason(prior?.reason ?? -1);
    setError('');
    pane.current?.scrollTo(0,0);
  }
  function compare(after: boolean) {
    // Keep the same action when the other trace contains it, otherwise hold its last observation.
    const other = traceOverlay(after ? item.after : item.before);
    const index = other.steps.findIndex(s => s.action === trace.steps[step]!.action);
    setChanged(after);
    seek(index >= 0 ? index : other.steps.length - 1);
  }

  async function act(kind:'run'|'open'|'save'|'export') {
    if (pending.current || reviewing || (!live && kind !== 'run') || (kind === 'save' && !canSave)) return;
    pending.current = true;
    setPlaying(false);
    setBusy(true);
    setError('');
    try {
      const verb = kind === 'save' ? ['save',item.id,step,output,reason,view.report?.sha256 ?? '-'].join(' ')
        : kind === 'run' ? 'run ' + item.id : 'open';
      let data = view;
      if (live) {
        const reply = await engine.securityCommand({kind:'endpoint-command', device:'planning', principal:'designer',
          command:mode + ' ' + verb});
        if (!reply.ok || !reply.output) throw new Error(reply.reason ?? reply.output ?? 'Could not load the report.');
        data = JSON.parse(reply.output) as OverlayView;
      } else if (!ran) data = {...view, runs:[...view.runs,item.id]};
      if (!pane.current) return;
      setView(data);
      if (kind === 'open') select(item, data);
      if (kind === 'export' && data.report) downloadFile(mode + '-report.json',overlayDownload(data.report));
      if (kind === 'run') {
        setChanged(true);
        setStep(0);
        setPlaying(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update this report.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <div className="ovl" ref={pane}>
    <section aria-label={lab.label}>
      <header>
        <strong>{lab.label} · {trace.protocol}</strong>
        {live && <>
          <span role="status">{answers.length} of {items.length} saved</span>
          <button className="btn" disabled={busy} onClick={() => void act('open')}>Reload report</button>
          <button className="btn" disabled={busy || !answers.length} onClick={() => void act('export')}>Export report</button>
        </>}
      </header>
      {reviewing ? <p>Return to the live simulation to record evidence.</p>
        : !active && <p>Explore the model here. Open “{lab.title}” in Enterprise Core to save and grade your answers.</p>}
      <div className="ovl-cases" role="group" aria-label="Cases">
        {items.map((c,i) => <button key={c.id} disabled={busy} aria-label={c.label} aria-pressed={c.id === item.id}
          onClick={() => select(c)}><span>{answers.some(r => r.id === c.id) ? '✓' : i + 1}</span>{c.label}</button>)}
      </div>
      <div className="ovl-trace">
        <div><h2>{item.title}</h2><p>{item.setup}</p></div>
        <div className="ovl-controls" role="group" aria-label="Trace playback">
          <button className="btn ovl-primary" disabled={busy || reviewing} onClick={() => void act('run')}>Run change</button>
          <button className="btn" disabled={busy || reviewing} onClick={() => {
            if (last) setStep(0);
            setPlaying(!playing);
          }}>{playing ? 'Pause' : last ? 'Replay' : 'Play'}</button>
          <div role="group" aria-label="Compare paths" className="ovl-switch">
            <button disabled={busy || reviewing} aria-pressed={!changed} onClick={() => compare(false)}>Reference · {item.reference}</button>
            <button disabled={busy || !ran || reviewing} aria-pressed={changed} onClick={() => compare(true)}>Change · {item.change}</button>
          </div>
        </div>
        <div>
          <div className="ovl-steps" role="group" aria-label="Trace steps">
            {trace.steps.map((s,i) => <button key={s.action} disabled={busy || reviewing}
              aria-pressed={i === step} onClick={() => seek(i)} aria-label={'Step ' + (i+1) + ' ' + s.action}>
              <span>{i+1}</span>{s.action}
            </button>)}
          </div>
          <OverlayDiagram trace={trace} step={trace.steps[step]!} playing={playing}/>
        </div>
      </div>
      <div className="ovl-answer">
        <div>
          <label htmlFor="ovl-output">Observed value at step {step + 1}</label>
          <input id="ovl-output" value={output} type="text" maxLength={15} aria-describedby="ovl-help" autoComplete="off"
            disabled={busy || reviewing || !changed} onFocus={() => setPlaying(false)} spellCheck={false}
            onChange={e => setOutput(e.target.value.trim().toUpperCase())}/>
          <small id="ovl-help">Enter the requested number, IP address or decision. Use DROP for a stopped packet.</small>
        </div>
        <fieldset disabled={busy || reviewing || !changed}>
          <legend>{item.question}</legend>
          {item.reasons.map((text,i) => <label key={text}><input type="radio" name="ovl-reason" checked={reason === i}
            onChange={() => {setPlaying(false); setReason(i);}}/>{text}</label>)}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        {view.warning && <p role="alert">{view.warning}</p>}
        {live && <footer>
          <button className="btn ovl-primary" disabled={busy || !canSave || playing} onClick={() => void act('save')}>Save evidence</button>
          <span role="status">{recorded ? 'Saved at step ' + (step + 1) + '.' : !ran ? 'Run the change to record evidence.' :
            !changed ? 'Select the changed path to save.' : output && !validOverlayValue(output) ? 'Check the value format.' :
            'Choose a step, record the value and explain it.'}</span>
          {recorded && next && <button className="btn" disabled={busy} onClick={() => select(next)}>Next case</button>}
        </footer>}
      </div>
    </section>
  </div>;
}
