import { expect, test } from 'vitest';
import { assemble, lastAssistantText, parseLine } from './transcript.js';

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
