import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import type { pubV2SongSchema } from '@erp/shared/api-responses';
import type { pubV2SongSourceBody } from '@erp/shared/api-schemas';
import * as api from '../../../api/client';
import { useAction } from '../../../api/queries/core';
import { publishingV2Queries } from '../../../api/queries/publishing';
import { ActionButton } from '../../../components/ActionButton';
import { Money } from '../../../components/Money';
import { QueryView } from '../../../components/PageState';
import { DateField } from '../../../components/fields/DateField';
import { EntityPicker } from '../../../components/fields/EntityPicker';
import { TextField } from '../../../components/fields/TextField';
import { EntityPanel } from '../../../components/preview/EntityPanel';
import { fmt, ru } from '../../../i18n/ru';
import { formatDateTime } from '../../../lib/datetime';
import { IsrcTermsDialog } from './IsrcTermsDialog';
import { sharedTitles } from './shared-isrc';
import { trackGivesText, trackRowsText, type TrackEmpty } from './track-rows';

const t = ru.reference.publishingV2;
const p = t.sourcePanel;
const s = t.songSplit;

type Song = z.output<typeof pubV2SongSchema>;
type Body = z.input<typeof pubV2SongSourceBody>;
type Kind = Body['kind'];
type Row = { key: number; artistId: string | null; pseudonym: string; share: string };

/** The rows of a track as text with the label's part of the line after them («лейблу 50 %»). */
const trackText = (rows: readonly { pseudonym: string; share: string }[], labelShare: string | null): string =>
  trackRowsText(rows, labelShare, (share) => fmt(s.label, { share }));

/** D-387: what a track gives, or the reason the API gives for nobody («у трека нет сплита…»). */
const trackGives = (track: { rows: readonly { pseudonym: string; share: string }[]; labelShare: string | null; empty: TrackEmpty | null }): string =>
  trackGivesText(track, { labelPart: (share) => fmt(s.label, { share }), empty: t.source.trackEmpty, nothing: t.source.trackNoArtists });

/** D-313: the source of the shares of a song as one line: what it gives this month (a track: its ISRC first). */
export function sourceText(source: Song['source']): string {
  const rows = source.kind === 'track' ? trackGives(source) : source.rows.map((r) => `${r.pseudonym} ${r.share} %`).join(' + ');
  return fmt(t.source.hint[source.kind], { rows, isrc: source.isrc ?? '' });
}

/** The choice of the panel that matches the source a song has now; an own owner (D-279) matches none. */
const kindOf = (source: Song['source']): Kind | null =>
  source.kind === 'track' ? 'track' : source.kind === 'manual' ? 'manual' : source.kind === 'buyout' ? 'buyout' : source.kind === 'owner' ? null : 'default';

/**
 * The panel of a song (D-317), opened from its row like the panel of a track (D-263): what its source is now, the
 * choice of the source and only the fields of the chosen one; one «Сохранить» sets it as one decision. The panel adds
 * nothing up: the shares a track would give and the versions of a split come from the API.
 */
export function SongPanel(props: { song: Song; onClose: () => void; onPrev?: (() => void) | undefined; onNext?: (() => void) | undefined }) {
  const { song } = props;
  const card = useQuery(publishingV2Queries.songCandidates(song.songId));
  const split = useQuery(publishingV2Queries.songSplit(song.songId));
  const [kind, setKind] = useState<Kind | null>(kindOf(song.source));
  const [isrc, setIsrc] = useState<string | null>(song.source.isrc);
  const [added, setAdded] = useState<{ isrc: string; title: string }[]>([]);
  const [pickerKey, setPickerKey] = useState(0);
  const [month, setMonth] = useState('');
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [nextKey, setNextKey] = useState(1);
  const [terms, setTerms] = useState(false);
  // the rows of a manual split start from the latest version, so a change is an edit of what acts now
  useEffect(() => {
    if (!split.data || rows !== null) return;
    const start = (split.data.versions.at(-1)?.rows ?? []).map((r, i) => ({ key: i + 1, artistId: r.artistId, pseudonym: r.pseudonym, share: r.share }));
    setRows(start);
    setNextKey(start.length + 1);
  }, [split.data, rows]);
  // a song that has one ISRC already: it is the track offered first
  useEffect(() => {
    if (isrc === null && card.data?.isrcs.length === 1) setIsrc(card.data.isrcs[0]?.isrc ?? null);
  }, [card.data, isrc]);
  const list = rows ?? [];
  const run = useAction((body: Body) => api.publishingV2.setSongSource(song.songId, body), {
    invalidate: 'all',
    success: (r) =>
      r.sharedIsrc.length > 0
        ? fmt(p.savedShared, { name: song.title, kind: t.source.kind[r.source.kind], titles: sharedTitles(r.sharedIsrc) })
        : fmt(p.saved, { name: song.title, kind: t.source.kind[r.source.kind] }),
  });
  const change = (key: number, patch: Partial<Row>) => setRows(list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const incomplete = list.length === 0 || list.some((r) => r.artistId === null || r.share.trim() === '');
  const body = (): Body | null => {
    if (kind === 'track') return isrc ? { kind, isrc } : null;
    if (kind === 'manual')
      return month === '' || incomplete
        ? null
        : {
            kind,
            validFrom: `${month}-01`,
            rows: list.flatMap((r) => (r.artistId ? [{ artistId: r.artistId, share: r.share.trim().replace(',', '.') }] : [])),
            ...(note.trim() ? { note: note.trim() } : {}),
          };
    if (kind === 'buyout') return month === '' ? null : { kind, validFrom: `${month}-01`, ...(note.trim() ? { note: note.trim() } : {}) };
    return kind === 'default' ? { kind } : null;
  };
  const ready = body();
  const reason = kind === null ? p.needsKind : kind === 'track' ? p.needsTrack : kind === 'buyout' || month === '' ? s.needsMonth : s.needsRows;
  const candidates = card.data?.candidates ?? [];
  // the track the song has, when the title did not find it, then what the operator found in the catalog
  const saved = (card.data?.isrcs ?? []).filter((x) => !candidates.some((c) => c.isrc === x.isrc));
  const extra = added.filter((a) => !candidates.some((c) => c.isrc === a.isrc) && !saved.some((x) => x.isrc === a.isrc));
  const original = candidates.reduce<string | null>((first, c) => (c.releaseDate && (first === null || c.releaseDate < first) ? c.releaseDate : first), null);
  const add = (found: string | null, label: string) => {
    if (!found) return;
    if (!candidates.some((c) => c.isrc === found) && !added.some((a) => a.isrc === found))
      setAdded((prev) => [...prev, { isrc: found, title: label.startsWith(`${found} · `) ? label.slice(found.length + 3) : label }]);
    setIsrc(found);
    setPickerKey((k) => k + 1);
  };
  // D-386: the other songs of this songwriter that already carry the chosen track (the API's list, picked by the ISRC)
  const sharedOfTrack = kind === 'track' && isrc ? (card.data?.songwriterIsrcs ?? []).filter((x) => x.isrc === isrc) : [];
  const kinds: Kind[] = song.source.registrar ? ['track', 'manual', 'buyout', 'default'] : ['default', 'manual', 'buyout'];
  const kindLabel = (k: Kind) => (k === 'default' ? (song.source.registrar ? t.source.kind.label : t.source.kind.author) : t.source.kind[k]);
  const kindHint = (k: Kind) => (k === 'default' ? (song.source.registrar ? p.hint.label : p.hint.author) : p.hint[k]);
  const option = (code: string, content: ReactNode) => (
    <label key={code} className="flex items-start gap-2 rounded-lg px-2 py-1 text-sm hover:bg-default/50">
      <input type="radio" name="song-track" className="mt-1" data-testid={`track-${code}`} checked={isrc === code} onChange={() => setIsrc(code)} />
      <span>{content}</span>
    </label>
  );
  return (
    <EntityPanel
      kind="song"
      id={song.songId}
      cardHref={`/publishing-v2/${song.songwriterId}`}
      onClose={props.onClose}
      onPrev={props.onPrev}
      onNext={props.onNext}
      heading={
        <div>
          <h2 className="text-lg font-semibold" data-testid="song-panel-title">{song.title}</h2>
          <div className="text-sm text-muted">
            {t.cols.name}: {song.songwriter}
            {song.source.registrar ? ` · ${t.registrar}` : ''} · {t.cols.payable}: <Money value={song.payable} />
          </div>
        </div>
      }
    >
      <div className="rounded-lg bg-default/40 p-3 text-sm" data-testid="song-panel-source" data-kind={song.source.kind}>
        <div className="text-xs text-muted">{p.now}</div>
        <b>{t.source.kind[song.source.kind]}</b> · {sourceText(song.source)}
        {song.source.kind === 'owner' ? <div className="mt-1 text-xs text-warning">{fmt(p.ownOwner, { name: song.ownerName ?? '' })}</div> : null}
      </div>

      <div className="flex flex-col gap-1" data-testid="song-source-kinds">
        <div className="text-sm font-medium">{p.choose}</div>
        {kinds.map((k) => (
          <label key={k} className="flex items-start gap-2 rounded-lg px-2 py-1 text-sm hover:bg-default/50">
            <input type="radio" name="song-source-kind" className="mt-1" data-testid={`source-kind-${k}`} checked={kind === k} onChange={() => setKind(k)} />
            <span>
              <b>{kindLabel(k)}</b>
              <span className="block text-xs text-muted">{kindHint(k)}</span>
            </span>
          </label>
        ))}
      </div>

      {kind === 'track' ? (
        <div className="flex flex-col gap-2" data-testid="song-source-track">
          <QueryView query={card}>
            {(d) => (
              <div className="flex max-h-80 flex-col gap-1 overflow-y-auto" data-testid="isrc-candidates">
                {d.candidates.length === 0 && extra.length === 0 && saved.length === 0 ? <p className="text-sm text-muted">{t.noCandidates}</p> : null}
                {d.candidates.map((c) =>
                  option(
                    c.isrc,
                    <>
                      <span className="tabular-nums">{c.isrc}</span> · {c.title}
                      <span className="block text-xs text-muted" data-testid={`track-info-${c.isrc}`} data-original={original !== null && c.releaseDate === original}>
                        {c.releaseDate ? fmt(t.trackReleased, { date: c.releaseDate }) : p.noReleaseDate}
                        {original !== null && c.releaseDate === original ? ` · ${t.trackOriginal}` : ''}
                      </span>
                      <span className="block text-xs" data-testid={`track-rows-${c.isrc}`}>
                        {c.trackRows.length > 0 ? fmt(p.trackGives, { rows: trackText(c.trackRows, c.trackLabelShare) }) : c.trackEmpty ? t.source.trackEmpty[c.trackEmpty] : p.trackGivesNothing}
                      </span>
                    </>,
                  ),
                )}
                {saved.map((x) =>
                  option(
                    x.isrc,
                    <>
                      <span className="tabular-nums">{x.isrc}</span> · {x.title}
                      <span className="block text-xs" data-testid={`track-rows-${x.isrc}`}>
                        {x.trackRows.length > 0 ? fmt(p.trackGives, { rows: trackText(x.trackRows, x.trackLabelShare) }) : x.trackEmpty ? t.source.trackEmpty[x.trackEmpty] : p.trackGivesNothing}
                      </span>
                    </>,
                  ),
                )}
                {extra.map((x) =>
                  option(
                    x.isrc,
                    <>
                      <span className="tabular-nums">{x.isrc}</span> · {x.title}
                      <span className="block text-xs text-muted">{p.trackFromCatalog}</span>
                    </>,
                  ),
                )}
              </div>
            )}
          </QueryView>
          <EntityPicker key={pickerKey} name="isrc-add" label={t.isrcManual} kind="tracks" value={null} onChange={add} />
        </div>
      ) : null}

      {kind === 'manual' || kind === 'buyout' ? (
        <div className="flex flex-col gap-3 text-sm" data-testid="song-source-split">
          <div className="max-w-xs">
            <DateField name="song-split-month" label={s.validFrom} value={month} onChange={setMonth} month isRequired />
          </div>
          {kind === 'manual' ? (
            <>
              {list.map((r, i) => (
                <div key={r.key} className="flex items-end gap-2" data-testid={`song-split-row-${i}`}>
                  <div className="min-w-0 flex-1">
                    {r.artistId && r.pseudonym ? (
                      <div data-testid={`song-split-artist-${i}`} className="pb-2">
                        <span className="text-xs text-muted">{s.artist}</span>
                        <div className="font-medium">{r.pseudonym}</div>
                      </div>
                    ) : (
                      <EntityPicker name={`song-split-artist-${i}`} label={s.artist} kind="artists" value={r.artistId} onChange={(id, label) => change(r.key, { artistId: id, pseudonym: id ? label : '' })} />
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
                <ActionButton
                  name="song-split-add"
                  write={false}
                  variant="secondary"
                  compact
                  onPress={() => {
                    setRows([...list, { key: nextKey, artistId: null, pseudonym: '', share: '' }]);
                    setNextKey(nextKey + 1);
                  }}
                >
                  {s.addRow}
                </ActionButton>
              </div>
            </>
          ) : null}
          <TextField name="song-split-note" label={s.note} value={note} onChange={setNote} />
        </div>
      ) : null}

      {sharedOfTrack.length > 0 ? (
        <div className="rounded-lg bg-warning/15 p-2 text-sm text-warning" data-testid="song-shared-isrc-warning" data-isrc={isrc ?? ''} data-count={sharedOfTrack.length}>
          ⚠ {fmt(p.sharedIsrc, { titles: sharedTitles(sharedOfTrack) })}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <ActionButton
          name="song-source-submit"
          op="POST /publishing-v2/songs/:id/source"
          isPending={run.isPending}
          isDisabled={ready === null}
          reason={reason}
          onPress={() => {
            if (ready) run.mutate(ready, { onSuccess: props.onClose });
          }}
        >
          {t.save}
        </ActionButton>
        <ActionButton name="isrc-terms" op="POST /publishing-v2/terms" variant="secondary" onPress={() => setTerms(true)}>
          {t.isrcTerm}
        </ActionButton>
      </div>

      <QueryView query={split}>
        {(d) =>
          d.versions.length === 0 ? null : (
            <div className="text-sm" data-testid="song-split-versions" data-versions={d.versions.length}>
              <div className="mb-1 font-medium">{p.history}</div>
              <ul className="flex flex-col gap-1">
                {d.versions.map((v) => (
                  <li key={v.id} data-testid={`song-split-version-${v.validFrom}`} data-label-share={v.labelShare}>
                    <span className="tabular-nums">
                      {v.validTo ? fmt(s.periodClosed, { from: v.validFrom.slice(0, 7), to: v.validTo.slice(0, 7) }) : fmt(s.period, { from: v.validFrom.slice(0, 7) })}
                    </span>
                    : {v.rows.length === 0 ? s.allLabel : `${v.rows.map((r) => fmt(s.rowText, { name: r.pseudonym, share: r.share })).join(', ')} · ${fmt(s.label, { share: v.labelShare })}`}
                    <span className="block text-xs text-muted">
                      {fmt(s.decided, { source: s.source[v.source], by: v.decidedBy, at: formatDateTime(v.createdAt) })}
                      {v.note ? ` · ${v.note}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )
        }
      </QueryView>
      {terms ? <IsrcTermsDialog song={song} onClose={() => setTerms(false)} /> : null}
    </EntityPanel>
  );
}
