/**
 * The Telegram bot of the decision form: the same packet of questions and the same journal of answers as the page.
 * It only records who answered and how; nothing here touches the store.
 * /start (or /next) sends one question that still has no answer: of the ones addressed to this user (`addressees.json`;
 * a user who is nobody's addressee gets every question), the largest first. An answer, «Не ко мне» or «Позже» brings
 * the next one; a question its addressee declined goes to everybody else. /stat counts the questions.
 *
 *   npx tsx packages/backend/scripts/decisions/bot.ts <dir with questions.json>
 *
 * Private files beside the packets (`packages/backend/scripts/decisions/data/`, git-ignored): `.bot-token` (or `BOT_TOKEN_FILE`) and
 * `allowed.json`, the usernames that may answer (re-read on every update). `DECISIONS_URL` (https) adds the button
 * «Данные», which opens the page of one question as a mini app; the page's server checks the same list.
 * Long polling: no public address is needed for the bot itself.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Markup, Telegraf, type Context } from 'telegraf';
import { message } from 'telegraf/filters';
import { cardHtml } from './card.js';
import { addressees, allowedUsers, isLive, nameTo, openJournal, privateFile, startedBy, type Answer, type Question } from './journal.js';

const dir = process.argv[2] ?? '';
if (!dir || !existsSync(join(dir, 'questions.json'))) {
  console.error('usage: bot.ts <dir with questions.json>');
  process.exit(1);
}
const token = privateFile(dir, '.bot-token', process.env.BOT_TOKEN_FILE);
if (!token) {
  console.error('no bot token: packages/backend/scripts/decisions/data/.bot-token or BOT_TOKEN_FILE');
  process.exit(1);
}
const journal = openJournal(dir);
const pageUrl = (process.env.DECISIONS_URL ?? '').replace(/\/$/, '');
for (const q of journal.readPacket().questions)
  for (const o of q.options)
    if (Buffer.byteLength(`a|${q.id}|${o.id}`) > 64) {
      console.error(`question ${q.id}, option ${o.id}: the ids are too long for a Telegram button (64 bytes)`);
      process.exit(1);
    }

const esc = (s: string): string => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c);
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const when = (iso: string): string => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const find = (id: string): Question | undefined => journal.readPacket().questions.find((q) => q.id === id);

function answerLine(q: Question, a: Answer): string {
  const what = a.forwardTo
    ? `передано: ${a.forwardTo}`
    : a.optionId
      ? (q.options.find((o) => o.id === a.optionId)?.label ?? a.optionId)
      : 'свой ответ';
  return `<b>Ответ:</b> ${esc(what)}${a.text ? ` — «${esc(cut(a.text, 600))}»` : ''}\n${esc(a.by)}, ${when(a.at)}`;
}

/** Every person's latest real answer to the question: several people may answer, all of them count. */
function answersOf(q: Question): string {
  const byUser = new Map<string, Answer>();
  for (const a of journal.readAnswers()) if (a.questionId === q.id && !a.forwardTo) byUser.set(a.by, a);
  return byUser.size ? [...byUser.values()].map((a) => answerLine(q, a)).join('\n') : 'Ответа пока нет.';
}

/** The name on the cards of a Telegram user («@user» → «Кирилл»), where the addressees know the user. */
function who(by: string): string {
  const user = by.replace(/^@/, '').toLowerCase();
  for (const [name, username] of addressees(dir)) if (username === user) return name;
  return by;
}

const card = (q: Question): string => cardHtml(q, journal.readAnswers(), answersOf(q), who);

function keyboard(q: Question, privateChat: boolean) {
  const rows = q.options.map((o, i) => [Markup.button.callback(cut(`${i + 1}. ${o.label}`, 60), `a|${q.id}|${o.id}`)]);
  rows.push([Markup.button.callback(q.kind === 'task' ? 'Нужна помощь' : 'Иначе, напишу', `o|${q.id}`), Markup.button.callback('Не ко мне', `n|${q.id}`), Markup.button.callback('Позже', `l|${q.id}`)]);
  const extra = pageUrl.startsWith('https://') && privateChat
    ? [[Markup.button.webApp('Данные', `${pageUrl}/?q=${encodeURIComponent(q.id)}&single=1`)]]
    : [];
  return Markup.inlineKeyboard([...rows, ...extra]);
}

/** A real answer (an option or a text), not «Не ко мне». */
const isAnswer = (a: Answer): boolean => !a.forwardTo;

/** «Позже»: the questions a user put off, until the bot restarts or nothing else is left for that user. */
const later = new Map<string, Set<string>>();

/**
 * The questions nobody answered yet, and of them the ones that wait for this user: addressed to the user (every
 * question for a user who is nobody's addressee), or declined by their addressee; never the ones the user declined.
 */
function openFor(by: string): { all: Question[]; open: Question[]; mine: Question[]; several: number } {
  const answers = journal.readAnswers();
  const answered = new Set(answers.filter(isAnswer).map((a) => a.questionId));
  const declinedBy = new Map<string, Set<string>>();
  for (const a of answers.filter((x) => !isAnswer(x))) {
    declinedBy.set(a.questionId, (declinedBy.get(a.questionId) ?? new Set<string>()).add(a.by.toLowerCase()));
  }
  const to = addressees(dir);
  const user = by.replace(/^@/, '').toLowerCase();
  const everything = ![...to.values()].includes(user);
  const all = journal.readPacket().questions.filter((q) => isLive(q, answers));
  const open = all.filter((q) => !answered.has(q.id));
  const mine = open.filter((q) => {
    const declined = declinedBy.get(q.id) ?? new Set<string>();
    const addressee = to.get(q.to);
    const passedOn = addressee !== undefined && declined.has(`@${addressee}`);
    return (everything || addressee === undefined || addressee === user || passedOn) && !declined.has(`@${user}`);
  });
  const people = new Map<string, Set<string>>();
  for (const a of answers.filter(isAnswer)) people.set(a.questionId, (people.get(a.questionId) ?? new Set<string>()).add(a.by));
  const several = all.filter((q) => (people.get(q.id)?.size ?? 0) > 1).length;
  return { all, open, mine, several };
}

/** Prompts waiting for a typed answer: the bot's message a user replies to → the question. */
const pending = new Map<string, string>();

const bot = new Telegraf(token);
bot.use(async (ctx, next) => {
  const username = ctx.from?.username?.toLowerCase();
  if (username && allowedUsers(dir).has(username)) return next();
  console.log(`refused: telegram user ${ctx.from?.id ?? '?'}`);
  if (ctx.callbackQuery) await ctx.answerCbQuery('Нет доступа');
  else if (ctx.chat?.type === 'private') await ctx.reply('Нет доступа. Попросите добавить вас в список отвечающих.');
});

const nameOf = (ctx: Context): string => `@${ctx.from?.username ?? ''}`;

/** Sends the largest question that waits for this user, or says there is none. */
async function sendNext(ctx: Context): Promise<void> {
  const by = nameOf(ctx);
  const { open, mine } = openFor(by);
  let put = later.get(by) ?? new Set<string>();
  if (mine.length > 0 && mine.every((q) => put.has(q.id))) {
    later.delete(by);
    put = new Set<string>();
  }
  // A task a decision started comes before the questions: somebody already waits for it.
  const rank = (x: Question): number => (x.kind === 'task' ? 1 : 0);
  const q = mine.filter((x) => !put.has(x.id)).sort((a, b) => rank(b) - rank(a) || Number(b.stake) - Number(a.stake))[0];
  if (!q) {
    await ctx.reply(open.length ? `Вопросов для вас больше нет. Без ответа у других осталось: ${open.length}.` : 'Все вопросы отвечены.');
    return;
  }
  await ctx.reply(card(q), { parse_mode: 'HTML', ...keyboard(q, ctx.chat?.type === 'private') });
}

/**
 * The next link of the chain: the tasks this answer started. The one who answered is told where the task went; its
 * addressee gets a note when the bot knows their private chat (they answered something before), else finds it by /next.
 */
async function announceTasks(ctx: Context, q: Question, optionId: string): Promise<void> {
  const answers = journal.readAnswers();
  const tasks = journal.readPacket().questions.filter((t) => t.after?.question === q.id && t.after.option === optionId && startedBy(t, answers));
  const to = addressees(dir);
  for (const t of tasks) {
    await ctx.reply(`Дальше: задача ${esc(nameTo(t.to))} — «${esc(t.title)}».`, { parse_mode: 'HTML' });
    const user = to.get(t.to);
    const chat = user ? answers.findLast((a) => a.by.toLowerCase() === `@${user}` && a.tgId !== undefined)?.tgId : undefined;
    if (chat !== undefined && chat !== ctx.from?.id) {
      await bot.telegram.sendMessage(chat, `Новая задача от решения ${esc(who(nameOf(ctx)))}: «${esc(t.title)}». Открыть: /next`, { parse_mode: 'HTML' }).catch(() => undefined);
    }
  }
}
bot.start(sendNext);
bot.command('next', sendNext);
bot.command('stat', async (ctx) => {
  const { all, open, mine, several } = openFor(nameOf(ctx));
  await ctx.reply(`Вопросов: ${all.length}\nОтвечено: ${all.length - open.length}\nБез ответа: ${open.length}\nИз них ждут вас: ${mine.length}\nОтветили несколько человек: ${several}`);
});

bot.action(/^a\|(.+)\|(.+)$/, async (ctx) => {
  const q = find(ctx.match[1] ?? '');
  const option = q?.options.find((o) => o.id === ctx.match[2]);
  if (!q || !option) return void (await ctx.answerCbQuery('Такого вопроса или варианта в пакете уже нет'));
  journal.append({ questionId: q.id, optionId: option.id, text: '', by: nameOf(ctx), forwardTo: '', via: 'telegram', tgId: ctx.from.id });
  await ctx.answerCbQuery('Записано');
  await ctx.editMessageText(card(q), { parse_mode: 'HTML', ...keyboard(q, ctx.chat?.type === 'private') });
  await announceTasks(ctx, q, option.id);
  await sendNext(ctx);
});

bot.action(/^n\|(.+)$/, async (ctx) => {
  const q = find(ctx.match[1] ?? '');
  if (!q) return void (await ctx.answerCbQuery('Такого вопроса в пакете уже нет'));
  journal.append({ questionId: q.id, optionId: null, text: '', by: nameOf(ctx), forwardTo: 'не ко мне', via: 'telegram', tgId: ctx.from.id });
  await ctx.answerCbQuery('Отмечено: не ко мне');
  await ctx.editMessageReplyMarkup(undefined);
  await sendNext(ctx);
});

bot.action(/^l\|(.+)$/, async (ctx) => {
  const by = nameOf(ctx);
  later.set(by, (later.get(by) ?? new Set<string>()).add(ctx.match[1] ?? ''));
  await ctx.answerCbQuery('Отложено, решением не считается');
  await sendNext(ctx);
});

bot.action(/^o\|(.+)$/, async (ctx) => {
  const q = find(ctx.match[1] ?? '');
  await ctx.answerCbQuery();
  if (!q) return void (await ctx.reply('Такого вопроса в пакете уже нет. /next'));
  const sent = await ctx.reply(`Напишите свой ответ на вопрос «${q.title}» ответом на это сообщение.`, Markup.forceReply().selective());
  pending.set(`${sent.chat.id}:${sent.message_id}`, q.id);
});

bot.on(message('text'), async (ctx) => {
  const replied = ctx.message.reply_to_message;
  const wait = replied ? pending.get(`${ctx.chat.id}:${replied.message_id}`) : undefined;
  const q = wait ? find(wait) : undefined;
  if (!wait || !replied || !q) {
    if (ctx.chat.type === 'private') await ctx.reply('Следующий вопрос: /next. Статистика: /stat');
    return;
  }
  const text = ctx.message.text.trim().slice(0, 4000);
  const a = journal.append({ questionId: q.id, optionId: null, text, by: nameOf(ctx), forwardTo: '', via: 'telegram', tgId: ctx.from.id });
  pending.delete(`${ctx.chat.id}:${replied.message_id}`);
  await ctx.reply(`Записано.\n\n<b>${esc(q.title)}</b>\n${answerLine(q, a)}`, { parse_mode: 'HTML' });
  await sendNext(ctx);
});

bot.catch((err) => {
  console.error('bot error:', err instanceof Error ? err.message : err);
});
await bot.telegram.setMyCommands([{ command: 'next', description: 'Следующий вопрос' }, { command: 'stat', description: 'Сколько вопросов и сколько без ответа' }]);
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
console.log(`decisions bot: long polling (${journal.packetPath})${pageUrl ? `, page ${pageUrl}` : ''}`);
await bot.launch();
