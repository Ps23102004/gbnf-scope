// Rule to railroad diagram.
import rd from 'railroad-diagrams/railroad.js';
import { charSetLabel } from '../core/matcher';
import { showChar } from '../core/types';
import type { Alt, Item, Rule, Seq } from '../core/types';

type Node = Parameters<typeof rd.Sequence>[number];

const quote = (chars: number[]): string =>
  '"' + chars.map((c) => (c === 34 ? '\\"' : c === 92 ? '\\\\' : showChar(c))).join('') + '"';

/** id of the HTML element that holds the diagram of a rule (rule names only contain letters, digits and "-") */
export const ruleId = (name: string): string => 'rule-' + name;

function countLabel(min: number, max: number | null): string {
  if (max === null) return min + ' or more times';
  if (min === max) return min === 1 ? 'once' : 'exactly ' + min + ' times';
  return min + ' to ' + max + ' times';
}

function item(it: Item): Node {
  switch (it.kind) {
    case 'lit': return it.chars.length === 0 ? rd.Skip() : rd.Terminal(quote(it.chars), { cls: 'lit' });
    case 'class': return rd.Terminal(charSetLabel(it.ranges, it.negated), { cls: 'class' });
    case 'any': return rd.Terminal('any character', { cls: 'class' });
    case 'ref': return rd.NonTerminal(it.name, { href: '#' + ruleId(it.name), title: 'go to rule ' + it.name });
    case 'token': return rd.Terminal((it.negated ? '!' : '') + it.text, { cls: 'token', title: 'tokens are unsupported in gbnf-scope' });
    case 'group': return alt(it.body);
    case 'repeat': {
      const x = item(it.item);
      if (it.min === 0 && it.max === 1) return rd.Optional(x);
      if (it.min === 0 && it.max === null) return rd.ZeroOrMore(x);
      if (it.min === 1 && it.max === null) return rd.OneOrMore(x);
      if (it.max === 0) return rd.Skip();
      return rd.Group(x, rd.Comment(countLabel(it.min, it.max)));
    }
  }
}

function seq(s: Seq): Node {
  if (s.items.length === 0) return rd.Skip();
  return s.items.length === 1 ? item(s.items[0]!) : rd.Sequence(...s.items.map(item));
}

function alt(a: Alt): Node {
  return a.alts.length === 1 ? seq(a.alts[0]!) : rd.Choice(0, ...a.alts.map(seq));
}

/** SVG element for one rule. The library builds it with DOM calls, so grammar text is never parsed as markup. */
export function ruleSvg(rule: Rule): SVGElement {
  return rd.Diagram(alt(rule.body)).toSVG();
}

/** Same diagram as SVG text (the library escapes grammar text); handy outside a browser. */
export function ruleSvgText(rule: Rule): string {
  return rd.Diagram(alt(rule.body)).toString();
}
