import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initializeTestEnvironment} from '@firebase/rules-unit-testing';
import * as sdk from 'firebase/firestore';
import {createUnitParkingLedgerStore} from '../js/parking-unit-ledger-store.mjs';
const env=await initializeTestEnvironment({projectId:'demo-parking-history',firestore:{host:'127.0.0.1',port:8148,rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')}});
const auth={currentUser:{uid:'admin',getIdTokenResult:async()=>({claims:{admin:true}})}};
const date=s=>sdk.Timestamp.fromDate(new Date(s+'T00:00:00+08:00'));
try{
 await env.clearFirestore();
 await env.withSecurityRulesDisabled(async context=>{
  const db=context.firestore(),batch=sdk.writeBatch(db),unit='TEST';
  for(let i=0;i<125;i++)batch.set(sdk.doc(db,'responses','day-'+i),{hostUnit:unit,category:'Pelawat',stayOver:'No'});
  for(const id of ['a','b'])batch.set(sdk.doc(db,'responses',id),{hostUnit:unit,category:'Pelawat',stayOver:'Yes',status:'Pending',eta:date(id==='a'?'2026-10-13':'2026-10-14'),etd:date(id==='a'?'2026-10-14':'2026-10-15'),createdAt:date(id==='a'?'2026-10-12':'2026-10-13'),vehicleType:'Kereta / 4x4',vehicleNo:'ABC123',vehicleNumbers:['ABC123'],unitCategory:'Kategori 2',unitArrearsAmount:100,parkingPriorState:{exists:false}});
  batch.set(sdk.doc(db,'overnightLocks','unit-'+unit),{responseId:'day-124',stayOver:'No',updatedAt:date('2026-10-14')});
  batch.set(sdk.doc(db,'parkingLedgerQueue',unit),{status:'review',message:'Lebih 100 rekod; perlu semakan teknikal.',responseId:'b',requestedAt:date('2026-10-14')});
  await batch.commit();
  const store=createUnitParkingLedgerStore({db,auth,sdk});
  const result=await store.reconcile({unit,queuedResponseId:'b',retryLegacyLimit:true});
  assert.equal(result.affected,0);
  assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges','a'))).data().amountSen,500);
  assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges','b'))).data().amountSen,500);
  assert.equal((await sdk.getDoc(sdk.doc(db,'overnightLocks','unit-'+unit))).data().responseId,'day-124');
  console.log('PASS 127 visitor records, shared date charged once, non-overnight lock preserved');
  await sdk.updateDoc(sdk.doc(db,'parkingCharges','a'),{paidSen:500,paymentStatus:'paid',lastReceiptId:'receipt-test'});
  await sdk.updateDoc(sdk.doc(db,'responses','a'),{parkingDailyBreakdown:[]});
  await sdk.updateDoc(sdk.doc(db,'parkingLedgerQueue',unit),{status:'pending'});
  const review=await store.reconcile({unit,queuedResponseId:'b'});
  assert.equal(review.affected,1);
  const paid=(await sdk.getDoc(sdk.doc(db,'parkingCharges','a'))).data();
  assert.equal(paid.amountSen,500);assert.equal(paid.paidSen,500);assert.equal(paid.lastReceiptId,'receipt-test');
  console.log('PASS paid charge protected and review retained');
 });
}finally{await env.cleanup();}
