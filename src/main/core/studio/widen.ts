import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { StudioProblem } from '@shared/types';
import type { Reference } from './reference';

/**
 * Applies a mod's class tweaker while it is compiled. A class tweaker, which used to be called an
 * access widener, is a list of the game's classes, methods and fields that the mod wants opened:
 * a private field made public, a final class made extendable. Fabric Loader opens them when the
 * game starts. The compiler has to see them opened too, or code that uses them doesn't build.
 *
 * So the classes the file names are copied out of the game's jar with their access changed, into a
 * folder the compiler looks in first. Nothing else about a class is touched: the copy is only for
 * compiling against, and never ends up in the mod.
 *
 * The format is Fabric's: https://docs.fabricmc.net/develop/class-tweakers/
 */

const PUBLIC = 0x0001;
const PRIVATE = 0x0002;
const PROTECTED = 0x0004;
const FINAL = 0x0010;

interface Rule {
  accessible?: boolean;
  extendable?: boolean;
  /** By name and descriptor, such as "tick()V". */
  methods: Map<string, { accessible?: boolean; extendable?: boolean; line: number }>;
  fields: Map<string, { accessible?: boolean; mutable?: boolean; line: number }>;
  line: number;
}

export interface Tweaks {
  /** By the class's name inside a jar, such as net/minecraft/world/item/Item. */
  classes: Map<string, Rule>;
  /** What couldn't be read, by the line it is on. */
  mistakes: { line: number; text: string }[];
}

/** Reads a class tweaker or an access widener. Lines it doesn't know the meaning of are left alone, as the loader leaves them. */
export function readTweaks(text: string): Tweaks {
  const classes = new Map<string, Rule>();
  const mistakes: Tweaks['mistakes'] = [];
  const of = (name: string, line: number) => classes.get(name) ?? classes.set(name, { methods: new Map(), fields: new Map(), line }).get(name)!;
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const [format, version, namespace] = (lines[0] ?? '').trim().split(/\s+/);
  if ((format !== 'classTweaker' && format !== 'accessWidener') || !/^v\d+$/.test(version ?? '') || !namespace) {
    mistakes.push({ line: 1, text: 'The first line has to say what the file is: classTweaker v1 official' });
    return { classes, mistakes };
  }
  for (const [at, whole] of lines.entries()) {
    const line = at + 1;
    const parts = whole.replace(/#.*$/, '').trim().split(/\s+/).filter(Boolean);
    if (at === 0 || !parts.length) continue;
    const [access, kind, owner, name, descriptor] = [parts[0]!.replace(/^transitive-/, ''), ...parts.slice(1)];
    if (access !== 'accessible' && access !== 'extendable' && access !== 'mutable') continue;
    const wrong = (why: string) => void mistakes.push({ line, text: why });
    if (!owner || owner.includes('.')) {
      wrong('A class is named with slashes, as in net/minecraft/world/item/Item.');
    } else if (kind === 'class') {
      if (parts.length !== 3 || access === 'mutable') wrong(`A line for a class is: ${access === 'mutable' ? 'accessible' : access} class <class>`);
      else of(owner, line)[access as 'accessible' | 'extendable'] = true;
    } else if (kind === 'method' || kind === 'field') {
      if (parts.length !== 5 || !name || !descriptor) wrong(`A line for a ${kind} is: ${access} ${kind} <class> <name> <descriptor>, where the descriptor is the ${kind}'s type as the class file writes it.`);
      else if (kind === 'method' && access === 'mutable') wrong('Only a field can be made mutable. A method is made accessible or extendable.');
      else if (kind === 'field' && access === 'extendable') wrong('Only a class or a method can be made extendable. A field is made accessible or mutable.');
      else {
        const rule = of(owner, line);
        const members = kind === 'method' ? rule.methods : rule.fields;
        (members as Map<string, Record<string, unknown>>).set(`${name}${kind === 'method' ? '' : ':'}${descriptor}`, { ...members.get(`${name}${kind === 'method' ? '' : ':'}${descriptor}`), [access]: true, line });
        // What opens a member opens its class the same way.
        if (access !== 'mutable') rule[access] = true;
      }
    } else wrong(`After ${parts[0]} comes class, method or field.`);
  }
  return { classes, mistakes };
}

const classAccess = (flags: number, rule?: { accessible?: boolean; extendable?: boolean }) => {
  let now = flags;
  if (rule?.accessible || rule?.extendable) now = (now & ~(PRIVATE | PROTECTED)) | PUBLIC;
  if (rule?.extendable) now &= ~FINAL;
  return now;
};

/** Changes the access of one class as its rule says. Resolves to the class, and to the members the rule names that the class doesn't have. */
export function widenClass(data: Buffer, own: string, classes: Map<string, Rule>): { data: Buffer; missing: number[] } {
  const out = Buffer.from(data);
  const rule = classes.get(own);
  let at = 8;
  const u2 = () => ((at += 2), out.readUInt16BE(at - 2));
  const u4 = () => ((at += 4), out.readUInt32BE(at - 4));
  if (out.length < 10 || out.readUInt32BE(0) !== 0xcafebabe) throw new Error(`${own} isn't a Java class.`);

  const text = new Map<number, string>();
  const named = new Map<number, number>();
  const count = u2();
  for (let index = 1; index < count; index++) {
    const tag = out.readUInt8(at++);
    if (tag === 1) {
      const length = u2();
      text.set(index, out.toString('utf8', at, at + length));
      at += length;
    } else if (tag === 7) named.set(index, u2());
    else if (tag === 8 || tag === 16 || tag === 19 || tag === 20) at += 2;
    else if (tag === 15) at += 3;
    else if (tag === 5 || tag === 6) {
      at += 8;
      // These two take up two places in the list.
      index++;
    } else if ([3, 4, 9, 10, 11, 12, 17, 18].includes(tag)) at += 4;
    else throw new Error(`${own} has something in it that isn't known here.`);
  }
  const className = (index: number) => text.get(named.get(index) ?? 0);
  const patch = (where: number, value: number) => void out.writeUInt16BE(value, where);

  patch(at, classAccess(out.readUInt16BE(at), rule));
  at += 6;
  const interfaces = u2();
  at += interfaces * 2;

  const found = new Set<string>();
  const attributes = (inner: boolean) => {
    for (let left = u2(); left > 0; left--) {
      const name = text.get(u2());
      const length = u4();
      const end = at + length;
      if (inner && name === 'InnerClasses') {
        // A class written inside another says its access here, in its own file and in the outer one's.
        for (let entries = u2(); entries > 0; entries--) {
          const about = className(u2());
          at += 4;
          patch(at, classAccess(out.readUInt16BE(at), about ? classes.get(about) : undefined));
          at += 2;
        }
      }
      at = end;
    }
  };
  for (const kind of ['field', 'method'] as const) {
    for (let left = u2(); left > 0; left--) {
      const where = at;
      const flags = u2();
      const key = `${text.get(u2())}${kind === 'field' ? ':' : ''}${text.get(u2())}`;
      attributes(false);
      const member = (kind === 'field' ? rule?.fields : rule?.methods)?.get(key) as { accessible?: boolean; extendable?: boolean; mutable?: boolean } | undefined;
      if (!member) continue;
      found.add(key);
      let now = flags;
      if (member.accessible) {
        // A private method can't be overridden, and stays that way once it is public.
        if (kind === 'method' && flags & PRIVATE) now |= FINAL;
        now = (now & ~(PRIVATE | PROTECTED)) | PUBLIC;
      }
      if (member.extendable) {
        if (!(now & PUBLIC)) now = (now & ~PRIVATE) | PROTECTED;
        now &= ~FINAL;
      }
      if (member.mutable) now &= ~FINAL;
      patch(where, now);
    }
  }
  attributes(true);
  const missing = rule ? [...rule.fields, ...rule.methods].filter(([key]) => !found.has(key)).map(([, member]) => member.line) : [];
  return { data: out, missing };
}

export interface WidenInput {
  /** The class tweaker, as text. */
  text: string;
  /** What the file is called in the project, for what is said about it. */
  file: string;
  /** What the mod is built against. */
  reference: Reference;
  /** The folder the opened classes go to. It is emptied first. */
  into: string;
}

/** Copies every class the tweaker names out of what the mod is built against, opened as it asks. Resolves to remarks on what it names that isn't there. */
export async function widen({ text, file, reference, into }: WidenInput): Promise<StudioProblem[]> {
  await rm(into, { recursive: true, force: true });
  await mkdir(into, { recursive: true });
  const { classes, mistakes } = readTweaks(text);
  const problems: StudioProblem[] = mistakes.map(({ line, text: why }) => ({ file, line, error: true, text: why }));
  const remark = (line: number, why: string) => void problems.push({ file, line, error: false, text: why });
  // A class inside another is also written down in every class around it.
  const touched = new Set<string>();
  for (const name of classes.keys()) for (let end = name.length; end > 0; end = name.lastIndexOf('$', end - 1)) touched.add(name.slice(0, end));
  for (const name of touched) {
    const data = await reference.read(`${name}.class`);
    const rule = classes.get(name);
    if (!data) {
      if (rule) remark(rule.line, `There is no class ${name} in what the mod is built against, so this line does nothing. search_game finds how it is called.`);
      continue;
    }
    try {
      const opened = widenClass(data, name, classes);
      for (const line of opened.missing) remark(line, `${name} has no such member with that descriptor, so this line does nothing. read_game shows what the class has.`);
      await mkdir(dirname(join(into, `${name}.class`)), { recursive: true });
      await writeFile(join(into, `${name}.class`), opened.data);
    } catch (error) {
      if (rule) remark(rule.line, error instanceof Error ? error.message : String(error));
    }
  }
  return problems;
}

/** The class tweaker a mod names in its fabric.mod.json, among its resources. Nothing, when it names none. */
export async function tweakerOf(files: Map<string, string>): Promise<{ name: string; text: string } | undefined> {
  const about = files.get('fabric.mod.json');
  // A fabric.mod.json that can't be read is the build's to complain about.
  const named = about && (await readFile(about, 'utf8').then((json) => (JSON.parse(json) as { accessWidener?: unknown } | null)?.accessWidener).catch(() => undefined));
  if (typeof named !== 'string' || !files.has(named)) return undefined;
  return { name: named, text: await readFile(files.get(named)!, 'utf8') };
}
