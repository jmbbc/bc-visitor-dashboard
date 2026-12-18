import {readSummary} from '../js/unit-summary.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
test('admin saves only totals, staff reuse one read, expiry and refresh rebuild',async()=>{
 let data,reads=0,writes=0;
 const sdk={doc:(_,name)=>name,serverTimestamp:()=>({toMillis:()=>Date.now()}),
 setDoc:async(_,value)=>{data=value;writes++},collection:()=>null,query:()=>null,where:()=>null,limit:()=>null,
 getDocsFromServer:async()=>{reads++;return {docs:[],size:0}},
 getDocFromServer:async name=>{reads++;return {data:()=>name==='responses'?{hostUnit:'A',category:'Pelawat',status:'Pending'}:name==='parkingCharges'?{registrationId:'id',paidSen:0,amountSen:500}:data}}};
 const read=options=>readSummary(null,sdk,'id','A',options);
 assert.equal((await read({admin:true})).total,500);
 assert.equal(writes,1);assert.equal(data.count,0);assert.equal(data.unknown,undefined);
 reads=0;assert.equal((await read()).cached,true);assert.equal(reads,1);
 assert.equal((await read({refresh:true})).total,500);assert.equal(writes,1);
 data.checkedAt={toMillis:()=>Date.now()-301000};
 assert.equal((await read({admin:true})).total,500);assert.equal(writes,2);
 sdk.setDoc=async()=>{throw Error('offline')};
 assert.equal((await read({admin:true,refresh:true})).saveFailed,true);
});
