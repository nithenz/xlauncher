import { Fragment, type ReactNode } from 'react';
import type { WorldMod, WorldOf, WorldSpot, WorldVisitor } from '@shared/types';
import { LOADER_NAMES } from '@shared/types';
import { xl } from '../api';
import { bytes, played } from '../format';
import { attempt, toast } from '../store';
import { PathLine, useLoad } from '../ui';

const PLACES: Record<string, string> = { 'minecraft:overworld': 'the Overworld', 'minecraft:the_nether': 'the Nether', 'minecraft:the_end': 'the End' };
const spotLabel = (s: WorldSpot) => `${s.x}, ${s.y}, ${s.z} in ${PLACES[s.dimension] ?? s.dimension}`;
const brandLabel = (brand: string) => (LOADER_NAMES as Record<string, string | undefined>)[brand] ?? brand;

const LOOKUPS = 50;

/** Who has been in a world. Finding a name can take a moment, and until then the UUID is there. */
function Visitors({ of, players }: { of: WorldOf; players: WorldVisitor[] }) {
  const unknown = players.filter((p) => !p.name).map((p) => p.id).slice(0, LOOKUPS);
  const [names] = useLoad<Record<string, string>>(async () => (unknown.length ? xl.playerNames(of, unknown) : {}), [JSON.stringify(of), unknown.join()]);
  return (
    <div className="many">
      {players.length > 5 && `${players.length} in total: `}
      {players.map((p, i) => {
        const time = played(p.played ?? 0);
        return <Fragment key={p.id}>{i > 0 && ', '}<span title={p.id}>{p.name ?? names?.[p.id] ?? p.id}{time && ` (${time})`}</span></Fragment>;
      })}
    </div>
  );
}

/** Copied the way it is shown, with a line for each mod. */
function WorldMods({ mods }: { mods: WorldMod[] }) {
  const text = mods.map((m) => [m.id, m.version].filter(Boolean).join(' ')).join('\n');
  return (
    <>
      <div className="between">
        <span>{mods.length} {mods.some((m) => m.version) ? 'in the last session' : 'known by what they added'}</span>
        <button type="button" className="quiet tiny" aria-label="Copy mods" onClick={() => void attempt(xl.copyText(text).then(() => toast('Mods copied.')))}>Copy</button>
      </div>
      <ul className="many lines">
        {mods.map((m) => <li key={m.id}>{m.id}{m.version && <> <span className="dim">{m.version}</span></>}</li>)}
      </ul>
    </>
  );
}

/** What a save says about itself. It is read only once this is on screen, and again when the round changes. */
export function WorldFacts({ of, round, none }: {
  of: WorldOf;
  round?: number | string;
  /** Shown when there is no world yet. */
  none?: ReactNode;
}) {
  const when = [JSON.stringify(of), round];
  const [more] = useLoad(() => xl.worldDetails(of), when);
  // A big world takes a moment to measure. The rest doesn't wait for it.
  const [size] = useLoad(() => xl.worldSize(of), when);
  const [chunks] = useLoad(() => xl.worldChunks(of), when);
  if (!more) return more === null ? none : null;
  const { seed, player, mods } = more;
  const time = player?.played ?? more.age;
  // Nobody has to be on a server for its time to go on.
  const timeLabel = 'server' in of && player?.played === undefined ? 'Open for' : 'Play time';
  const columns: [label: string, value: ReactNode][][] = [
    [
      ['Seed', seed && (
        <div className="path">
          <span className="grow mono selectable">{seed}</span>
          <button type="button" className="quiet tiny" aria-label="Copy seed" onClick={() => void attempt(xl.copyText(seed).then(() => toast('Seed copied.')))}>Copy</button>
        </div>
      )],
      ['Minecraft', more.version],
      ['Played with', more.brands.map(brandLabel).join(', ')],
      ['Difficulty', more.difficulty && `${more.difficulty[0]!.toUpperCase()}${more.difficulty.slice(1)}${more.locked ? ', locked' : ''}`],
      ['Cheats', more.cheats === undefined ? '' : more.cheats ? 'On' : 'Off'],
      ['Size on disk', size === undefined ? 'Measuring' : bytes(size)],
    ],
    [
      ['Spawn', more.spawn && spotLabel(more.spawn)],
      ['Player at', player?.position && spotLabel(player.position)],
      ['Level', player?.level?.toString()],
      ['Deaths', player?.deaths?.toString()],
      [timeLabel, time === undefined ? '' : played(time) || 'Under a minute'],
      ['Saved chunks', !chunks ? 'Counting' : chunks.length > 0 && (
        <div className="many">{chunks.map((c) => `${c.count.toLocaleString('en-GB')} in ${PLACES[c.dimension] ?? c.dimension}`).join(', ')}</div>
      )],
    ],
    [
      ['Players', more.players.length > 0 && <Visitors of={of} players={more.players} />],
      ['Mods', mods.length > 0 && <WorldMods mods={mods} />],
      ['Datapacks', more.packs.length > 0 && <div className="many">{more.packs.join(', ')}</div>],
      ['Folder', <PathLine name="World folder" path={more.path} short open={{ label: 'Open', run: () => xl.showWorld(of) }} />],
    ],
  ];
  return (
    <>
      {!more.readable && <p className="warn">Its level.dat is damaged, so most details are missing. Minecraft usually keeps an older copy next to it, named level.dat_old.</p>}
      {columns.map((facts, i) => (
        <dl key={i} className="facts">
          {facts.map(([label, value]) => value && <Fragment key={label}><dt>{label}</dt><dd className="selectable">{value}</dd></Fragment>)}
        </dl>
      ))}
    </>
  );
}
