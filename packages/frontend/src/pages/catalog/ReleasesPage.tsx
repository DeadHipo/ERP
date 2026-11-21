import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { MasterRow } from '@erp/shared/api-responses';
import { upcKey } from '@erp/shared/upc';
import { releaseQueries, useCachedReleaseEntry, useReleases } from '../../api/queries/releases';
import { useMasterRows } from '../../api/queries/money';
import { ArtistLinks, artistsHint } from '../../components/ArtistLinks';
import { EntityLink } from '../../components/EntityLink';
import { PageHeader } from '../../components/PageHeader';
import { PageState } from '../../components/PageState';
import { ActionButton } from '../../components/ActionButton';
import { DataGrid, type GridSource } from '../../components/grid/DataGrid';
import { TextField } from '../../components/fields/TextField';
import { MoneyValue } from '../../components/money-blocks/MoneyCells';
import { rowsByUpc } from '../../components/money-blocks/rows';
import { ReleaseName } from '../../components/ReleaseName';
import { PreviewOverlay } from '../../components/preview/EntityPanel';
import { ru } from '../../i18n/ru';
import { ReleaseImportDialog } from './ReleaseImportDialog';
import { ReleasePreview } from './release/ReleasePreview';
import { useLabel } from '../../lib/label';
import { useUrlParam } from './components/url';

const t = ru.catalog.releases;

/** A row of the catalog page (D-273): its UPC; everything else comes from the release directory and the page's money. */
type PageRow = { upc: string };
const pageRowId = (r: PageRow) => r.upc;
const pageRowTestId = (r: PageRow) => `release-${r.upc}`;

/** The money of the rows on the screen (D-273): one `POST /money/master/query` at the grain `upc`. */
const PageMoney = createContext<{ asked: ReadonlySet<string>; rows: Map<string, MasterRow> | undefined }>({ asked: new Set(), rows: undefined });

/** The label of the page, for the title and the registry row of a release (D-270). */
const PageLabel = createContext('');

/**
 * P7 «Релизы» (D-273), after P5: `GET /releases/catalog` gives one page of UPCs (the server finds by title or UPC,
 * sorts by UPC, title or date, pages); the rows on the screen are named by the release directory (`useReleases`,
 * `POST /releases/query`) and earn by one `POST /money/master/query` at the grain `upc`. A row click opens the release
 * panel (`?open=<upc>`). The registry view `?view=registry` is gone (D-277): the registry row of a release is in its panel
 * and on its card; the button loads the registry.
 */
export function ReleasesPage() {
  const [q, setQ] = useUrlParam('q');
  const { labelId } = useLabel();
  const [importing, setImporting] = useState(false);
  // a new registry may add UPCs to the list (D-271): the source is asked again after the import dialog closes
  const [version, setVersion] = useState(0);
  // the search goes to the server after a pause of typing
  const [askedQ, setAskedQ] = useState(q.trim());
  useEffect(() => {
    const timer = setTimeout(() => setAskedQ(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  const queryClient = useQueryClient();
  const source = useMemo<GridSource<PageRow>>(
    () => ({
      key: JSON.stringify([labelId, askedQ, version]),
      fetch: async ({ offset, limit, sort }) => {
        const sortBy = sort?.[0] === 'title' ? 'title' : 'upc';
        const page = await queryClient.fetchQuery(releaseQueries.catalog({ labelId, q: askedQ, sort: sortBy, dir: sort?.[1] ?? 'asc', limit, offset }));
        return { rows: page.upcs.map((upc) => ({ upc })), total: page.total };
      },
    }),
    [queryClient, labelId, askedQ, version],
  );
  const [visible, setVisible] = useState<readonly string[]>([]);
  const onVisibleRowsChanged = useCallback((rows: PageRow[]) => {
    const next = rows.map((r) => r.upc);
    setVisible((prev) => (prev.join(',') === next.join(',') ? prev : next));
  }, []);
  useReleases(visible);
  const moneyUpcs = useMemo(() => [...new Set(visible.flatMap((u) => upcKey(u) ?? []))].sort(), [visible]);
  const pageMoney = useMasterRows({ kind: 'upcs', upcs: moneyUpcs }, 'upc', { enabled: moneyUpcs.length > 0 });
  const moneyOfPage = useMemo(() => ({ asked: new Set(moneyUpcs), rows: pageMoney.data ? rowsByUpc(pageMoney.data.rows) : undefined }), [moneyUpcs, pageMoney.data]);
  // the preview panel (D-263): `?open=<upc>`; ‹ › and ↑ / ↓ move to the neighbours of the page
  const [open, setOpen] = useUrlParam('open');
  const onOpen = useCallback((key: string | null) => setOpen(key ?? ''), [setOpen]);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const neighbour = (upc: string, by: -1 | 1) => {
    const i = visible.indexOf(upc);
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
  return (
    <div data-testid="releases-page">
      <PageHeader
        title={t.title}
        subtitle={t.subtitle}
        toolbar={
          <ActionButton name="import-releases" write={false} op="POST /releases/preview" variant="secondary" onPress={() => setImporting(true)}>
            {t.import}
          </ActionButton>
        }
      />
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div className="w-72">
          <TextField name="releases-q" label={t.qCatalog} value={q} onChange={setQ} type="search" />
        </div>
      </div>
      {importing ? (
        <ReleaseImportDialog
          onClose={() => {
            setImporting(false);
            setVersion((v) => v + 1);
          }}
        />
      ) : null}
      <>
          <PreviewOverlay open={open !== ''} onClose={() => setOpen('')} label={t.previewLabel}>
            {open ? (
              <ReleasePreview key={open} upc={open} onClose={() => setOpen('')} onPrev={hasPrev ? () => step(-1) : undefined} onNext={hasNext ? () => step(1) : undefined} />
            ) : null}
          </PreviewOverlay>
          {pageMoney.isError && pageMoney.data === undefined ? (
            <div data-testid="releases-money-error" className="mb-2">
              <PageState variant="error" error={pageMoney.error} onRetry={() => void pageMoney.refetch()} />
            </div>
          ) : null}
          <PageLabel.Provider value={labelId}>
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
          </PageLabel.Provider>
      </>
    </div>
  );
}

const c = t.cols;

/** The columns of the catalog page (D-273, D-276): the UPC and the title sort on the server; the date and type are under the title. */
const PAGE_COLUMNS: ColDef<PageRow>[] = [
  {
    colId: 'upc',
    headerName: c.upc,
    minWidth: 150,
    valueGetter: (p) => p.data?.upc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <EntityLink kind="upc" id={p.data.upc} /> : null),
  },
  { colId: 'title', headerName: c.title, minWidth: 240, valueGetter: (p) => p.data?.upc, cellRenderer: (p: { data?: PageRow }) => (p.data ? <TitleCell upc={p.data.upc} /> : null) },
  { colId: 'artist', headerName: c.artist, minWidth: 160, sortable: false, valueGetter: (p) => p.data?.upc, cellRenderer: (p: { data?: PageRow }) => (p.data ? <ArtistsCell upc={p.data.upc} /> : null) },
  { colId: 'trackCount', headerName: c.trackCount, maxWidth: 110, sortable: false, valueGetter: (p) => p.data?.upc, cellRenderer: (p: { data?: PageRow }) => (p.data ? <TrackCountCell upc={p.data.upc} /> : null) },
  {
    colId: 'earned',
    headerName: t.earned,
    headerTooltip: t.earnedHint,
    minWidth: 130,
    sortable: false,
    valueGetter: (p) => p.data?.upc,
    cellRenderer: (p: { data?: PageRow }) => (p.data ? <EarnedCell upc={p.data.upc} /> : null),
  },
];

function TitleCell({ upc }: { upc: string }) {
  const entry = useCachedReleaseEntry(upc);
  const labelId = useContext(PageLabel);
  return <ReleaseName upc={upc} release={entry?.release} labelId={labelId} />;
}

function ArtistsCell({ upc }: { upc: string }) {
  const entry = useCachedReleaseEntry(upc);
  if (!entry?.release) return null;
  const of = (ids: readonly string[] | null | undefined) => (ids ?? []).flatMap((id) => entry.artists[id] ?? []);
  const artists = of(entry.release.artists);
  const participants = of(entry.release.participants);
  return (
    <span className="block min-w-0 truncate leading-normal" title={artistsHint(artists, participants)}>
      <ArtistLinks artists={artists} participants={participants} reportName={entry.release.reportArtist ?? undefined} />
    </span>
  );
}

function TrackCountCell({ upc }: { upc: string }) {
  const entry = useCachedReleaseEntry(upc);
  if (!entry?.release) return null;
  return <span data-col="trackCount">{entry.release.isrcs?.length ?? '—'}</span>;
}

/** What a release earned (D-273): the net of its row of the page's money; «…» while asked, «—» without units. */
function EarnedCell({ upc }: { upc: string }) {
  const money = useContext(PageMoney);
  const key = upcKey(upc);
  if (key === null || !money.asked.has(key) || money.rows === undefined)
    return (
      <span data-col="earned" data-testid="money-pending" className="text-muted">
        {key === null ? '—' : t.moneyPending}
      </span>
    );
  const row = money.rows.get(key);
  return (
    <span data-col="earned" data-no-units={row === undefined ? 'true' : undefined} className="font-medium">
      <MoneyValue sums={row?.sums} col="net" />
    </span>
  );
}
