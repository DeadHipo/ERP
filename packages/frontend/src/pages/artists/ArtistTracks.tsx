import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { ArtistDetail, ParticipationListItem, SplitListItem } from '@erp/shared/api-responses';
import { useTracks } from '../../api/queries/tracks';
import { EntityLink } from '../../components/EntityLink';
import { TrackName } from '../../components/TrackName';
import { TextField } from '../../components/fields/TextField';
import { PreviewOverlay } from '../../components/preview/EntityPanel';
import { displayTitle } from '../../lib/track-title';
import { fmt, ru } from '../../i18n/ru';
import { useUrlParam } from '../catalog/components/url';
import { Section, SimpleTable, Td } from '../owners/components/Fact';
import { DocumentCell } from '../reference/shared';
import {
  byFrom,
  Mc,
  ParticipationMark,
  SplitHistoryPanel,
  today,
} from '../reference/splits/SplitHistoryPanel';

const t = ru.money.artist.rules;
const c = t.trackCols;
const r = ru.catalog.rules;

type Kind = 'split' | 'participation' | 'none';
type Filter = 'all' | Kind;

/**
 * One row of the table (D-281): a track of the pseudonym by ISRC — the registry tracks, the splits with a row of the
 * pseudonym and its participations, by every id of the pseudonym. `versions` are the splits of the ISRC with a row of
 * the pseudonym (oldest first); `current` is the one in force today, else the newest; `parts` its participations.
 */
type Row = {
  key: string;
  isrc: string | null;
  title: string;
  upcs: string[];
  versions: SplitListItem[];
  current: SplitListItem | undefined;
  parts: ParticipationListItem[];
  kind: Kind;
};

/** The rows of the table from the card (`GET /artists/:id`), one per ISRC (a registry track without an ISRC by its id). */
function rowsOf(d: ArtistDetail, date: string): Row[] {
  const rows = new Map<string, Row>();
  const rowOf = (isrc: string | null, key: string, title = '') => {
    let row = rows.get(key);
    if (!row) {
      row = { key, isrc, title, upcs: [], versions: [], current: undefined, parts: [], kind: 'none' };
      rows.set(key, row);
    }
    return row;
  };
  for (const tr of d.tracks) {
    const row = rowOf(tr.isrc, tr.isrc ?? tr.id, tr.title);
    if (row.title === '') row.title = tr.title;
    if (tr.upc && !row.upcs.includes(tr.upc)) row.upcs.push(tr.upc);
  }
  for (const s of d.splits) rowOf(s.isrc, s.isrc).versions.push(s);
  for (const p of d.participations) rowOf(p.isrc, p.isrc).parts.push(p);
  for (const row of rows.values()) {
    row.versions.sort(byFrom);
    row.parts.sort(byFrom);
    row.current =
      row.versions.find((s) => s.validFrom <= date && (s.validTo === null || date < s.validTo)) ??
      row.versions.at(-1);
    row.kind = row.versions.length > 0 ? 'split' : row.parts.length > 0 ? 'participation' : 'none';
  }
  return [...rows.values()];
}

/**
 * P12 «Сплиты и участия» (D-281): the tracks of the pseudonym in one table, as the tracks page shows a track (the cover,
 * the title, «version · ISRC» of the track directory, D-250) with the share of the pseudonym in the split in force,
 * the co-authors, the label share, the document and the number of split versions; a participation reads with the icon
 * of «Участия» like the participants of P5. A row opens the panel of its ISRC (`?open=<isrc>`): the whole split history
 * of the ISRC and its participations.
 */
export function ArtistTracks(props: { detail: ArtistDetail }) {
  const d = props.detail;
  const mine = useMemo(() => new Set([d.artist.id, ...d.previousIds]), [d.artist.id, d.previousIds]);
  const all = useMemo(() => rowsOf(d, today()), [d]);
  const isrcs = useMemo(() => all.flatMap((row) => (row.isrc ? [row.isrc] : [])), [all]);
  const tracks = useTracks(isrcs);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const nameOf = useCallback(
    (row: Row) => {
      const track = row.isrc ? tracks.track(row.isrc) : undefined;
      return (track ? displayTitle(track) : null) ?? row.title;
    },
    [tracks],
  );
  const upcsOf = useCallback(
    (row: Row) => {
      const track = row.isrc ? tracks.track(row.isrc) : undefined;
      return [...new Set([...(track?.upcs ?? []), ...row.upcs])];
    },
    [tracks],
  );
  // by title, then ISRC; the search reads the title, the version, the ISRC, the UPCs and the co-authors
  const sorted = useMemo(
    () =>
      [...all].sort((a, b) => {
        const x = nameOf(a).localeCompare(nameOf(b), 'ru');
        return x !== 0 ? x : a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
      }),
    [all, nameOf],
  );
  const needle = q.trim().toLocaleLowerCase('ru');
  const shown = useMemo(
    () =>
      sorted.filter((row) => {
        if (filter !== 'all' && !(filter === 'participation' ? row.parts.length > 0 : row.kind === filter))
          return false;
        if (needle === '') return true;
        const track = row.isrc ? tracks.track(row.isrc) : undefined;
        const words = [
          nameOf(row),
          track?.meta?.version ?? '',
          row.key,
          ...upcsOf(row),
          ...(row.current?.shares.map((s) => s.pseudonym) ?? []),
        ];
        return words.some((w) => w.toLocaleLowerCase('ru').includes(needle));
      }),
    [sorted, filter, needle, tracks, nameOf, upcsOf],
  );
  const counts: Record<Filter, number> = {
    all: all.length,
    split: all.filter((row) => row.kind === 'split').length,
    participation: all.filter((row) => row.parts.length > 0).length,
    none: all.filter((row) => row.kind === 'none').length,
  };
  // the panel (D-263): `?open=<isrc>`, ‹ › and ↑ / ↓ move along the shown rows with an ISRC
  const [open, setOpen] = useUrlParam('open');
  const order = useMemo(() => shown.flatMap((row) => (row.isrc ? [row.isrc] : [])), [shown]);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const neighbour = (isrc: string, by: -1 | 1) => {
    const i = order.indexOf(isrc);
    return i < 0 ? undefined : order[i + by];
  };
  const step = (by: -1 | 1) => {
    const target = neighbour(openRef.current, by);
    if (target === undefined) return;
    openRef.current = target;
    setOpen(target);
  };
  const openRow = all.find((row) => row.isrc === open);
  return (
    <Section title={fmt(t.tracks, { n: all.length })} testId="artist-tracks">
      {all.length === 0 ? (
        <span className="text-sm text-muted">{t.noTracks}</span>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-72">
              <TextField
                name="artist-tracks-q"
                label={t.search}
                placeholder={t.searchPlaceholder}
                value={q}
                onChange={setQ}
                type="search"
              />
            </div>
            {/* the kinds only when the pseudonym has more than one */}
            {(['split', 'participation', 'none'] as const).filter((k) => counts[k] > 0).length < 2 ? null : (
              <div className="flex flex-wrap gap-1" role="group" aria-label={c.share}>
                {(['all', 'split', 'participation', 'none'] as const).map((k) =>
                  k !== 'all' && counts[k] === 0 ? null : (
                    <button
                      key={k}
                      type="button"
                      data-testid={`artist-tracks-filter-${k}`}
                      aria-pressed={filter === k}
                      onClick={() => setFilter(k)}
                      className={`rounded-full border px-3 py-1 text-xs ${filter === k ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted hover:text-foreground'}`}
                    >
                      {t.kinds[k]} · {counts[k]}
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
          {shown.length === 0 ? (
            <span className="text-sm text-muted" data-testid="artist-tracks-empty">
              {t.noMatch}
            </span>
          ) : (
            <SimpleTable
              head={[c.track, c.share, c.coauthors, c.ourShare, c.document, c.history, c.upcs]}
              testId="artist-tracks-table"
            >
              {shown.map((row) => (
                <TrackRow
                  key={row.key}
                  row={row}
                  mine={mine}
                  upcs={upcsOf(row)}
                  track={row.isrc ? tracks.track(row.isrc) : undefined}
                  isOpen={row.isrc !== null && row.isrc === open}
                  onOpen={row.isrc ? () => setOpen(row.isrc ?? '') : undefined}
                />
              ))}
            </SimpleTable>
          )}
        </>
      )}
      <PreviewOverlay open={open !== ''} onClose={() => setOpen('')} label={ru.reference.splits.panel.label}>
        {open ? (
          <SplitHistoryPanel
            key={open}
            isrc={open}
            mine={mine}
            upcs={openRow ? upcsOf(openRow) : []}
            onClose={() => setOpen('')}
            onPrev={neighbour(open, -1) !== undefined ? () => step(-1) : undefined}
            onNext={neighbour(open, 1) !== undefined ? () => step(1) : undefined}
          />
        ) : null}
      </PreviewOverlay>
    </Section>
  );
}

function TrackRow(props: {
  row: Row;
  mine: ReadonlySet<string>;
  upcs: string[];
  track: ReturnType<ReturnType<typeof useTracks>['track']>;
  isOpen: boolean;
  onOpen: (() => void) | undefined;
}) {
  const { row, mine } = props;
  const s = row.current;
  const myShares = s?.shares.filter((sh) => mine.has(sh.artistId)) ?? [];
  const others = s?.shares.filter((sh) => !mine.has(sh.artistId)) ?? [];
  // a click on the row (not on a link or a button inside it) opens the panel
  const onClick = (e: MouseEvent) => {
    if (!props.onOpen || (e.target instanceof Element && e.target.closest('a, button'))) return;
    props.onOpen();
  };
  return (
    <tr
      data-testid={`artist-track-${row.key}`}
      data-kind={row.kind}
      data-split-id={s?.id}
      data-open={props.isOpen ? 'true' : undefined}
      className={`${props.onOpen ? 'cursor-pointer hover:bg-default/50' : ''} ${props.isOpen ? 'bg-accent/5' : ''}`}
      onClick={onClick}
    >
      <Td col="track">
        {row.isrc ? <TrackName isrc={row.isrc} track={props.track} fallbackTitle={row.title} /> : row.title}
      </Td>
      <Td col="share">
        <span className="flex flex-col gap-0.5" title={t.shareHint}>
          {myShares.map((sh) => (
            <span key={sh.artistId} className="whitespace-nowrap font-medium">
              {sh.percent} %{sh.isMc ? <Mc /> : null}
            </span>
          ))}
          {row.parts.map((p) => (
            <span
              key={p.id}
              className="flex items-center gap-1 whitespace-nowrap"
              data-testid={`artist-participation-${p.id}`}
              title={ru.common.artistLinks.participantsHint}
            >
              <ParticipationMark />
              {p.percent} % <span className="text-xs text-muted">{r.bases[p.base]}</span>
            </span>
          ))}
          {row.kind === 'none' ? <span className="text-muted">{t.noSplit}</span> : null}
        </span>
      </Td>
      <Td col="coauthors">
        {others.length === 0 ? (
          <span className="text-muted">—</span>
        ) : (
          <span className="flex flex-wrap gap-x-2">
            {others.map((sh) => (
              <span key={sh.artistId} className="whitespace-nowrap">
                <EntityLink kind="artist" id={sh.artistId} label={sh.pseudonym} />{' '}
                <span className="text-muted">{sh.percent} %</span>
                {sh.isMc ? <Mc /> : null}
              </span>
            ))}
          </span>
        )}
      </Td>
      <Td col="ourShare">{s ? <span className="whitespace-nowrap">{s.ourShare} %</span> : '—'}</Td>
      <Td col="document">
        {s ? (
          <DocumentCell id={s.documentId} status={s.documentStatus} />
        ) : row.parts[0] ? (
          <DocumentCell id={row.parts[0].documentId} status={row.parts[0].documentStatus} />
        ) : (
          '—'
        )}
      </Td>
      <Td col="history">
        {row.versions.length > 0 || row.parts.length > 0 ? (
          <span className="flex flex-col leading-tight">
            <button
              type="button"
              className="text-left text-accent hover:underline disabled:text-muted disabled:no-underline"
              data-testid={`artist-track-history-${row.key}`}
              title={t.versionsHint}
              aria-label={t.openHistory}
              disabled={!props.onOpen}
              onClick={props.onOpen}
            >
              {fmt(t.versions, { n: row.versions.length })}
            </button>
            {s ? (
              <span className="whitespace-nowrap text-xs text-muted">
                {periodShort(s.validFrom, s.validTo)}
              </span>
            ) : null}
          </span>
        ) : (
          '—'
        )}
      </Td>
      <Td col="upcs">
        <span className="flex flex-col leading-tight">
          {props.upcs.map((u) => (
            <EntityLink key={u} kind="upc" id={u} />
          ))}
        </span>
      </Td>
    </tr>
  );
}

/** The period of the split in force, short: «с 2026-09-01», «до 2027-01-01», both, or nothing for «always». */
const periodShort = (from: string, to: string | null) =>
  [from > '2000-01-01' ? fmt(t.since, { from }) : null, to ? fmt(t.until, { to }) : null]
    .filter(Boolean)
    .join(' ');
