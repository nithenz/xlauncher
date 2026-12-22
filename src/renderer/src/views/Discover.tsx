import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Loader, Project, ProjectType, SearchQuery } from '@shared/types';
import { LOADER_NAMES } from '@shared/types';
import { message, xl } from '../api';
import type { Choice } from '../filter';
import { titleSize, versionLine } from '../format';
import { Select } from '../select';
import { attempt, go, selectedInstance, useStore } from '../store';
import { Chunk, PlusIcon, Segmented, worldColor } from '../ui';

const TYPES: { value: ProjectType; label: string }[] = [
  { value: 'modpack', label: 'Modpacks' },
  { value: 'mod', label: 'Mods' },
  { value: 'resourcepack', label: 'Resource packs' },
  { value: 'shader', label: 'Shaders' },
];
const CATEGORIES: Record<ProjectType, [string, string][]> = {
  modpack: [],
  mod: [['optimization', 'Performance'], ['adventure', 'Adventure'], ['technology', 'Technology'], ['magic', 'Magic'], ['worldgen', 'World generation'], ['mobs', 'Mobs'], ['food', 'Food'], ['storage', 'Storage'], ['utility', 'Utility']],
  resourcepack: [['simplistic', 'Simple'], ['realistic', 'Realistic'], ['themed', 'Themed'], ['vanilla-like', 'Close to vanilla'], ['16x', '16x'], ['32x', '32x'], ['64x', '64x'], ['128x', '128x']],
  shader: [['realistic', 'Realistic'], ['semi-realistic', 'Semi-realistic'], ['fantasy', 'Fantasy'], ['vanilla-like', 'Close to vanilla'], ['low', 'Light on the GPU'], ['medium', 'Medium'], ['high', 'Heavy']],
};
type Sort = SearchQuery['sort'];
const SORTS: Choice<Sort>[] = [
  { value: 'relevance', label: 'Most relevant' },
  { value: 'downloads', label: 'Most downloaded' },
  { value: 'follows', label: 'Most followed' },
  { value: 'newest', label: 'Newest' },
  { value: 'updated', label: 'Recently updated' },
];

type Query = Omit<SearchQuery, 'offset'>;

/** Searches as the person types and adds pages on request. */
function useSearch(query: Query) {
  const key = JSON.stringify(query);
  const [state, setState] = useState<{ key: string; hits: Project[]; total: number }>();
  const [problem, setProblem] = useState('');
  const [round, setRound] = useState(0);
  const [loading, setLoading] = useState(true);
  const latest = useRef('');
  latest.current = key;

  const load = async (offset: number) => {
    setLoading(true);
    setProblem('');
    try {
      const { hits, total } = await xl.search({ ...query, offset });
      if (latest.current !== key) return;
      setState((old) => {
        const before = offset && old ? old.hits : [];
        const seen = new Set(before.map((h) => h.id));
        return { key, total, hits: [...before, ...hits.filter((h) => !seen.has(h.id))] };
      });
    } catch (error) {
      if (latest.current === key) setProblem(message(error));
    } finally {
      if (latest.current === key) setLoading(false);
    }
  };
  useEffect(() => {
    const timer = setTimeout(() => void load(0), query.text ? 250 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, round]);

  return {
    hits: state?.hits, total: state?.total ?? 0, loading, problem,
    /** Nothing to show yet, so placeholders take the place of the results. */
    waiting: loading && !state?.hits.length,
    more: () => void load(state?.hits.length ?? 0), again: () => setRound(round + 1),
  };
}

export function Discover({ target }: { target?: string }) {
  const [type, setType] = useState<ProjectType>(target ? 'mod' : 'modpack');
  return (
    <div className="column">
      <div className="tabs">
        <div role="group" aria-label="What to look for">
          {TYPES.map((t) => <button key={t.value} type="button" aria-pressed={t.value === type} onClick={() => setType(t.value)}>{t.label}</button>)}
        </div>
        <button type="button" className="credit" title="Open modrinth.com in your browser" onClick={() => void attempt(xl.openExternal('https://modrinth.com'))}>
          Search and downloads by Modrinth
          <svg width="9" height="9" viewBox="0 0 9 9" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true"><path d="M1 8 8 1M3 1h5v5" /></svg>
        </button>
      </div>
      {type === 'modpack' ? <Packs /> : <Content key={type} type={type} target={target} />}
    </div>
  );
}

function InstallButton({ project, instanceId, have, onDone, main }: { project: Project; instanceId?: string; have: boolean; onDone?: () => void; main?: boolean }) {
  const job = useStore((s) => Object.values(s.jobs).find((j) => j.projectId === project.id && (j.state === 'running' || j.state === 'paused')));
  const [starting, setStarting] = useState(false);
  if (have && !job) return <button type="button" className="btn small have" disabled>{project.type === 'modpack' ? 'In library' : 'Installed'}</button>;
  const label = job ? (job.state === 'paused' ? 'Waits for the game' : `Installing ${job.pct}%`) : starting ? 'Starting' : 'Install';
  return (
    <button type="button" className={`btn small ${main ? 'pri' : 'get'}`} disabled={!!job || starting || (project.type !== 'modpack' && !instanceId)} onClick={() => {
      setStarting(true);
      void attempt(xl.installProject(project, instanceId)).then(onDone).finally(() => setStarting(false));
    }}>{label}</button>
  );
}

/** Bars in place of lines of text, each as wide as its number in percent. */
const Bones = ({ widths }: { widths: number[] }) => widths.map((width, i) => <span key={i} className="bone" style={{ width: `${width}%` }} />);

/** As many placeholders as a page of results has, so the list keeps its place when those arrive. */
function Skeleton({ className, children }: { className?: string; children: (i: number) => ReactNode }) {
  return (
    <>
      <p className="sr" role="status">Searching Modrinth</p>
      <div className={`skeleton ${className ?? ''}`} aria-hidden="true">{Array.from({ length: 20 }, (_, i) => children(i))}</div>
    </>
  );
}

const PACK_LOADERS = [{ value: 'all', label: 'All' }, ...(['fabric', 'forge', 'neoforge'] as Loader[]).map((l) => ({ value: l as string, label: LOADER_NAMES[l] }))];
const packLine = (p: Project) => [p.mc, p.loaders.map((l) => LOADER_NAMES[l as Loader]).join(', ')].filter(Boolean).join(' ');

function Packs() {
  const [text, setText] = useState('');
  const [loader, setLoader] = useState('all');
  const { hits, total, loading, waiting, problem, more, again } = useSearch({
    type: 'modpack', text, categories: [], loader: loader === 'all' ? undefined : (loader as Loader), sort: text ? 'relevance' : 'follows',
  });
  // The pack shown big is the first one that came up, and it stays while searching.
  const [featured, setFeatured] = useState<Project>();
  if (!featured && hits?.[0]) setFeatured(hits[0]);
  const packs = useStore((s) => s.instances);
  const have = (p: Project) => packs.some((i) => i.pack?.projectId === p.id);

  return (
    <main className="page">
      <section className={`featured in-world ${featured ? '' : 'skeleton'}`} style={worldColor(featured?.scene ?? 'blank')} aria-label="Featured modpack">
        {featured ? (
          <>
            <h1 style={{ fontSize: titleSize(featured.title, 76) }}>{featured.title}</h1>
            <Chunk scene={featured.scene} className="float" />
            <div className="glass">
              <div className="grow"><strong>{featured.about}</strong><p>{packLine(featured) && `Minecraft ${packLine(featured)}`}</p></div>
              <InstallButton project={featured} have={have(featured)} main />
            </div>
          </>
        ) : (
          <>
            {waiting && <h1 aria-hidden="true" style={{ fontSize: titleSize('Featured modpack', 76) }}><Bones widths={[72]} /></h1>}
            <Chunk scene="blank" />
            {waiting && (
              <div className="glass" aria-hidden="true">
                <div className="grow"><strong><Bones widths={[92, 58]} /></strong><p><Bones widths={[36]} /></p></div>
                <span className="btn small" />
              </div>
            )}
          </>
        )}
      </section>
      <section className="column" aria-label="Modpacks">
        <div className="find">
          <label htmlFor="dq" className="sr">Search modpacks</label>
          <input id="dq" placeholder="Search modpacks" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
          <Segmented label="Loader" className="small" value={loader} options={PACK_LOADERS} onChange={setLoader} />
        </div>
        <div className="grow scroll">
          {problem ? <Problem text={problem} again={again} /> : waiting ? (
            <Skeleton className="packs">
              {(i) => (
                <div key={i} className="pack">
                  <Chunk scene="blank" />
                  <div>
                    <h2><Bones widths={[[62, 84, 46, 74, 54][i % 5]!]} /></h2>
                    <p><Bones widths={[96, 88, [64, 40, 76][i % 3]!]} /></p>
                    <p><Bones widths={[44]} /></p>
                    <span className="btn small" />
                  </div>
                </div>
              )}
            </Skeleton>
          ) : (
            <>
              <div className="packs">
                {hits?.filter((p) => text || p.id !== featured?.id).map((p) => (
                  <article key={p.id} className="pack in-world" style={worldColor(p.scene)}>
                    <Chunk scene={p.scene} />
                    <div>
                      <h2>{p.title}</h2>
                      <p>{p.about}</p>
                      <p className="dim">{packLine(p)}</p>
                      <InstallButton project={p} have={have(p)} />
                    </div>
                  </article>
                ))}
              </div>
              <Tail empty="No modpack matches that. Clear the search or pick another loader." {...{ hits, total, loading, more }} />
            </>
          )}
        </div>
      </section>
    </main>
  );
}

function Content({ type, target }: { type: Exclude<ProjectType, 'modpack'>; target?: string }) {
  const instances = useStore((s) => s.instances);
  const fallback = useStore(selectedInstance);
  const usable = instances.filter((i) => type !== 'mod' || i.loader !== 'vanilla');
  const [into, setInto] = useState(target ?? fallback?.id ?? '');
  const instance = usable.find((i) => i.id === into) ?? usable[0];
  const [text, setText] = useState('');
  const [categories, setCategories] = useState<string[]>([]);
  const [sort, setSort] = useState<Sort>('relevance');
  const { hits, total, loading, waiting, problem, more, again } = useSearch({ type, text, categories, sort, loader: instance?.loader, mc: instance?.mc });
  const [have, setHave] = useState<string[]>([]);
  const refresh = () => {
    if (instance) void xl.installedProjects(instance.id).then(setHave, () => {});
  };
  useEffect(refresh, [instance?.id]);
  const label = TYPES.find((t) => t.value === type)!.label.toLowerCase();

  return (
    <main className="page">
      <aside className="filters scroll" aria-label="Filters">
        <div>
          <h2><label htmlFor="into">Install to</label></h2>
          {usable.length ? (
            <>
              <Select id="into" value={instance?.id} onChange={setInto} find="instances"
                choices={usable.map((i) => ({ value: i.id, label: i.name, note: versionLine(i), keywords: versionLine(i) }))} />
              <p className="mid fine" style={{ marginTop: 8 }}>Only shows what fits Minecraft {instance!.mc}{type === 'mod' ? ` with ${LOADER_NAMES[instance!.loader]}` : ''}.</p>
            </>
          ) : (
            <>
              <p className="mid">{type === 'mod' ? 'You need an instance with a mod loader.' : 'You need an instance first.'}</p>
              <button type="button" className="btn small" style={{ marginTop: 12 }} onClick={() => go({ page: 'new' })}>New instance<PlusIcon /></button>
            </>
          )}
        </div>
        <div>
          <h2>Category</h2>
          {CATEGORIES[type].map(([value, name]) => {
            const on = categories.includes(value);
            return (
              <button key={value} type="button" role="checkbox" aria-checked={on} className="check"
                onClick={() => setCategories(on ? categories.filter((c) => c !== value) : [...categories, value])}><span />{name}</button>
            );
          })}
        </div>
      </aside>
      <section className="column" aria-label="Results">
        <div className="find">
          <label htmlFor="cq" className="sr">Search {label}</label>
          <input id="cq" placeholder={`Search ${label}`} value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
          <Select label="Sort by" className="small sort" value={sort} choices={SORTS} onChange={setSort} />
        </div>
        <div className="grow scroll">
          {problem ? <Problem text={problem} again={again} /> : waiting ? (
            <Skeleton>
              {(i) => (
                <div key={i} className="hit">
                  <span className="noicon" />
                  <div className="grow">
                    <h2><Bones widths={[[28, 36, 22, 32, 25][i % 5]!]} /></h2>
                    <p><Bones widths={[[74, 58, 82][i % 3]!]} /></p>
                  </div>
                  <span className="btn small" />
                </div>
              )}
            </Skeleton>
          ) : (
            <>
              {hits?.map((p) => (
                <article key={p.id} className="hit">
                  {p.icon ? <img src={p.icon} alt="" loading="lazy" /> : <span className="noicon">{p.title.slice(0, 1)}</span>}
                  <div className="grow">
                    <h2 className="clip">{p.title}<small>by {p.author}</small></h2>
                    <p className="clip" title={p.about}>{p.about}</p>
                  </div>
                  <InstallButton project={p} instanceId={instance?.id} have={have.includes(p.id)} onDone={refresh} />
                </article>
              ))}
              <Tail empty={`No ${label} match that.`} {...{ hits, total, loading, more }} />
            </>
          )}
        </div>
      </section>
    </main>
  );
}

const Problem = ({ text, again }: { text: string; again: () => void }) => (
  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 16, padding: 24 }} role="alert">
    <p className="problem bad">{text}</p>
    <button type="button" className="btn" onClick={again}>Try again</button>
  </div>
);

function Tail({ hits, total, loading, more, empty }: { hits?: Project[]; total: number; loading: boolean; more: () => void; empty: string }) {
  if (hits && !hits.length && !loading) return <p className="note" style={{ padding: 24 }}>{empty}</p>;
  if (!hits || hits.length >= total) return null;
  return <div className="more"><button type="button" className="btn" disabled={loading} onClick={more}>{loading ? 'Loading' : 'Show more'}</button></div>;
}
