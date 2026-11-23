import { TrackName } from '../../../components/TrackName';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { SplitListItem } from '@erp/shared/api-responses';
import { splitQueries } from '../../../api/queries/splits';
import { useTracks } from '../../../api/queries/tracks';
import { ActionButton } from '../../../components/ActionButton';
import { EntityLink } from '../../../components/EntityLink';
import { PageHeader } from '../../../components/PageHeader';
import { QueryView } from '../../../components/PageState';
import { DataGrid } from '../../../components/grid/DataGrid';
import { EntityPicker } from '../../../components/fields/EntityPicker';
import { SelectField } from '../../../components/fields/SelectField';
import { TextField } from '../../../components/fields/TextField';
import { compareDecimal } from '../../../lib/money';
import { trackText } from '../../../lib/track-title';
import { fmt, ru } from '../../../i18n/ru';
import { useUrlParam } from '../../catalog/components/url';
import { DocumentCell, period, toInt } from '../shared';
import { CreateForIsrc } from './IsrcDialogs';
import { Mc, ParticipationMark, SplitHistoryPanel } from './SplitHistoryPanel';
import { PreviewOverlay } from '../../../components/preview/EntityPanel';

const t = ru.reference.splits;
const SIZES = ['50', '100', '500'];

type Dialog = { kind: 'create' } | null;

/** Server paging of a list page: `limit`/`offset` in the URL, the previous/next buttons and the range text. */
export function usePaging() {
  const [limit] = useUrlParam('limit');
  const [offset, setOffset] = useUrlParam('offset');
  const [, setParams] = useSearchParams();
  const size = SIZES.includes(limit) ? limit : '50';
  // the size and the first page in one update of the URL (D-262): two updates in a row start from the same URL, and
  // the second drops the first
  const setSize = (v: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (v === '50') next.delete('limit');
        else next.set('limit', v);
        next.delete('offset');
        return next;
      },
      { replace: true },
    );
  return {
    size,
    offset: offset === '' ? '0' : offset,
    setSize,
    setOffset: (v: string) => setOffset(v === '0' ? '' : v),
  };
}

export function Pager(props: {
  total: number;
  shown: number;
  size: string;
  offset: string;
  setOffset: (v: string) => void;
  setSize: (v: string) => void;
  testId: string;
}) {
  const size = toInt(props.size);
  const offset = toInt(props.offset);
  const from = props.shown === 0 ? 0 : offset + 1;
  const to = offset + props.shown;
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm" data-testid={props.testId}>
      <ActionButton
        name="page-prev"
        write={false}
        variant="secondary"
        isDisabled={offset === 0}
        onPress={() => props.setOffset(String(offset > size ? offset - size : 0))}
      >
        {t.prev}
      </ActionButton>
      <span data-testid="page-range">{fmt(t.range, { from, to })}</span>
      <ActionButton
        name="page-next"
        write={false}
        variant="secondary"
        isDisabled={to >= props.total}
        onPress={() => props.setOffset(String(offset + size))}
      >
        {t.next}
      </ActionButton>
      <div className="w-32">
        <SelectField
          name="page-size"
          label={t.perPage}
          value={props.size}
          onChange={props.setSize}
          options={SIZES.map((s) => ({ id: s, label: s }))}
        />
      </div>
    </div>
  );
}

/** P15 «Сплиты» `/splits?isrc&artistId&status&limit&offset`: `GET /splits` with server paging. */
export function SplitsPage() {
  const [isrc, setIsrc] = useUrlParam('isrc');
  const [artistId, setArtistId] = useUrlParam('artistId');
  const [status, setStatus] = useUrlParam('status');
  const paging = usePaging();
  const [dialog, setDialog] = useState<Dialog>(null);
  const navigate = useNavigate();
  const query = useQuery(
    splitQueries.page({
      isrc: isrc.trim() || undefined,
      artistId: artistId || undefined,
      status: status === 'unconfirmed' ? 'unconfirmed' : undefined,
      limit: toInt(paging.size),
      offset: toInt(paging.offset),
    }),
  );
  // D-282: the panel of a row (`?open=<split id>`): the split history of its ISRC with the rule actions; ‹ › and ↑ / ↓
  // move along the rows of the grid as shown (its sort and filter)
  const [open, setOpen] = useUrlParam('open');
  const onOpen = useCallback((key: string | null) => setOpen(key ?? ''), [setOpen]);
  const [visible, setVisible] = useState<readonly string[]>([]);
  const onVisibleRowsChanged = useCallback((rows: SplitListItem[]) => {
    const next = rows.map((r) => r.id);
    setVisible((prev) => (prev.join(',') === next.join(',') ? prev : next));
  }, []);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const neighbour = (id: string, by: -1 | 1) => {
    const i = visible.indexOf(id);
    return i < 0 ? undefined : visible[i + by];
  };
  const step = (by: -1 | 1) => {
    const target = neighbour(openRef.current, by);
    if (target === undefined) return;
    openRef.current = target;
    setOpen(target);
  };
  const openSplit = query.data?.items.find((row) => row.id === open);
  // The names of the rows (title, version, cover) come from the track directory, not from the list (D-254). The
  // list is paged by the server (at most 500 rows) and the grid shows the whole answer on one page, so the ISRCs of
  // the answer are the rows on the screen: one `POST /tracks/query`, and the sort and filter by title see every row.
  const isrcs = useMemo(() => (query.data?.items ?? []).map((row) => row.isrc), [query.data]);
  const tracks = useTracks(isrcs);
  const columns = useMemo<ColDef<SplitListItem>[]>(
    () => [
      {
        colId: 'isrc',
        headerName: t.cols.isrc,
        minWidth: 280,
        autoHeight: true,
        // D-242: the cover, the title and «version · ISRC» of the track; the sort and filter text holds all three.
        // The track is the directory's (D-254), so the text is «title · version · ISRC» once it arrived.
        valueGetter: (p) => (p.data ? trackText(p.data.isrc, tracks.track(p.data.isrc)) : ''),
        cellRenderer: (p: { data?: SplitListItem }) =>
          p.data ? <TrackName isrc={p.data.isrc} track={tracks.track(p.data.isrc)} /> : null,
      },
      {
        colId: 'period',
        headerName: t.cols.period,
        minWidth: 190,
        valueGetter: (p) => (p.data ? period(p.data.validFrom, p.data.validTo) : ''),
      },
      // D-282: every row of the split on its own line (pseudonym, percent, MC), then the participants of the track
      // (the track directory: participations without a split row) after the icon of «Участия»; percents in the panel
      {
        colId: 'shares',
        headerName: t.cols.shares,
        minWidth: 280,
        flex: 1,
        wrapText: true,
        autoHeight: true,
        valueGetter: (p) =>
          p.data
            ? [
                ...p.data.shares.map((s) => `${s.pseudonym} ${s.percent} %${s.isMc ? ` ${t.mc}` : ''}`),
                ...(tracks.track(p.data.isrc)?.participants ?? []).flatMap(
                  (id) => tracks.artist(id)?.pseudonym ?? [],
                ),
              ].join(', ')
            : '',
        cellRenderer: (p: { data?: SplitListItem }) =>
          p.data ? <SharesCell split={p.data} tracks={tracks} /> : null,
      },
      {
        colId: 'ourShare',
        headerName: t.cols.ourShare,
        maxWidth: 110,
        comparator: compareDecimal,
        valueGetter: (p) => p.data?.ourShare,
        cellRenderer: (p: { data?: SplitListItem }) =>
          p.data ? (
            <span data-col="ourShare" className="whitespace-nowrap">
              {p.data.ourShare} %
            </span>
          ) : null,
      },
      {
        colId: 'document',
        headerName: t.cols.document,
        minWidth: 150,
        valueGetter: (p) => p.data?.documentStatus,
        cellRenderer: (p: { data?: SplitListItem }) =>
          p.data ? <DocumentCell id={p.data.documentId} status={p.data.documentStatus} /> : null,
      },
    ],
    // the columns read the tracks of the cache: built again when a track arrives or changes
    [tracks],
  );
  return (
    <div data-testid="splits-page">
      <PageHeader
        title={t.title}
        subtitle={t.subtitle}
        toolbar={
          <>
            <ActionButton name="create-split" op="POST /splits" onPress={() => setDialog({ kind: 'create' })}>
              {t.create}
            </ActionButton>
            {/* P28 (D-172): the import page is entered from here only (no sidebar item, О11) */}
            <ActionButton
              name="split-import"
              op="POST /splits/import"
              write={false}
              variant="secondary"
              onPress={() => void navigate('/splits/import')}
            >
              {t.import}
            </ActionButton>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div className="w-56">
          <TextField
            name="splits-isrc"
            label={t.isrc}
            value={isrc}
            onChange={(v) => {
              setIsrc(v);
              paging.setOffset('0');
            }}
          />
        </div>
        <div className="w-64">
          <EntityPicker
            name="splits-artist"
            label={t.artist}
            kind="artists"
            value={artistId || null}
            onChange={(id) => {
              setArtistId(id ?? '');
              paging.setOffset('0');
            }}
          />
        </div>
        {artistId ? (
          <button
            type="button"
            className="text-sm text-accent hover:underline"
            data-testid="action-clear-artist"
            onClick={() => setArtistId('')}
          >
            {t.clearArtist}
          </button>
        ) : null}
        <div className="w-60">
          <SelectField
            name="splits-status"
            label={t.status}
            value={status || 'all'}
            onChange={(v) => {
              setStatus(v === 'all' ? '' : v);
              paging.setOffset('0');
            }}
            options={[
              { id: 'all', label: ru.reference.common.all },
              { id: 'unconfirmed', label: t.unconfirmed },
            ]}
          />
        </div>
      </div>
      <QueryView query={query} isEmpty={(d) => d.total === 0} emptyMessage={t.empty}>
        {(data) => (
          <div className="flex flex-col gap-2">
            <div className="text-xs text-muted" data-testid="splits-total">
              {fmt(t.total, { total: data.total })}
            </div>
            <Pager
              total={data.total}
              shown={data.items.length}
              size={paging.size}
              offset={paging.offset}
              setOffset={paging.setOffset}
              setSize={paging.setSize}
              testId="splits-pager"
            />
            <DataGrid
              rowData={data.items}
              columnDefs={columns}
              getRowId={(r) => r.id}
              rowTestId={(r) => `split-${r.id}`}
              rowAttributes={(r) => ({ 'data-isrc': r.isrc })}
              pageSize={toInt(paging.size)}
              openKey={open || null}
              onOpen={onOpen}
              onVisibleRowsChanged={onVisibleRowsChanged}
            />
          </div>
        )}
      </QueryView>
      <PreviewOverlay open={openSplit !== undefined} onClose={() => setOpen('')} label={t.panel.label}>
        {openSplit ? (
          <SplitHistoryPanel
            key={openSplit.isrc}
            isrc={openSplit.isrc}
            actions
            onClose={() => setOpen('')}
            onPrev={neighbour(openSplit.id, -1) !== undefined ? () => step(-1) : undefined}
            onNext={neighbour(openSplit.id, 1) !== undefined ? () => step(1) : undefined}
          />
        ) : null}
      </PreviewOverlay>
      {dialog?.kind === 'create' ? <CreateForIsrc what="split" onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

/**
 * The rows of a split (D-282), one per line: the pseudonym, its percent and the MC chip; then the participants of the
 * track from the track directory (D-262: participations that are no split row) after the icon of «Участия».
 */
function SharesCell({ split, tracks }: { split: SplitListItem; tracks: ReturnType<typeof useTracks> }) {
  const participants = (tracks.track(split.isrc)?.participants ?? []).flatMap(
    (id) => tracks.artist(id) ?? [],
  );
  return (
    <span className="flex flex-col py-1 leading-snug">
      {split.shares.map((s) => (
        <span key={s.artistId} className="whitespace-nowrap" data-testid={`split-share-${s.artistId}`}>
          <EntityLink kind="artist" id={s.artistId} label={s.pseudonym} />{' '}
          <span className="text-muted">{s.percent} %</span>
          {s.isMc ? <Mc testId={`split-mc-${s.artistId}`} /> : null}
        </span>
      ))}
      {participants.length > 0 ? (
        <span
          className="flex flex-wrap items-center gap-x-1.5"
          data-testid="split-participants"
          title={t.participantsHint}
        >
          <ParticipationMark />
          {participants.map((a, i) => (
            <span key={a.id} data-testid={`split-participant-${a.id}`}>
              <EntityLink kind="artist" id={a.id} label={a.pseudonym} />
              {i < participants.length - 1 ? ',' : ''}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}
