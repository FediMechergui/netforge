import { useState } from 'react';
import type { ControlReport, ControlReviewView, ControlTrial } from '@netforge/engine/contracts';
import { downloadFile } from '../shared/download-file';
import { endpointArgument } from './model';
import './control-review.css';

interface Props {
  disabled: boolean;
  run: (command: string, receive: (output: string) => void) => Promise<void>;
}

export function ControlReview({ disabled, run }: Props) {
  const [view, setView] = useState<ControlReviewView>();
  const [labels, setLabels] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [trial, setTrial] = useState<ControlTrial>();
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);

  function request<T>(command: string, accept: (value: T) => void) {
    if (disabled) return;
    setError('');
    setMessage('');
    void run(command, text => {
      if (!text.startsWith('{')) {
        setError(text || 'No reply from the evidence workstation.');
        return;
      }
      try { accept(JSON.parse(text) as T); }
      catch { setError('The workstation returned an incomplete record. Reopen the records.'); }
    });
  }
  function open() {
    request<ControlReviewView>('assess open', data => {
      setView(data);
      setLabels(data.report?.classifications ?? data.study.observations.map(() => ''));
      setSelected(data.report?.trial.controls ?? []);
      setTrial(data.report?.trial);
      setNote(data.report?.rationale ?? '');
      setDirty(false);
      setMessage(data.report ? 'Verified the saved report against the original observations.' : '');
      setError(data.warning ?? '');
    });
  }
  function edit() {
    setDirty(true);
    setMessage('');
  }
  function download() {
    if (!view?.report || dirty) return;
    const expected = view.report.sha256;
    request<ControlReviewView>('assess open', current => {
      if (!current.report || current.report.sha256 !== expected) {
        setError('The saved report changed. Reopen the records before downloading.');
        return;
      }
      downloadFile(current.study.id + '.retest.json', current.report);
      setMessage('Verified the original observations and downloaded the saved report.');
    });
  }
  const alerts = <>{error && <p className="security-error" role="alert">{error}</p>}<span role="status">{message}</span></>;
  if (!view) return <section className="control-review">
    <h3>Review the original records</h3>
    <p>Classify the supplied observations, test a change and save your comparison. Each run uses the same offline evidence.</p>
    <button className="btn" type="button" onClick={open} disabled={disabled}>Open records</button>
    {alerts}
  </section>;

  const { study, report, baseline } = view;
  const done = labels.filter(Boolean).length;
  const valid = !!trial && done === labels.length && note.trim().length >= 24 && !/[\\\x00-\x1f]/.test(note);
  const changed = trial?.rows.filter(row => row.before !== row.after).length;
  function test() {
    request<ControlTrial>('assess test ' + selected.join(','), result => {
      setTrial(result);
      setDirty(true);
      const count = result.rows.filter(row => row.after !== row.before).length;
      setMessage('Retest complete. ' + count + ' of ' + result.rows.length + ' records changed.');
    });
  }
  function save() {
    if (!valid || !view || !trial) return;
    const command = ['assess save', trial.controls.join(','), labels.join(','), endpointArgument(note.trim()), report?.sha256 ?? '-'].join(' ');
    request<ControlReport>(command, saved => {
      setView({ ...view, report: saved });
      setDirty(false);
      setMessage('Report saved. The checker will use this version.');
    });
  }
  return <section className="control-review" aria-label="Control review">
    <header>
      <span>{study.id} · {study.observations.length} records</span>
      <h3>{study.title}</h3>
      <p>{study.mandate}</p>
    </header>
    <fieldset disabled={disabled}>
      <legend>Controls to retest</legend>
      <div className="control-options">
        {study.controls.map(item => <label key={item.id}>
          <input type="checkbox" value={item.id} checked={selected.includes(item.id)} onChange={e => {
            setSelected(e.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id));
            setTrial(undefined);
            edit();
          }}/>
          {item.label}
        </label>)}
      </div>
      <div className="control-actions">
        <button type="button" className="btn" disabled={!selected.length} onClick={test}>Run retest</button>
        <span>{trial ? changed + ' changed' : selected.length ? 'Run to compare with the original.' : 'Choose at least one control.'}</span>
      </div>
    </fieldset>
    <div className="control-count">
      <strong>Original findings</strong>
      <span>{done} of {labels.length} classified</span>
    </div>
    <progress value={done} max={labels.length} aria-label="Classified records"/>
    <p className="control-caption">Amounts show delivered {study.unit} before and after the retest. Classify each original observation.</p>
    <ol className="control-records">
      {study.observations.map((item, index) => {
        const sample = trial?.rows[index];
        const before = baseline.rows[index]!.before;
        return <li key={item.id}>
          <div className="control-record">
            <strong>{item.id}</strong><time>{item.time}</time>
            <span>Offered {item.offered}</span>
          </div>
          <div>
            <p>{item.detail}</p>
            <select aria-label={'Finding for ' + item.id} value={labels[index]} disabled={disabled}
              onChange={event => { setLabels(labels.map((value, i) => index === i ? event.target.value : value)); edit(); }}>
              <option value="">Choose a finding</option>
              {Object.entries(study.choices).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </div>
          <div className="control-measure" data-changed={!!sample && before !== sample.after}>
            <strong aria-label={'Delivery for ' + item.id}>{before} → {sample?.after ?? '—'}</strong>
            <span>{sample ? sample.cause || 'Unchanged' : baseline.rows[index]!.cause || 'Baseline'}</span>
          </div>
        </li>;
      })}
    </ol>
    <label className="control-note">Handoff to the owner
      <span>Cite a changed ID and an unaffected ID that still works. Describe the result and its limits.</span>
      <textarea rows={3} aria-label="Handoff to the owner" disabled={disabled} maxLength={350} value={note}
        onChange={e => { setNote(e.target.value.replace(/[\r\n]+/g, ' ')); edit(); }}/>
    </label>
    <div className="control-actions">
      <button type="button" className="btn" onClick={save} disabled={disabled || !valid || !dirty}>Save report</button>
      <span>{note.trim().length} / 350 · {note.includes('\\') ? 'Remove backslashes.' : note.trim().length < 24 ? 'At least 24 characters' : dirty ? 'Unsaved changes' : 'Saved'}</span>
    </div>
    {alerts}
    {report && <footer>
      <span>Saved by {report.reviewer} · SHA-256 <code>{report.sha256.slice(0, 12)}…</code></span>
      <button type="button" className="btn" disabled={disabled || dirty}
        onClick={download}>Download report</button>
    </footer>}
    <button type="button" className="control-reopen" onClick={open} disabled={disabled}>
      {dirty ? 'Discard changes and reopen records' : 'Reopen records'}
    </button>
  </section>;
}
