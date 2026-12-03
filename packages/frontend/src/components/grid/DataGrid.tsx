import { useCallback, useEffect, useMemo, useRef } from 'react';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef, GridApi, GridReadyEvent, IDatasource, PaginationChangedEvent, RowClassParams } from 'ag-grid-community';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import { useSearchParams } from 'react-router-dom';
import { GRID_THEME } from './theme';
import { AG_GRID_LOCALE_RU } from './locale-ru';
import { useOperator } from '../../lib/operator';
import { ru } from '../../i18n/ru';

/** Page sizes of every list: a client-side grid pages its rows, a grid of a data source asks the server (D-262). */
export const PAGE_SIZES = [50, 100, 500];
const DEFAULT_COL_DEF: ColDef = { sortable: true, filter: true, resizable: true, flex: 1, minWidth: 90 };

/** The state of a grid: sort, filter and, for a grid of a data source (D-262), page and size. */
type GridState = { s?: [string, 'asc' | 'desc'][]; f?: Record<string, unknown>; p?: number; z?: number };

// The state of a client-side grid in one URL parameter, compact JSON: {"s":[["colId","asc"]],"f":{"colId":{...}}}.
function readState(raw: string | null): GridState {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as GridState;
  } catch {
    return {};
  }
}

/** A whole number of the URL (`page`, `size`), or undefined: digits only, no number parsing (R1 bans `Number(`). */
function urlInt(raw: string | null): number | undefined {
  if (raw === null || !/^\d{1,6}$/.test(raw)) return undefined;
  return [...raw].reduce((n, c) => n * 10 + '0123456789'.indexOf(c), 0);
}

/**
 * The state of a grid of a data source in readable parameters (D-262): `page` (from 1), `size`, `sort` (a column
 * id) and `dir` (`desc`; asc is the default); the first page, the default size and no sort are not written.
 */
function readSourceState(params: URLSearchParams): GridState {
  const page = urlInt(params.get('page'));
  const size = urlInt(params.get('size'));
  const sort = params.get('sort');
  return {
    ...(page !== undefined && page > 1 ? { p: page - 1 } : {}),
    ...(size !== undefined ? { z: size } : {}),
    ...(sort ? { s: [[sort, params.get('dir') === 'desc' ? 'desc' : 'asc']] as [string, 'asc' | 'desc'][] } : {}),
  };
}

/** One page asked of a data source (D-262): the rows to skip, the page size and the sort of the grid (one column). */
export interface GridSourceRequest {
  offset: number;
  limit: number;
  sort: readonly [string, 'asc' | 'desc'] | null;
}

/**
 * The rows of a grid from the server (D-262): AG Grid's infinite row model, one request per page. `key` names
 * everything outside the grid that the rows depend on (a search, a label): when it changes, the rows are asked again
 * from the first page. `fetch` answers one page and the size of the whole list.
 */
export interface GridSource<T> {
  key: string;
  fetch: (req: GridSourceRequest) => Promise<{ rows: T[]; total: number }>;
}

/**
 * The one list component (17 §5): AG Grid Community, one theme on the HeroUI variables, Russian texts, client-side
 * rows with pagination 50 / 100 / 500. Rows are addressable as `[row-id="<key>"]` (AG Grid's own `row-id` attribute on
 * `.ag-row`, set from `getRowId`). Sort and filter live in the URL under `gridStateKey` when it is given.
 *
 * With `source` instead of `rowData` (D-262) the rows come from the server page by page, under the same pager:
 * the sort of a column header is the server's (one column; a column the server cannot sort says `sortable: false`),
 * there is no column filter, and the page and its size live in the URL beside the sort.
 */
export function DataGrid<T>(props: {
  /** The rows of a client-side grid; omitted with `source`. */
  rowData?: readonly T[];
  /** The rows from the server, page by page (D-262); replaces `rowData`. */
  source?: GridSource<T>;
  columnDefs: ColDef<T>[];
  /** Required: the stable key of a row (ISRC, UPC, id, `account|month`, group key). */
  getRowId: (row: T) => string;
  onRowClicked?: (row: T) => void;
  /** URL parameter that keeps the sort and filter model; omit for a grid whose state is not shared. */
  gridStateKey?: string;
  /** CSS height of the grid box; the default fills the viewport under the page header. */
  height?: string;
  pageSize?: number;
  loading?: boolean;
  /** A `data-testid` for the row element (e.g. `queue-group-<kind>-<id>`), set when AG Grid creates the row. */
  rowTestId?: (row: T) => string;
  /** More `data-*` attributes of the row element (P28 `import-row-<line>` with `data-action`, `data-group`, D-172). */
  rowAttributes?: (row: T) => Record<string, string>;
  /** The grid grows with its rows (no inner scroll, every row of the page is in the DOM): for short lists. */
  autoHeight?: boolean;
  /** The height of a row in px (default 36). A grid of a data source has no auto-height (AG Grid's infinite row model): a taller cell needs it. */
  rowHeight?: number;
  /** `false` for a list paged by the server (the page has its own pager): one pagination control per grid. */
  pagination?: boolean;
  /**
   * The row whose preview panel is open (D-263), by `getRowId`; with `onOpen` the grid has a first column of
   * chevrons (`row-open-<key>`), a click anywhere on a row (not on its links and buttons) opens it, and the open row
   * is marked (`data-open="true"`); the panel itself (an overlay) moves between the rows.
   */
  openKey?: string | null;
  /** Opens (a key) or closes (`null`) the preview panel of a row (D-263). */
  onOpen?: (key: string | null) => void;
  /** The sort applied when the URL carries no grid state (e.g. the P1 drill-down sorts by B or ours). */
  defaultSort?: readonly [string, 'asc' | 'desc'];
  /**
   * The rows of the current page after filter and sort, whenever they change (page, sort, filter, data): P5 asks the
   * money of exactly these rows (D-162).
   */
  onVisibleRowsChanged?: (rows: T[]) => void;
}) {
  const [params, setParams] = useSearchParams();
  const apiRef = useRef<GridApi<T> | null>(null);
  const key = props.gridStateKey;
  const source = props.source;
  const sourced = source !== undefined;
  const urlState = sourced ? readSourceState(params) : readState(key ? params.get(key) : null);

  const save = useCallback(() => {
    const api = apiRef.current;
    if (!api || !key) return;
    const sort = api
      .getColumnState()
      .filter((c) => c.sort)
      .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0))
      .map((c) => [c.colId, c.sort] as [string, 'asc' | 'desc']);
    if (sourced) {
      // a grid of a data source: readable parameters (`page` from 1, `size`, `sort`, `dir`), the defaults not written
      const page = api.paginationGetCurrentPage();
      const size = api.paginationGetPageSize();
      const first = sort[0];
      const want: Record<string, string | null> = {
        page: page > 0 ? String(page + 1) : null,
        size: size !== PAGE_SIZES[0] ? String(size) : null,
        sort: first ? first[0] : null,
        dir: first && first[1] === 'desc' ? 'desc' : null,
      };
      setParams(
        (prev) => {
          if (Object.entries(want).every(([k, v]) => prev.get(k) === v)) return prev;
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(want)) {
            if (v === null) next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true },
      );
      return;
    }
    const filter = api.getFilterModel() as Record<string, unknown>;
    const empty = sort.length === 0 && Object.keys(filter).length === 0;
    const value = empty ? null : JSON.stringify({ s: sort.length ? sort : undefined, f: Object.keys(filter).length ? filter : undefined });
    setParams(
      (prev) => {
        if ((prev.get(key) ?? null) === value) return prev;
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  }, [key, setParams, sourced]);

  // the data source of the grid (D-262), set below; read by `onGridReady`, which attaches it once the URL state is applied
  const datasourceRef = useRef<IDatasource | undefined>(undefined);
  const defaultSort = props.defaultSort;
  const onGridReady = useCallback(
    (e: GridReadyEvent<T>) => {
      apiRef.current = e.api;
      if (!key) {
        if (defaultSort) e.api.applyColumnState({ state: [{ colId: defaultSort[0], sort: defaultSort[1], sortIndex: 0 }] });
        if (datasourceRef.current) e.api.setGridOption('datasource', datasourceRef.current);
        return;
      }
      const state = sourced ? readSourceState(params) : readState(params.get(key));
      const sort = state.s?.length ? state.s : defaultSort ? [defaultSort] : [];
      if (sort.length) e.api.applyColumnState({ state: sort.map(([colId, dir], i) => ({ colId, sort: dir, sortIndex: i })) });
      if (state.f) e.api.setFilterModel(state.f);
      // a data source is attached only now, so its first request already has the sort of the URL (D-262)
      if (datasourceRef.current) e.api.setGridOption('datasource', datasourceRef.current);
    },
    // The initial URL state is applied once, when the grid is created.
    [key, defaultSort],
  );

  // A cell with action buttons changes its height when the operator name appears or a row's state changes after an
  // action; AG Grid measures auto-height cells only when told, else two rows overlap (stage 6 product finding 2).
  const { operator } = useOperator();
  useEffect(() => {
    apiRef.current?.resetRowHeights();
  }, [operator, props.rowData]);
  const onRowDataUpdated = useCallback(() => {
    apiRef.current?.resetRowHeights();
  }, []);

  const onVisibleRowsChanged = props.onVisibleRowsChanged;
  const emitVisible = useCallback(() => {
    const api = apiRef.current;
    if (!api || !onVisibleRowsChanged) return;
    const size = api.paginationGetPageSize();
    const first = api.paginationGetCurrentPage() * size;
    const rows: T[] = [];
    if (sourced) {
      // the rows of a data source: the loaded rows of the page (a page still loading has none yet)
      for (let i = first; i < first + size; i += 1) {
        const data = api.getDisplayedRowAtIndex(i)?.data;
        if (data !== undefined) rows.push(data);
      }
    } else {
      let i = 0;
      api.forEachNodeAfterFilterAndSort((node) => {
        if (i >= first && i < first + size && node.data !== undefined) rows.push(node.data);
        i += 1;
      });
    }
    onVisibleRowsChanged(rows);
  }, [onVisibleRowsChanged, sourced]);

  const getRowIdFn = useCallback((p: { data: T }) => props.getRowId(p.data), [props]);

  // The preview panel of a row (D-263): a first column of chevrons, the open row marked, the focus follows.
  const { openKey = null, onOpen, getRowId } = props;
  const openColumn = useMemo<ColDef<T> | null>(
    () =>
      onOpen
        ? {
            colId: '_open',
            headerName: '',
            minWidth: 52,
            maxWidth: 52,
            sortable: false,
            filter: false,
            resizable: false,
            suppressMovable: true,
            cellStyle: { display: 'flex', alignItems: 'center' },
            cellRenderer: (p: { data?: T }) => {
              if (p.data === undefined) return null;
              const key = getRowId(p.data);
              const open = key === openKey;
              return (
                <button
                  type="button"
                  className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-default hover:text-foreground"
                  data-testid={`row-open-${key}`}
                  aria-label={open ? ru.common.preview.close : ru.common.preview.open}
                  aria-expanded={open}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(open ? null : key);
                  }}
                >
                  <ChevronRightIcon className={`size-4 transition-transform ${open ? 'rotate-180' : ''}`} />
                </button>
              );
            },
          }
        : null,
    [onOpen, openKey, getRowId],
  );
  const columnDefs = useMemo(() => (openColumn ? [openColumn, ...props.columnDefs] : props.columnDefs), [openColumn, props.columnDefs]);
  const rowClassRules = useMemo(
    () => (onOpen ? { 'ag-row-open': (p: RowClassParams<T>) => p.data !== undefined && getRowId(p.data) === openKey } : undefined),
    [onOpen, openKey, getRowId],
  );
  // the mark of the open row moves with it: the rows are drawn again (their classes are set when a row is drawn)
  useEffect(() => {
    if (onOpen) apiRef.current?.redrawRows();
  }, [openKey, onOpen]);
  const localeText = useMemo(() => AG_GRID_LOCALE_RU, []);
  // a grid of a data source takes its size from the URL: one request is one page (`cacheBlockSize`), so a new size is
  // a new grid (the `key` of `AgGridReact` below)
  const pageSize = sourced && urlState.z && PAGE_SIZES.includes(urlState.z) ? urlState.z : (props.pageSize ?? PAGE_SIZES[0]);
  const openKeyRef = useRef(openKey);
  openKeyRef.current = openKey;
  const rowTestId = props.rowTestId;
  const rowAttributes = props.rowAttributes;
  // the attributes of a row are set when the row is created: new data under the same row id (a refetch after an
  // action changed a state) redraws the rows, so `rowAttributes` read the new data
  const hasRowAttributes = rowAttributes !== undefined;
  useEffect(() => {
    if (hasRowAttributes && props.rowData) apiRef.current?.redrawRows();
  }, [hasRowAttributes, props.rowData]);
  const processRowPostCreate = useCallback(
    (p: { eRow: HTMLElement; node: { data?: T } }) => {
      if (rowTestId && p.node.data) p.eRow.setAttribute('data-testid', rowTestId(p.node.data));
      if (p.node.data && openKeyRef.current !== null && getRowId(p.node.data) === openKeyRef.current) p.eRow.setAttribute('data-open', 'true');
      if (rowAttributes && p.node.data) for (const [k, v] of Object.entries(rowAttributes(p.node.data))) p.eRow.setAttribute(k, v);
    },
    [rowTestId, rowAttributes, getRowId],
  );

  // The data source (D-262). The page of the URL is reached once, after the first answer gives the size of the list
  // (AG Grid knows no page beyond the rows it has seen); until then the page of the grid is not written back.
  const fetchRef = useRef(source?.fetch);
  fetchRef.current = source?.fetch;
  const pendingPage = useRef(sourced ? (urlState.p ?? 0) : 0);
  const sourceKey = source?.key;
  const datasource = useMemo<IDatasource | undefined>(
    () =>
      sourceKey === undefined
        ? undefined
        : {
            getRows: (p) => {
              const fetch = fetchRef.current;
              if (!fetch) return p.failCallback();
              const first = p.sortModel[0];
              // the loading overlay of the grid while a page is asked (the rows of a new page are empty until then)
              apiRef.current?.setGridOption('loading', true);
              const done = () => apiRef.current?.setGridOption('loading', false);
              fetch({ offset: p.startRow, limit: p.endRow - p.startRow, sort: first ? [first.colId, first.sort] : null }).then(
                ({ rows, total }) => {
                  done();
                  p.successCallback(rows, total);
                  const page = pendingPage.current;
                  if (page > 0) {
                    pendingPage.current = 0;
                    apiRef.current?.paginationGoToPage(page);
                  }
                },
                () => {
                  done();
                  p.failCallback();
                },
              );
            },
          },
    [sourceKey],
  );
  datasourceRef.current = datasource;
  // a new key (a new search, another label) asks the rows again from the first page: AG Grid does it for a new
  // datasource; the URL forgets the page (not on the first render, which reads it and attaches it in `onGridReady`)
  const seenKey = useRef(sourceKey);
  useEffect(() => {
    if (seenKey.current === sourceKey) return;
    seenKey.current = sourceKey;
    pendingPage.current = 0;
    if (datasource) apiRef.current?.setGridOption('datasource', datasource);
    save();
  }, [sourceKey, datasource, save]);
  const onPaginationChanged = useCallback(
    (e: PaginationChangedEvent<T>) => {
      emitVisible();
      if (sourced && (e.newPage || e.newPageSize) && pendingPage.current === 0) save();
    },
    [emitVisible, sourced, save],
  );
  // a new sort of a data source starts from the first page
  const onSortChanged = useCallback(() => {
    if (sourced) apiRef.current?.paginationGoToPage(0);
    save();
  }, [sourced, save]);
  // a grid of a data source has one row height: every cell is centred in it vertically (a two-line title, a one-line
  // number alike)
  const defaultColDef = useMemo<ColDef>(
    () => (sourced ? { ...DEFAULT_COL_DEF, filter: false, cellStyle: { display: 'flex', alignItems: 'center' } } : DEFAULT_COL_DEF),
    [sourced],
  );

  return (
    <div
      data-testid="data-grid"
      style={props.autoHeight ? undefined : { height: props.height ?? 'calc(100vh - 16rem)', minHeight: 360 }}
    >
      <AgGridReact<T>
        key={sourced ? `source-${pageSize}` : 'rows'}
        theme={GRID_THEME}
        {...(sourced
          ? {
              rowModelType: 'infinite' as const,
              cacheBlockSize: pageSize,
              maxBlocksInCache: 10,
              maxConcurrentDatasourceRequests: 1,
            }
          : { rowData: (props.rowData ?? []) as T[] })}
        columnDefs={columnDefs}
        defaultColDef={defaultColDef}
        rowClassRules={rowClassRules}
        rowClass={onOpen ? 'cursor-pointer' : undefined}
        getRowId={getRowIdFn}
        localeText={localeText}
        pagination={props.pagination !== false}
        paginationPageSize={pageSize}
        paginationPageSizeSelector={props.pagination === false ? false : PAGE_SIZES}
        rowHeight={props.rowHeight ?? 36}
        // a grid of a data source sets its loading overlay itself (`getRows`)
        {...(sourced ? {} : { loading: props.loading })}
        domLayout={props.autoHeight ? 'autoHeight' : 'normal'}
        processRowPostCreate={processRowPostCreate}
        onGridReady={onGridReady}
        onRowDataUpdated={onRowDataUpdated}
        onSortChanged={onSortChanged}
        onFilterChanged={save}
        onModelUpdated={emitVisible}
        onPaginationChanged={onPaginationChanged}
        onRowClicked={(e) => {
          if (e.data && props.onRowClicked) props.onRowClicked(e.data);
          // D-263: a click anywhere on the row opens its panel, except on a link or a button of the row (an artist,
          // the ISRC, a UPC keep their own navigation; the chevron toggles itself)
          if (e.data && onOpen && !(e.event?.target instanceof Element && e.event.target.closest('a, button'))) onOpen(getRowId(e.data));
        }}
        suppressCellFocus={false}
        // Every column is in the DOM even when the grid scrolls sideways (a few columns per grid; the hooks of the
        // right-hand cells must exist on a narrow screen).
        suppressColumnVirtualisation
      />
    </div>
  );
}
