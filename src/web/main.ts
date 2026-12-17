// Single page UI for gbnf-scope. No framework: a handful of DOM nodes, all text set through textContent
// (grammars arrive in shared links, so nothing from the grammar or test string is ever parsed as HTML).
import { hasErrors, lint } from '../core/lint';
import { check, match } from '../core/matcher';
import type { MatchResult } from '../core/matcher';
import { parse } from '../core/parser';
import { generate } from '../core/sample';
import { quoteChar } from '../core/types';
import type { Diagnostic, Grammar } from '../core/types';
import { ruleId, ruleSvg } from './diagram';
import './style.css';

interface Example {
  name: string;
  grammar: string;
  text: string;
}

const raw = import.meta.glob('../../fixtures/llama.cpp/*.gbnf', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const sampleText: Record<string, string> = {
  json: '{"name": "gbnf-scope", "tags": [1, 2,]}',
  json_arr: '[\n1,\n2]',
  arithmetic: '1+2*(3-x)=y\n',
  list: '- one\n- two\n',
  chess: '1. e4 e5\n2. Nf3 Nc6\n',
  c: 'int main(){return 0;}',
  english: 'Hello, world!',
  japanese: 'こんにちは 世界',
};

export const EXAMPLES: Example[] = [
  ...Object.entries(raw)
    .map(([path, grammar]) => {
      const name = path.replace(/^.*\//, '').replace(/\.gbnf$/, '');
      return { name: name + '.gbnf (from llama.cpp)', grammar, text: sampleText[name] ?? '' };
    })
    .sort((a, b) => (a.name.startsWith('json.') ? -1 : b.name.startsWith('json.') ? 1 : a.name.localeCompare(b.name))),
  { name: 'left recursion (an error llama.cpp rejects)', grammar: 'root ::= expr\nexpr ::= expr "+" "1" | "1"\n', text: '1+1' },
];

// ---- URL hash state: #g=<grammar>&t=<test string>, both percent-encoded ----
export function encodeState(grammar: string, text: string): string {
  return new URLSearchParams({ g: grammar, t: text }).toString();
}
export function decodeState(hash: string): { grammar: string; text: string } | null {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const g = p.get('g');
  return g === null ? null : { grammar: g, text: p.get('t') ?? '' };
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};

/** Shows control characters visibly; keeps real newlines so multi-line text still wraps. */
const visible = (s: string): string => s.replace(/\n/g, '↵\n').replace(/\t/g, '→').replace(/\r/g, '⏎');

export function mount(root: HTMLElement): void {
  const select = el('select', { id: 'examples' });
  select.append(el('option', { value: '' }, 'Choose an example...'));
  EXAMPLES.forEach((ex, k) => select.append(el('option', { value: String(k) }, ex.name)));
  const grammarBox = el('textarea', { id: 'grammar', spellcheck: 'false', autocapitalize: 'off', rows: '14', 'aria-describedby': 'diagnostics' });
  const textBox = el('textarea', { id: 'text', spellcheck: 'false', rows: '4', 'aria-describedby': 'verdict' });
  const diagnostics = el('ul', { id: 'diagnostics', 'aria-live': 'polite', 'aria-label': 'Grammar diagnostics' });
  const verdict = el('div', { id: 'verdict', role: 'status' });
  const generateBtn = el('button', { id: 'generate', type: 'button' }, 'Generate samples');
  const samples = el('ol', { id: 'samples', 'aria-label': 'Generated samples' });
  const diagrams = el('div', { id: 'diagrams', 'aria-label': 'Railroad diagrams' });

  root.replaceChildren(
    el('header', {}, el('h1', {}, 'gbnf-scope'), el('p', { class: 'tag' }, 'Paste a llama.cpp GBNF grammar, see it as railroad diagrams, and find out exactly where a test string stops matching. Everything runs in your browser; the URL holds your grammar and test string, so it can be shared.'), el('label', { for: 'examples' }, 'Example: ', select)),
    el(
      'main',
      {},
      el('section', { class: 'left', 'aria-label': 'Editor' },
        el('label', { for: 'grammar' }, 'Grammar'), grammarBox, diagnostics,
        el('label', { for: 'text' }, 'Test string'), textBox, verdict,
        el('div', { class: 'row' }, generateBtn, el('span', { class: 'hint' }, 'random strings the grammar accepts; click one to test it')), samples),
      el('section', { class: 'right', 'aria-label': 'Diagrams' }, el('h2', {}, 'Rules'), diagrams),
    ),
  );

  const svgCache = new Map<string, SVGElement>();
  let grammar: Grammar = parse('');
  let seed = 1;

  function renderDiagnostics(list: Diagnostic[]): void {
    diagnostics.replaceChildren();
    if (list.length === 0) {
      diagnostics.append(el('li', { class: 'ok' }, 'Grammar OK: no errors or warnings.'));
      return;
    }
    for (const d of list) {
      const btn = el('button', { type: 'button', class: 'link', 'data-offset': String(d.span.start.offset) }, `line ${d.span.start.line}, col ${d.span.start.col}`);
      btn.addEventListener('click', () => {
        grammarBox.focus();
        grammarBox.setSelectionRange(d.span.start.offset, Math.max(d.span.end.offset, d.span.start.offset + 1));
      });
      diagnostics.append(el('li', { class: d.severity, 'data-kind': d.kind }, el('strong', {}, d.severity + ' '), btn, `: ${d.message} `, el('code', {}, d.kind)));
    }
  }

  function renderVerdict(r: MatchResult | null, text: string, list: Diagnostic[]): void {
    verdict.replaceChildren();
    verdict.removeAttribute('data-status');
    if (r === null) {
      verdict.append(el('p', { class: 'muted' }, hasErrors(list) ? 'Fix the grammar errors above to test a string.' : 'Type a test string.'));
      return;
    }
    verdict.setAttribute('data-status', r.status);
    verdict.setAttribute('data-offset', String(r.offset));
    const cps = Array.from(text);
    const head = (cls: string, msg: string) => el('p', { class: 'headline ' + cls }, msg);
    const preview = el('pre', { class: 'preview', 'aria-label': 'Test string with the verdict marked' });
    if (r.status === 'rejected') {
      preview.append(el('span', { class: 'good' }, visible(cps.slice(0, r.offset).join(''))), el('mark', { class: 'bad' }, visible(cps[r.offset] ?? '')), el('span', { class: 'rest' }, visible(cps.slice(r.offset + 1).join(''))));
      verdict.append(head('bad', `Rejected at offset ${r.offset} (code point ${r.offset + 1} of ${cps.length}): ${quoteChar(cps[r.offset] ?? '')} is not allowed here.`), preview);
    } else if (r.status === 'incomplete') {
      preview.append(el('span', { class: 'good' }, visible(text)), el('span', { class: 'cursor' }, '▍'));
      verdict.append(head('warn', `Incomplete: all ${cps.length} characters match, but the grammar expects more.`), preview);
    } else if (r.status === 'accepted') {
      preview.append(el('span', { class: 'good' }, visible(text)));
      verdict.append(head('ok', `Accepted: all ${cps.length} characters match.`), preview);
    } else {
      verdict.append(head('bad', 'Limit exceeded: ' + (r.message ?? '')));
      return;
    }
    if (r.expected.length > 0) {
      const ul = el('ul', { class: 'expected', 'aria-label': 'Expected next' });
      for (const x of r.expected) ul.append(el('li', {}, el('code', {}, x)));
      verdict.append(el('p', {}, r.status === 'rejected' ? 'Expected one of:' : 'The next character may be:'), ul);
    }
    if (r.context.length > 0) verdict.append(el('p', { class: 'muted' }, 'Inside: ', el('code', {}, r.context.join(' > ')), '. Rules expecting input here: ', el('code', {}, r.rules.join(', '))));
  }

  function renderDiagrams(g: Grammar): void {
    diagrams.replaceChildren();
    if (g.rules.length === 0) diagrams.append(el('p', { class: 'muted' }, 'No rules yet.'));
    for (const rule of g.rules) {
      const key = rule.name + '\0' + g.source.slice(rule.span.start.offset, rule.span.end.offset);
      let svg = svgCache.get(key);
      if (svg === undefined) {
        svg = ruleSvg(rule); // built with DOM calls (textContent / setAttribute), never parsed from markup
        if (svgCache.size > 500) svgCache.clear();
        svgCache.set(key, svg);
      }
      const holder = el('div', { class: 'svg' }, svg.cloneNode(true));
      diagrams.append(el('section', { class: 'rule' }, el('h3', { id: ruleId(rule.name), tabindex: '-1' }, rule.name), holder));
    }
  }

  function update(opts: { diagrams: boolean }): void {
    const source = grammarBox.value;
    const text = textBox.value;
    try {
      grammar = parse(source);
      const { diagnostics: list, compiled } = check(grammar);
      renderDiagnostics(list);
      if (opts.diagrams) renderDiagrams(grammar);
      renderVerdict(compiled ? match(compiled, text) : null, text, list);
    } catch (e) {
      // never let a hostile grammar (for example from a shared link) break the page
      verdict.replaceChildren(el('p', { class: 'headline bad' }, 'Internal error: ' + (e instanceof Error ? e.message : String(e))));
      verdict.setAttribute('data-status', 'error');
    }
    try {
      history.replaceState(null, '', '#' + encodeState(source, text));
    } catch {
      // some browsers rate-limit or reject replaceState; the page still works without a shareable URL
    }
  }

  function load(grammarText: string, text: string): void {
    grammarBox.value = grammarText;
    textBox.value = text;
    samples.replaceChildren();
    update({ diagrams: true });
  }

  grammarBox.addEventListener('input', () => update({ diagrams: true }));
  textBox.addEventListener('input', () => update({ diagrams: false }));
  select.addEventListener('change', () => {
    const ex = EXAMPLES[Number(select.value)];
    if (ex) load(ex.grammar, ex.text);
  });
  generateBtn.addEventListener('click', () => {
    samples.replaceChildren();
    const list = lint(grammar);
    if (hasErrors(list)) {
      samples.append(el('li', { class: 'muted' }, 'Fix the grammar errors first.'));
      return;
    }
    try {
      for (const s of generate(grammar, 5, { seed: seed++ })) {
        const b = el('button', { type: 'button', class: 'sample' }, visible(s) || '(empty string)');
        b.addEventListener('click', () => {
          textBox.value = s;
          update({ diagrams: false });
          textBox.focus();
        });
        samples.append(el('li', {}, b));
      }
    } catch (e) {
      samples.append(el('li', { class: 'muted' }, e instanceof Error ? e.message : String(e)));
    }
  });
  // clicking a rule reference scrolls to that rule (the URL hash is reserved for the state)
  diagrams.addEventListener('click', (ev) => {
    const a = (ev.target as Element).closest('a');
    const href = a?.getAttribute('href') ?? a?.getAttribute('xlink:href');
    if (!href) return;
    ev.preventDefault();
    const target = document.getElementById(href.replace(/^#/, ''));
    if (target) {
      target.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      target.focus({ preventScroll: true });
    }
  });
  window.addEventListener('hashchange', () => {
    const s = decodeState(location.hash);
    if (s && (s.grammar !== grammarBox.value || s.text !== textBox.value)) load(s.grammar, s.text);
  });

  const initial = decodeState(location.hash) ?? { grammar: EXAMPLES[0]!.grammar, text: EXAMPLES[0]!.text };
  load(initial.grammar, initial.text);
}

const app = document.getElementById('app');
if (app) mount(app);
