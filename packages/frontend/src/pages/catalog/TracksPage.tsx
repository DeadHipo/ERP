import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { MasterRow, TrackCatalogItem, TrackSummaryItem } from '@erp/shared/api-responses';
import * as api from '../../api/client';
import { useAction } from '../../api/queries/core';
import { trackQueries, useCachedTrack, useCachedTrackEntry, useTracks } from '../../api/queries/tracks';
import { ActionButton } from '../../components/ActionButton';
import { ArtistLinks, artistsHint, artistsText } from '../../components/ArtistLinks';
import { TrackName } from '../../components/TrackName';
import { EntityLink } from '../../components/EntityLink';
import { FormDialog } from '../../components/FormDialog';
import { PageHeader } from '../../components/PageHeader';
import { PageState, QueryView } from '../../components/PageState';
import { DataGrid, type GridSource } from '../../components/grid/DataGrid';
import { MoneyValue } from '../../components/money-blocks/MoneyCells';
import { TextField } from '../../components/fields/TextField';
import { SearchInput } from '../../components/fields/SearchInput';
import { PlusIcon } from '@heroicons/react/24/outline';
import { compareDecimal } from '../../lib/money';
import { useLabel } from '../../lib/label';
import { fmt, ru } from '../../i18n/ru';
import { useUrlParam } from './components/url';
import { TrackPreview } from './track/TrackPreview';
import { PreviewOverlay } from '../../components/preview/EntityPanel';
import { useMasterRows } from '../../api/queries/money';
import { rowsByIsrc } from '../../components/money-blocks/rows';
import { isrcKey } from '../../lib/isrc';
import { FlagChip } from './components/FlagChip';

const t = ru.catalog.tracks;
const m = ru.catalog.money;

/** The money of a row: the sums and the report months of a row of the master money (`MasterRow`). */
type RowMoney = Pick<MasterRow, 'sums' | 'months'>;

/**
 * A row of P5: the track without money (the catalog) and its money. `money` is `undefined` until the answer that
 * covers the row arrives and `null` when that answer has no row for it (no units: the cells read «—», D-255).
 * `moneyNotAsked` marks a row the paged request cannot name (its ISRC is not in the ISRC format): its money is not
 * known by pages (it may well have units), so its cells read «?» with a hint, never «—» and never «…». The old paged
 * read could not name it either: `GET /tracks/summary?isrcs=` refused the whole list with 400 and the page stayed on «…».
 */
type TrackRow = Omit<TrackCatalogItem, 'registered'> & { money?: RowMoney | null; moneyNotAsked?: true };

/**
 * A summary item as a row (the account / month mode, the P1 drill-down). Its money is the item's own sums and months,
 * in the shape of a master row. D-262: the catalog page has no catalog label to lend it, so the column is empty here.
 */
const rowOfSummary = (i: TrackSummaryItem): TrackRow => ({
  isrc: i.isrc,
  upcs: i.upcs,
  title: i.title,
  artistName: i.artistName,
  artists: i.artists,
  hasSplit: i.hasSplit,
  hasParticipations: i.hasParticipations,
  meta: i.meta,
  catalogLabelId: null,
  catalogLabelName: null,
  catalogFrom: null,
  money: { sums: i, ...(i.months.from !== null && i.months.to !== null ? { months: { from: i.months.from, to: i.months.to, count: i.months.count } } : {}) },
});

/** A row of the catalog page (D-262): its ISRC; everything else comes from the directory and the money of the page. */
type PageRow = { isrc: string };
const pageRowId = (r: PageRow) => r.isrc;
const pageRowTestId = (r: PageRow) => `track-${r.isrc}`;

/**
 * The money of the rows on the screen (D-263): one `POST /money/master/query` at the grain `isrc`, by ISRC; `rows`
 * undefined while it is asked. An ISRC asked without a row has no units («—»).
 */
const PageMoney = createContext<{ asked: ReadonlySet<string>; rows: Map<string, MasterRow> | undefined }>({ asked: new Set(), rows: undefined });

/**
 * P5 «Треки» (D-162, D-262). Without an account or month the grid is fed by `GET /tracks/catalog` page by page (the data
 * source of `DataGrid`): the server finds (`q`, after a pause of typing), sorts (a click on the ISRC or title header)
 * and pages the ISRCs; the page, its size and the sort live in `?grid=`. The rows on the screen are named by
 * the track directory (`useTracks`, `POST /tracks/query`, D-250): title, pseudonyms, catalog label, UPCs; each cell
 * reads its track from the cache. Their money (`POST /money/master/query`) comes back in the next step. With an account or month (the P1 drill-down) the
 * page is one `GET /tracks/summary` of every row, filtered on the client, as before.
 */
export function TracksPage() {
  const [account, setAccount] = useUrlParam('account');
  const [month, setMonth] = useUrlParam('month');
  const [q] = useUrlParam('q');
  const [creating, setCreating] = useState(false);
  const scoped = account !== '' || month !== '';
  // the label view (D-168): the ISRCs of the label's units alone
  const { labelId } = useLabel();
  const [, setParams] = useSearchParams();
  // the search changes the key of the data source: the grid asks again from the first page itself
  const setParam = (name: string, value: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  const summary = useQuery({ ...trackQueries.summary(account || undefined, month || undefined, labelId), enabled: scoped });
  // the search goes to the server after a pause of typing; the page goes back to the first one at every key
  const [askedQ, setAskedQ] = useState(q.trim());
  useEffect(() => {
    const timer = setTimeout(() => setAskedQ(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  // The data source of the grid (D-262): one page of the catalog per request, through the query cache; the key names
  // what the rows depend on outside the grid (the label view, the search).
  const queryClient = useQueryClient();
  const source = useMemo<GridSource<PageRow>>(
    () => ({
      key: JSON.stringify([labelId, askedQ]),
      fetch: async ({ offset, limit, sort }) => {
        const sortBy = sort?.[0] === 'title' ? 'title' : 'isrc';
        const page = await queryClient.fetchQuery(trackQueries.catalog({ labelId, q: askedQ, sort: sortBy, dir: sort?.[1] ?? 'asc', limit, offset }));
        return { rows: page.isrcs.map((isrc) => ({ isrc })), total: page.total };
      },
    }),
    [queryClient, labelId, askedQ],
  );
  // The ISRCs on the screen (the loaded rows of the page) are named by the directory (the cells read the cache) and
  // asked their money in one request (D-263): only the strings in the ISRC format, the server refuses the list else.
  const [visible, setVisible] = useState<readonly string[]>([]);
  const onVisibleRowsChanged = useCallback((rows: PageRow[]) => {
    const next = rows.map((r) => r.isrc);
    setVisible((prev) => (prev.join(',') === next.join(',') ? prev : next));
  }, []);
  useTracks(visible);
  const moneyIsrcs = useMemo(() => [...new Set(visible.flatMap((i) => isrcKey(i) ?? []))].sort(), [visible]);
  const pageMoney = useMasterRows({ kind: 'isrcs', isrcs: moneyIsrcs }, 'isrc', { enabled: !scoped && moneyIsrcs.length > 0 });
  const moneyOfPage = useMemo(
    () => ({ asked: new Set(moneyIsrcs), rows: pageMoney.data ? rowsByIsrc(pageMoney.data.rows) : undefined }),
    [moneyIsrcs, pageMoney.data],
  );
  // The preview panel of a track (D-263): `?open=<isrc>`, an overlay; the grid marks the row, ‹ › and ↑ / ↓ in the
  // panel move to the neighbours of the page (none for an ISRC that is not on it).
  const [open, setOpen] = useUrlParam('open');
  const onOpen = useCallback((key: string | null) => setOpen(key ?? ''), [setOpen]);
  // a step goes from the last track asked, not the one drawn: two quick ↓ move two rows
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
  const hasPrev = open !== '' && neighbour(open, -1) !== undefined;
  const hasNext = open !== '' && neighbour(open, 1) !== undefined;
  // The P1 drill-down (B or ours of an account and month) opens the list sorted by that column, largest first; the
  // column travels in the router state, so the link itself stays `/tracks?account&month`.
  const location = useLocation();
  const sortByState = (location.state as { sortBy?: unknown } | null)?.sortBy;
  const defaultSort = sortByState === 'B' || sortByState === 'ours' ? ([sortByState, 'desc'] as const) : undefined;
  const columns = useMemo(() => trackColumns(true), []);
  const needle = q.trim().toLocaleLowerCase('ru');
  const fullRows = useMemo(
    () =>
      summary.data
        ? summary.data.items
            .filter((i) => (i.months?.count ?? 0) > 0)
            .map(rowOfSummary)
            .filter(
              (i) =>
                needle === '' ||
                [i.isrc, i.title, i.meta?.title ?? '', i.meta?.version ?? '', i.artistName, ...i.artists.map((a) => a.pseudonym), ...i.upcs].some((x) =>
                  x.toLocaleLowerCase('ru').includes(needle),
                ),
            )
        : [],
    [summary.data, needle],
  );
  const emptyAction = (
    <Link to="/sources" className="text-accent hover:underline">
      {t.toSources}
    </Link>
  );
  return (
    <div data-testid="tracks-page">
      <PageHeader
        title={t.title}
      />
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <ActionButton name="create-track" op="POST /tracks" icon={<PlusIcon className="size-4" />} onPress={() => setCreating(true)}>
          {t.create}
        </ActionButton>
        {scoped ? (
          <div className="flex items-center gap-2 text-sm" data-testid="tracks-scope">
            {fmt(t.scope, { account: account || '—', month: month || '—' })}
            <button
              type="button"
              className="text-accent hover:underline"
              data-testid="action-clear-scope"
              onClick={() => {
                setAccount('');
                setMonth('');
              }}
            >
              {t.clearScope}
            </button>
          </div>
        ) : null}
        <SearchInput name="tracks-q" label={ru.common.search} placeholder={scoped ? t.q : t.qCatalog} value={q} onChange={(v) => setParam('q', v)} />
      </div>
      {scoped ? (
        <QueryView query={summary} money isEmpty={(d) => d.items.length === 0} emptyMessage={t.empty} emptyAction={emptyAction}>
          {() => (
            <div className="flex flex-col gap-2">
              <span className="text-xs text-muted" data-testid="tracks-count">
                {fmt(t.count, { n: fullRows.length })}
              </span>
              <DataGrid rowData={fullRows} columnDefs={columns} getRowId={(r) => r.isrc} rowTestId={(r) => `track-${r.isrc}`} defaultSort={defaultSort} gridStateKey="grid" />
            </div>
          )}
        </QueryView>
      ) : (
        <>
          <PreviewOverlay open={open !== ''} onClose={() => setOpen('')} label={t.previewLabel}>
            {open ? (
              <TrackPreview
                key={open}
                isrc={open}
                onClose={() => setOpen('')}
                onPrev={hasPrev ? () => step(-1) : undefined}
                onNext={hasNext ? () => step(1) : undefined}
              />
            ) : null}
          </PreviewOverlay>
          {/* a failed money request of the page: its error above the grid, the rows stay (D-255) */}
          {pageMoney.isError && pageMoney.data === undefined ? (
            <div data-testid="tracks-money-error" className="mb-2">
              <PageState variant="error" error={pageMoney.error} onRetry={() => void pageMoney.refetch()} />
            </div>
          ) : null}
          <PageMoney.Provider value={moneyOfPage}>
            <DataGrid
              source={source}
              columnDefs={PAGE_COLUMNS}
              getRowId={pageRowId}
              rowTestId={pageRowTestId}
              gridStateKey="grid"
              rowHeight={60}
              onVisibleRowsChanged={onVisibleRowsChanged}
              openKey={open || null}
              onOpen={onOpen}
            />
          </PageMoney.Provider>
        </>
      )}
      {creating ? <CreateTrackDialog onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

/**
 * The columns of the catalog page (D-262): after the chevron of the preview panel (D-263, the grid's own) the ISRC,
 * what the track directory says of the row (D-250) and what it earned (D-263). Only the ISRC and the title sort, by
 * the server (`displayTitleOf`); a directory cell is empty until its track arrives.
 */
const PAGE_COLUMNS: ColDef<PageRow>[] = [
  {
    colId: 'isrc',
    headerName: t.cols.isrc,
    minWidth: 150,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <EntityLink kind="isrc" id={p.data.isrc} /> : null),
  },
  // the cover, the title and «version · ISRC» of the track (D-242, D-250)
  {
    colId: 'title',
    headerName: t.cols.title,
    minWidth: 240,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <TitleCell isrc={p.data.isrc} title="" /> : null),
  },
  // the pseudonyms of the track in the directory's order (D-166, D-245)
  {
    colId: 'artist',
    headerName: t.cols.artist,
    minWidth: 160,
    sortable: false,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <ArtistsCell isrc={p.data.isrc} /> : null),
  },
  // D-263: the net of the track (all its report months), from the one money request of the page
  {
    colId: 'earned',
    headerName: t.cols.earned,
    headerTooltip: t.cols.earnedHint,
    minWidth: 130,
    sortable: false,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <EarnedCell isrc={p.data.isrc} /> : null),
  },
  // D-172: the label of the open label-history interval; not the book
  {
    colId: 'catalogLabel',
    headerName: ru.catalog.catalogLabel.col,
    headerTooltip: ru.catalog.catalogLabel.hint,
    minWidth: 140,
    sortable: false,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <CatalogLabelCell isrc={p.data.isrc} /> : null),
  },
  {
    colId: 'upcs',
    headerName: t.cols.upcs,
    minWidth: 150,
    sortable: false,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <UpcsCell isrc={p.data.isrc} /> : null),
  },
];

/**
 * The pseudonyms of a row from the cached directory entry; nothing until it arrives. The artists on one line, the
 * participants (D-262) on the next after a chip «участие»; each line is cut with «…», the hint has every name.
 */
function ArtistsCell({ isrc }: { isrc: string }) {
  const entry = useCachedTrackEntry(isrc);
  if (!entry) return null;
  const of = (ids: readonly string[] | null | undefined) => (ids ?? []).flatMap((id) => entry.artists[id] ?? []);
  const artists = of(entry.track?.artists);
  const participants = of(entry.track?.participants);
  return (
    <span className="block min-w-0 truncate leading-normal" title={artistsHint(artists, participants)}>
      <ArtistLinks artists={artists} participants={participants} reportName={entry.track?.reportArtist ?? undefined} />
    </span>
  );
}

/**
 * What a row earned (D-263): the net of its row of the page's money; «…» while the money is asked, «—» for an ISRC
 * without units, «?» for a string that is not an ISRC (it is not asked by pages, D-255).
 */
function EarnedCell({ isrc }: { isrc: string }) {
  const money = useContext(PageMoney);
  const key = isrcKey(isrc);
  if (key === null)
    return (
      <span data-col="earned" data-money-not-asked="true" className="text-muted" title={t.moneyNotAsked}>
        {t.moneyNotAskedMark}
      </span>
    );
  if (!money.asked.has(key) || money.rows === undefined)
    return (
      <span data-col="earned" data-testid="money-pending" className="text-muted">
        {t.moneyPending}
      </span>
    );
  const row = money.rows.get(key);
  return (
    <span data-col="earned" data-no-units={row === undefined ? 'true' : undefined} className="font-medium">
      <MoneyValue sums={row?.sums} col="net" />
    </span>
  );
}

/** The catalog label of a row (D-172) from the cached directory entry. */
function CatalogLabelCell({ isrc }: { isrc: string }) {
  const entry = useCachedTrackEntry(isrc);
  if (!entry) return null;
  const label = entry.track?.catalogLabel ?? null;
  return (
    <span data-col="catalogLabel" data-label-id={label?.id ?? ''}>
      {label?.name ?? ru.catalog.catalogLabel.none}
    </span>
  );
}

/** The UPCs of a row from the cached directory entry, each a link to its release. */
function UpcsCell({ isrc }: { isrc: string }) {
  const entry = useCachedTrackEntry(isrc);
  return (
    <span className="flex flex-col leading-tight">
      {(entry?.track?.upcs ?? []).map((u) => (
        <EntityLink key={u} kind="upc" id={u} />
      ))}
    </span>
  );
}

type P = { data?: TrackRow };
type MoneyCol = 'net' | 'B' | 'C' | 'ours';
/** The value of a money column: the server's string; `null` = no units («—»), `undefined` = not answered yet. */
const moneyValue = (col: MoneyCol) => (p: P) => (p.data?.money === null ? null : p.data?.money?.sums[col]);
/**
 * A money cell: «?» for a row that is not asked by pages (its money is unknown, not absent), «…» until the answer,
 * then the rule of the money blocks (`MoneyValue`: the string, «—» without sums = no units).
 */
const money = (col: MoneyCol) => (p: P) =>
  p.data ? (
    p.data.moneyNotAsked ? (
      <span data-col={col} data-money-not-asked="true" data-testid="money-not-asked" className="text-muted" title={t.moneyNotAsked}>
        {t.moneyNotAskedMark}
      </span>
    ) : p.data.money !== undefined ? (
      <span data-col={col} data-no-units={p.data.money === null ? 'true' : undefined}>
        <MoneyValue sums={p.data.money?.sums} col={col} />
      </span>
    ) : (
      <span data-col={col} data-testid="money-pending" className="text-muted">
        {t.moneyPending}
      </span>
    )
  ) : null;

/**
 * The name of a row (D-250): the track of the directory once the page's `useTracks` brought it, the catalog title
 * until then. The cell reads the cache itself: the grid redraws a cell only when its value changes, and the value of
 * this column stays the catalog text.
 */
function TitleCell({ isrc, title }: { isrc: string; title: string }) {
  return <TrackName isrc={isrc} track={useCachedTrack(isrc)} fallbackTitle={title} />;
}

/** The money columns sort only when every row has its money (`full`); by pages they are not sortable. A row without units («—») sorts before every amount. */
function trackColumns(full: boolean): ColDef<TrackRow>[] {
  const c = t.cols;
  const sums = { comparator: compareDecimal, filter: false, sortable: full, minWidth: 130 };
  return [
    {
      colId: 'isrc',
      headerName: c.isrc,
      minWidth: 150,
      valueGetter: (p) => p.data?.isrc,
      cellRenderer: (p: P) => (p.data ? <EntityLink kind="isrc" id={p.data.isrc} /> : null),
    },
    // D-242: the cover, the title and «version · ISRC» of the track; the cell shows the track of the directory once it
    // arrived (D-250) and the catalog title until then; the filter, sort and export text stays the catalog row's
    {
      colId: 'title',
      headerName: c.title,
      minWidth: 220,
      autoHeight: true,
      valueGetter: (p) => (p.data ? [p.data.meta?.title ?? p.data.title, p.data.meta?.version, p.data.isrc].filter(Boolean).join(' · ') : ''),
      cellRenderer: (p: P) => (p.data ? <TitleCell isrc={p.data.isrc} title={p.data.title} /> : null),
    },
    // The pseudonyms of the registry as links to P12 (D-166); the report string, muted, when the registry names none.
    {
      colId: 'artist',
      headerName: c.artist,
      minWidth: 160,
      wrapText: true,
      autoHeight: true,
      valueGetter: (p) => (p.data ? artistsText(p.data.artists, p.data.artistName) : ''),
      cellRenderer: (p: P) => (p.data ? <ArtistLinks artists={p.data.artists} reportName={p.data.artistName} /> : null),
    },
    // D-172: the label of the open label-history interval; not the book (the money of a row is by the files' label)
    {
      colId: 'catalogLabel',
      headerName: ru.catalog.catalogLabel.col,
      headerTooltip: ru.catalog.catalogLabel.hint,
      minWidth: 140,
      valueGetter: (p) => p.data?.catalogLabelName ?? '',
      cellRenderer: (p: P) =>
        p.data ? (
          <span data-col="catalogLabel" data-label-id={p.data.catalogLabelId ?? ''} title={p.data.catalogFrom ? fmt(ru.catalog.catalogLabel.since, { from: p.data.catalogFrom }) : undefined}>
            {p.data.catalogLabelName ?? ru.catalog.catalogLabel.none}
          </span>
        ) : null,
    },
    {
      colId: 'upcs',
      headerName: c.upcs,
      minWidth: 150,
      valueGetter: (p) => p.data?.upcs.join(', '),
      cellRenderer: (p: P) =>
        p.data ? (
          <span className="flex flex-wrap gap-1">
            {p.data.upcs.map((u) => (
              <EntityLink key={u} kind="upc" id={u} />
            ))}
          </span>
        ) : null,
    },
    // Money columns sort by `compareDecimal` (sign, integer length, digits; no number is made); the API order (by ISRC) is the default.
    { colId: 'net', headerName: m.net, valueGetter: moneyValue('net'), cellRenderer: money('net'), ...sums },
    { colId: 'B', headerName: m.B, valueGetter: moneyValue('B'), cellRenderer: money('B'), ...sums },
    { colId: 'C', headerName: m.C, valueGetter: moneyValue('C'), cellRenderer: money('C'), ...sums },
    { colId: 'ours', headerName: m.ours, valueGetter: moneyValue('ours'), cellRenderer: money('ours'), ...sums },
    {
      colId: 'months',
      headerName: c.months,
      minWidth: 150,
      sortable: full,
      // the report months of the row's units (`MasterRow.months`); nothing for a row without units
      valueGetter: (p) => (p.data?.money?.months ? `${p.data.money.months.count}: ${p.data.money.months.from} – ${p.data.money.months.to}` : ''),
    },
    {
      colId: 'hasSplit',
      headerName: c.hasSplit,
      maxWidth: 130,
      valueGetter: (p) => (p.data?.hasSplit ? t.yes : t.no),
      cellRenderer: (p: P) =>
        p.data ? (
          <FlagChip name="has-split" value={p.data.hasSplit} yes={t.yes} no={t.no} warnOnNo />
        ) : null,
    },
    {
      colId: 'hasParticipations',
      headerName: c.hasParticipations,
      maxWidth: 120,
      valueGetter: (p) => (p.data?.hasParticipations ? t.yes : t.no),
      cellRenderer: (p: P) =>
        p.data ? <FlagChip name="has-participations" value={p.data.hasParticipations} yes={t.yes} no={t.no} /> : null,
    },
  ];
}

function CreateTrackDialog({ onClose }: { onClose: () => void }) {
  const f = ru.actions.fields;
  const [title, setTitle] = useState('');
  const [isrc, setIsrc] = useState('');
  const [upc, setUpc] = useState('');
  const run = useAction(
    () => api.tracks.create({ title: title.trim(), isrc: isrc.trim() || null, upc: upc.trim() || null }),
    { invalidate: 'all', success: (tr) => fmt(t.created, { isrc: tr.isrc ?? tr.title }) },
  );
  return (
    <FormDialog
      isOpen
      onOpenChange={(o) => (o ? null : onClose())}
      title={t.create}
      subtitle={t.createSubtitle}
      footer={
        <ActionButton
          name="create-track-submit" op="POST /tracks"
          isPending={run.isPending}
          isDisabled={title.trim() === ''}
          reason={title.trim() === '' ? ru.actions.hints.fillFields : undefined}
          onPress={() => run.mutate(undefined, { onSuccess: onClose })}
        >
          {ru.common.create}
        </ActionButton>
      }
    >
      <TextField name="track-title" label={f.trackTitle} value={title} onChange={setTitle} isRequired />
      <TextField name="track-isrc" label={f.isrc} value={isrc} onChange={setIsrc} />
      <TextField name="track-upc" label={f.upc} value={upc} onChange={setUpc} />
    </FormDialog>
  );
}
