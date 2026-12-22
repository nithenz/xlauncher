import os from 'node:os';
import { compareVersions } from '@shared/versions';

export { compareVersions };

export type Os = 'osx' | 'windows' | 'linux';
export type Arch = 'x64' | 'arm64' | 'x86';
export interface Target {
  os: Os;
  arch: Arch;
  version: string;
}

export interface Rule {
  action: 'allow' | 'disallow';
  os?: { name?: string; arch?: string; version?: string; versionRange?: { min?: string; max?: string } };
  features?: Record<string, boolean>;
}

export const host: Target = {
  os: process.platform === 'darwin' ? 'osx' : process.platform === 'win32' ? 'windows' : 'linux',
  arch: process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? 'x86' : 'x64',
  version: os.release(),
};

const ARCH_NAMES: Record<Arch, string[]> = {
  x64: ['x64', 'x86_64', 'amd64'],
  arm64: ['arm64', 'aarch64'],
  x86: ['x86', 'i386'],
};

function matches(rule: Rule, target: Target, features: Record<string, boolean>): boolean {
  const { os: want } = rule;
  if (want?.name && want.name !== target.os) return false;
  if (want?.arch && !ARCH_NAMES[target.arch].includes(want.arch)) return false;
  if (want?.version && !new RegExp(want.version).test(target.version)) return false;
  if (want?.versionRange?.min && compareVersions(target.version, want.versionRange.min) < 0) return false;
  if (want?.versionRange?.max && compareVersions(target.version, want.versionRange.max) >= 0) return false;
  return Object.entries(rule.features ?? {}).every(([name, on]) => !!features[name] === on);
}

/** Mojang's rule lists: the last rule that matches decides, and no match means no. */
export function allowed(rules: Rule[] | undefined, target: Target, features: Record<string, boolean> = {}): boolean {
  if (!rules?.length) return true;
  let result = false;
  for (const rule of rules) if (matches(rule, target, features)) result = rule.action === 'allow';
  return result;
}
