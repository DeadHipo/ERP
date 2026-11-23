import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ArtistDetail, ParticipationListItem, SplitListItem } from '@erp/shared/api-responses';
import { splitQueries } from '../../api/queries/splits';
import { useTracks } from '../../api/queries/tracks';
import { ALL_ITEMS } from '../../nav';
import { Cover } from '../../components/Cover';
import { EntityLink, entityPath } from '../../components/EntityLink';
import { QueryView } from '../../components/PageState';
import { TrackName } from '../../components/TrackName';
import { TextField } from '../../components/fields/TextField';
import { EntityPanel, PreviewOverlay } from '../../components/preview/EntityPanel';
import { displayTitle } from '../../lib/track-title';
import { fmt, ru } from '../../i18n/ru';
import { useUrlParam } from '../catalog/components/url';
import { Section, SimpleTable, Td } from '../owners/components/Fact';
import { DocumentCell, period } from '../reference/shared';

const t = ru.money.artist.rules;
const c = t.trackCols;
const r = ru.catalog.rules;

/** The icon of the menu item «Участия» (`nav-participations`): the participations are marked with it everywhere (D-262). */
const ParticipationIcon = ALL_ITEMS.find((i) => i.id === 'participations')?.icon;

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

const today = () => new Date().toISOString().slice(0, 10);
const byFrom = (a: { validFrom: string }, b: { validFrom: string }) =>
  a.validFrom < b.validFrom ? -1 : a.validFrom > b.validFrom ? 1 : 0;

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
      <PreviewOverlay open={open !== ''} onClose={() => setOpen('')} label={t.panelLabel}>
        {open ? (
          <ArtistTrackPanel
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
              {ParticipationIcon ? (
                <ParticipationIcon
                  className="size-4 shrink-0 text-muted"
                  aria-label={ru.common.artistLinks.participant}
                  role="img"
                />
              ) : null}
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

function Mc() {
  return (
    <span className="ml-1 rounded bg-default px-1 text-xs" title={r.mcHint}>
      {r.mc}
    </span>
  );
}

/**
 * The panel of one ISRC of the pseudonym (D-281): the track (cover, title, version · ISRC, releases), every split of
 * the ISRC newest first (`GET /splits?isrc=`: the versions without the pseudonym too, muted) with its shares, label
 * share and document, and every participation on the ISRC (`GET /participations?isrc=`).
 */
function ArtistTrackPanel(props: {
  isrc: string;
  mine: ReadonlySet<string>;
  upcs: string[];
  onClose: () => void;
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
}) {
  const { isrc, mine } = props;
  const tracks = useTracks([isrc]);
  const track = tracks.track(isrc);
  const splits = useQuery(splitQueries.list(isrc));
  const parts = useQuery(splitQueries.participations(isrc));
  const title = track ? (displayTitle(track) ?? isrc) : isrc;
  const date = today();
  const upcs = [...new Set([...(track?.upcs ?? []), ...props.upcs])];
  return (
    <EntityPanel
      kind="track"
      id={isrc}
      cardHref={entityPath('isrc', isrc)}
      onClose={props.onClose}
      onPrev={props.onPrev}
      onNext={props.onNext}
      heading={
        <div className="flex items-start gap-3">
          <Cover url={track?.meta?.coverUrl} size="md" testid="preview-cover" />
          <div className="min-w-0">
            <div className="truncate font-medium" data-testid="preview-title" title={title}>
              {title}
            </div>
            <div className="truncate text-xs text-muted">
              {[track?.meta?.version, isrc].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>
      }
    >
      {upcs.length > 0 ? (
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 text-sm">
          <dt className="text-muted">{t.panel.releases}</dt>
          <dd className="flex flex-col">
            {upcs.map((u) => (
              <EntityLink key={u} kind="upc" id={u} />
            ))}
          </dd>
        </dl>
      ) : null}
      <QueryView query={splits} isEmpty={(x) => x.items.length === 0} emptyMessage={t.panel.noSplits}>
        {(data) => {
          const items = [...data.items].sort(byFrom).reverse();
          const current = items.find((s) => s.validFrom <= date && (s.validTo === null || date < s.validTo));
          return (
            <PanelSection title={fmt(t.panel.history, { n: items.length })} testId="artist-track-history">
              <ol className="flex flex-col gap-2">
                {items.map((s) => {
                  const withMe = s.shares.some((sh) => mine.has(sh.artistId));
                  return (
                    <li
                      key={s.id}
                      data-testid={`history-split-${s.id}`}
                      data-mine={withMe ? 'true' : 'false'}
                      className={`rounded-lg border p-2.5 text-sm ${s === current ? 'border-accent/60' : 'border-border'} ${withMe ? '' : 'opacity-70'}`}
                    >
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">
                          {period(s.validFrom, s.validTo)}
                          {s === current ? (
                            <span className="ml-2 rounded bg-accent/10 px-1.5 text-xs text-accent">
                              {t.panel.current}
                            </span>
                          ) : null}
                          {withMe ? null : (
                            <span className="ml-2 text-xs text-muted">{t.panel.withoutMe}</span>
                          )}
                        </span>
                        <DocumentCell id={s.documentId} status={s.documentStatus} />
                      </div>
                      <ul className="flex flex-col gap-0.5">
                        {s.shares.map((sh) => (
                          <li
                            key={sh.artistId}
                            className={`flex justify-between gap-2 ${mine.has(sh.artistId) ? 'font-medium' : ''}`}
                            data-testid={`history-share-${s.id}-${sh.artistId}`}
                          >
                            <span>
                              <EntityLink kind="artist" id={sh.artistId} label={sh.pseudonym} />
                              {sh.isMc ? <Mc /> : null}
                              {sh.documentId ? (
                                <span className="text-xs text-muted">
                                  {' · '}
                                  {r.rowDocument} <EntityLink kind="document" id={sh.documentId} label="→" />
                                </span>
                              ) : null}
                            </span>
                            <span className="whitespace-nowrap">{sh.percent} %</span>
                          </li>
                        ))}
                        <li className="flex justify-between gap-2 text-muted" data-col="ourShare">
                          <span>{r.ourShare}</span>
                          <span className="whitespace-nowrap">{s.ourShare} %</span>
                        </li>
                      </ul>
                    </li>
                  );
                })}
              </ol>
            </PanelSection>
          );
        }}
      </QueryView>
      <QueryView query={parts}>
        {(data) => (
          <PanelSection
            title={fmt(t.panel.participations, { n: data.items.length })}
            testId="artist-track-participations"
          >
            {data.items.length === 0 ? (
              <span className="text-sm text-muted">{t.panel.noParticipations}</span>
            ) : (
              <ul className="flex flex-col gap-1.5 text-sm">
                {[...data.items].sort(byFrom).map((p) => (
                  <li
                    key={p.id}
                    data-testid={`history-participation-${p.id}`}
                    className={`rounded-lg border border-border p-2.5 ${mine.has(p.artistId) ? 'font-medium' : ''}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1">
                        {ParticipationIcon ? (
                          <ParticipationIcon
                            className="size-4 shrink-0 text-muted"
                            aria-label={ru.common.artistLinks.participant}
                            role="img"
                          />
                        ) : null}
                        <EntityLink kind="artist" id={p.artistId} label={p.pseudonym} /> {p.percent} %
                      </span>
                      <DocumentCell id={p.documentId} status={p.documentStatus} />
                    </div>
                    <div className="text-xs font-normal text-muted">
                      {r.bases[p.base]} · {ru.signalsPage.funded[p.fundedFrom]}
                      {p.fromArtistId ? (
                        <>
                          {' · '}
                          {r.fromPseudonym}{' '}
                          <EntityLink
                            kind="artist"
                            id={p.fromArtistId}
                            label={p.fromPseudonym ?? p.fromArtistId}
                          />
                        </>
                      ) : null}
                      {' · '}
                      {period(p.validFrom, p.validTo)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </PanelSection>
        )}
      </QueryView>
    </EntityPanel>
  );
}

function PanelSection(props: { title: string; testId: string; children: ReactNode }) {
  return (
    <section data-testid={props.testId}>
      <h3 className="mb-2 text-sm font-medium">{props.title}</h3>
      {props.children}
    </section>
  );
}
