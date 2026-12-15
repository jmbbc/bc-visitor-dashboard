import test from 'node:test';
import assert from 'node:assert/strict';
import {isClearedUnit,canRepriceBeforeEntry,planClearedUnit,createClearedUnitStore} from '../js/cleared-unit-store.mjs';
const row=(id,start='2026-10-13',end='2026-10-15',cat=2)=>({id,hostUnit:'TEST',category:'Pelawat',vehicleType:'Kereta / 4x4',stayOver:'Yes',status:'Pending Payment',eta:start+'T00:00:00+08:00',etd:end+'T00:00:00+08:00',createdAt:start,vehicleNo:'CAR1',unitCategory:'Kategori '+cat,unitArrears:true,unitArrearsAmount:100,parkingPriorState:{exists:false},parkingQuote:{mainTotalSen:1000,mainStartDay:1}});
const charge={amountSen:1000,paidSen:0,paymentStatus:'unconfirmed'};
test('only explicit zero arrears triggers the policy',()=>{assert.ok(isClearedUnit({arrears:false,arrearsAmount:0}));for(const u of [{},{arrears:false},{arrears:true,arrearsAmount:0},{arrears:false,arrearsAmount:10}])assert.equal(isClearedUnit(u),false);});
test('paid, manual, checked-in, checked-out and cancelled records are protected',()=>{const r=row('a');for(const status of ['Checked In','Checked Out','Cancelled Before Entry'])assert.equal(canRepriceBeforeEntry({...r,status},charge),false);for(const patch of [{paidSen:100},{lastReceiptId:'receipt'},{lastChangeId:'manual'},{paymentStatus:'paid'},{paidSen:undefined}])assert.equal(canRepriceBeforeEntry(r,{...charge,...patch}),false);assert.equal(canRepriceBeforeEntry({...r,checkedInAt:'date'},charge),false);assert.equal(canRepriceBeforeEntry({...r,parkingReviewRequired:true},charge),false);});
test('unpaid category 2 becomes category 1 and three days become free',()=>{const p=planClearedUnit([row('a')],new Map([['a',charge]]),'TEST');assert.equal(p.eligible[0].unitCategory,'Kategori 1');assert.equal(p.plans[0].totalSen,0);assert.deepEqual(p.plans[0].lines.map(l=>l.amountSen),[0,0,0]);});
test('additional vehicle still costs RM20 for two overlapping days',()=>{const r={...row('a'),vehicleNumbers:['CAR1','CAR2'],vehicleRowsDetailed:[{plate:'CAR1'},{plate:'CAR2',startDate:'2026-10-13',endDate:'2026-10-14'}]};const p=planClearedUnit([r],new Map([['a',charge]]),'TEST');assert.equal(p.plans[0].totalSen,2000);});
test('continuing category 2 usage does not receive a false cooldown reset',()=>{const a={...row('a','2026-10-10','2026-10-12'),status:'Checked Out'},b=row('b');const p=planClearedUnit([a,b],new Map([['a',{...charge,paidSen:1000,paymentStatus:'paid'}],['b',charge]]),'TEST');assert.deepEqual(p.eligible.map(x=>x.id),['b']);assert.equal(p.plans[0].totalSen,1500);});
test('completed three day cooldown starts free category 1 entitlement',()=>{const a={...row('a','2026-10-07','2026-10-09'),status:'Checked Out'},b=row('b');const p=planClearedUnit([a,b],new Map([['a',{...charge,paidSen:1000}],['b',charge]]),'TEST');assert.equal(p.plans[0].totalSen,0);});
test('repeating the update is idempotent and other categories are not changed',()=>{const r={...row('a'),unitCategory:'Kategori 1',unitArrears:false,unitArrearsAmount:0};assert.equal(planClearedUnit([r,{...row('b'),category:'Homestay'}],new Map(),'TEST').eligible.length,0);});
function memoryStore(r,c=charge){const db=new Map([['units/TEST',{arrears:false,arrearsAmount:0}],['responses/a',r],['overnightLocks/unit-TEST',{responseId:'a'}],['parkingCharges/a',c]]),writes=[];let seq=0;const snapshot=path=>({id:path.split('/').at(-1),ref:path,exists:()=>db.has(path),data:()=>db.get(path)});const sdk={doc:(...x)=>x.length===1?x[0]+'/auto'+(++seq):x.filter(v=>v!==db).join('/'),collection:(...x)=>x.filter(v=>v!==db).join('/'),query:()=>'',where:()=>{},limit:()=>{},getDocs:async()=>({size:1,docs:[snapshot('responses/a')]}),serverTimestamp:()=>({seconds:1}),Timestamp:{fromDate:d=>d.toISOString()},runTransaction:async(_,fn)=>fn({get:async path=>snapshot(path),set:(...args)=>writes.push(['set',...args]),update:(...args)=>writes.push(['update',...args])})};const user={uid:'ADMIN',getIdTokenResult:async()=>({claims:{admin:true}})};return {db,store:createClearedUnitStore({db,auth:{currentUser:user},sdk}),writes};}
test('transaction updates official charge, response, counter and audit together',async()=>{const {store,writes}=memoryStore(row('a'));assert.equal((await store.reprice('TEST')).count,1);assert.ok(writes.some(w=>w[1]==='parkingCharges/a'&&w[2].amountSen===0));assert.ok(writes.some(w=>w[1]==='responses/a'&&w[2].unitArrearsAmount===0));assert.ok(writes.some(w=>w[1]==='overnightLocks/unit-TEST'));assert.ok(writes.some(w=>w[1].startsWith('audit/')));});
test('fresh transaction payment/check-in state prevents all writes',async()=>{for(const [r,c] of [[row('a'),{...charge,paidSen:1000,paymentStatus:'paid'}],[{...row('a'),status:'Checked In'},charge]]){const {store,writes}=memoryStore(r,c);assert.equal((await store.reprice('TEST')).count,0);assert.equal(writes.length,0);}});

test('one unpaid booking reprices 1 to 2 then back to 1 at RM0.50',async()=>{
 const initial={...row('a',undefined,undefined,1),unitArrears:false,unitArrearsAmount:0,status:'Pending',parkingQuote:{mainTotalSen:0,mainStartDay:1}};
 const {db,store,writes}=memoryStore(initial,{amountSen:0,paidSen:0,paymentStatus:'no_charge'});
 for(const [balance,label,expected] of [
  [{arrears:true,arrearsAmount:100},'Kategori 2',1000],
  [{arrears:false,arrearsAmount:0.50},'Kategori 1',0]
 ]){
  db.set('units/TEST',balance);
  assert.equal((await store.reprice('TEST')).count,1);
  for(const [op,path,value] of writes.splice(0)){
   db.set(path,op==='update'?{...db.get(path),...value}:value);
  }
  assert.equal(db.get('responses/a').unitCategory,label);
  assert.equal(db.get('responses/a').unitArrearsAmount,balance.arrearsAmount);
  assert.equal(db.get('responses/a').parkingQuote.mainTotalSen,expected);
  assert.equal(db.get('parkingCharges/a').amountSen,expected);
  assert.equal((await store.reprice('TEST')).count,0);
  assert.equal(writes.length,0);
 }
});
test('legacy automatic adjustment can be recalculated, but a manual one stays protected',async()=>{
 for(const [reason,count] of [['Tunggakan selesai sebelum check-in',1],['Manual',0]]){
  const {db,store}=memoryStore({...row('a'),unitCategory:'Kategori 1'},{...charge,lastChangeId:'prior'});
  db.set('units/TEST',{arrears:true,arrearsAmount:100});
  db.set('parkingCharges/a/changes/prior',{reason});
  assert.equal((await store.reprice('TEST')).count,count);
 }
});
