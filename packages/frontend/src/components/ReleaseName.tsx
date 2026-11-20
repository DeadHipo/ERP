import type { ReleaseEntry } from '@erp/shared/api-responses';
import { displayReleaseTitleOf } from '@erp/shared/release-title';
import { Cover } from './Cover';
import { EntityLink } from './EntityLink';

/**
 * A UPC as a person reads it (D-273): the cover box of the release meta (empty without one), the title, the UPC in small
 * print, all a link to the release (P8). The title is `displayReleaseTitleOf(release, labelId)` (the release meta, the
 * registry row of the page's label, the report title); without one the link reads the UPC, once. Nothing is computed.
 */
export function ReleaseName(props: { upc: string; release?: ReleaseEntry | null; labelId: string }) {
  const title = props.release ? displayReleaseTitleOf(props.release, props.labelId || null) : null;
  return (
    <span className="inline-flex items-center gap-2" data-testid={`release-name-${props.upc}`}>
      <Cover url={props.release?.meta?.coverUrl} />
      <span className="flex min-w-0 flex-col leading-tight">
        <EntityLink kind="upc" id={props.upc} label={title ?? props.upc} />
        {title !== null ? <span className="text-xs text-muted">{props.upc}</span> : null}
      </span>
    </span>
  );
}
