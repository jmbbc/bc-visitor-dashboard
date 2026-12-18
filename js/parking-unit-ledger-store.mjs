import {loadParkingHistory} from './parking-history-query.mjs';
import {buildUnitParkingLedger,registrationVehicles} from './parking-unit-ledger.mjs?v=20261217-usage-review';
import {malaysiaDate} from './charge-explanation-model.mjs';
const sameTime=(a,b)=>a&&b&&a.seconds===b.seconds&&a.nanoseconds===b.nanoseconds;
export function createUnitParkingLedgerStore({db,auth,sdk}){
 const {doc,collection,query,where,limit,getDocs,getDoc,runTransaction,serverTimestamp,Timestamp}=sdk;
 return {
 async confirmPaidReview(unit, expectedJob, reason) {
  const user = auth.currentUser;
  if (!user || (await user.getIdTokenResult()).claims.admin !== true) throw Error('Admin sahaja.');
  const notes = reason.trim();
  if (notes.length < 8 || notes.length > 400) throw Error('Masukkan sebab semakan antara 8 dan 400 aksara.');
  const ref = doc(db, 'parkingLedgerQueue', unit);
  return runTransaction(db, async tx => {
   const queue = await tx.get(ref);
   const job = queue.data();
   if (!job || job.status !== 'review' || job.message !== expectedJob.message ||
       job.responseId !== expectedJob.responseId || !sameTime(job.requestedAt, expectedJob.requestedAt)) {
    throw Error('Giliran semakan telah berubah. Muat semula senarai.');
   }
   const entries = [...job.message.matchAll(/([A-Za-z0-9_-]+) \(([^()]*)\)/g)];
   const count = Number(job.message.match(/^(\d+) rekod perlu semakan:/)?.[1]);
   if (!entries.length || entries.length !== count || new Set(entries.map(entry => entry[1])).size !== count ||
       entries.some(entry => !entry[2].startsWith('rekod bayaran dilindungi') || entry[2].includes('semakan sedia ada'))) {
    throw Error('Giliran ini mempunyai isu lain yang perlu diselesaikan terlebih dahulu.');
   }
   const records = await Promise.all(entries.map(async ([,id]) => {
    const responseRef = doc(db, 'responses', id);
    const [response, charge] = await Promise.all([tx.get(responseRef), tx.get(doc(db, 'parkingCharges', id))]);
    const row = response.data(), payment = charge.data();
    if (row?.hostUnit !== unit || row.parkingReviewRequired !== true ||
        row.parkingReviewReason !== 'usage_correction_requires_charge_review' ||
        !Number.isSafeInteger(payment?.amountSen) || payment.amountSen <= 0 ||
        !Number.isSafeInteger(payment.paidSen) || payment.paidSen < payment.amountSen ||
        !['paid','overpaid'].includes(payment.paymentStatus)) {
     throw Error('Rekod atau bayaran berubah untuk ' + id + '.');
    }
    return {id, responseRef, amountSen:payment.amountSen, paidSen:payment.paidSen, paymentStatus:payment.paymentStatus};
   }));
   if (auth.currentUser?.uid !== user.uid) throw Error('Sesi admin berubah.');
   const stamp = serverTimestamp();
   for (const {id, responseRef, amountSen, paidSen, paymentStatus} of records) {
    tx.update(responseRef, {parkingReviewRequired:false, parkingReviewReason:'', updatedAt:stamp});
    tx.set(doc(collection(db, 'audit')), {ts:stamp, userId:user.uid, rowId:id, unit,
     field:'parking_charge', action:'confirm_paid_parking_review', notes, amountSen, paidSen, paymentStatus});
   }
   tx.update(ref, {status:'done', processedAt:stamp, processedBy:user.uid, message:'Semakan manual selesai. Caj dan bayaran dikekalkan.'});
   return {count:records.length};
  });
 },
 async reconcile({unit,unusedId=null,reason='',confirmId=null,queuedResponseId=null,applyCooldownDecision=false,retryLegacyLimit=false}){
  const user=auth.currentUser;if(!user||(await user.getIdTokenResult()).claims.admin!==true)throw Error('Admin sahaja.');
  if(!unit||!/^[A-Za-z0-9-]{1,40}$/.test(unit))throw Error('Unit tidak sah.');
  if(unusedId&&(confirmId!==unusedId||reason.trim().length<3||reason.trim().length>400))throw Error('Isi remark 3–400 aksara dan taip ID pendaftaran tepat.');
  const expectedStatus=applyCooldownDecision||retryLegacyLimit?'review':'pending';
  const queueRef=doc(db,'parkingLedgerQueue',unit),initialQueue=queuedResponseId?await getDoc(queueRef):null;
  if(queuedResponseId&&initialQueue.exists()&&initialQueue.data().status!==expectedStatus)return {skipped:true};
  if(queuedResponseId&&(!initialQueue.exists()||initialQueue.data().responseId!==queuedResponseId))throw Error('Permintaan pengiraan berubah. Cuba semula.');
  if(retryLegacyLimit&&(!queuedResponseId||!/^Lebih 100 rekod; perlu semakan teknikal\.?$/i.test(initialQueue?.data()?.message||'')))throw Error('Giliran semakan telah berubah.');
  const initialLock=await getDoc(doc(db,'overnightLocks','unit-'+unit));
  const history=await loadParkingHistory({db,sdk,unit});
  if(unusedId){const receipts=await Promise.all([getDocs(query(collection(db,'parkingReceipts'),where('chargeId','==',unusedId),limit(1))),getDocs(query(collection(db,'parkingReceipts'),where('relatedChargeIds','array-contains',unusedId),limit(1)))]);if(receipts.some(x=>x.size))throw Error('Rekod mempunyai resit; perlu semakan bayaran berasingan.');}
  return runTransaction(db,async tx=>{
   const snapshots=await Promise.all(history.map(ref=>tx.get(ref))),rows=snapshots.filter(s=>s.exists()).map(s=>({...s.data(),id:s.id}));
   const lockRef=doc(db,'overnightLocks','unit-'+unit),reviewRef=doc(db,'parkingReviewQueue',unit);
   const [lock,review,queue]=await Promise.all([tx.get(lockRef),tx.get(reviewRef),tx.get(queueRef)]);
   if (auth.currentUser?.uid !== user.uid) throw Object.assign(new Error('Sesi admin berubah.'), {code:'parking-admin-session-changed'});if(!lock.exists()||!initialLock.exists())throw Error('Counter unit tiada.');
   if(lock.data().responseId!==initialLock.data().responseId || (lock.data().updatedAt||initialLock.data().updatedAt)&&!sameTime(lock.data().updatedAt,initialLock.data().updatedAt))throw Error('Sejarah unit berubah; cuba semula.');
   let lockIsNonOvernight=false;
   const lockId=String(lock.data().responseId||'');
   if(!rows.some(r=>r.id===lockId)&&!lockId.startsWith('admin-review-')){
    if(!/^[A-Za-z0-9_-]{1,150}$/.test(lockId))throw Error('Rujukan counter tidak sah.');
    const linked=await tx.get(doc(db,'responses',lockId)),data=linked.data();
    if(!linked.exists()||data.hostUnit!==unit||data.category!=='Pelawat'||String(data.stayOver).toLowerCase()==='yes')
      throw Error('Sejarah unit berubah atau tidak lengkap.');
    lockIsNonOvernight=true;
   }
   if(queuedResponseId&&queue.exists()&&queue.data().status!==expectedStatus)return {skipped:true};
   if(queuedResponseId&&(!queue.exists()||queue.data().responseId!==queuedResponseId||!sameTime(queue.data().requestedAt,initialQueue.data().requestedAt)))throw Error('Permintaan pengiraan berubah. Cuba semula.');
   if(retryLegacyLimit&&queue.data().message!==initialQueue.data().message)throw Error('Giliran semakan telah berubah.');
   const target=rows.find(r=>r.id===(unusedId||queuedResponseId));if(!target)throw Error('Pendaftaran tidak ditemui.');if(target.category!=='Pelawat'||String(target.stayOver).toLowerCase()!=='yes')throw Error('Pendaftaran bukan parkir pelawat bermalam.');
   if(unusedId&&(target.category!=='Pelawat'||String(target.stayOver).toLowerCase()!=='yes'||(!target.parkingUnused&&!['Pending','Pending Payment','Approved'].includes(target.status))))throw Error('Pendaftaran tidak layak ditanda tidak digunakan.');
   if(review.exists()&&review.data().status==='pending'&&!review.data().reasons?.every(r=>r==='parking_usage_correction'))throw Error('Selesaikan semakan kategori/kitaran sedia ada dahulu.');
   const decision=review.data();
   const hasConfirmedUsage=decision?.status==='resolved' && decision.reasons?.length===1 && decision.reasons[0]==='parking_usage_correction';
   const checkpoint=hasConfirmedUsage?{
    unitId:unit,category:decision.finalCategory,mainUsageDays:decision.finalMainUsageDays,
    cycleStart:malaysiaDate(decision.finalCycleStart),lastMainEnd:malaysiaDate(decision.finalLastMainEnd),
    lastAnyEnd:malaysiaDate(decision.finalLastAnyEnd)
   }:null;
   const validCheckpoint=checkpoint && [1,2,3].includes(checkpoint.category) &&
    Number.isSafeInteger(checkpoint.mainUsageDays) && checkpoint.mainUsageDays>=0 &&
    checkpoint.cycleStart && checkpoint.cycleStart<=checkpoint.lastMainEnd &&
    checkpoint.lastMainEnd<=checkpoint.lastAnyEnd;
   // The unit queue is a wake-up signal. Each saved registration retains
   // its own pending marker even when another submission replaces the signal.
   const waiting=rows.filter(r=>r.category==='Pelawat' && String(r.stayOver).toLowerCase()==='yes'
    && r.id!==unusedId && !r.parkingUnused && r.status!=='Cancelled Before Entry'
    && r.parkingReviewRequired===true && r.parkingReviewReason==='automatic_ledger_pending');
   if(unusedId && queue.data()?.status==='pending')throw Error('Tunggu penyelarasan unit selesai sebelum membetulkan penggunaan.');
   if(applyCooldownDecision && waiting.length)throw Error('Pendaftaran masih menunggu penyelarasan. Cuba semula dahulu.');
   let from=malaysiaDate(target.eta);
   for(const row of waiting){
    const start=malaysiaDate(row.eta);
    if(!start)throw Error('Tarikh masuk tidak sah: '+row.id);
    if(start<from)from=start;
   }
   if(unusedId&&decision?.status==='pending'&&decision.reasons?.length===1&&decision.reasons[0]==='parking_usage_correction'){
    for(const row of rows){
     if(row.parkingUnused||row.status==='Cancelled Before Entry'||row.parkingReviewRequired!==true||
        row.parkingReviewReason!=='usage_correction_requires_charge_review')continue;
     const start=malaysiaDate(row.eta);
     if(start&&start<from)from=start;
    }
   }
   if(applyCooldownDecision){
    if(queue.data()?.message!=='Kitaran memerlukan semakan: reset bayaran bertindih' ||
       !validCheckpoint || from<checkpoint.cycleStart || from>checkpoint.lastAnyEnd) throw Error('Keputusan cooldown tidak sepadan dengan giliran ini.');
    const affected=rows.filter(row=>row.parkingReviewRequired===true &&
     row.parkingReviewReason==='usage_correction_requires_charge_review' &&
     malaysiaDate(row.eta)>=checkpoint.cycleStart && malaysiaDate(row.etd||row.eta)<=checkpoint.lastAnyEnd);
    if(!affected.length)throw Error('Tiada rekod caj yang boleh disahkan dalam kitaran ini.');
    const charges=await Promise.all(affected.map(row=>tx.get(doc(db,'parkingCharges',row.id))));
    const checked=affected.map((row,index)=>{
     const charge=charges[index].data();
     if(!Number.isSafeInteger(charge?.amountSen)||charge.amountSen<0||
        !Number.isSafeInteger(charge.paidSen)||charge.paidSen<charge.amountSen)throw Error('Baki caj masih ada untuk '+row.id+'.');
     return {id:row.id,amountSen:charge.amountSen,paidSen:charge.paidSen};
    });
    if(auth.currentUser?.uid!==user.uid)throw Error('Sesi admin berubah.');
    const at=serverTimestamp();
    for(const row of checked)tx.update(doc(db,'responses',row.id),{parkingReviewRequired:false,parkingReviewReason:'',updatedAt:at});
    tx.update(queueRef,{status:'done',processedAt:at,processedBy:user.uid,message:'Keputusan cooldown disahkan. Caj dan bayaran dikekalkan.'});
    tx.set(doc(collection(db,'audit')),{ts:at,userId:user.uid,rowId:target.id,unit,field:'parking_charge',action:'apply_confirmed_cooldown',notes:decision.resolutionReason||'',registrations:checked});
    return {recalculated:0,affected:0};
   }
   const useCheckpoint=validCheckpoint&&from>checkpoint.lastAnyEnd;
   const ledgerRows=useCheckpoint?rows.filter(row=>{
    const end=registrationVehicles(row).reduce((latest,vehicle)=>vehicle.end>latest?vehicle.end:latest,malaysiaDate(row.etd||row.eta));
    return end>checkpoint.lastAnyEnd;
   }):rows;
   if(useCheckpoint&&ledgerRows.some(row=>row.category==='Pelawat'&&row.stayOver==='Yes'&&!row.parkingUnused&&row.status!=='Cancelled Before Entry'&&malaysiaDate(row.eta)<=checkpoint.lastAnyEnd))throw Error('Penggunaan melangkaui keputusan cooldown; semak sejarah unit.');
   const ledger=buildUnitParkingLedger(ledgerRows,{unit,from,excludedId:unusedId,initialState:useCheckpoint?checkpoint:null});
   const candidates=ledger.plans.filter(p=>p.exempt?malaysiaDate(p.record.etd||p.record.eta)>=from:p.lines.some(l=>l.date>=from)),ids=[...new Set([...candidates.map(p=>p.record.id),...(unusedId?[unusedId]:[])])];
   const covered=new Set(ids);
   const missing=waiting.find(r=>!covered.has(r.id));
   if(missing)throw Error('Pendaftaran belum dapat diselaraskan: '+missing.id);
   const chargeSnaps=await Promise.all(ids.map(id=>tx.get(doc(db,'parkingCharges',id)))),charges=new Map(ids.map((id,i)=>[id,chargeSnaps[i].exists()?chargeSnaps[i].data():null]));
   const journals=new Map();await Promise.all(ids.map(async id=>{const c=charges.get(id);if(c?.lastChangeId){const s=await tx.get(doc(db,'parkingCharges',id,'changes',c.lastChangeId));journals.set(id,s.exists()?s.data():null);}}));
   const by=user.uid,stamp=serverTimestamp(),date=s=>Timestamp.fromDate(new Date(s+'T00:00:00+08:00'));
   const protectedCharge=c=>c&&(!Number.isSafeInteger(c.paidSen)||c.paidSen!==0||c.lastReceiptId||['paid','partial','overpaid'].includes(c.paymentStatus));
   const saveCharge=(id,old,amount,notes)=>{const ref=doc(db,'parkingCharges',id);if(old&&(old.amountSen!==amount||old.lastChangeId)){const change=doc(collection(ref,'changes'));tx.set(change,{beforeSen:old.amountSen,afterSen:amount,reason:notes,by,at:stamp});tx.update(ref,{amountSen:amount,paymentStatus:amount===0?'no_charge':'unconfirmed',lastChangeId:change.id});}else if(!old)tx.set(ref,{registrationId:id,amountSen:amount,paidSen:0,paymentStatus:amount===0?'no_charge':'unconfirmed',createdBy:by,createdAt:stamp});};
   if(unusedId){const c=charges.get(unusedId);if(protectedCharge(c))throw Error('Bayaran sudah direkod; pembetulan perlu semakan.');saveCharge(unusedId,c,0,'Tidak menggunakan parkir: '+reason.trim());tx.update(doc(db,'responses',unusedId),{status:'Cancelled Before Entry',parkingUnused:true,parkingUnusedReason:reason.trim(),parkingUnusedBy:by,parkingUnusedAt:stamp,parkingReviewRequired:false,parkingReviewReason:'',updatedAt:stamp});}
   let recalculated=0;const unresolved=[],messages=[];
   for(const p of candidates){const r=p.record,c=charges.get(r.id),j=journals.get(r.id);
    const changed=c&&(c.amountSen!==p.totalSen||JSON.stringify(r.parkingDailyBreakdown||[])!==JSON.stringify(p.lines));
    const automatic=j&&/^(Kiraan semula selepas tidak menggunakan parkir [A-Za-z0-9_-]+|Gabungan penggunaan parkir [A-Za-z0-9_-]+|Tunggakan selesai sebelum check-in|Kategori tunggakan berubah sebelum check-in)$/.test(j.reason||'')&&j.afterSen===c.amountSen&&c.amountSen===r.parkingQuote?.mainTotalSen&&sameTime(j.at,r.parkingQuote.calculatedAt);
    const manual=c&&((c.lastChangeId&&!automatic)||c.amountSen!==r.parkingQuote?.mainTotalSen);
    const blockedReview=r.parkingReviewRequired&&!['automatic_ledger_pending','overlapping_or_out_of_order','usage_correction_requires_charge_review',''].includes(r.parkingReviewReason||'');
    const reviewReasons = [];
    if (protectedCharge(c)) reviewReasons.push('rekod bayaran dilindungi');
    if (manual) reviewReasons.push('caj rasmi berbeza atau pernah dilaraskan');
    if (blockedReview) reviewReasons.push('semakan sedia ada: ' + r.parkingReviewReason);
    if (reviewReasons.length) {
     if (changed || r.parkingReviewRequired || !r.parkingDailyBreakdown) {
      unresolved.push({id: r.id, reason: reviewReasons.join(', ')});
     }
     continue;
    }
    const notes=unusedId?'Kiraan semula selepas tidak menggunakan parkir '+unusedId:'Gabungan penggunaan parkir '+target.id;
    saveCharge(r.id,c,p.totalSen,notes);
    if(r.waChargeKey && Date.now()-r.createdAt?.toMillis?.()<60000)messages.push({key:r.waChargeKey,registrationId:r.id,amountSen:p.totalSen});
    const prior=p.priorState,priorSnapshot=prior?{exists:true,category:prior.category,mainUsageDays:prior.mainUsageDays,cycleStart:date(prior.cycleStart),lastMainEnd:date(prior.lastMainEnd),lastAnyEnd:date(prior.lastAnyEnd),policyVersion:prior.policyVersion||p.quote.policyVersion}:{exists:false};
    tx.update(doc(db,'responses',r.id),{...(['Pending','Pending Payment',''].includes(r.status||'')?{status:p.totalSen?'Pending Payment':'Pending'}:{}),parkingQuote:{...p.quote,calculatedAt:stamp},parkingDailyBreakdown:p.lines,parkingLedgerVersion:ledger.version,parkingUsageEnd:date(p.lines.map(l=>l.date).sort().at(-1)||malaysiaDate(r.etd||r.eta)),parkingPriorState:priorSnapshot,parkingReviewRequired:false,parkingReviewReason:p.exempt?'vehicle_type_exempt':'',updatedAt:stamp});
    tx.set(doc(collection(db,'audit')),{ts:stamp,userId:by,rowId:r.id,unit,field:'parking_charge',old:{quote:r.parkingQuote||null,daily:r.parkingDailyBreakdown||null,officialAmountSen:c?.amountSen??null},new:{quote:p.quote,daily:p.lines,amountSen:p.totalSen},action:'recalculate_unit_vehicle_days',notes});recalculated++;
   }
   for(const {id} of unresolved)tx.update(doc(db,'responses',id),{parkingReviewRequired:true,parkingReviewReason:'usage_correction_requires_charge_review',updatedAt:stamp});
   const state=ledger.state,update={parkingReviewRequired:false,parkingReviewedAt:stamp,parkingReviewedBy:by,updatedAt:stamp};
   if(state)Object.assign(update,{parkingCategory:state.category,mainUsageDays:state.mainUsageDays,cycleStart:date(state.cycleStart),lastMainEnd:date(state.lastMainEnd),lastAnyEnd:date(state.lastAnyEnd),parkingPolicyVersion:state.policyVersion});else update.mainUsageDays=0;
   if(unusedId)update.parkingCorrectionResponseId=unusedId;
   if(!lockIsNonOvernight&&(unusedId||!ledger.latest||ledger.latest.id!==lock.data().responseId)){if(ledger.latest)Object.assign(update,{startDate:ledger.latest.eta,endDate:ledger.latest.etd||ledger.latest.eta,responseId:ledger.latest.id,amendToken:ledger.latest.amendToken||'',stayOver:'Yes'});else Object.assign(update,{responseId:unusedId||target.id,stayOver:'No'});}
   tx.update(lockRef,update);
   if(review.exists()&&review.data().status==='pending'&&state)tx.update(reviewRef,{status:'resolved',finalCategory:state.category,finalMainUsageDays:state.mainUsageDays,finalCycleStart:date(state.cycleStart),finalLastMainEnd:date(state.lastMainEnd),finalLastAnyEnd:date(state.lastAnyEnd),resolutionReason:'Gabungan penggunaan harian selesai',resolvedBy:by,resolvedByEmail:user.email||'',resolvedAt:stamp});
   if(queue.exists())tx.update(queueRef,{status:unresolved.length?'review':'done',processedAt:stamp,processedBy:by,message:unresolved.length+' rekod perlu semakan'+(unresolved.length ? ': '+unresolved.map(({id,reason})=>id+' ('+reason+')').join('; ') : '')});
   tx.set(doc(collection(db,'audit')),{ts:stamp,userId:by,rowId:target.id,unit,field:'parking_usage',old:'registered',new:unusedId?'not_used':'merged',action:unusedId?'mark_parking_unused':'merge_unit_vehicle_days',notes:reason,affectedRegistrationIds:candidates.map(p=>p.record.id),counterRestored:true});
   return {restored:true,affected:unresolved.length,recalculated,messages};
  });
 }};
}
