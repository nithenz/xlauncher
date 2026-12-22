import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { API_METHODS, type Events } from '@shared/types';

const call = async (method: string, args: unknown[]) => {
  const reply = (await ipcRenderer.invoke('xl:call', method, args)) as { value?: unknown; error?: string };
  if (reply.error !== undefined) throw new Error(reply.error);
  return reply.value;
};

contextBridge.exposeInMainWorld('xl', {
  ...Object.fromEntries(API_METHODS.map((method) => [method, (...args: unknown[]) => call(method, args)])),
  on(listener: (name: keyof Events, payload: unknown) => void) {
    const handler = (_event: unknown, name: keyof Events, payload: unknown) => listener(name, payload);
    ipcRenderer.on('xl:event', handler);
    return () => void ipcRenderer.off('xl:event', handler);
  },
  pathFor: (file: File) => webUtils.getPathForFile(file),
});
