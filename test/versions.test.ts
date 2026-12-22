import { expect, it } from 'vitest';
import { compareVersions, newestVersion, releaseEra } from '../src/shared/versions';

it('orders versions by number', () => {
  expect(['1.9', '26.1', '1.13', '1.8.9', '1.21.11', '1.21.2'].sort(compareVersions)).toEqual(['1.8.9', '1.9', '1.13', '1.21.2', '1.21.11', '26.1']);
});

it('divides the releases', () => {
  const eras = Object.groupBy(['26.4.1', '26.1', '1.21.11', '1.13', '1.12.2', '1.9', '1.8.9', '1.7.10', '1.7', '1.6.4', '1.0'], releaseEra);
  expect(eras).toEqual({
    New: ['26.4.1', '26.1'],
    Modern: ['1.21.11', '1.13'],
    Legacy: ['1.12.2', '1.9'],
    Classic: ['1.8.9', '1.7.10', '1.7'],
    Vintage: ['1.6.4', '1.0'],
  });
});

it('puts the newest version first, whatever kind it is', () => {
  const newest = [
    '26.3', '26.3-rc-1', '26.3-pre-2', '26.3-pre-1', '26.3-snapshot-10', '26.3-snapshot-9', '26.1', '1.21.11', '1.21.2', '1.21', '1.14 Pre-Release 1', '1.9',
    '24w14a', '24w13a', '18w50a', 'b1.8.1', 'b1.7.3', 'a1.2.6', 'a1.0.4', 'rd-132211',
  ];
  expect([...newest].sort().sort(newestVersion)).toEqual(newest);
  expect(newestVersion('1.21.1', '1.21.1')).toBe(0);
});
