import {parentPort,workerData} from 'node:worker_threads';
import {createSwatchCalibration, trySwatch} from './calibration.mjs';
const {config,cache,list,turn,gpu,port}=workerData,swatches=createSwatchCalibration(config),tried=job=>trySwatch(swatches,config,cache,job);
if(list){
 // marks tried ahead of the painting (calibration.mjs swatchesAhead): the next of the GPU's or the processor's, until none is left
 const next=i=>list[i][Atomics.add(turn,i,1)];
 for(let j;(j=(gpu&&next(0))||next(1));){port.postMessage({key:j[0],result:tried(j[1])});Atomics.add(turn,2,1);Atomics.notify(turn,2);}
}else parentPort.on('message',job=>parentPort.postMessage(tried(job)));
