import fs from 'node:fs';
import path from 'node:path';
import { creditExecutedInk } from '../../planner/config/executed-plan-credit.mjs';
import { inkExecution } from '../../planner/config/execution-delivery.mjs';

/** Install the real measured drawing receipt and post-drawing reconciliation. */
export function installDrawingExecution(ctx,{geometry,out}) {
ctx.EXECUTED_INK_PATHS=[];
ctx.finishDrawingExecution=()=>{
 const {w,h,mm}=geometry();
 const satisfied=creditExecutedInk(ctx.layers,ctx.EXECUTED_INK_PATHS,w,h,mm);
 ctx.layers=ctx.layers.filter(l=>l.shapes.length||l._erase||l._lift||l._blot);
 if(ctx.VALUE_PLAN){
  ctx.VALUE_PLAN.layers=ctx.layers;ctx.VALUE_PLAN.summary.executedInkSatisfied=satisfied;ctx.VALUE_PLAN.summary.drawn=ctx.EXECUTED_INK_PATHS.length>0;
  const pending=new Map(ctx.layers.flatMap(l=>l.shapes.map(sh=>[sh._valuePlan?.id,sh])));
  for(const instruction of ctx.VALUE_PLAN.instructions??[])if(satisfied.some(s=>s.passage===instruction.id)){
   const sh=pending.get(instruction.id);
   Object.assign(instruction,sh?{...sh._valuePlan,area:sh.area}:{strokes:[],area:0,executionStatus:'satisfied by executed ink'});
  }
 }
 fs.writeFileSync(path.join(out,'drawing-execution.json'),JSON.stringify({paths:ctx.EXECUTED_INK_PATHS,satisfied},null,2));
};
ctx.recordInkExecution=(path,cells,medium,deposited)=>{
 const receipt=inkExecution(path,cells,medium,deposited);
 if(receipt)ctx.EXECUTED_INK_PATHS.push(receipt);
};
}
