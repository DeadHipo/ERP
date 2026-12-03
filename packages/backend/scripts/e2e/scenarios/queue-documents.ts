import type { Scenario } from './index';

// S12 (G19), S13 (G10a/b), S32 (rule_unconfirmed): the waiting queue, document actions.

export const queueDocuments: Scenario[] = [
  {
    id: 'S12',
    async run(_f, { seed }) {
      const c = seed.sc(12, 1); // row A 50 with no document; P 10 (bucket, label_share) approved
      await c.person('A', 'P');
      await c.track(1);
      await c.split(1, [['A', '50']], { doc: null });
      await c.part(1, 'P', '10', 'bucket', 'label_share');
      await c.load('2026-03', [{ j: 1, net: '100' }]);
    },
  },
  {
    id: 'S13',
    async run(f, { seed }) {
      const c = seed.sc(13, 1);
      await c.person('A', 'L', 'D');
      await c.track(1);
      const q1 = await c.assumption('Q1', 'Q1: less other participants');
      await c.split(1, [['A', '23'], ['L', '20', q1], ['D', '7']]);
      const buyout = await c.doc('buyout', 'buyout');
      // a version of the old buy-out shape (the seller 0 from 2026-05, B8 of the buyouts SPEC: such versions stay in the
      // live data, «0 так 0»); the rows keep their own documents, so L stays an assumption in 05
      await f.changeSplit({
        isrc: c.isrc(1),
        from: '2026-05-01',
        shares: [
          { artistId: c.id('A'), percent: '0' },
          { artistId: c.id('L'), percent: '20', documentId: q1 },
          { artistId: c.id('D'), percent: '7' },
        ],
        documentId: buyout,
      });
      await c.load('2026-03', [{ j: 1, net: '100' }]);
      await c.load('2026-05', [{ j: 1, net: '100' }]);
    },
  },
  {
    id: 'S32',
    async run(_f, { seed }) {
      const c = seed.sc(32, 1); // row A 50 (approved appendix); P 10 under a contract with a file, not approved
      await c.person('A', 'P');
      await c.track(1);
      await c.split(1, [['A', '50']]);
      const contract = await c.f.modules.owners.createDocument({
        kind: 'contract',
        title: 'Settlement contract 321 (not approved)',
        fileRef: 'dummy://contract-321.pdf',
        ownerId: null,
        requiresApproval: true,
      });
      c.keys.documents['unapproved-contract'] = contract.id;
      await c.part(1, 'P', '10', 'bucket', 'label_share', { doc: contract.id });
      await c.load('2026-03', [{ j: 1, net: '100' }]);
    },
  },
];
