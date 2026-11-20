import type { ReleaseEntry } from '@erp/shared/api-responses';
import { displayReleaseTitleOf, pageRegistryRow } from '@erp/shared/release-title';
import { formatLocalDateTime } from '../lib/datetime';
import { ru } from '../i18n/ru';
import { Cover } from './Cover';
import { EntityLink } from './EntityLink';

/**
 * A UPC as a person reads it (D-273, D-276): the cover box of the release meta (empty without one), the title, and in
 * small print the release date and type, all a link to the release (P8). The title is `displayReleaseTitleOf(release,
 * labelId)` (the release meta, the registry row of the page's label, the report title); without one the link reads
 * the UPC, once. The date is the meta's, else the one of that registry row; the type is the meta's. Nothing is computed.
 */
export function ReleaseName(props: { upc: string; release?: ReleaseEntry | null; labelId: string }) {
  const release = props.release;
  const title = release ? displayReleaseTitleOf(release, props.labelId || null) : null;
  const date = release ? (release.meta?.releaseDate ?? pageRegistryRow(release.registry, props.labelId || null)?.releasedAt ?? null) : null;
  const type = release?.meta?.releaseType ? (ru.catalog.releases.types[release.meta.releaseType] ?? release.meta.releaseType) : null;
  const subtitle = [date ? formatLocalDateTime(date) : null, type].filter(Boolean).join(' · ');
  return (
    <span className="inline-flex items-center gap-2" data-testid={`release-name-${props.upc}`}>
      <Cover url={release?.meta?.coverUrl} />
      <span className="flex min-w-0 flex-col leading-tight">
        <EntityLink kind="upc" id={props.upc} label={title ?? props.upc} />
        {subtitle !== '' ? (
          <span className="text-xs text-muted" data-testid={`release-subtitle-${props.upc}`}>
            {subtitle}
          </span>
        ) : null}
      </span>
    </span>
  );
}
