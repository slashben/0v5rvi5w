import { describe, expect, it } from 'vitest';
import { commandOf, isCommandName, suggest, typingCommand } from './slash';

const list = ['copy', 'color', 'config', 'compact', 'context', 'autocompact', 'plugin:co-skill', 'co'].map(name => ({ name, description: '', argumentHint: '', builtin: true }));

describe('slash', () => {
  it('typingCommand is the partial name only while nothing follows it', () => {
    expect(typingCommand('/')).toBe('');
    expect(typingCommand('/comp')).toBe('comp');
    expect(typingCommand('/plugin:skill')).toBe('plugin:skill');
    expect(typingCommand('/compact ')).toBeUndefined();
    expect(typingCommand('/a/b')).toBeUndefined();
    expect(typingCommand('hello /x')).toBeUndefined();
    expect(typingCommand('/x\ny')).toBeUndefined();
  });
  it('commandOf is the leading command of a message, not a path', () => {
    expect(commandOf('/compact')).toBe('compact');
    expect(commandOf('/compact keep the file list')).toBe('compact');
    expect(commandOf('/compact\nmore')).toBe('compact');
    expect(commandOf('/home/ben/x is broken')).toBeUndefined();
    expect(commandOf('/ compact')).toBeUndefined();
    expect(commandOf('run /compact')).toBeUndefined();
  });
  it('suggest ranks exact, then prefix, then substring, and caps the list', () => {
    expect(suggest(list, 'co').map(c => c.name)).toEqual(['co', 'copy', 'color', 'config', 'compact', 'context', 'autocompact', 'plugin:co-skill']);
    expect(suggest(list, 'COMPACT').map(c => c.name)).toEqual(['compact', 'autocompact']);
    expect(suggest(list, 'co', 3).map(c => c.name)).toEqual(['co', 'copy', 'color']);
    expect(suggest(list, 'zzz')).toEqual([]);
    expect(suggest(list, '')).toHaveLength(8);
  });
  it('isCommandName knows the listed commands and the interactive ones the list leaves out', () => {
    const known = isCommandName(list);
    expect(known('compact')).toBe(true);
    expect(known('plugin:co-skill')).toBe(true);
    for (const n of ['remote-control', 'plugin', 'help', 'resume', 'exit']) expect(known(n), n).toBe(true);
    expect(known('etc')).toBe(false);
    expect(isCommandName([])('remote-control')).toBe(true);
  });
});
