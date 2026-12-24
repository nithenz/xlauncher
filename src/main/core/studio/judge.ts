import type { LogLine, StudioOutcome } from '@shared/types';

/** What a game's log can say about a try of a mod. The other outcomes are about the game itself, not its log. */
export type Verdict = Extract<StudioOutcome, 'loaded' | 'crashed' | 'ignored'>;

/** What the loader and the game write when they give up. */
const CRASHED = [
  'Incompatible mods found',
  'Incompatible mod set',
  'Could not execute entrypoint stage',
  'net.fabricmc.loader.impl.FormattedException',
  'Mixin apply failed',
  'Mixin transformation of',
  '---- Minecraft Crash Report ----',
  'Minecraft has crashed',
  'Failed to start Minecraft',
  '#@!@# Game crashed',
  'Crash report saved to',
  'Exception in thread "main"',
];

/** What the game writes once its window shows the title screen: the sound is on and the textures are put together. */
const LOADED = [/^Sound engine started/, /^Created: \d+x\d+(x\d+)? \S+-atlas/, /^OpenAL initialized/];

const names = (modId: string) => new RegExp(`(^|[^a-z0-9_])${modId}([^a-z0-9_]|$)`);

/** What the log says so far. Nothing, while it hasn't said either way. */
export function judge(lines: LogLine[], modId: string): Verdict | undefined {
  const named = names(modId);
  let listed = false;
  for (const { text } of lines) {
    if (CRASHED.some((mark) => text.includes(mark))) return 'crashed';
    // The loader lists every mod it found before it starts the game.
    listed ||= named.test(text);
    if (text.split('\n').some((part) => LOADED.some((mark) => mark.test(part.trim())))) return listed ? 'loaded' : 'ignored';
  }
  return undefined;
}

/** The part of a log worth showing for an outcome: what went wrong, or what the game remarked about the mod. */
export function excerpt(lines: LogLine[], outcome: StudioOutcome, modId: string): LogLine[] {
  if (outcome === 'loaded') {
    const named = names(modId);
    return lines.filter((line) => line.level !== 'INFO' && line.level !== 'DEBUG' && named.test(line.text)).slice(0, 40);
  }
  const wrong = lines.filter((line) => line.level === 'ERROR');
  // The first errors say what happened, the last ones how it ended.
  if (wrong.length > 80) return [...wrong.slice(0, 50), ...wrong.slice(-30)];
  return wrong.length ? wrong : lines.slice(-40);
}
