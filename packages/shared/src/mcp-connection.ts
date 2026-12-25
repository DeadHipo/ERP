// How Claude connects to the ERP over MCP (D-177, D-179, D-180): the instructions of the server, the local script
// (`scripts/mcp-erp.ts`) and the remote endpoint of the page P31. Plain strings, no dependency.

const PACKAGE = '@ivotoby/openapi-mcp-server@1.17.0';

/** What Claude is told about the ERP when it connects. One line: it also goes through a shell. */
export const MCP_INSTRUCTIONS = [
  'The royalty ERP of a music label, read only. Every dollar received is split: A = B + C + ours. A: received from Believe (master) and B17 statements (publishing). B: confirmed money of owners. C: money that waits, always with a reason (a document, a mapping, a contract is missing). ours: the share of the label. Answers are recalculated from the report lines, nothing is stored.',
  'Every financial record (operation, payout, hold) names a pseudonym (artist), which is the unit of money; an owner is the legal side behind it (contract, payee) and a pseudonym belongs to one owner; splits and money are per ISRC. A label has books (get-labels lists them): a book is all the finances of the label under one name, every money record names its book, nothing nets between books, and the reads of money take book=<id> (without it under a label of several books a balance answers per book in byLabel). In a balance, total.payable is what can be paid today and payout.allowed with payout.reason say whether the button works; period is for reading, not for paying. Advances are recouped from income of the same pseudonym in the same book.',
  'Money is an exact decimal string in USD; fields ending in Cents are integer cents. Never round or add money by eye: quote the fields. Months are YYYY-MM. Long lists give 50 rows with total: use limit, offset, and filters. Find ids with get-search first, then ask about one owner or one ISRC: the calculation of a list takes about 10 seconds.',
].join(' ');

/** The command line of the server: only the reads, without the login and the administration. */
export function mcpServerArgs(origin: string): string[] {
  const api = `${origin.replace(/\/+$/, '')}/api/v1`;
  return [
    '-y',
    PACKAGE,
    '--api-base-url',
    api,
    '--openapi-spec',
    `${api}/openapi.json`,
    '--name',
    'erp',
    '--operation',
    'get',
    '--exclude-tag',
    'auth',
    '--exclude-tag',
    'orgs',
    '--exclude-tag',
    'users',
    '--disable-abbreviation',
    'true',
    '--verbose',
    'false',
  ];
}

/** The environment of the server: the token never goes into its arguments. */
export const mcpServerEnv = (token: string): Record<string, string> => ({
  API_HEADERS: `Authorization:Bearer ${token}`,
  SERVER_INSTRUCTIONS: MCP_INSTRUCTIONS,
});

/** The address of the remote endpoint (D-180). */
export const mcpUrl = (origin: string): string => `${origin.replace(/\/+$/, '')}/api/mcp`;

/** The header every client sends. */
export const mcpHeader = (token: string): string => `Authorization: Bearer ${token}`;

/** The command that adds the remote server to Claude Code for the user. */
export const claudeCodeCommand = (origin: string, token: string): string =>
  `claude mcp add --transport http --scope user erp ${mcpUrl(origin)} --header "${mcpHeader(token)}"`;
