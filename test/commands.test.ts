import { beforeEach, expect, it, vi } from 'vitest';
import type { Command, Settings } from '../src/shared/types';

let send: (name: 'command', payload: Command) => void = () => {};
vi.stubGlobal('window', { xl: { on: (listener: typeof send) => void (send = listener), snapshot: async () => ({ settings: { onboarded: true } as Settings, sessions: [], serverSessions: [], jobs: [] }) } });
vi.stubGlobal('document', { activeElement: null });
vi.stubGlobal('HTMLElement', class {});
const { go, start, useStore } = await import('../src/renderer/src/store');

beforeEach(() => start());
const pageAfter = (command: Command) => {
  send('command', command);
  return useStore.getState().route.page;
};

it('makes a new server from the Servers tab and a new instance from anywhere else', () => {
  for (const route of [{ page: 'library' }, { page: 'discover' }, { page: 'settings' }, { page: 'instance', id: 'a', tab: 'Mods' }] as const) {
    go(route);
    expect(pageAfter('new'), route.page).toBe('new');
    // Pressed again on the form, it stays there.
    expect(pageAfter('new')).toBe('new');
  }
  go({ page: 'servers' });
  expect(pageAfter('new')).toBe('new-server');
  expect(pageAfter('new')).toBe('new-server');
});

it('makes what the menu item says, whichever tab is open', () => {
  go({ page: 'servers' });
  expect(pageAfter('new-instance')).toBe('new');
  go({ page: 'library' });
  expect(pageAfter('new-server')).toBe('new-server');
});
