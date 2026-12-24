import {parentPort,workerData} from 'node:worker_threads';
import {createSwatchCalibration, swatchInputs, validateDryMark} from './calibration.mjs';
import {cachedStepSync} from '../planner/config/run-cache.mjs';
const track={start(){},stop(){return [];},current(){return null;},replay(){}};
const {config,cache}=workerData,swatches=createSwatchCalibration(config);
parentPort.on('message',job=>{
 try {
  const lay=()=>{
   if(job.kind!=='mark')return {reading:swatches.scrapSwatches([job.T],undefined,{damp:job.kind==='damp'})[0]};
   // a mark whose trials fail is the painter's to deal with (it tries its passage's longer strokes): the reason goes back with the reading
   const reading=swatches.scrapMark(job.T,job.mark);let validated=null;
   try{validated=validateDryMark(config,job.T,job.mark,reading);}catch(error){validated={error:error.message};}
   return {reading,...(validated?{validated}:{})};
  };
  let result=cachedStepSync({...cache,track,name:'passage-swatch',inputs:swatchInputs(config,job)},lay);
  // a touch too small for a scrap was tried on this sheet's own paper: another sheet's is another reading
  const {reading:read}=result.value;
  if((read?.executionPaperSample??read?.plain?.executionPaperSample)&&result.cached)result=cachedStepSync({...cache,track,name:'passage-swatch',inputs:{config,job}},lay);
  parentPort.postMessage({value:result.value.reading,validated:result.value.validated,cached:result.cached});
 }catch(error){parentPort.postMessage({error:{message:error.message,stack:error.stack}});}
});
