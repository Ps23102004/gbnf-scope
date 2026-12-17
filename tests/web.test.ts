// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { ruleSvgText } from '../src/web/diagram';
import { parse } from '../src/core/parser';

const $ = <T extends Element = HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
function type(id: string, value: string): void {
  const box = document.getElementById(id) as HTMLTextAreaElement;
  box.value = value;
  box.dispatchEvent(new Event('input', { bubbles: true }));
}

let web: typeof import('../src/web/main');
beforeAll(async () => {
  document.body.innerHTML = '<div id="app"></div>';
  web = await import('../src/web/main');
});

describe('page module', () => {
  it('mounts with an example loaded and diagrams drawn', () => {
    expect($('h1').textContent).toBe('gbnf-scope');
    expect((document.getElementById('grammar') as HTMLTextAreaElement).value).toContain('root');
    expect(document.querySelectorAll('#diagrams svg.railroad-diagram').length).toBeGreaterThanOrEqual(7);
    expect($('#diagnostics').textContent).toContain('Grammar OK');
  });

  it('shows the failure offset, the highlighted character and the expected set', () => {
    type('grammar', 'root ::= "[" num ("," num)* "]"\nnum ::= [0-9]+\n');
    type('text', '[1,2,]');
    const v = $('#verdict');
    expect(v.getAttribute('data-status')).toBe('rejected');
    expect(v.getAttribute('data-offset')).toBe('5');
    expect(v.textContent).toContain('Rejected at offset 5');
    expect($('#verdict mark').textContent).toBe(']');
    const expected = [...document.querySelectorAll('#verdict .expected code')].map((c) => c.textContent);
    expect(expected).toEqual(['[0-9]']);
    expect(v.textContent).toContain('num');
  });

  it('reports incomplete and accepted', () => {
    type('text', '[1,2');
    expect($('#verdict').getAttribute('data-status')).toBe('incomplete');
    expect($('#verdict').getAttribute('data-offset')).toBe('4');
    type('text', '[1,2]');
    expect($('#verdict').getAttribute('data-status')).toBe('accepted');
  });

  it('shows diagnostics with line and column and withholds the verdict on errors', () => {
    type('grammar', 'root ::= expr\nexpr ::= expr "+" "1" | "1"\n');
    type('text', '1+1');
    const li = $('#diagnostics li.error');
    expect(li.textContent).toContain('line 2, col 1');
    expect(li.textContent).toContain('left recursion: expr -> expr');
    expect($('#verdict').getAttribute('data-status')).toBeNull();
    expect($('#verdict').textContent).toContain('Fix the grammar errors');
  });

  it('shows the compiled-size limit as an error diagnostic and keeps the page working', () => {
    type('grammar', 'root ::= "' + 'a'.repeat(500) + '"{2000}\n');
    type('text', 'a');
    expect($('#diagnostics li.error').getAttribute('data-kind')).toBe('too-large');
    expect($('#verdict').textContent).toContain('Fix the grammar errors');
  });

  it('shows a syntax error on the right line', () => {
    type('grammar', 'root ::= "a"\nbad = "b"\n');
    expect($('#diagnostics li.error').textContent).toContain('line 2');
  });

  it('draws one diagram per rule with clickable references', () => {
    type('grammar', 'root ::= item+\nitem ::= "x" | [0-9]{2,3}\n');
    const sections = [...document.querySelectorAll('#diagrams section.rule h3')].map((h) => h.id);
    expect(sections).toEqual(['rule-root', 'rule-item']);
    const link = document.querySelector('#diagrams a');
    expect(link?.getAttribute('href') ?? link?.getAttribute('xlink:href')).toBe('#rule-item');
  });

  it('generates samples that can be clicked into the test box', () => {
    type('grammar', 'root ::= [a-c]{3}\n');
    ($('#generate') as HTMLButtonElement).click();
    const buttons = document.querySelectorAll<HTMLButtonElement>('#samples button');
    expect(buttons).toHaveLength(5);
    buttons[0]!.click();
    expect((document.getElementById('text') as HTMLTextAreaElement).value).toMatch(/^[a-c]{3}$/);
    expect($('#verdict').getAttribute('data-status')).toBe('accepted');
  });

  it('keeps the state in the URL hash and can read it back', () => {
    type('grammar', 'root ::= "a" | "b"');
    type('text', 'c');
    const hash = location.hash;
    expect(web.decodeState(hash)).toEqual({ grammar: 'root ::= "a" | "b"', text: 'c' });
    expect(web.decodeState('#nothing')).toBeNull();
  });

  it('example dropdown loads a grammar and its test string', () => {
    const select = $<HTMLSelectElement>('#examples');
    expect(select.options.length).toBe(web.EXAMPLES.length + 1);
    select.value = '1';
    select.dispatchEvent(new Event('change'));
    expect((document.getElementById('grammar') as HTMLTextAreaElement).value).toBe(web.EXAMPLES[1]!.grammar);
  });

  it('never turns grammar text into markup', () => {
    type('grammar', 'root ::= "<img src=x onerror=alert(1)>" [<script>] <b>\n');
    type('text', '<img src=x onerror=alert(1)>');
    expect(document.querySelector('img, script, [onerror]')).toBeNull();
    expect($('#diagrams').textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('diagram text', () => {
  it('escapes grammar text in SVG markup', () => {
    const svg = ruleSvgText(parse('root ::= "<img onerror=x>" [&"]\n').rules[0]!);
    expect(svg).not.toContain('<img');
    expect(svg).toContain('&lt;img');
  });
});
