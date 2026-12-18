import {useEffect, useRef, useState} from 'react';
import {
  PROVIDER_STUDIES, providerPair, type ProviderReport, type ProviderStudy, type ProviderView,
} from '@netforge/engine/pure';
import {engine} from '../../bridge/client';
import {downloadFile} from '../../shared/download-file';
import {useStore} from '../../store/store';
import {isReviewing} from '../../timeline/timeline-client';
import {ProviderDiagram} from './ProviderDiagram';
import './provider.css';

export function providerDownload(report: ProviderReport) {
  return {report, traces: report.answers.map(a => {
    const study = PROVIDER_STUDIES.find(c => c.id === a.id)!;
    return {id: study.id, question: study.question, explanation: study.reasons[a.reason],
      operation: a.step + 1, output: a.output, a: study.a, b: study.b, paths: providerPair(a.id)};
  })};
}

export function ProviderTool() {
  const active = useStore(s => (s.lab?.active?.name ?? s.lab?.status?.lab) === 'encor-provider-labels');
  const epoch = useStore(s => s.epoch);
  const reviewing = useStore(s => isReviewing(s.timeline?.review));
  return <Explorer key={epoch + '-' + active + '-' + reviewing} active={active} reviewing={reviewing}/>;
}

function Explorer({active, reviewing}: {active: boolean; reviewing: boolean}) {
  const [view, setView] = useState<ProviderView>({runs: []});
  const [study, setStudy] = useState(PROVIDER_STUDIES[0]!);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [output, setOutput] = useState('');
  const [reason, setReason] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pane = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const [a, b] = providerPair(study.id);
  const count = Math.max(a.hops.length, b.hops.length);
  const live = active && !reviewing;
  const ran = view.runs.includes(study.id);
  const answers = view.report?.answers ?? [];
  const current = answers.find(r => r.id === study.id);
  const recorded = !!current && current.step === step && current.reason === reason && current.output === output;
  const next = PROVIDER_STUDIES.find(s => s.id !== study.id && !answers.some(r => r.id === s.id));
  const paired = !!a.hops[step] && !!b.hops[step];
  const valid = /^(IP|DROP|[1-9]\d{0,6}(\/[1-9]\d{0,6})?)$/.test(output) && !output.split('/').some(n => Number(n) > 1048575);

  useEffect(() => {
    if (!playing) return;
    if (step + 1 >= count) { setPlaying(false); return; }
    const timer = setTimeout(() => setStep(step + 1), 1550);
    return () => clearTimeout(timer);
  }, [playing, step, count]);

  function seek(i: number) {setPlaying(false); setStep(i);}
  function select(item: ProviderStudy, data: ProviderView = view) {
    const previous = data.report?.answers.find(r => r.id === item.id);
    setStudy(item);
    seek(previous?.step ?? 0);
    setOutput(previous?.output ?? '');
    setReason(previous?.reason ?? -1);
    setError('');
    pane.current?.scrollTo(0, 0);
  }

  async function act(kind: 'run' | 'open' | 'save' | 'export') {
    if (pending.current || reviewing || (!live && kind !== 'run')) return;
    if (kind === 'save' && (!valid || !ran || reason < 0 || !paired)) return;
    pending.current = true;
    setPlaying(false);
    setBusy(true);
    setError('');
    try {
      const verb = kind === 'save' ? ['save', study.id, step, output, reason, view.report?.sha256 ?? '-'].join(' ')
        : kind === 'run' ? 'run ' + study.id : 'open';
      let data = view;
      if (live) {
        const reply = await engine.securityCommand({kind:'endpoint-command', device:'planning', principal:'designer',
          command:'provider ' + verb});
        if (!reply.ok || !reply.output) throw new Error(reply.reason ?? reply.output ?? 'Could not load the report.');
        data = JSON.parse(reply.output) as ProviderView;
      } else if (!ran) data = {...view, runs: [...view.runs, study.id]};
      if (!pane.current) return;
      setView(data);
      if (kind === 'open') select(study, data);
      if (kind === 'export' && data.report) downloadFile('provider-report.json', providerDownload(data.report));
      if (kind === 'run') {
        setStep(0);
        setPlaying(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the report.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <div className="mpls" ref={pane}>
    <section className="mpls-content" aria-label="Provider label explorer">
      <header>
        <strong>MPLS · Forwarding model</strong>
        {live && <>
          <span role="status">{answers.length} of 6 saved</span>
          <button className="btn" disabled={busy} onClick={() => void act('open')}>Reload report</button>
          <button className="btn" disabled={busy || !answers.length} onClick={() => void act('export')}>Export report</button>
        </>}
      </header>
      {reviewing ? <p>Return to the live simulation to record evidence.</p>
        : !active && <p>Explore these preinstalled bindings here. Open “Two customers, one provider path” in Enterprise Core to save and grade your answers.</p>}
      <div className="mpls-cases" role="group" aria-label="Provider cases">
        {PROVIDER_STUDIES.map((item, i) => <button key={item.id} disabled={busy} aria-label={item.label}
          aria-pressed={item.id === study.id} onClick={() => select(item)}>
          <span>{answers.some(r => r.id === item.id) ? '✓' : i + 1}</span>{item.label}
        </button>)}
      </div>
      <div className="mpls-journey">
        <div><h2>{study.title}</h2><p>{study.setup}</p></div>
        <div className="mpls-controls" role="group" aria-label="Trace playback">
          <button className="btn mpls-primary" disabled={busy || reviewing} onClick={() => void act('run')}>Run traces</button>
          <button className="btn" disabled={busy || !ran || reviewing} onClick={() => {
            if (step + 1 === count) setStep(0);
            setPlaying(!playing);
          }}>{playing ? 'Pause' : step + 1 === count ? 'Replay' : 'Play'}</button>
          <div className="mpls-steps" role="group" aria-label="Router operations">
            {b.hops.map((h, i) => <button key={i} type="button" disabled={busy || reviewing}
              aria-label={'Step ' + (i + 1) + ' at ' + h.at} aria-pressed={i === step} onClick={() => seek(i)}>
              {i + 1} · {h.at}
            </button>)}
          </div>
        </div>
        <div className="mpls-compare">
          <ProviderDiagram path={a} step={step} playing={playing} name={'A · ' + study.a}/>
          <ProviderDiagram path={b} step={step} playing={playing} name={'B · ' + study.b}/>
        </div>
        <p className="mpls-key">Top label first <span>Transport</span> <span>VPN · bottom</span> Each label adds 4 bytes.</p>
      </div>
      <div className="mpls-decision">
        <div className="mpls-question">
          <div>
            <label htmlFor="mpls-result">Output of A at step {step + 1}</label>
            <input id="mpls-result" type="text" maxLength={15} autoComplete="off" spellCheck={false}
              placeholder="e.g. 51/82" value={output} disabled={busy || reviewing || !paired} aria-describedby="mpls-format"
              onFocus={() => setPlaying(false)} onChange={e => setOutput(e.target.value.trim().toUpperCase())}/>
            <small id="mpls-format">{paired ? 'Enter one or two labels, IP for plain IP, or DROP for a discard.' : 'Trace A ended earlier. Select a step with both lookups.'}</small>
          </div>
          <fieldset disabled={busy || reviewing}>
            <legend>{study.question}</legend>
            {study.reasons.map((text, i) => <label key={text}><input type="radio" name="provider-reason"
              checked={i === reason} onChange={() => {setPlaying(false); setReason(i);}}/>{text}</label>)}
          </fieldset>
        </div>
        {error && <p role="alert">{error}</p>}
        {view.warning && <p role="alert">{view.warning}</p>}
        {live && <footer>
          <button className="btn mpls-primary" disabled={busy || !ran || !paired || !valid || reason < 0 || recorded}
            onClick={() => void act('save')}>Save evidence</button>
          <span role="status">{recorded ? 'Saved at step ' + (step + 1) + '.' : !ran ? 'Run this pair to record evidence.' :
            output && !valid ? 'Check the label format and range.' : 'Choose a step, enter the output and explain it.'}</span>
          {recorded && next && <button className="btn" disabled={busy} onClick={() => select(next)}>Next case</button>}
        </footer>}
      </div>
    </section>
  </div>;
}
