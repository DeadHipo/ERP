/**
 * The decision form: serves the page and the packet of questions, and keeps the answers. It never touches the store:
 * an answer is a line of `answers.jsonl` in the packet's folder, read later by whoever prepares the change.
 *
 *   PORT=3170 npx tsx packages/backend/scripts/decisions/server.ts <dir with questions.json>
 *
 * GET /api/packet → { builtAt, questions, answers: { [questionId]: the latest answer } }
 * POST /api/answers { questionId, optionId | null, text, by, forwardTo } → the stored answer
 * Listens on 127.0.0.1 only: the packet holds money per pseudonym.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import express from 'express';

interface Question { id: string; options: { id: string }[] }
interface Packet { builtAt: string; questions: Question[] }
interface Answer { questionId: string; optionId: string | null; text: string; by: string; forwardTo: string; at: string }

const dir = process.argv[2];
if (!dir || !existsSync(join(dir, 'questions.json'))) {
  console.error('usage: server.ts <dir with questions.json>');
  process.exit(1);
}
const packetPath = join(resolve(dir), 'questions.json');
const answersPath = join(resolve(dir), 'answers.jsonl');
const pagePath = join(import.meta.dirname, 'page.html');

const readPacket = (): Packet => JSON.parse(readFileSync(packetPath, 'utf8')) as Packet;
const readAnswers = (): Answer[] =>
  existsSync(answersPath)
    ? readFileSync(answersPath, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Answer)
    : [];
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const app = express();
app.use(express.json({ limit: '64kb' }));
app.get('/', (_req, res) => {
  res.type('html').send(readFileSync(pagePath, 'utf8'));
});
app.get('/api/packet', (_req, res) => {
  const latest: Record<string, Answer> = {};
  for (const a of readAnswers()) latest[a.questionId] = a;
  res.set('Cache-Control', 'no-store').json({ ...readPacket(), answers: latest });
});
app.post('/api/answers', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const question = readPacket().questions.find((q) => q.id === body.questionId);
  if (!question) return void res.status(404).json({ error: 'no such question' });
  const optionId = str(body.optionId, 64) || null;
  if (optionId && !question.options.some((o) => o.id === optionId)) return void res.status(400).json({ error: 'no such option' });
  const answer: Answer = { questionId: question.id, optionId, text: str(body.text, 4000), by: str(body.by, 80), forwardTo: str(body.forwardTo, 80), at: new Date().toISOString() };
  if (!answer.by) return void res.status(400).json({ error: 'by is required' });
  if (!answer.optionId && !answer.text && !answer.forwardTo) return void res.status(400).json({ error: 'an empty answer' });
  appendFileSync(answersPath, `${JSON.stringify(answer)}\n`);
  res.json(answer);
});

const port = Number.parseInt(process.env.PORT ?? '3170', 10);
app.listen(port, '127.0.0.1', () => {
  console.log(`decisions: http://127.0.0.1:${port} (${packetPath})`);
});
