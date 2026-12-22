import { describe, expect, it } from 'vitest';
import { filterChoices, starredPart, type Choice } from '../src/renderer/src/filter';

const version = (group: string) => (id: string): Choice => ({ value: id, label: id, group });
const versions = [
  ...['1.21.11', '1.21.1', '1.21', '1.20.1', '1.2.1', '1.1'].map(version('Releases')),
  ...['1.21.11-rc1', '25w31a', '1.21-pre1'].map(version('Snapshots')),
  ...['b1.7.3', 'b1.2', 'a1.2.1'].map(version('Beta and alpha')),
];
const found = (typed: string, choices = versions) => filterChoices(choices, typed).map((c) => c.value);

describe('filtering choices', () => {
  it('keeps everything without a search', () => {
    expect(filterChoices(versions, '  ')).toBe(versions);
  });

  it('puts an exact match first and keeps the order of the rest', () => {
    expect(found('1.21')).toEqual(['1.21', '1.21.11', '1.21.1', '1.21.11-rc1', '1.21-pre1']);
  });

  it('puts what starts with the search before what only has it, inside each group', () => {
    expect(found('1.2.1')).toEqual(['1.2.1', 'a1.2.1']);
    expect(found('1.1')).toEqual(['1.1']);
    expect(found('21.1')).toEqual(['1.21.11', '1.21.1', '1.21.11-rc1']);
  });

  it('finds a group by the start of its name', () => {
    expect(found('snap')).toEqual(['1.21.11-rc1', '25w31a', '1.21-pre1']);
    expect(found('Beta 1.7')).toEqual(['b1.7.3']);
    expect(found('be')).toEqual([]);
  });

  it('searches the keywords, not the note, and wants every word', () => {
    const worlds: Choice[] = [
      { value: 'a', label: 'Petal Creek', note: 'Yesterday', keywords: '1.21.1 Fabric' },
      { value: 'b', label: 'Red Canyon', keywords: '1.20.1 Forge' },
      { value: 'c', label: 'Fabric Town', keywords: '1.12.2 Forge' },
    ];
    expect(found('fabric', worlds)).toEqual(['c', 'a']);
    expect(found('creek 1.21', worlds)).toEqual(['a']);
    expect(found('creek forge', worlds)).toEqual([]);
    expect(found('yesterday', worlds)).toEqual([]);
  });
});

describe('starred choices', () => {
  it('are a part of their own, in the order of the list and not of starring', () => {
    const starred = starredPart(versions, ['b1.7.3', '1.20.1', '1.21.11', 'gone']);
    expect(starred.map((c) => [c.value, c.group, c.part])).toEqual([
      ['1.21.11', 'Releases', 'Starred'], ['1.20.1', 'Releases', 'Starred'], ['b1.7.3', 'Beta and alpha', 'Starred'],
    ]);
    expect(starredPart(versions, [])).toEqual([]);
  });
});
