import { describe, expect, it } from 'vitest';
import { allowed, compareVersions, type Target } from '../src/main/core/platform';

const mac: Target = { os: 'osx', arch: 'arm64', version: '25.1.0' };
const windows: Target = { os: 'windows', arch: 'x64', version: '10.0.22631' };

describe('rules', () => {
  it('allows everything without rules and nothing when none match', () => {
    expect(allowed(undefined, mac)).toBe(true);
    expect(allowed([{ action: 'allow', os: { name: 'linux' } }], mac)).toBe(false);
  });
  it('lets the last matching rule decide', () => {
    const rules = [{ action: 'allow' as const }, { action: 'disallow' as const, os: { name: 'osx' } }];
    expect(allowed(rules, mac)).toBe(false);
    expect(allowed(rules, windows)).toBe(true);
  });
  it('checks features, architecture and version ranges', () => {
    const demo = [{ action: 'allow' as const, features: { is_demo_user: true } }];
    expect(allowed(demo, mac)).toBe(false);
    expect(allowed(demo, mac, { is_demo_user: true })).toBe(true);
    expect(allowed([{ action: 'allow', os: { arch: 'x86' } }], windows)).toBe(false);
    const recent = [{ action: 'allow' as const, os: { name: 'windows', versionRange: { min: '10.0.17134' } } }];
    expect(allowed(recent, windows)).toBe(true);
    expect(allowed(recent, { ...windows, version: '10.0.10240' })).toBe(false);
  });
});

it('orders versions by number, not by letter', () => {
  expect(['21.1.9', '21.1.100', '21.1.23'].sort(compareVersions)).toEqual(['21.1.9', '21.1.23', '21.1.100']);
});
