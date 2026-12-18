import {createPaymentStore} from '../js/payment-store.mjs';
import {parkingVehicleClass,isParkingExempt} from '../js/parking-vehicle-type.mjs';
import {readFileSync} from 'node:fs';import vm from 'node:vm';import assert from 'node:assert/strict';
import {initializeTestEnvironment,assertFails} from '@firebase/rules-unit-testing';import * as sdk from 'firebase/firestore';
import {createUnitParkingLedgerStore} from '../js/parking-unit-ledger-store.mjs';import {createUnusedParkingStore} from '../js/parking-unused-store.mjs';import {quoteFromUnitState} from '../js/unit-cooldown.mjs';import {malaysiaDate} from '../js/charge-explanation-model.mjs';import {createRegistrationVerification,verificationExpiryDate,isVerificationCode} from '../js/registration-verification.mjs';
const env=await initializeTestEnvironment({projectId:'demo-parking-unused',firestore:{host:'127.0.0.1',port:8148,rules:readFileSync(process.env.PARKING_TEST_RULES||new URL('../private-reports/parking-ledger-staged.rules',import.meta.url),'utf8')}});
const db=env.authenticatedContext('admin',{admin:true}).firestore(),publicDb=env.unauthenticatedContext().firestore(),auth={currentUser:{uid:'admin',getIdTokenResult:async()=>({claims:{admin:true}})}};
const source=readFileSync(new URL('../js/visitor.js',import.meta.url),'utf8'),body=source.slice(source.indexOf('async function createResponseWithDedupe(payload){'),source.indexOf('// Client-side duplicate protection'));let serial=0;
const state=(_unit,l)=>l?{unitId:'TEST',category:l.parkingCategory,mainUsageDays:l.mainUsageDays,cycleStart:malaysiaDate(l.cycleStart),lastMainEnd:malaysiaDate(l.lastMainEnd),lastAnyEnd:malaysiaDate(l.lastAnyEnd)}:null;
const prior=(_unit,l)=>l?{exists:true,category:l.parkingCategory,mainUsageDays:l.mainUsageDays,cycleStart:l.cycleStart,lastMainEnd:l.lastMainEnd,lastAnyEnd:l.lastAnyEnd,policyVersion:l.parkingPolicyVersion}:{exists:false};
const plain=value=>Array.isArray(value)?Array.from(value,plain):value&&value.constructor?.name==='Object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,plain(v)])):value;
const clientTransaction=(database,action)=>sdk.runTransaction(database,tx=>action({get:r=>tx.get(r),set:(r,d,o)=>o?tx.set(r,plain(d),o):tx.set(r,plain(d)),update:(r,d)=>tx.update(r,plain(d))}));
const context={parkingVehicleClass,isParkingExempt,collectVehicleSetFromPayloadLike:r=>r.vehicleNumbers||[],collectVehicleDetailsFromPayloadLike:r=>r.vehicleRowsDetailed||[],window:{__FIRESTORE:publicDb},Date,console,CLIENT_DEDUPE_WINDOW_MIN:0,clientIsoDateOnlyKey:malaysiaDate,_shortId:()=>String(++serial),doc:sdk.doc,_toDateOnly:x=>x,dateFromInputDateOnly:x=>new Date(x+'T00:00:00+08:00'),dedupeTransactionUnavailable:false,serverTimestamp:sdk.serverTimestamp,Timestamp:sdk.Timestamp,computeArrearsCategory:()=>2,parkingStateFromLock:state,parkingPriorStateFromLock:prior,quoteFromUnitState,runTransaction:clientTransaction,createRegistrationVerification,verificationExpiryDate,isVerificationCode};
vm.createContext(context);vm.runInContext(body,context);
const stamp=x=>sdk.Timestamp.fromDate(new Date(x+'T00:00:00+08:00'));
async function submit(start,end,plate,extra={}){return context.createResponseWithDedupe({...extra,vehicleType:'Kereta / 4x4',hostUnit:'TEST',hostName:'Owner',category:'Pelawat',visitorName:'Visitor',visitorPhone:'0123456789',hostPhone:'0123456789',vehicleNo:plate,vehicleNumbers:[plate],stayOver:'Yes',eta:stamp(start),etd:stamp(end),status:'Pending',unitCategory:'Kategori 2',unitArrearsAmount:100,amendToken:'test'});}
const ledger=createUnitParkingLedgerStore({db,auth,sdk}),unused=createUnusedParkingStore({db,auth,sdk});
try{
 await env.clearFirestore();
 for(const [end,expected] of [['2026-10-01',0],['2026-10-03',1000]]){
  const key='a'.repeat(32),ref=sdk.doc(publicDb,'parkingMessageCharges',key);
  assert.equal((await sdk.getDoc(ref)).exists(),false);
  const reg=await submit('2026-10-01',end,'TEST123',{waChargeKey:key});
  const result=await ledger.reconcile({unit:'TEST',queuedResponseId:reg.id});
  assert.deepEqual(result.messages,[{key,registrationId:reg.id,amountSen:expected}]);
  const data={registrationId:reg.id,amountSen:expected,at:sdk.serverTimestamp()};
  await assertFails(sdk.setDoc(ref,data));
  const adminRef=sdk.doc(db,'parkingMessageCharges',key);
  await assertFails(sdk.setDoc(adminRef,{...data,amountSen:999}));
  await sdk.setDoc(adminRef,data);
  assert.equal((await sdk.getDoc(ref)).data().amountSen,expected);
  await assertFails(sdk.getDocs(sdk.collection(publicDb,'parkingMessageCharges')));
  await env.clearFirestore();
  console.log('PASS WhatsApp',expected);
 }
 const early=await submit('2026-10-01','2026-10-01','ABC123');
 const second=await submit('2026-10-08','2026-10-08','DEF456');
 // A third request commits after the first history query but before the transaction.
 let third;
 const racingStore=createUnitParkingLedgerStore({db,auth,sdk:{...sdk,getDocs:async query=>{
  const docs=await sdk.getDocs(query);
  if(!third)third=await submit('2026-10-09','2026-10-09','GHI789');
  return docs;
 }}});
 await assert.rejects(racingStore.reconcile({unit:'TEST',queuedResponseId:second.id}),/berubah/);
 const jobRef=sdk.doc(db,'parkingLedgerQueue','TEST');
 assert.equal((await sdk.getDoc(jobRef)).data().status,'pending');
 const merged=await ledger.reconcile({unit:'TEST',queuedResponseId:third.id});
 assert.equal(merged.recalculated,3);
 for(const [entry,amount] of [[early,0],[second,0],[third,500]]){
  assert.equal((await sdk.getDoc(sdk.doc(db,'responses',entry.id))).data().parkingReviewRequired,false);
  assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges',entry.id))).data().amountSen,amount);
 }
 assert.equal((await sdk.getDoc(jobRef)).data().status,'done');
 assert.equal((await ledger.reconcile({unit:'TEST',queuedResponseId:third.id})).skipped,true);
 console.log('PASS three pending registrations across cycles, including a concurrent arrival');
 await env.clearFirestore();const a=await submit('2026-10-13','2026-10-14','VM 4200'),b=await submit('2026-10-14','2026-10-15','VM4200');const queue=await sdk.getDoc(sdk.doc(db,'parkingLedgerQueue','TEST'));assert.equal(queue.data().responseId,b.id);assert.equal((await sdk.getDocs(sdk.collection(db,'parkingCharges'))).size,0);await assertFails(sdk.getDoc(sdk.doc(publicDb,'responses',a.id)));await assertFails(sdk.getDoc(sdk.doc(publicDb,'parkingLedgerQueue','TEST')));console.log('PASS public overlap submissions enqueue without charges or private-history access');
 const result=await ledger.reconcile({unit:'TEST',queuedResponseId:b.id});assert.equal(result.affected,0);for(const id of [a.id,b.id])assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges',id))).data().amountSen,500);assert.equal((await sdk.getDoc(sdk.doc(db,'overnightLocks','unit-TEST'))).data().mainUsageDays,3);console.log('PASS anonymous submission to admin reconciliation charges shared date once');
 const c=await submit('2026-10-14','2026-10-14','OTHER');await ledger.reconcile({unit:'TEST',queuedResponseId:c.id});assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges',c.id))).data().amountSen,1500);console.log('PASS separate request different plate is additional');
 await unused.markUnused({registrationId:a.id,confirmId:a.id,reason:'Tidak digunakan'});assert.equal((await sdk.getDoc(sdk.doc(db,'responses',b.id))).data().parkingDailyBreakdown.find(l=>l.date==='2026-10-14').ownerId,b.id);assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges',c.id))).data().amountSen,1500);console.log('PASS removing owner preserves covered date and transfers ownership');
 await unused.markUnused({registrationId:b.id,confirmId:b.id,reason:'Tidak digunakan'});assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges',c.id))).data().amountSen,0);assert.equal((await sdk.getDoc(sdk.doc(db,'responses',c.id))).data().parkingDailyBreakdown[0].role,'main');console.log('PASS repeated correction promotes remaining additional vehicle and recalculates');
 await assertFails(sdk.setDoc(sdk.doc(publicDb,'parkingLedgerQueue','OTHER'),{unit:'OTHER',responseId:c.id,status:'pending',requestedAt:sdk.serverTimestamp()}));console.log('PASS queue forgery for unrelated unit denied');
 await env.clearFirestore();const future=await submit('2090-11-13','2090-11-14','OLD');await ledger.reconcile({unit:'TEST',queuedResponseId:future.id});
 const edited=await context.createResponseWithDedupe({vehicleType:'Kereta / 4x4',__amendResponseId:future.id,hostUnit:'TEST',hostName:'Owner',category:'Pelawat',visitorName:'Visitor',visitorPhone:'0123456789',hostPhone:'0123456789',vehicleNo:'NEW',vehicleNumbers:['NEW'],stayOver:'Yes',eta:stamp('2090-11-13'),etd:stamp('2090-11-14'),status:'Pending',unitCategory:'Kategori 2',unitArrearsAmount:100,amendToken:'test'});assert.equal(edited.amended,true);assert.equal((await sdk.getDoc(sdk.doc(db,'parkingLedgerQueue','TEST'))).data().status,'pending');await ledger.reconcile({unit:'TEST',queuedResponseId:future.id});assert.equal((await sdk.getDoc(sdk.doc(db,'responses',future.id))).data().parkingDailyBreakdown[0].plate,'NEW');console.log('PASS public self-edit preserves protected snapshot and queues updated plate for reconciliation');
 assert.equal((await ledger.reconcile({unit:'TEST',queuedResponseId:future.id})).skipped,true);console.log('PASS completed job is idempotent across admin clients');
const beforeCar=(await sdk.getDoc(sdk.doc(db,'overnightLocks','unit-TEST'))).data();
 for(const vehicleType of ['Motosikal','Pejalan Kaki']){const result=await context.createResponseWithDedupe({hostUnit:'TEST',hostName:'Owner',category:'Pelawat',visitorName:'Exempt',visitorPhone:'0191234567',hostPhone:'0123456789',vehicleType,vehicleNo:'MOTO1',vehicleNumbers:['MOTO1'],stayOver:'Yes',eta:stamp('2026-11-20'),etd:stamp('2026-11-22'),status:'Pending',unitCategory:'Kategori 3',unitArrearsAmount:999,amendToken:'exempt'});const registration=(await sdk.getDoc(sdk.doc(db,'responses',result.id))).data();assert.equal(registration.parkingQuote.mainTotalSen,0);assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges',result.id))).exists(),false);assert.equal((await sdk.getDoc(sdk.doc(db,'overnightLocks','unit-TEST'))).data().responseId,beforeCar.responseId);
 await assertFails(sdk.setDoc(sdk.doc(db,'parkingCharges',result.id),{registrationId:result.id,amountSen:1500,paidSen:0,paymentStatus:'unconfirmed',createdBy:'admin',createdAt:sdk.serverTimestamp()}));
 await env.withSecurityRulesDisabled(async ctx=>{await sdk.setDoc(sdk.doc(ctx.firestore(),'parkingCharges',result.id),{registrationId:result.id,amountSen:1500,paidSen:0,paymentStatus:'unconfirmed',createdBy:'visitor-form',createdAt:stamp('2026-11-20')});});
 const guard=env.authenticatedContext('guard',{guard:true}).firestore();await assertFails(sdk.setDoc(sdk.doc(guard,'parkingReceipts','EXEMPT'+result.id.slice(-1)),{chargeId:result.id,reference:'EXEMPT'+result.id.slice(-1),amountSen:500,state:'active',createdBy:'guard',createdAt:sdk.serverTimestamp()}));await createPaymentStore({db,auth,sdk}).adjustCharge({registrationId:result.id,amountSen:0,expectedAmountSen:1500,reason:'Pengecualian jenis kenderaan'});assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges',result.id))).data().amountSen,0);assert.equal((await sdk.getDoc(sdk.doc(db,'overnightLocks','unit-TEST'))).data().mainUsageDays,beforeCar.mainUsageDays);console.log('PASS '+vehicleType+' is free, preserves car counter, rejects positive charges/receipts and permits audited admin correction to zero');}
}finally{await env.cleanup();}
