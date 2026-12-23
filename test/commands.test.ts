import { beforeEach, expect, it, vi } from 'vitest';
import type { Command, Server, Settings } from '../src/shared/types';

let send: (name: 'command', payload: Command) => void = () => {};
const markServerOpened = vi.fn(async (_id: string) => {});
vi.stubGlobal('window', { xl: { markServerOpened, on: (listener: typeof send) => void (send = listener), snapshot: async () => ({ settings: { onboarded: true } as Settings, sessions: [], serverSessions: [], jobs: [] }) } });
vi.stubGlobal('document', { activeElement: null });
vi.stubGlobal('HTMLElement', class {});
const { go, showServer, start, useStore } = await import('../src/renderer/src/store');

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

it('remembers when a server was opened, but not each time another of its tabs is', () => {
  useStore.setState({ servers: [{ id: 'a' }, { id: 'b' }] as Server[] });
  go({ page: 'servers' });
  showServer('a');
  showServer('a', 'Options');
  showServer('b');
  showServer('a', 'Console');
  expect(markServerOpened.mock.calls.flat()).toEqual(['a', 'b', 'a']);
  expect(useStore.getState().servers.every((x) => x.lastOpened)).toBe(true);
  expect(useStore.getState().route).toEqual({ page: 'servers', id: 'a', tab: 'Console' });
});
