/**
 * The decision form: serves the page and the packet of questions, and keeps the answers. It never touches the store:
 * an answer is a line of `answers.jsonl` in the packet's folder, read later by whoever prepares the change.
 *
 *   PORT=3170 npx tsx packages/backend/scripts/decisions/server.ts <dir with questions.json>
 *
 * GET /api/packet → { builtAt, questions, answers: { [questionId]: the latest answer } }
 * POST /api/answers { questionId, optionId | null, text, by, forwardTo } → the stored answer
 * Listens on 127.0.0.1 by default: the packet holds money per pseudonym. `HOST=0.0.0.0` opens it to the network and
 * then an access key is required (`DECISIONS_KEY`, or the file named by `DECISIONS_KEY_FILE`, at least 24 characters).
 * The page itself holds no data and is served to anyone; `/api` answers only to
 *   - the key: the first visit is `/?k=<key>`, which sets a cookie and redirects to the clean address, or
 *   - a Telegram mini app opened from the bot (`bot.ts`): the header `X-Telegram-Init-Data`, signed by the bot token
 *     (`packages/backend/scripts/decisions/data/.bot-token`) for a user of `packages/backend/scripts/decisions/data/allowed.json`; the answer is then recorded under
 *     that username, whatever the page sent.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { allowedUsers, isLive, openJournal, privateFile, verifyInitData, type TgUser } from './journal.js';

const dir = process.argv[2] ?? '';
if (!dir || !existsSync(join(dir, 'questions.json'))) {
  console.error('usage: server.ts <dir with questions.json>');
  process.exit(1);
}
const journal = openJournal(dir);
const pagePath = join(import.meta.dirname, 'page.html');
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const host = process.env.HOST ?? '127.0.0.1';
const local = host === '127.0.0.1' || host === 'localhost' || host === '::1';
const key = (process.env.DECISIONS_KEY ?? (process.env.DECISIONS_KEY_FILE ? readFileSync(process.env.DECISIONS_KEY_FILE, 'utf8') : '')).trim();
if (!local && key.length < 24) {
  console.error(`HOST=${host} opens the form to the network: set DECISIONS_KEY or DECISIONS_KEY_FILE (at least 24 characters)`);
  process.exit(1);
}
const botToken = privateFile(dir, '.bot-token', process.env.BOT_TOKEN_FILE);
const digest = (v: string): Buffer => createHash('sha256').update(v).digest();
const isKey = (v: unknown): boolean => typeof v === 'string' && timingSafeEqual(digest(v), digest(key));
const COOKIE = 'decisions_key';

/** The Telegram user of the request, when the mini app signed it and the user may answer. */
function telegramUser(req: express.Request): TgUser | null {
  const user = botToken ? verifyInitData(req.get('x-telegram-init-data') ?? '', botToken) : null;
  return user && allowedUsers(dir).has(user.username.toLowerCase()) ? user : null;
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' });
  if (key && isKey(req.query.k)) {
    const secure = req.get('x-forwarded-proto') === 'https' ? '; Secure' : '';
    res.set('Set-Cookie', `${COOKIE}=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
    const rest = new URLSearchParams(req.query as Record<string, string>);
    rest.delete('k');
    const tail = rest.toString();
    return void res.redirect(302, tail ? `${req.path}?${tail}` : req.path);
  }
  next();
});
app.get('/', (_req, res) => {
  res.type('html').send(readFileSync(pagePath, 'utf8'));
});
app.use('/api', (req, res, next) => {
  const tg = telegramUser(req);
  res.locals.tg = tg;
  if (!key || tg) return void next();
  const sent = (req.get('cookie') ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  if (sent && isKey(decodeURIComponent(sent.slice(COOKIE.length + 1)))) return void next();
  res.status(401).json({ error: 'no access' });
});
app.use(express.json({ limit: '64kb' }));
app.get('/api/packet', (_req, res) => {
  const tg = res.locals.tg as TgUser | null;
  const packet = journal.readPacket();
  const answers = journal.readAnswers();
  // A task shows only once the decision that starts it is given, as in the bot.
  res.json({ ...packet, questions: packet.questions.filter((q) => isLive(q, answers)), answers: journal.latest(), me: tg ? `@${tg.username}` : null });
});
app.post('/api/answers', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const tg = res.locals.tg as TgUser | null;
  const question = journal.readPacket().questions.find((q) => q.id === body.questionId);
  if (!question) return void res.status(404).json({ error: 'no such question' });
  const optionId = str(body.optionId, 64) || null;
  if (optionId && !question.options.some((o) => o.id === optionId)) return void res.status(400).json({ error: 'no such option' });
  const by = tg ? `@${tg.username}` : str(body.by, 80);
  const text = str(body.text, 4000);
  const forwardTo = str(body.forwardTo, 80);
  if (!by) return void res.status(400).json({ error: 'by is required' });
  if (!optionId && !text && !forwardTo) return void res.status(400).json({ error: 'an empty answer' });
  res.json(journal.append({ questionId: question.id, optionId, text, by, forwardTo, via: tg ? 'telegram-page' : 'web', ...(tg ? { tgId: tg.id } : {}) }));
});

const port = Number.parseInt(process.env.PORT ?? '3170', 10);
app.listen(port, host, () => {
  console.log(`decisions: http://${host}:${port} (${journal.packetPath})${key ? ', access by key' : ''}${botToken ? ' or Telegram' : ''}`);
});
