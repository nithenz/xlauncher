import type { Api, Events } from '@shared/types';

type EventListener = <K extends keyof Events>(name: K, payload: Events[K]) => void;

declare global {
  interface Window {
    xl: Api & { on(listener: EventListener): () => void; pathFor(file: File): string };
  }
}

export const xl = window.xl;
export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
