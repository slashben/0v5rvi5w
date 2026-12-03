// Data for the scripted demo board: registry entries, transcript lines, hook payloads and the scenario.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

/** A session registry file as Claude Code writes it, reduced to what the service reads. */
export function registryEntry({ pid, procStart, sessionId, cwd, name, status = 'idle' }) {
  return { pid, procStart, sessionId, cwd, name, kind: 'interactive', status, statusUpdatedAt: Date.now() };
}

export function transcriptPath(configDir, cwd, sessionId) {
  return join(configDir, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
}

const line = (type, at, message) =>
  JSON.stringify({ type, uuid: randomUUID(), timestamp: new Date(at).toISOString(), message });

export const userLine = (text, at) => line('user', at, { role: 'user', content: text });

export function assistantLine({ text, tools = [], model }, at) {
  const content = [
    ...(text ? [{ type: 'text', text }] : []),
    ...tools.map(t => ({ type: 'tool_use', id: t.id, name: t.name, input: t.input })),
  ];
  return line('assistant', at, { role: 'assistant', model, content });
}

export const toolResultLine = (toolUseId, content, at) =>
  line('user', at, { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] });

export function hookPayload(event, { sessionId, cwd, transcriptPath: path }, extra = {}) {
  return { session_id: sessionId, hook_event_name: event, cwd, transcript_path: path, ...extra };
}

/** `folder` is relative to the demo home; `start` is the state the board shows before anything is clicked. */
export const SESSIONS = [
  { key: 'checkout', name: 'checkout-discounts', folder: 'demo/webshop', model: 'claude-sonnet-5-5', start: 'idle' },
  { key: 'search', name: 'search-filters', folder: 'demo/webshop', model: 'claude-opus-5-5', start: 'working' },
  { key: 'invoices', name: 'invoice-export', folder: 'demo/billing-api', model: 'claude-sonnet-5-5', start: 'blocked' },
  { key: 'docs', name: 'install-guide', folder: 'demo/docs-site', model: 'claude-haiku-5-5', start: 'finished' },
  { key: 'mobile', name: 'offline-sync', folder: 'demo/mobile-app', model: 'claude-opus-5-5', start: 'working' },
];

// A step is one of:
//   { wait: ms }
//   { onPrompt: true }                    wait for a line typed into the terminal
//   { prompt: text }                      a turn starts: transcript line and UserPromptSubmit (text omitted: the typed line)
//   { say: text }                         assistant text
//   { tool: [name, input, result] }       a tool call that runs unasked
//   { tool: [...], ask: true }            a tool call that first waits for a permission answer
//   { stop: text }                        final text and the end of the turn
const turn = (prompt, ...steps) => [{ prompt }, ...steps];

export const STEPS = {
  checkout: [
    ...turn('Where is the cart total calculated?',
      { tool: ['Grep', { pattern: 'cartTotal', path: 'src' }, 'src/cart/total.ts'] },
      { stop: 'The total is calculated in `src/cart/total.ts`, in `cartTotal()`.' }),
    { onPrompt: true },
    { prompt: undefined },
    { wait: 900 },
    { say: 'I will add the field to the cart model and apply it in the total.' },
    { wait: 700 },
    { tool: ['Read', { file_path: 'src/cart/total.ts' }, 'export function cartTotal(cart) { … }'] },
    { wait: 1100 },
    { tool: ['Edit', { file_path: 'src/cart/total.ts', old_string: 'return sum;', new_string: 'return sum - discount(cart);' }, 'updated'] },
    { wait: 1100 },
    { tool: ['Bash', { command: 'npm test -- cart', description: 'Run the cart tests' }, '14 passed'], ask: true },
    { wait: 1800 },
    { stop: 'Done. The cart has a `discount` field and the total applies it. The cart tests pass.' },
  ],
  search: [
    ...turn('Add a price range filter to the search page',
      { tool: ['Read', { file_path: 'src/search/filters.tsx' }, '…'] },
      { tool: ['Edit', { file_path: 'src/search/filters.tsx', old_string: '<Filters>', new_string: '<Filters range>' }, 'updated'] },
      { wait: 9000 },
      { tool: ['Bash', { command: 'npm run lint' }, 'no problems'] },
      { wait: 2500 },
      { stop: 'The search page has a price range filter. Lint is clean.' }),
  ],
  invoices: [
    ...turn('Export last month\'s invoices as CSV',
      { tool: ['Read', { file_path: 'app/invoices/export.py' }, '…'] },
      { tool: ['Bash', { command: 'python manage.py export_invoices --month 2026-11', description: 'Export the invoices of November' }, 'wrote invoices-2026-11.csv'], ask: true },
      { stop: 'Exported to `invoices-2026-11.csv`.' }),
  ],
  docs: [
    ...turn('Shorten the install guide',
      { tool: ['Edit', { file_path: 'guide/install.md', old_string: '## Before you start', new_string: '## Requirements' }, 'updated'] },
      { stop: 'The install guide is one page now, with the requirements first.' }),
  ],
  mobile: [
    ...turn('Make the notes screen work offline',
      { tool: ['Read', { file_path: 'app/notes/store.ts' }, '…'] },
      { say: 'The store needs a local queue for changes made offline.' },
      { tool: ['Write', { file_path: 'app/notes/queue.ts', content: 'export class Queue { … }' }, 'created'] },
      { wait: 600000 }),
  ],
};
