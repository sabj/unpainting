import test from 'node:test';
import assert from 'node:assert/strict';
import { GpuLink, attachGpu } from './link.mjs';
import { Engine } from './engine-core.mjs';
import { createSheet, DEFAULTS } from '../sheet.mjs';
import { makePaper } from '../paper.mjs';
import { createBrush, dip, stroke } from '../brush.mjs';
import { receiptStride, simulateReceiptAppend, SH_RECEIPT_IDX } from './brush-receipts.mjs';

function fixture(instrument = true) {
  const w = 8, h = 8, n = w * h, K = 1, planes = 7;
  const sheet = { w, h, n, K, layers: [], steps: 0, W: new Float32Array(n), s: new Float32Array(n),
    M: new Uint8Array(n), ever: new Uint8Array(n), G: [new Float32Array(n)], P: [new Float32Array(n)], D: [new Float32Array(n)] };
  const trace = [], gpu = new Float32Array(n * planes);
  let link;
  const dispatch = msg => {
    trace.push({ op: msg.op, rect: msg.rect && [...msg.rect] });
    if (msg.op === 'step') for (let i = 0; i < n; i++) gpu[i] *= .9;
    if (msg.op === 'up' || msg.op === 'down') {
      const [x, y, rw, rh] = msg.rect, a = rw * rh;
      for (let p = 0; p < planes; p++) for (let dy = 0; dy < rh; dy++) for (let dx = 0; dx < rw; dx++) {
        const gi = p * n + (y + dy) * w + x + dx, ri = p * a + dy * rw + dx;
        if (msg.op === 'up') gpu[gi] = (msg.data ?? link.rectData)[ri];
        else link.rectData[ri] = gpu[gi];
      }
    }
  };
  link = new GpuLink({ postMessage: dispatch }, { rectData: new Float32Array(n * planes) }, sheet);
  link.call = dispatch;
  if (!instrument) link.recordTransfer = () => {};
  return { sheet, link, gpu, trace };
}
test('GPU initialization transfers private copies and retains owner arrays and Buffer masks',t=>{
  const sheet=createSheet(makePaper(8,8),[{K:[1,1,1],S:[.1,.1,.1],rho:.05,omega:1,gamma:0}]);
  sheet.G[0][3]=.125;sheet.D[0][3]=.25;sheet.P[0][3]=.5;
  sheet.layers.push([new Float32Array(sheet.n).fill(.125)]);
  sheet.resist=Buffer.alloc(sheet.n);sheet.resist[7]=1;
  const planes=[sheet.W,sheet.s,sheet.M,sheet.ever,...sheet.G,...sheet.D,...sheet.P,...sheet.layers[0],sheet.resist];
  const before=planes.map(a=>Uint8Array.from(new Uint8Array(a.buffer,a.byteOffset,a.byteLength)));
  const info=attachGpu(sheet,{...DEFAULTS,edgeEvap:0},{mode:process.env.GPU_REQUIRED?'on':'auto',log:()=>{}});
  if(info.backend!=='gpu'){t.skip('GPU unavailable');return;}
  try{
    planes.forEach((a,i)=>assert.deepEqual(new Uint8Array(a.buffer,a.byteOffset,a.byteLength),before[i]));
    sheet._gpu.call({op:'delta',sumMask:1});
    assert.equal(sheet._gpu.sumData[3],.875);
  }finally{sheet._gpu.close();}
});


test('initial pigment masks retain numeric semantics for signed zeros, NaNs, subviews and tails',()=>{
 for(let n=1;n<=17;n++){
  const planes=Array.from({length:5},()=>new Float32Array(n+2).subarray(1,n+1));
  planes[0].fill(-0);planes[1][n-1]=NaN;planes[2][0]=Number.MIN_VALUE;planes[3][n-1]=-.25;
  let expected=0;
  for(let k=0;k<planes.length;k++)if(planes[k].some(v=>v!==0))expected|=1<<k;
  assert.equal(GpuLink.maskOf(planes.length,k=>planes[k],n),expected);
  assert.equal(GpuLink.maskOf(planes.length,k=>Array.from(planes[k]),n),expected);
 }
});

test('paper answers are kept for exactly the cells asked, eight at a time',()=>{
  const {sheet,link}=fixture();
  link.stale=true;link.fresh.stale();
  let calls=0;
  link.call=msg=>{
    assert.equal(msg.op,'paperGate');calls++;
    link.rectData.fill(0);link.rectData[0]=.003;link.rectData[2]=1;
  };
  for(let offset=0;offset<12;offset++){
    const cells=Array.from({length:40},(_,i)=>(i+offset)%sheet.n);
    assert.ok(link.measurePaper(sheet,cells,null,false).dry);
    for(const gate of [...link.paper.gates])assert.ok(link.measurePaper(sheet,Array.from(gate.cells),null,false).dry);
    assert.equal(calls,offset+1,'every kept answer is reused');
    assert.ok(link.paper.gates.length<=8);
  }
});

test('resident section strokes carry undipped masks, clear restore on dip, and append indexed receipts without brushState reads', async () => {
  const paper = makePaper(24, 24);
  const pigments = [{ K: [1, 1, 1], S: [0, 0, 0] }, { K: [0, 1, 0], S: [0, 0, 0] }];
  const sheet = createSheet(paper, pigments);
  const posted = [], called = [];
  const receiptBuf = new Uint32Array(16 * receiptStride(sheet.K));
  const link = new GpuLink({ postMessage: m => posted.push(m) }, { rectData: new Float32Array(24 * 24 * 10) }, sheet, { resident: true });
  link.call = m => {
    called.push(m);
    if (m.op === 'brushReceipts') {
      m.out.set(receiptBuf.subarray(0, m.count * receiptStride(m.K)));
    }
  };
  sheet._gpu = link;
  link.needFullUp = false;
  link.topMask = 2;

  const b = createBrush({ model: 'section', radius: 3, bristles: 8, capacity: 40, belly: 4 });
  const path = [{ x: 4, y: 12, p: 1 }, { x: 18, y: 12, p: 1 }];
  dip(b, { water: 0.4, conc: [0.25, 0] });
  stroke(b, sheet, path, { _recordReceipt: true });
  const firstIdx = b._pend.receiptIndex;
  assert.equal(firstIdx, 0);

  link.wetMask = 0;
  link.topMask = 0;
  stroke(b, sheet, path, { _recordReceipt: true });
  assert.equal(link.wetMask, 3, 'undipped continuation keeps picked-up sheet channels active');
  assert.equal(b._pend.receiptIndex, 1);

  link.wetMask = 0;
  dip(b, { water: 0.4, conc: [0, 0] });
  stroke(b, sheet, path, { _recordReceipt: true });
  assert.equal(link.wetMask, 0, 'fresh clean-water dip clears prior resident brush pigment mask');
  assert.equal(b._pend.receiptIndex, 2);

  assert.equal(called.filter(m => m.op === 'brushState').length, 0);
  assert.equal(link.stats.brushReads ?? 0, 0);
  const strokes = posted.filter(m => m.op === 'sectionStroke');
  assert.equal(strokes.length, 3);
  assert.equal(strokes[0].info.cont, 0);
  assert.equal(strokes[0].info.receiptIndex, 0);
  assert.equal(strokes[1].info.cont, 2);
  assert.equal(strokes[1].info.restore, strokes[0].info.state);
  assert.equal(strokes[1].info.receiptIndex, 1);
  assert.equal(strokes[2].info.cont, 1);
  assert.equal(strokes[2].info.restore, undefined);
  assert.equal(strokes[2].info.receiptIndex, 2);

  // Simulate GPU post-stroke depletion on each posted BSTR and append compact receipts into receiptBuf.
  const expected = [];
  for (let i = 0; i < strokes.length; i++) {
    const f32 = strokes[i].data;
    const u32 = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
    assert.equal(u32[SH_RECEIPT_IDX], i);
    const lanes = u32[0], K = u32[1], offH = u32[27], hs = u32[29];
    // For cont === 2, simulate GPU restore from previous stroke's hairs+belly before depleting further.
    if (strokes[i].info.cont === 2) {
      f32.set(strokes[i - 1].data.subarray(offH, offH + (lanes + 1) * hs), offH);
    }
    let water = 0;
    const pig = new Array(K).fill(0);
    for (let j = -1; j < lanes; j++) {
      const o = offH + (j < 0 ? lanes : j) * hs;
      f32[o] = Math.fround(f32[o] * 0.75);
      water += f32[o];
      for (let k = 0; k < K; k++) {
        f32[o + 4 + k] = Math.fround(f32[o + 4 + k] * 0.6);
        pig[k] += f32[o + 4 + k];
      }
    }
    simulateReceiptAppend(f32, receiptBuf);
    expected.push({ waterMass: water, pigmentMass: pig, pigmentConcentration: pig.map(p => (water > 0 ? p / water : 0)) });
  }

  const resolved = link.readBrushReceipts();
  assert.equal(resolved.length, 3);
  assert.equal(link.stats.brushReads ?? 0, 0);
  assert.equal(link.stats.brushReceiptReads, 1);
  assert.equal(called.filter(m => m.op === 'brushReceipts').length, 1);
  assert.deepEqual(resolved, expected);

  // Engine.brushReceipts waits for in-flight sectionStroke queuing and preserves continuation masks.
  let releaseStroke;
  const strokeGate = new Promise(r => { releaseStroke = r; });
  let flushed = 0, readCount = 0;
  const acts = [];
  const engine = Object.assign(Object.create(Engine.prototype), {
    options: { asyncDry: true, ignoreSignedZero: true, profileSerial: false },
    wetMask: 0,
    topMask: 2,
    brushMasks: new Map(),
    onBrush() {},
    later() {},
    gpu: {
      K: 2,
      setAct(m) { acts.push(m); },
      flushStrokes() { flushed++; },
      sectionBrush: {
        async readReceipts(count, K) {
          readCount = count;
          return receiptBuf.subarray(0, count * receiptStride(K));
        },
      },
      async runSectionStroke(_data, info) {
        if (info.receiptIndex === 2) await strokeGate;
        return null;
      },
    },
  });
  for (const s of strokes) {
    if (s.info.cont === 2 || s.info.cont === 1) { engine.wetMask = 0; engine.topMask = 0; }
    await engine.sectionStroke(s);
  }
  assert.deepEqual(acts, [3, 3, 0]);
  const out = new Uint32Array(new SharedArrayBuffer(3 * receiptStride(2) * 4));
  let done = false;
  const reading = engine.brushReceipts({ count: 3, K: 2, out }).then(() => { done = true; });
  await Promise.resolve();
  assert.equal(done, false, 'brushReceipts waits for in-flight sectionStroke queuing');
  releaseStroke();
  await reading;
  assert.equal(done, true);
  assert.equal(flushed, 1);
  assert.equal(readCount, 3);
});
