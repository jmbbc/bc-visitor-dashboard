import {loadParkingHistory} from './parking-history-query.mjs?v=phase2';
import {buildUnitParkingLedger,snapshotCategory} from './parking-unit-ledger.mjs?v=20261215-legacy-snapshot-1';
import {arrearsCategory} from './parking-policy.mjs';
import {malaysiaDate} from './charge-explanation-model.mjs';
export const isClearedUnit = unit => unit?.arrears === false && unit.arrearsAmount === 0;
const clearedBalance = {arrears:false, arrearsAmount:0};
export function unitBalanceCategory(unit) {
 const amount = unit?.arrearsAmount;
 return Number.isFinite(amount) ? arrearsCategory(amount) : null;
}
const automaticReasons = ['Tunggakan selesai sebelum check-in', 'Kategori tunggakan berubah sebelum check-in'];

export function canRepriceBeforeEntry(row, charge) {
 return row.category === 'Pelawat' && ['Pending','Pending Payment','Approved'].includes(row.status)
  && !row.parkingUnused && !row.parkingReviewRequired && !row.checkInAt && !row.checkedInAt
  && (!charge || (charge.paidSen === 0 && !charge.lastReceiptId && !charge.lastChangeId
   && ['unconfirmed','no_charge'].includes(charge.paymentStatus)));
}
export function planClearedUnit(records, charges, unit, balance = clearedBalance) {
 const category = unitBalanceCategory(balance);
 const label = 'Kategori ' + category;
 const cleared = isClearedUnit(balance);
 if (![1,2,3].includes(category)) return {eligible:[],plans:[],ledger:null};
 const eligible=records.filter(r=>{
  if (!canRepriceBeforeEntry(r,charges.get(r.id))) return false;
  if (cleared) return r.unitCategory!==label || r.unitArrears!==false || r.unitArrearsAmount!==0;
  const original=snapshotCategory(r);
  return original!==null && original!==category;
 });
 if(!eligible.length)return {eligible:[],plans:[],ledger:null};
 const ids=new Set(eligible.map(r=>r.id));
 const revised=records.map(r=>ids.has(r.id)?{...r,unitCategory:label,unitArrears:balance.arrears===true,unitArrearsAmount:balance.arrearsAmount}:r);
 const overnight=eligible.filter(r=>String(r.stayOver).toLowerCase()==='yes');
 const from=overnight.map(r=>malaysiaDate(r.eta)).sort()[0];
 const ledger=from?buildUnitParkingLedger(revised,{unit,from}):null;
 // A pending amendment must not silently change a paid or checked-in allocation.
 if(ledger)for(const p of ledger.plans){if(ids.has(p.record.id))continue;const old=charges.get(p.record.id)?.amountSen ?? p.record.parkingQuote?.mainTotalSen;
  if(p.lines.some(l=>l.date>=from)&&old!==p.totalSen)throw Error('Pengiraan bertindih dengan rekod yang dilindungi; semakan admin diperlukan.');
 }
 return {eligible:revised.filter(r=>ids.has(r.id)),plans:ledger?.plans.filter(p=>ids.has(p.record.id))||[],ledger};
}
export function createClearedUnitStore({db,auth,sdk}) {
 const {doc,collection,query,where,limit,getDocs,runTransaction,serverTimestamp,Timestamp}=sdk;
 return {async reprice(unit){
  const user=auth.currentUser;if(!user||(await user.getIdTokenResult()).claims.admin!==true)throw Error('Admin sahaja.');
  const history=await loadParkingHistory({db,sdk,unit,includePendingDay:true});
  return runTransaction(db,async tx=>{
   const unitRef=doc(db,'units',unit),lockRef=doc(db,'overnightLocks','unit-'+unit);
   const [unitSnap,lock,...snaps]=await Promise.all([tx.get(unitRef),tx.get(lockRef),...history.map(ref=>tx.get(ref))]);
   if (auth.currentUser?.uid !== user.uid) throw Error('Sesi admin berubah. Log masuk semula.');
   if(!unitSnap.exists()||![1,2,3].includes(unitBalanceCategory(unitSnap.data())))return {count:0};
   const rows=snaps.filter(s=>s.exists()).map(s=>({...s.data(),id:s.id}));
   // A concurrent new registration changes the unit lock; never replace an unseen counter.
   if(lock.exists()&&!rows.some(r=>r.id===lock.data().responseId)&&!String(lock.data().responseId).startsWith('admin-review-')){
    const refId=lock.data().responseId;
    if(!refId||refId.includes('/'))throw Error('Rujukan unit tidak sah.');
    const linked=(await tx.get(doc(db,'responses',refId))).data();
    if(linked?.hostUnit!==unit||linked.category!=='Pelawat'||String(linked.stayOver).toLowerCase()==='yes')throw Error('Sejarah unit berubah; cuba simpan semula.');
   }
   const cs=await Promise.all(rows.map(r=>r.stayOver==='No'&&!canRepriceBeforeEntry(r,null)?null:tx.get(doc(db,'parkingCharges',r.id))));
   const charges=new Map(rows.map((r,i)=>[r.id,cs[i]?.exists()?cs[i].data():null]));
   await Promise.all(rows.map(async r=>{
    const charge=charges.get(r.id);
    if (!charge?.lastChangeId || !canRepriceBeforeEntry(r,{...charge,lastChangeId:null})) return;
    const change=await tx.get(doc(db,'parkingCharges',r.id,'changes',charge.lastChangeId));
    if (change.exists() && automaticReasons.includes(change.data().reason)) {
     charges.set(r.id,{...charge,lastChangeId:null});
    }
   }));
   const result=planClearedUnit(rows,charges,unit,unitSnap.data());if(!result.eligible.length)return {count:0};
   if(result.eligible.length>15)throw Error('Lebih 15 permohonan aktif; semakan teknikal diperlukan.');
   if(result.ledger&&(!lock.exists()||lock.data().parkingReviewRequired))throw Error('Counter unit perlu disemak sebelum penyelarasan automatik.');
   const stamp=serverTimestamp(),date=s=>Timestamp.fromDate(new Date(s+'T00:00:00+08:00'));
   for(const r of result.eligible){
    const old=rows.find(x=>x.id===r.id),p=result.plans.find(x=>x.record.id===r.id);
    if(String(r.stayOver).toLowerCase()==='yes'&&!p)throw Error('Pecahan parkir tidak lengkap.');
    const amount=p?.totalSen||0,charge=charges.get(r.id),chargeRef=doc(db,'parkingCharges',r.id);
    const patch={unitCategory:r.unitCategory,unitArrears:r.unitArrears,unitArrearsAmount:r.unitArrearsAmount,unitLastUpdatedAt:unitSnap.data().lastUpdatedAt||stamp,updatedAt:stamp,status:amount?'Pending Payment':(r.status==='Approved'?'Approved':'Pending')};
    if(p){const prior=p.priorState;Object.assign(patch,{parkingQuote:{...p.quote,calculatedAt:stamp},parkingDailyBreakdown:p.lines,parkingLedgerVersion:result.ledger.version,parkingReviewRequired:false,parkingReviewReason:p.exempt?'vehicle_type_exempt':'',parkingPriorState:prior?{exists:true,category:prior.category,mainUsageDays:prior.mainUsageDays,cycleStart:date(prior.cycleStart),lastMainEnd:date(prior.lastMainEnd),lastAnyEnd:date(prior.lastAnyEnd),policyVersion:prior.policyVersion||p.quote.policyVersion}:{exists:false}});}
    if(charge&&charge.amountSen!==amount){const change=doc(collection(chargeRef,'changes'));tx.set(change,{beforeSen:charge.amountSen,afterSen:amount,reason:automaticReasons[1],by:user.uid,at:stamp});tx.update(chargeRef,{amountSen:amount,paymentStatus:amount?'unconfirmed':'no_charge',lastChangeId:change.id});}
    else if(!charge)tx.set(chargeRef,{registrationId:r.id,amountSen:amount,paidSen:0,paymentStatus:amount?'unconfirmed':'no_charge',createdBy:user.uid,createdAt:stamp});
    tx.update(doc(db,'responses',r.id),patch);
    tx.set(doc(collection(db,'audit')),{ts:stamp,userId:user.uid,rowId:r.id,unit,field:'parking_charge',old:{category:old.unitCategory??null,arrears:old.unitArrearsAmount??null,amountSen:charge?.amountSen??null},new:{category:r.unitCategory,arrears:r.unitArrearsAmount,amountSen:amount},action:'reprice_category_before_entry',notes:automaticReasons[1]});
   }
   const state=result.ledger?.state;if(state)tx.update(lockRef,{parkingCategory:state.category,mainUsageDays:state.mainUsageDays,cycleStart:date(state.cycleStart),lastMainEnd:date(state.lastMainEnd),lastAnyEnd:date(state.lastAnyEnd),parkingPolicyVersion:state.policyVersion,updatedAt:stamp});
   return {count:result.eligible.length};
  });
 }};
}
