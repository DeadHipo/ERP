/**
 * The Telegram bot of the decision form: the same packet of questions and the same journal of answers as the page.
 * It only records who answered and how; nothing here touches the store.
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
import { allowedUsers, openJournal, privateFile, type Answer, type Question } from './journal.js';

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
const money = (v: string): string => {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v;
};
const when = (iso: string): string => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const find = (id: string): Question | undefined => journal.readPacket().questions.find((q) => q.id === id);

function answerLine(q: Question, a: Answer | undefined): string {
  if (!a) return 'Ответа пока нет.';
  const what = a.forwardTo
    ? `передано: ${a.forwardTo}`
    : a.optionId
      ? (q.options.find((o) => o.id === a.optionId)?.label ?? a.optionId)
      : 'свой ответ';
  return `<b>Ответ:</b> ${esc(what)}${a.text ? ` — «${esc(cut(a.text, 600))}»` : ''}\n${esc(a.by)}, ${when(a.at)}`;
}

function card(q: Question, a: Answer | undefined): string {
  const scenarios = q.scenarios.map((s) => `• ${esc(s.label)}: <b>${esc(s.value)}</b>${s.note ? ` (${esc(s.note)})` : ''}`).join('\n');
  const options = q.options.map((o, i) => `<b>${i + 1}.</b> ${esc(o.label)}\n    <i>будет сделано: ${esc(o.action)}</i>`).join('\n');
  return [
    `<b>${esc(q.title)}</b>`,
    q.subtitle ? esc(q.subtitle) : '',
    `На кону: <b>${esc(money(q.stake))}</b> · кому: ${esc(q.to)}`,
    '',
    esc(cut(q.story, 1800)),
    scenarios ? `\n${scenarios}` : '',
    `\n${options}`,
    `\n${answerLine(q, a)}`,
  ].filter((l) => l !== '').join('\n');
}

function keyboard(q: Question, privateChat: boolean) {
  const rows = q.options.map((o, i) => [Markup.button.callback(cut(`${i + 1}. ${o.label}`, 60), `a|${q.id}|${o.id}`)]);
  rows.push([Markup.button.callback('Иначе, напишу', `o|${q.id}`), Markup.button.callback('Не ко мне', `f|${q.id}`)]);
  const extra = pageUrl.startsWith('https://') && privateChat
    ? [[Markup.button.webApp('Данные', `${pageUrl}/?q=${encodeURIComponent(q.id)}&single=1`)]]
    : [];
  return Markup.inlineKeyboard([...rows, ...extra]);
}

function list() {
  const latest = journal.latest();
  const { questions } = journal.readPacket();
  const open = questions.filter((q) => !latest[q.id]).length;
  const mark = (q: Question): string => (!latest[q.id] ? '•' : latest[q.id]?.forwardTo ? '↪' : '✓');
  return {
    text: `Вопросов: ${questions.length}, без ответа: ${open}. Выберите вопрос.`,
    extra: Markup.inlineKeyboard(questions.map((q) => [Markup.button.callback(cut(`${mark(q)} ${q.title}`, 60), `q|${q.id}`)])),
  };
}

/** Prompts waiting for a typed answer: the bot's message a user replies to → the question and what the text is. */
const pending = new Map<string, { questionId: string; mode: 'other' | 'fwd' }>();

const bot = new Telegraf(token);
bot.use(async (ctx, next) => {
  const username = ctx.from?.username?.toLowerCase();
  if (username && allowedUsers(dir).has(username)) return next();
  console.log(`refused: telegram user ${ctx.from?.id ?? '?'}`);
  if (ctx.callbackQuery) await ctx.answerCbQuery('Нет доступа');
  else if (ctx.chat?.type === 'private') await ctx.reply('Нет доступа. Попросите добавить вас в список отвечающих.');
});

const showList = async (ctx: Context): Promise<void> => {
  const l = list();
  await ctx.reply(l.text, l.extra);
};
bot.start(showList);
bot.command('list', showList);

bot.action(/^q\|(.+)$/, async (ctx) => {
  const q = find(ctx.match[1] ?? '');
  await ctx.answerCbQuery();
  if (!q) return void (await ctx.reply('Такого вопроса в пакете уже нет. /list'));
  await ctx.reply(card(q, journal.latest()[q.id]), { parse_mode: 'HTML', ...keyboard(q, ctx.chat?.type === 'private') });
});

bot.action(/^a\|(.+)\|(.+)$/, async (ctx) => {
  const q = find(ctx.match[1] ?? '');
  const option = q?.options.find((o) => o.id === ctx.match[2]);
  if (!q || !option) return void (await ctx.answerCbQuery('Такого вопроса или варианта в пакете уже нет'));
  const a = journal.append({ questionId: q.id, optionId: option.id, text: '', by: `@${ctx.from.username ?? ''}`, forwardTo: '', via: 'telegram', tgId: ctx.from.id });
  await ctx.answerCbQuery('Записано');
  await ctx.editMessageText(card(q, a), { parse_mode: 'HTML', ...keyboard(q, ctx.chat?.type === 'private') });
});

bot.action(/^([of])\|(.+)$/, async (ctx) => {
  const q = find(ctx.match[2] ?? '');
  await ctx.answerCbQuery();
  if (!q) return void (await ctx.reply('Такого вопроса в пакете уже нет. /list'));
  const mode = ctx.match[1] === 'o' ? 'other' : 'fwd';
  const prompt = mode === 'other'
    ? `Напишите свой ответ на вопрос «${q.title}» ответом на это сообщение.`
    : `Кому передать вопрос «${q.title}»? Напишите имя (и что передать, если нужно) ответом на это сообщение.`;
  const sent = await ctx.reply(prompt, Markup.forceReply().selective());
  pending.set(`${sent.chat.id}:${sent.message_id}`, { questionId: q.id, mode });
});

bot.on(message('text'), async (ctx) => {
  const replied = ctx.message.reply_to_message;
  const wait = replied ? pending.get(`${ctx.chat.id}:${replied.message_id}`) : undefined;
  const q = wait ? find(wait.questionId) : undefined;
  if (!wait || !replied || !q) {
    if (ctx.chat.type === 'private') await ctx.reply('Чтобы ответить, выберите вопрос: /list');
    return;
  }
  const text = ctx.message.text.trim().slice(0, 4000);
  const a = journal.append({
    questionId: q.id, optionId: null, by: `@${ctx.from.username ?? ''}`, via: 'telegram', tgId: ctx.from.id,
    text: wait.mode === 'other' ? text : '', forwardTo: wait.mode === 'fwd' ? text.slice(0, 80) : '',
  });
  pending.delete(`${ctx.chat.id}:${replied.message_id}`);
  await ctx.reply(`Записано.\n\n<b>${esc(q.title)}</b>\n${answerLine(q, a)}`, { parse_mode: 'HTML' });
});

bot.catch((err) => {
  console.error('bot error:', err instanceof Error ? err.message : err);
});
await bot.telegram.setMyCommands([{ command: 'list', description: 'Список вопросов' }]);
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
console.log(`decisions bot: long polling (${journal.packetPath})${pageUrl ? `, page ${pageUrl}` : ''}`);
await bot.launch();
