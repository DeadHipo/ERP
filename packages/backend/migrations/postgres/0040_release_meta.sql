-- D-265: the metadata of a release by UPC, as the track meta of D-238 (the owner, 2026-11-20: per organization, no
-- history; edited from the API; the loader from the isrc-lookup collector comes later). Navigation, not money: the
-- calculation never reads these tables.
--   release_meta      one row per UPC: what the screens show (the title as the platform gives it, no version cut off);
--   release_platforms what was found on each platform for the release (1 : N); `source` tells the loader's own entry.
CREATE TABLE IF NOT EXISTS owners.release_meta (
    org_id            text        NOT NULL,
    upc               text        NOT NULL CHECK (upc ~ '^[0-9]{11,14}$'),
    title             text,
    artists           text,
    release_type      text        CHECK (release_type IN ('single', 'album', 'compilation')),
    track_count       integer     CHECK (track_count > 0),
    release_date      date,
    cover_url         text,
    primary_platform  text,
    updated_at        timestamptz NOT NULL,
    updated_by        text        NOT NULL,
    PRIMARY KEY (org_id, upc)
);

CREATE TABLE IF NOT EXISTS owners.release_platforms (
    org_id        text        NOT NULL,
    id            text        PRIMARY KEY,
    upc           text        NOT NULL CHECK (upc ~ '^[0-9]{11,14}$'),
    platform      text        NOT NULL,
    platform_id   text,
    url           text,
    title         text,
    artists       text,
    release_type  text        CHECK (release_type IN ('single', 'album', 'compilation')),
    track_count   integer     CHECK (track_count > 0),
    release_date  date,
    cover_url     text,
    status        text        NOT NULL DEFAULT 'found' CHECK (status IN ('found', 'not_found', 'error')),
    source        text        NOT NULL DEFAULT 'manual',
    updated_at    timestamptz NOT NULL,
    updated_by    text        NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS release_platforms_entry
    ON owners.release_platforms (org_id, upc, platform, coalesce(platform_id, ''));
CREATE INDEX IF NOT EXISTS release_platforms_upc ON owners.release_platforms (org_id, upc);
