/**
 * The packet of questions and the journal of answers of the decision form, shared by the page's server and the bot.
 * An answer is one line of `answers.jsonl` beside `questions.json`; nothing here touches the store.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface Scenario { label: string; value: string; note?: string }
/** `next`: what the answer starts, said on the card before it is chosen («задача Богдану: проверить ставку»). */
export interface Option { id: string; label: string; action: string; next?: string }
/** One cause of a difference, for the table «из чего разница»: the amount is signed, `whose` names who decides it. */
export interface Part { reason: string; amount: string; whose?: string }
export interface Question {
  id: string; to: string; stake: string; title: string; subtitle?: string; story: string;
  /** «Уже известно»: a decision, rule or document about the question, one per line; «Не к решению»: what else is in the difference. */
  known?: string; aside?: string;
  scenarios?: Scenario[]; options: Option[];
  /** The stake is an estimate that a check confirms later. */
  estimate?: boolean;
  parts?: Part[];
  /**
   * A task is the next link after a decision: `story` holds the decision, `steps` what to check, `done` the result
   * that closes it. `after` names the answer that starts it: until that option is the latest answer of that question
   * the task is shown to nobody.
   */
  kind?: 'task';
  after?: { question: string; option: string };
  steps?: string[]; done?: string;
}
export interface Packet { builtAt: string; questions: Question[] }
export interface Answer {
  questionId: string; optionId: string | null; text: string; by: string; forwardTo: string; at: string;
  /** Where the answer came from; `by` is typed by hand only for `web`. */
  via: 'web' | 'telegram-page' | 'telegram';
  tgId?: number;
}
export interface TgUser { id: number; username: string }

/** The cases of the addressees' names on a card («Кириллу», «от решения Кирилла»); an unknown name stays as it is. */
const CASES: Record<string, { to: string; of: string }> = {
  Кирилл: { to: 'Кириллу', of: 'Кирилла' }, Богдан: { to: 'Богдану', of: 'Богдана' },
  Катя: { to: 'Кате', of: 'Кати' }, Маша: { to: 'Маше', of: 'Маши' },
};
export const nameTo = (name: string): string => CASES[name]?.to ?? name;
export const nameOf = (name: string): string => CASES[name]?.of ?? name;

/** The answer that started a task, or undefined while the task waits; a question without `after` has none. */
export function startedBy(q: Question, answers: Answer[]): Answer | undefined {
  if (!q.after) return undefined;
  let last: Answer | undefined;
  for (const a of answers) if (a.questionId === q.after.question && !a.forwardTo) last = a;
  return last?.optionId === q.after.option ? last : undefined;
}
export const isLive = (q: Question, answers: Answer[]): boolean => !q.after || startedBy(q, answers) !== undefined;

export function openJournal(dir: string) {
  const packetPath = join(resolve(dir), 'questions.json');
  const answersPath = join(resolve(dir), 'answers.jsonl');
  const readPacket = (): Packet => JSON.parse(readFileSync(packetPath, 'utf8')) as Packet;
  const readAnswers = (): Answer[] =>
    existsSync(answersPath)
      ? readFileSync(answersPath, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Answer)
      : [];
  return {
    packetPath,
    readPacket,
    readAnswers,
    latest(): Record<string, Answer> {
      const out: Record<string, Answer> = {};
      for (const a of readAnswers()) out[a.questionId] = a;
      return out;
    },
    append(a: Omit<Answer, 'at'>): Answer {
      const answer: Answer = { ...a, at: new Date().toISOString() };
      appendFileSync(answersPath, `${JSON.stringify(answer)}\n`);
      return answer;
    },
  };
}

/** A private file beside the packets (`packages/backend/scripts/decisions/data/<name>`), or '' when it is absent. */
export function privateFile(dir: string, name: string, env?: string): string {
  const path = env ?? join(resolve(dir), '..', name);
  return existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
}

/** The Telegram usernames that may answer, lower case without `@` (`allowed.json`: an array of strings). */
export function allowedUsers(dir: string): Set<string> {
  const text = privateFile(dir, 'allowed.json', process.env.DECISIONS_ALLOWED_FILE);
  const list = text ? (JSON.parse(text) as string[]) : [];
  return new Set(list.map((u) => u.replace(/^@/, '').toLowerCase()));
}

/** Who a question is for: the name on the card → the Telegram username, lower case (`addressees.json`). */
export function addressees(dir: string): Map<string, string> {
  const text = privateFile(dir, 'addressees.json', process.env.DECISIONS_ADDRESSEES_FILE);
  const names = text ? (JSON.parse(text) as Record<string, string>) : {};
  return new Map(Object.entries(names).map(([name, user]) => [name, user.replace(/^@/, '').toLowerCase()]));
}

/** The user of a mini app's `initData`, when its signature by the bot token holds and it is younger than a day. */
export function verifyInitData(initData: string, botToken: string): TgUser | null {
  const fields = new URLSearchParams(initData);
  const hash = fields.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash) || !botToken) return null;
  fields.delete('hash');
  const check = [...fields.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(check).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const age = Date.now() / 1000 - Number.parseInt(fields.get('auth_date') ?? '0', 10);
  if (!(age >= 0 && age < 86_400)) return null;
  try {
    const user = JSON.parse(fields.get('user') ?? '') as { id?: number; username?: string };
    return typeof user.id === 'number' && user.username ? { id: user.id, username: user.username } : null;
  } catch {
    return null;
  }
}
