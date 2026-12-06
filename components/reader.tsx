'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AArrowDown, AArrowUp, ArrowUp, Bookmark, BookmarkCheck, ChevronLeft, ChevronRight, Download, ExternalLink, Highlighter, ImagePlus, LoaderCircle,
  Maximize2, MessageSquare, Minimize2, MoveHorizontal, PanelRightClose, PanelRightOpen, Quote, Search, Sparkles, StickyNote, ZoomIn, ZoomOut,
} from 'lucide-react';
import { api, authHeaders, downloadDocument } from '@/lib/api';
import { locate, MARK_COLORS, notebook, occurrences, segments } from '@/lib/reader-text';
import type { Annotation, Document, MarkColor, SearchResult } from '@/lib/types';
import Dialog from './dialog';
import ReaderNotes, { Lightbox, Picture } from './reader-notes';

export interface ReaderAsk { answer: string; citations: SearchResult[]; mode: string }

type PdfJs = typeof import('pdfjs-dist');
type PdfPage = import('pdfjs-dist').PDFPageProxy;
type Viewport = ReturnType<PdfPage['getViewport']>;
type TextContent = Awaited<ReturnType<PdfPage['getTextContent']>>;
type Box = [number, number, number, number];
type Overlay = { key: string; box: Box; kind: 'mark' | 'matched' | 'found'; color?: MarkColor; id?: string };
type Selected = { x: number; y: number; below: boolean; quote: string; start: number | null; end: number | null; rects: Box[] };
type Theme = 'auto' | 'paper' | 'sepia' | 'night';
interface Prefs { zoom: number; fit: boolean; fontSize: number; theme: Theme; wide: boolean; side: boolean }

const ZOOMS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const CSS_UNITS = 96 / 72;
const DEFAULT_PREFS: Prefs = { zoom: 1, fit: true, fontSize: 18, theme: 'auto', wide: false, side: true };
const THEMES: { id: Theme; label: string }[] = [{ id: 'auto', label: 'Room' }, { id: 'paper', label: 'Paper' }, { id: 'sepia', label: 'Sepia' }, { id: 'night', label: 'Night' }];
const store = {
  get<T>(key: string, fallback: T): T { try { const v = localStorage.getItem(key); return v ? { ...fallback, ...JSON.parse(v) } as T : fallback; } catch { return fallback; } },
  set(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Preferences are a convenience. */ } },
};
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/­/g, '').replace(/\s+/g, ' ').trim();

/** Rectangles (fractions of the page) for text runs that belong to a quote: used when a mark was made in the readable text. */
function quoteBoxes(pdfjs: PdfJs, viewport: Viewport, content: TextContent, quote: string): Box[] {
  const wanted = normalize(quote), boxes: Box[] = [];
  if (wanted.length < 4) return boxes;
  for (const item of content.items) {
    if (!('str' in item) || item.str.trim().length < 4) continue;
    const line = normalize(item.str);
    if (!wanted.includes(line) && !line.includes(wanted.slice(0, 45))) continue;
    const t = pdfjs.Util.transform(viewport.transform, item.transform);
    const height = Math.hypot(t[2], t[3]);
    boxes.push([t[4] / viewport.width, (t[5] - height) / viewport.height, (item.width * viewport.scale) / viewport.width, (height * 1.2) / viewport.height]);
  }
  return boxes;
}

export default function Reader({ document: initial, match, onClose, ask, onOpenOther }: {
  document: Document; match?: SearchResult; onClose: () => void;
  /** The register: ask the library while reading. Citations that point at this document turn its pages; others open theirs. */
  ask?: (query: string) => Promise<ReaderAsk>; onOpenOther?: (source: SearchResult) => void;
}) {
  const pageKey = `fk-reader-page:${initial.id}`;
  const [doc, setDoc] = useState(initial), [error, setError] = useState(initial.error || ''), [rendering, setRendering] = useState(true);
  // Opening without a passage to show picks up at the page this reader last had open.
  const [startPage] = useState(() => match?.page_number || Number(store.get(pageKey, { page: 1 }).page) || 1);
  const [page, setPage] = useState(startPage);
  const [resumed, setResumed] = useState(match || startPage <= 1 ? 0 : startPage);
  const [pageDraft, setPageDraft] = useState(String(page));
  const [textOnly, setTextOnly] = useState(initial.kind !== 'PDF');
  const [activeMatch, setActiveMatch] = useState<SearchResult | undefined>(match);
  const [question, setQuestion] = useState(''), [asking, setAsking] = useState(false), [reply, setReply] = useState<ReaderAsk | null>(null), [askError, setAskError] = useState('');
  // Text size, page colour and the margin are remembered; zoom is not, so every document opens fitted to this screen.
  const [prefs, setPrefsState] = useState<Prefs>(() => ({ ...store.get('fk-reader-prefs', DEFAULT_PREFS), zoom: 1, fit: true }));
  const setPrefs = (change: Partial<Prefs>) => setPrefsState(old => { const next = { ...old, ...change }; const { zoom: _z, fit: _f, ...kept } = next; store.set('fk-reader-prefs', kept); return next; }); // eslint-disable-line @typescript-eslint/no-unused-vars
  const [full, setFull] = useState(false);
  const [side, setSide] = useState<'notes' | 'find' | 'ask'>('notes');
  const [annotations, setAnnotations] = useState<Annotation[]>([]), [notesLoading, setNotesLoading] = useState(true), [generation, setGeneration] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null), [drawFor, setDrawFor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [findQuery, setFindQuery] = useState(''), [findTerm, setFindTerm] = useState('');
  const [lightbox, setLightbox] = useState('');
  const [boxWidth, setBoxWidth] = useState(0), [baseWidth, setBaseWidth] = useState(0);
  const [overlays, setOverlays] = useState<Overlay[]>([]), [layerVersion, setLayerVersion] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null), contentRef = useRef<HTMLDivElement>(null), pageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null), textLayerRef = useRef<HTMLDivElement>(null), articleRef = useRef<HTMLElement>(null);
  const textMatchRef = useRef<HTMLElement>(null), findHitRef = useRef<HTMLElement>(null);
  const pdfjsRef = useRef<PdfJs | null>(null);
  const pdfRef = useRef<import('pdfjs-dist').PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<import('pdfjs-dist').PDFDocumentLoadingTask | null>(null);
  const renderedRef = useRef<{ viewport: Viewport; content: TextContent } | null>(null);
  const [pdfReady, setPdfReady] = useState(false);

  useEffect(() => {
    if (['ready', 'failed', 'cancelled'].includes(doc.status)) return;
    let disposed = false;
    let attempts = 0;
    const timer = setInterval(async () => {
      if (++attempts > 120) { clearInterval(timer); return; }
      try {
        const value = await api<Document>(`/documents/${initial.id}`);
        if (disposed) return;
        setDoc(value);
        if (value.error) setError(value.error);
      } catch { /* The user can continue reading the original while the service reconnects. */ }
    }, 2500);
    return () => { disposed = true; clearInterval(timer); };
  }, [initial.id, doc.status]);
  useEffect(() => {
    let cancelled = false;
    api<Document>(`/documents/${initial.id}`).then(value => { if (!cancelled) { setDoc(value); if (value.error) setError(value.error); } }).catch(e => setError(e.message));
    api<{ annotations: Annotation[]; image_generation: boolean }>(`/documents/${initial.id}/annotations`)
      .then(value => { if (!cancelled) { setAnnotations(value.annotations); setGeneration(value.image_generation); } })
      .catch(() => { /* Reading works without notes; the margin says so when it stays empty. */ })
      .finally(() => { if (!cancelled) setNotesLoading(false); });
    async function load() {
      if (initial.kind !== 'PDF') { setTextOnly(true); setRendering(false); return; }
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        pdfjsRef.current = pdfjs;
        const response = await fetch(`/api/documents/${initial.id}/file`, { headers: await authHeaders() });
        if (!response.ok) throw new Error('Could not load the original file.');
        const type = response.headers.get('content-type') || '';
        if (!type.includes('pdf')) { if (!cancelled) { setTextOnly(true); setRendering(false); } return; }
        const loadingTask = pdfjs.getDocument({ data: await response.arrayBuffer() }); loadingTaskRef.current = loadingTask;
        const pdf = await loadingTask.promise;
        if (cancelled) { loadingTask.destroy(); return; }
        pdfRef.current = pdf;
        setBaseWidth((await pdf.getPage(1)).getViewport({ scale: CSS_UNITS }).width);
        setPdfReady(true);
      } catch (e) { if (!cancelled) { setError(e instanceof Error ? e.message : 'Preview unavailable.'); setRendering(false); setTextOnly(true); } }
    }
    load();
    return () => { cancelled = true; loadingTaskRef.current?.destroy(); pdfRef.current = null; };
  }, [initial.id]);

  // Fit-to-width follows the reading area as the window, the margin or full screen change its size.
  useEffect(() => {
    const box = contentRef.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => setBoxWidth(Math.round(entry.contentRect.width / 8) * 8));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const fitZoom = baseWidth && boxWidth ? Math.max(0.3, Math.min(4, (boxWidth - 4) / baseWidth)) : 1;
  const zoom = prefs.fit ? fitZoom : prefs.zoom;
  const scale = zoom * CSS_UNITS;

  useEffect(() => {
    if (!pdfReady || textOnly || !canvasRef.current || !pdfRef.current) return;
    let cancelled = false;
    let task: { cancel: () => void } | undefined;
    let layer: { cancel: () => void } | undefined;
    setRendering(true);
    (async () => {
      const pdfjs = pdfjsRef.current!;
      const pdfPage = await pdfRef.current!.getPage(page);
      if (cancelled || !canvasRef.current) return;
      const canvas = canvasRef.current, ratio = Math.min(window.devicePixelRatio || 1, 3);
      const viewport = pdfPage.getViewport({ scale });
      canvas.width = Math.floor(viewport.width * ratio); canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${Math.floor(viewport.width)}px`; canvas.style.height = `${Math.floor(viewport.height)}px`;
      const render = pdfPage.render({ canvas, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined }); task = render;
      await render.promise;
      if (cancelled) return;
      const content = await pdfPage.getTextContent();
      const container = textLayerRef.current;
      if (cancelled || !container) return;
      pageRef.current?.style.setProperty('--total-scale-factor', String(scale));
      container.replaceChildren();
      const textLayer = new pdfjs.TextLayer({ textContentSource: content, container, viewport }); layer = textLayer;
      await textLayer.render();
      if (cancelled) return;
      renderedRef.current = { viewport, content };
      setLayerVersion(v => v + 1);
      setRendering(false);
    })().catch(e => { if (!cancelled && e?.name !== 'RenderingCancelledException' && e?.name !== 'AbortException') { setError('The PDF preview could not be rendered. Extracted text is still available.'); setTextOnly(true); setRendering(false); } });
    return () => { cancelled = true; task?.cancel(); layer?.cancel(); };
  }, [pdfReady, page, textOnly, scale]);

  const sourceUrl = (() => { try { const url = new URL(doc.source_url || ''); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; } })();
  const pages = useMemo(() => doc.pages || [], [doc.pages]);
  const currentText = pages.find(value => value.page_number === page)?.text || '';
  const pageCount = pdfRef.current?.numPages || doc.page_count || pages.length || 1;
  const unit = doc.kind === 'PDF' ? 'page' : 'section';
  const pageMatch = activeMatch && activeMatch.page_number === page ? activeMatch : undefined;
  const sourceOffset = pageMatch?.start_char === undefined ? -1 : Array.from(currentText).slice(0, pageMatch.start_char).join('').length;
  const matchRange = pageMatch ? locate(currentText, pageMatch.excerpt, sourceOffset >= 0 ? sourceOffset : null) : null;
  const pageMarks = useMemo(() => annotations.filter(a => a.page_number === page && a.kind !== 'bookmark'), [annotations, page]);
  const bookmark = annotations.find(a => a.page_number === page && a.kind === 'bookmark');
  const pinned = pageMarks.filter(a => a.image);

  // Where each mark sits in the readable text: offsets when they still fit the words, otherwise wherever the quote is found.
  const textMarks = useMemo(() => pageMarks.flatMap(annotation => {
    if (!annotation.quote) return [];
    const range = locate(currentText, annotation.quote, annotation.start_char);
    return range ? [{ annotation, range }] : [];
  }), [pageMarks, currentText]);
  const textFound = useMemo(() => textOnly && findTerm ? occurrences(currentText, findTerm) : [], [textOnly, findTerm, currentText]);
  const runs = useMemo(() => segments(currentText.length, textMarks, matchRange, textFound), [currentText, textMarks, matchRange?.[0], matchRange?.[1], textFound]); // eslint-disable-line react-hooks/exhaustive-deps

  // The page's highlights drawn over the PDF: saved rectangles, quote matches, the searched-for passage and find hits.
  useEffect(() => {
    const rendered = renderedRef.current, pdfjs = pdfjsRef.current, host = pageRef.current;
    if (textOnly || !rendered || !pdfjs || !host) { setOverlays([]); return; }
    const next: Overlay[] = [];
    for (const a of pageMarks) {
      const boxes = a.rects.length ? a.rects : a.quote ? quoteBoxes(pdfjs, rendered.viewport, rendered.content, a.quote) : [];
      boxes.forEach((box, i) => next.push({ key: `${a.id}-${i}`, box, kind: 'mark', color: a.color, id: a.id }));
    }
    if (pageMatch) quoteBoxes(pdfjs, rendered.viewport, rendered.content, pageMatch.excerpt).forEach((box, i) => next.push({ key: `match-${i}`, box, kind: 'matched' }));
    if (findTerm && textLayerRef.current) {
      const frame = host.getBoundingClientRect(), needle = findTerm.toLowerCase();
      textLayerRef.current.querySelectorAll('span').forEach((span, s) => {
        const node = span.firstChild;
        if (!node || node.nodeType !== Node.TEXT_NODE) return;
        const text = (node.textContent || '').toLowerCase();
        for (let at = text.indexOf(needle), n = 0; at >= 0 && n < 50; at = text.indexOf(needle, at + needle.length), n++) {
          const range = window.document.createRange(); range.setStart(node, at); range.setEnd(node, at + needle.length);
          Array.from(range.getClientRects()).forEach((r, i) => next.push({ key: `find-${s}-${at}-${i}`, kind: 'found', box: [(r.left - frame.left) / frame.width, (r.top - frame.top) / frame.height, r.width / frame.width, r.height / frame.height] }));
        }
      });
    }
    setOverlays(next);
  }, [layerVersion, pageMarks, pageMatch, findTerm, textOnly]);

  useEffect(() => {
    if (textOnly && matchRange) textMatchRef.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [textOnly, page, currentText, matchRange?.[0]]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (findTerm) (textOnly ? findHitRef.current : pageRef.current?.querySelector('.pdf-highlight.found'))?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [findTerm, page, textOnly, overlays.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPageDraft(String(page)); setSelected(null); store.set(pageKey, { page }); }, [page, pageKey]);
  useEffect(() => { if (page > pageCount && pageCount > 1) setPage(pageCount); }, [page, pageCount]);
  const turn = useCallback((to: number) => { setPage(Math.max(1, Math.min(pageCount, to))); setResumed(0); contentRef.current?.scrollTo({ top: 0 }); }, [pageCount]);

  // Full screen: the reader's own dialog takes the screen (the browser's full screen where allowed, the window otherwise).
  const toggleFull = useCallback(async () => {
    const dialog = rootRef.current?.closest('dialog');
    if (!full) {
      setFull(true);
      try { if (dialog?.requestFullscreen && !window.document.fullscreenElement) await dialog.requestFullscreen(); } catch { /* The window-sized view still applies. */ }
    } else {
      setFull(false);
      if (window.document.fullscreenElement) await window.document.exitFullscreen().catch(() => undefined);
    }
  }, [full]);
  useEffect(() => {
    if (!full) return;
    // Escape leaves full screen first; only a second Escape closes the reader.
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !lightbox) { event.preventDefault(); event.stopPropagation(); setFull(false); } };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [full, lightbox]);
  useEffect(() => {
    const change = () => { if (!window.document.fullscreenElement) setFull(false); };
    window.document.addEventListener('fullscreenchange', change);
    return () => { window.document.removeEventListener('fullscreenchange', change); if (window.document.fullscreenElement) window.document.exitFullscreen().catch(() => undefined); };
  }, []);

  const zoomBy = useCallback((direction: 1 | -1) => {
    if (textOnly) { setPrefs({ fontSize: Math.max(13, Math.min(30, prefs.fontSize + direction)) }); return; }
    const next = direction > 0 ? ZOOMS.find(z => z > zoom * 1.04) : [...ZOOMS].reverse().find(z => z < zoom * 0.96);
    setPrefs({ zoom: next ?? zoom, fit: false });
  }, [textOnly, zoom, prefs.fontSize]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const box = contentRef.current;
    if (!box) return;
    const wheel = (event: WheelEvent) => { if (!event.ctrlKey && !event.metaKey) return; event.preventDefault(); zoomBy(event.deltaY < 0 ? 1 : -1); };
    box.addEventListener('wheel', wheel, { passive: false });
    return () => box.removeEventListener('wheel', wheel);
  }, [zoomBy]);

  const addMark = async (body: Partial<Annotation> & { page_number: number }, then?: 'draw') => {
    try {
      const created = await api<Annotation>(`/documents/${doc.id}/annotations`, { method: 'POST', body: JSON.stringify(body) });
      setAnnotations(list => [...list, created]);
      if (created.kind !== 'bookmark') { setFocusId(created.id); setSide('notes'); setPrefs({ side: true }); }
      if (then === 'draw') setDrawFor(created.id);
      return created;
    } catch (e) { setError(e instanceof Error ? e.message : 'That mark could not be saved.'); }
  };
  const markSelection = async (kind: 'highlight' | 'note', color: MarkColor, then?: 'draw') => {
    if (!selected) return;
    const { quote, start, end, rects } = selected;
    setSelected(null); window.getSelection()?.removeAllRanges();
    await addMark({ page_number: page, kind, color, quote, start_char: start, end_char: end, rects }, then);
  };
  const removeMark = async (annotation: Annotation) => {
    if ((annotation.note || annotation.image) && !window.confirm('Delete this mark with its note and picture?')) return;
    try { await api(`/annotations/${annotation.id}`, { method: 'DELETE' }); setAnnotations(list => list.filter(a => a.id !== annotation.id)); }
    catch (e) { setError(e instanceof Error ? e.message : 'That mark could not be deleted.'); }
  };
  const toggleBookmark = async () => {
    if (bookmark) await removeMark(bookmark);
    else await addMark({ page_number: page, kind: 'bookmark' });
  };
  const exportNotes = () => {
    const blob = new Blob([notebook(doc.title, unit, annotations)], { type: 'text/markdown' });
    const link = Object.assign(window.document.createElement('a'), { href: URL.createObjectURL(blob), download: `${doc.title.replace(/[^\w\- ]+/g, '').trim().slice(0, 80) || 'notes'} - notes.md` });
    link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  const goTo = (annotation: Annotation) => {
    if (annotation.page_number !== page) turn(annotation.page_number);
    setFocusId(annotation.id);
  };

  // A selection inside the page offers the marker: colours, a note, a picture, or a question to the register.
  const captureSelection = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) { setSelected(null); return; }
    const range = selection.getRangeAt(0), host = textOnly ? articleRef.current : pageRef.current;
    if (!host || !host.contains(range.commonAncestorContainer)) { setSelected(null); return; }
    // pdf.js ends each line with <br>, which only the selection's text (not the range's) turns into a break.
    const raw = range.toString(), quote = (textOnly ? raw : selection.toString().replace(/-\n/g, '-').replace(/\s*\n\s*/g, ' ')).trim().slice(0, 5000);
    if (quote.length < 2) { setSelected(null); return; }
    let start: number | null = null, end: number | null = null, rects: Box[] = [];
    if (textOnly) {
      const before = window.document.createRange(); before.selectNodeContents(host); before.setEnd(range.startContainer, range.startOffset);
      start = before.toString().length + (raw.length - raw.trimStart().length); end = start + raw.trim().length;
      if (currentText.slice(start, end) !== raw.trim()) { const found = locate(currentText, quote); [start, end] = found || [null, null]; }
    } else {
      const frame = host.getBoundingClientRect();
      rects = Array.from(range.getClientRects()).filter(r => r.width > 1 && r.height > 1 && r.height < frame.height * 0.08 && r.width < frame.width * 0.98)
        .map(r => [(r.left - frame.left) / frame.width, (r.top - frame.top) / frame.height, r.width / frame.width, r.height / frame.height] as Box)
        .filter((box, i, all) => all.findIndex(o => Math.abs(o[0] - box[0]) < 0.002 && Math.abs(o[1] - box[1]) < 0.002) === i).slice(0, 400);
      const found = locate(currentText, quote); if (found) [start, end] = found;
    }
    const bounds = range.getBoundingClientRect();
    const below = bounds.top < 120;
    setSelected({ x: Math.max(150, Math.min(window.innerWidth - 150, bounds.left + bounds.width / 2)), y: below ? bounds.bottom + 10 : bounds.top - 10, below, quote, start, end, rects });
  }, [textOnly, currentText]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const change = () => { clearTimeout(timer); timer = setTimeout(captureSelection, 350); };
    window.document.addEventListener('selectionchange', change);
    return () => { clearTimeout(timer); window.document.removeEventListener('selectionchange', change); };
  }, [captureSelection]);
  const clickPage = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!window.getSelection()?.isCollapsed) return;
    const frame = event.currentTarget.getBoundingClientRect(), x = (event.clientX - frame.left) / frame.width, y = (event.clientY - frame.top) / frame.height;
    const hit = [...overlays].reverse().find(o => o.id && x >= o.box[0] && x <= o.box[0] + o.box[2] && y >= o.box[1] && y <= o.box[1] + o.box[3]);
    if (hit?.id) { setFocusId(hit.id); setSide('notes'); setPrefs({ side: true }); }
  };

  const runAsk = async (query: string) => {
    if (!ask || !query.trim() || asking) return;
    setAsking(true); setAskError(''); setSide('ask'); setPrefs({ side: true });
    try { setReply(await ask(query.trim())); } catch (e) { setAskError(e instanceof Error ? e.message : 'The register could not answer.'); } finally { setAsking(false); }
  };
  const submitAsk = (event: React.FormEvent) => { event.preventDefault(); runAsk(question); };
  const askAbout = () => {
    if (!selected) return;
    const query = `Explain this passage from “${doc.title}”: “${selected.quote.slice(0, 600)}”`;
    setQuestion(query); setSelected(null); window.getSelection()?.removeAllRanges(); runAsk(query);
  };
  const followCitation = (source: SearchResult) => {
    if (source.document.id === doc.id) { setActiveMatch(source); turn(source.page_number); }
    else onOpenOther?.(source);
  };

  const findResults = useMemo(() => {
    if (findTerm.trim().length < 2) return [];
    return pages.flatMap(p => {
      const hits = occurrences(p.text, findTerm, 200);
      if (!hits.length) return [];
      const [a, b] = hits[0], from = Math.max(0, a - 60);
      return [{ page: p.page_number, count: hits.length, before: (from ? '…' : '') + p.text.slice(from, a), hit: p.text.slice(a, b), after: p.text.slice(b, b + 80) + '…' }];
    }).slice(0, 200);
  }, [pages, findTerm]);
  const findTotal = findResults.reduce((n, r) => n + r.count, 0);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (lightbox || event.altKey || (target && (target.closest('input, textarea, select, [contenteditable="true"]')))) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && pages.length) { event.preventDefault(); setSide('find'); setPrefs({ side: true }); setTimeout(() => rootRef.current?.querySelector<HTMLInputElement>('.find-form input')?.focus()); return; }
      if (event.ctrlKey || event.metaKey) return;
      const actions: Record<string, () => void> = {
        ArrowLeft: () => turn(page - 1), PageUp: () => turn(page - 1), ArrowRight: () => turn(page + 1), PageDown: () => turn(page + 1),
        '+': () => zoomBy(1), '=': () => zoomBy(1), '-': () => zoomBy(-1), '0': () => setPrefs({ fit: true }), f: toggleFull, b: toggleBookmark,
      };
      const action = actions[event.key];
      if (action) { event.preventDefault(); action(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const sideOpen = prefs.side;
  const theme = prefs.theme;
  return <Dialog title="A closer look" wide onClose={onClose}>
    <div ref={rootRef} className={`reader-shell${full ? ' is-full' : ''}`}>
      <div className="reader-meta"><div><h3>{doc.title}</h3><p>{doc.authors?.join(', ') || 'Your library'}{doc.year ? ` · ${doc.year}` : ''} · {doc.kind || 'Document'} · {doc.license || 'Private library'}</p></div><button className="button secondary" onClick={() => downloadDocument(doc.id, doc.title).catch(e => setError(e.message))}><Download size={15} /> Download</button></div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="reader-toolbar">
        <div className="view-toggle"><button className={!textOnly ? 'active' : ''} onClick={() => setTextOnly(false)} disabled={!pdfReady}>Original</button><button className={textOnly ? 'active' : ''} onClick={() => setTextOnly(true)}>Readable text</button></div>
        <div className="page-controls">
          <button className="icon-button" disabled={page <= 1} aria-label={`Previous ${unit}`} title={`Previous ${unit} (←)`} onClick={() => turn(page - 1)}><ChevronLeft size={17} /></button>
          <span>{unit} <input className="page-input" inputMode="numeric" aria-label={`Go to ${unit}`} value={pageDraft} onChange={e => setPageDraft(e.target.value.replace(/\D/g, ''))} onBlur={() => turn(Number(pageDraft) || page)} onKeyDown={e => { if (e.key === 'Enter') turn(Number(pageDraft) || page); }} style={{ width: `${Math.max(2, String(pageCount).length) + 1.5}ch` }} /> of {pageCount}</span>
          <button className="icon-button" disabled={page >= pageCount} aria-label={`Next ${unit}`} title={`Next ${unit} (→)`} onClick={() => turn(page + 1)}><ChevronRight size={17} /></button>
        </div>
        <div className="reader-tools" role="toolbar" aria-label="Reading tools">
          {textOnly ? <>
            <button className="icon-button" onClick={() => zoomBy(-1)} disabled={prefs.fontSize <= 13} aria-label="Smaller text" title="Smaller text (−)"><AArrowDown size={17} /></button>
            <span className="zoom-level" aria-live="polite">{prefs.fontSize}px</span>
            <button className="icon-button" onClick={() => zoomBy(1)} disabled={prefs.fontSize >= 30} aria-label="Larger text" title="Larger text (+)"><AArrowUp size={17} /></button>
            <button className={`icon-button${prefs.wide ? ' on' : ''}`} onClick={() => setPrefs({ wide: !prefs.wide })} aria-pressed={prefs.wide} aria-label="Wide lines" title="Wide lines"><MoveHorizontal size={16} /></button>
          </> : <>
            <button className="icon-button" onClick={() => zoomBy(-1)} disabled={zoom <= ZOOMS[0]} aria-label="Zoom out" title="Zoom out (−)"><ZoomOut size={17} /></button>
            <button className="zoom-level" onClick={() => setPrefs({ fit: !prefs.fit, zoom: 1 })} title={prefs.fit ? 'Fitted to width: click for actual size' : 'Fit to width (0)'}>{prefs.fit ? 'Fit' : `${Math.round(zoom * 100)}%`}</button>
            <button className="icon-button" onClick={() => zoomBy(1)} disabled={zoom >= ZOOMS.at(-1)!} aria-label="Zoom in" title="Zoom in (+)"><ZoomIn size={17} /></button>
          </>}
          <select className="theme-select" value={theme} onChange={e => setPrefs({ theme: e.target.value as Theme })} aria-label="Page colour" title="Page colour">{THEMES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
          <button className={`icon-button${bookmark ? ' on' : ''}`} onClick={toggleBookmark} aria-pressed={!!bookmark} aria-label={bookmark ? `Remove bookmark from this ${unit}` : `Bookmark this ${unit}`} title={`Bookmark (B)`}>{bookmark ? <BookmarkCheck size={17} /> : <Bookmark size={17} />}</button>
          <button className="icon-button" onClick={toggleFull} aria-label={full ? 'Leave full screen' : 'Read full screen'} title={full ? 'Leave full screen (F)' : 'Full screen (F)'}>{full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>
          <button className="icon-button" onClick={() => setPrefs({ side: !sideOpen })} aria-pressed={sideOpen} aria-label={sideOpen ? 'Hide the margin' : 'Show notes and tools'} title={sideOpen ? 'Hide the margin' : 'Notes, find and ask'}>{sideOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}</button>
        </div>
      </div>
      {resumed > 0 && page === resumed && !activeMatch && <p className="reader-resumed">Picked up where you left off, {unit} {resumed}. <button className="text-button" onClick={() => turn(1)}>Start from {unit} 1</button></p>}
      {doc.kind !== 'PDF' && pages.length > 1 && <label className="section-jump">Jump to section<select aria-label="Jump to section" value={page} onChange={e => turn(Number(e.target.value))}>{pages.map(section => <option key={section.page_number} value={section.page_number}>{section.page_number}. {section.text.split('\n')[0].slice(0, 85)}</option>)}</select></label>}
      {activeMatch && <div className="matched-passage"><Quote size={18} /><div><strong>The passage you were looking for · {activeMatch.location_label || `${unit} ${activeMatch.page_number}`}</strong><p>{activeMatch.excerpt}</p>{page !== activeMatch.page_number && <button className="text-button" onClick={() => turn(activeMatch.page_number)}>Go to matching {unit}</button>}</div></div>}
      <div className={`reader-split${sideOpen ? ' with-side' : ''}`}>
        <div className="reader-content" ref={contentRef} data-theme={theme} onScroll={() => selected && setSelected(null)} onMouseUp={() => setTimeout(captureSelection, 10)}>
          {textOnly ? <article ref={articleRef} className={`readable-text${prefs.wide ? ' wide' : ''}`} style={{ fontSize: prefs.fontSize }}>{currentText ? <p>{runs.map(run => {
            const words = currentText.slice(run.start, run.end);
            if (!run.mark && !run.matched && !run.found) return <span key={run.start}>{words}</span>;
            const firstMatch = run.matched && matchRange?.[0] === run.start, firstFind = run.found && textFound[0]?.[0] === run.start;
            return <mark key={run.start} ref={firstMatch ? textMatchRef : firstFind ? findHitRef : undefined} data-color={run.mark?.color} data-note={run.mark && (run.mark.note || run.mark.image) ? 'true' : undefined}
              className={[run.mark && 'user-mark', run.matched && 'matched-text', run.found && 'find-hit', run.mark?.id === focusId && 'focused'].filter(Boolean).join(' ')}
              onClick={run.mark ? () => { setFocusId(run.mark!.id); setSide('notes'); setPrefs({ side: true }); } : undefined}>{words}</mark>;
          })}</p> : <p>{doc.status === 'failed' ? 'This document could not be indexed. You can still download the original.' : 'Extracted text is being prepared.'}</p>}</article>
            : <div className="pdf-container">{rendering && <div className="pdf-loading"><LoaderCircle className="spin" size={24} /><span>Opening your document…</span></div>}
              <div className="pdf-page" ref={pageRef} onClick={clickPage} style={{ ['--scale-round-x' as string]: '1px', ['--scale-round-y' as string]: '1px' }}>
                <canvas ref={canvasRef} />
                <div className="pdf-highlight-layer">{overlays.map(o => <span key={o.key} className={`pdf-highlight ${o.kind}${o.id && o.id === focusId ? ' focused' : ''}`} data-color={o.color} style={{ left: `${o.box[0] * 100}%`, top: `${o.box[1] * 100}%`, width: `${o.box[2] * 100}%`, height: `${o.box[3] * 100}%` }} />)}</div>
                <div className="textLayer" ref={textLayerRef} />
              </div></div>}
          {pinned.length > 0 && <div className="pinned-pictures" aria-label={`Pictures pinned to this ${unit}`}>{pinned.map(a => <figure key={a.id}><Picture annotation={a} onOpen={setLightbox} /><figcaption><button type="button" onClick={() => { setFocusId(a.id); setSide('notes'); setPrefs({ side: true }); }}>{a.quote ? `“${a.quote.slice(0, 90)}${a.quote.length > 90 ? '…' : ''}”` : a.note.slice(0, 90) || `Pinned to this ${unit}`}</button></figcaption></figure>)}</div>}
        </div>
        {sideOpen && <aside className="reader-side" aria-label="Notes, find and ask">
          <div className="side-tabs" role="tablist">
            <button role="tab" aria-selected={side === 'notes'} className={side === 'notes' ? 'active' : ''} onClick={() => setSide('notes')}><StickyNote size={14} /> Notes{annotations.length ? <small>{annotations.filter(a => a.kind !== 'bookmark').length}</small> : null}</button>
            {pages.length > 0 && <button role="tab" aria-selected={side === 'find'} className={side === 'find' ? 'active' : ''} onClick={() => setSide('find')}><Search size={14} /> Find</button>}
            {ask && <button role="tab" aria-selected={side === 'ask'} className={side === 'ask' ? 'active' : ''} onClick={() => setSide('ask')}><MessageSquare size={14} /> Ask</button>}
          </div>
          {side === 'notes' && <ReaderNotes annotations={annotations} page={page} unit={unit} title={doc.title} generation={generation} focusId={focusId} drawFor={drawFor} loading={notesLoading}
            onGo={goTo} onChange={value => setAnnotations(list => list.map(a => a.id === value.id ? value : a))} onDelete={removeMark}
            onAddNote={() => addMark({ page_number: page, kind: 'note' })} onExport={exportNotes} onError={setError} onEnlarge={setLightbox} />}
          {side === 'find' && <div className="find-panel">
            <form className="find-form" onSubmit={e => { e.preventDefault(); setFindTerm(findQuery.trim()); }}><input value={findQuery} onChange={e => setFindQuery(e.target.value)} placeholder={`Find in this ${doc.kind === 'PDF' ? 'document' : 'text'}…`} aria-label="Find words in this document" maxLength={200} /><button type="submit" aria-label="Find" disabled={findQuery.trim().length < 2}><Search size={16} /></button></form>
            {findTerm && <p className="register-note">{findTotal ? `${findTotal} ${findTotal === 1 ? 'place' : 'places'} on ${findResults.length} ${findResults.length === 1 ? unit : `${unit}s`}` : `“${findTerm}” is not in the extracted text.`}{findTerm && <> · <button className="text-button" onClick={() => { setFindTerm(''); setFindQuery(''); }}>Clear</button></>}</p>}
            <ol className="find-results">{findResults.map(r => <li key={r.page}><button className={r.page === page ? 'active' : ''} onClick={() => turn(r.page)}><b>{unit} {r.page}{r.count > 1 ? ` · ${r.count}` : ''}</b><span>{r.before}<mark>{r.hit}</mark>{r.after}</span></button></li>)}</ol>
          </div>}
          {side === 'ask' && ask && <div className="register" aria-label="The register: ask while you read">
            <h4>The register</h4>
            <form onSubmit={submitAsk}><input value={question} onChange={e => setQuestion(e.target.value)} placeholder="Ask about what you are reading…" aria-label="Ask your library while reading" maxLength={1000} /><button type="submit" disabled={asking || !question.trim()} aria-label={asking ? 'Asking' : 'Ask'}>{asking ? <LoaderCircle className="spin" size={16} /> : <ArrowUp size={17} />}</button></form>
            {askError && <p className="inline-error" role="alert">{askError}</p>}
            {reply && <div className="register-answer" aria-live="polite">{reply.answer.split('\n').filter(Boolean).map((line, i) => <p key={i}>{line.split(/(\[\d+\])/g).map((part, j) => { const citation = /^\[(\d+)\]$/.exec(part); const source = citation && reply.citations[Number(citation[1]) - 1]; return source ? <button key={j} className="inline-citation" aria-label={`Open source ${citation[1]}`} onClick={() => followCitation(source)}>{part}</button> : part; })}</p>)}
              {reply.citations.length > 0 ? <ol className="register-cites">{reply.citations.map((source, i) => <li key={`${source.document.id}-${source.page_number}-${i}`}><button onClick={() => followCitation(source)}><b>[{i + 1}]</b>{source.document.id === doc.id ? `${unit} ${source.page_number} of this document` : source.document.title}<small>{source.document.id === doc.id ? 'turns to the passage' : `opens that document · ${source.location_label || `${unit} ${source.page_number}`}`}</small></button></li>)}</ol> : <p className="register-note">Nothing in your library answers this.</p>}
              <p className="register-note">{reply.mode.includes('extract') ? 'Selected directly from your saved passages.' : 'Written locally from the sources above. Check the passages for context.'}</p>
            </div>}
          </div>}
        </aside>}
      </div>
      {sourceUrl && !full && <a className="source-link" href={sourceUrl} target="_blank" rel="noopener noreferrer">View original source <ExternalLink size={13} /></a>}
      {selected && <div className={`mark-popover${selected.below ? ' below' : ''}`} style={{ left: selected.x, top: selected.y }} role="toolbar" aria-label="Mark the selected words" onMouseDown={e => e.preventDefault()}>
        <span className="popover-swatches">{MARK_COLORS.map(c => <button key={c.id} type="button" data-color={c.id} aria-label={`Highlight ${c.label.toLowerCase()}`} title={`Highlight ${c.label.toLowerCase()}`} onClick={() => markSelection('highlight', c.id)} />)}</span>
        <button type="button" onClick={() => markSelection('note', 'amber')} title="Highlight and write a note"><Highlighter size={14} /> Note</button>
        <button type="button" onClick={() => markSelection('highlight', 'violet', 'draw')} title="Pin a picture to this passage">{generation ? <Sparkles size={14} /> : <ImagePlus size={14} />} Picture</button>
        {ask && <button type="button" onClick={askAbout} title="Ask the register about this passage"><MessageSquare size={14} /> Ask</button>}
      </div>}
      {lightbox && <Lightbox url={lightbox} onClose={() => setLightbox('')} />}
    </div>
  </Dialog>;
}
