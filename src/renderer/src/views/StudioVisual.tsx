import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { thingIdFor } from '@shared/studio';
import {
  STUDIO_EDIT_SIDE, type StudioChange, type StudioProject, type StudioRecipe, type StudioRecipeForm, type StudioRecipeType, type StudioTexture,
  type StudioThing, type StudioVisual,
} from '@shared/types';
import { xl } from '../api';
import { Select } from '../select';
import { attempt, studioWorking, useStore } from '../store';
import { PlusIcon, useAdvanced } from '../ui';

/**
 * Studio's Visual view: the mod's items, blocks, recipes and textures, to look at and to change.
 * It shows whatever the mod's files hold, whoever wrote them, and reads them again whenever they may
 * have changed: after the AI worked, and when the window comes back to the front.
 */

type Picked = { type: 'thing' | 'recipe' | 'texture'; id: string } | { type: 'new'; kind: 'item' | 'block' | 'recipe'; result?: string };
type Apply = (change: StudioChange) => Promise<{ made?: string; done: boolean } | undefined>;

const RECIPE_NAMES: Record<StudioRecipeType, string> = {
  shaped: 'Crafting, with a shape', shapeless: 'Crafting, in any order', smelting: 'Furnace', blasting: 'Blast furnace', smoking: 'Smoker',
  campfire_cooking: 'Campfire', stonecutting: 'Stonecutter',
};
/** How long each way of cooking takes unless the recipe says otherwise, in ticks. */
const USUAL_TICKS: Partial<Record<StudioRecipeType, number>> = { smelting: 200, blasting: 100, smoking: 100, campfire_cooking: 600 };

const short = (id: string) => id.slice(Math.max(id.lastIndexOf(':'), id.lastIndexOf('/')) + 1);
/** A name to read for something that has none: ruby_sword is Ruby sword. */
const readable = (id: string) => {
  const words = short(id).replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const source = (texture: StudioTexture | undefined) => (texture?.png ? `data:image/png;base64,${texture.png}` : undefined);

function toBase64(bytes: Uint8ClampedArray): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}
const fromBase64 = (text: string) => new Uint8ClampedArray(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer);

/** A small picture of a texture, or an empty square where there is none. */
const Thumb = ({ texture, size = 28 }: { texture?: StudioTexture; size?: number }) => {
  const src = source(texture);
  return src ? <img className="px" src={src} width={size} height={size} alt="" /> : <span className="px none" style={{ width: size, height: size }} />;
};

export function Visual({ project, bar }: { project: StudioProject; bar: ReactNode }) {
  const working = useStore(studioWorking(project.id));
  const building = useStore((s) => !!s.studioBusy[project.id]);
  const [visual, setVisual] = useState<StudioVisual>();
  const [picked, setPicked] = useState<Picked>();
  const [gameItems, setGameItems] = useState<string[]>([]);
  const locked = working || building;

  const load = useCallback(async () => {
    const seen = await attempt(xl.studioVisual(project.id));
    if (seen) setVisual(seen);
  }, [project.id]);
  // Again when the AI or a build is done, and when the window comes back: the files may have been changed anywhere.
  useEffect(() => void (locked || load()), [load, locked]);
  useEffect(() => {
    const again = () => void load();
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [load]);
  useEffect(() => void xl.studioGameItems(project.id).then(setGameItems, () => undefined), [project.id, building]);

  const apply: Apply = useCallback(async (change) => {
    const changed = await attempt(xl.changeStudioVisual(project.id, change));
    if (changed) setVisual(changed.visual);
    return changed;
  }, [project.id]);

  const textures = useMemo(() => new Map(visual?.textures.map((t) => [t.path, t])), [visual]);
  const things = useMemo(() => new Map(visual?.things.map((t) => [t.id, t])), [visual]);
  /** Everything a recipe can name, for the fields to offer: the mod's own first. */
  const offered = useMemo(() => [...new Set([...(visual?.things.map((t) => t.id) ?? []), ...gameItems])], [visual, gameItems]);
  const pictureOf = useCallback((id: string) => {
    const thing = things.get(id.includes(':') ? id : `minecraft:${id}`);
    return thing?.texture ? textures.get(thing.texture) : undefined;
  }, [things, textures]);

  if (!visual) return <main className="visual"><header className="visual-bar"><h1 className="clip grow">{project.name}</h1>{bar}</header></main>;

  const items = visual.things.filter((t) => t.kind === 'item');
  const blocks = visual.things.filter((t) => t.kind === 'block');
  const used = new Set(visual.things.map((t) => t.texture));
  const loose = visual.textures.filter((t) => !used.has(t.path));
  const first: Picked | undefined = visual.things[0] ? { type: 'thing', id: visual.things[0].id }
    : visual.recipes[0] ? { type: 'recipe', id: visual.recipes[0].id } : visual.textures[0] ? { type: 'texture', id: visual.textures[0].path } : undefined;
  // What was picked may be gone since: the AI or the person took it out.
  const there = picked && (picked.type === 'new' || (picked.type === 'thing' ? things.has(picked.id) : picked.type === 'recipe' ? visual.recipes.some((r) => r.id === picked.id) : textures.has(picked.id)));
  const now = there ? picked : first;
  const on = (type: Picked['type'], id: string) => now?.type === type && 'id' in now && now.id === id;
  const empty = !visual.things.length && !visual.recipes.length && !visual.textures.length;

  const group = (title: string, count: number, add: (() => void) | undefined, rows: ReactNode) => (
    <section>
      <header>
        <h2>{title} <span className="count mono dim">{count}</span></h2>
        {add && <button type="button" className="quiet tiny" disabled={locked} onClick={add}>Add<PlusIcon /></button>}
      </header>
      {rows}
    </section>
  );
  const thingRow = (thing: StudioThing) => (
    <button key={thing.id} type="button" className="vrow" aria-pressed={on('thing', thing.id)} onClick={() => setPicked({ type: 'thing', id: thing.id })}>
      <Thumb texture={thing.texture ? textures.get(thing.texture) : undefined} />
      <b className="clip">{thing.name ?? readable(thing.id)}</b>
      {!thing.inCode && <span className="mono warn" title="The mod's code doesn't name it">!</span>}
    </button>
  );
  const canAdd = visual.cannotAdd ? undefined : (kind: 'item' | 'block') => () => setPicked({ type: 'new', kind });

  return (
    <main className="visual">
      <header className="visual-bar"><h1 className="clip grow">{project.name}</h1>{bar}</header>
      {locked && <p className="visual-note" role="status">{working ? `The AI is working on ${project.name}. What it makes shows here when it is done.` : `${project.name} is being built. It can be changed again in a moment.`}</p>}
      {visual.problems.map((problem) => <p key={problem} className="visual-note bad">{problem}</p>)}
      <div className="visual-body">
        <nav className="visual-list scroll" aria-label="What the mod has">
          {group('Items', items.length, canAdd?.('item'), items.map(thingRow))}
          {group('Blocks', blocks.length, canAdd?.('block'), blocks.map(thingRow))}
          {group('Recipes', visual.recipes.length, () => setPicked({ type: 'new', kind: 'recipe' }), visual.recipes.map((recipe) => (
            <button key={recipe.id} type="button" className="vrow" aria-pressed={on('recipe', recipe.id)} onClick={() => setPicked({ type: 'recipe', id: recipe.id })}>
              <Thumb texture={recipe.form ? pictureOf(recipe.form.result) : undefined} />
              <b className="clip">{readable(recipe.id)}</b>
              {(!recipe.form || recipe.form.count > 1) && <span className="mono" title={recipe.form ? undefined : "This view can't show it"}>{recipe.form ? `×${recipe.form.count}` : '?'}</span>}
            </button>
          )))}
          {loose.length > 0 && group('Other textures', loose.length, undefined, loose.map((texture) => (
            <button key={texture.path} type="button" className="vrow" aria-pressed={on('texture', texture.path)} onClick={() => setPicked({ type: 'texture', id: texture.path })}>
              <Thumb texture={texture} />
              <b className="clip">{short(texture.id)}</b>
              <span className="mono">{texture.width}×{texture.height}</span>
            </button>
          )))}
        </nav>
        <div className="visual-edit scroll">
          {now?.type === 'thing' && things.has(now.id) ? (
            <Thing
              key={now.id} project={project} thing={things.get(now.id)!} textures={textures} locked={locked} apply={apply}
              recipes={visual.recipes.filter((r) => r.form?.result === now.id)} pick={setPicked}
            />
          ) : now?.type === 'recipe' ? (
            <Recipe
              key={now.id} recipe={visual.recipes.find((r) => r.id === now.id)!} offered={offered} pictureOf={pictureOf} locked={locked} apply={apply}
              done={() => setPicked(undefined)}
            />
          ) : now?.type === 'texture' ? (
            <div className="vform" key={now.id}>
              <header><h2 className="selectable">{short(textures.get(now.id)!.id)}</h2><p className="mono dim selectable">{now.id}</p></header>
              <Pixels project={project} path={now.id} stamp={textures.get(now.id)!.png} locked={locked} apply={apply} />
            </div>
          ) : now?.type === 'new' && now.kind === 'recipe' ? (
            <Recipe
              key={`new ${now.result ?? ''}`} namespace={project.modId} taken={visual.recipes.map((r) => r.id)} result={now.result} offered={offered} pictureOf={pictureOf}
              locked={locked} apply={apply} done={(id) => setPicked(id ? { type: 'recipe', id } : undefined)}
            />
          ) : now?.type === 'new' && now.kind !== 'recipe' ? (
            <NewThing key={now.kind} project={project} kind={now.kind} locked={locked} apply={apply} done={(id) => setPicked(id ? { type: 'thing', id } : undefined)} />
          ) : (
            <div className="vform">
              <header>
                <h2>{empty ? `${project.name} has nothing to show yet` : 'Pick something on the left'}</h2>
                <p>{visual.cannotAdd ?? 'Add an item, a block or a recipe here, or say in the Prompt view what the mod should have. Whatever the AI makes shows up here too.'}</p>
              </header>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

function NewThing({ project, kind, locked, apply, done }: { project: StudioProject; kind: 'item' | 'block'; locked: boolean; apply: Apply; done: (id?: string) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const id = thingIdFor(name);
  return (
    <form className="vform" onSubmit={async (e) => {
      e.preventDefault();
      if (!id || busy || locked) return;
      setBusy(true);
      const made = await apply({ type: 'add', kind, name });
      setBusy(false);
      if (made?.made) done(made.made);
    }}>
      <header>
        <h2>New {kind}</h2>
        <p>{kind === 'item'
          ? 'A plain item with a texture of its own: something to craft with, or to make from a recipe. For an item that does something when it is used, ask the AI in the Prompt view.'
          : 'A plain solid block with the same texture on every side, which drops itself when it is broken. For a block that does more, ask the AI in the Prompt view.'}</p>
      </header>
      <div className="stack">
        <label htmlFor="sv-new">Name</label>
        <input id="sv-new" ref={field} className="field" value={name} maxLength={60} autoComplete="off" placeholder={kind === 'item' ? 'Ruby' : 'Ruby Block'} onChange={(e) => setName(e.target.value)} />
        <p className="mono dim">{id ? `${project.modId}:${id}` : 'Its id comes from the name'}</p>
      </div>
      <p>It gets a grey texture to start with, which you draw over here. In the game it isn't in the creative inventory: get it with <span className="mono selectable">/give @s {project.modId}:{id || 'name'}</span>, or make a recipe for it.</p>
      <div className="actions">
        <button type="submit" className="btn pri" disabled={!id || busy || locked}>Add {kind}</button>
        <button type="button" className="btn" onClick={() => done()}>Cancel</button>
      </div>
    </form>
  );
}

function Thing({ project, thing, textures, recipes, locked, apply, pick }: {
  project: StudioProject; thing: StudioThing; textures: Map<string, StudioTexture>; recipes: StudioRecipe[]; locked: boolean; apply: Apply; pick: (picked: Picked) => void;
}) {
  const advanced = useAdvanced();
  const [name, setName] = useState(thing.name ?? '');
  const [drawing, setDrawing] = useState(false);
  // What the file says wins whenever it changes, such as after the AI renamed the thing.
  useEffect(() => setName(thing.name ?? ''), [thing.name]);
  const rename = () => {
    const next = name.trim();
    if (!next || next === (thing.name ?? '')) return setName(thing.name ?? '');
    void apply({ type: 'name', id: thing.id, name: next });
  };
  const texture = thing.texture ? textures.get(thing.texture) : undefined;
  return (
    <div className="vform">
      <header className="vhead">
        <Thumb texture={texture} size={64} />
        <div className="grow">
          <input
            className="name-input" aria-label="Name" value={name} maxLength={100} disabled={locked} placeholder={readable(thing.id)} autoComplete="off"
            onChange={(e) => setName(e.target.value)} onBlur={rename}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
          <p className="mono dim selectable">{thing.id} · {thing.kind}</p>
        </div>
      </header>
      {!thing.inCode && (
        <p className="visual-note bad">The mod's code doesn't name {short(thing.id)}, so the game won't have it. These are only the files that say how it looks. Ask the AI in the Prompt view to add it to the mod.</p>
      )}
      <section>
        <h3>Texture</h3>
        {thing.texture ? (
          <>
            {advanced && <p className="mono dim selectable">{thing.texture}</p>}
            <Pixels project={project} path={thing.texture} stamp={texture?.png} locked={locked} apply={apply} />
          </>
        ) : thing.textureAt && drawing ? (
          <Pixels project={project} path={thing.textureAt} fresh locked={locked} apply={apply} />
        ) : thing.textureAt ? (
          <>
            <p>Its texture is missing, so the game shows it in black and purple.</p>
            <div className="actions"><button type="button" className="btn" disabled={locked} onClick={() => setDrawing(true)}>Draw one</button></div>
          </>
        ) : (
          <p>It has no texture of its own in the mod. It uses one of the game's, or a model that this view can't follow.</p>
        )}
      </section>
      <section>
        <h3>Recipes that make it</h3>
        {recipes.map((recipe) => (
          <button key={recipe.id} type="button" className="link" onClick={() => pick({ type: 'recipe', id: recipe.id })}>{readable(recipe.id)}, {RECIPE_NAMES[recipe.form!.type].toLowerCase()}</button>
        ))}
        {!recipes.length && <p>None yet.</p>}
        <div className="actions"><button type="button" className="btn small" disabled={locked} onClick={() => pick({ type: 'new', kind: 'recipe', result: thing.id })}>New recipe<PlusIcon /></button></div>
      </section>
      {thing.visual && (
        <section>
          <div className="actions"><button type="button" className="btn small danger" disabled={locked} onClick={() => void apply({ type: 'remove', id: thing.id })}>Remove {thing.kind}</button></div>
        </section>
      )}
    </div>
  );
}

const EMPTY_GRID = Array<string>(9).fill('');
/** The same recipe as another kind, keeping what was put in as far as the new kind has room for it. */
function asType(form: StudioRecipeForm, type: StudioRecipeType): StudioRecipeForm {
  const items = form.cells.filter(Boolean);
  const cells = type === 'shaped' ? (form.type === 'shaped' ? form.cells : [...items, ...EMPTY_GRID].slice(0, 9)) : type === 'shapeless' ? items : [items[0] ?? ''];
  const cooks = USUAL_TICKS[type];
  return { type, cells, result: form.result, count: cooks ? 1 : form.count, ticks: cooks, xp: cooks ? (form.xp ?? 0.1) : undefined };
}

/** One recipe: one that is there, or a new one when there is a namespace to put it in. */
function Recipe({ recipe, namespace, taken, result, offered, pictureOf, locked, apply, done }: {
  recipe?: StudioRecipe; namespace?: string; taken?: string[]; result?: string; offered: string[]; pictureOf: (id: string) => StudioTexture | undefined;
  locked: boolean; apply: Apply; done: (id?: string) => void;
}) {
  const start = recipe?.form ?? { type: 'shaped' as const, cells: EMPTY_GRID, result: result ?? '', count: 1 };
  const [form, setForm] = useState<StudioRecipeForm>(start);
  const [saved, setSaved] = useState(start);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const list = `sv-items-${recipe?.id ?? 'new'}`;
  // The file changed under an editor that nothing was changed in: show what it says now.
  const onDisk = JSON.stringify(recipe?.form);
  useEffect(() => {
    if (recipe?.form && JSON.stringify(form) === JSON.stringify(saved)) setForm(recipe.form);
    if (recipe?.form) setSaved(recipe.form);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onDisk]);

  if (recipe && !recipe.form) {
    return (
      <div className="vform">
        <header>
          <h2 className="selectable">{readable(recipe.id)}</h2>
          <p>{recipe.kind
            ? `This is a recipe of a kind this view doesn't show, or one with a place that takes any of several things. It is left exactly as it is.`
            : "This recipe's file can't be read. It is left exactly as it is."} <span className="mono selectable">{recipe.path}</span></p>
        </header>
        <pre className="vraw selectable scroll">{recipe.text}</pre>
        <div className="actions"><button type="button" className="btn small danger" disabled={locked} onClick={() => void apply({ type: 'removeRecipe', id: recipe.id })}>Remove recipe</button></div>
      </div>
    );
  }

  const places = form.type === 'shaped' ? 9 : form.type === 'shapeless' ? Math.min(9, form.cells.length + 1) : 1;
  const spot = Math.min(at, places - 1);
  const setCell = (value: string) => setForm((f) => {
    const cells = [...f.cells];
    cells[spot] = value.trim();
    return { ...f, cells: f.type === 'shapeless' ? cells.filter(Boolean) : cells };
  });
  const name = (() => {
    const base = thingIdFor(short(form.result));
    if (!base || !namespace) return '';
    for (let n = 1; ; n++) {
      const id = `${namespace}:${base}${n > 1 ? `_${n}` : ''}`;
      if (!taken?.includes(id)) return id;
    }
  })();
  const id = recipe?.id ?? name;
  const whole = !!form.result.trim() && form.cells.some(Boolean);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const cooks = USUAL_TICKS[form.type] !== undefined;
  const save = async () => {
    if (!id || !whole || busy || locked) return;
    setBusy(true);
    const sent = { ...form, result: form.result.trim() };
    const changed = await apply({ type: 'recipe', id, form: sent });
    setBusy(false);
    if (!changed) return;
    setSaved(form);
    if (!recipe) done(id);
  };

  return (
    <form className="vform" onSubmit={(e) => {
      e.preventDefault();
      void save();
    }}>
      <header>
        <h2 className="selectable">{recipe ? readable(recipe.id) : 'New recipe'}</h2>
        <p className="mono dim selectable">{recipe?.path ?? (id || 'Its name comes from what it makes')}</p>
      </header>
      <div className="stack">
        <span className="label">Made in</span>
        <Select
          label="Made in" value={form.type} choices={(Object.keys(RECIPE_NAMES) as StudioRecipeType[]).map((type) => ({ value: type, label: RECIPE_NAMES[type] }))}
          onChange={(type) => {
            setForm((f) => asType(f, type));
            setAt(0);
          }}
        />
      </div>
      <div className="vrecipe">
        <div className={`vgrid ${form.type}`} role="group" aria-label="What goes in">
          {Array.from({ length: places }, (_, n) => {
            const item = form.cells[n] ?? '';
            return (
              <button key={n} type="button" className="vcell" aria-pressed={n === spot} disabled={locked} title={item || 'Empty'} aria-label={`Place ${n + 1}: ${item || 'empty'}`} onClick={() => setAt(n)}>
                {item && pictureOf(item) ? <Thumb texture={pictureOf(item)} size={40} /> : <span>{short(item)}</span>}
              </button>
            );
          })}
        </div>
        <span className="varrow" aria-hidden="true">→</span>
        <div className="vcell out" title={form.result}>
          {pictureOf(form.result) ? <Thumb texture={pictureOf(form.result)} size={40} /> : <span>{short(form.result)}</span>}
          {form.count > 1 && <b className="mono">{form.count}</b>}
        </div>
      </div>
      <div className="stack">
        <label htmlFor="sv-cell">{places > 1 ? `In place ${spot + 1}` : 'What goes in'}</label>
        <input
          id="sv-cell" className="field mono" list={list} value={form.cells[spot] ?? ''} disabled={locked} autoComplete="off" spellCheck={false}
          placeholder="An item's id, such as minecraft:diamond. Empty for nothing" onChange={(e) => setCell(e.target.value)}
        />
        <p className="dim">A tag stands for any item of a group: #minecraft:planks is any planks.</p>
      </div>
      <div className="vpair">
        <div className="stack grow">
          <label htmlFor="sv-result">Makes</label>
          <input
            id="sv-result" className="field mono" list={list} value={form.result} disabled={locked} autoComplete="off" spellCheck={false} placeholder="An item's id"
            onChange={(e) => setForm((f) => ({ ...f, result: e.target.value }))}
          />
        </div>
        {!cooks && (
          <div className="stack">
            <label htmlFor="sv-count">How many</label>
            <input id="sv-count" className="field mono" type="number" min={1} max={99} value={form.count} disabled={locked} onChange={(e) => setForm((f) => ({ ...f, count: Math.max(1, Math.min(99, Math.round(Number(e.target.value)) || 1)) }))} />
          </div>
        )}
        {cooks && (
          <>
            <div className="stack">
              <label htmlFor="sv-time">Seconds</label>
              <input id="sv-time" className="field mono" type="number" min={0.05} max={1600} step={0.05} value={(form.ticks ?? 200) / 20} disabled={locked} onChange={(e) => setForm((f) => ({ ...f, ticks: Math.max(1, Math.min(32767, Math.round(Number(e.target.value) * 20) || 1)) }))} />
            </div>
            <div className="stack">
              <label htmlFor="sv-xp">Experience</label>
              <input id="sv-xp" className="field mono" type="number" min={0} max={1000} step={0.05} value={form.xp ?? 0} disabled={locked} onChange={(e) => setForm((f) => ({ ...f, xp: Math.max(0, Math.min(1000, Number(e.target.value) || 0)) }))} />
            </div>
          </>
        )}
      </div>
      <datalist id={list}>{offered.slice(0, 3000).map((item) => <option key={item} value={item} />)}</datalist>
      <div className="actions">
        <button type="submit" className="btn pri" disabled={!whole || !id || busy || locked || (!!recipe && !dirty)}>{recipe ? (dirty ? 'Save recipe' : 'Saved') : 'Add recipe'}</button>
        {recipe && dirty && <button type="button" className="btn" onClick={() => setForm(saved)}>Undo changes</button>}
        {recipe ? <button type="button" className="btn danger" disabled={locked} onClick={() => void apply({ type: 'removeRecipe', id: recipe.id })}>Remove</button>
          : <button type="button" className="btn" onClick={() => done()}>Cancel</button>}
      </div>
    </form>
  );
}

type Tool = 'pencil' | 'eraser' | 'fill' | 'pick';
const TOOLS: [Tool, string, string][] = [['pencil', 'Pencil', 'B'], ['eraser', 'Eraser', 'E'], ['fill', 'Fill', 'G'], ['pick', 'Pick a color', 'I']];
type Color = [number, number, number, number];
const hex = ([r, g, b]: Color | number[]) => `#${[r, g, b].map((v) => v!.toString(16).padStart(2, '0')).join('')}`;
const UNDO_STEPS = 60;

/** The texture editor: a grid of pixels to draw on with the mouse. Nothing is written until Save. */
function Pixels({ project, path, stamp, fresh, locked, apply }: {
  project: StudioProject; path: string;
  /** Something that changes when the file does. */
  stamp?: string;
  /** Whether there is no file yet, and this starts an empty 16 by 16 one. */
  fresh?: boolean; locked: boolean; apply: Apply;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [cannot, setCannot] = useState<string>();
  const pixels = useRef<Uint8ClampedArray<ArrayBuffer>>(new Uint8ClampedArray(0));
  const undo = useRef<Uint8ClampedArray<ArrayBuffer>[]>([]);
  const [steps, setSteps] = useState(0);
  const [dirty, setDirty] = useState(!!fresh);
  const [tool, setTool] = useState<Tool>('pencil');
  const [color, setColor] = useState<Color>([255, 255, 255, 255]);
  const [swatches, setSwatches] = useState<Color[]>([]);
  const [busy, setBusy] = useState(false);
  const last = useRef<[number, number]>(undefined);
  const dirtyNow = useRef(dirty);
  dirtyNow.current = dirty;

  const paint = useCallback(() => {
    const el = canvas.current;
    if (!el || !pixels.current.length) return;
    el.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels.current), el.width, el.height), 0, 0);
  }, []);
  /** The colors the picture uses most, to pick from. */
  const count = useCallback(() => {
    const seen = new Map<number, number>();
    const p = pixels.current;
    for (let i = 0; i < p.length; i += 4) {
      if (!p[i + 3]) continue;
      const key = ((p[i]! << 24) | (p[i + 1]! << 16) | (p[i + 2]! << 8) | p[i + 3]!) >>> 0;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    const most = [...seen].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([key]) => [key >>> 24, (key >>> 16) & 255, (key >>> 8) & 255, key & 255] as Color);
    setSwatches(most);
    return most;
  }, []);

  const open = useCallback(async () => {
    setCannot(undefined);
    let picture = { width: 16, height: 16, rgba: new Uint8ClampedArray(16 * 16 * 4) };
    if (!fresh) {
      try {
        const loaded = await xl.studioTexture(project.id, path);
        picture = { ...loaded, rgba: fromBase64(loaded.rgba) };
      } catch (error) {
        setSize(undefined);
        return setCannot(error instanceof Error ? error.message : String(error));
      }
    }
    pixels.current = picture.rgba;
    undo.current = [];
    setSteps(0);
    setDirty(!!fresh);
    setSize({ width: picture.width, height: picture.height });
    const most = count();
    if (most[0]) setColor(most[0]);
  }, [project.id, path, fresh, count]);
  // The file is read again when it changed, unless something was drawn here since.
  useEffect(() => void (dirtyNow.current && size ? undefined : open()), [open, stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(paint, [paint, size]);

  const remember = () => {
    undo.current = [...undo.current.slice(-UNDO_STEPS + 1), new Uint8ClampedArray(pixels.current)];
    setSteps(undo.current.length);
  };
  const back = () => {
    const before = undo.current.pop();
    if (!before) return;
    pixels.current = before;
    setSteps(undo.current.length);
    setDirty(true);
    paint();
    count();
  };
  const put = (x: number, y: number, [r, g, b, a]: Color) => {
    if (!size || x < 0 || y < 0 || x >= size.width || y >= size.height) return;
    pixels.current.set([r, g, b, a], (y * size.width + x) * 4);
  };
  const fill = (x: number, y: number, to: Color) => {
    const { width, height } = size!;
    const p = pixels.current;
    const from = [...p.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
    if (from.every((v, i) => v === to[i])) return;
    const todo = [[x, y]];
    while (todo.length) {
      const [cx, cy] = todo.pop() as [number, number];
      const i = (cy * width + cx) * 4;
      if (cx < 0 || cy < 0 || cx >= width || cy >= height || from.some((v, n) => p[i + n] !== v)) continue;
      p.set(to, i);
      todo.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
    }
  };
  const where = (e: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const box = e.currentTarget.getBoundingClientRect();
    return [Math.floor(((e.clientX - box.left) / box.width) * size!.width), Math.floor(((e.clientY - box.top) / box.height) * size!.height)];
  };
  const stroke = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const [x, y] = where(e);
    const ink: Color = tool === 'eraser' ? [0, 0, 0, 0] : color;
    // A fast move skips pixels, so the line from the last place is filled in.
    const [fx, fy] = last.current ?? [x, y];
    const length = Math.max(Math.abs(x - fx), Math.abs(y - fy), 1);
    for (let n = 0; n <= length; n++) put(Math.round(fx + ((x - fx) * n) / length), Math.round(fy + ((y - fy) * n) / length), ink);
    last.current = [x, y];
    paint();
  };
  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || locked || !size) return;
    const [x, y] = where(e);
    if (x < 0 || y < 0 || x >= size.width || y >= size.height) return;
    if (tool === 'pick') {
      const i = (y * size.width + x) * 4;
      const [r, g, b, a] = pixels.current.subarray(i, i + 4);
      if (a) setColor([r!, g!, b!, a]);
      return setTool('pencil');
    }
    remember();
    setDirty(true);
    if (tool === 'fill') {
      fill(x, y, color);
      paint();
      return void count();
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    last.current = undefined;
    stroke(e);
  };
  const save = async () => {
    if (!size || busy || locked) return;
    setBusy(true);
    const changed = await apply({ type: 'texture', path, picture: { ...size, rgba: toBase64(pixels.current) } });
    setBusy(false);
    if (changed) setDirty(false);
  };

  if (cannot) return <p className="visual-note">{cannot}</p>;
  if (!size) return <div className="vpixels" />;
  // As big as fits, with every pixel a whole number of screen pixels.
  const zoom = Math.max(1, Math.floor(352 / Math.max(size.width, size.height)));
  return (
    <div className="vpixels" onKeyDown={(e) => {
      if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          back();
        }
        return;
      }
      const hit = TOOLS.find(([, , key]) => key.toLowerCase() === e.key.toLowerCase());
      if (hit) setTool(hit[0]);
    }}>
      <canvas
        ref={canvas} className={`vcanvas ${tool}`} width={size.width} height={size.height} style={{ width: size.width * zoom, height: size.height * zoom, backgroundSize: `${zoom * 2}px ${zoom * 2}px` }}
        tabIndex={0} role="img" aria-label={`The texture, ${size.width} by ${size.height} pixels. It is drawn on with the mouse.`}
        onPointerDown={down} onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && stroke(e)}
        onPointerUp={() => {
          last.current = undefined;
          count();
        }}
      />
      <div className="vtools">
        <div className="seg small" role="group" aria-label="Tool">
          {TOOLS.map(([value, label, key]) => <button key={value} type="button" aria-pressed={tool === value} title={`${label} (${key})`} disabled={locked} onClick={() => setTool(value)}>{label === 'Pick a color' ? 'Pick' : label}</button>)}
        </div>
        <div className="vcolors">
          <label className="vswatch now" title="The color to draw with" style={{ background: hex(color) }}>
            <input type="color" aria-label="The color to draw with" value={hex(color)} disabled={locked} onChange={(e) => {
              const v = e.target.value;
              setColor([parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16), 255]);
              if (tool !== 'fill') setTool('pencil');
            }} />
          </label>
          {swatches.map((c) => (
            <button key={c.join()} type="button" className="vswatch" style={{ background: `rgb(${c[0]} ${c[1]} ${c[2]} / ${c[3] / 255})` }} aria-label={`Draw with ${hex(c)}`} aria-pressed={c.join() === color.join()} title={hex(c)} disabled={locked} onClick={() => {
              setColor(c);
              if (tool !== 'fill') setTool('pencil');
            }} />
          ))}
        </div>
        <p className="mono dim">{size.width} × {size.height}{size.width > STUDIO_EDIT_SIDE / 2 ? ', a big one' : ''}</p>
        <div className="actions">
          <button type="button" className="btn small pri" disabled={!dirty || busy || locked} onClick={() => void save()}>{dirty ? 'Save texture' : 'Saved'}</button>
          <button type="button" className="btn small" disabled={!steps || locked} onClick={back}>Undo</button>
          {!fresh && <button type="button" className="btn small" disabled={!dirty || locked} onClick={() => void open()}>Start over</button>}
        </div>
      </div>
    </div>
  );
}
