import {initializeTestEnvironment} from '@firebase/rules-unit-testing';
import * as sdk from 'firebase/firestore';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createClearedUnitStore} from '../js/cleared-unit-store.mjs';
const env=await initializeTestEnvironment({projectId:'demo-cleared-unit',firestore:{host:'127.0.0.1',port:8151,rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')}});
const db=env.authenticatedContext('admin',{admin:true}).firestore(),auth={currentUser:{uid:'admin',getIdTokenResult:async()=>({claims:{admin:true}})}};
const store=createClearedUnitStore({db,auth,sdk});
const stamp=s=>sdk.Timestamp.fromDate(new Date(s+'T00:00:00+08:00'));
async function seed({extra=false,status='Pending Payment',paidSen=0}={}){
 await env.clearFirestore();
 await env.withSecurityRulesDisabled(async ctx=>{const d=ctx.firestore();await sdk.setDoc(sdk.doc(d,'units','TEST'),{arrears:false,arrearsAmount:0,lastUpdatedAt:stamp('2026-10-13')});await sdk.setDoc(sdk.doc(d,'responses','a'),{hostUnit:'TEST',hostName:'Owner',hostPhone:'0123456789',visitorName:'Guest',visitorPhone:'0123456789',updatedAt:stamp('2026-10-12'),category:'Pelawat',vehicleType:'Kereta / 4x4',stayOver:'Yes',status,eta:stamp('2026-10-13'),etd:stamp('2026-10-15'),createdAt:stamp('2026-10-12'),vehicleNo:'CAR1',vehicleNumbers:extra?['CAR1','CAR2']:['CAR1'],vehicleRowsDetailed:extra?[{plate:'CAR1'},{plate:'CAR2',startDate:'2026-10-13',endDate:'2026-10-14'}]:[],unitCategory:'Kategori 2',unitArrears:true,unitArrearsAmount:100,parkingPriorState:{exists:false},parkingQuote:{mainTotalSen:extra?3000:1000,mainStartDay:1}});await sdk.setDoc(sdk.doc(d,'parkingCharges','a'),{registrationId:'a',amountSen:extra?3000:1000,paidSen,paymentStatus:paidSen?'paid':'unconfirmed',createdBy:'admin',createdAt:stamp('2026-10-12')});await sdk.setDoc(sdk.doc(d,'overnightLocks','unit-TEST'),{responseId:'a',unit:'TEST',category:'Pelawat',startDate:stamp('2026-10-13'),endDate:stamp('2026-10-15'),updatedAt:stamp('2026-10-12'),stayOver:'Yes',parkingCategory:2,mainUsageDays:3});});
}
try{
 await seed();assert.equal((await store.reprice('TEST')).count,1);let c=(await sdk.getDoc(sdk.doc(db,'parkingCharges','a'))).data();assert.equal(c.amountSen,0);assert.equal(c.paymentStatus,'no_charge');assert.ok(c.lastChangeId);assert.equal((await sdk.getDoc(sdk.doc(db,'responses','a'))).data().unitCategory,'Kategori 1');assert.equal((await sdk.getDocs(sdk.collection(db,'audit'))).size,1);assert.equal((await store.reprice('TEST')).count,0);console.log('PASS audited zero charge and repeat update under local rules');
 for (const [balance,category,amount] of [[100,'Kategori 2',1000],[500,'Kategori 3',4500],[100,'Kategori 2',1000],[0.5,'Kategori 1',0]]) {
  await env.withSecurityRulesDisabled(async ctx=>{
   await sdk.updateDoc(sdk.doc(ctx.firestore(),'units','TEST'),{arrears:balance>1,arrearsAmount:balance});
  });
  assert.equal((await store.reprice('TEST')).count,1);
  assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges','a'))).data().amountSen,amount);
  assert.equal((await sdk.getDoc(sdk.doc(db,'responses','a'))).data().unitCategory,category);
 }
 console.log('PASS 1 to 2 to 3 to 2 to 1 at RM0.50 on the same unpaid registration');
 await seed({extra:true});await store.reprice('TEST');assert.equal((await sdk.getDoc(sdk.doc(db,'parkingCharges','a'))).data().amountSen,2000);console.log('PASS two-day additional car remains RM20');
 for(const options of [{paidSen:1000},{status:'Checked In'},{status:'Checked Out'}]){await seed(options);assert.equal((await store.reprice('TEST')).count,0);assert.equal((await sdk.getDocs(sdk.collection(db,'audit'))).size,0);}console.log('PASS paid and entered records stay unchanged');

 await seed();
 const guest=env.unauthenticatedContext().firestore();
 const ref=sdk.doc(guest,'overnightLocks','unit-TEST');
 const change={startDate:stamp('2026-10-13'),endDate:stamp('2026-10-15'),parkingCategory:2,mainUsageDays:3,cycleStart:stamp('2026-10-13'),lastMainEnd:stamp('2026-10-15'),lastAnyEnd:stamp('2026-10-15')};
 await env.withSecurityRulesDisabled(async ctx=>{
  const d=ctx.firestore();
  await sdk.updateDoc(sdk.doc(d,'overnightLocks','unit-TEST'),{parkingCategory:3,mainUsageDays:7,startDate:stamp('2026-10-06'),endDate:stamp('2026-10-12'),lastAnyEnd:stamp('2026-10-12')});
  await sdk.setDoc(sdk.doc(d,'responses','old'),{hostUnit:'TEST',category:'Pelawat',stayOver:'Yes',status:'Checked Out',eta:stamp('2026-10-06'),vehicleType:'Kereta / 4x4'});
  await sdk.setDoc(sdk.doc(d,'parkingCharges','old'),{registrationId:'old',amountSen:1500,paidSen:500});
 });
 const {readUnitDue}=await import('../js/parking-carry.mjs');
 assert.equal((await readUnitDue(db,sdk,'a')).total,2000);
 console.log('PASS carry official checked-out balance');
 await assert.rejects(sdk.updateDoc(ref,change),{code:'permission-denied'});
 await env.withSecurityRulesDisabled(async ctx=>sdk.updateDoc(sdk.doc(ctx.firestore(),'units','TEST'),{arrears:true,arrearsAmount:100}));
 await assert.rejects(sdk.updateDoc(ref,{...change,mainUsageDays:1}),{code:'permission-denied'});
 await sdk.updateDoc(ref,change);
 console.log('PASS verified 3 to 2 reset');
 const bad=createClearedUnitStore({db,auth:{currentUser:{uid:'guard',getIdTokenResult:async()=>({claims:{guard:true}})}},sdk});await assert.rejects(bad.reprice('TEST'),/Admin sahaja/);console.log('PASS guard cannot reprice');
}finally{await env.cleanup();}
