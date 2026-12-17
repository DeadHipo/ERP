import { ConflictError, NotFoundError, ValidationError } from '../shared/errors';
import { assertIsrc, normalizeName } from '../shared/identifiers';
import { Decimal } from '../shared/money';
import type { LinksService } from '../modules/links';
import type { PubV2Service } from '../modules/pubv2';
import type { FacadeContext } from './context';
import { assertDate, monthStart, todayIso } from '../shared/dates';
import { isrcTermOf, ownerTermAt, type IsrcTermState } from './pubv2-isrc-terms';
import { songArtistOf } from './pubv2-song-artist';
import { boughtAtOf, songSourceOf } from './pubv2-song-source';
import { readBuyoutsAt } from './publishing-source';

/** A percent of a song or of a line as the screens show it: 4 decimals, no trailing zeros. */
const shareText = (d: Decimal): string => d.toDecimalPlaces(4).toFixed();

export type RecommendationReason = 'songs' | 'exact_name' | 'same_words';

/** A title without its version: `Song (Slowed)`, `Song [Live]` and `Song - Artist` are one song. */
export const baseTitle = (title: string): string =>
  normalizeName(title.replace(/[([].*?[)\]]/g, ' ').replace(/\s-\s.*$/, ' '));

/**
 * The links of publishing v2 to owners (D-183). The facade only suggests (the old map of `pub_writers` left with the old
 * module, D-234): one person-owner with this name or alias, then one with the same words in another order. A link is written only by the
 * operator's confirmation; nothing here is set on its own.
 */
export function pubV2LinksApi(ctx: FacadeContext, m: { pubv2: PubV2Service; links: LinksService }) {
  const { owners, splits } = ctx;
  const { pubv2, links } = m;

  async function recommend(
    name: string,
    _aliases: string[],
    isPerson: (id: string) => boolean,
  ): Promise<{ ownerId: string; reason: RecommendationReason } | null> {
    const exact = (await owners.findOwnersByWriter(name)).filter(isPerson);
    if (exact.length === 1) return { ownerId: exact[0] as string, reason: 'exact_name' };
    if (exact.length > 1) return null;
    const similar = await owners.findSimilarOwners(name);
    const ids = [...new Set(await Promise.all(similar.map((o) => owners.resolveOwnerId(o.id))))].filter(isPerson);
    return ids.length === 1 ? { ownerId: ids[0] as string, reason: 'same_words' } : null;
  }

  const context = async () => {
    const all = await owners.listOwners();
    const byId = new Map(all.map((o) => [o.id, o]));
    return {
      byId,
      isPerson: (id: string) => byId.get(id)?.kind === 'person',
    };
  };

  /** D-287: what the check of a split row reads, once per call: the pseudonyms and the kinds of the owners. */
  const splitContext = async () => {
    const [index, all, resolveOwner] = await Promise.all([owners.artistIndex(), owners.listOwners(), owners.ownerResolver()]);
    return { index, kind: new Map(all.map((o) => [o.id, o.kind])), resolveOwner };
  };
  /** D-287: a row names a pseudonym of the registry whose owner is a person; the surviving id is stored. */
  const checkedSplitRows = async (raw: { artistId: string; share: string }[], c: Awaited<ReturnType<typeof splitContext>>) => {
    const rows: { artistId: string; share: string }[] = [];
    for (const r of raw) {
      const a = c.index.get(r.artistId);
      if (!a) throw new NotFoundError('Artist', r.artistId);
      if (!a.ownerId) throw new ConflictError(`The pseudonym ${a.pseudonym} has no owner`, 'artist_without_owner');
      if (c.kind.get(c.resolveOwner(a.ownerId)) !== 'person') throw new ConflictError('Publishing goes only to a person, not to a label', 'owner_is_label');
      rows.push({ artistId: a.id, share: r.share });
    }
    return rows;
  };

  /** The catalog once per read: the ISRCs of a base title and the pseudonyms of the open split of an ISRC. */
  async function catalog() {
    const [tracks, all, artists, resolveOwner] = await Promise.all([
      owners.listTracks(),
      splits.listSplits(),
      owners.artistIndex(),
      owners.ownerResolver(),
    ]);
    const byTitle = new Map<string, Map<string, string>>();
    const titles = new Map<string, string>();
    for (const t of tracks) {
      if (!t.isrc) continue;
      titles.set(t.isrc, t.title);
      const key = baseTitle(t.title);
      if (!key) continue;
      const m = byTitle.get(key) ?? new Map<string, string>();
      m.set(t.isrc, t.title);
      byTitle.set(key, m);
    }
    const rows = new Map<string, Set<string>>();
    for (const s of all) {
      if (s.validTo !== null) continue;
      const set = rows.get(s.isrc) ?? new Set<string>();
      for (const share of s.shares) set.add(share.artistId);
      rows.set(s.isrc, set);
    }
    const owner = new Map<string, string>();
    for (const a of artists.values()) if (a.ownerId) owner.set(a.id, resolveOwner(a.ownerId));
    const candidates = (title: string, ownerId: string | null) =>
      [...(byTitle.get(baseTitle(title)) ?? new Map<string, string>()).entries()]
        .map(([isrc, trackTitle]) => {
          const ids = [...(rows.get(isrc) ?? [])];
          const own = ownerId !== null && ids.some((id) => owner.get(id) === ownerId);
          return {
            isrc,
            title: trackTitle,
            artists: ids.map((id) => artists.get(id)?.pseudonym ?? '').filter(Boolean),
            reason: own ? ('owner' as const) : ('title' as const),
          };
        })
        .sort((a, b) => (a.reason === b.reason ? a.isrc.localeCompare(b.isrc) : a.reason === 'owner' ? -1 : 1));
    /** The person-owners whose pseudonyms are in the open splits of the tracks with this title. */
    const ownersOfTitle = (title: string) => {
      const out = new Set<string>();
      for (const isrc of (byTitle.get(baseTitle(title)) ?? new Map<string, string>()).keys())
        for (const id of rows.get(isrc) ?? []) {
          const o = owner.get(id);
          if (o) out.add(o);
        }
      return out;
    };
    /** D-279: the pseudonyms of the open split of an ISRC with their owners. */
    const ownersOfIsrc = (isrc: string) =>
      [...(rows.get(isrc) ?? [])].flatMap((id) => {
        const o = owner.get(id);
        return o ? [{ ownerId: o, pseudonym: artists.get(id)?.pseudonym ?? '' }] : [];
      });
    const isrcsOfTitle = (title: string) => [...(byTitle.get(baseTitle(title)) ?? new Map<string, string>()).keys()].sort();
    return { titles, candidates, ownersOfTitle, ownersOfIsrc, isrcsOfTitle };
  }

  /** D-192: the term of each song today, through its ISRCs (the same rule as the calculation). */
  async function songTermStates() {
    const [isrcTerms, ownerTerms, resolve, decided] = await Promise.all([
      links.isrcTerms(),
      links.ownerTerms(),
      owners.ownerResolver(),
      links.songIsrcs(),
    ]);
    const isrcsOf = new Map<string, string[]>();
    for (const l of decided) isrcsOf.set(l.songId, [...(isrcsOf.get(l.songId) ?? []), l.isrc]);
    const date = monthStart(todayIso().slice(0, 7));
    const view = (state: IsrcTermState, ownerId: string | null) => {
      const own = ownerId ? (ownerTermAt(ownerTerms, ownerId, date, resolve)?.percent ?? null) : null;
      if (state.kind === 'term') return { state: 'isrc' as const, percent: state.term.percent, ownerPercent: own };
      if (state.kind === 'conflict') return { state: 'conflict' as const, percent: null, ownerPercent: own };
      return { state: 'owner' as const, percent: own, ownerPercent: own };
    };
    return {
      isrcTerms,
      resolve,
      of: (songId: string, ownerId: string | null) =>
        view(ownerId ? isrcTermOf(isrcsOf.get(songId) ?? [], ownerId, date, isrcTerms, resolve) : { kind: 'none' }, ownerId),
    };
  }

  const ownerOfSongwriters = async () => {
    const out = new Map<string, string>();
    for (const l of await links.songwriterOwners()) out.set(l.songwriterId, await owners.resolveOwnerId(l.ownerId));
    return out;
  };

  /**
   * D-280: the pseudonym each song lands on (the rule of the calculation, `pubv2-song-artist.ts`): the owner's pseudonyms
   * on the song's confirmed ISRCs. Read once per answer.
   */
  async function songArtists() {
    const [all, parts, index, resolve, linked] = await Promise.all([
      splits.listSplits(),
      splits.listParticipations(),
      owners.artistIndex(),
      owners.ownerResolver(),
      links.songIsrcs(),
    ]);
    const onIsrc = new Map<string, string[]>();
    const put = (isrc: string, id: string) => onIsrc.set(isrc, [...(onIsrc.get(isrc) ?? []), id]);
    for (const sp of all) for (const sh of sp.shares) put(sp.isrc, sh.artistId);
    for (const pa of parts) put(pa.isrc, pa.artistId);
    const isrcsOf = new Map<string, string[]>();
    for (const l of linked) isrcsOf.set(l.songId, [...(isrcsOf.get(l.songId) ?? []), l.isrc]);
    const name = (id: string) => index.get(id)?.pseudonym ?? '';
    return (songId: string, ownerId: string | null) => {
      if (!ownerId) return { state: 'none' as const, artists: [] as { artistId: string; pseudonym: string }[] };
      const st = songArtistOf(isrcsOf.get(songId) ?? [], resolve(ownerId), (i) => onIsrc.get(i) ?? [], (id) => index.get(id), resolve);
      const ids = st.kind === 'artist' ? [st.artistId] : st.kind === 'several' ? st.artistIds : [];
      return { state: st.kind, artists: ids.map((artistId) => ({ artistId, pseudonym: name(artistId) })) };
    };
  }

  /**
   * D-313: the source of each song this month, by the rule of the calculation (`songSourceOf`), for the screens.
   * Read once per answer.
   */
  async function songSources() {
    const [writerLinks, versions, linked, all, index, ofSong, buyoutsAt] = await Promise.all([
      links.songwriterOwners(),
      links.songSplits(),
      links.songIsrcs(),
      // the signed master split and the buyout registry, as the money reads them (the rule of 17.12.2026)
      ctx.splits.listSplits(),
      owners.artistIndex(),
      links.songOwners(),
      readBuyoutsAt({ buyouts: ctx.modules.buyouts, owners }),
    ]);
    const month = monthStart(todayIso().slice(0, 7));
    const registrars = new Set(writerLinks.filter((l) => l.registrar).map((l) => l.songwriterId));
    const decided = new Set(writerLinks.map((l) => l.songwriterId));
    const own = new Set(ofSong.map((s) => s.songId));
    const versionOf = new Map<string, (typeof versions)[number]>();
    for (const v of versions) if (v.validFrom <= month && (v.validTo === null || month < v.validTo)) versionOf.set(v.songId, v);
    const isrcsOf = new Map<string, string[]>();
    for (const l of linked) isrcsOf.set(l.songId, [...(isrcsOf.get(l.songId) ?? []), l.isrc]);
    const masterOf = new Map<string, (typeof all)[number]>();
    for (const s of all) if (s.validFrom <= month && (s.validTo === null || month < s.validTo)) masterOf.set(s.isrc, s);
    return (song: { id: string; songwriterId: string }) => {
      const registrar = registrars.has(song.songwriterId);
      const source = songSourceOf({
        version: versionOf.get(song.id),
        hasOwnOwner: own.has(song.id),
        registrar,
        isrcs: isrcsOf.get(song.id) ?? [],
        masterAt: (isrc) => {
          const m = masterOf.get(isrc);
          return m ? { splitId: m.id, shares: m.shares } : undefined;
        },
        survivor: (id) => index.get(id)?.id ?? id,
        boughtAt: boughtAtOf(buyoutsAt, month, (id) => index.get(id)?.id ?? id),
      });
      const rows = source.kind === 'manual' || source.kind === 'track' ? source.rows : [];
      return {
        kind: source.kind === 'author' && !decided.has(song.songwriterId) ? ('none' as const) : source.kind,
        registrar,
        isrc: source.kind === 'track' ? source.isrc : null,
        rows: rows.map((r) => ({ artistId: r.artistId, pseudonym: index.get(r.artistId)?.pseudonym ?? '?', share: shareText(r.share) })),
        // the label's part of the line, from the exact shares (the screen computes nothing)
        labelShare: source.kind === 'track' ? shareText(source.label) : null,
        // D-387: why a track gives nobody anything (the whole line the label's); null otherwise
        empty: source.kind === 'track' ? source.empty : null,
      };
    };
  }

  /**
   * D-386: the other songs of the same songwriter that carry an ISRC (one work spelt two ways in the statements: both
   * follow the same track). A warning only; under two songwriters it is co-authorship and no warning. `titles` are the
   * titles already at hand; a missing one is read once.
   */
  function sharedIsrcIndex(linked: { songId: string; songwriterId: string; isrc: string }[], titles = new Map<string, string>()) {
    const on = new Map<string, string[]>();
    for (const l of linked) {
      const k = `${l.songwriterId}|${l.isrc}`;
      on.set(k, [...(on.get(k) ?? []), l.songId]);
    }
    const titleOf = async (id: string) => {
      // a song is never deleted (D-182); a link to an unknown id still names it, without a title
      if (!titles.has(id)) titles.set(id, await pubv2.getSong(id).then((x) => x.title, (e: unknown) => (e instanceof NotFoundError ? '' : Promise.reject(e))));
      return titles.get(id) ?? '';
    };
    return async (song: { id: string; songwriterId: string }, isrcs: string[]) => {
      const out: { isrc: string; songId: string; title: string }[] = [];
      for (const isrc of new Set(isrcs))
        for (const songId of on.get(`${song.songwriterId}|${isrc}`) ?? []) if (songId !== song.id) out.push({ isrc, songId, title: await titleOf(songId) });
      return out.sort((a, b) => a.isrc.localeCompare(b.isrc) || a.title.localeCompare(b.title) || a.songId.localeCompare(b.songId));
    };
  }

  /** D-279: the songs with an owner of their own, the owner resolved through the merges. */
  const ownerOfSongs = async () => {
    const out = new Map<string, { ownerId: string; source: 'recommended' | 'manual'; decidedBy: string; decidedAt: string }>();
    for (const l of await links.songOwners())
      out.set(l.songId, { ownerId: await owners.resolveOwnerId(l.ownerId), source: l.source, decidedBy: l.decidedBy, decidedAt: l.decidedAt });
    return out;
  };

  /**
   * D-279: the owner a song's money goes to: its own owner, else the owner of its songwriter. `via` says which link
   * decides; the songwriter's owner is named too, so a screen can show what the song's own link takes the place of.
   */
  const ownerView = (
    song: { id: string; songwriterId: string },
    ofWriter: Map<string, string>,
    ofSong: Awaited<ReturnType<typeof ownerOfSongs>>,
    names: Map<string, string>,
  ) => {
    const own = ofSong.get(song.id) ?? null;
    const writerOwner = ofWriter.get(song.songwriterId) ?? null;
    const ownerId = own?.ownerId ?? writerOwner;
    return {
      ownerId,
      ownerName: ownerId ? (names.get(ownerId) ?? '') : null,
      ownerVia: own ? ('song' as const) : writerOwner ? ('songwriter' as const) : null,
      songwriterOwner: writerOwner ? { ownerId: writerOwner, ownerName: names.get(writerOwner) ?? '' } : null,
      songOwner: own ? { ownerId: own.ownerId, ownerName: names.get(own.ownerId) ?? '', source: own.source, decidedBy: own.decidedBy, decidedAt: own.decidedAt } : null,
    };
  };

  /**
   * D-279: who a song can belong to, through its ISRCs: the confirmed ones (D-184), else the tracks of the catalog with
   * its title. Each ISRC leads to the person-owners of the pseudonyms of its open split; an owner reached by more ISRCs
   * comes first. A suggestion only: nothing is set on its own.
   */
  async function songOwnerSuggestions(song: { id: string; title: string }) {
    const [cat, confirmed, all, withTerms] = await Promise.all([
      catalog(),
      links.isrcsOfSong(song.id),
      owners.listOwners(),
      links.ownerTerms(),
    ]);
    const byId = new Map(all.map((o) => [o.id, o]));
    const termed = new Set<string>();
    for (const t of withTerms) termed.add(await owners.resolveOwnerId(t.ownerId));
    const basis = confirmed.length > 0 ? ('isrcs' as const) : ('title' as const);
    const isrcs = basis === 'isrcs' ? [...new Set(confirmed.map((c) => c.isrc))].sort() : cat.isrcsOfTitle(song.title);
    const found = new Map<string, { isrcs: Set<string>; pseudonyms: Set<string> }>();
    for (const isrc of isrcs)
      for (const o of cat.ownersOfIsrc(isrc)) {
        if (byId.get(o.ownerId)?.kind !== 'person') continue;
        const f = found.get(o.ownerId) ?? { isrcs: new Set<string>(), pseudonyms: new Set<string>() };
        f.isrcs.add(isrc);
        if (o.pseudonym) f.pseudonyms.add(o.pseudonym);
        found.set(o.ownerId, f);
      }
    const owners_ = [...found.entries()]
      .map(([ownerId, f]) => ({
        ownerId,
        ownerName: byId.get(ownerId)?.name ?? '',
        pseudonyms: [...f.pseudonyms].sort(),
        isrcs: [...f.isrcs].sort(),
        hasTerms: termed.has(ownerId),
      }))
      .sort((a, b) => b.isrcs.length - a.isrcs.length || a.ownerName.localeCompare(b.ownerName));
    return {
      basis,
      isrcs: isrcs.map((isrc) => ({
        isrc,
        title: cat.titles.get(isrc) ?? '',
        owners: [...new Set(cat.ownersOfIsrc(isrc).filter((o) => byId.get(o.ownerId)?.kind === 'person').map((o) => o.ownerId))].sort(),
      })),
      owners: owners_,
    };
  }

  return {
    /** The songs for the tab «Треки» (D-184): the ones without an ISRC first, largest first. */
    /** P33 (D-236): the songwriter with the ISRCs each of its songs is linked to (`links.song_isrc`, D-184), by ISRC. */
    async pubV2Songwriter(id: string, labelId?: string) {
      const [w, linked, ofSong, all] = await Promise.all([pubv2.songwriter(id, labelId), links.songIsrcs(), ownerOfSongs(), owners.listOwners()]);
      const names = new Map(all.map((o) => [o.id, o.name]));
      const isrcsOf = new Map<string, Set<string>>();
      for (const l of linked) (isrcsOf.get(l.songId) ?? isrcsOf.set(l.songId, new Set()).get(l.songId)!).add(l.isrc);
      return {
        ...w,
        songs: w.songs.map((s) => {
          const own = ofSong.get(s.id);
          return {
            ...s,
            isrcs: [...(isrcsOf.get(s.id) ?? [])].sort(),
            // D-279: the owner of the song itself; null = the songwriter's link decides
            owner: own ? { ownerId: own.ownerId, ownerName: names.get(own.ownerId) ?? '' } : null,
          };
        }),
      };
    },

    async pubV2Songs(labelId?: string) {
      const [{ candidates }, ownerOf, ofSong, songs, decided, all, states, artistOf] = await Promise.all([
        catalog(),
        ownerOfSongwriters(),
        ownerOfSongs(),
        pubv2.listSongs(labelId),
        links.songIsrcs(),
        owners.listOwners(),
        songTermStates(),
        songArtists(),
      ]);
      const sourceOf = await songSources();
      const names = new Map(all.map((o) => [o.id, o.name]));
      const isrcs = new Map<string, string[]>();
      for (const d of decided) isrcs.set(d.songId, [...(isrcs.get(d.songId) ?? []), d.isrc]);
      const sharedOf = sharedIsrcIndex(decided, new Map(songs.map((s) => [s.id, s.title])));
      // D-287: the split of a song in force this month, with the number of its versions
      const [versions, index] = await Promise.all([links.songSplits(), owners.artistIndex()]);
      const versionsOf = new Map<string, typeof versions>();
      for (const v of versions) versionsOf.set(v.songId, [...(versionsOf.get(v.songId) ?? []), v]);
      const month = monthStart(todayIso().slice(0, 7));
      const splitOf = (songId: string) => {
        const list = versionsOf.get(songId);
        if (!list) return null;
        const now = list.find((v) => v.validFrom <= month && (v.validTo === null || month < v.validTo));
        return {
          versions: list.length,
          inForce: now
            ? {
                validFrom: now.validFrom,
                labelShare: now.rows.reduce((a, r) => a.sub(r.share), new Decimal(100)).toFixed(),
                rows: now.rows.map((r) => ({ artistId: index.get(r.artistId)?.id ?? r.artistId, pseudonym: index.get(r.artistId)?.pseudonym ?? '?', share: r.share })),
              }
            : null,
        };
      };
      const shared = new Map<string, Awaited<ReturnType<typeof sharedOf>>>();
      for (const s of songs) shared.set(s.id, await sharedOf({ id: s.id, songwriterId: s.songwriterId }, isrcs.get(s.id) ?? []));
      const rows = songs.map((s) => {
        const view = ownerView({ id: s.id, songwriterId: s.songwriterId }, ownerOf, ofSong, names);
        const ownerId = view.ownerId;
        const found = candidates(s.title, ownerId);
        return {
          songId: s.id,
          title: s.title,
          songwriterId: s.songwriterId,
          songwriter: s.songwriter,
          ...view,
          songArtist: artistOf(s.id, ownerId),
          split: splitOf(s.id),
          payable: s.payable,
          isrcs: (isrcs.get(s.id) ?? []).sort(),
          sharedIsrc: shared.get(s.id) ?? [],
          source: sourceOf({ id: s.id, songwriterId: s.songwriterId }),
          candidates: found.length,
          ownerCandidates: found.filter((c) => c.reason === 'owner').length,
          terms: states.of(s.id, ownerId),
        };
      });
      return [...rows.filter((r) => r.isrcs.length === 0), ...rows.filter((r) => r.isrcs.length > 0)];
    },

    /** The candidates of one song and its confirmed ISRCs, with the titles of the catalog. */
    async pubV2SongCandidates(songId: string) {
      const song = await pubv2.getSong(songId);
      const [{ titles, candidates }, ownerOf, ofSong, decided, all, writers, states, everyOwner, suggestions] = await Promise.all([
        catalog(),
        ownerOfSongwriters(),
        ownerOfSongs(),
        links.isrcsOfSong(songId),
        links.songIsrcs(),
        pubv2.listSongwriters(),
        songTermStates(),
        owners.listOwners(),
        songOwnerSuggestions(song),
      ]);
      const artistOf = await songArtists();
      const sourceOf = await songSources();
      const view = ownerView({ id: songId, songwriterId: song.songwriterId }, ownerOf, ofSong, new Map(everyOwner.map((o) => [o.id, o.name])));
      const ownerId = view.ownerId;
      const mine = new Set(decided.map((d) => d.isrc));
      const isrcTerms = ownerId
        ? states.isrcTerms
            .filter((t) => t.isrc !== null && mine.has(t.isrc) && states.resolve(t.ownerId) === ownerId)
            .map((t) => ({
              id: t.id,
              isrc: t.isrc as string,
              percent: t.percent,
              validFrom: t.validFrom,
              validTo: t.validTo,
              documentId: t.documentId,
              basis: t.basis,
              decidedBy: t.decidedBy,
            }))
            .sort((a, b) => a.isrc.localeCompare(b.isrc) || a.validFrom.localeCompare(b.validFrom))
        : [];
      // D-191: the ISRCs another songwriter already linked to its song (co-authorship) come first after the owner's
      const writerName = new Map(writers.map((w) => [w.id, w.name]));
      const coAuthors = new Map<string, Set<string>>();
      for (const l of all) {
        if (l.songwriterId === song.songwriterId) continue;
        const set = coAuthors.get(l.isrc) ?? new Set<string>();
        set.add(writerName.get(l.songwriterId) ?? '');
        coAuthors.set(l.isrc, set);
      }
      const rank = (c: { reason: string; coAuthors: string[] }) => (c.reason === 'owner' ? 0 : c.coAuthors.length > 0 ? 1 : 2);
      const raw = candidates(song.title, ownerId);
      // D-313: the release date of each candidate (the meta of the track): the earliest is the original
      const released = new Map((await owners.trackMeta.of(raw.map((c) => c.isrc))).map((x) => [x.isrc, x.releaseDate ?? null]));
      // D-317: what each candidate would give as the track of the song (the rule of a registrar's song)
      const month = monthStart(todayIso().slice(0, 7));
      const masters = await ctx.splits.listSplits({ isrcs: [...new Set([...raw.map((c) => c.isrc), ...decided.map((d) => d.isrc)])] });
      const index = await owners.artistIndex();
      const buyoutsAt = await readBuyoutsAt({ buyouts: ctx.modules.buyouts, owners });
      const trackRows = (isrc: string) => {
        const master = masters.find((x) => x.isrc === isrc && x.validFrom <= month && (x.validTo === null || month < x.validTo));
        const source = songSourceOf({
          version: undefined,
          hasOwnOwner: false,
          registrar: true,
          isrcs: [isrc],
          masterAt: () => (master ? { splitId: master.id, shares: master.shares } : undefined),
          survivor: (id) => index.get(id)?.id ?? id,
          boughtAt: boughtAtOf(buyoutsAt, month, (id) => index.get(id)?.id ?? id),
        });
        // a candidate is always one ISRC of a registrar's song: `track` (D-387: with `trackEmpty` when nobody receives)
        return source.kind === 'track'
          ? {
              trackRows: source.rows.map((r) => ({ pseudonym: index.get(r.artistId)?.pseudonym ?? '?', share: shareText(r.share) })),
              trackLabelShare: shareText(source.label),
              trackEmpty: source.empty,
            }
          : { trackRows: [], trackLabelShare: null, trackEmpty: null };
      };
      // D-386: the other songs of this songwriter that already carry each ISRC (a warning, never a refusal)
      const sharedOf = sharedIsrcIndex(all);
      const shared = new Map<string, Awaited<ReturnType<typeof sharedOf>>>();
      // every ISRC on the other songs of this songwriter, so a track found in the catalog warns too
      const others = all.filter((l) => l.songwriterId === song.songwriterId && l.songId !== songId).map((l) => l.isrc);
      for (const isrc of new Set([...raw.map((c) => c.isrc), ...decided.map((d) => d.isrc), ...others]))
        shared.set(isrc, await sharedOf({ id: songId, songwriterId: song.songwriterId }, [isrc]));
      const found = raw
        .map((c) => ({
          ...c,
          releaseDate: released.get(c.isrc) ?? null,
          ...trackRows(c.isrc),
          coAuthors: [...(coAuthors.get(c.isrc) ?? [])].filter(Boolean).sort(),
          sharedIsrc: shared.get(c.isrc) ?? [],
        }))
        .sort((a, b) => rank(a) - rank(b) || a.isrc.localeCompare(b.isrc));
      return {
        songId,
        title: song.title,
        songwriterId: song.songwriterId,
        songwriter: writers.find((w) => w.id === song.songwriterId)?.name ?? '',
        ...view,
        songArtist: artistOf(songId, ownerId),
        source: sourceOf({ id: songId, songwriterId: song.songwriterId }),
        ownerSuggestions: suggestions,
        terms: states.of(songId, ownerId),
        isrcTerms,
        candidates: found,
        isrcs: decided.map((d) => ({ isrc: d.isrc, title: titles.get(d.isrc) ?? '', source: d.source, ...trackRows(d.isrc), sharedIsrc: shared.get(d.isrc) ?? [] })),
        songwriterIsrcs: [...new Set(others)].sort().flatMap((isrc) => shared.get(isrc) ?? []),
      };
    },

    /** The operator's decision: the whole set of ISRCs of a song. An ISRC outside the catalog is refused. */
    async setPubV2SongIsrcs(songId: string, raw: string[], decidedBy: string) {
      const song = await pubv2.getSong(songId);
      const { titles, candidates } = await catalog();
      const ownerOf = await ownerOfSongwriters();
      const own = (await links.songOwner(songId))?.ownerId;
      const known = new Set(candidates(song.title, own ? await owners.resolveOwnerId(own) : (ownerOf.get(song.songwriterId) ?? null)).map((c) => c.isrc));
      const isrcs = [...new Set(raw.map(assertIsrc))];
      for (const isrc of isrcs) if (!titles.has(isrc)) throw new NotFoundError('Track', isrc);
      return ctx.db.transaction(async () => {
        // D-386 (supersedes D-190, D-191): one ISRC under two songs of one songwriter is one work spelt two ways in the
        // statements; both follow the same track. The write goes through and the answer names the other songs.
        const rows = await links.setSongIsrcs(
          { songId, songwriterId: song.songwriterId },
          isrcs.map((isrc) => ({ isrc, source: known.has(isrc) ? ('recommended' as const) : ('manual' as const) })),
          decidedBy,
        );
        const sharedOf = sharedIsrcIndex(await links.songIsrcs());
        return { songId, isrcs: rows.map((r) => r.isrc).sort(), sharedIsrc: await sharedOf({ id: songId, songwriterId: song.songwriterId }, isrcs) };
      });
    },

    /**
     * D-279: the operator's decision: this song is this owner's (its songwriter's link stays for the other songs);
     * null takes the song's own link away. A publishing owner is a person, never a label.
     */
    async setPubV2SongOwner(songId: string, rawOwnerId: string | null, decidedBy: string) {
      const song = await pubv2.getSong(songId);
      if (rawOwnerId === null) {
        await links.setSongOwner({ songId, songwriterId: song.songwriterId }, null, decidedBy);
        return { songId, ownerId: null, ownerName: null, source: null, decidedBy, decidedAt: null };
      }
      const ownerId = await owners.resolveOwnerId(rawOwnerId);
      const owner = await owners.getOwner(ownerId);
      if (owner.kind !== 'person') throw new ConflictError('Publishing goes only to a person, not to a label', 'owner_is_label');
      const hint = await songOwnerSuggestions(song);
      const source = hint.owners.some((o) => o.ownerId === ownerId) ? ('recommended' as const) : ('manual' as const);
      const row = await links.setSongOwner({ songId, songwriterId: song.songwriterId }, { ownerId, source }, decidedBy);
      return { songId, ownerId, ownerName: owner.name, source, decidedBy, decidedAt: row?.decidedAt ?? null };
    },

    /** D-287: the versions of the split of a song, oldest first, with the names of the pseudonyms and their owners. */
    async pubV2SongSplit(songId: string) {
      const song = await pubv2.getSong(songId);
      const [versions, index, all] = await Promise.all([links.songSplits(songId), owners.artistIndex(), owners.listOwners()]);
      const ownerName = new Map(all.map((o) => [o.id, o.name]));
      return {
        songId,
        title: song.title,
        versions: versions.map((v) => ({
          id: v.id,
          validFrom: v.validFrom,
          validTo: v.validTo,
          source: v.source,
          note: v.note,
          decidedBy: v.decidedBy,
          createdAt: v.createdAt,
          labelShare: v.rows.reduce((a, r) => a.sub(r.share), new Decimal(100)).toFixed(),
          rows: v.rows.map((r) => {
            const a = index.get(r.artistId);
            return {
              artistId: a?.id ?? r.artistId,
              pseudonym: a?.pseudonym ?? '?',
              ownerId: a?.ownerId ?? null,
              ownerName: a?.ownerId ? (ownerName.get(a.ownerId) ?? null) : null,
              share: r.share,
            };
          }),
        })),
      };
    },

    /**
     * D-287: the operator's decision: from the month of `validFrom` the money of this song is shared by these
     * pseudonyms (the share of the song in percent; the rest and a song without rows are the label's). The version in
     * force closes; `rows: null` removes every version (the song's owner or its songwriter's link decides again).
     * A pseudonym must be a record of the registry with an owner who is a person.
     */
    async setPubV2SongSplit(
      songId: string,
      input: { validFrom?: string; rows: { artistId: string; share: string }[] | null; note?: string | null; source?: 'manual' | 'import' },
      decidedBy: string,
    ) {
      const song = await pubv2.getSong(songId);
      if (input.rows === null) {
        await links.clearSongSplits(songId);
        return this.pubV2SongSplit(songId);
      }
      if (!input.validFrom) throw new ValidationError('validFrom is required', undefined, 'valid_from_required');
      const validFrom = monthStart(assertDate(input.validFrom).slice(0, 7));
      const rows = await checkedSplitRows(input.rows, await splitContext());
      await links.setSongSplit(
        { songId, songwriterId: song.songwriterId },
        { validFrom, rows, source: input.source ?? 'manual', note: input.note ?? null },
        decidedBy,
      );
      return this.pubV2SongSplit(songId);
    },

    /**
     * D-317: the source of one song as one decision of the operator, all or nothing. `track`: the song gets this one
     * ISRC and every stored split and its own owner go, so the master split of the track decides (a registrar's song
     * only); `manual` / `buyout`: a new version of the song split from a month (a buyout has no rows); `default`:
     * the stored splits and the own owner go, and a registrar's song loses its track (it is the label's), an
     * author's song keeps it (it only names the pseudonym).
     */
    async setPubV2SongSource(
      songId: string,
      input: { kind: 'track' | 'manual' | 'buyout' | 'default'; isrc?: string; validFrom?: string; rows?: { artistId: string; share: string }[]; note?: string },
      decidedBy: string,
    ) {
      return ctx.db.transaction(async () => {
        const song = await pubv2.getSong(songId);
        const registrar = (await links.songwriterOwners()).find((l) => l.songwriterId === song.songwriterId)?.registrar ?? false;
        const dropOwn = async () => {
          if (await links.songOwner(songId)) await links.setSongOwner({ songId, songwriterId: song.songwriterId }, null, decidedBy);
        };
        if (input.kind === 'track') {
          if (!registrar) throw new ConflictError('Only a song of a registrar follows a track', 'not_registrar_song');
          if (!input.isrc) throw new ValidationError('isrc is required', undefined, 'isrc_required');
          await links.clearSongSplits(songId);
          await dropOwn();
          await this.setPubV2SongIsrcs(songId, [input.isrc], decidedBy);
        } else if (input.kind === 'manual' || input.kind === 'buyout') {
          const rows = input.kind === 'buyout' ? [] : (input.rows ?? []);
          if (input.kind === 'manual' && rows.length === 0) throw new ValidationError('rows are required', undefined, 'rows_required');
          await this.setPubV2SongSplit(songId, { validFrom: input.validFrom, rows, note: input.note ?? null }, decidedBy);
        } else {
          await links.clearSongSplits(songId);
          await dropOwn();
          if (registrar) await this.setPubV2SongIsrcs(songId, [], decidedBy);
        }
        // D-386: the other songs of this songwriter on the ISRCs the song carries now (a warning)
        const linked = await links.songIsrcs();
        const sharedOf = sharedIsrcIndex(linked);
        const mine = linked.filter((l) => l.songId === songId).map((l) => l.isrc);
        return {
          songId,
          source: (await songSources())({ id: songId, songwriterId: song.songwriterId }),
          sharedIsrc: await sharedOf({ id: songId, songwriterId: song.songwriterId }, mine),
        };
      });
    },

    /**
     * D-287: the splits of many songs at once, all or nothing (the loader of a past distribution): for every song its
     * versions replace the ones it had, oldest first. The same checks as one split, read once.
     */
    async importPubV2SongSplits(
      items: { songId: string; versions: { validFrom: string; rows: { artistId: string; share: string }[]; note?: string | null }[] }[],
      decidedBy: string,
    ) {
      return ctx.db.transaction(async () => {
        const context = await splitContext();
        let versions = 0;
        for (const item of items) {
          const song = await pubv2.getSong(item.songId);
          await links.clearSongSplits(item.songId);
          for (const v of [...item.versions].sort((a, b) => a.validFrom.localeCompare(b.validFrom))) {
            const validFrom = monthStart(assertDate(v.validFrom).slice(0, 7));
            const rows = await checkedSplitRows(v.rows, context);
            await links.setSongSplit({ songId: item.songId, songwriterId: song.songwriterId }, { validFrom, rows, source: 'import', note: v.note ?? null }, decidedBy);
            versions += 1;
          }
        }
        return { songs: items.length, versions };
      });
    },

    /** A new percent of the linked owner (D-185): the open term closes, a new one starts at the date. */
    async setPublishingTerm(
      input: { ownerId: string; percent: string; validFrom: string; documentId?: string | null; isrc?: string | null; basis?: string | null },
      decidedBy: string,
    ) {
      const ownerId = await owners.resolveOwnerId(input.ownerId);
      const owner = await owners.getOwner(ownerId);
      if (owner.kind !== 'person') throw new ConflictError('Publishing goes only to a person, not to a label', 'owner_is_label');
      // D-192: a term of one track; the ISRC must be in the catalog
      const isrc = input.isrc ? assertIsrc(input.isrc) : null;
      if (isrc && !(await catalog()).titles.has(isrc)) throw new NotFoundError('Track', isrc);
      if (input.documentId) {
        const d = await owners.getDocument(input.documentId);
        if (d.ownerId && d.ownerId !== ownerId) throw new ConflictError('The document belongs to another owner', 'document_owner_mismatch');
      }
      return links.setPublishingTerm({ ...input, isrc, ownerId, decidedBy });
    },

    /** A mistaken term cancelled (D-188): the term it had closed is open again. */
    cancelPublishingTerm(id: string, by: string, reason: string) {
      return links.cancelPublishingTerm(id, by, reason);
    },

    /** Every songwriter with its link and its recommendation: the ones without a link first, largest first. */
    async pubV2Links(labelId?: string) {
      const { byId, isPerson } = await context();
      const { ownersOfTitle } = await catalog();
      const songsOf = new Map<string, string[]>();
      for (const s of await pubv2.listSongs()) songsOf.set(s.songwriterId, [...(songsOf.get(s.songwriterId) ?? []), s.title]);
      const withTerms = new Set<string>();
      for (const t of await links.ownerTerms()) withTerms.add(await owners.resolveOwnerId(t.ownerId));
      /** The owners behind the songs of a songwriter: how many of its songs lead to each, the largest first. */
      const bySongs = (songwriterId: string) => {
        const titles = songsOf.get(songwriterId) ?? [];
        const count = new Map<string, number>();
        for (const title of titles) for (const o of ownersOfTitle(title)) if (isPerson(o)) count.set(o, (count.get(o) ?? 0) + 1);
        const top = [...count.entries()].sort((a, b) => b[1] - a[1] || (byId.get(a[0])?.name ?? '').localeCompare(byId.get(b[0])?.name ?? ''));
        const [first, second] = top;
        const leader = first && first[1] * 2 >= titles.length && (!second || first[1] >= 2 * second[1]) ? first[0] : null;
        return {
          total: titles.length,
          leader,
          candidates: top.slice(0, 3).map(([ownerId, songs]) => ({
            ownerId,
            ownerName: byId.get(ownerId)?.name ?? '',
            songs,
            hasTerms: withTerms.has(ownerId),
          })),
        };
      };
      const decided = new Map((await links.songwriterOwners()).map((l) => [l.songwriterId, l]));
      const artistIndex = await owners.artistIndex();
      const termsOf = new Map<string, { id: string; percent: string; validFrom: string; validTo: string | null; documentId: string | null }[]>();
      for (const t of await links.ownerTerms()) {
        const id = await owners.resolveOwnerId(t.ownerId);
        termsOf.set(id, [...(termsOf.get(id) ?? []), { id: t.id, percent: t.percent, validFrom: t.validFrom, validTo: t.validTo, documentId: t.documentId }]);
      }
      const rows = [];
      for (const w of await pubv2.listSongwriters(labelId)) {
        const link = decided.get(w.id);
        const songs = bySongs(w.id);
        const hint = songs.leader
          ? { ownerId: songs.leader, reason: 'songs' as const }
          : await recommend(w.name, w.aliases, isPerson);
        const linkedOwner = link ? await owners.resolveOwnerId(link.ownerId) : null;
        rows.push({
          songwriterId: w.id,
          name: w.name,
          payable: w.payable,
          link:
            link && linkedOwner
              ? {
                  ownerId: linkedOwner,
                  ownerName: byId.get(linkedOwner)?.name ?? '',
                  source: link.source,
                  decidedBy: link.decidedBy,
                  decidedAt: link.decidedAt,
                  registrar: link.registrar,
                  artistId: link.artistId ? (artistIndex.get(link.artistId)?.id ?? link.artistId) : null,
                  pseudonym: link.artistId ? (artistIndex.get(link.artistId)?.pseudonym ?? null) : null,
                  terms: termsOf.get(linkedOwner) ?? [],
                }
              : null,
          recommendation: hint
            ? { ownerId: hint.ownerId, ownerName: byId.get(hint.ownerId)?.name ?? '', reason: hint.reason, hasTerms: withTerms.has(hint.ownerId) }
            : null,
          songs: songs.total,
          songCandidates: songs.candidates,
        });
      }
      return [...rows.filter((r) => !r.link), ...rows.filter((r) => r.link)];
    },

    /** The operator's decision: this songwriter is this owner. A publishing owner is a person, never a label. */
    /**
     * D-313: `registrar` marks the rights-holder as a registrar of the label (its songs take their shares from their
     * track, else are the label's); `artistId` is the pseudonym its own lines land on, a pseudonym of that owner
     * (null takes it away). A field left out keeps what the link had; a new owner drops the old pseudonym.
     */
    async linkSongwriter(input: { songwriterId: string; ownerId: string; artistId?: string | null; registrar?: boolean }, decidedBy: string) {
      const w = await pubv2.songwriter(input.songwriterId);
      const ownerId = await owners.resolveOwnerId(input.ownerId);
      const owner = await owners.getOwner(ownerId);
      if (owner.kind !== 'person') throw new ConflictError('Publishing goes only to a person, not to a label', 'owner_is_label');
      const { isPerson } = await context();
      const hint = await recommend(w.name, w.aliases, isPerson);
      const was = (await links.songwriterOwners()).find((l) => l.songwriterId === w.id);
      const index = await owners.artistIndex();
      const resolveOwner = await owners.ownerResolver();
      const ownerOf = (artistId: string) => {
        const o = index.get(artistId)?.ownerId;
        return o ? resolveOwner(o) : null;
      };
      let artistId: string | null;
      if (input.artistId === undefined) artistId = was?.artistId && ownerOf(was.artistId) === ownerId ? was.artistId : null;
      else if (input.artistId === null) artistId = null;
      else {
        const a = index.get(input.artistId);
        if (!a) throw new NotFoundError('Artist', input.artistId);
        if (ownerOf(a.id) !== ownerId) throw new ConflictError(`The pseudonym ${a.pseudonym} is not of this owner`, 'artist_of_other_owner');
        artistId = a.id;
      }
      const row = await links.setSongwriterOwner({
        songwriterId: w.id,
        ownerId,
        source: hint?.ownerId === ownerId ? 'recommended' : 'manual',
        decidedBy,
        registrar: input.registrar ?? was?.registrar ?? false,
        artistId,
      });
      return { ...row, ownerName: owner.name, pseudonym: artistId ? (index.get(artistId)?.pseudonym ?? null) : null };
    },
  };
}
