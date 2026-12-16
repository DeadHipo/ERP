/**
 * The text of one card of the decision form as Telegram HTML: a decision (question, what happened, what is known,
 * the options with what each one gives and starts) or a task that a decision started (the decision, what to check,
 * the result that closes it). Pure: the bot gives the question and the answers.
 */
import { nameOf, nameTo, startedBy, type Answer, type Question } from './journal.js';

const NBSP = ' ';
/** Escaped for Telegram HTML; an amount («$1 421», «−$1 775») never breaks across lines. */
const esc = (s: string): string =>
  s
    .replace(/(\d) (?=\d{3}(?!\d))/g, `$1${NBSP}`)
    .replace(/([−–+])(?=\$\d)/g, '$1⁠')
    .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c);
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const grouped = (n: number, digits: number): string =>
  n.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace(/\s/g, NBSP);
/** Whole dollars: a card is read in a minute, the cents are in «Данные». */
const dollars = (v: string): string => (Number.isFinite(Number(v)) ? `$${grouped(Math.round(Number(v)), 0)}` : `$${v}`);
const signed = (v: string): string => (Number.isFinite(Number(v)) ? `${Number(v) < 0 ? '−' : '+'}${grouped(Math.abs(Number(v)), 2)}` : v);
const day = (iso: string): string => new Date(iso).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
const lines = (s: string): string[] => s.split('\n').map((l) => l.replace(/^[-•]\s*/, '').trim()).filter(Boolean);

function known(q: Question): string {
  return q.known ? `\n<blockquote><b>Уже известно</b>\n${lines(q.known).map((l) => `• ${esc(l)}`).join('\n')}</blockquote>` : '';
}

function parts(q: Question): string {
  if (!q.parts?.length) return '';
  // Plain lines, not a monospace table: a phone wraps a wide table into noise.
  const rows = q.parts.map((p) => `• ${esc(p.reason)}: <b>${signed(p.amount)}</b>${p.whose ? ` — ${esc(p.whose)}` : ''}`);
  return `\n<b>Из чего разница</b> (ERP − Main)\n${rows.join('\n')}`;
}

function options(q: Question): string {
  return q.options
    .map((o, i) => [`<b>${i + 1}. ${esc(o.label)}</b>`, esc(o.action), o.next ? `<i>Дальше: ${esc(o.next)}</i>` : ''].filter(Boolean).join('\n'))
    .join('\n\n');
}

/**
 * `answered` is the ready block of the answers given so far; `who` turns a Telegram username into the name on the
 * cards («решение Кирилла»), where the addressees know it.
 */
export function cardHtml(q: Question, all: Answer[], answered: string, who: (by: string) => string): string {
  if (q.kind === 'task') {
    const start = startedBy(q, all);
    return [
      `<b>Задача. ${esc(q.title)}</b>`,
      `${esc(nameTo(q.to))}${start ? ` · от решения ${esc(nameOf(who(start.by)))} ${day(start.at)}` : ''}`,
      `\n<b>Решение.</b> ${esc(cut(q.story, 1200))}`,
      q.steps?.length ? `\n<b>Что проверить</b>\n${q.steps.map((s, i) => `${i + 1}. ${esc(s)}`).join('\n')}` : '',
      q.done ? `\n<b>Готово, когда:</b> ${esc(q.done)}` : '',
      known(q),
      `\n${options(q)}`,
      `\n${answered}`,
    ].filter((l) => l !== '').join('\n');
  }
  const stake = Number(q.stake) > 0 ? `на кону ${q.estimate ? '≈ ' : ''}${dollars(q.stake)}${q.estimate ? ' (оценка)' : ''} · ` : '';
  return [
    `<b>${esc(q.title)}</b>`,
    `${stake}${esc(nameTo(q.to))}`,
    `\n<b>Что случилось.</b> ${esc(cut(q.story, 1800))}`,
    known(q),
    parts(q),
    `\n${options(q)}`,
    q.aside ? `\n<i>${/^(не к решению|уже закрыто)/i.test(q.aside) ? '' : 'Не к решению: '}${esc(q.aside)}</i>` : '',
    `\n${answered}`,
  ].filter((l) => l !== '').join('\n');
}
