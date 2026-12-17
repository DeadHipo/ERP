import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { z } from 'zod';
import type { pubV2SongSchema } from '@erp/shared/api-responses';
import { publishingV2Queries } from '../../../api/queries/publishing';
import { Money } from '../../../components/Money';
import { QueryView } from '../../../components/PageState';
import { DataGrid } from '../../../components/grid/DataGrid';
import { SelectField } from '../../../components/fields/SelectField';
import { TextField } from '../../../components/fields/TextField';
import { PreviewOverlay } from '../../../components/preview/EntityPanel';
import { fmt, ru } from '../../../i18n/ru';
import { useLabel } from '../../../lib/label';
import { compareDecimal } from '../../../lib/money';
import { useUrlParam } from '../../catalog/components/url';
import { songTermsText } from './IsrcTermsDialog';
import { SongPanel, sourceText } from './SongPanel';
import { sharedHint } from './shared-isrc';

const t = ru.reference.publishingV2;
type Song = z.output<typeof pubV2SongSchema>;

/**
 * The tab «Треки» (D-184, D-317): the songs with the source of their shares; a row opens the panel of the song
 * (`?open=<songId>`, as the panel of a track, D-263), where the source is chosen and set.
 */
export function TracksTab() {
  const { labelId } = useLabel();
  const query = useQuery(publishingV2Queries.songs(labelId));
  const [search, setSearch] = useState('');
  // D-313: a filter by the source of the shares, over the loaded rows
  const [kind, setKind] = useState('all');
  const [open, setOpen] = useUrlParam('open');
  const onOpen = useCallback((key: string | null) => setOpen(key ?? ''), [setOpen]);
  // D-279: a search over the loaded rows (title, songwriter, the pseudonyms of the source, ISRC); text only, no money
  const filter = (rows: Song[]) => {
    const q = search.trim().toLowerCase();
    const ofKind = kind === 'all' ? rows : rows.filter((r) => r.source.kind === kind);
    if (!q) return ofKind;
    return ofKind.filter((r) => [r.title, r.songwriter, r.ownerName ?? '', ...r.isrcs, ...r.source.rows.map((x) => x.pseudonym)].some((v) => v.toLowerCase().includes(q)));
  };
  const columns = useMemo<ColDef<Song>[]>(
    () => [
      {
        colId: 'title',
        headerName: t.cols.title,
        minWidth: 260,
        flex: 2,
        // D-386: the other songs of the songwriter on the same ISRC are part of the value, so the cell redraws with them
        valueGetter: (p) => (p.data ? [p.data.title, ...p.data.sharedIsrc.map((x) => `${x.isrc} ${x.title}`)].join(' · ') : ''),
        cellRenderer: (p: { data?: Song }) =>
          p.data ? (
            <span>
              {p.data.title}
              {p.data.sharedIsrc.length > 0 ? (
                <span
                  data-testid={`song-shared-isrc-${p.data.songId}`}
                  data-count={p.data.sharedIsrc.length}
                  title={sharedHint(p.data.sharedIsrc, (isrc, titles) => fmt(t.sharedIsrcHint, { isrc, titles }))}
                  className="ml-2 rounded-full bg-warning/15 px-2 text-xs text-warning"
                >
                  ⚠ {t.sharedIsrcMark}
                </span>
              ) : null}
            </span>
          ) : null,
      },
      {
        colId: 'songwriter',
        headerName: t.cols.name,
        minWidth: 200,
        flex: 1,
        valueGetter: (p) => p.data?.songwriter,
        cellRenderer: (p: { data?: Song }) =>
          p.data ? (
            <Link className="text-accent hover:underline" to={`/publishing-v2/${p.data.songwriterId}`}>
              {p.data.songwriter}
            </Link>
          ) : null,
      },
      {
        colId: 'source',
        headerName: t.source.col,
        minWidth: 360,
        flex: 3,
        // the text carries the kind and what it gives: the grid redraws a cell only when its value changes
        valueGetter: (p) => (p.data ? `${t.source.kind[p.data.source.kind]} · ${sourceText(p.data.source)}` : ''),
        cellRenderer: (p: { data?: Song }) =>
          p.data ? (
            <span data-testid={`song-source-${p.data.songId}`} data-kind={p.data.source.kind} data-registrar={p.data.source.registrar} data-isrc={p.data.source.isrc ?? ''}>
              <b>{t.source.kind[p.data.source.kind]}</b>
              <span className="ml-1 text-xs text-muted">· {sourceText(p.data.source)}</span>
            </span>
          ) : null,
      },
      {
        colId: 'payable',
        headerName: t.cols.payable,
        valueGetter: (p) => p.data?.payable,
        comparator: compareDecimal,
        cellRenderer: (p: { data?: Song }) => (p.data ? <Money value={p.data.payable} /> : null),
      },
      {
        colId: 'terms',
        headerName: t.cols.terms,
        minWidth: 140,
        valueGetter: (p) => (p.data ? songTermsText(p.data.terms) : ''),
        cellRenderer: (p: { data?: Song }) =>
          p.data ? (
            <span data-testid={`song-terms-${p.data.songId}`} data-state={p.data.terms.state} className={p.data.terms.state === 'conflict' ? 'text-danger' : undefined}>
              {songTermsText(p.data.terms)}
            </span>
          ) : null,
      },
    ],
    [],
  );
  const shown = filter(query.data ?? []);
  const at = shown.findIndex((r) => r.songId === open);
  const song = at >= 0 ? shown[at] : (query.data ?? []).find((r) => r.songId === open);
  const step = (by: -1 | 1) => {
    const next = shown[at + by];
    if (next) setOpen(next.songId);
  };
  return (
    <div data-testid="tracks-tab" className="flex flex-col gap-3">
      <p className="text-sm text-muted">{t.tracksHint}</p>
      <div className="flex max-w-2xl items-end gap-3">
        <TextField name="song-search" label={t.songSearch} type="search" value={search} onChange={setSearch} />
        <SelectField
          name="song-source"
          label={t.source.filter}
          value={kind}
          onChange={setKind}
          options={[{ id: 'all', label: t.source.all }, ...(['track', 'manual', 'buyout', 'label', 'owner', 'author', 'none'] as const).map((k) => ({ id: k, label: t.source.kind[k] }))]}
        />
      </div>
      <PreviewOverlay open={open !== '' && song !== undefined} onClose={() => setOpen('')} label={t.sourcePanel.label}>
        {song ? (
          <SongPanel key={`${song.songId}:${song.source.kind}:${song.source.isrc ?? ''}`} song={song} onClose={() => setOpen('')} onPrev={at > 0 ? () => step(-1) : undefined} onNext={at >= 0 && at < shown.length - 1 ? () => step(1) : undefined} />
        ) : null}
      </PreviewOverlay>
      <QueryView query={query} isEmpty={(d) => d.length === 0} emptyMessage={t.noSongwriters}>
        {() => <DataGrid rowData={shown} columnDefs={columns} getRowId={(r) => r.songId} rowTestId={(r) => `song-${r.songId}`} openKey={open || null} onOpen={onOpen} />}
      </QueryView>
    </div>
  );
}
