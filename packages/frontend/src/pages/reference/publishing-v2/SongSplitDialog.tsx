import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import type { pubV2SongSplitSchema } from '@erp/shared/api-responses';
import * as api from '../../../api/client';
import { useAction } from '../../../api/queries/core';
import { publishingV2Queries } from '../../../api/queries/publishing';
import { ActionButton } from '../../../components/ActionButton';
import { FormDialog } from '../../../components/FormDialog';
import { QueryView } from '../../../components/PageState';
import { DateField } from '../../../components/fields/DateField';
import { EntityPicker } from '../../../components/fields/EntityPicker';
import { TextField } from '../../../components/fields/TextField';
import { fmt, ru } from '../../../i18n/ru';
import { formatDateTime } from '../../../lib/datetime';

const t = ru.reference.publishingV2;
const s = t.songSplit;

type Version = z.output<typeof pubV2SongSplitSchema>['versions'][number];
type Row = { key: number; artistId: string | null; pseudonym: string; share: string };

/** The rows of a version as text: «A 70 %, B 30 % · лейблу 0 %», or «вся песня лейблу». */
export function splitText(v: { rows: { pseudonym: string; share: string }[]; labelShare: string }): string {
  if (v.rows.length === 0) return s.allLabel;
  return `${v.rows.map((r) => fmt(s.rowText, { name: r.pseudonym, share: r.share })).join(', ')} · ${fmt(s.label, { share: v.labelShare })}`;
}

/**
 * D-287: the split of one song. The versions come from the backend (with the label's part of each); the form sets a
 * new version from a month. The dialog adds nothing up: the backend checks the shares and answers the refusal.
 */
export function SongSplitDialog(props: { song: { songId: string; title: string }; onClose: () => void }) {
  const query = useQuery(publishingV2Queries.songSplit(props.song.songId));
  const data = query.data;
  const [month, setMonth] = useState('');
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [nextKey, setNextKey] = useState(1);
  // the form starts from the latest version, so a change is an edit of what acts now
  useEffect(() => {
    if (!data || rows !== null) return;
    const last = data.versions.at(-1);
    const start = (last?.rows ?? []).map((r, i) => ({ key: i + 1, artistId: r.artistId, pseudonym: r.pseudonym, share: r.share }));
    setRows(start);
    setNextKey(start.length + 1);
  }, [data, rows]);
  const list = rows ?? [];
  const run = useAction((body: Parameters<typeof api.publishingV2.setSongSplit>[1]) => api.publishingV2.setSongSplit(props.song.songId, body), {
    invalidate: 'all',
    success: (r) => fmt(r.versions.length > 0 ? s.saved : s.cleared, { name: props.song.title }),
  });
  const change = (key: number, patch: Partial<Row>) => setRows(list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const add = () => {
    setRows([...list, { key: nextKey, artistId: null, pseudonym: '', share: '' }]);
    setNextKey(nextKey + 1);
  };
  const incomplete = list.some((r) => r.artistId === null || r.share.trim() === '');
  const submit = () =>
    run.mutate(
      {
        validFrom: `${month}-01`,
        rows: list.flatMap((r) => (r.artistId ? [{ artistId: r.artistId, share: r.share.trim().replace(',', '.') }] : [])),
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      { onSuccess: props.onClose },
    );
  const period = (v: Version) => (v.validTo ? fmt(s.periodClosed, { from: v.validFrom.slice(0, 7), to: v.validTo.slice(0, 7) }) : fmt(s.period, { from: v.validFrom.slice(0, 7) }));
  return (
    <FormDialog
      isOpen
      onOpenChange={(open) => (open ? null : props.onClose())}
      title={fmt(s.title, { name: props.song.title })}
      subtitle={s.hint}
      footer={
        <div className="flex gap-2">
          {data && data.versions.length > 0 ? (
            <ActionButton
              name="song-split-clear"
              op="POST /publishing-v2/songs/:id/split"
              variant="secondary"
              isPending={run.isPending}
              onPress={() => run.mutate({ rows: null }, { onSuccess: props.onClose })}
            >
              {s.clear}
            </ActionButton>
          ) : null}
          <ActionButton
            name="song-split-submit"
            op="POST /publishing-v2/songs/:id/split"
            isPending={run.isPending}
            isDisabled={month === '' || incomplete}
            reason={month === '' ? s.needsMonth : s.needsRows}
            onPress={submit}
          >
            {s.save}
          </ActionButton>
        </div>
      }
    >
      <QueryView query={query}>
        {(d) => (
          <div className="flex flex-col gap-3 text-sm" data-testid="song-split-dialog" data-versions={d.versions.length}>
            {d.versions.length === 0 ? (
              <p className="text-muted" data-testid="song-split-none">{s.none}</p>
            ) : (
              <div>
                <div className="mb-1 font-medium">{s.versions}</div>
                <ul className="flex flex-col gap-1">
                  {d.versions.map((v) => (
                    <li key={v.id} data-testid={`song-split-version-${v.validFrom}`} data-label-share={v.labelShare}>
                      <span className="tabular-nums">{period(v)}</span>: {splitText(v)}
                      <span className="block text-xs text-muted">
                        {fmt(s.decided, { source: s.source[v.source], by: v.decidedBy, at: formatDateTime(v.createdAt) })}
                        {v.note ? ` · ${v.note}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="font-medium">{s.newVersion}</div>
            <div className="max-w-xs">
              <DateField name="song-split-month" label={s.validFrom} value={month} onChange={setMonth} month isRequired />
            </div>
            {list.map((r, i) => (
              <div key={r.key} className="flex items-end gap-2" data-testid={`song-split-row-${i}`}>
                <div className="min-w-0 flex-1">
                  {r.artistId && r.pseudonym ? (
                    <div data-testid={`song-split-artist-${i}`} className="pb-2">
                      <span className="text-xs text-muted">{s.artist}</span>
                      <div className="font-medium">{r.pseudonym}</div>
                    </div>
                  ) : (
                    <EntityPicker
                      name={`song-split-artist-${i}`}
                      label={s.artist}
                      kind="artists"
                      value={r.artistId}
                      onChange={(id, label) => change(r.key, { artistId: id, pseudonym: id ? label : '' })}
                    />
                  )}
                </div>
                <div className="w-36">
                  <TextField name={`song-split-share-${i}`} label={s.share} value={r.share} onChange={(v) => change(r.key, { share: v })} />
                </div>
                <ActionButton name={`song-split-remove-${i}`} write={false} variant="secondary" compact onPress={() => setRows(list.filter((x) => x.key !== r.key))}>
                  {s.removeRow}
                </ActionButton>
              </div>
            ))}
            <div>
              <ActionButton name="song-split-add" write={false} variant="secondary" compact onPress={add}>
                {s.addRow}
              </ActionButton>
            </div>
            <TextField name="song-split-note" label={s.note} value={note} onChange={setNote} />
          </div>
        )}
      </QueryView>
    </FormDialog>
  );
}
