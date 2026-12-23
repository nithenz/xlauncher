import type { LogLevel, LogLine } from '@shared/types';

const LEVELS: Record<string, LogLevel> = {
  TRACE: 'DEBUG', DEBUG: 'DEBUG', INFO: 'INFO', WARN: 'WARN', WARNING: 'WARN',
  ERROR: 'ERROR', FATAL: 'ERROR', SEVERE: 'ERROR',
  FINEST: 'DEBUG', FINER: 'DEBUG', FINE: 'DEBUG', CONFIG: 'DEBUG',
};

const clock = (ms: number) => {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
};

const unescape = (s: string) =>
  s.replace(/&(lt|gt|quot|apos|amp);/g, (_, n: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]!);

const cdata = (event: string, tag: string) =>
  new RegExp(`<log4j:${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></log4j:${tag}>`)
    .exec(event)?.[1]
    ?.replaceAll(']]]]><![CDATA[>', ']]>')
    .trimEnd() ?? '';

const PLAIN = /^\[(?:\d+\w+\d* )?(\d\d:\d\d:\d\d)(?:\.\d+)?\] \[[^\]]*?\/?([A-Z]+)\](?: \[[^\]]*\])?:? ?(.*)$/;

/** How servers before 1.7 write: "2013-07-08 19:02:11 [INFO] text". Forge puts "[Minecraft-Server]" in front of what the game says. */
const OLD = /^\d{4}-\d\d-\d\d (\d\d:\d\d:\d\d) \[([A-Z]+)\] ?(?:\[Minecraft-Server\] )?(.*)$/;

/** Libraries that write past Minecraft's own log mark their lines themselves: "[mvk-warn] ..." or "WARNING: ...". */
const TAGGED = /^(?:\[\w+-([a-z]+)\]|([A-Z]+):) /;

/** Reads a line in the "[19:02:11] [Render thread/INFO]: text" form that log files use. */
export function parsePlain(line: string, previous?: LogLine): LogLine {
  const match = PLAIN.exec(line) ?? OLD.exec(line);
  if (match && LEVELS[match[2]!]) return { time: match[1]!, level: LEVELS[match[2]!]!, text: match[3]! };
  const tag = TAGGED.exec(line);
  const tagged = tag && LEVELS[(tag[1] ?? tag[2]!).toUpperCase()];
  if (tagged) return { time: '', level: tagged, text: line };
  // Stack traces and other continuation lines belong to whatever came before them.
  const trace = /^(\s+at |\s*\.\.\. \d+ more|Caused by: |[\w.$]+(Exception|Error)(:|$))/.test(line);
  return { time: '', level: trace ? (previous?.level ?? 'ERROR') : 'INFO', text: line };
}

/** Splits the game's output into lines. Newer versions write XML events, older ones plain text. */
export class LogReader {
  private buffer = '';
  private last?: LogLine;

  constructor(private readonly emit: (line: LogLine) => void) {}

  private push(line: LogLine) {
    this.last = line;
    this.emit(line);
  }

  write(chunk: string) {
    this.buffer += chunk;
    for (;;) {
      const start = this.buffer.indexOf('<log4j:Event');
      const newline = this.buffer.indexOf('\n');
      if (start !== -1 && (newline === -1 || start < newline)) {
        const end = this.buffer.indexOf('</log4j:Event>', start);
        if (end === -1) return;
        this.event(this.buffer.slice(start, end));
        this.buffer = this.buffer.slice(end + '</log4j:Event>'.length);
      } else if (newline !== -1) {
        this.plain(this.buffer.slice(0, newline));
        this.buffer = this.buffer.slice(newline + 1);
      } else return;
    }
  }

  end() {
    this.plain(this.buffer);
    this.buffer = '';
  }

  private plain(line: string) {
    const text = line.replace(/\r$/, '');
    if (text.trim()) this.push(parsePlain(text, this.last));
  }

  private event(xml: string) {
    const attribute = (name: string) => unescape(new RegExp(`${name}="([^"]*)"`).exec(xml)?.[1] ?? '');
    const level = LEVELS[attribute('level')] ?? 'INFO';
    const time = clock(Number(attribute('timestamp')) || Date.now());
    for (const text of cdata(xml, 'Message').split(/\r?\n/)) this.push({ time, level, text });
    const thrown = cdata(xml, 'Throwable');
    if (thrown) for (const text of thrown.split(/\r?\n/)) this.push({ time: '', level, text });
  }
}
