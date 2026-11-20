/**
 * The kinds of a release in its metadata (D-265), as the platforms give them. The database checks the same list
 * (migration 0040); a new kind is one line here, in that CHECK and in the frontend dictionary.
 */
export const RELEASE_TYPES = ['single', 'album', 'compilation'] as const;
export type ReleaseType = (typeof RELEASE_TYPES)[number];
