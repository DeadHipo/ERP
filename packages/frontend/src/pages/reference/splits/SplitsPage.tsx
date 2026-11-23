import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { SplitsQueryItem } from '@erp/shared/api-responses';
import { splitQueries, type QuerySplitCatalog } from '../../../api/queries/splits';
import { useCachedTrack, useTracks } from '../../../api/queries/tracks';
import { ActionButton } from '../../../components/ActionButton';
import { EntityLink } from '../../../components/EntityLink';
import { PageHeader } from '../../../components/PageHeader';
import { PageState } from '../../../components/PageState';
import { TrackName } from '../../../components/TrackName';
import { DataGrid, type GridSource } from '../../../components/grid/DataGrid';
import { SelectField } from '../../../components/fields/SelectField';
import { SearchInput } from '../../../components/fields/SearchInput';
import { ArrowUpTrayIcon, PlusIcon } from '@heroicons/react/24/outline';
import { PreviewOverlay } from '../../../components/preview/EntityPanel';
import { isrcKey } from '../../../lib/isrc';
import { useLabel } from '../../../lib/label';
import { fmt, ru } from '../../../i18n/ru';
import { useUrlParam } from '../../catalog/components/url';
import { DocumentCell } from '../shared';
import { CreateForIsrc } from './IsrcDialogs';
import { Mc, ParticipationMark, SplitHistoryPanel, today } from './SplitHistoryPanel';

const t = ru.reference.splits;

const STATES = ['split', 'unconfirmed', 'none', 'participation'] as const;
type State = (typeof STATES)[number];

/** A row of P15 (D-283): its ISRC; the splits come from the one request of the page, the name from the track directory. */
type PageRow = { isrc: string };
const pageRowId = (r: PageRow) => r.isrc;
const pageRowTestId = (r: PageRow) => `split-row-${r.isrc}`;

/**
 * The splits of the rows on the screen (D-283): one `POST /splits/query` of their ISRCs; `rows` undefined while it is
 * asked. An asked ISRC without an entry has no split and no participation.
 */
const PageSplits = createContext<{
  asked: ReadonlySet<string>;
  rows: Map<string, SplitsQueryItem> | undefined;
}>({ asked: new Set(), rows: undefined });

/** The split in force today, else the newest (the list is oldest first). */
const currentOf = (item: SplitsQueryItem | undefined, date: string) =>
  item?.splits.find((s) => s.validFrom <= date && (s.validTo === null || date < s.validTo)) ??
  item?.splits.at(-1);

/**
 * P15 «Сплиты» `/splits?q&status&grid&open` (D-283, as P5 of D-262 / D-263): the grid is fed by
 * `GET /splits/catalog` page by page (the server finds, filters, sorts and pages the ISRCs; the page, its size and the
 * sort live in `?grid=`); the rows on the screen are named by the track directory (`useTracks`) and get their splits
 * and participations in one `POST /splits/query`. One row per ISRC: the split in force today (else the newest) with its
 * rows, the participations on the track, the label share, the document and the number of versions. A row opens the
 * split history panel of the ISRC (`?open=<isrc>`, D-282) with the rule actions.
 */
export function SplitsPage() {
  const [q] = useUrlParam('q');
  const [isrcParam] = useUrlParam('isrc'); // an old link `/splits?isrc=` reads as the search
  const [statusParam] = useUrlParam('status');
  const state: State | '' = (STATES as readonly string[]).includes(statusParam) ? (statusParam as State) : '';
  const [, setParams] = useSearchParams();
  const setParam = (name: string, value: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(name, value);
        else next.delete(name);
        if (name === 'q') next.delete('isrc');
        return next;
      },
      { replace: true },
    );
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const { labelId } = useLabel();
  const text = q !== '' ? q : isrcParam;
  // the search goes to the server after a pause of typing
  const [askedQ, setAskedQ] = useState(text.trim());
  useEffect(() => {
    const timer = setTimeout(() => setAskedQ(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const queryClient = useQueryClient();
  const source = useMemo<GridSource<PageRow>>(
    () => ({
      key: JSON.stringify([labelId, askedQ, state]),
      fetch: async ({ offset, limit, sort }) => {
        const asked: QuerySplitCatalog = {
          labelId,
          q: askedQ,
          state,
          sort: sort?.[0] === 'title' ? 'title' : 'isrc',
          dir: sort?.[1] ?? 'asc',
          limit,
          offset,
        };
        const page = await queryClient.fetchQuery(splitQueries.catalog(asked));
        return { rows: page.isrcs.map((isrc) => ({ isrc })), total: page.total };
      },
    }),
    [queryClient, labelId, askedQ, state],
  );
  // the rows on the screen: named by the directory, their splits in one request (only strings in the ISRC format)
  const [visible, setVisible] = useState<readonly string[]>([]);
  const onVisibleRowsChanged = useCallback((rows: PageRow[]) => {
    const next = rows.map((r) => r.isrc);
    setVisible((prev) => (prev.join(',') === next.join(',') ? prev : next));
  }, []);
  useTracks(visible);
  const askIsrcs = useMemo(() => [...new Set(visible.flatMap((i) => isrcKey(i) ?? []))].sort(), [visible]);
  const splits = useQuery({ ...splitQueries.ofIsrcs(askIsrcs), enabled: askIsrcs.length > 0 });
  const pageSplits = useMemo(
    () => ({
      asked: new Set(askIsrcs),
      rows: splits.data ? new Map(splits.data.items.map((i) => [i.isrc, i])) : undefined,
    }),
    [askIsrcs, splits.data],
  );
  // the panel (D-282): `?open=<isrc>`; ‹ › and ↑ / ↓ move along the rows of the page as shown
  const [open, setOpen] = useUrlParam('open');
  const onOpen = useCallback((key: string | null) => setOpen(key ?? ''), [setOpen]);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const neighbour = (isrc: string, by: -1 | 1) => {
    const i = visible.indexOf(isrc);
    return i < 0 ? undefined : visible[i + by];
  };
  const step = (by: -1 | 1) => {
    const target = neighbour(openRef.current, by);
    if (target === undefined) return;
    openRef.current = target;
    setOpen(target);
  };
  return (
    <div data-testid="splits-page">
      <PageHeader title={t.title} />
      {/* D-284: the toolbar of P5 / P7 (D-278): the round buttons, the search, the status */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <ActionButton
          name="create-split"
          op="POST /splits"
          icon={<PlusIcon className="size-4" />}
          onPress={() => setCreating(true)}
        >
          {t.create}
        </ActionButton>
        {/* P28 (D-172): the import page is entered from here only (no sidebar item, О11) */}
        <ActionButton
          name="split-import"
          op="POST /splits/import"
          write={false}
          variant="secondary"
          icon={<ArrowUpTrayIcon className="size-4" />}
          onPress={() => void navigate('/splits/import')}
        >
          {t.import}
        </ActionButton>
        <SearchInput
          name="splits-q"
          label={ru.common.search}
          placeholder={t.qPlaceholder}
          value={text}
          onChange={(v) => setParam('q', v)}
        />
        <div className="w-64">
          <SelectField
            name="splits-status"
            label={t.status}
            hideLabel
            value={state || 'all'}
            onChange={(v) => setParam('status', v === 'all' ? '' : v)}
            options={[
              { id: 'all', label: t.states.all },
              ...STATES.map((x) => ({ id: x, label: t.states[x] })),
            ]}
          />
        </div>
      </div>
      <PreviewOverlay open={open !== ''} onClose={() => setOpen('')} label={t.panel.label}>
        {open ? (
          <SplitHistoryPanel
            key={open}
            isrc={open}
            actions
            onClose={() => setOpen('')}
            onPrev={neighbour(open, -1) !== undefined ? () => step(-1) : undefined}
            onNext={neighbour(open, 1) !== undefined ? () => step(1) : undefined}
          />
        ) : null}
      </PreviewOverlay>
      {/* a failed request of the splits of the page: its error above the grid, the rows stay */}
      {splits.isError && splits.data === undefined ? (
        <div data-testid="splits-query-error" className="mb-2">
          <PageState variant="error" error={splits.error} onRetry={() => void splits.refetch()} />
        </div>
      ) : null}
      <PageSplits.Provider value={pageSplits}>
        <DataGrid
          source={source}
          columnDefs={COLUMNS}
          getRowId={pageRowId}
          rowTestId={pageRowTestId}
          gridStateKey="grid"
          rowHeight={64}
          onVisibleRowsChanged={onVisibleRowsChanged}
          openKey={open || null}
          onOpen={onOpen}
        />
      </PageSplits.Provider>
      {creating ? <CreateForIsrc what="split" onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

/**
 * The columns (D-283): after the chevron of the panel the ISRC and the track (both sort, by the server), then what
 * the splits of the page say of the row. A cell reads its entry from the page's context; «…» while it is asked.
 */
const COLUMNS: ColDef<PageRow>[] = [
  {
    colId: 'isrc',
    headerName: t.cols.isrc,
    minWidth: 140,
    maxWidth: 160,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <EntityLink kind="isrc" id={p.data.isrc} /> : null),
  },
  {
    colId: 'title',
    headerName: t.cols.title,
    minWidth: 240,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <TitleCell isrc={p.data.isrc} /> : null),
  },
  {
    colId: 'shares',
    headerName: t.cols.shares,
    headerTooltip: t.sharesHint,
    minWidth: 380,
    flex: 2,
    sortable: false,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <SharesCell isrc={p.data.isrc} /> : null),
  },
  {
    colId: 'ourShare',
    headerName: t.cols.ourShare,
    maxWidth: 110,
    sortable: false,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <OurShareCell isrc={p.data.isrc} /> : null),
  },
  {
    colId: 'document',
    headerName: t.cols.document,
    minWidth: 150,
    sortable: false,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <DocumentOfRow isrc={p.data.isrc} /> : null),
  },
  {
    colId: 'history',
    headerName: t.cols.history,
    minWidth: 130,
    sortable: false,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <HistoryCell isrc={p.data.isrc} /> : null),
  },
];

function TitleCell({ isrc }: { isrc: string }) {
  return <TrackName isrc={isrc} track={useCachedTrack(isrc)} />;
}

/** The entry of a row: `pending` while the request of the page runs, `notAsked` for a string that is not an ISRC. */
function useEntry(isrc: string): { state: 'pending' | 'notAsked' | 'ready'; item?: SplitsQueryItem } {
  const page = useContext(PageSplits);
  const key = isrcKey(isrc);
  if (key === null) return { state: 'notAsked' };
  if (!page.asked.has(key) || page.rows === undefined) return { state: 'pending' };
  const item = page.rows.get(key);
  return item ? { state: 'ready', item } : { state: 'ready' };
}

function Pending({ state }: { state: 'pending' | 'notAsked' }) {
  return state === 'pending' ? (
    <span className="text-muted" data-testid="splits-pending">
      {t.pending}
    </span>
  ) : (
    <span className="text-muted" title={t.notAskedHint}>
      {t.notAsked}
    </span>
  );
}

/**
 * The rows of the split in force (pseudonym, percent, MC) and the participations on the track that are in force
 * today, else every one (the icon of «Участия», the percent), wrapped in the fixed row height; the hint has them all.
 */
function SharesCell({ isrc }: { isrc: string }) {
  const e = useEntry(isrc);
  if (e.state !== 'ready') return <Pending state={e.state} />;
  const date = today();
  const s = currentOf(e.item, date);
  const parts = e.item?.participations ?? [];
  const live = parts.filter((p) => p.validFrom <= date && (p.validTo === null || date < p.validTo));
  const shown = live.length > 0 ? live : parts;
  if (!s && shown.length === 0)
    return (
      <span className="text-muted" data-kind="none">
        {t.noSplit}
      </span>
    );
  const hint = [
    ...(s?.shares.map((x) => `${x.pseudonym} ${x.percent} %`) ?? []),
    ...shown.map((p) => `${ru.common.artistLinks.participation}: ${p.pseudonym} ${p.percent} %`),
  ].join('\n');
  // D-284: the rows of the grid have one height (the infinite row model): the split rows on the first line, the
  // participations on the second, at most MAX of each and «+N» for the rest; the hint and the panel have them all
  const rows = s?.shares ?? [];
  return (
    <span
      className="flex min-w-0 flex-col gap-0.5 leading-snug"
      title={hint}
      data-kind={s ? 'split' : 'participation'}
      data-split-id={s?.id}
    >
      {rows.length > 0 ? (
        <span className="flex min-w-0 items-center gap-x-2 whitespace-nowrap">
          <span className="flex min-w-0 items-center gap-x-3 overflow-hidden">
            {rows.slice(0, MAX).map((x) => (
              <span key={x.artistId} data-testid={`split-share-${x.artistId}`}>
                <EntityLink kind="artist" id={x.artistId} label={x.pseudonym} />{' '}
                <span className="text-muted">{x.percent} %</span>
                {x.isMc ? <Mc testId={`split-mc-${x.artistId}`} /> : null}
              </span>
            ))}
          </span>
          <More n={rows.length - MAX} />
        </span>
      ) : null}
      {shown.length > 0 ? (
        <span className="flex min-w-0 items-center gap-x-2 whitespace-nowrap">
          <ParticipationMark />
          <span className="flex min-w-0 items-center gap-x-3 overflow-hidden">
            {shown.slice(0, MAX).map((p) => (
              <span key={p.id} data-testid={`split-participation-${p.id}`}>
                <EntityLink kind="artist" id={p.artistId} label={p.pseudonym} />{' '}
                <span className="text-muted">{p.percent} %</span>
              </span>
            ))}
          </span>
          <More n={shown.length - MAX} />
        </span>
      ) : null}
    </span>
  );
}

/** At most this many split rows (and participations) on a line of a row (D-284). */
const MAX = 3;

/** «+N»: the rows a line of the cell does not show (D-284). */
function More({ n }: { n: number }) {
  return n > 0 ? (
    <span
      className="shrink-0 rounded-full bg-default px-1.5 text-xs text-muted"
      data-testid="split-more"
      data-count={n}
    >
      +{n}
    </span>
  ) : null;
}

function OurShareCell({ isrc }: { isrc: string }) {
  const e = useEntry(isrc);
  if (e.state !== 'ready') return <Pending state={e.state} />;
  const s = currentOf(e.item, today());
  return (
    <span data-col="ourShare" className="whitespace-nowrap">
      {s ? `${s.ourShare} %` : '—'}
    </span>
  );
}

function DocumentOfRow({ isrc }: { isrc: string }) {
  const e = useEntry(isrc);
  if (e.state !== 'ready') return <Pending state={e.state} />;
  const s = currentOf(e.item, today());
  const p = e.item?.participations[0];
  return s ? (
    <DocumentCell id={s.documentId} status={s.documentStatus} />
  ) : p ? (
    <DocumentCell id={p.documentId} status={p.documentStatus} />
  ) : (
    <span className="text-muted">—</span>
  );
}

/** The number of split versions of the ISRC and the period of the one in force when it is not «always». */
function HistoryCell({ isrc }: { isrc: string }) {
  const e = useEntry(isrc);
  if (e.state !== 'ready') return <Pending state={e.state} />;
  const n = e.item?.splits.length ?? 0;
  const s = currentOf(e.item, today());
  if (!s) return <span className="text-muted">—</span>;
  const period = [
    s.validFrom > '2000-01-01' ? fmt(t.since, { from: s.validFrom }) : null,
    s.validTo ? fmt(t.until, { to: s.validTo }) : null,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <span className="flex flex-col leading-tight" data-col="history" data-count={n}>
      <span>{fmt(t.versions, { n })}</span>
      {period ? <span className="whitespace-nowrap text-xs text-muted">{period}</span> : null}
    </span>
  );
}
