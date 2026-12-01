import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ColDef } from 'ag-grid-community';
import type { z } from 'zod';
import type { pubV2FileSchema, pubV2PreviewSchema, pubV2SongwriterSchema } from '@erp/shared/api-responses';
import * as api from '../../../api/client';
import { useAction } from '../../../api/queries/core';
import { publishingV2Queries } from '../../../api/queries/publishing';
import { ActionButton } from '../../../components/ActionButton';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { CardTabs } from '../../../components/EntityCard';
import { Money } from '../../../components/Money';
import { SimpleTable, Td } from '../../../components/MoneyTable';
import { PageHeader } from '../../../components/PageHeader';
import { QueryView } from '../../../components/PageState';
import { DataGrid } from '../../../components/grid/DataGrid';
import { UploadForm } from '../../../components/fields/UploadForm';
import { fmt, ru } from '../../../i18n/ru';
import { useLabel, useWriteLabel } from '../../../lib/label';
import { compareDecimal, formatCount } from '../../../lib/money';
import { LinksTab } from './LinksTab';
import { TracksTab } from './TracksTab';

const t = ru.reference.publishingV2;
type Songwriter = z.output<typeof pubV2SongwriterSchema>;
type PubFile = z.output<typeof pubV2FileSchema>;

type Preview = z.output<typeof pubV2PreviewSchema>;
const PREVIEW_TOTALS = ['periods', 'rows', 'payable', 'declared', 'difference', 'writers', 'writersNew', 'unlinked', 'songsNew', 'waiting'] as const;

/** One cell of the preview totals: money as `Money`, counts as text; `data-value` = the API value. */
function previewTotal(p: Preview, k: (typeof PREVIEW_TOTALS)[number]): { value: string | null; money: boolean } {
  switch (k) {
    case 'periods':
      return { value: p.periods.join(', '), money: false };
    case 'rows':
      return { value: formatCount(p.rowCount), money: false };
    case 'payable':
      return { value: p.payable, money: true };
    case 'declared':
      return { value: p.declaredPayable, money: true };
    case 'difference':
      return { value: p.difference, money: true };
    case 'writers':
      return { value: formatCount(p.songwriters.total), money: false };
    case 'writersNew':
      return { value: formatCount(p.songwriters.new), money: false };
    case 'unlinked':
      return { value: formatCount(p.songwriters.unlinked), money: false };
    case 'songsNew':
      return { value: formatCount(p.songs.new), money: false };
    case 'waiting':
      return { value: p.waiting, money: true };
  }
}

/**
 * D-312: a report is checked before it is loaded. «Проверить» sends the file to `POST /publishing-v2/files/preview`
 * (nothing written) and shows what the load would do; «Загрузить» sends the same file with the files the preview said it
 * replaces (`expectReplaces`): if the quarter changed meanwhile the API answers 409 preview_stale and nothing is written.
 */
function Upload() {
  const { labelId, closed } = useWriteLabel();
  const [checked, setChecked] = useState<{ file: File; preview: Preview } | null>(null);
  const read = useAction((file: File) => api.publishingV2.preview(file, labelId), { invalidate: 'reference' });
  const load = useAction(
    (v: { file: File; preview: Preview }) =>
      api.publishingV2.upload(v.file, labelId, v.preview.replaces.length > 0, v.preview.replaces.map((f) => f.id)),
    { invalidate: 'all', success: (r) => fmt(t.uploaded, { name: r.fileName }) },
  );
  const p = checked?.preview;
  return (
    <div className="flex flex-col gap-3">
      <UploadForm
        testId="upload-publishing-v2"
        field="upload-publishing-v2"
        action="upload-publishing-v2"
        op="POST /publishing-v2/files/preview"
        label={t.upload}
        submitText={t.previewAction}
        accept=".xlsx"
        isPending={read.isPending}
        closed={closed}
        onSubmit={(file, reset) => {
          setChecked(null);
          read.mutate(file, { onSuccess: (preview) => setChecked({ file, preview }), onSettled: reset });
        }}
      />
      {checked && p ? (
        <section className="flex flex-col gap-3 rounded-xl border border-border p-4" data-testid="pubv2-preview" data-file={p.fileName}>
          <div>
            <h3 className="text-sm font-medium">{fmt(t.previewTitle, { name: p.fileName })}</h3>
            <p className="text-xs text-muted">{t.previewHint}</p>
          </div>
          <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5" data-testid="pubv2-preview-totals">
            {PREVIEW_TOTALS.map((k) => {
              const v = previewTotal(p, k);
              return (
                <div key={k} className="rounded-lg border border-border px-3 py-2" data-col={k}>
                  <dt className="text-xs text-muted">{t.previewTotals[k]}</dt>
                  <dd className="font-semibold" data-value={v.value ?? ''}>
                    {v.money ? <Money value={v.value} /> : v.value}
                  </dd>
                </div>
              );
            })}
          </dl>
          {p.duplicateOf ? (
            <p className="text-sm text-danger" data-testid="pubv2-preview-duplicate" data-file-id={p.duplicateOf.id}>
              {fmt(t.previewDuplicate, { name: p.duplicateOf.fileName })}
            </p>
          ) : null}
          {p.replaces.length > 0 ? (
            <div className="text-sm" data-testid="pubv2-preview-replaces">
              <p className="text-warning">{t.previewReplaces}</p>
              <ul className="mt-1 list-disc pl-5">
                {p.replaces.map((f) => (
                  <li key={f.id} data-testid={`pubv2-preview-replaces-${f.id}`}>
                    {f.fileName} · {f.periods.join(', ')} · <Money value={f.payable} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {p.songwriters.unlinked > 0 ? <p className="text-xs text-muted">{t.previewWaitingHint}</p> : null}
          <details open={p.songwriters.unlinked > 0} className="text-sm">
            <summary>{t.previewWriters}</summary>
            <SimpleTable
              className="mt-2 max-h-96 overflow-y-auto"
              testId="pubv2-preview-writers"
              headers={[t.previewCols.name, t.previewCols.owner, t.previewCols.songs, t.previewCols.payable, t.previewCols.waiting]}
            >
              {p.writers.map((w, i) => (
                <tr key={`${w.name}-${i}`} data-testid={`pubv2-preview-writer-${i}`} data-new={w.songwriterId === null} data-linked={w.ownerId !== null}>
                  <Td col="name">
                    {w.name}
                    {w.songwriterId === null ? <span className="ml-2 text-xs text-muted">{t.previewWriterNew}</span> : null}
                  </Td>
                  <Td col="owner">
                    {w.ownerId ? (
                      <Link className="text-accent hover:underline" to={`/owners/${w.ownerId}`}>
                        {w.ownerName ?? w.ownerId}
                      </Link>
                    ) : (
                      <span className="text-warning">{t.previewNoOwner}</span>
                    )}
                  </Td>
                  <Td col="songs">
                    {formatCount(w.songs)} ({formatCount(w.newSongs)})
                  </Td>
                  <Td col="payable">
                    <Money value={w.payable} />
                  </Td>
                  <Td col="waiting">
                    <Money value={w.waiting} />
                  </Td>
                </tr>
              ))}
            </SimpleTable>
          </details>
          <div className="flex flex-wrap items-center gap-3">
            <ActionButton
              name="pubv2-load"
              op="POST /publishing-v2/files"
              isPending={load.isPending}
              isDisabled={p.duplicateOf !== null || closed}
              reason={p.duplicateOf ? fmt(t.previewDuplicate, { name: p.duplicateOf.fileName }) : undefined}
              onPress={() => load.mutate(checked, { onSuccess: () => setChecked(null) })}
            >
              {p.replaces.length > 0 ? t.previewLoadReplace : t.previewLoad}
            </ActionButton>
            <button type="button" className="text-sm underline" data-testid="pubv2-preview-cancel" onClick={() => setChecked(null)}>
              {t.previewCancel}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function RemoveDialog(props: { file: PubFile; onClose: () => void }) {
  const run = useAction(() => api.publishingV2.remove(props.file.id), { invalidate: 'all', success: () => t.removed });
  return (
    <ConfirmDialog
      isOpen
      onOpenChange={(open) => (open ? null : props.onClose())}
      title={t.removeTitle}
      lines={[fmt(t.removeLine, { name: props.file.fileName })]}
      confirmLabel={t.remove}
      isPending={run.isPending}
      onConfirm={() => run.mutate(undefined, { onSettled: props.onClose })}
    />
  );
}

/** The songwriters and the files of the report summaries. */
function SongwritersTab() {
  const { labelId } = useLabel();
  const songwriters = useQuery(publishingV2Queries.songwriters(labelId));
  const files = useQuery(publishingV2Queries.files(labelId));
  const [removing, setRemoving] = useState<PubFile | null>(null);
  const writerColumns = useMemo<ColDef<Songwriter>[]>(
    () => [
      {
        colId: 'name',
        headerName: t.cols.name,
        minWidth: 280,
        valueGetter: (p) => p.data?.name,
        cellRenderer: (p: { data?: Songwriter }) => (p.data ? <Link className="text-accent hover:underline" to={`/publishing-v2/${p.data.id}`}>{p.data.name}</Link> : null),
      },
      { colId: 'songs', headerName: t.cols.songs, valueGetter: (p) => (p.data ? formatCount(p.data.songs) : '') },
      { colId: 'aliases', headerName: t.cols.aliases, valueGetter: (p) => (p.data ? formatCount(p.data.aliases.length) : '') },
      { colId: 'periods', headerName: t.cols.periods, minWidth: 240, valueGetter: (p) => p.data?.periods.join(', ') },
      {
        colId: 'payable',
        headerName: t.cols.payable,
        valueGetter: (p) => p.data?.payable,
        comparator: compareDecimal,
        cellRenderer: (p: { data?: Songwriter }) => (p.data ? <Money value={p.data.payable} /> : null),
      },
    ],
    [],
  );
  const fileColumns = useMemo<ColDef<PubFile>[]>(
    () => [
      { colId: 'file', headerName: t.cols.file, minWidth: 300, valueGetter: (p) => p.data?.fileName },
      { colId: 'periods', headerName: t.cols.periods, valueGetter: (p) => p.data?.periods.join(', ') },
      { colId: 'format', headerName: t.cols.format, valueGetter: (p) => p.data?.format },
      { colId: 'status', headerName: t.cols.status, valueGetter: (p) => (p.data ? t.status[p.data.status] : '') },
      { colId: 'rows', headerName: t.cols.rows, valueGetter: (p) => (p.data ? formatCount(p.data.rowCount) : '') },
      { colId: 'payable', headerName: t.cols.payable, cellRenderer: (p: { data?: PubFile }) => (p.data ? <Money value={p.data.payable} /> : null) },
      { colId: 'declared', headerName: t.cols.declared, cellRenderer: (p: { data?: PubFile }) => (p.data ? <Money value={p.data.declaredPayable} /> : null) },
      { colId: 'difference', headerName: t.cols.difference, cellRenderer: (p: { data?: PubFile }) => (p.data ? <Money value={p.data.difference} /> : null) },
      {
        colId: 'actions',
        headerName: t.cols.actions,
        sortable: false,
        filter: false,
        cellRenderer: (p: { data?: PubFile }) =>
          p.data ? (
            <ActionButton name="remove-file" op="POST /publishing-v2/files/:id/remove" variant="secondary" onPress={() => p.data && setRemoving(p.data)}>
              {t.remove}
            </ActionButton>
          ) : null,
      },
    ],
    [],
  );
  return (
    <div className="flex flex-col gap-6">
      <section>
        <h2 className="mb-2 text-sm font-medium">{t.songwriters}</h2>
        <QueryView query={songwriters} isEmpty={(d) => d.length === 0} emptyMessage={t.noSongwriters}>
          {(rows) => <DataGrid rowData={rows} columnDefs={writerColumns} getRowId={(w) => w.id} rowTestId={(w) => `songwriter-${w.id}`} />}
        </QueryView>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium">{t.files}</h2>
        <Upload />
        <QueryView query={files} isEmpty={(d) => d.length === 0} emptyMessage={t.noFiles}>
          {(rows) => <DataGrid rowData={rows} columnDefs={fileColumns} getRowId={(f) => f.id} rowTestId={(f) => `pub-file-${f.id}`} />}
        </QueryView>
      </section>
      {removing ? <RemoveDialog file={removing} onClose={() => setRemoving(null)} /> : null}
    </div>
  );
}

/** P32 (D-182, D-183): the report summaries and their links to owners; no effect on money. */
export function PublishingV2Page() {
  return (
    <div data-testid="publishing-v2-page">
      <PageHeader title={t.title} subtitle={t.subtitle} />
      <CardTabs
        tabs={[
          { id: 'songwriters', label: t.tabs.songwriters, content: <SongwritersTab /> },
          { id: 'links', label: t.tabs.links, content: <LinksTab /> },
          { id: 'tracks', label: t.tabs.tracks, content: <TracksTab /> },
        ]}
      />
    </div>
  );
}
