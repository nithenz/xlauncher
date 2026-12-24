/**
 * Reads a compiled Java class and writes down what it offers: what it extends, and its fields,
 * constructors and methods, the way its source declares them, without what is inside them.
 *
 * The AI in Studio looks classes of the game up with this before it uses them. What it remembers of
 * Minecraft can be of another version, and the compiler only says that a guess was wrong, not what
 * would have been right.
 */

const PUBLIC = 0x0001;
const PROTECTED = 0x0004;
const STATIC = 0x0008;
const FINAL = 0x0010;
const BRIDGE = 0x0040;
const VARARGS = 0x0080;
const INTERFACE = 0x0200;
const ABSTRACT = 0x0400;
const SYNTHETIC = 0x1000;
const ANNOTATION = 0x2000;
const ENUM = 0x4000;

const BASE: Record<string, string> = { B: 'byte', C: 'char', D: 'double', F: 'float', I: 'int', J: 'long', S: 'short', Z: 'boolean', V: 'void' };

type Constant = string | number | bigint | { tag: number; a: number; b: number } | undefined;

class Bytes {
  at = 0;
  constructor(readonly data: Buffer) {}
  u1 = () => this.data.readUInt8(this.at++);
  u2 = () => ((this.at += 2), this.data.readUInt16BE(this.at - 2));
  u4 = () => ((this.at += 4), this.data.readUInt32BE(this.at - 4));
  take = (length: number) => ((this.at += length), this.data.subarray(this.at - length, this.at));
}

/** Turns the names classes have inside a jar into the ones written in code, and keeps the full name of each one it met. */
class Names {
  readonly used = new Set<string>();
  short = (internal: string): string => {
    const full = internal.replaceAll('/', '.').replaceAll('$', '.');
    if (!full.startsWith('java.lang.') || full.lastIndexOf('.') > 9) this.used.add(full);
    return internal.slice(internal.lastIndexOf('/') + 1).replaceAll('$', '.');
  };
}

/** Reads the types of a field or method as the class file writes them, with or without generics. */
class Types {
  at = 0;
  constructor(readonly text: string, readonly names: Names) {}

  private until(stops: string): string {
    const from = this.at;
    while (this.at < this.text.length && !stops.includes(this.text[this.at]!)) this.at++;
    if (this.at >= this.text.length) throw new Error('cut off');
    return this.text.slice(from, this.at);
  }

  type(): string {
    const c = this.text[this.at++];
    if (c === undefined) throw new Error('cut off');
    if (c in BASE) return BASE[c]!;
    if (c === '[') return `${this.type()}[]`;
    if (c === 'T') {
      const name = this.until(';');
      this.at++;
      return name;
    }
    if (c !== 'L') throw new Error(`unknown type ${c}`);
    let internal = this.until('<;.');
    let out = this.names.short(internal);
    for (;;) {
      const next = this.text[this.at++];
      if (next === ';') return out;
      if (next === '<') {
        const args: string[] = [];
        while (this.text[this.at] !== '>') {
          const mark = this.text[this.at];
          if (mark === '*') {
            this.at++;
            args.push('?');
          } else if (mark === '+' || mark === '-') {
            this.at++;
            args.push(`? ${mark === '+' ? 'extends' : 'super'} ${this.type()}`);
          } else args.push(this.type());
        }
        this.at++;
        out += `<${args.join(', ')}>`;
      } else {
        // A class inside the one before, which may have type arguments of its own.
        const inner = this.until('<;.');
        internal += `$${inner}`;
        this.names.short(internal);
        out += `.${inner}`;
      }
    }
  }

  typeParameters(): string {
    if (this.text[this.at] !== '<') return '';
    this.at++;
    const all: string[] = [];
    while (this.text[this.at] !== '>') {
      const name = this.until(':');
      const bounds: string[] = [];
      while (this.text[this.at] === ':') {
        this.at++;
        // The first bound is left out when the parameter is only bounded by interfaces.
        if (this.text[this.at] !== ':') bounds.push(this.type());
      }
      const real = bounds.filter((bound) => bound !== 'Object');
      all.push(real.length ? `${name} extends ${real.join(' & ')}` : name);
    }
    this.at++;
    return `<${all.join(', ')}>`;
  }

  method(): { generics: string; params: string[]; result: string } {
    const generics = this.typeParameters();
    if (this.text[this.at++] !== '(') throw new Error('not a method');
    const params: string[] = [];
    while (this.text[this.at] !== ')') params.push(this.type());
    this.at++;
    return { generics, params, result: this.type() };
  }

  get done(): boolean {
    return this.at >= this.text.length;
  }
}

interface Member {
  access: number;
  name: string;
  descriptor: string;
  signature?: string;
  /** For a field that is a constant: its value. */
  value?: string;
  /** The names of a method's parameters, when the class file has them. */
  params?: string[];
}

export interface ClassOptions {
  /** Only the fields and methods whose line contains this, whatever the case. */
  find?: string;
  /** No more fields and methods than this. */
  limit?: number;
}

/** What a class offers to code outside of it, as text. Throws when the bytes aren't a class. */
export function describeClass(data: Buffer, { find, limit = 250 }: ClassOptions = {}): string {
  const bytes = new Bytes(data);
  if (data.length < 10 || bytes.u4() !== 0xcafebabe) throw new Error("This isn't a Java class.");
  bytes.at += 4;

  const pool: Constant[] = [undefined];
  for (let count = bytes.u2(); pool.length < count;) {
    const tag = bytes.u1();
    if (tag === 1) pool.push(bytes.take(bytes.u2()).toString('utf8'));
    else if (tag === 3) pool.push(bytes.take(4).readInt32BE(0));
    else if (tag === 4) pool.push(bytes.take(4).readFloatBE(0));
    else if (tag === 5) pool.push(bytes.take(8).readBigInt64BE(0), undefined);
    else if (tag === 6) pool.push(bytes.take(8).readDoubleBE(0), undefined);
    else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) pool.push({ tag, a: bytes.u2(), b: 0 });
    else if (tag === 15) pool.push({ tag, a: bytes.u1(), b: bytes.u2() });
    else if ((tag >= 9 && tag <= 12) || tag === 17 || tag === 18) pool.push({ tag, a: bytes.u2(), b: bytes.u2() });
    else throw new Error("This class can't be read.");
  }
  const text = (index: number): string => {
    const entry = pool[index];
    if (typeof entry !== 'string') throw new Error("This class can't be read.");
    return entry;
  };
  const className = (index: number): string => {
    const entry = pool[index];
    if (typeof entry !== 'object' || entry.tag !== 7) throw new Error("This class can't be read.");
    return text(entry.a);
  };
  const constant = (index: number): string | undefined => {
    const entry = pool[index];
    if (typeof entry === 'number' || typeof entry === 'bigint') return String(entry);
    return typeof entry === 'object' && entry.tag === 8 ? JSON.stringify(text(entry.a)) : undefined;
  };

  const access = bytes.u2();
  const self = className(bytes.u2());
  const superIndex = bytes.u2();
  const parent = superIndex ? className(superIndex) : undefined;
  const interfaces = Array.from({ length: bytes.u2() }, () => className(bytes.u2()));

  /** Reads a list of attributes and hands each one that is asked for to its reader. */
  const attributes = (readers: Record<string, (from: Bytes) => void>) => {
    for (let count = bytes.u2(); count > 0; count--) {
      const name = text(bytes.u2());
      const body = bytes.take(bytes.u4());
      readers[name]?.(new Bytes(body));
    }
  };

  const members = (isMethod: boolean): Member[] =>
    Array.from({ length: bytes.u2() }, () => {
      const member: Member = { access: bytes.u2(), name: text(bytes.u2()), descriptor: text(bytes.u2()) };
      /** Where a method keeps each of its parameters, from which their names can be found. */
      const slots: number[] = [];
      if (isMethod) {
        let slot = member.access & STATIC ? 0 : 1;
        const types = new Types(member.descriptor, new Names());
        for (const type of types.method().params) {
          slots.push(slot);
          slot += type === 'long' || type === 'double' ? 2 : 1;
        }
      }
      attributes({
        Signature: (from) => (member.signature = text(from.u2())),
        ConstantValue: (from) => (member.value = constant(from.u2())),
        MethodParameters: (from) => {
          const names = Array.from({ length: from.u1() }, () => {
            const index = from.u2();
            from.u2();
            return index ? text(index) : '';
          });
          if (names.length === slots.length && names.every(Boolean)) member.params = names;
        },
        Code: (from) => {
          // Past the sizes, the instructions and the list of what catches what.
          from.at += 4;
          const instructions = from.u4();
          from.at += instructions;
          const catches = from.u2();
          from.at += catches * 8;
          for (let count = from.u2(); count > 0; count--) {
            const name = text(from.u2());
            const body = new Bytes(from.take(from.u4()));
            if (name !== 'LocalVariableTable' || member.params) continue;
            const found = new Map<number, string>();
            for (let entries = body.u2(); entries > 0; entries--) {
              const start = body.u2();
              body.u2();
              const local = text(body.u2());
              body.u2();
              const index = body.u2();
              // A parameter is there from the first instruction on.
              if (start === 0 && !found.has(index)) found.set(index, local);
            }
            const names = slots.map((slot) => found.get(slot) ?? '');
            if (names.every(Boolean)) member.params = names;
          }
        },
      });
      return member;
    });

  const fields = members(false);
  const methods = members(true);
  let classSignature: string | undefined;
  const inside: string[] = [];
  attributes({
    Signature: (from) => (classSignature = text(from.u2())),
    InnerClasses: (from) => {
      for (let count = from.u2(); count > 0; count--) {
        const [inner, outer, name, flags] = [from.u2(), from.u2(), from.u2(), from.u2()];
        if (outer && name && className(outer) === self && flags & (PUBLIC | PROTECTED)) inside.push(className(inner));
      }
    },
  });

  const names = new Names();
  const visible = (member: Member) => (member.access & (PUBLIC | PROTECTED)) !== 0 && !(member.access & SYNTHETIC);
  const words = (flags: number, ...more: (string | false)[]) =>
    [flags & PUBLIC ? 'public' : flags & PROTECTED ? 'protected' : '', ...more].filter(Boolean).join(' ');
  /** The types as the source wrote them, with generics, or as the class file has them when it doesn't say. */
  const typed = <T>(member: { signature?: string; descriptor: string }, read: (types: Types) => T): T => {
    if (member.signature) {
      try {
        return read(new Types(member.signature, names));
      } catch {
        // Falls back to what is left of the types after compiling.
      }
    }
    return read(new Types(member.descriptor, names));
  };

  const isInterface = (access & INTERFACE) !== 0;
  const shortSelf = names.short(self);
  const simple = shortSelf.slice(shortSelf.lastIndexOf('.') + 1);
  let heading: string;
  {
    const kind = access & ANNOTATION ? '@interface' : isInterface ? 'interface' : access & ENUM ? 'enum' : parent === 'java/lang/Record' ? 'record' : 'class';
    let generics = '';
    let parentText = parent && !['java/lang/Object', 'java/lang/Enum', 'java/lang/Record'].includes(parent) ? names.short(parent) : '';
    let interfaceTexts = interfaces.map(names.short);
    if (classSignature) {
      try {
        const types = new Types(classSignature, names);
        generics = types.typeParameters();
        const supers: string[] = [];
        while (!types.done) supers.push(types.type());
        if (parentText) parentText = supers[0] ?? parentText;
        interfaceTexts = supers.slice(1).length === interfaces.length ? supers.slice(1) : interfaceTexts;
      } catch {
        // The plain names are right too.
      }
    }
    const shown = kind === 'class' ? words(access, !!(access & ABSTRACT) && 'abstract', !!(access & FINAL) && 'final') : words(access);
    heading = [
      shown, kind, `${shortSelf}${generics}`,
      parentText && `extends ${parentText}`,
      interfaceTexts.length && `${isInterface ? 'extends' : 'implements'} ${interfaceTexts.join(', ')}`,
    ].filter(Boolean).join(' ');
  }

  const lines: string[] = [];
  const constants = fields.filter((field) => field.access & ENUM).map((field) => field.name);
  for (const field of fields.filter((f) => visible(f) && !(f.access & ENUM))) {
    const type = typed(field, (types) => types.type());
    lines.push(`${words(field.access, !!(field.access & STATIC) && 'static', !!(field.access & FINAL) && 'final')} ${type} ${field.name}${field.value === undefined ? '' : ` = ${field.value}`};`);
  }
  for (const method of methods.filter((m) => visible(m) && !(m.access & BRIDGE) && m.name !== '<clinit>')) {
    const { generics, params, result } = typed(method, (types) => types.method());
    // The class file of an inner class or an enum lists parameters the source doesn't have, so the names only fit when the counts do.
    const named = method.params?.length === params.length ? method.params : undefined;
    const list = params.map((type, i) => {
      const last = i === params.length - 1 && method.access & VARARGS && type.endsWith('[]');
      return `${last ? `${type.slice(0, -2)}...` : type}${named ? ` ${named[i]}` : ''}`;
    }).join(', ');
    const flags = words(
      method.access, !!(method.access & STATIC) && 'static',
      !!(method.access & ABSTRACT) && !isInterface && 'abstract',
      isInterface && !(method.access & (ABSTRACT | STATIC)) && 'default',
      !!(method.access & FINAL) && 'final',
    );
    const what = method.name === '<init>' ? simple : `${result} ${method.name}`;
    lines.push(`${flags}${generics ? ` ${generics}` : ''} ${what}(${list});`);
  }

  const wanted = find?.trim().toLowerCase();
  const matching = wanted ? lines.filter((line) => line.toLowerCase().includes(wanted)) : lines;
  const shown = matching.slice(0, limit);
  const full = [...names.used].filter((name) => name !== self.replaceAll('/', '.').replaceAll('$', '.')).sort();
  return [
    `// ${self.replaceAll('/', '.')}`,
    `${heading} {`,
    ...(constants.length ? [`  ${constants.slice(0, 200).join(', ')}${constants.length > 200 ? `, … ${constants.length - 200} more` : ''};`] : []),
    ...shown.map((line) => `  ${line}`),
    ...(wanted && !matching.length ? [`  // Nothing in it has "${find!.trim()}" in its line. It has ${lines.length} fields and methods that code outside of it can use.`] : []),
    ...(matching.length > shown.length ? [`  // … and ${matching.length - shown.length} more. Say what to find to see only those.`] : []),
    ...(wanted && matching.length ? [`  // ${matching.length} of ${lines.length} fields and methods have "${find!.trim()}" in their line.`] : []),
    '}',
    ...(inside.length ? [`// Classes inside it: ${inside.map((name) => name.replaceAll('/', '.')).join(', ')}`] : []),
    ...(full.length ? [`// Full names: ${full.join(', ')}`] : []),
  ].join('\n');
}
