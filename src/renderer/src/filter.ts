export interface Choice<T extends string = string> {
  value: T;
  label: string;
  /** Shown dimmed after the label. A search doesn't look here. */
  note?: string;
  /** More words to find it by. */
  keywords?: string;
  /** Choices of one group come after each other, under its name. */
  group?: string;
  /** A part of the group, with its own heading while nothing is searched for. Its choices come after each other too. */
  part?: string;
}

/** The starred choices as a part of their own, in the order of the list. */
export const starredPart = <T extends string>(choices: Choice<T>[], starred: string[]): Choice<T>[] =>
  choices.filter((c) => starred.includes(c.value)).map((c) => ({ ...c, part: 'Starred' }));

/** Whether a word is in a text. A number has to begin where it does there, so "1.1" is not in "1.21.1". */
function contains(text: string, word: string): boolean {
  const digit = /^\d/;
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    if (!at || !digit.test(word) || !digit.test(text[at - 1]!)) return true;
  }
  return false;
}

/** How well a choice fits: 0 is exactly what was typed, 1 starts with it, 2 has it somewhere. */
function fit(choice: Choice, query: string, words: string[]): number | undefined {
  const label = choice.label.toLowerCase();
  const text = `${label} ${choice.keywords?.toLowerCase() ?? ''}`;
  const groups = choice.group?.toLowerCase().split(' ') ?? [];
  // The start of a group's name counts too, so "beta 1.7" finds b1.7. Shorter words would match by accident.
  const has = (word: string) => contains(text, word) || (word.length > 2 && groups.some((g) => g.startsWith(word)));
  if (!words.every(has)) return undefined;
  return label === query ? 0 : label.startsWith(query) ? 1 : 2;
}

/**
 * The choices that have every typed word. Groups keep their order. In each, the best fit comes first and the rest stay
 * as they were, so "1.21" is above "1.21.11".
 */
export function filterChoices<T extends string>(choices: Choice<T>[], typed: string): Choice<T>[] {
  const query = typed.trim().toLowerCase();
  if (!query) return choices;
  const words = query.split(/\s+/);
  const groups = [...new Set(choices.map((c) => c.group))];
  return choices
    .flatMap((choice) => {
      const rank = fit(choice, query, words);
      return rank === undefined ? [] : [{ choice, rank, group: groups.indexOf(choice.group) }];
    })
    .sort((a, b) => a.group - b.group || a.rank - b.rank)
    .map(({ choice }) => choice);
}
