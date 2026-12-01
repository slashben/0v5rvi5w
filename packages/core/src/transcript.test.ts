import { expect, test } from 'vitest';
import { assemble, commandEntry, lastAssistantText, lastModel, parseLine } from './transcript.js';

const L = (obj: unknown) => JSON.stringify(obj);

test('user string prompt, system reminders stripped', () => {
  const p = parseLine(L({type:'user', uuid:'u1', timestamp:'2026-11-30T08:00:00Z', message:{content:'<system-reminder>x</system-reminder>hello'}}));
  expect(p!.items).toEqual([{kind:'user', id:'u1:0', at:Date.parse('2026-11-30T08:00:00Z'), text:'hello'}]);
});
test('assistant text + tool_use; thinking dropped', () => {
  const p = parseLine(L({type:'assistant', uuid:'a1', timestamp:'2026-11-30T08:00:01Z', message:{content:[
    {type:'thinking', thinking:'...'}, {type:'text', text:'On it'}, {type:'tool_use', id:'t1', name:'Bash', input:{command:'ls'}}]}}));
  expect(p!.items.map(i => i.kind)).toEqual(['assistant', 'tool']);
  expect(p!.items[1].tool).toMatchObject({name:'Bash', summary:'ls'});
});
test('assemble attaches results', () => {
  const items = assemble([
    L({type:'assistant', uuid:'a1', timestamp:'2026-11-30T08:00:01Z', message:{content:[{type:'tool_use', id:'t1', name:'Bash', input:{command:'ls'}}]}}),
    L({type:'user', uuid:'u2', timestamp:'2026-11-30T08:00:02Z', message:{content:[{type:'tool_result', tool_use_id:'t1', content:'a.txt'}]}})]);
  expect(items).toHaveLength(1); expect(items[0].tool!.result).toBe('a.txt');
});
test('review focus 2: malformed, non-conversation, meta and sidechain lines are skipped', () => {
  expect(parseLine('{"type":"assist')).toBeNull();
  expect(parseLine(L({type:'api-request'}))).toBeNull();
  expect(parseLine(L({type:'user', isMeta:true, message:{content:'x'}}))).toBeNull();
  expect(parseLine(L({type:'assistant', isSidechain:true, message:{content:[{type:'text', text:'x'}]}}))).toBeNull();
  expect(assemble(['garbage', ''])).toEqual([]);
});
test('lastAssistantText returns first non-empty line', () =>
  expect(lastAssistantText(assemble([L({type:'assistant', uuid:'a', timestamp:'2026-11-30T08:00:01Z', message:{content:[{type:'text', text:'\nDone.\nDetails'}]}})]))!.text).toBe('Done.'));
test('B5: long string values in tool input are truncated to 2000 chars + …, one level deep', () => {
  const long = 'y'.repeat(5000);
  const p = parseLine(L({type:'assistant', uuid:'a1', timestamp:'2026-11-30T08:00:01Z', message:{content:[
    {type:'tool_use', id:'t1', name:'Write', input:{file_path:'/a', content:long, nested:{text:long, n:1}, list:[long]}}]}}));
  const input = p!.items[0].tool!.input as any;
  expect(input.file_path).toBe('/a');
  expect(input.content).toBe('y'.repeat(2000) + '…');
  expect(input.nested).toEqual({text:'y'.repeat(2000) + '…', n:1});
  expect(input.list).toEqual(['y'.repeat(2000) + '…']);
});

test('slash commands, ! lines and their output are shown without the wrapping tags', () => {
  const user = (content: string) => parseLine(JSON.stringify({ type: 'user', uuid: 'u', timestamp: '2026-11-30T08:00:00Z', message: { content } }))!.items;
  expect(user('<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>fable</command-args>'))
    .toMatchObject([{ kind: 'user', text: '/model fable' }]);
  expect(user('<command-message>superpowers:brainstorming</command-message>\n<command-name>/superpowers:brainstorming</command-name>\n<command-args>build\nit</command-args>'))
    .toMatchObject([{ kind: 'user', text: '/superpowers:brainstorming build\nit' }]);
  expect(user('<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>'))
    .toMatchObject([{ kind: 'user', text: '/compact' }]);
  expect(user('<local-command-stdout>\x1b[2mCompacted (ctrl+o to see full summary)\x1b[22m</local-command-stdout>'))
    .toMatchObject([{ kind: 'output', text: 'Compacted (ctrl+o to see full summary)' }]);
  expect(user('<bash-input> ls -la</bash-input>')).toMatchObject([{ kind: 'user', text: '! ls -la' }]);
  expect(user('<bash-stdout>a\nb</bash-stdout><bash-stderr>oops\n</bash-stderr>')).toMatchObject([{ kind: 'output', text: 'a\nb\noops' }]);
  expect(user('<local-command-stdout></local-command-stdout>')).toEqual([]);
  expect(user('<local-command-stdout>' + 'x'.repeat(5000) + '</local-command-stdout>')[0].text).toHaveLength(2000);
});

test('tag-like text inside an ordinary message is left as typed', () => {
  const pasted = 'look:\n<command-name>/model</command-name>\n<local-command-stdout>x</local-command-stdout>';
  expect(commandEntry(pasted)).toBeUndefined();
  expect(commandEntry('<command-name>/model</command-name> and then some words')).toBeUndefined();
  expect(commandEntry('<command-args>only args</command-args>')).toBeUndefined();
  expect(commandEntry('<b>hello</b>')).toBeUndefined();
  expect(parseLine(JSON.stringify({ type: 'user', uuid: 'u', timestamp: '2026-11-30T08:00:00Z', message: { content: pasted } }))!.items)
    .toMatchObject([{ kind: 'user', text: pasted }]);
});

test('the wrapper around pasted text is dropped, its content kept', () => {
  const items = parseLine(JSON.stringify({ type: 'user', uuid: 'u', timestamp: '2026-11-30T08:00:00Z',
    message: { content: '\n\n<pasted_content id="d1c5">\nlooks good <b>x</b>\n</pasted_content id="d1c5">' } }))!.items;
  expect(items).toMatchObject([{ kind: 'user', text: 'looks good <b>x</b>' }]);
});

const asst = (uuid: string, model: unknown, text = 'hi') =>
  L({type:'assistant', uuid, timestamp:'2026-11-30T08:00:01Z', message:{model, content:[{type:'text', text}]}});
test('assistant items carry the model of their entry', () => {
  expect(parseLine(asst('a1', 'claude-opus-5-5'))!.items[0].model).toBe('claude-opus-5-5');
});
test('synthetic and non-string models are dropped', () => {
  expect(parseLine(asst('a1', '<synthetic>'))!.items[0].model).toBeUndefined();
  expect(parseLine(asst('a2', 7))!.items[0].model).toBeUndefined();
  expect(parseLine(asst('a3', ''))!.items[0].model).toBeUndefined();
});
test('lastModel is the newest real model; an API error entry does not hide it', () => {
  const items = assemble([asst('a1', 'claude-sonnet-5-5'), asst('a2', 'claude-opus-5-5'),
    L({type:'user', uuid:'u1', timestamp:'2026-11-30T08:00:02Z', message:{content:'next'}}), asst('a3', '<synthetic>')]);
  expect(lastModel(items)).toEqual({ model: 'claude-opus-5-5', at: Date.parse('2026-11-30T08:00:01Z') });
  expect(lastModel([])).toBeUndefined();
});

test('compaction: the summary is hidden and the boundary becomes a marker', () => {
  const boundary = (trigger: string) => L({type:'system', subtype:'compact_boundary', content:'Conversation compacted', isMeta:false,
    uuid:'b1', timestamp:'2026-12-01T10:00:00Z', compactMetadata:{trigger, preTokens:1000, postTokens:100}});
  const summary = L({type:'user', uuid:'s1', timestamp:'2026-12-01T10:00:01Z', isCompactSummary:true, isVisibleInTranscriptOnly:true,
    message:{role:'user', content:'This session is being continued from a previous conversation that ran out of context.'}});
  expect(parseLine(summary)).toBeNull();
  expect(parseLine(L({type:'user', isVisibleInTranscriptOnly:true, message:{content:'x'}}))).toBeNull();
  expect(parseLine(boundary('manual'))!.items).toEqual([{kind:'marker', id:'b1', at:Date.parse('2026-12-01T10:00:00Z'), text:'Conversation compacted'}]);
  expect(parseLine(boundary('auto'))!.items).toMatchObject([{kind:'marker', text:'Conversation compacted automatically'}]);
  expect(parseLine(L({type:'system', subtype:'compact_boundary', isSidechain:true, uuid:'b2', timestamp:'2026-12-01T10:00:00Z'}))).toBeNull();
  expect(parseLine(L({type:'system', subtype:'other', uuid:'b3', timestamp:'2026-12-01T10:00:00Z'}))).toBeNull();
  const items = assemble([boundary('auto'), summary,
    L({type:'user', uuid:'u1', timestamp:'2026-12-01T10:00:02Z', message:{content:'next'}})]);
  expect(items.map(i => [i.kind, i.text])).toEqual([['marker', 'Conversation compacted automatically'], ['user', 'next']]);
});

test('task notifications become events, not user messages', () => {
  const note = (status: string, summary: string, extra = '') => `<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n` +
    `<output-file>/tmp/t/b1.output</output-file>\n<status>${status}</status>\n<summary>${summary}</summary>${extra}\n</task-notification>`;
  const entry = (content: string, extra: object = {origin:{kind:'task-notification', producer:'session-task'}, promptSource:'system'}) =>
    L({type:'user', uuid:'n1', timestamp:'2026-12-01T10:00:00Z', ...extra, message:{role:'user', content}});
  expect(parseLine(entry(note('completed', 'Background command "Build it" completed (exit code 0)')))!.items).toEqual([{
    kind:'event', id:'n1:0', at:Date.parse('2026-12-01T10:00:00Z'), text:'Background command "Build it" completed (exit code 0)',
    event:{status:'completed', detail:'Task: b1\nTool use: toolu_1\nOutput: /tmp/t/b1.output'}}]);
  const failed = parseLine(entry(note('failed', 'Agent "Review" failed', '\n<result>boom</result>')))!.items[0];
  expect(failed).toMatchObject({kind:'event', text:'Agent "Review" failed', event:{status:'failed'}});
  expect(failed.event!.detail).toContain('Result: boom');
  // Older transcripts without origin: recognized by the tag.
  expect(parseLine(entry(note('killed', 'Monitor stopped'), {}))!.items).toMatchObject([{kind:'event', text:'Monitor stopped', event:{status:'killed'}}]);
  // Two notifications in one entry.
  expect(parseLine(entry(note('completed', 'A') + '\n' + note('completed', 'B')))!.items.map(i => [i.kind, i.text])).toEqual([['event', 'A'], ['event', 'B']]);
  // Unparsable notification body still never shows as the user's message.
  expect(parseLine(entry('something else'))!.items).toMatchObject([{kind:'event', text:'Background task finished'}]);
  // Any other harness-written prompt is an event too; a typed prompt mentioning the tag is still the user's.
  expect(parseLine(entry('Line one\nmore', {origin:{kind:'future'}, promptSource:'system'}))!.items).toMatchObject([{kind:'event', text:'Line one', event:{detail:'Line one\nmore'}}]);
  expect(parseLine(entry('what is <task-notification>?', {origin:{kind:'human'}, promptSource:'typed'}))!.items).toMatchObject([{kind:'user'}]);
});
