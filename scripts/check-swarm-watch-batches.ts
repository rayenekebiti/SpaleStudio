import assert from 'node:assert/strict';
import { deliverImmutableBatches } from '../src/renderer/lib/swarm/immutable-batches';

async function main() {
  const receipts = new Set<string>();
  const readSizes: number[] = [];
  const applied: number[] = [];
  let alive=true, failCommit=false, cancelRead=false, commits=0;
  const input={
    keys:Array.from({length:100},(_,i)=>String(i)),alive:()=>alive,
    unseen:async(keys:string[])=>keys.filter(key=>!receipts.has(key)),
    read:async(keys:string[])=>{readSizes.push(keys.length);if(cancelRead)alive=false;return keys;},
    parse:(text:string)=>Number(text),compare:(a:number,b:number)=>a-b,
    deliver:async(values:number[])=>{applied.push(...values);},
    commit:async()=>{commits++;if(failCommit)throw Error('disk full');},
    acknowledge:async(keys:string[])=>{for(const key of keys)receipts.add(key);},remembered:()=>{},
  };
  failCommit=true;await assert.rejects(deliverImmutableBatches(input));assert.equal(receipts.size,0,'no receipt before durable snapshot');
  failCommit=false;applied.length=0;await deliverImmutableBatches(input);
  assert.equal(receipts.size,100);assert.deepEqual(applied,Array.from({length:100},(_,i)=>i));assert.equal(Math.max(...readSizes),32);
  const reads=readSizes.length;await deliverImmutableBatches(input);assert.equal(readSizes.length,reads,'receipt survives local cache expiry/reload');
  receipts.clear();applied.length=0;cancelRead=true;await deliverImmutableBatches(input);assert.equal(applied.length,0);assert.equal(receipts.size,0,'destroy/project switch during read cannot apply or acknowledge');
  assert.ok(commits>=4);
  console.log('Immutable watcher batches: 32-file maximum, ordered delivery, disk-failure retry, durable deduplication and cancellation passed.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
