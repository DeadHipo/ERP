/**
 * The decision form: serves the page and the packet of questions, and keeps the answers. It never touches the store:
 * an answer is a line of `answers.jsonl` in the packet's folder, read later by whoever prepares the change.
 *
 *   PORT=3170 npx tsx packages/backend/scripts/decisions/server.ts <dir with questions.json>
 *
 * GET /api/packet → { builtAt, questions, answers: { [questionId]: the latest answer } }
 * POST /api/answers { questionId, optionId | null, text, by, forwardTo } → the stored answer
 * Listens on 127.0.0.1 by default: the packet holds money per pseudonym. `HOST=0.0.0.0` opens it to the network and
 * then an access key is required (`DECISIONS_KEY`, or the file named by `DECISIONS_KEY_FILE`, at least 24 characters):
 * the first visit is `/?k=<key>`, which sets a cookie and redirects to the clean address; without it every route is 401.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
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

const host = process.env.HOST ?? '127.0.0.1';
const local = host === '127.0.0.1' || host === 'localhost' || host === '::1';
const key = (process.env.DECISIONS_KEY ?? (process.env.DECISIONS_KEY_FILE ? readFileSync(process.env.DECISIONS_KEY_FILE, 'utf8') : '')).trim();
if (!local && key.length < 24) {
  console.error(`HOST=${host} opens the form to the network: set DECISIONS_KEY or DECISIONS_KEY_FILE (at least 24 characters)`);
  process.exit(1);
}
const digest = (v: string): Buffer => createHash('sha256').update(v).digest();
const isKey = (v: unknown): boolean => typeof v === 'string' && timingSafeEqual(digest(v), digest(key));
const COOKIE = 'decisions_key';

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' });
  if (!key) return void next();
  if (isKey(req.query.k)) {
    const secure = req.get('x-forwarded-proto') === 'https' ? '; Secure' : '';
    res.set('Set-Cookie', `${COOKIE}=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
    const rest = new URLSearchParams(req.query as Record<string, string>);
    rest.delete('k');
    const tail = rest.toString();
    return void res.redirect(302, tail ? `${req.path}?${tail}` : req.path);
  }
  const sent = (req.get('cookie') ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  if (sent && isKey(decodeURIComponent(sent.slice(COOKIE.length + 1)))) return void next();
  res.status(401).type('text').send('Нет доступа: откройте ссылку с ключом.');
});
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
app.listen(port, host, () => {
  console.log(`decisions: http://${host}:${port} (${packetPath})${key ? ', access by key' : ''}`);
});
