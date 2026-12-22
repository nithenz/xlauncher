import { expect, it } from 'vitest';
import { occurrences } from '../src/renderer/src/format';

it('finds text in a log line as it is typed, in any case', () => {
  expect(occurrences('Loading mods, 12 mods loaded', 'MODS')).toEqual([[8, 12], [17, 21]]);
  expect(occurrences('at a.b.C$1.run(C.java:12) [x-1.2.jar/:?]', 'C$1.run(')).toEqual([[7, 15]]);
  expect(occurrences('at a.b.C$1.run(C.java:12) [x-1.2.jar/:?]', '-1.2.jar/:?]')).toEqual([[28, 40]]);
  expect(occurrences('C:\\Games {a|b} ^*+', '\\games {A|B} ^*+')).toEqual([[2, 18]]);
  expect(occurrences('a.b', 'a-b')).toEqual([]);
  // A letter that gets longer in lower case doesn't move what comes after it.
  expect(occurrences('İİ joined', 'joined')).toEqual([[3, 9]]);
});
