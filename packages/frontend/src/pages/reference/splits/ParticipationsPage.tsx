import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { ParticipationListItem } from '@erp/shared/api-responses';
import { PlusIcon } from '@heroicons/react/24/outline';
import { splitQueries } from '../../../api/queries/splits';
import { useCachedTrack, useTracks } from '../../../api/queries/tracks';
import { ActionButton } from '../../../components/ActionButton';
import { EntityLink } from '../../../components/EntityLink';
import { PageHeader } from '../../../components/PageHeader';
import { TrackName } from '../../../components/TrackName';
import { DataGrid, type GridSource } from '../../../components/grid/DataGrid';
import { SearchInput } from '../../../components/fields/SearchInput';
import { SelectField } from '../../../components/fields/SelectField';
import { PreviewOverlay } from '../../../components/preview/EntityPanel';
import { ru } from '../../../i18n/ru';
import { useUrlParam } from '../../catalog/components/url';
import { DocumentCell, period } from '../shared';
import { CreateForIsrc } from './IsrcDialogs';
import { ParticipationMark, SplitHistoryPanel } from './SplitHistoryPanel';

const t = ru.reference.participations;
const r = ru.catalog.rules;

const DOCUMENTS = ['approved', 'unconfirmed', 'none'] as const;
type DocumentFilter = (typeof DOCUMENTS)[number];

const rowId = (x: ParticipationListItem) => x.id;
const rowTestId = (x: ParticipationListItem) => `participation-${x.id}`;

/**
 * P16 «Участия» `/participations?q&document&grid&open` (D-285, as P15 of D-283 / D-284): the grid is fed by
 * `GET /participations` page by page (the server finds by `q`, filters by the document and pages; the page and its
 * size live in `?grid=`); the rows on the screen are named by the track directory (`useTracks`). One row per
 * participation: the track, the participant, the terms (percent, base, source), the period and the document. A row
 * opens the panel of its ISRC (`?open=<participation id>`, D-282, the participation of the row framed): the split history and every participation of the
 * track with the rule actions, closing a participation among them.
 */
export function ParticipationsPage() {
  const [q] = useUrlParam('q');
  const [isrcParam] = useUrlParam('isrc'); // an old link `/participations?isrc=` reads as the search
  const [artistId] = useUrlParam('artistId'); // an old link of a pseudonym still filters by it
  const [documentParam] = useUrlParam('document');
  const document: DocumentFilter | '' = (DOCUMENTS as readonly string[]).includes(documentParam)
    ? (documentParam as DocumentFilter)
    : '';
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
  const text = q !== '' ? q : isrcParam;
  // the search goes to the server after a pause of typing
  const [askedQ, setAskedQ] = useState(text.trim());
  useEffect(() => {
    const timer = setTimeout(() => setAskedQ(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const queryClient = useQueryClient();
  const source = useMemo<GridSource<ParticipationListItem>>(
    () => ({
      key: JSON.stringify([askedQ, document, artistId]),
      fetch: async ({ offset, limit }) => {
        const page = await queryClient.fetchQuery(
          splitQueries.participationsPage({
            ...(askedQ ? { q: askedQ } : {}),
            ...(document ? { document } : {}),
            ...(artistId ? { artistId } : {}),
            limit,
            offset,
          }),
        );
        return { rows: page.items, total: page.total };
      },
    }),
    [queryClient, askedQ, document, artistId],
  );
  // the rows on the screen: named by the directory
  const [visible, setVisible] = useState<readonly ParticipationListItem[]>([]);
  const onVisibleRowsChanged = useCallback((rows: ParticipationListItem[]) => {
    setVisible((prev) => (prev.map(rowId).join(',') === rows.map(rowId).join(',') ? prev : rows));
  }, []);
  useTracks(useMemo(() => [...new Set(visible.map((x) => x.isrc))], [visible]));
  // the panel (D-282): `?open=<participation id>` shows the ISRC of the row; ‹ › and ↑ / ↓ move along the rows
  const [open, setOpen] = useUrlParam('open');
  const onOpen = useCallback((key: string | null) => setOpen(key ?? ''), [setOpen]);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const ids = visible.map(rowId);
  const neighbour = (id: string, by: -1 | 1) => {
    const i = ids.indexOf(id);
    return i < 0 ? undefined : ids[i + by];
  };
  const step = (by: -1 | 1) => {
    const target = neighbour(openRef.current, by);
    if (target === undefined) return;
    openRef.current = target;
    setOpen(target);
  };
  const opened = visible.find((x) => x.id === open);
  return (
    <div data-testid="participations-page">
      <PageHeader title={t.title} />
      {/* the toolbar of P5 / P7 / P15 (D-278, D-284): the round button, the search, the document */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <ActionButton
          name="create-participation"
          op="POST /participations"
          icon={<PlusIcon className="size-4" />}
          onPress={() => setCreating(true)}
        >
          {t.create}
        </ActionButton>
        <SearchInput
          name="participations-q"
          label={ru.common.search}
          placeholder={t.qPlaceholder}
          value={text}
          onChange={(v) => setParam('q', v)}
        />
        <div className="w-64">
          <SelectField
            name="participations-document"
            label={t.document}
            hideLabel
            value={document || 'all'}
            onChange={(v) => setParam('document', v === 'all' ? '' : v)}
            options={[
              { id: 'all', label: t.documents.all },
              ...DOCUMENTS.map((x) => ({ id: x, label: t.documents[x] })),
            ]}
          />
        </div>
      </div>
      <PreviewOverlay open={opened !== undefined} onClose={() => setOpen('')} label={ru.reference.splits.panel.label}>
        {opened ? (
          <SplitHistoryPanel
            key={opened.id}
            isrc={opened.isrc}
            focus={opened.id}
            actions
            onClose={() => setOpen('')}
            onPrev={neighbour(opened.id, -1) !== undefined ? () => step(-1) : undefined}
            onNext={neighbour(opened.id, 1) !== undefined ? () => step(1) : undefined}
          />
        ) : null}
      </PreviewOverlay>
      <DataGrid
        source={source}
        columnDefs={COLUMNS}
        getRowId={rowId}
        rowTestId={rowTestId}
        gridStateKey="grid"
        rowHeight={64}
        onVisibleRowsChanged={onVisibleRowsChanged}
        openKey={open || null}
        onOpen={onOpen}
      />
      {creating ? <CreateForIsrc what="participation" onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

/** The columns (D-285): the order is the server's, so none sorts. */
const COLUMNS: ColDef<ParticipationListItem>[] = [
  {
    colId: 'track',
    headerName: t.cols.track,
    minWidth: 260,
    flex: 2,
    sortable: false,
    valueGetter: (p) => p.data?.isrc,
    cellRenderer: (p: { data?: ParticipationListItem }) => (p.data ? <TitleCell isrc={p.data.isrc} /> : null),
  },
  {
    colId: 'pseudonym',
    headerName: t.cols.pseudonym,
    minWidth: 180,
    sortable: false,
    valueGetter: (p) => p.data?.pseudonym,
    cellRenderer: (p: { data?: ParticipationListItem }) =>
      p.data ? (
        <span className="flex items-center gap-1">
          <ParticipationMark />
          <EntityLink kind="artist" id={p.data.artistId} label={p.data.pseudonym} />
        </span>
      ) : null,
  },
  {
    colId: 'terms',
    headerName: t.cols.terms,
    minWidth: 240,
    flex: 1,
    sortable: false,
    valueGetter: (p) => p.data?.percent,
    cellRenderer: (p: { data?: ParticipationListItem }) => (p.data ? <TermsCell part={p.data} /> : null),
  },
  {
    colId: 'period',
    headerName: t.cols.period,
    minWidth: 180,
    sortable: false,
    valueGetter: (p) => (p.data ? period(p.data.validFrom, p.data.validTo) : ''),
  },
  {
    colId: 'document',
    headerName: t.cols.document,
    minWidth: 150,
    sortable: false,
    valueGetter: (p) => p.data?.documentStatus,
    cellRenderer: (p: { data?: ParticipationListItem }) =>
      p.data ? <DocumentCell id={p.data.documentId} status={p.data.documentStatus} /> : null,
  },
];

function TitleCell({ isrc }: { isrc: string }) {
  return <TrackName isrc={isrc} track={useCachedTrack(isrc)} />;
}

/** «10 %» over «от получено · из пула артистов», the source pseudonym after it when the money comes from its share. */
function TermsCell({ part }: { part: ParticipationListItem }) {
  const funded = ru.signalsPage.funded[part.fundedFrom as keyof typeof ru.signalsPage.funded];
  return (
    <span className="flex min-w-0 flex-col leading-snug" data-col="terms">
      <span className="font-medium">{part.percent} %</span>
      <span className="truncate text-xs text-muted" title={`${r.bases[part.base]} · ${funded}`}>
        {r.bases[part.base]} · {funded}
        {part.fromArtistId ? (
          <>
            {' · '}
            {t.from}{' '}
            <EntityLink kind="artist" id={part.fromArtistId} label={part.fromPseudonym ?? part.fromArtistId} />
          </>
        ) : null}
      </span>
    </span>
  );
}
