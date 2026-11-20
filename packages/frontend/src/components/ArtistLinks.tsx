import { ALL_ITEMS } from '../nav';
import type { ArtistRef } from '@erp/shared/api-responses';
import { EntityLink } from './EntityLink';
import { ru } from '../i18n/ru';

/**
 * The pseudonyms of a catalog row (D-166), each a link to P12: the registry pseudonyms the backend found on the ISRC
 * (split rows, participations, registry links; merged ids already resolved). When the registry names none, the
 * artist string of the report (`reportName`) is shown as muted text with the hint «нет в реестре»: it is a text of
 * the Believe pair, never matched here (R1). Hooks: `artist-links`, `artist-link-<id>`, `artist-unregistered`.
 */
/** The icon of the menu item «Участия» (`nav-participations`, `nav.ts`): one icon for participations everywhere. */
const ParticipationIcon = ALL_ITEMS.find((i) => i.id === 'participations')?.icon;

export function ArtistLinks(props: {
  artists: readonly ArtistRef[];
  /**
   * D-262: the pseudonyms of the participations that are no split row of the track (the track directory), on their
   * own line after the icon of «Участия» (the menu's); links to P12 like the artists. Hooks: `artist-participants`.
   */
  participants?: readonly ArtistRef[];
  reportName?: string;
  className?: string;
  /** Lines wrap instead of being cut with «…» (a panel, a card); the grid cells keep one line per kind. */
  wrap?: boolean;
}) {
  const t = ru.common.artistLinks;
  const participants = props.participants ?? [];
  if (props.artists.length === 0 && participants.length === 0) {
    const name = props.reportName?.trim() ?? '';
    return name === '' ? (
      <span data-testid="artist-links" data-empty="true">
        —
      </span>
    ) : (
      <span data-testid="artist-links" className={props.className}>
        <span data-testid="artist-unregistered" className="text-muted" title={t.notInRegistry}>
          {name}
        </span>
      </span>
    );
  }
  const links = (list: readonly ArtistRef[]) =>
    list.map((a, i) => (
      <span key={a.id} data-testid={`artist-link-${a.id}`}>
        {i > 0 ? ', ' : ''}
        <EntityLink kind="artist" id={a.id} label={a.pseudonym} />
      </span>
    ));
  if (participants.length === 0)
    return (
      <span data-testid="artist-links" className={props.className}>
        {links(props.artists)}
      </span>
    );
  return (
    <span data-testid="artist-links" className={`flex min-w-0 flex-col gap-0.5 ${props.className ?? ''}`}>
      {props.artists.length > 0 ? <span className={props.wrap ? undefined : 'truncate'}>{links(props.artists)}</span> : null}
      <span data-testid="artist-participants" className="flex min-w-0 items-center gap-1.5" title={t.participantsHint}>
        {/* the icon of `nav-participations` (the menu item «Участия»), a little smaller; the word is its accessible name */}
        {ParticipationIcon ? <ParticipationIcon className="size-4 shrink-0 text-muted" aria-label={t.participant} role="img" /> : null}
        <span className={props.wrap ? undefined : 'truncate'}>{links(participants)}</span>
      </span>
    </span>
  );
}

/** The text of the column (the grid filter and sort, the quick search): the pseudonyms, else the report string. */
export const artistsText = (artists: readonly ArtistRef[], reportName?: string) =>
  artists.length > 0 ? artists.map((a) => a.pseudonym).join(', ') : (reportName ?? '');

/** The hint of a cell with participants (D-262): «Артисты: …. Участие: …». */
export const artistsHint = (artists: readonly ArtistRef[], participants: readonly ArtistRef[]) =>
  [
    artists.length > 0 ? `${ru.common.artistLinks.title}: ${artistsText(artists)}` : null,
    participants.length > 0 ? `${ru.common.artistLinks.participation}: ${artistsText(participants)}` : null,
  ]
    .filter(Boolean)
    .join('. ');
