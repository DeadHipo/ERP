import { Router } from 'express';
import * as S from '@erp/shared/api-schemas';
import type { Facade } from '../../facade';
import { param, parse } from '../http';
import { receiveUpload, uploadBook, uploadLabel } from '../upload';

/** Publishing v2 (D-182): the report summaries as a list of files, songwriters and songs; no owner, no money rule. */
export function publishingV2Router(facade: Facade, opts: { tmpDir: string }) {
  const { pubv2 } = facade.modules;
  const r = Router();

  r.get('/publishing-v2/files', async (req, res) => res.json(await pubv2.listFiles(parse(S.labelQuery, req.query).label)));
  r.post('/publishing-v2/files', async (req, res) => {
    const { labelId, bookId } = await uploadBook(facade, req, { mainByDefault: true }); // before the body is received (D-169, D-425); publishing goes to the main book unless another is named (D-427)
    const { replace, expectReplaces } = parse(S.pubV2UploadQuery, req.query);
    const up = await receiveUpload(req, opts.tmpDir);
    try {
      res.status(201).json(
        await facade.ingestPubV2File({
          path: up.path,
          fileName: up.fileName,
          labelId,
          bookId,
          replace: replace === '1',
          expectReplaces: expectReplaces === undefined ? undefined : expectReplaces.split(',').map((x) => x.trim()).filter(Boolean),
        }),
      );
    } finally {
      await up.cleanup();
    }
  });
  // D-312: what the load of a file would do; nothing written (the label is checked before the body is received)
  r.post('/publishing-v2/files/preview', async (req, res) => {
    const labelId = await uploadLabel(facade, req);
    const up = await receiveUpload(req, opts.tmpDir);
    try {
      res.json(await facade.previewPubV2File({ path: up.path, fileName: up.fileName, labelId }));
    } finally {
      await up.cleanup();
    }
  });
  r.post('/publishing-v2/files/:id/remove', async (req, res) => res.json(await pubv2.removeFile(param(req, 'id'))));
  r.get('/publishing-v2/songwriters', async (req, res) =>
    res.json(await pubv2.listSongwriters(parse(S.labelQuery, req.query).label)),
  );
  r.get('/publishing-v2/songwriters/:id', async (req, res) =>
    res.json(await facade.pubV2Songwriter(param(req, 'id'), parse(S.labelQuery, req.query).label)),
  );
  r.get('/publishing-v2/links', async (req, res) => res.json(await facade.pubV2Links(parse(S.labelQuery, req.query).label)));
  r.post('/publishing-v2/links', async (req, res) =>
    res.json(await facade.linkSongwriter(parse(S.pubV2LinkBody, req.body), res.locals.operator as string)),
  );
  r.get('/publishing-v2/songs', async (req, res) => res.json(await facade.pubV2Songs(parse(S.labelQuery, req.query).label)));
  r.get('/publishing-v2/songs/:id/candidates', async (req, res) => {
    parse(S.labelQuery, req.query);
    res.json(await facade.pubV2SongCandidates(param(req, 'id')));
  });
  r.post('/publishing-v2/songs/:id/isrcs', async (req, res) =>
    res.json(await facade.setPubV2SongIsrcs(param(req, 'id'), parse(S.pubV2SongIsrcsBody, req.body).isrcs, res.locals.operator as string)),
  );
  r.post('/publishing-v2/songs/:id/owner', async (req, res) =>
    res.json(await facade.setPubV2SongOwner(param(req, 'id'), parse(S.pubV2SongOwnerBody, req.body).ownerId, res.locals.operator as string)),
  );
  r.post('/publishing-v2/songs/:id/source', async (req, res) =>
    res.json(await facade.setPubV2SongSource(param(req, 'id'), parse(S.pubV2SongSourceBody, req.body), res.locals.operator as string)),
  );
  r.get('/publishing-v2/songs/:id/split', async (req, res) => {
    parse(S.labelQuery, req.query);
    res.json(await facade.pubV2SongSplit(param(req, 'id')));
  });
  r.post('/publishing-v2/songs/:id/split', async (req, res) =>
    res.json(await facade.setPubV2SongSplit(param(req, 'id'), parse(S.pubV2SongSplitBody, req.body), res.locals.operator as string)),
  );
  r.post('/publishing-v2/terms', async (req, res) =>
    res.status(201).json(await facade.setPublishingTerm(parse(S.pubV2TermBody, req.body), res.locals.operator as string)),
  );
  r.post('/publishing-v2/terms/:id/cancel', async (req, res) =>
    res.json(await facade.cancelPublishingTerm(param(req, 'id'), res.locals.operator as string, parse(S.pubV2TermCancelBody, req.body).reason)),
  );
  return r;
}
