import { expect, it } from 'vitest';
import { compareVersions, releaseEra } from '../src/shared/versions';

it('orders versions by number', () => {
  expect(['1.9', '26.1', '1.13', '1.8.9', '1.21.11', '1.21.2'].sort(compareVersions)).toEqual(['1.8.9', '1.9', '1.13', '1.21.2', '1.21.11', '26.1']);
});

it('divides the releases', () => {
  const eras = Object.groupBy(['26.4.1', '26.1', '1.21.11', '1.13', '1.12.2', '1.9', '1.8.9', '1.7.10', '1.7', '1.6.4', '1.0'], (id) => releaseEra(id) ?? 'newest');
  expect(eras).toEqual({
    newest: ['26.4.1', '26.1'],
    Modern: ['1.21.11', '1.13'],
    Legacy: ['1.12.2', '1.9'],
    Classic: ['1.8.9', '1.7.10', '1.7'],
    Vintage: ['1.6.4', '1.0'],
  });
});
