'use client';

// The public library: every work on every open shelf, as one catalogue. Readers look here before searching the web,
// read or copy what is openly licensed, and add a collection of their own with one button.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, BookOpen, Check, FolderPlus, Globe2, Library, LoaderCircle, Lock, Plus, Search, X } from 'lucide-react';
import { api } from '@/lib/api';
import { authorsLine } from '@/lib/commons';
import type { Document, Folder, LibraryWork, Shelf } from '@/lib/types';
import TextReader from './text-reader';
import { SpiderGlyph, WebCorner } from './spider-bits';
import s from './commons.module.css';
import ws from './workspace.module.css';

type Catalogue = { works: LibraryWork[]; total: number; shelves: Shelf[] };
const pagesOf = (doc: Document) => `${doc.page_count || '–'} ${doc.kind === 'PDF' ? 'pages' : 'sections'}`;

/** One work from the catalogue, with what a reader can do about it. Shared by the Library screen and the home search. */
export function WorkRow({ work, busy, onRead, onKeep, onOpenMine, onFind }: { work: LibraryWork; busy: boolean; onRead: () => void; onKeep: () => void; onOpenMine?: () => void; onFind: () => void }) {
  return <li className={s.work}>
    <div className={s.workText}>
      <strong>{work.title}</strong>
      <small>{[authorsLine(work), work.year, work.kind, pagesOf(work), work.license].filter(Boolean).join(' · ')}</small>
      <small className={s.workShelf}>On <a href={work.shelf.href}>{work.shelf.name}</a>{work.yours ? ' · your shelf' : work.author.display_name ? <> · shared by {work.author.handle ? <a href={`/u/${work.author.handle}`}>{work.author.display_name}</a> : work.author.display_name}</> : null}</small>
      {work.summary && <p>{work.summary}</p>}
    </div>
    <div className={s.workTools}>
      {work.yours || work.kept ? <>
        <span className={s.keptTag}><Check size={13} /> In your collections</span>
        {onOpenMine && <button type="button" className={s.ghost} onClick={onOpenMine}><BookOpen size={14} /> Open</button>}
      </> : work.readable ? <>
        <button type="button" className={s.ghost} onClick={onRead}><BookOpen size={14} /> Read</button>
        <button type="button" className={s.amber} disabled={busy} onClick={onKeep}>{busy ? <LoaderCircle size={14} className="spin" /> : <Plus size={14} />} Keep a copy</button>
      </> : <>
        <span className={s.muted} title="The owner's copy has no open licence, so only its catalogue card is shared."><Lock size={12} /> Card only</span>
        <button type="button" className={s.ghost} onClick={onFind}><Globe2 size={14} /> Find a copy</button>
      </>}
    </div>
  </li>;
}

/** Keeping a copy and reading in place, shared by both places a work row appears. */
export function useLibraryActions({ documents, onOpen, onRefresh, notify, onError }: { documents: Document[]; onOpen: (doc: Document) => void; onRefresh: () => void; notify: (message: string) => void; onError: (message: string) => void }) {
  const [keeping, setKeeping] = useState<string | null>(null), [kept, setKept] = useState<Record<string, Document>>({});
  const [reading, setReading] = useState<{ id: string; title: string } | null>(null);
  const keep = async (work: LibraryWork) => {
    setKeeping(work.id);
    try {
      const made = await api<{ document: Document; already: boolean }>(`/community/documents/${work.id}/keep`, { method: 'POST' });
      setKept(map => ({ ...map, [work.id]: made.document })); onRefresh();
      notify(made.already ? `“${work.title}” is already in your collections.` : `“${work.title}” is now in your collections, ready to search.`);
    } catch (e) { onError(e instanceof Error ? e.message : 'The copy could not be made.'); }
    finally { setKeeping(null); }
  };
  // A work is "mine" when I own it, already hold the same file, or just copied it.
  const mineOf = (work: LibraryWork) => kept[work.id] || documents.find(d => d.id === work.id) || (work.kept ? documents.find(d => d.title === work.title && d.page_count === work.page_count) : undefined);
  const row = (work: LibraryWork, onFind: (title: string) => void) => {
    const mine = mineOf(work);
    return <WorkRow key={work.id} work={{ ...work, kept: work.kept || !!kept[work.id] }} busy={keeping === work.id} onRead={() => setReading({ id: work.id, title: work.title })} onKeep={() => keep(work)} onOpenMine={mine ? () => onOpen(mine) : undefined} onFind={() => onFind(work.title)} />;
  };
  const reader = reading ? <TextReader documentId={reading.id} title={reading.title} onClose={() => setReading(null)} /> : null;
  return { row, reader };
}

export interface PublicLibraryProps {
  folders: Folder[]; documents: Document[]; blocked: boolean; gate: ReactNode;
  onPublishFolder: (folder: Folder, published: boolean, description?: string) => Promise<void> | void; onNewCollection: () => void; onCollections: () => void;
  onOpen: (doc: Document) => void; onFind: (title: string) => void; onRefresh: () => void; notify: (message: string) => void; onError: (message: string) => void;
}

export default function PublicLibrary(p: PublicLibraryProps) {
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null), [query, setQuery] = useState(''), [error, setError] = useState('');
  const [adding, setAdding] = useState(false), [notes, setNotes] = useState<Record<string, string>>({}), [saving, setSaving] = useState<string | null>(null);
  const latest = useRef(0);
  const actions = useLibraryActions(p);

  const load = useCallback(async (text: string) => {
    const turn = ++latest.current;
    try { const value = await api<Catalogue>(`/community/library?q=${encodeURIComponent(text.trim())}`); if (turn === latest.current) { setCatalogue(value); setError(''); } }
    catch (e) { if (turn === latest.current) { setCatalogue({ works: [], total: 0, shelves: [] }); setError(e instanceof Error ? e.message : 'The library could not be read.'); } }
  }, []);
  // The catalogue filters as you type; a short pause keeps it from asking on every keystroke.
  useEffect(() => { const timer = setTimeout(() => load(query), query ? 220 : 0); return () => clearTimeout(timer); }, [query, load]);

  const mine = p.folders.filter(f => !f.parent_id);
  const open = mine.filter(f => f.published);
  const publish = async (folder: Folder, published: boolean) => {
    setSaving(folder.id);
    try { await p.onPublishFolder(folder, published, notes[folder.id] ?? folder.description ?? ''); await load(query); }
    finally { setSaving(null); }
  };

  const addPanel = <section className={s.addPanel} aria-labelledby="add-shelf-title">
    <div className={s.addHead}>
      <h2 id="add-shelf-title"><FolderPlus size={18} aria-hidden="true" /> Add one of your collections</h2>
      <button type="button" className={s.iconLink} aria-label="Close" onClick={() => setAdding(false)}><X size={16} /></button>
    </div>
    <ol className={s.howTo}>
      <li><b>1</b><span>Pick a collection below. Everything in it, sub-collections included, joins the library.</span></li>
      <li><b>2</b><span>Say in a line what it is for, so other readers know why to open it.</span></li>
      <li><b>3</b><span>Press <em>Add to the library</em>. You can take it back at any time.</span></li>
    </ol>
    <p className={s.addNote}>Everyone sees the catalogue cards: titles, authors and where each work came from. The text itself is readable and copyable only for openly licensed works (Creative Commons, public domain). For anything else, readers get a “find a copy” link and your file stays with you.</p>
    {mine.length === 0 ? <div className={s.addEmpty}><p>You have no collections yet. Make one, file some documents in it, then add it here.</p><button type="button" className={s.primary} onClick={p.onNewCollection}><FolderPlus size={15} /> New collection</button></div>
      : <ul className={s.shelfPick}>{mine.map(f => <li key={f.id} data-open={!!f.published}>
        <div className={s.shelfPickTop}>
          <strong>{f.published ? <Globe2 size={15} aria-label="In the library" /> : <Lock size={15} aria-label="Private" />}{f.name}</strong>
          <small>{f.count} {f.count === 1 ? 'document' : 'documents'}{f.published ? ' · in the library' : ''}</small>
        </div>
        <div className={s.shelfPickRow}>
          <label className="visually-hidden" htmlFor={`shelf-note-${f.id}`}>What {f.name} is for</label>
          <input id={`shelf-note-${f.id}`} className={s.input} value={notes[f.id] ?? f.description ?? ''} onChange={e => setNotes(n => ({ ...n, [f.id]: e.target.value }))} maxLength={600} placeholder="What is this collection for? (optional)" />
          {f.published
            ? <><a className={s.ghost} href={`/shelves/${f.id}`}>See it <ArrowRight size={13} /></a><button type="button" className={s.ghost} disabled={saving === f.id} onClick={() => publish(f, false)}>Take it back</button></>
            : <button type="button" className={s.primary} disabled={saving === f.id || f.count === 0} title={f.count === 0 ? 'File at least one document in it first' : undefined} onClick={() => publish(f, true)}>{saving === f.id ? <LoaderCircle size={14} className="spin" /> : <Plus size={14} />} Add to the library</button>}
        </div>
      </li>)}</ul>}
    <p className={s.addFoot}>To fill a collection: open <button type="button" className={s.textLink} onClick={p.onCollections}>Collections</button>, choose a document’s <b>⋯</b> menu and pick where it belongs.</p>
  </section>;

  const works = catalogue?.works || [];
  return <div className={s.screen} data-screen="library">
    <header className={s.screenHead}>
      <div className={s.rowBetween}>
        <h1>Library <small>shared by readers</small></h1>
        <button type="button" className={adding ? s.ghost : s.primary} disabled={p.blocked} aria-expanded={adding} onClick={() => setAdding(v => !v)}><FolderPlus size={15} /> {open.length ? `Your shelves here (${open.length})` : 'Add your collection'}</button>
      </div>
      <p className={s.lede}>Works other readers have already found and chosen to share. Look here before searching the web: an openly licensed work can be read at once, or copied into your collections already indexed.</p>
    </header>
    {p.gate || <>
      {adding && addPanel}
      <form className={s.librarySearch} role="search" onSubmit={e => { e.preventDefault(); load(query); }}>
        <Search size={18} aria-hidden="true" />
        <label className="visually-hidden" htmlFor="library-query">Search the library by title, author or subject</label>
        <input id="library-query" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search the library by title, author or subject…" maxLength={200} autoComplete="off" />
        {query && <button type="button" aria-label="Clear" onClick={() => setQuery('')}><X size={16} /></button>}
        <span>{catalogue ? `${catalogue.total} ${catalogue.total === 1 ? 'work' : 'works'}` : ''}</span>
      </form>
      {error && <p className={s.inlineError} role="alert">{error}</p>}
      {catalogue === null ? <div className={ws.skeleton} aria-label="Opening the library">{[0, 1, 2].map(n => <span key={n} />)}</div>
        : works.length ? <ul className={s.works} aria-label="Works in the library">{works.map(work => actions.row(work, p.onFind))}</ul>
        : <div className={ws.empty}><WebCorner corner="top-left" size={60} className={ws.emptyWeb} /><SpiderGlyph size={22} eyes={false} />
          <h3>{query ? 'Nothing in the library matches that.' : 'The library is empty so far.'}</h3>
          <p>{query ? 'Search the web for it instead. If you keep it in a collection and add that collection here, the next reader will not have to search.' : 'Be the first: add one of your collections and other readers can find what you found.'}</p>
          <div className={ws.emptyActions}>{query ? <button type="button" className={ws.primary} onClick={() => p.onFind(query)}><Globe2 size={15} /> Find “{query.length > 28 ? `${query.slice(0, 28)}…` : query}” online</button> : <button type="button" className={ws.primary} onClick={() => setAdding(true)}><FolderPlus size={15} /> Add your collection</button>}</div>
        </div>}
      {!query && (catalogue?.shelves.length || 0) > 0 && <section aria-labelledby="shelves-title">
        <div className={ws.sectionHead}><h2 id="shelves-title">Shelves <small>({catalogue!.shelves.length} open)</small></h2></div>
        <div className={s.cards}>{catalogue!.shelves.map(sh => <a key={sh.id} className={s.card} href={sh.href}>
          <span className={s.cardKind}><Library size={12} aria-hidden="true" /> Shelf</span>
          <strong>{sh.name}</strong>
          {sh.description && <p>{sh.description}</p>}
          <small>{sh.count} {sh.count === 1 ? 'work' : 'works'} · by {sh.author.display_name}</small>
        </a>)}</div>
      </section>}
    </>}
    {actions.reader}
  </div>;
}
