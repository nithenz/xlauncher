import { openZip } from '../zip';

/**
 * What a mod is built against, for the AI in Studio to look things up in: the classes and data files
 * of the game, the mod loader, the game's libraries and the instance's other mods. It only ever reads
 * the jars the compiler gets, and only what is in them.
 */
export interface Reference {
  /** The paths that have every word of the query in them, the likeliest first, and how many there are in all. */
  search(query: string, limit?: number): Promise<{ paths: string[]; total: number }>;
  /** What is at a path. Nothing, when no jar has it. */
  read(path: string): Promise<Buffer | undefined>;
  /** Every path there is. */
  names(): Promise<string[]>;
  /** Whether any jar has something at a path. */
  has(path: string): Promise<boolean>;
  /**
   * A class together with every class written inside it, the ones without a name too, by their paths.
   * That is what one source file was compiled into. Nothing, when no jar has the class.
   */
  family(path: string): Promise<Map<string, Buffer> | undefined>;
}

/** Classes the compiler made up, which no code names: the ones without a name of their own, and the notes on modules and packages. */
const UNNAMED = /(\$\d|(^|\/)(module|package)-info\.class$)/;
const AT_THE_TOP = /^[^/]+\.(json|accesswidener|classtweaker|mcmeta)$/;

function worth(name: string): boolean {
  if (name.startsWith('META-INF/')) return false;
  if (name.endsWith('.class')) return !UNNAMED.test(name);
  return name.startsWith('assets/') || name.startsWith('data/') || AT_THE_TOP.test(name);
}

/** The name code knows a class by, or a file's own name, in lower case. */
const lastName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('$')) + 1).replace(/\.[^.]+$/, '').toLowerCase();
const ofTheGame = (path: string) => (/^(net\/minecraft|com\/mojang|net\/fabricmc)\//.test(path) || /^(assets|data)\/(minecraft|fabric)/.test(path) ? 0 : 1);

/** Opens what a list of jars holds. The first jar that has a path is the one it is read from, as it is for Java. */
export function openReference(jars: string[]): Reference {
  let contents: Promise<{ found: Map<string, string>; unnamed: Map<string, string> }> | undefined;
  const load = async () => {
    const found = new Map<string, string>();
    // Not for looking up, but part of the class they were written in.
    const unnamed = new Map<string, string>();
    for (const jar of jars) {
      const zip = await openZip(jar).catch(() => undefined);
      if (!zip) continue;
      for (const name of zip.names) {
        if (worth(name)) {
          if (!found.has(name)) found.set(name, jar);
        } else if (name.endsWith('.class') && !name.startsWith('META-INF/') && !unnamed.has(name)) unnamed.set(name, jar);
      }
      zip.close();
    }
    return { found, unnamed };
  };
  const all = async () => (await (contents ??= load())).found;

  return {
    async search(query, limit = 60) {
      const words = query.toLowerCase().split(/[\s.]+/).filter(Boolean);
      if (!words.length) return { paths: [], total: 0 };
      // "block item" can mean BlockItem, and "item properties" the Properties inside Item.
      const [whole, last] = [words.join(''), words.at(-1)!];
      const hits: [path: string, rank: number][] = [];
      for (const path of (await all()).keys()) {
        const lower = path.toLowerCase();
        if (!words.every((word) => lower.includes(word))) continue;
        const name = lastName(path);
        hits.push([path, name === whole || name === last ? 0 : name.startsWith(whole) || name.startsWith(last) ? 1 : name.includes(last) ? 2 : 3]);
      }
      hits.sort((a, b) => a[1] - b[1] || ofTheGame(a[0]) - ofTheGame(b[0]) || a[0].length - b[0].length || (a[0] < b[0] ? -1 : 1));
      return { paths: hits.slice(0, limit).map(([path]) => path), total: hits.length };
    },

    names: async () => [...(await all()).keys()],

    async read(path) {
      const jar = (await all()).get(path);
      if (!jar) return undefined;
      const zip = await openZip(jar);
      try {
        return await zip.read(path);
      } finally {
        zip.close();
      }
    },

    has: async (path) => (await all()).has(path),

    async family(path) {
      const { found, unnamed } = await (contents ??= load());
      // Item$Properties was written in Item.java, and so was Item$1.
      const outer = path.replace(/(\$[^/]*)?\.class$/, '.class');
      const jar = found.get(outer);
      if (!jar || !outer.endsWith('.class')) return undefined;
      const inside = `${outer.slice(0, -6)}$`;
      const zip = await openZip(jar);
      try {
        const classes = new Map([[outer, await zip.read(outer)]]);
        for (const names of [found, unnamed]) {
          for (const [name, from] of names) if (from === jar && name.startsWith(inside)) classes.set(name, await zip.read(name));
        }
        return classes;
      } finally {
        zip.close();
      }
    },
  };
}
