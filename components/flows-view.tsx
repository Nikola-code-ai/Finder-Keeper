'use client';

// The Flows screen. A flow is a reading list in order: which book, which pages, and why, each reading building on the
// last. There are two ways to start one, side by side: the Keeper plans it from your goal and your questions, or you
// lay it out yourself reading by reading. Either kind can be edited, ticked off as you read, and published.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, BookOpen, Check, ExternalLink, Globe2, GitFork, Hand, Link as LinkIcon, ListOrdered, LoaderCircle, Lock, Pencil, Plus, Route, Sparkles, Trash2, Users, X } from 'lucide-react';
import { api } from '@/lib/api';
import { progressOf, readingOrder } from '@/lib/flow-layout';
import { ago, readingsOf } from '@/lib/commons';
import { recentQuestions } from '@/lib/recent-questions';
import type { Document, Flow, FlowStep, Folder, ReadingDraft, SearchResult } from '@/lib/types';
import CommentThread from './comment-thread';
import { FlowChecklist, FlowLegend, FlowMap, StepDetail } from './flow-map';
import TextReader from './text-reader';
import { Dangler, SpiderGlyph, WebCorner } from './spider-bits';
import s from './commons.module.css';
import ws from './workspace.module.css';

export interface FlowsViewProps {
  folders: Folder[]; documents: Document[]; blocked: boolean; gate: ReactNode; embeddingReady: boolean; viewerHandle: string | null;
  onOpen: (doc: Document, match?: SearchResult) => void; onFind: (title: string) => void; onAsk: (query: string) => void;
  onCopy: (text: string) => void; notify: (message: string) => void; onError: (message: string) => void;
}

const EXAMPLES = ['how semantic search finds a passage by meaning', 'what makes an interface feel calm', 'how to read a long book and remember it'];
const sideLabel = (flow: Flow) => { const n = flow.graph.steps.filter(st => st.kind === 'choice').length; return n ? ` · ${n} optional` : ''; };
const readingsLabel = (flow: Flow) => { const n = readingsOf(flow.graph.steps); return `${n} ${n === 1 ? 'reading' : 'readings'}`; };
const isReady = (doc: Document) => ['ready', 'searchable', 'completed'].includes(doc.status);
const unitOf = (kind?: string | null) => (kind || '').toUpperCase() === 'PDF' ? 'page' : 'section';
let draftKey = 0;
const blank = (): ReadingDraft => ({ key: `n${++draftKey}`, document_id: '', page_from: '', page_to: '', note: '', optional: false });
const draftsOf = (flow: Flow): ReadingDraft[] => readingOrder(flow.graph).filter(st => st.kind === 'read' && st.document).map(st => ({
  key: st.id, id: st.id, document_id: st.document!.id, title: st.document!.title, page_count: st.document!.page_count || undefined, kind: st.document!.kind || undefined,
  page_from: st.page ? String(st.page) : '', page_to: st.page_to ? String(st.page_to) : '', note: st.note || '', optional: !!st.detour }));

/** Laying a flow out by hand: a title, what it is for, and the readings in the order to read them. */
function FlowEditor({ documents, initial, saving, onSave, onCancel }: { documents: Document[]; initial: Flow | null; saving: boolean; onSave: (body: { title?: string; goal: string; readings: unknown[] }) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(initial?.title || ''), [goal, setGoal] = useState(initial?.goal || '');
  const [rows, setRows] = useState<ReadingDraft[]>(() => initial ? draftsOf(initial) : [blank()]);
  const shelf = useMemo(() => documents.filter(isReady).sort((a, b) => a.title.localeCompare(b.title)), [documents]);
  const change = (key: string, patch: Partial<ReadingDraft>) => setRows(list => list.map(r => r.key === key ? { ...r, ...patch } : r));
  const move = (index: number, by: number) => setRows(list => { const next = [...list], [row] = next.splice(index, 1); next.splice(index + by, 0, row); return next; });
  const pick = (key: string, id: string) => { const doc = shelf.find(d => d.id === id); change(key, { document_id: id, title: doc?.title, page_count: doc?.page_count, kind: doc?.kind, page_from: '', page_to: '' }); };
  const chosen = rows.filter(r => r.document_id);
  const valid = goal.trim().length >= 3 && chosen.length > 0 && chosen.some(r => !r.optional);
  const save = () => onSave({ title: title.trim() || undefined, goal: goal.trim(), readings: chosen.map(r => ({ id: r.id, document_id: r.document_id, page_from: Number(r.page_from) || null, page_to: Number(r.page_to) || null, note: r.note.trim(), optional: r.optional })) });
  return <form className={s.editor} onSubmit={e => { e.preventDefault(); if (valid && !saving) save(); }} aria-label={initial ? 'Edit the flow' : 'Build a flow by hand'}>
    <div className={s.editorTop}>
      <label className={s.field}><span>What do you want to learn?</span><input value={goal} onChange={e => setGoal(e.target.value)} maxLength={500} placeholder="e.g. how coral reefs recover after bleaching" required /></label>
      <label className={s.field}><span>Title <i>(optional)</i></span><input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} placeholder="A short name for the flow" /></label>
    </div>
    <div className={s.editorHead}><h3><ListOrdered size={16} aria-hidden="true" /> Readings, in the order to read them</h3><small>{chosen.length} chosen</small></div>
    {shelf.length === 0 && <p className={s.inlineError}>You have no documents ready to read yet. Keep one from the Find or Library screens first.</p>}
    <ol className={s.readings}>{rows.map((r, i) => {
      const unit = unitOf(r.kind), total = r.page_count || undefined, missing = !!r.document_id && !shelf.some(d => d.id === r.document_id);
      return <li key={r.key} className={s.readingRow} data-optional={r.optional}>
        <span className={s.readingNo} aria-hidden="true">{i + 1}</span>
        <div className={s.readingFields}>
          <label className="visually-hidden" htmlFor={`doc-${r.key}`}>Reading {i + 1}: document</label>
          <select id={`doc-${r.key}`} className={s.scope} value={r.document_id} onChange={e => pick(r.key, e.target.value)}>
            <option value="">Choose a document from your collections…</option>
            {missing && <option value={r.document_id}>{r.title || 'A document'} (no longer in your collections)</option>}
            {shelf.map(d => <option key={d.id} value={d.id}>{d.title}{d.page_count ? ` · ${d.page_count} ${unitOf(d.kind)}s` : ''}</option>)}
          </select>
          <div className={s.readingRange}>
            <label><span>From {unit}</span><input type="number" inputMode="numeric" min={1} max={total} value={r.page_from} onChange={e => change(r.key, { page_from: e.target.value })} placeholder="1" disabled={!r.document_id} /></label>
            <label><span>to {unit}</span><input type="number" inputMode="numeric" min={1} max={total} value={r.page_to} onChange={e => change(r.key, { page_to: e.target.value })} placeholder={total ? String(total) : 'end'} disabled={!r.document_id} /></label>
            <small>{r.document_id ? (r.page_from || r.page_to ? '' : 'Leave blank to read the whole document.') : ''}</small>
          </div>
          <label className="visually-hidden" htmlFor={`note-${r.key}`}>Reading {i + 1}: why read it</label>
          <input id={`note-${r.key}`} className={s.input} value={r.note} onChange={e => change(r.key, { note: e.target.value })} maxLength={1000} placeholder="Why this reading, or what to look for (optional)" />
          <label className={s.optional}><input type="checkbox" checked={r.optional} onChange={e => change(r.key, { optional: e.target.checked })} /> Optional side reading (readers may skip it)</label>
        </div>
        <div className={s.readingTools}>
          <button type="button" className={s.iconLink} aria-label={`Move reading ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={15} /></button>
          <button type="button" className={s.iconLink} aria-label={`Move reading ${i + 1} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></button>
          <button type="button" className={s.iconLink} aria-label={`Remove reading ${i + 1}`} disabled={rows.length === 1} onClick={() => setRows(list => list.filter(x => x.key !== r.key))}><Trash2 size={15} /></button>
        </div>
      </li>;
    })}</ol>
    <div className={s.editorFoot}>
      <button type="button" className={s.ghost} disabled={rows.length >= 30} onClick={() => setRows(list => [...list, blank()])}><Plus size={14} /> Add a reading</button>
      <span>
        <button type="button" className={s.ghost} onClick={onCancel}>Cancel</button>
        <button type="submit" className={s.primary} disabled={!valid || saving}>{saving ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />} {initial ? 'Save the flow' : 'Create the flow'}</button>
      </span>
    </div>
    {!valid && chosen.length > 0 && !chosen.some(r => !r.optional) && <p className={s.muted}>At least one reading must be on the main path.</p>}
  </form>;
}

export default function FlowsView(p: FlowsViewProps) {
  const [flows, setFlows] = useState<Flow[] | null>(null), [following, setFollowing] = useState<Flow[]>([]), [loadError, setLoadError] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null), [stepId, setStepId] = useState<string | null>(null);
  const [goal, setGoal] = useState(''), [questions, setQuestions] = useState(''), [scope, setScope] = useState(''), [building, setBuilding] = useState(false);
  const [way, setWay] = useState<'keeper' | 'hand'>('keeper'), [editing, setEditing] = useState<Flow | null>(null), [recent, setRecent] = useState<string[]>([]);
  useEffect(() => { setRecent(recentQuestions()); }, []);
  const [confirmDelete, setConfirmDelete] = useState(false), [renaming, setRenaming] = useState(false), [draftTitle, setDraftTitle] = useState(''), [saving, setSaving] = useState(false);
  const [reading, setReading] = useState<{ id: string; title: string; page?: number; excerpt?: string } | null>(null);

  const load = useCallback(async () => {
    try { const value = await api<{ flows: Flow[]; following: Flow[] }>('/flows'); setFlows(value.flows); setFollowing(value.following); setLoadError(''); }
    catch (e) { setLoadError(e instanceof Error ? e.message : 'Your flows could not be read.'); setFlows([]); }
  }, []);
  useEffect(() => { if (!p.blocked) load(); }, [p.blocked, load]);

  const all = useMemo(() => [...(flows || []), ...following], [flows, following]);
  const flow = all.find(f => f.id === selectedId) || all[0] || null;
  const mine = !!flow && (flows || []).some(f => f.id === flow.id);
  useEffect(() => { if (flow && !selectedId) setSelectedId(flow.id); }, [flow, selectedId]);
  useEffect(() => {
    // Open on the next thing to do, so the pane is never empty.
    if (!flow) { setStepId(null); return; }
    if (stepId && flow.graph.steps.some(st => st.id === stepId)) return;
    const progress = progressOf(flow.graph, flow.progress);
    setStepId(progress.next.find(id => id !== 'start') || progress.next[0] || flow.graph.steps[0]?.id || null);
  }, [flow, stepId]);
  const step: FlowStep | null = flow?.graph.steps.find(st => st.id === stepId) || null;
  const progress = flow ? progressOf(flow.graph, flow.progress) : null;

  const replace = (next: Flow) => { setFlows(list => (list || []).map(f => f.id === next.id ? next : f)); setFollowing(list => list.map(f => f.id === next.id ? next : f)); };

  const build = async (text = goal) => {
    const wanted = text.trim(); if (!wanted || building) return;
    setBuilding(true);
    try {
      const asked = questions.split('\n').map(q => q.trim()).filter(Boolean).slice(0, 8);
      const made = await api<Flow>('/flows', { method: 'POST', body: JSON.stringify({ goal: wanted, folder_id: scope || null, questions: asked }) });
      setFlows(list => [made, ...(list || [])]); setSelectedId(made.id); setStepId(null); setGoal(''); setQuestions('');
      const forks = made.graph.steps.filter(st => st.kind === 'choice').length;
      p.notify(`The Keeper laid out ${readingsLabel(made)}${forks ? ` and ${forks} optional side ${forks === 1 ? 'reading' : 'readings'}` : ''}. Reorder or change them with Edit readings.`);
      window.scrollTo({ top: 0 });
    } catch (e) { p.onError(e instanceof Error ? e.message : 'The flow could not be built.'); }
    finally { setBuilding(false); }
  };
  const saveByHand = async (body: { title?: string; goal: string; readings: unknown[] }) => {
    setSaving(true);
    try {
      const saved = editing
        ? await api<Flow>(`/flows/${editing.id}`, { method: 'PATCH', body: JSON.stringify(body) })
        : await api<Flow>('/flows', { method: 'POST', body: JSON.stringify(body) });
      if (editing) replace(saved); else setFlows(list => [saved, ...(list || [])]);
      setSelectedId(saved.id); setStepId(null); setEditing(null); setWay('keeper');
      p.notify(editing ? 'Flow saved.' : `Your flow is ready: ${readingsLabel(saved)}.`); window.scrollTo({ top: 0 });
    } catch (e) { p.onError(e instanceof Error ? e.message : 'The flow could not be saved.'); }
    finally { setSaving(false); }
  };
  const toggle = async (id: string) => {
    if (!flow) return;
    try {
      const next = await api<Flow & { done: boolean }>(`/flows/${flow.id}/steps/${id}/toggle`, { method: 'POST' });
      replace(next);
      if (next.done && id === 'finish') p.notify('Path complete. Well walked.');
      else if (next.done) { const after = progressOf(next.graph, next.progress).next.find(n => n !== 'start' && n !== id); if (after) setStepId(after); }
    } catch (e) { p.onError(e instanceof Error ? e.message : 'The step could not be ticked.'); }
  };
  const publish = async (published: boolean) => {
    if (!flow) return; setSaving(true);
    try {
      const next = await api<Flow>(`/flows/${flow.id}`, { method: 'PATCH', body: JSON.stringify({ published }) }); replace(next);
      if (published) { try { await navigator.clipboard.writeText(`${location.origin}${next.href}`); p.notify('Published to the commons. Link copied.'); } catch { p.notify('Published to the commons.'); } }
      else p.notify('Taken back. Only you can see this flow now.');
    } catch (e) { p.onError(e instanceof Error ? e.message : 'Could not change who sees this flow.'); } finally { setSaving(false); }
  };
  const rename = async () => {
    if (!flow || !draftTitle.trim()) return; setSaving(true);
    try { replace(await api<Flow>(`/flows/${flow.id}`, { method: 'PATCH', body: JSON.stringify({ title: draftTitle.trim() }) })); setRenaming(false); }
    catch (e) { p.onError(e instanceof Error ? e.message : 'Could not rename the flow.'); } finally { setSaving(false); }
  };
  const remove = async () => {
    if (!flow) return; setSaving(true);
    try { await api(`/flows/${flow.id}`, { method: 'DELETE' }); setFlows(list => (list || []).filter(f => f.id !== flow.id)); setSelectedId(null); setStepId(null); setConfirmDelete(false); p.notify('Flow removed.'); }
    catch (e) { p.onError(e instanceof Error ? e.message : 'Could not remove the flow.'); } finally { setSaving(false); }
  };

  const owned = (st: FlowStep) => st.document ? p.documents.find(d => d.id === st.document!.id) : undefined;
  const stepActions = (st: FlowStep) => {
    if (st.kind === 'read' && st.document) {
      const doc = owned(st);
      if (doc) return <button type="button" className={s.amber} onClick={() => p.onOpen(doc, { document: doc, page_number: st.page || 1, excerpt: st.excerpt || '', score: 0, match_type: 'flow', location_label: st.location })}><BookOpen size={14} /> Start reading at {unitOf(doc.kind)} {st.page || 1}</button>;
      return <>
        {st.document.readable && <button type="button" className={s.amber} onClick={() => setReading({ id: st.document!.id, title: st.document!.title, page: st.page, excerpt: st.excerpt })}><BookOpen size={14} /> Read</button>}
        <button type="button" className={s.ghost} onClick={() => p.onFind(st.document!.title)}><Globe2 size={14} /> Find online</button>
        {st.document.source_url && <a className={s.ghost} href={st.document.source_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} /> Source</a>}
        {!mine && !st.document.readable && <span className={s.muted}>Not in your library.</span>}
      </>;
    }
    if (st.kind === 'synthesize') return <button type="button" className={s.amber} onClick={() => p.onAsk(st.query || flow?.goal || '')}><Sparkles size={14} /> Ask the library</button>;
    return null;
  };

  const card = (f: Flow) => {
    const pr = progressOf(f.graph, f.progress);
    return <li key={f.id}><button type="button" className={s.flowCard} aria-current={flow?.id === f.id ? 'true' : undefined} onClick={() => { setSelectedId(f.id); setStepId(null); setConfirmDelete(false); setRenaming(false); }}>
      <span className={s.flowCardTop}><strong>{f.title}</strong>{f.published ? <Globe2 size={13} aria-label="Published" /> : <Lock size={13} aria-label="Private" />}</span>
      <small>{f.author.handle && f.author.handle !== p.viewerHandle ? `by ${f.author.display_name} · ` : ''}{readingsLabel(f)}{sideLabel(f)} · {ago(f.updated_at)}</small>
      <span className={s.bar} aria-hidden="true"><i style={{ width: `${pr.total ? Math.round(100 * pr.completed / pr.total) : 0}%` }} /></span>
    </button></li>;
  };

  const addRecent = (q: string) => { if (!goal.trim()) setGoal(q); else setQuestions(text => text.split('\n').some(line => line.trim() === q) ? text : (text.trim() ? `${text.trim()}\n${q}` : q)); };
  const composer = <section className={s.build} aria-labelledby="build-title">
    <div className={s.buildText}>
      <h2 id="build-title"><Route size={18} aria-hidden="true" /> {editing ? 'Edit the readings' : 'Start a reading flow'}</h2>
      <p>A flow is a reading list in order: which book, which pages, and why, so each reading builds on the last. Have the Keeper plan one from your questions, or lay it out yourself.</p>
    </div>
    {!editing && <div className={s.ways} role="tablist" aria-label="How to make the flow">
      <button type="button" role="tab" aria-selected={way === 'keeper'} onClick={() => setWay('keeper')}><Sparkles size={15} aria-hidden="true" /><span><strong>The Keeper plans it</strong><small>from your goal and questions</small></span></button>
      <button type="button" role="tab" aria-selected={way === 'hand'} onClick={() => setWay('hand')}><Hand size={15} aria-hidden="true" /><span><strong>Build my own</strong><small>choose the books and pages</small></span></button>
    </div>}
    {editing || way === 'hand' ? <FlowEditor key={editing?.id || 'new'} documents={p.documents} initial={editing} saving={saving} onSave={saveByHand} onCancel={() => { setEditing(null); setWay('keeper'); }} />
      : <>
        <form className={s.keeperForm} onSubmit={e => { e.preventDefault(); build(); }}>
          <div className={s.buildRow}>
            <label className="visually-hidden" htmlFor="flow-goal">What do you want to understand?</label>
            <input id="flow-goal" className={s.goal} value={goal} onChange={e => setGoal(e.target.value)} placeholder="What do you want to understand?" maxLength={500} disabled={p.blocked || building} />
            <label className="visually-hidden" htmlFor="flow-scope">Where to look</label>
            <select id="flow-scope" className={s.scope} value={scope} onChange={e => setScope(e.target.value)} disabled={p.blocked || building}><option value="">All your collections</option>{p.folders.filter(f => !f.parent_id).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
            <button type="submit" className={s.primary} disabled={p.blocked || building || !goal.trim() || !p.embeddingReady}>{building ? <><LoaderCircle size={15} className="spin" /> Reading the shelf…</> : <>Plan the flow <ArrowRight size={15} /></>}</button>
          </div>
          <label className={s.field}><span>Your questions, in the order you would learn them <i>(optional, one per line)</i></span>
            <textarea className={s.textarea} rows={3} value={questions} onChange={e => setQuestions(e.target.value)} maxLength={2400} disabled={p.blocked || building} placeholder={'What is it, in plain terms?\nHow does it work?\nWhere does it break down?'} />
            <small>The Keeper finds the book and pages that answer each question and puts the readings in that order, basics first.</small>
          </label>
        </form>
        {recent.length > 0 && <div className={s.examples}><span>You asked</span>{recent.slice(0, 6).map(q => <button key={q} type="button" disabled={p.blocked || building} title="Add to the plan" onClick={() => addRecent(q)}><Plus size={11} aria-hidden="true" /> {q.length > 64 ? `${q.slice(0, 64)}…` : q}</button>)}</div>}
        <div className={s.examples}><span>Try</span>{EXAMPLES.map(ex => <button key={ex} type="button" disabled={p.blocked || building} onClick={() => { setGoal(ex); build(ex); }}>{ex}</button>)}{!p.embeddingReady && <em>The semantic index is warming up.</em>}</div>
      </>}
  </section>;

  const empty = <div className={ws.empty}><WebCorner corner="top-left" size={60} className={ws.emptyWeb} /><SpiderGlyph size={22} eyes={false} /><h3>No flows yet.</h3><p>Use the panel above: name what you want to understand and let the Keeper plan the readings, or choose “Build my own” and pick the books and pages yourself.</p></div>;

  return <div className={s.screen} data-screen="flows">
    {composer}
    {p.gate || (flows === null ? <div className={ws.skeleton} aria-label="Loading your flows">{[0, 1, 2].map(n => <span key={n} />)}</div>
      : building && !all.length ? <div className={ws.working} role="status"><Dangler className={ws.descend} drop={60} size={20} /><h3>Reading the shelf.</h3><p>Recalling the passages that speak to your goal and following their words to find detours.</p></div>
      : !all.length ? <>{loadError && <p className={s.inlineError}>{loadError}</p>}{empty}</>
      : <div className={s.flowsSplit}>
        <aside className={s.flowsAside} aria-label="Your flows">
          <div className={ws.paneHead}><h2>Your flows</h2><span>{(flows || []).length}</span></div>
          <ul className={s.flowList}>{(flows || []).map(card)}</ul>
          {following.length > 0 && <><div className={ws.paneHead}><h2>Flows you walk</h2><span>{following.length}</span></div><ul className={s.flowList}>{following.map(card)}</ul></>}
        </aside>
        {flow && progress && <section className={s.flowMain} aria-labelledby="flow-title">
          <header className={s.flowHead}>
            <div className={s.flowHeadText}>
              {renaming ? <form className={s.renameRow} onSubmit={e => { e.preventDefault(); rename(); }}><input value={draftTitle} onChange={e => setDraftTitle(e.target.value)} maxLength={200} autoFocus aria-label="Flow title" /><button type="submit" className={s.primary} disabled={saving || !draftTitle.trim()}><Check size={14} /></button><button type="button" className={s.ghost} onClick={() => setRenaming(false)} aria-label="Cancel"><X size={14} /></button></form>
                : <h1 id="flow-title">{flow.title}{mine && <button type="button" className={s.iconLink} aria-label="Rename the flow" onClick={() => { setDraftTitle(flow.title); setRenaming(true); }}><Pencil size={14} /></button>}</h1>}
              <p className={s.goalLine}><Sparkles size={13} aria-hidden="true" /> {flow.goal}</p>
              {flow.description && <p className={s.muted}>{flow.description}</p>}
              <p className={s.metaLine}>
                <span>{mine ? (flow.source === 'reader' ? 'Laid out by you' : flow.source === 'edited' ? 'Planned by the Keeper, edited by you' : 'Planned by the Keeper') : <>By <a href={`/u/${flow.author.handle}`}>{flow.author.display_name}</a></>}{flow.folder_name ? ` from ${flow.folder_name}` : ''}{flow.model ? ` · notes by ${flow.model}` : ''}</span>
                <span>{readingsLabel(flow)}{sideLabel(flow)} · {progress.completed} of {progress.total} done{flow.published ? <> · <Users size={12} aria-hidden="true" /> {flow.reader_count} {flow.reader_count === 1 ? 'reader' : 'readers'}</> : ''}</span>
              </p>
            </div>
            <div className={s.flowTools}>
              {mine && <button type="button" className={s.ghost} disabled={saving} onClick={() => { setEditing(flow); window.scrollTo({ top: 0, behavior: 'smooth' }); }}><Pencil size={14} /> Edit readings</button>}
              {mine && (flow.published
                ? <><button type="button" className={s.ghost} disabled={saving} onClick={() => p.onCopy(`${location.origin}${flow.href}`)}><LinkIcon size={14} /> Copy link</button><button type="button" className={s.ghost} disabled={saving} onClick={() => publish(false)}><Lock size={14} /> Unpublish</button></>
                : <button type="button" className={s.amber} disabled={saving} onClick={() => publish(true)}><Globe2 size={14} /> Publish for other readers</button>)}
              {!mine && <a className={s.ghost} href={flow.href}>Open its page <ArrowRight size={14} /></a>}
              {mine && (confirmDelete
                ? <span className={s.confirm}>Remove this flow? <button type="button" className={s.danger} disabled={saving} onClick={remove}>Remove</button><button type="button" className={s.ghost} onClick={() => setConfirmDelete(false)}>Keep</button></span>
                : <button type="button" className={s.iconLink} aria-label="Remove the flow" onClick={() => setConfirmDelete(true)}><Trash2 size={15} /></button>)}
            </div>
          </header>
          <div className={s.progressRow}><span className={s.bar} data-large="true" aria-label={`${progress.completed} of ${progress.total} steps done`} role="img"><i style={{ width: `${progress.total ? Math.round(100 * progress.completed / progress.total) : 0}%` }} /></span>{progress.complete ? <span className={s.complete}><Check size={13} /> Path complete</span> : progress.next.length ? <span className={s.muted}><GitFork size={12} aria-hidden="true" /> {progress.next.length === 1 ? 'One step open' : `${progress.next.length} steps open`}</span> : null}</div>
          <FlowMap graph={flow.graph} done={flow.progress} selected={stepId} onSelect={setStepId} />
          <FlowLegend />
          <div className={s.stepSplit}>
            <FlowChecklist graph={flow.graph} done={flow.progress} selected={stepId} canTick={!p.blocked} onSelect={setStepId} onToggle={toggle} />
            {step && <StepDetail graph={flow.graph} step={step} done={flow.progress.includes(step.id)} canTick={!p.blocked} onToggle={toggle} onSelect={setStepId}>{stepActions(step)}</StepDetail>}
          </div>
          {(flow.published || mine) && <CommentThread kind="flow" id={flow.id} canPost={!p.blocked} canModerate={mine} viewerHandle={p.viewerHandle} onError={p.onError} />}
        </section>}
      </div>)}
    {reading && <TextReader documentId={reading.id} title={reading.title} page={reading.page} excerpt={reading.excerpt} onClose={() => setReading(null)} />}
  </div>;
}
