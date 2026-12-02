/**
 * A tiny, safe maths language for skill YAML: numbers, + - * / %, brackets,
 * comparisons (< <= > >= == !=, giving 1 or 0), names (`level`, `stat.strength`)
 * and a few functions (min, max, floor, ceil, round, abs, log2, if). No eval, nothing
 * else reachable.
 */

export type Vars = (name: string) => number | undefined;

type Tok = { k: 'num'; v: number } | { k: 'name'; v: string } | { k: 'op'; v: string };

const FUNCS: Record<string, (...a: number[]) => number> = {
  min: Math.min,
  max: Math.max,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  abs: Math.abs,
  if: (c, a, b) => (c ? a : b ?? 0),
  log2: Math.log2,
};

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      const m = /^[0-9]*\.?[0-9]+|^[0-9]+/.exec(src.slice(i))!;
      out.push({ k: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const m = /^[a-zA-Z_][a-zA-Z0-9_.]*/.exec(src.slice(i))!;
      out.push({ k: 'name', v: m[0].toLowerCase() });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '==' || two === '!=') { out.push({ k: 'op', v: two }); i += 2; continue; }
    if ('+-*/%(),<>'.includes(ch)) { out.push({ k: 'op', v: ch }); i++; continue; }
    throw new Error(`Unexpected "${ch}" in "${src}".`);
  }
  return out;
}

type Node =
  | { t: 'num'; v: number }
  | { t: 'var'; name: string }
  | { t: 'neg'; a: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'call'; fn: string; args: Node[] };

/** Parse an expression once; evaluate it many times. Throws with a readable message. */
export function parseExpr(src: string): Node {
  const toks = tokenize(String(src));
  let pos = 0;
  const peek = () => toks[pos];
  const isOp = (v: string) => peek()?.k === 'op' && peek()!.v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new Error(`Expected "${v}" in "${src}".`);
    pos++;
  };

  function primary(): Node {
    const tk = toks[pos++];
    if (!tk) throw new Error(`"${src}" ends too early.`);
    if (tk.k === 'num') return { t: 'num', v: tk.v };
    if (tk.k === 'op' && tk.v === '(') { const e = compare(); expect(')'); return e; }
    if (tk.k === 'op' && tk.v === '-') return { t: 'neg', a: primary() };
    if (tk.k === 'name') {
      if (isOp('(')) {
        if (!FUNCS[tk.v]) throw new Error(`Unknown function "${tk.v}" in "${src}".`);
        pos++;
        const args: Node[] = [];
        if (!isOp(')')) {
          args.push(compare());
          while (isOp(',')) { pos++; args.push(compare()); }
        }
        expect(')');
        return { t: 'call', fn: tk.v, args };
      }
      return { t: 'var', name: tk.v };
    }
    throw new Error(`Unexpected "${tk.v}" in "${src}".`);
  }
  function product(): Node {
    let a = primary();
    while (isOp('*') || isOp('/') || isOp('%')) { const op = toks[pos++].v as string; a = { t: 'bin', op, a, b: primary() }; }
    return a;
  }
  function sum(): Node {
    let a = product();
    while (isOp('+') || isOp('-')) { const op = toks[pos++].v as string; a = { t: 'bin', op, a, b: product() }; }
    return a;
  }

  function compare(): Node {
    let a = sum();
    while (['<', '>', '<=', '>=', '==', '!='].some(isOp)) { const op = toks[pos++].v as string; a = { t: 'bin', op, a, b: sum() }; }
    return a;
  }

  const root = compare();
  if (pos < toks.length) throw new Error(`Unexpected "${(toks[pos] as Tok).v}" in "${src}".`);
  return root;
}

/** Every name an expression reads, so the editor can warn about typos on save. */
export function namesIn(node: Node): string[] {
  switch (node.t) {
    case 'num': return [];
    case 'var': return [node.name];
    case 'neg': return namesIn(node.a);
    case 'bin': return [...namesIn(node.a), ...namesIn(node.b)];
    case 'call': return node.args.flatMap(namesIn);
  }
}

export function evalNode(node: Node, vars: Vars): number {
  switch (node.t) {
    case 'num': return node.v;
    case 'var': {
      const v = vars(node.name);
      if (v === undefined) throw new Error(`Unknown name "${node.name}".`);
      return v;
    }
    case 'neg': return -evalNode(node.a, vars);
    case 'bin': {
      const a = evalNode(node.a, vars);
      const b = evalNode(node.b, vars);
      if (node.op === '+') return a + b;
      if (node.op === '-') return a - b;
      if (node.op === '*') return a * b;
      if (node.op === '/') return b === 0 ? 0 : a / b;
      if (node.op === '%') return b === 0 ? 0 : a % b;
      if (node.op === '<') return a < b ? 1 : 0;
      if (node.op === '>') return a > b ? 1 : 0;
      if (node.op === '<=') return a <= b ? 1 : 0;
      if (node.op === '>=') return a >= b ? 1 : 0;
      if (node.op === '==') return a === b ? 1 : 0;
      return a !== b ? 1 : 0;
    }
    case 'call': return FUNCS[node.fn](...node.args.map(a => evalNode(a, vars)));
  }
}

/** Parse and evaluate in one go. Plain numbers pass straight through. */
export function evalExpr(src: string | number, vars: Vars): number {
  if (typeof src === 'number') return src;
  return evalNode(parseExpr(src), vars);
}

/** Dice like "2d6", "{level}d6" or "{stat.strength}d{level}+2": braces are expressions. */
export function parseDice(src: string): { count: Node; sides: Node; bonus: Node } {
  const s = String(src).trim();
  // Split on the "d" that sits outside any braces.
  let depth = 0;
  let at = -1;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}') depth--;
    else if (depth === 0 && (s[i] === 'd' || s[i] === 'D')) { at = i; break; }
  }
  if (at < 0) throw new Error(`"${src}" isn't dice. Write it like 2d6 or {level}d6.`);
  const unbrace = (x: string) => x.trim().replace(/\{([^}]*)\}/g, '($1)') || '1';
  const left = unbrace(s.slice(0, at));
  let right = s.slice(at + 1);
  // A trailing +N / -N outside braces is a flat bonus.
  let bonus = '0';
  depth = 0;
  for (let i = 0; i < right.length; i++) {
    if (right[i] === '{') depth++;
    else if (right[i] === '}') depth--;
    else if (depth === 0 && (right[i] === '+' || right[i] === '-') && i > 0) {
      bonus = unbrace(right.slice(i).replace(/^\+/, ''));
      right = right.slice(0, i);
      break;
    }
  }
  return { count: parseExpr(left), sides: parseExpr(unbrace(right)), bonus: parseExpr(bonus) };
}
