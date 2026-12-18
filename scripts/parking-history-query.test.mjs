import test from 'node:test';
import assert from 'node:assert/strict';
import {loadParkingHistory} from '../js/parking-history-query.mjs';
function fixture(values){
 const docs=values.map((stayOver,i)=>({ref:'ref-'+i,data:()=>({stayOver})}));
 return {collection:()=>({}),where:(field,op,value)=>({field,value}),limit:n=>({n}),startAfter:doc=>({cursor:docs.indexOf(doc)}),
 query:(_, ...constraints)=>constraints,getDocs:async constraints=>{
  const start=(constraints.find(c=>c.cursor!==undefined)?.cursor??-1)+1;
  const page=docs.slice(start,start+constraints.find(c=>c.n).n);
  return {docs:page,size:page.length};
 }};
}
test('pages past 100 and retains legacy overnight casing',async()=>{
 const sdk=fixture(Array.from({length:163},(_,i)=>i%2?'YES':'No'));
 const refs=await loadParkingHistory({db:{},sdk,unit:'B2-15-9'});
 assert.equal(refs.length,81);assert.equal(refs.at(-1),'ref-161');
});
test('empty history and safety limit',async()=>{
 assert.deepEqual(await loadParkingHistory({db:{},sdk:fixture([]),unit:'A'}),[]);
 await assert.rejects(loadParkingHistory({db:{},sdk:fixture(Array(401).fill('Yes')),unit:'A'}),/Terlalu banyak/);
});
