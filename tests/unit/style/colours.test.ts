import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Light and dark themes (technical plan 4.6): the stylesheets use Obsidian's colour variables only, so a theme can change every
 * colour. The branch palette defaults live in `src/settings/types.ts` and reach the page through `--mgit-branch-colour`; main's
 * neutral colour is `--mgit-main-colour` (a variable that points at `--text-faint`). Neither is a literal in the CSS. A literal that
 * is really needed goes in the list below with the reason.
 */
const ALLOWED_LITERALS: readonly string[] = [];

const STYLE_DIR = join(import.meta.dirname, '..', '..', '..', 'src', 'style');

const NAMED_COLOURS = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral ' +
    'cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange ' +
    'darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey ' +
    'dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ' +
    'ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink ' +
    'lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine ' +
    'mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose ' +
    'moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru ' +
    'pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue ' +
    'slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen'
  ).split(' '),
);

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? cssFiles(join(dir, entry.name)) : entry.name.endsWith('.css') ? [join(dir, entry.name)] : []));
}

/** The declarations of a stylesheet whose value holds a colour that is not a variable: hex, a colour function or a colour name. */
export function findLiteralColours(css: string): string[] {
  const found: string[] = [];
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, property, rawValue] of withoutComments.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)(?=[;}])/g)) {
    // `var(--name)` without a fallback is the way to use a colour. A fallback is a literal and is looked at.
    const value = (rawValue ?? '').replace(/var\(\s*--[\w-]+\s*\)/g, '').trim();
    const words = value.split(/[^a-zA-Z-]+/).filter(Boolean);
    const literal =
      /#[0-9a-fA-F]{3,8}\b/.test(value) || /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/.test(value) || words.some((word) => NAMED_COLOURS.has(word.toLowerCase()));
    if (literal && !ALLOWED_LITERALS.includes(value)) found.push(`${property ?? ''}: ${value}`);
  }
  return found;
}

describe('stylesheets (technical plan 4.6)', () => {
  it('use Obsidian colour variables only: no hex, rgb, hsl or named colour in src/style', () => {
    const problems = cssFiles(STYLE_DIR).flatMap((file) => findLiteralColours(readFileSync(file, 'utf8')).map((found) => `${file.slice(STYLE_DIR.length + 1)}: ${found}`));
    expect(problems).toEqual([]);

    // The check has to see what it is looking for, and leave variables, mixes of variables and property names such as `white-space` alone.
    expect(findLiteralColours('.a { color: #fff; border-color: rgb(0 0 0 / 50%); background: var(--x, red); fill: Teal; }')).toHaveLength(4);
    expect(findLiteralColours('.a { white-space: nowrap; color: var(--text-muted); background: color-mix(in srgb, var(--color-red) 20%, transparent); }')).toEqual([]);
  });
});
