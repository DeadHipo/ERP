import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { z } from 'zod';
import type { pubV2SongSchema } from '@erp/shared/api-responses';
import * as api from '../../../api/client';
import { useAction } from '../../../api/queries/core';
import { publishingV2Queries } from '../../../api/queries/publishing';
import { ActionButton } from '../../../components/ActionButton';
import { FormDialog } from '../../../components/FormDialog';
import { Money } from '../../../components/Money';
import { QueryView } from '../../../components/PageState';
import { DataGrid } from '../../../components/grid/DataGrid';
import { EntityPicker } from '../../../components/fields/EntityPicker';
import { TextField } from '../../../components/fields/TextField';
import { fmt, ru } from '../../../i18n/ru';
import { useLabel } from '../../../lib/label';
import { compareDecimal, formatCount } from '../../../lib/money';
import { IsrcTermsDialog, songTermsText } from './IsrcTermsDialog';
import { SongOwnerDialog } from './SongOwnerDialog';
import { SongSplitDialog, splitText } from './SongSplitDialog';

const t = ru.reference.publishingV2;
type Song = z.output<typeof pubV2SongSchema>;

function IsrcDialog(props: { song: Song; onClose: () => void }) {
  const query = useQuery(publishingV2Queries.songCandidates(props.song.songId));
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  // D-193: ISRCs the operator found in the catalog by ISRC or title, beside the hints
  const [added, setAdded] = useState<{ isrc: string; title: string }[]>([]);
  const [pickerKey, setPickerKey] = useState(0);
  const data = query.data;
  useEffect(() => {
    if (!data || chosen !== null) return;
    const confirmed = data.isrcs.map((x) => x.isrc);
    setChosen(new Set(confirmed.length > 0 ? confirmed : data.candidates.filter((c) => c.reason === 'owner' || c.coAuthors.length > 0).map((c) => c.isrc)));
  }, [data, chosen]);
  const run = useAction((isrcs: string[]) => api.publishingV2.setSongIsrcs(props.song.songId, isrcs), {
    invalidate: 'all',
    success: (r) => fmt(t.isrcsSaved, { name: props.song.title, count: formatCount(r.isrcs.length) }),
  });
  const toggle = (isrc: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(isrc)) next.delete(isrc);
      else next.add(isrc);
      return next;
    });
  const saved = (data?.isrcs ?? []).filter((x) => !data?.candidates.some((c) => c.isrc === x.isrc));
  const extra = [...saved, ...added.filter((a) => !saved.some((x) => x.isrc === a.isrc) && !data?.candidates.some((c) => c.isrc === a.isrc))];
  const add = (isrc: string | null, label: string) => {
    if (!isrc) return;
    if (!extra.some((x) => x.isrc === isrc) && !data?.candidates.some((c) => c.isrc === isrc))
      setAdded((prev) => [...prev, { isrc, title: label.startsWith(`${isrc} · `) ? label.slice(isrc.length + 3) : label }]);
    setChosen((prev) => new Set([...(prev ?? []), isrc]));
    setPickerKey((k) => k + 1); // a fresh empty field for the next track
  };
  const list = [...(chosen ?? [])];
  return (
    <FormDialog
      isOpen
      onOpenChange={(open) => (open ? null : props.onClose())}
      title={fmt(t.isrcTitle, { name: props.song.title })}
      footer={
        <ActionButton name="isrcs-submit" op="POST /publishing-v2/songs/:id/isrcs" isPending={run.isPending} onPress={() => run.mutate(list, { onSuccess: props.onClose })}>
          {t.save}
        </ActionButton>
      }
    >
      <div className="text-sm text-muted">
        {t.cols.name}: {props.song.songwriter}
        {props.song.ownerName ? ` · ${t.cols.owner}: ${props.song.ownerName}` : ''}
      </div>
      <QueryView query={query}>
        {(d) => (
          <div className="flex max-h-96 flex-col gap-1 overflow-y-auto" data-testid="isrc-candidates">
            {d.candidates.length === 0 && extra.length === 0 ? <p className="text-sm text-muted">{t.noCandidates}</p> : null}
            {d.candidates.map((c) => (
              <label key={c.isrc} className="flex items-start gap-2 rounded-lg px-2 py-1 text-sm hover:bg-default/50">
                <input type="checkbox" className="mt-1" data-testid={`isrc-${c.isrc}`} checked={chosen?.has(c.isrc) ?? false} onChange={() => toggle(c.isrc)} />
                <span>
                  <span className="tabular-nums">{c.isrc}</span> · {c.title}
                  <span className="block text-xs text-muted">
                    {t.candidateReason[c.reason]}
                    {c.artists.length > 0 ? ` · ${c.artists.join(', ')}` : ` · ${t.noSplit}`}
                  </span>
                  {c.coAuthors.length > 0 ? (
                    <span className="block text-xs text-muted" data-testid={`isrc-co-authors-${c.isrc}`}>
                      {fmt(t.coAuthors, { names: c.coAuthors.join(', ') })}
                    </span>
                  ) : null}
                </span>
              </label>
            ))}
            {extra.map((x) => (
              <label key={x.isrc} className="flex items-start gap-2 rounded-lg px-2 py-1 text-sm hover:bg-default/50">
                <input type="checkbox" className="mt-1" data-testid={`isrc-${x.isrc}`} checked={chosen?.has(x.isrc) ?? false} onChange={() => toggle(x.isrc)} />
                <span>
                  <span className="tabular-nums">{x.isrc}</span> · {x.title}
                </span>
              </label>
            ))}
          </div>
        )}
      </QueryView>
      <EntityPicker key={pickerKey} name="isrc-add" label={t.isrcManual} kind="tracks" value={null} onChange={add} />
      <p className="text-xs text-muted">{t.isrcManualHint}</p>
    </FormDialog>
  );
}

/** The tab «Треки» (D-184): a candidate is a hint; the ISRCs of a song are set only by the operator. */
export function TracksTab() {
  const { labelId } = useLabel();
  const query = useQuery(publishingV2Queries.songs(labelId));
  const [editing, setEditing] = useState<Song | null>(null);
  const [terms, setTerms] = useState<Song | null>(null);
  const [owning, setOwning] = useState<Song | null>(null);
  const [splitting, setSplitting] = useState<Song | null>(null);
  const [search, setSearch] = useState('');
  // D-279: a search over the loaded rows (title, songwriter, owner, ISRC); text only, no money
  const filter = (rows: Song[]) => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => [r.title, r.songwriter, r.ownerName ?? '', ...r.isrcs, ...(r.split?.inForce?.rows.map((x) => x.pseudonym) ?? [])].some((v) => v.toLowerCase().includes(q)));
  };
  const columns = useMemo<ColDef<Song>[]>(
    () => [
      { colId: 'title', headerName: t.cols.title, minWidth: 260, valueGetter: (p) => p.data?.title },
      {
        colId: 'songwriter',
        headerName: t.cols.name,
        minWidth: 220,
        valueGetter: (p) => p.data?.songwriter,
        cellRenderer: (p: { data?: Song }) =>
          p.data ? (
            <Link className="text-accent hover:underline" to={`/publishing-v2/${p.data.songwriterId}`}>
              {p.data.songwriter}
            </Link>
          ) : null,
      },
      {
        colId: 'owner',
        headerName: t.cols.owner,
        minWidth: 320,
        valueGetter: (p) => (p.data?.split?.inForce ? splitText(p.data.split.inForce) : (p.data?.ownerName ?? '')),
        // D-287: a split in force decides, and names the pseudonyms; else D-279: the song's own link or its songwriter's
        cellRenderer: (p: { data?: Song }) =>
          p.data?.split?.inForce ? (
            <span data-testid={`song-split-${p.data.songId}`} data-label-share={p.data.split.inForce.labelShare} className="text-success">
              {fmt(t.songSplit.cell, { rows: splitText(p.data.split.inForce) })}
            </span>
          ) : p.data ? (
            <span data-testid={`song-owner-${p.data.songId}`} data-via={p.data.ownerVia ?? ''}>
              {p.data.ownerName ?? t.songOwner.none}
              {p.data.split ? <span className="ml-1 text-xs text-muted">· {t.songSplit.cellFuture}</span> : null}
              {p.data.ownerVia ? (
                <span className={p.data.ownerVia === 'song' ? 'ml-1 text-xs text-accent' : 'ml-1 text-xs text-muted'}>
                  · {p.data.ownerVia === 'song' ? t.songOwner.viaSong : t.songOwner.viaSongwriter}
                </span>
              ) : null}
              {p.data.ownerId ? (
                // D-280: the pseudonym the money lands on, from the confirmed ISRCs
                <span
                  className={p.data.songArtist.state === 'artist' ? 'ml-1 text-xs text-success' : 'ml-1 text-xs text-muted'}
                  data-testid={`song-artist-${p.data.songId}`}
                  data-state={p.data.songArtist.state}
                >
                  · {fmt(t.songOwner.artist[p.data.songArtist.state], { name: p.data.songArtist.artists[0]?.pseudonym ?? '', names: p.data.songArtist.artists.map((a) => a.pseudonym).join(', ') })}
                </span>
              ) : null}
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
      { colId: 'isrcs', headerName: t.cols.isrcs, minWidth: 200, valueGetter: (p) => p.data?.isrcs.join(', ') ?? '' },
      {
        colId: 'terms',
        headerName: t.cols.terms,
        minWidth: 160,
        valueGetter: (p) => (p.data ? songTermsText(p.data.terms) : ''),
        cellRenderer: (p: { data?: Song }) =>
          p.data ? (
            <span
              data-testid={`song-terms-${p.data.songId}`}
              data-state={p.data.terms.state}
              className={p.data.terms.state === 'conflict' ? 'text-danger' : undefined}
            >
              {songTermsText(p.data.terms)}
            </span>
          ) : null,
      },
      {
        colId: 'candidates',
        headerName: t.cols.candidates,
        valueGetter: (p) => (p.data ? fmt(t.candidatesCount, { own: formatCount(p.data.ownerCandidates), all: formatCount(p.data.candidates) }) : ''),
      },
      {
        colId: 'actions',
        headerName: t.cols.actions,
        // four buttons side by side (ISRC, Условие, Владелец, Сплит): a narrow column clipped the last ones, and the grid's
        // horizontal scrollbar sits under the fold; pinned right they are always on the screen (D-279)
        minWidth: 340,
        pinned: 'right',
        sortable: false,
        filter: false,
        cellRenderer: (p: { data?: Song }) =>
          p.data ? (
            <div className="flex gap-1">
              <ActionButton name="set-isrcs" op="POST /publishing-v2/songs/:id/isrcs" variant="secondary" compact onPress={() => p.data && setEditing(p.data)}>
                {t.chooseIsrc}
              </ActionButton>
              <ActionButton name="isrc-terms" op="POST /publishing-v2/terms" variant="secondary" compact onPress={() => p.data && setTerms(p.data)}>
                {t.isrcTerm}
              </ActionButton>
              <ActionButton name="song-owner" op="POST /publishing-v2/songs/:id/owner" variant="secondary" compact onPress={() => p.data && setOwning(p.data)}>
                {t.songOwner.action}
              </ActionButton>
              <ActionButton name="song-split" op="POST /publishing-v2/songs/:id/split" variant="secondary" compact onPress={() => p.data && setSplitting(p.data)}>
                {t.songSplit.action}
              </ActionButton>
            </div>
          ) : null,
      },
    ],
    [],
  );
  return (
    <div data-testid="tracks-tab" className="flex flex-col gap-3">
      <p className="text-sm text-muted">{t.tracksHint}</p>
      <div className="max-w-md">
        <TextField name="song-search" label={t.songSearch} type="search" value={search} onChange={setSearch} />
      </div>
      <QueryView query={query} isEmpty={(d) => d.length === 0} emptyMessage={t.noSongwriters}>
        {(rows) => <DataGrid rowData={filter(rows)} columnDefs={columns} getRowId={(r) => r.songId} rowTestId={(r) => `song-${r.songId}`} />}
      </QueryView>
      {editing ? <IsrcDialog song={editing} onClose={() => setEditing(null)} /> : null}
      {terms ? <IsrcTermsDialog song={terms} onClose={() => setTerms(null)} /> : null}
      {owning ? <SongOwnerDialog song={owning} onClose={() => setOwning(null)} /> : null}
      {splitting ? <SongSplitDialog song={splitting} onClose={() => setSplitting(null)} /> : null}
    </div>
  );
}
