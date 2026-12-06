'use client';

// The reader's margin: every highlight, note, bookmark and pinned picture in this document, each one editable in place.
import { useEffect, useRef, useState } from 'react';
import { Bookmark, FileDown, ImagePlus, LoaderCircle, Sparkles, StickyNote, Trash2, X } from 'lucide-react';
import { api, authHeaders } from '@/lib/api';
import { MARK_COLORS, PICTURE_PROMPT } from '@/lib/reader-text';
import type { Annotation, MarkColor } from '@/lib/types';

const pictures = new Map<string, string>();

/** A pinned picture as an object URL: the image endpoint needs the reader's token, so it cannot be a plain src. */
export function usePicture(annotation?: Annotation) {
  const key = annotation?.image ? `${annotation.id}:${annotation.image_at}` : '';
  const [url, setUrl] = useState(() => pictures.get(key) || '');
  useEffect(() => {
    if (!key || !annotation) { setUrl(''); return; }
    const known = pictures.get(key);
    if (known) { setUrl(known); return; }
    let live = true;
    (async () => {
      const response = await fetch(`/api/annotations/${annotation.id}/image`, { headers: await authHeaders(), cache: 'no-store' });
      if (!response.ok) return;
      const value = URL.createObjectURL(await response.blob());
      pictures.set(key, value);
      if (live) setUrl(value);
    })().catch(() => { /* A missing picture leaves its frame empty; the mark itself is still there. */ });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return url;
}

export function Picture({ annotation, onOpen, className }: { annotation: Annotation; onOpen?: (url: string) => void; className?: string }) {
  const url = usePicture(annotation);
  const label = annotation.image_source === 'ai' ? `Drawn for this passage: ${annotation.image_prompt}` : 'A picture pinned to this passage';
  if (!url) return <span className={`picture-frame loading ${className || ''}`} aria-label="Loading picture"><LoaderCircle className="spin" size={16} /></span>;
  return <button type="button" className={`picture-frame ${className || ''}`} onClick={() => onOpen?.(url)} aria-label={`Enlarge picture. ${label}`} title={label}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={url} alt={label} />
    {annotation.image_source === 'ai' && <span className="picture-badge"><Sparkles size={10} /> AI</span>}
  </button>;
}

function Card({ annotation, unit, title, focused, generation, startDrawing, onGo, onChange, onDelete, onError, onEnlarge }: {
  annotation: Annotation; unit: string; title: string; focused: boolean; generation: boolean; startDrawing: boolean;
  onGo: () => void; onChange: (value: Annotation) => void; onDelete: () => void; onError: (message: string) => void; onEnlarge: (url: string) => void;
}) {
  const [note, setNote] = useState(annotation.note), [saving, setSaving] = useState(false);
  const [drawing, setDrawing] = useState(startDrawing), [prompt, setPrompt] = useState(''), [busy, setBusy] = useState<'' | 'upload' | 'draw'>('');
  const ref = useRef<HTMLElement>(null), noteRef = useRef<HTMLTextAreaElement>(null), fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setNote(annotation.note); }, [annotation.note]);
  useEffect(() => { if (startDrawing) setDrawing(true); }, [startDrawing]);
  useEffect(() => {
    if (!focused) return;
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (annotation.kind === 'note' && !annotation.note) noteRef.current?.focus();
  }, [focused]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (drawing && !prompt) setPrompt(annotation.image_prompt || PICTURE_PROMPT(annotation.quote || `${unit} ${annotation.page_number}`, note, title)); }, [drawing]); // eslint-disable-line react-hooks/exhaustive-deps
  const patch = async (body: { note?: string; color?: MarkColor }) => {
    setSaving(true);
    try { onChange(await api<Annotation>(`/annotations/${annotation.id}`, { method: 'PATCH', body: JSON.stringify(body) })); }
    catch (e) { onError(e instanceof Error ? e.message : 'Your note could not be saved.'); } finally { setSaving(false); }
  };
  const saveNote = () => { if (note !== annotation.note) patch({ note }); };
  const upload = async (file?: File) => {
    if (!file) return;
    setBusy('upload');
    try { const form = new FormData(); form.append('file', file); onChange(await api<Annotation>(`/annotations/${annotation.id}/image`, { method: 'POST', body: form })); }
    catch (e) { onError(e instanceof Error ? e.message : 'The picture could not be added.'); } finally { setBusy(''); if (fileRef.current) fileRef.current.value = ''; }
  };
  const draw = async () => {
    if (!prompt.trim() || busy) return;
    setBusy('draw');
    try { onChange(await api<Annotation>(`/annotations/${annotation.id}/image/generate`, { method: 'POST', body: JSON.stringify({ prompt: prompt.trim() }) })); setDrawing(false); }
    catch (e) { onError(e instanceof Error ? e.message : 'The picture could not be drawn.'); } finally { setBusy(''); }
  };
  const removePicture = async () => {
    try { onChange(await api<Annotation>(`/annotations/${annotation.id}/image`, { method: 'DELETE' })); } catch (e) { onError(e instanceof Error ? e.message : 'The picture could not be removed.'); }
  };
  const kind = annotation.kind === 'note' ? (annotation.quote ? 'Note' : `Note on this ${unit}`) : 'Highlight';
  return <article ref={ref} className={`mark-card${focused ? ' focused' : ''}`} data-color={annotation.color}>
    <header>
      <button type="button" className="mark-go" onClick={onGo} title={`Turn to ${unit} ${annotation.page_number}`}>{unit} {annotation.page_number}</button>
      <span className="mark-kind">{annotation.kind === 'note' ? <StickyNote size={12} /> : <span className="mark-dot" />}{kind}</span>
      <span className="mark-colors" role="group" aria-label="Marker colour">{MARK_COLORS.map(c => <button key={c.id} type="button" data-color={c.id} aria-label={c.label} aria-pressed={annotation.color === c.id} onClick={() => annotation.color !== c.id && patch({ color: c.id })} />)}</span>
      <button type="button" className="icon-button mark-delete" aria-label="Delete this mark" title="Delete" onClick={onDelete}><Trash2 size={14} /></button>
    </header>
    {annotation.quote && <blockquote onClick={onGo}>{annotation.quote}</blockquote>}
    <textarea ref={noteRef} value={note} rows={note ? Math.min(8, note.split('\n').length + 1) : 2} maxLength={20000} placeholder={annotation.quote ? 'Add a note…' : `Write about this ${unit}…`} aria-label="Your note"
      onChange={e => setNote(e.target.value)} onBlur={saveNote} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveNote(); } }} />
    {saving && <span className="mark-saving">Saving…</span>}
    {annotation.image && <div className="mark-picture"><Picture annotation={annotation} onOpen={onEnlarge} />
      <div className="mark-picture-tools">{annotation.image_source === 'ai' && <small title={annotation.image_prompt}>Drawn from your prompt</small>}<button type="button" className="text-button" onClick={removePicture}>Remove picture</button></div></div>}
    {drawing ? <div className="mark-draw">
      <label>Describe the picture<textarea value={prompt} rows={4} maxLength={1500} onChange={e => setPrompt(e.target.value)} /></label>
      <div className="mark-draw-actions"><button type="button" className="text-button" onClick={() => setDrawing(false)} disabled={busy === 'draw'}>Cancel</button><button type="button" className="mark-primary" onClick={draw} disabled={busy === 'draw' || !prompt.trim()}>{busy === 'draw' ? <><LoaderCircle className="spin" size={14} /> Drawing…</> : <><Sparkles size={14} /> {annotation.image ? 'Draw again' : 'Draw'}</>}</button></div>
    </div> : <div className="mark-actions">
      <button type="button" onClick={() => fileRef.current?.click()} disabled={!!busy}>{busy === 'upload' ? <LoaderCircle className="spin" size={13} /> : <ImagePlus size={13} />} {annotation.image ? 'Replace picture' : 'Add picture'}</button>
      {generation && <button type="button" onClick={() => setDrawing(true)} disabled={!!busy}><Sparkles size={13} /> Draw with AI</button>}
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={e => upload(e.target.files?.[0])} />
    </div>}
  </article>;
}

export default function ReaderNotes({ annotations, page, unit, title, generation, focusId, drawFor, loading, onGo, onChange, onDelete, onAddNote, onExport, onError, onEnlarge }: {
  annotations: Annotation[]; page: number; unit: string; title: string; generation: boolean; focusId: string | null; drawFor: string | null; loading: boolean;
  onGo: (annotation: Annotation) => void; onChange: (value: Annotation) => void; onDelete: (annotation: Annotation) => void;
  onAddNote: () => void; onExport: () => void; onError: (message: string) => void; onEnlarge: (url: string) => void;
}) {
  const [scope, setScope] = useState<'page' | 'all'>('page');
  useEffect(() => { if (focusId && !annotations.some(a => a.id === focusId && a.page_number === page)) setScope('all'); }, [focusId]); // eslint-disable-line react-hooks/exhaustive-deps
  const marks = annotations.filter(a => a.kind !== 'bookmark');
  const bookmarks = annotations.filter(a => a.kind === 'bookmark');
  const shown = scope === 'page' ? marks.filter(a => a.page_number === page) : marks;
  return <div className="reader-notes">
    {bookmarks.length > 0 && <div className="bookmark-row" aria-label="Bookmarks"><Bookmark size={13} />{bookmarks.map(b => <button key={b.id} type="button" className={b.page_number === page ? 'active' : ''} onClick={() => onGo(b)}>{b.page_number}</button>)}</div>}
    <div className="notes-head">
      <div className="view-toggle" role="group" aria-label="Which marks to show"><button type="button" className={scope === 'page' ? 'active' : ''} onClick={() => setScope('page')}>This {unit} · {marks.filter(a => a.page_number === page).length}</button><button type="button" className={scope === 'all' ? 'active' : ''} onClick={() => setScope('all')}>All · {marks.length}</button></div>
      <button type="button" className="icon-button" onClick={onExport} disabled={!annotations.length} aria-label="Export your notes as Markdown" title="Export notes (.md)"><FileDown size={15} /></button>
    </div>
    <button type="button" className="add-note" onClick={onAddNote}><StickyNote size={14} /> Add a note to this {unit}</button>
    {loading ? <p className="register-note"><LoaderCircle className="spin" size={13} /> Opening your notes…</p>
      : shown.length ? <div className="mark-list">{shown.map(a => <Card key={a.id} annotation={a} unit={unit} title={title} focused={a.id === focusId} generation={generation} startDrawing={a.id === drawFor}
        onGo={() => onGo(a)} onChange={onChange} onDelete={() => onDelete(a)} onError={onError} onEnlarge={onEnlarge} />)}</div>
      : <p className="notes-empty">{scope === 'page' ? `Nothing marked on this ${unit} yet. Select words in the text to highlight them, write a note, or pin a picture.` : 'Nothing marked in this document yet.'}</p>}
  </div>;
}

export function Lightbox({ url, onClose }: { url: string; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  return <div className="picture-lightbox" role="dialog" aria-label="Picture" onClick={onClose}>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={url} alt="" onClick={e => e.stopPropagation()} />
    <button type="button" className="icon-button" aria-label="Close picture" onClick={onClose}><X size={20} /></button>
  </div>;
}
