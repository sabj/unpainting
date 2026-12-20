import test from 'node:test';
import assert from 'node:assert/strict';
import { fibreThroat } from '../fibre-throat.mjs';
import { makePaper } from '../paper.mjs';
import { getAuxGpuDevice, destroyAuxGpuDevice } from './aux-device.mjs';
import { FIBRE_THROAT_WGSL } from './fibre-throat-wgsl.mjs';
import { fibreThroatGpu, encodeFibreThroatGpu, fibreThroatBufferSizes } from './fibre-throat-gpu.mjs';
import { makePaperGpu } from './paper-gpu.mjs';

const f64Scratch = new ArrayBuffer(8);
const f64View = new Float64Array(f64Scratch);
const f64Words = new Uint32Array(f64Scratch);
const f32Scratch = new ArrayBuffer(4);
const f32View = new Float32Array(f32Scratch);
const f32Words = new Uint32Array(f32Scratch);

function numToF64Bits(x) { f64View[0] = x; return { x: f64Words[0], y: f64Words[1] }; }
function f64BitsToNum(v) { f64Words[0] = v.x >>> 0; f64Words[1] = v.y >>> 0; return f64View[0]; }
function numToF32Bits(x) { f32View[0] = x; return f32Words[0]; }
function f32BitsToNum(b) { f32Words[0] = b >>> 0; return f32View[0]; }
function isNanF64Bits(v) { return (((v.y >>> 20) & 0x7ff) === 0x7ff) && (((v.y & 0xfffff) | v.x) !== 0); }
function isNanF32Bits(b) { return ((b & 0x7fffffff) > 0x7f800000); }

function assertBitEqual(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label}: length mismatch`);
  const a = new Uint32Array(actual.buffer, actual.byteOffset, actual.length);
  const e = new Uint32Array(expected.buffer, expected.byteOffset, expected.length);
  let diffs = 0;
  let first = null;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== e[i]) {
      diffs++;
      if (!first) first = { i, got: actual[i], exp: expected[i], gotHex: a[i].toString(16), expHex: e[i].toString(16) };
    }
  }
  assert.equal(diffs, 0, `${label}: ${diffs}/${a.length} values differ; first=${JSON.stringify(first)}`);
}

// ============================================================================
// Strict WGSL parser, static type checker, and mock GPUDevice for FIBRE_THROAT_WGSL.
// Compiles the ACTUAL exported FIBRE_THROAT_WGSL source string (no shadow copy),
// checks WGSL u32/i32 typing, shift bounds (< 32), buffer bounds, binding layouts,
// aliasing rules, and uniform alignment.
// ============================================================================

function compileStrictWgsl(source) {
  const clean = source.replace(/\/\/[^\n]*/g, '');
  const tokens = [];
  const re = /\s*(?:(0x[0-9a-fA-F]+[ui]?|\d+[ui]?)|(->|<<=|>>=|<<|>>|<=|>=|==|!=|&&|\|\||\+=|-=|\|=|\^=|\+\+)|([A-Za-z_]\w*)|([(){}[\],;:.@<>+\-*/%&|^!~=]))/gy;
  let pos = 0;
  while (pos < clean.length) {
    if (/^\s+$/.test(clean.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(clean);
    if (!m) throw new Error(`WGSL lex error near: ${clean.slice(pos, pos + 40)}`);
    pos = re.lastIndex;
    if (m[1]) tokens.push({ k: 'num', v: m[1] });
    else if (m[2]) tokens.push({ k: 'op', v: m[2] });
    else if (m[3]) tokens.push({ k: 'id', v: m[3] });
    else tokens.push({ k: 'op', v: m[4] });
  }
  let idx = 0;
  const peek = (o = 0) => tokens[idx + o];
  const next = () => tokens[idx++];
  const expect = v => {
    const t = next();
    if (!t || t.v !== v) throw new Error(`WGSL parse error: expected '${v}', got '${t?.v}' near ${tokens.slice(Math.max(0, idx - 5), idx + 5).map(x => x.v).join(' ')}`);
    return t;
  };
  const eat = v => (peek()?.v === v ? (idx++, true) : false);

  const expectGt = () => {
    const t = peek();
    if (t?.v === '>>') { tokens[idx] = { k: 'op', v: '>' }; return; }
    expect('>');
  };

  function parseType() {
    const id = next().v;
    if (id === 'vec2' || id === 'vec3' || id === 'array' || id === 'atomic') {
      expect('<');
      const inner = parseType();
      let len = null;
      if (eat(',')) len = Number(next().v.replace(/[ui]$/, ''));
      expectGt();
      return len !== null ? `${id}<${inner},${len}>` : `${id}<${inner}>`;
    }
    return id;
  }

  function parseAttrs() {
    const attrs = [];
    while (eat('@')) {
      const name = next().v;
      const args = [];
      if (eat('(')) {
        while (!eat(')')) { args.push(next().v); eat(','); }
      }
      attrs.push({ name, args });
    }
    return attrs;
  }

  function parseExpr(minPrec = 0) {
    let left = parseUnary();
    const precOf = op => ({
      '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5,
      '==': 6, '!=': 6, '<': 7, '<=': 7, '>': 7, '>=': 7,
      '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
    }[op] ?? -1);
    while (true) {
      const op = peek()?.v;
      const p = precOf(op);
      if (p < minPrec) break;
      next();
      const right = parseExpr(p + 1);
      left = { t: 'bin', op, left, right };
    }
    return left;
  }

  function parseUnary() {
    if (eat('-')) return { t: 'un', op: '-', arg: parseUnary() };
    if (eat('!')) return { t: 'un', op: '!', arg: parseUnary() };
    if (eat('&')) return { t: 'addr', arg: parseUnary() };
    return parsePostfix();
  }

  function parsePostfix() {
    let e = parsePrimary();
    while (true) {
      if (eat('.')) {
        e = { t: 'field', obj: e, name: next().v };
      } else if (eat('[')) {
        const index = parseExpr();
        expect(']');
        e = { t: 'index', obj: e, index };
      } else break;
    }
    return e;
  }

  function parsePrimary() {
    const tk = peek();
    if (eat('(')) { const e = parseExpr(); expect(')'); return e; }
    if (tk.k === 'num') {
      next();
      const s = tk.v;
      if (s.endsWith('u')) return { t: 'lit', type: 'u32', v: Number(s.slice(0, -1)) >>> 0 };
      if (s.endsWith('i')) return { t: 'lit', type: 'i32', v: Number(s.slice(0, -1)) | 0 };
      return { t: 'lit', type: 'i32', v: Number(s) | 0 };
    }
    if (tk.v === 'true' || tk.v === 'false') { next(); return { t: 'lit', type: 'bool', v: tk.v === 'true' }; }
    if (tk.k === 'id') {
      next();
      let name = tk.v;
      if ((name === 'vec2' || name === 'vec3') && peek()?.v === '<') {
        expect('<'); const inner = parseType(); expect('>');
        name = `${name}<${inner}>`;
      }
      if (eat('(')) {
        const args = [];
        while (!eat(')')) { args.push(parseExpr()); eat(','); }
        return { t: 'call', name, args };
      }
      return { t: 'var', name };
    }
    throw new Error(`WGSL unexpected token: ${tk?.v}`);
  }

  function parseBlock() {
    expect('{');
    const stmts = [];
    while (!eat('}')) stmts.push(parseStmt());
    return stmts;
  }

  function parseStmt() {
    if (eat('let')) {
      const name = next().v;
      const type = eat(':') ? parseType() : null;
      expect('='); const init = parseExpr(); expect(';');
      return { t: 'decl', mut: false, name, type, init };
    }
    if (eat('var')) {
      const name = next().v;
      const type = eat(':') ? parseType() : null;
      const init = eat('=') ? parseExpr() : null;
      expect(';');
      return { t: 'decl', mut: true, name, type, init };
    }
    if (eat('return')) {
      const expr = eat(';') ? null : (e => (expect(';'), e))(parseExpr());
      return { t: 'return', expr };
    }
    if (eat('break')) { expect(';'); return { t: 'break' }; }
    if (eat('if')) {
      expect('('); const cond = parseExpr(); expect(')');
      const thenB = parseBlock();
      let elseB = null;
      if (eat('else')) elseB = peek().v === 'if' ? [parseStmt()] : parseBlock();
      return { t: 'if', cond, thenB, elseB };
    }
    if (eat('for')) {
      expect('(');
      const init = parseStmt();
      const cond = parseExpr(); expect(';');
      const step = parseAssignOrCall(false);
      expect(')');
      const body = parseBlock();
      return { t: 'for', init, cond, step, body };
    }
    return parseAssignOrCall(true);
  }

  function parseAssignOrCall(semi) {
    const lhs = parseExpr();
    if (eat('++')) { if (semi) expect(';'); return { t: 'assign', op: '+=', lhs, rhs: { t: 'lit', type: 'inc', v: 1 } }; }
    const op = peek()?.v;
    if (['=', '+=', '-=', '|=', '^=', '>>='].includes(op)) {
      next();
      const rhs = parseExpr();
      if (semi) expect(';');
      return { t: 'assign', op, lhs, rhs };
    }
    if (semi) expect(';');
    return { t: 'expr', expr: lhs };
  }

  const structs = new Map(), consts = new Map(), bindings = new Map(), workgroups = new Map(), fns = new Map();
  while (idx < tokens.length) {
    const attrs = parseAttrs();
    if (eat('struct')) {
      const name = next().v; expect('{');
      const fields = [];
      while (!eat('}')) { const fn = next().v; expect(':'); const ft = parseType(); eat(','); fields.push({ name: fn, type: ft }); }
      structs.set(name, fields);
    } else if (eat('const')) {
      const name = next().v; const type = eat(':') ? parseType() : null; expect('=');
      const init = parseExpr(); expect(';');
      consts.set(name, { type, init });
    } else if (eat('var')) {
      expect('<');
      const space = next().v;
      const access = eat(',') ? next().v : (space === 'storage' ? 'read' : 'read_write');
      expect('>');
      const name = next().v; expect(':'); const type = parseType(); expect(';');
      if (space === 'workgroup') workgroups.set(name, { type });
      else {
        const b = Number(attrs.find(a => a.name === 'binding').args[0]);
        bindings.set(name, { binding: b, space, access, type });
      }
    } else if (eat('fn')) {
      const name = next().v; expect('(');
      const params = [];
      while (!eat(')')) {
        const pattrs = parseAttrs();
        const pn = next().v; expect(':'); const pt = parseType(); eat(',');
        params.push({ name: pn, type: pt, builtin: pattrs.find(a => a.name === 'builtin')?.args[0] ?? null });
      }
      const ret = eat('->') ? parseType() : 'void';
      const body = parseBlock();
      const comp = attrs.find(a => a.name === 'compute');
      const wgs = attrs.find(a => a.name === 'workgroup_size');
      fns.set(name, { name, params, ret, body, compute: !!comp, wgSize: wgs ? Number(wgs.args[0]) : 0 });
    } else {
      throw new Error(`WGSL top-level unexpected token: ${peek()?.v}`);
    }
  }

  // Static type checking + JS emission for every function in FIBRE_THROAT_WGSL
  const fnSigs = new Map();
  for (const [n, f] of fns) fnSigs.set(n, { params: f.params.map(p => p.type), ret: f.ret });

  function emitMod() {
    const lines = [
      'const u32 = x => (x >>> 0);',
      'const i32 = x => (x | 0);',
      'const vec2u = (x, y) => ({ x: x >>> 0, y: y >>> 0 });',
      'const vec3u = (x, y, z) => ({ x: x >>> 0, y: y >>> 0, z: z >>> 0 });',
      'const copyVal = v => (v && typeof v === "object" ? { ...v } : v);',
      'const shlU = (a, b) => { if ((b >>> 0) >= 32) throw new Error("WGSL shift >= 32: " + b); return (a << b) >>> 0; };',
      'const shrU = (a, b) => { if ((b >>> 0) >= 32) throw new Error("WGSL shift >= 32: " + b); return (a >>> b) >>> 0; };',
      'const mulU = (a, b) => (Math.imul(a, b) >>> 0);',
      'const divU = (a, b) => (Math.floor((a >>> 0) / (b >>> 0)) >>> 0);',
      'const modU = (a, b) => (((a >>> 0) % (b >>> 0)) >>> 0);',
      'const divI = (a, b) => (Math.trunc((a | 0) / (b | 0)) | 0);',
      'const selectV = (f, t, c) => copyVal(c ? t : f);',
      'const minU = (a, b) => ((a >>> 0) < (b >>> 0) ? (a >>> 0) : (b >>> 0));',
      'const maxU = (a, b) => ((a >>> 0) > (b >>> 0) ? (a >>> 0) : (b >>> 0));',
      'const maxI = (a, b) => ((a | 0) > (b | 0) ? (a | 0) : (b | 0));',
      'const clzU = x => (Math.clz32(x >>> 0) >>> 0);',
      'const rd = (arr, i) => { const k = i >>> 0; if (k >= arr.length) throw new Error("OOB read " + k + " >= " + arr.length); return arr[k] >>> 0; };',
      'const wr = (arr, i, v) => { const k = i >>> 0; if (k >= arr.length) throw new Error("OOB write " + k + " >= " + arr.length); arr[k] = v >>> 0; };',
      'const aLoad = (arr, i) => rd(arr, i);',
      'const aStore = (arr, i, v) => wr(arr, i, v);',
      'const aAdd = (arr, i, v) => { const old = rd(arr, i); wr(arr, i, (old + (v >>> 0)) >>> 0); return old; };',
    ];
    for (const [sn, fields] of structs) {
      lines.push(`const ${sn} = (${fields.map(f => f.name).join(', ')}) => ({ ${fields.map(f => `${f.name}: copyVal(${f.name})`).join(', ')} });`);
    }

    const globalTypes = new Map();
    for (const [cn, c] of consts) globalTypes.set(cn, c.type);
    for (const [bn, b] of bindings) globalTypes.set(bn, b.type);
    for (const [wn, w] of workgroups) globalTypes.set(wn, w.type);

    function emitExpr(e, env) {
      if (e.t === 'lit') return { code: String(e.v), type: e.type };
      if (e.t === 'var') {
        const ty = env.get(e.name) ?? globalTypes.get(e.name);
        if (!ty) throw new Error(`WGSL undeclared identifier: ${e.name}`);
        return { code: e.name, type: ty };
      }
      if (e.t === 'addr') {
        if (e.arg.t === 'index') {
          const arr = emitExpr(e.arg.obj, env);
          const ix = emitExpr(e.arg.index, env);
          assert.equal(ix.type, 'u32', 'array index must be u32');
          return { code: `${arr.code}, ${ix.code}`, type: 'ptr_atomic_u32' };
        }
        throw new Error('Unsupported & target');
      }
      if (e.t === 'field') {
        const o = emitExpr(e.obj, env);
        if (o.type === 'vec2<u32>' || o.type === 'vec3<u32>') {
          assert.ok(['x', 'y', 'z'].includes(e.name));
          return { code: `${o.code}.${e.name}`, type: 'u32' };
        }
        const st = structs.get(o.type);
        if (!st) throw new Error(`Unknown struct ${o.type}`);
        const fd = st.find(f => f.name === e.name);
        if (!fd) throw new Error(`Unknown field ${o.type}.${e.name}`);
        return { code: `${o.code}.${e.name}`, type: fd.type };
      }
      if (e.t === 'index') {
        const o = emitExpr(e.obj, env);
        const ix = emitExpr(e.index, env);
        assert.equal(ix.type, 'u32', 'index must be u32');
        return { code: `rd(${o.code}, ${ix.code})`, type: 'u32', rawArr: o.code, rawIx: ix.code };
      }
      if (e.t === 'un') {
        const a = emitExpr(e.arg, env);
        if (e.op === '!') { assert.equal(a.type, 'bool'); return { code: `(!(${a.code}))`, type: 'bool' }; }
        if (e.op === '-') { assert.equal(a.type, 'i32'); return { code: `((-(${a.code})) | 0)`, type: 'i32' }; }
      }
      if (e.t === 'bin') {
        const l = emitExpr(e.left, env);
        const r = emitExpr(e.right, env);
        if (e.op === '&&' || e.op === '||') {
          assert.equal(l.type, 'bool'); assert.equal(r.type, 'bool');
          return { code: `((${l.code}) ${e.op} (${r.code}))`, type: 'bool' };
        }
        if (e.op === '<<' || e.op === '>>') {
          assert.equal(l.type, 'u32', `shift lhs must be u32, got ${l.type}`);
          assert.equal(r.type, 'u32', `shift rhs must be u32, got ${r.type}`);
          return { code: `${e.op === '<<' ? 'shlU' : 'shrU'}(${l.code}, ${r.code})`, type: 'u32' };
        }
        assert.equal(l.type, r.type, `WGSL type mismatch on '${e.op}': ${l.type} vs ${r.type}`);
        if (['==', '!=', '<', '<=', '>', '>='].includes(e.op)) {
          return { code: `((${l.code}) ${e.op} (${r.code}))`, type: 'bool' };
        }
        if (l.type === 'u32') {
          if (e.op === '+') return { code: `(((${l.code}) + (${r.code})) >>> 0)`, type: 'u32' };
          if (e.op === '-') return { code: `(((${l.code}) - (${r.code})) >>> 0)`, type: 'u32' };
          if (e.op === '*') return { code: `mulU(${l.code}, ${r.code})`, type: 'u32' };
          if (e.op === '/') return { code: `divU(${l.code}, ${r.code})`, type: 'u32' };
          if (e.op === '%') return { code: `modU(${l.code}, ${r.code})`, type: 'u32' };
          if (['&', '|', '^'].includes(e.op)) return { code: `(((${l.code}) ${e.op} (${r.code})) >>> 0)`, type: 'u32' };
        }
        if (l.type === 'i32') {
          if (e.op === '/') return { code: `divI(${l.code}, ${r.code})`, type: 'i32' };
          if (['+', '-', '&', '|', '^'].includes(e.op)) return { code: `(((${l.code}) ${e.op} (${r.code})) | 0)`, type: 'i32' };
        }
        throw new Error(`Unsupported binop ${l.type} ${e.op} ${r.type}`);
      }
      if (e.t === 'call') {
        const args = e.args.map(a => emitExpr(a, env));
        if (e.name === 'vec2<u32>') {
          assert.equal(args.length, 2); args.forEach(a => assert.equal(a.type, 'u32'));
          return { code: `vec2u(${args[0].code}, ${args[1].code})`, type: 'vec2<u32>' };
        }
        if (e.name === 'u32') { assert.equal(args.length, 1); return { code: `u32(${args[0].code})`, type: 'u32' }; }
        if (e.name === 'i32') { assert.equal(args.length, 1); return { code: `i32(${args[0].code})`, type: 'i32' }; }
        if (e.name === 'countLeadingZeros') { assert.equal(args[0].type, 'u32'); return { code: `clzU(${args[0].code})`, type: 'u32' }; }
        if (e.name === 'select') {
          assert.equal(args.length, 3); assert.equal(args[0].type, args[1].type); assert.equal(args[2].type, 'bool');
          return { code: `selectV(${args[0].code}, ${args[1].code}, ${args[2].code})`, type: args[0].type };
        }
        if (e.name === 'min' || e.name === 'max') {
          assert.equal(args[0].type, args[1].type);
          if (args[0].type === 'u32') return { code: `${e.name}U(${args[0].code}, ${args[1].code})`, type: 'u32' };
          if (args[0].type === 'i32' && e.name === 'max') return { code: `maxI(${args[0].code}, ${args[1].code})`, type: 'i32' };
          throw new Error(`Unsupported ${e.name} on ${args[0].type}`);
        }
        if (e.name === 'atomicLoad') return { code: `aLoad(${args[0].code})`, type: 'u32' };
        if (e.name === 'atomicStore') return { code: `aStore(${args[0].code}, ${args[1].code})`, type: 'void' };
        if (e.name === 'atomicAdd') return { code: `aAdd(${args[0].code}, ${args[1].code})`, type: 'u32' };
        if (e.name === 'workgroupBarrier') return { code: 'yield', type: 'void' };
        if (structs.has(e.name)) {
          const st = structs.get(e.name);
          assert.equal(args.length, st.length);
          st.forEach((f, i) => assert.equal(args[i].type, f.type));
          return { code: `${e.name}(${args.map(a => a.code).join(', ')})`, type: e.name };
        }
        const sig = fnSigs.get(e.name);
        if (!sig) throw new Error(`Unknown function ${e.name}`);
        assert.equal(args.length, sig.params.length, `Arg count mismatch calling ${e.name}`);
        sig.params.forEach((pt, i) => assert.equal(args[i].type, pt, `Arg ${i} type mismatch calling ${e.name}: ${args[i].type} vs ${pt}`));
        return { code: `${e.name}(${args.map(a => `copyVal(${a.code})`).join(', ')})`, type: sig.ret };
      }
      throw new Error(`Unhandled expr ${e.t}`);
    }

    function emitStmts(stmts, env, isGen) {
      const out = [];
      for (const s of stmts) {
        if (s.t === 'decl') {
          let initCode, ty = s.type;
          if (s.init) {
            const ie = emitExpr(s.init, env);
            if (ty) assert.equal(ie.type, ty, `Decl ${s.name} type mismatch: ${ie.type} vs ${ty}`);
            ty = ie.type;
            initCode = `copyVal(${ie.code})`;
          } else {
            initCode = ty === 'vec2<u32>' ? 'vec2u(0, 0)' : '0';
          }
          env.set(s.name, ty);
          out.push(`${s.mut ? 'let' : 'const'} ${s.name} = ${initCode};`);
        } else if (s.t === 'return') {
          if (s.expr) { const r = emitExpr(s.expr, env); out.push(`return copyVal(${r.code});`); }
          else out.push('return;');
        } else if (s.t === 'break') {
          out.push('break;');
        } else if (s.t === 'expr') {
          const e = emitExpr(s.expr, env);
          out.push(`${e.code};`);
        } else if (s.t === 'assign') {
          const l = emitExpr(s.lhs, env);
          let r = s.rhs.type === 'inc' ? { code: '1', type: l.type } : emitExpr(s.rhs, env);
          if (s.lhs.t === 'index') {
            assert.equal(r.type, 'u32');
            if (s.op === '=') out.push(`wr(${l.rawArr}, ${l.rawIx}, ${r.code});`);
            else if (s.op === '|=') out.push(`wr(${l.rawArr}, ${l.rawIx}, (rd(${l.rawArr}, ${l.rawIx}) | (${r.code})) >>> 0);`);
            else throw new Error(`Unsupported indexed assign op ${s.op}`);
          } else {
            if (s.op === '=') {
              assert.equal(l.type, r.type);
              out.push(`${l.code} = copyVal(${r.code});`);
            } else if (s.op === '>>=') {
              assert.equal(l.type, 'u32'); assert.equal(r.type, 'u32');
              out.push(`${l.code} = shrU(${l.code}, ${r.code});`);
            } else {
              assert.equal(l.type, r.type);
              const bop = s.op.slice(0, -1);
              const wrap = l.type === 'u32' ? ' >>> 0' : ' | 0';
              out.push(`${l.code} = ((${l.code}) ${bop} (${r.code}))${wrap};`);
            }
          }
        } else if (s.t === 'if') {
          const c = emitExpr(s.cond, env);
          assert.equal(c.type, 'bool');
          const b1 = emitStmts(s.thenB, new Map(env), isGen);
          const b2 = s.elseB ? emitStmts(s.elseB, new Map(env), isGen) : null;
          out.push(`if (${c.code}) { ${b1} }${b2 ? ` else { ${b2} }` : ''}`);
        } else if (s.t === 'for') {
          const fenv = new Map(env);
          const init = emitStmts([s.init], fenv, isGen).replace(/;$/, '');
          const cond = emitExpr(s.cond, fenv);
          assert.equal(cond.type, 'bool');
          const step = emitStmts([s.step], fenv, isGen).replace(/;$/, '');
          const body = emitStmts(s.body, new Map(fenv), isGen);
          out.push(`for (${init}; ${cond.code}; ${step}) { ${body} }`);
        }
      }
      return out.join('\n');
    }

    const emptyEnv = new Map();
    for (const [cn, c] of consts) {
      const ie = emitExpr(c.init, emptyEnv);
      assert.equal(ie.type, c.type);
      lines.push(`const ${cn} = ${ie.code};`);
    }
    for (const [fnName, f] of fns) {
      const env = new Map(f.params.map(p => [p.name, p.type]));
      const bodyJs = emitStmts(f.body, env, f.compute);
      const kw = f.compute ? 'function*' : 'function';
      lines.push(`${kw} ${fnName}(${f.params.map(p => p.name).join(', ')}) {\n${bodyJs}\n}`);
    }
    lines.push(`return { ${[...fns.keys()].join(', ')} };`);
    return lines.join('\n');
  }

  const body = emitMod();
  const factory = new Function('tu', 'src0', 'src1', 'src2', 'dst0', 'stateBuf', 'wgBuf', 'histBuf', 'shLo', 'shHi', 'shNan', body);
  return { bindings, fns, workgroups, factory };
}

function createMockGpuDevice(compiled, limitsOverride = {}) {
  const limits = {
    maxStorageBuffersPerShaderStage: 8,
    maxStorageBufferBindingSize: 128 * 1024 * 1024,
    maxBufferSize: 256 * 1024 * 1024,
    maxComputeWorkgroupsPerDimension: 65535,
    maxComputeWorkgroupStorageSize: 16384,
    minUniformBufferOffsetAlignment: 256,
    ...limitsOverride,
  };
  globalThis.GPUShaderStage ??= { COMPUTE: 4 };
  globalThis.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
  globalThis.GPUMapMode ??= { READ: 1 };

  const errorScopes = [];
  const checkWgSize = () => {
    let bytes = 0;
    for (const { type } of compiled.workgroups.values()) {
      const m = /^array<u32,(\d+)>$/.exec(type);
      if (m) bytes += Number(m[1]) * 4;
    }
    assert.ok(bytes <= limits.maxComputeWorkgroupStorageSize, `workgroup storage ${bytes} > ${limits.maxComputeWorkgroupStorageSize}`);
  };

  return {
    limits,
    pushErrorScope(kind) { errorScopes.push({ kind, err: null }); },
    async popErrorScope() { return errorScopes.pop()?.err ?? null; },
    createShaderModule({ code }) {
      assert.equal(code, FIBRE_THROAT_WGSL, 'mock device compiles actual FIBRE_THROAT_WGSL');
      checkWgSize();
      return { compiled };
    },
    createBindGroupLayout({ entries }) {
      const storageCount = entries.filter(e => e.buffer.type !== 'uniform').length;
      assert.ok(storageCount <= limits.maxStorageBuffersPerShaderStage, `storage buffers ${storageCount} > ${limits.maxStorageBuffersPerShaderStage}`);
      for (const b of compiled.bindings.values()) {
        const entry = entries.find(e => e.binding === b.binding);
        assert.ok(entry, `missing bind group layout entry for binding ${b.binding}`);
        const expectedType = b.space === 'uniform' ? 'uniform' : b.access === 'read' ? 'read-only-storage' : 'storage';
        assert.equal(entry.buffer.type, expectedType, `binding ${b.binding} type mismatch`);
      }
      return { entries };
    },
    createPipelineLayout({ bindGroupLayouts }) { return { bindGroupLayouts }; },
    createComputePipeline({ compute: { module, entryPoint }, layout }) {
      assert.ok(module.compiled.fns.has(entryPoint), `missing entry point ${entryPoint}`);
      assert.ok(module.compiled.fns.get(entryPoint).compute, `${entryPoint} is not @compute`);
      return { compiled: module.compiled, entryPoint, layout };
    },
    createBuffer({ size, usage }) {
      assert.ok(size > 0 && size <= limits.maxBufferSize, `buffer size ${size} exceeds maxBufferSize ${limits.maxBufferSize}`);
      const ab = new ArrayBuffer(size);
      return {
        size, usage, _ab: ab, _destroyed: false, _mapped: false,
        async mapAsync() { this._mapped = true; },
        getMappedRange(off = 0, len = size - off) {
          assert.ok(this._mapped && !this._destroyed);
          return this._ab.slice(off, off + len);
        },
        unmap() { this._mapped = false; },
        destroy() { this._destroyed = true; },
      };
    },
    createBindGroup({ layout, entries }) {
      const rw = new Set(), ro = new Set();
      for (const le of layout.entries) {
        const e = entries.find(x => x.binding === le.binding);
        assert.ok(e, `missing bind group binding ${le.binding}`);
        const { buffer, offset = 0, size = buffer.size - offset } = e.resource;
        assert.ok(!buffer._destroyed, `binding ${le.binding} uses destroyed buffer`);
        if (le.buffer.type === 'uniform') {
          assert.equal(offset % limits.minUniformBufferOffsetAlignment, 0, 'uniform offset misaligned');
          assert.ok(size >= 32 && offset + size <= buffer.size, 'uniform size OOB');
        } else {
          assert.ok(size <= limits.maxStorageBufferBindingSize, `binding ${le.binding} exceeds maxStorageBufferBindingSize`);
          if (le.buffer.type === 'storage') { assert.ok(!ro.has(buffer) && !rw.has(buffer), 'storage buffer aliasing violation'); rw.add(buffer); }
          else { assert.ok(!rw.has(buffer), 'read+write storage buffer aliasing violation'); ro.add(buffer); }
        }
      }
      return { layout, entries };
    },
    createCommandEncoder() {
      const ops = [];
      return {
        clearBuffer(buf, off = 0, size = buf.size - off) { ops.push({ t: 'clear', buf, off, size }); },
        copyBufferToBuffer(src, srcOff, dst, dstOff, size) { ops.push({ t: 'copy', src, srcOff, dst, dstOff, size }); },
        beginComputePass() {
          let pipe = null, bg = null;
          return {
            setPipeline(p) { pipe = p; },
            setBindGroup(slot, g) { assert.equal(slot, 0); bg = g; },
            dispatchWorkgroups(wx, wy = 1, wz = 1) {
              assert.ok(wx >= 1 && wx <= limits.maxComputeWorkgroupsPerDimension);
              assert.ok(wy >= 1 && wy <= limits.maxComputeWorkgroupsPerDimension);
              assert.equal(wz, 1);
              ops.push({ t: 'dispatch', pipe, bg, wx, wy });
            },
            end() {},
          };
        },
        finish() { return { ops }; },
      };
    },
    queue: {
      writeBuffer(buf, dstOff, data, dataOff = 0, size) {
        assert.ok(!buf._destroyed);
        const src = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset + dataOff * data.BYTES_PER_ELEMENT, size !== undefined ? size * data.BYTES_PER_ELEMENT : data.byteLength - dataOff * data.BYTES_PER_ELEMENT)
          : new Uint8Array(data, dataOff, size ?? data.byteLength - dataOff);
        new Uint8Array(buf._ab, dstOff, src.byteLength).set(src);
      },
      submit(cmdBufs) {
        for (const cb of cmdBufs) {
          for (const op of cb.ops) {
            if (op.t === 'clear') {
              assert.ok(!op.buf._destroyed);
              new Uint8Array(op.buf._ab, op.off, op.size).fill(0);
            } else if (op.t === 'copy') {
              assert.ok(!op.src._destroyed && !op.dst._destroyed);
              new Uint8Array(op.dst._ab, op.dstOff, op.size).set(new Uint8Array(op.src._ab, op.srcOff, op.size));
            } else if (op.t === 'dispatch') {
              const { pipe, bg, wx, wy } = op;
              const getU32 = bIdx => {
                const r = bg.entries.find(e => e.binding === bIdx).resource;
                assert.ok(!r.buffer._destroyed);
                const off = r.offset ?? 0, len = (r.size ?? (r.buffer.size - off)) / 4;
                return new Uint32Array(r.buffer._ab, off, len);
              };
              const u = getU32(0);
              const tu = { w: u[0], h: u[1], n: u[2], r: u[3], numWg: u[4], chunkStart: u[5], chunkEnd: u[6], paperInit: u[7] };
              const fnMeta = pipe.compiled.fns.get(pipe.entryPoint);
              const wgSize = fnMeta.wgSize;
              const ng = { x: wx, y: wy, z: 1 };
              for (let gy = 0; gy < wy; gy++) {
                for (let gx = 0; gx < wx; gx++) {
                  const shLo = new Uint32Array(256), shHi = new Uint32Array(256), shNan = new Uint32Array(256);
                  const inst = pipe.compiled.factory(tu, getU32(1), getU32(2), getU32(3), getU32(4), getU32(5), getU32(6), getU32(7), shLo, shHi, shNan);
                  const entry = inst[pipe.entryPoint];
                  const wid = { x: gx, y: gy, z: 0 };
                  const gens = [];
                  for (let lx = 0; lx < wgSize; lx++) {
                    const lid = { x: lx, y: 0, z: 0 };
                    const gid = { x: gx * wgSize + lx, y: gy, z: 0 };
                    const args = fnMeta.params.map(p => (
                      p.builtin === 'local_invocation_id' ? lid :
                      p.builtin === 'workgroup_id' ? wid :
                      p.builtin === 'global_invocation_id' ? gid :
                      p.builtin === 'num_workgroups' ? ng : null
                    ));
                    gens.push(entry(...args));
                  }
                  while (true) {
                    let doneCount = 0;
                    for (const g of gens) if (g.next().done) doneCount++;
                    if (doneCount === wgSize) break;
                    assert.equal(doneCount, 0, `${pipe.entryPoint}: non-uniform workgroupBarrier (${doneCount}/${wgSize} returned early)`);
                  }
                }
              }
            }
          }
        }
      },
      async onSubmittedWorkDone() {},
    },
  };
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s ^ (s << 13)) >>> 0; s = (s ^ (s >>> 17)) >>> 0; s = (s ^ (s << 5)) >>> 0; return s; };
}

function buildAdversarialCases() {
  const cases = [];

  // 1. Flat all-zero paper (sd === 0, hi === lo)
  {
    const w = 8, h = 8, z = new Float32Array(w * h);
    cases.push({ name: 'flat-zero', w, h, fibre: z, proud: z, fdx: z, fdy: z, half: 2 });
  }

  // 2. Constant non-zero paper (hi === lo with non-zero inputs)
  {
    const w = 9, h = 7, n = w * h;
    const fibre = new Float32Array(n).fill(1.25), proud = new Float32Array(n).fill(-0.375);
    const fdx = new Float32Array(n).fill(1), fdy = new Float32Array(n);
    cases.push({ name: 'constant-nonzero', w, h, fibre, proud, fdx, fdy, half: 4 });
  }

  // 3. Single cell, 1-row, 1-col
  cases.push({
    name: '1x1', w: 1, h: 1,
    fibre: Float32Array.of(0.5), proud: Float32Array.of(-0.2), fdx: Float32Array.of(1), fdy: Float32Array.of(0), half: 3,
  });
  {
    const n = 19, fibre = new Float32Array(n), proud = new Float32Array(n), fdx = new Float32Array(n), fdy = new Float32Array(n);
    for (let i = 0; i < n; i++) { fibre[i] = (i % 5) * 0.3; proud[i] = (i - 9) * 0.01; fdx[i] = 1; fdy[i] = 0; }
    cases.push({ name: '19x1', w: n, h: 1, fibre, proud, fdx, fdy, half: 5 });
    cases.push({ name: '1x19', w: 1, h: n, fibre, proud, fdx: fdy, fdy: fdx, half: 5 });
  }

  // 4. Exact .5 and -0.5 walk ties + dot-product sign ties + subnormals + -0.0
  {
    const w = 16, h = 16, n = w * h;
    const fibre = new Float32Array(n), proud = new Float32Array(n), fdx = new Float32Array(n), fdy = new Float32Array(n);
    const steps = [0.5, -0.5, Math.fround(0.49999997), Math.fround(0.50000006), 0.25, -0.25, 0.75, -0.75, 0, -0, 2 ** -149, -(2 ** -149)];
    for (let i = 0; i < n; i++) {
      fibre[i] = i % 11 === 0 ? -0 : i % 13 === 0 ? 2 ** -140 : ((i * 37) % 17) * 0.125 - 0.5;
      proud[i] = i % 7 === 0 ? -(2 ** -149) : ((i * 23) % 19) * 0.0625 - 0.5;
      fdx[i] = steps[i % steps.length];
      fdy[i] = steps[(i * 5 + 3) % steps.length];
    }
    cases.push({ name: 'half-ties-subnormals-negzero', w, h, fibre, proud, fdx, fdy, half: 9 });
  }

  // 5. Exact dot-product zero and tiny negative/positive flips + exact evenly ties (2-level and 3-level)
  {
    const w = 12, h = 12, n = w * h;
    const fibre = new Float32Array(n), proud = new Float32Array(n), fdx = new Float32Array(n), fdy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      fibre[i] = i % 2 === 0 ? 1 : 0;
      proud[i] = i % 3 === 0 ? -1 : i % 3 === 1 ? 0 : 1;
      const k = i % 4;
      fdx[i] = k === 0 ? 1 : k === 1 ? 0 : k === 2 ? -1 : Math.fround(1e-20);
      fdy[i] = k === 0 ? 0 : k === 1 ? 1 : k === 2 ? Math.fround(-1e-20) : -1;
    }
    cases.push({ name: 'dot-ties-and-evenly-ties', w, h, fibre, proud, fdx, fdy, half: 6 });
  }

  // 6. Catastrophic cancellation in sequential zscore
  {
    const w = 16, h = 16, n = w * h;
    const fibre = new Float32Array(n), proud = new Float32Array(n), fdx = new Float32Array(n).fill(1), fdy = new Float32Array(n);
    fibre[0] = 1e7; fibre[1] = 1e-4; fibre[2] = -1e7;
    proud[0] = 1e8; proud[1] = 1e-3; proud[2] = -1e8;
    for (let i = 3; i < n; i++) { fibre[i] = (i % 13) * 1e-4; proud[i] = ((i * 7) % 11) * 1e-4; }
    cases.push({ name: 'zscore-cancellation', w, h, fibre, proud, fdx, fdy, half: 3 });
  }

  // 7. NaN propagation (must yield all zeros matching CPU evenly)
  {
    const w = 8, h = 8, n = w * h;
    const fibre = new Float32Array(n).fill(0.5), proud = new Float32Array(n).fill(0.25);
    const fdx = new Float32Array(n).fill(1), fdy = new Float32Array(n);
    fibre[17] = NaN;
    cases.push({ name: 'nan-input', w, h, fibre, proud, fdx, fdy, half: 2 });
  }

  // 8. half edge cases (0, negative, NaN, large)
  {
    const p = makePaper(24, 16, { seed: 4, mmPerCell: 0.26 });
    cases.push({ name: 'half-zero', w: p.w, h: p.h, fibre: p.fibre, proud: p.proud, fdx: p.fdx, fdy: p.fdy, half: 0 });
    cases.push({ name: 'half-neg', w: p.w, h: p.h, fibre: p.fibre, proud: p.proud, fdx: p.fdx, fdy: p.fdy, half: -5 });
    cases.push({ name: 'half-nan', w: p.w, h: p.h, fibre: p.fibre, proud: p.proud, fdx: p.fdx, fdy: p.fdy, half: NaN });
    cases.push({ name: 'half-large', w: p.w, h: p.h, fibre: p.fibre, proud: p.proud, fdx: p.fdx, fdy: p.fdy, half: 24 });
  }

  return cases;
}

const COMPILED = compileStrictWgsl(FIBRE_THROAT_WGSL);

test('WGSL integer binary64 primitives match IEEE-754 JS operations bit-for-bit', () => {
  const wgsl = COMPILED.factory(null, null, null, null, null, null, null, null, null, null, null);
  const rng = makeRng(0x12345678);

  const f32Specials = [
    0x00000000, 0x80000000, 0x00000001, 0x80000001, 0x007fffff, 0x807fffff,
    0x00800000, 0x80800000, 0x3f000000, 0xbf000000, 0x3f800000, 0xbf800000,
    0x7f7fffff, 0xff7fffff, 0x7f800000, 0xff800000, 0x7fc00000, 0x7f800001,
  ];
  for (let i = 0; i < 2000; i++) f32Specials.push(rng());

  // f32_to_f64
  for (const bits of f32Specials) {
    const got = wgsl.f32_to_f64(bits >>> 0);
    const exp = numToF64Bits(f32BitsToNum(bits));
    if (isNanF32Bits(bits)) assert.ok(isNanF64Bits(got), `f32_to_f64 NaN ${bits.toString(16)}`);
    else assert.deepEqual(got, exp, `f32_to_f64 0x${bits.toString(16)}`);
  }

  // f64_mul_f32_f32
  for (let i = 0; i < 4000; i++) {
    const a = f32Specials[i % f32Specials.length];
    const b = f32Specials[(i * 7 + 13) % f32Specials.length];
    const got = wgsl.f64_mul_f32_f32(a >>> 0, b >>> 0);
    const ref = f32BitsToNum(a) * f32BitsToNum(b);
    if (Number.isNaN(ref)) assert.ok(isNanF64Bits(got));
    else assert.deepEqual(got, numToF64Bits(ref), `f64_mul_f32_f32 0x${a.toString(16)} * 0x${b.toString(16)}`);
  }

  // u32_to_f64
  for (const n of [0, 1, 2, 3, 255, 256, 4096, 65535, 0x7fffffff, 0x80000000, 0xffffffff, ...Array.from({ length: 1000 }, rng)]) {
    assert.deepEqual(wgsl.u32_to_f64(n >>> 0), numToF64Bits(n >>> 0), `u32_to_f64 ${n}`);
  }

  // Construct diverse binary64 test set: specials, subnormals, ties, halfways, random bits
  const f64Vals = [
    0, -0, 1, -1, 0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 4096 - 1e-6,
    0.49999999999999994, -0.5000000000000001, -1.5000000000000002,
    Number.MIN_VALUE, -Number.MIN_VALUE, Number.MIN_VALUE * 2, 2 ** -1022, -(2 ** -1022),
    2 ** -1022 - Number.MIN_VALUE, Number.MAX_VALUE, -Number.MAX_VALUE,
    2 ** -149, 2 ** -150, 2 ** -150 * (1 + 2 ** -52), 2 ** -126, 2 ** -126 * (1 - 2 ** -25),
    2 ** 127 * (2 - 2 ** -23), 2 ** 127 * (2 - 2 ** -24), 2 ** 128,
    Infinity, -Infinity, NaN,
  ].map(numToF64Bits);
  for (let i = 0; i < 800; i++) f64Vals.push({ x: rng(), y: rng() });
  // Extra pairs near normal/subnormal boundaries and close exponents for cancellation
  for (let i = 0; i < 400; i++) {
    const exp = ((rng() % 2048) << 20) >>> 0;
    const sign = (rng() & 1) ? 0x80000000 : 0;
    f64Vals.push({ x: rng(), y: (sign | exp | (rng() & 0xfffff)) >>> 0 });
  }

  // f64_to_f32
  for (const v of f64Vals) {
    const got = wgsl.f64_to_f32({ ...v });
    const ref = Math.fround(f64BitsToNum(v));
    if (Number.isNaN(ref)) assert.ok(isNanF32Bits(got));
    else assert.equal(got, numToF32Bits(ref), `f64_to_f32 ${f64BitsToNum(v)}`);
  }

  // f64_add, f64_sub, f64_mul, f64_div
  for (let i = 0; i < 5000; i++) {
    const a = f64Vals[i % f64Vals.length];
    const b = f64Vals[(i * 17 + 5) % f64Vals.length];
    const na = f64BitsToNum(a), nb = f64BitsToNum(b);

    for (const [name, got, ref] of [
      ['add', wgsl.f64_add({ ...a }, { ...b }), na + nb],
      ['sub', wgsl.f64_sub({ ...a }, { ...b }), na - nb],
      ['mul', wgsl.f64_mul({ ...a }, { ...b }), na * nb],
      ['div', wgsl.f64_div({ ...a }, { ...b }), na / nb],
    ]) {
      if (Number.isNaN(ref)) assert.ok(isNanF64Bits(got), `f64_${name} NaN for ${na}, ${nb}`);
      else assert.deepEqual(got, numToF64Bits(ref), `f64_${name} for ${na}, ${nb}`);
    }
  }

  // Targeted 1-bit cancellation with guard/round/sticky in f64_sub
  for (const shift of [0, 1, 2, 3, 4, 52, 53, 54, 55, 56, 60, 100]) {
    for (const delta of [0, 1, 2, 3, 4, 5, 6, 7]) {
      const a = numToF64Bits(1.0);
      const b = numToF64Bits((1.0 + delta * 2 ** -52) * 2 ** -shift);
      const got = wgsl.f64_sub({ ...a }, { ...b });
      const ref = 1.0 - f64BitsToNum(b);
      assert.deepEqual(got, numToF64Bits(ref), `cancel shift=${shift} delta=${delta}`);
    }
  }

  // f64_sqrt
  for (const v of f64Vals) {
    const got = wgsl.f64_sqrt({ ...v });
    const ref = Math.sqrt(f64BitsToNum(v));
    if (Number.isNaN(ref)) assert.ok(isNanF64Bits(got), `f64_sqrt NaN for ${f64BitsToNum(v)}`);
    else assert.deepEqual(got, numToF64Bits(ref), `f64_sqrt for ${f64BitsToNum(v)}`);
  }

  // f64_round_js_i32
  const roundCases = [
    0, -0, 0.25, -0.25, 0.49999999999999994, -0.49999999999999994,
    0.5, -0.5, 0.5000000000000001, -0.5000000000000001,
    1.5, -1.5, 1.4999999999999998, -1.5000000000000002,
    2.5, -2.5, 3.5, -3.5, 100.5, -100.5, 100000.5, -100000.5,
    (1 << 29) + 0.5, -((1 << 29) + 0.5),
    Number.MIN_VALUE, -Number.MIN_VALUE,
  ];
  for (const x of roundCases) {
    const got = wgsl.f64_round_js_i32(numToF64Bits(x));
    const exp = Math.round(x) | 0;
    assert.equal(got, exp, `f64_round_js_i32(${x}): got ${got} exp ${exp}`);
  }
  for (const oob of [NaN, Infinity, -Infinity, 2 ** 30, -(2 ** 30), 1e20]) {
    assert.equal(wgsl.f64_round_js_i32(numToF64Bits(oob)), -1, `f64_round_js_i32 OOB(${oob})`);
  }

  // f64_floor_u32
  for (const x of [0, -0, 1e-12, 0.9999999999999999, 1, 1.5, 2047.9999, 4095, 4095.999999]) {
    assert.equal(wgsl.f64_floor_u32(numToF64Bits(x)), Math.floor(x) >>> 0, `f64_floor_u32(${x})`);
  }
});

test('strict WGSL execution of fibreThroatGpu matches CPU fibreThroat bit-for-bit across 256x192, seeds (incl. 19), chunking, and edge cases', async () => {
  const device = createMockGpuDevice(COMPILED);

  // 1. 256x192 (49,152 cells: exact benchmark size where float32 changed 48,566 and relative coords changed 42,717)
  {
    const p = makePaper(256, 192, { seed: 1, mmPerCell: 0.26 });
    const cpu = fibreThroat(p, p.fibreHalf);
    const gpu = await fibreThroatGpu(device, p, p.fibreHalf);
    assertBitEqual(gpu, cpu, 'mock-gpu 256x192 seed=1');
  }

  // 2. Seed 19 (where parallel tree-reduction zscore differed from sequential CPU) + physical presets + non-physical
  for (const [name, w, h, opts] of [
    ['seed19-96x64-cold', 96, 64, { seed: 19, mmPerCell: 0.26 }],
    ['seed3-64x48-rough', 64, 48, { seed: 3, mmPerCell: 0.26, relief: 'rough' }],
    ['seed9-64x48-hot', 64, 48, { seed: 9, mmPerCell: 0.25, relief: 'hot' }],
    ['seed7-48x32-nonphys', 48, 32, { seed: 7, scale: 2, toothScale: 0.5 }],
  ]) {
    const p = makePaper(w, h, opts);
    const cpu = fibreThroat(p, p.fibreHalf);
    const gpu = await fibreThroatGpu(device, p, p.fibreHalf);
    assertBitEqual(gpu, cpu, `mock-gpu ${name}`);
  }

  // 3. Multi-chunk sequential zscore_accum (forces 6 uniform-offset chunks in one command encoder)
  {
    const p = makePaper(96, 64, { seed: 19, mmPerCell: 0.26 });
    const cpu = fibreThroat(p, p.fibreHalf);
    const gpu = await fibreThroatGpu(device, p, p.fibreHalf, { chunkSize: 1024 });
    assertBitEqual(gpu, cpu, 'mock-gpu multi-chunk seed=19');
  }

  // 3b. 2D dispatch1D overflow (maxComputeWorkgroupsPerDimension=5 on 17 workgroups -> 5x4=20, testing wgIdx < numWg)
  {
    const dev2d = createMockGpuDevice(COMPILED, { maxComputeWorkgroupsPerDimension: 5 });
    const p = makePaper(65, 64, { seed: 11, mmPerCell: 0.26 });
    const cpu = fibreThroat(p, p.fibreHalf);
    const gpu = await fibreThroatGpu(dev2d, p, p.fibreHalf);
    assertBitEqual(gpu, cpu, 'mock-gpu 2d-dispatch 65x64');
  }

  // 4. Empty grid
  {
    const empty = await fibreThroatGpu(device, {
      w: 0, h: 0, fibre: new Float32Array(0), proud: new Float32Array(0), fdx: new Float32Array(0), fdy: new Float32Array(0),
    }, 3);
    assert.equal(empty.length, 0);
  }

  // 5. All adversarial edge cases
  for (const c of buildAdversarialCases()) {
    const cpu = fibreThroat(c, c.half);
    const gpu = await fibreThroatGpu(device, c, c.half);
    assertBitEqual(gpu, cpu, `mock-gpu ${c.name}`);
  }

  // 6. Resident encodeFibreThroatGpu supports bOut aliasing bFibre or bProud without validation errors
  {
    const p = makePaper(32, 24, { seed: 5, mmPerCell: 0.26 });
    const cpu = fibreThroat(p, p.fibreHalf);
    const bytes = p.n * 4;
    const mk = arr => {
      const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(b, 0, arr);
      return b;
    };
    for (const alias of ['fibre', 'proud']) {
      const bFibre = mk(p.fibre), bProud = mk(p.proud), bFdx = mk(p.fdx), bFdy = mk(p.fdy);
      const bOut = alias === 'fibre' ? bFibre : bProud;
      const bRead = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const enc = device.createCommandEncoder();
      const scratch = await encodeFibreThroatGpu(device, enc, { w: p.w, h: p.h, half: p.fibreHalf, bFibre, bProud, bFdx, bFdy, bOut });
      enc.copyBufferToBuffer(bOut, 0, bRead, 0, bytes);
      device.queue.submit([enc.finish()]);
      await bRead.mapAsync(GPUMapMode.READ);
      const got = new Float32Array(bRead.getMappedRange(0, bytes)).slice();
      bRead.unmap();
      scratch.destroy();
      for (const b of [bFibre, bProud, bFdx, bFdy, bRead]) b.destroy();
      assertBitEqual(got, cpu, `resident alias ${alias}`);
    }
  }
});

test('fibreThroatGpu rejects missing device and oversized bindings before GPU allocation', async () => {
  const z = new Float32Array(64);
  await assert.rejects(fibreThroatGpu(null, { w: 8, h: 8, fibre: z, proud: z, fdx: z, fdy: z }, 2), /no WebGPU device/);
  for (const limit of ['maxStorageBufferBindingSize', 'maxBufferSize']) {
    const dev = {
      limits: { maxStorageBufferBindingSize: 1e9, maxBufferSize: 1e9, [limit]: 4096 },
      createBuffer() { assert.fail('must reject before any GPU buffer allocation'); },
      pushErrorScope() { assert.fail('must reject before pipeline creation'); },
    };
    await assert.rejects(fibreThroatGpu(dev, { w: 8, h: 8, fibre: z, proud: z, fdx: z, fdy: z }, 2), /exceeds device limits/);
  }
  assert.ok(fibreThroatBufferSizes(256, 192).every(s => Number.isSafeInteger(s) && s > 0));
});

test('hardware WebGPU fibreThroatGpu and makePaperGpu match CPU fibreThroat bit-for-bit', async t => {
  const ctx = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  if (!ctx) { t.skip('no WebGPU adapter'); return; }
  const { device } = ctx;
  try {
    // 1. Exact 256x192 (49,152 cells) parity
    for (const [name, w, h, opts] of [
      ['256x192-seed1-cold', 256, 192, { seed: 1, mmPerCell: 0.26 }],
      ['96x64-seed19-cold', 96, 64, { seed: 19, mmPerCell: 0.26 }],
      ['128x96-seed3-rough', 128, 96, { seed: 3, mmPerCell: 0.26, relief: 'rough' }],
      ['96x96-seed9-hot', 96, 96, { seed: 9, mmPerCell: 0.25, relief: 'hot' }],
      ['64x48-seed7-nonphys', 64, 48, { seed: 7, scale: 2, toothScale: 0.5 }],
    ]) {
      const p = makePaper(w, h, opts);
      const cpu = fibreThroat(p, p.fibreHalf);
      const gpu = await fibreThroatGpu(device, p, p.fibreHalf);
      assertBitEqual(gpu, cpu, `hardware ${name}`);
    }

    // 2. Multi-chunk sequential zscore on real hardware
    {
      const p = makePaper(96, 64, { seed: 19, mmPerCell: 0.26 });
      const cpu = fibreThroat(p, p.fibreHalf);
      const gpu = await fibreThroatGpu(device, p, p.fibreHalf, { chunkSize: 1024 });
      assertBitEqual(gpu, cpu, 'hardware multi-chunk seed=19');
    }

    // 3. Adversarial edge cases on real hardware
    for (const c of buildAdversarialCases()) {
      const cpu = fibreThroat(c, c.half);
      const gpu = await fibreThroatGpu(device, c, c.half);
      assertBitEqual(gpu, cpu, `hardware ${c.name}`);
    }

    // 4. makePaperGpu throat matches CPU fibreThroat on the GPU paper's own (fibre, proud, fdx, fdy) bit-for-bit
    for (const opts of [
      { seed: 19, mmPerCell: 0.26, coldPress: { mmPerCell: 0.26, relief: 'cold' } },
      { seed: 9, scale: 2, toothScale: 0.5 },
    ]) {
      const pGpu = await makePaperGpu(device, 64, 48, opts, { throat: 'gpu' });
      const cpuOnGpuFields = fibreThroat(pGpu, pGpu.fibreHalf);
      assertBitEqual(pGpu.throat, cpuOnGpuFields, `makePaperGpu throat seed=${opts.seed}`);
    }
  } finally {
    destroyAuxGpuDevice();
  }
});

test('the paint device creates exact four packed paper planes without mapping fibre throats', async t => {
  const { GpuSheet, paperPlanes } = await import('./stepfull.mjs');
  const { createSheet, DEFAULTS } = await import('../sheet.mjs');
  const { instrumentDispatches } = await import('./dispatch-profile.mjs');
  const ctx = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; });
  if (!ctx) { t.skip('no WebGPU adapter'); return; }
  const { device } = ctx, p = instrumentDispatches(device), w = 72, h = 48, n = w*h;
  try {
    for (const [key, opts] of [['cold', { seed: 19, mmPerCell: .26, coldPress: { mmPerCell: .26 } }], ['plain', { seed: 9, scale: 2 }]]) {
      await makePaperGpu(device, w, h, opts, { reliefSamples: false }); // warm the relief maker equally
      p.op = `${key}-aux-reference`;
      const expected = await makePaperGpu(device, w, h, opts, { reliefSamples: false });
      p.op = `${key}-aux-paint-device`;
      const deferred = await makePaperGpu(device, w, h, opts, { reliefSamples: false, throat: 'paint-device' });
      assert.equal(deferred.throat, undefined); assert.equal(deferred.throatOnPaintDevice, true);
      assert.deepEqual(p.readbacks[`${key}-aux-paint-device`], p.readbacks[`${key}-aux-reference`]);
      const layout = paperPlanes(expected,n), pigment = { K:[.1,.3,.7], S:[.05,.03,.01], rho:.05, omega:1.4, gamma:.2 };
      p.op = `${key}-paint-init`;
      const live = await GpuSheet.create(device,createSheet(deferred,[pigment]),DEFAULTS,{resident:true,lazyPipelines:true});
      try {
        assert.ok((p.readbacks[p.op]?.bytes ?? 0) < n*4, 'no physical field mapped on paint device');
        assert.equal(p.kernels['fibre-throat-evenly_map'].ops[p.op], 1, 'the real resident kernel wrote the binding');
        t.diagnostic(`${key}: auxiliary ${JSON.stringify(p.readbacks[`${key}-aux-paint-device`])}; paint init ${JSON.stringify(p.readbacks[p.op] ?? {n:0,bytes:0})}`);
        p.op = 'test-only-paper-comparison';
        for (const [buffer,key] of [['PAPER','P4'], ['PAPER2','P2'], ['PAPER3','P3'], ['BPAP','PB']]) {
          const rb = device.createBuffer({size:n*16,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
          const enc = device.createCommandEncoder(); enc.copyBufferToBuffer(live.b[buffer],0,rb,0,n*16);device.queue.submit([enc.finish()]);
          await rb.mapAsync(GPUMapMode.READ);
          assert.deepEqual(new Uint32Array(rb.getMappedRange()),new Uint32Array(layout[key].buffer),`${buffer} bit parity`);
          rb.unmap();rb.destroy();
        }
      } finally { await device.queue.onSubmittedWorkDone(); live.destroy(); }
    }
  } finally { p.op='init'; destroyAuxGpuDevice(); }
});
