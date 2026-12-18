import {malaysiaDate} from './charge-explanation-model.mjs';
import {isParkingExempt} from './parking-vehicle-type.mjs';
const valid=n=>Number.isSafeInteger(n)&&n>=0;
export function previousVisits(rows,current){
 const seen=new Set(), arrival=malaysiaDate(current.eta);
 return rows.filter(r=>{
  if((arrival && malaysiaDate(r.eta)>arrival)||!r.id||r.id===current.id||seen.has(r.id)||r.hostUnit!==current.hostUnit||
     r.category!=='Pelawat'||String(r.stayOver).toLowerCase()!=='yes'||r.parkingUnused||
     !['Checked In','Checked Out'].includes(r.status)||isParkingExempt(r))return false;
  seen.add(r.id);
  return true;
 });
}
export function unitDue(rows,charges,current){
 const items=[],unknown=[];
 let carried=0;
 for(const row of [...previousVisits(rows,current),current]){
  const c=charges.get(row.id);
  if(row.parkingReviewRequired||!c||c.registrationId!==row.id||!valid(c.amountSen)||!valid(c.paidSen)){
   unknown.push(row.id);continue;
  }
  const balance=Math.max(0,c.amountSen-c.paidSen);
  if(row.id!==current.id&&balance){
   items.push({id:row.id,balance});carried+=balance;
  }
 }
 const c=charges.get(current.id);
 return {items,unknown,carried,total:unknown.length?null:carried+Math.max(0,c.amountSen-c.paidSen)};
}
// Include all attended overnight visits, independent of which registration is open.
export function summarizeUnit(rows,charges,hostUnit){
 const visits=previousVisits(rows,{hostUnit});
 const summary={hostUnit,count:visits.length,charged:0,paid:0,outstanding:0,credit:0,unpaid:0,unknown:[]};
 for(const row of visits){
  const c=charges.get(row.id);
  if(row.parkingReviewRequired||!c||c.registrationId!==row.id||!valid(c.amountSen)||!valid(c.paidSen)){
   summary.unknown.push(row.id);
   continue;
  }
  summary.charged+=c.amountSen;
  summary.paid+=c.paidSen;
  const due=c.amountSen-c.paidSen;
  if(due>0)summary.unpaid++;
  summary.outstanding+=Math.max(0,due);
  summary.credit+=Math.max(0,-due);
 }
 return summary;
}
export async function readUnitDue(db,sdk,id){
 const {getDocFromServer:get,getDocsFromServer:list,doc,collection,query,where,limit}=sdk;
 const current={...(await get(doc(db,'responses',id))).data(),id};
 if(!current.hostUnit||current.category!=='Pelawat'||current.parkingUnused||current.status==='Cancelled Before Entry')throw Error('Semak semula pendaftaran.');
 const rows=[];
 for(const status of ['Checked In','Checked Out']){
  const snap=await list(query(collection(db,'responses'),where('hostUnit','==',current.hostUnit),
   where('category','==','Pelawat'),where('status','==',status),limit(401)));
  if(snap.size>400)throw Error('Sejarah terlalu panjang. Semakan admin diperlukan.');
  for(const d of snap.docs)rows.push({...d.data(),id:d.id});
 }
 const history=[...rows.filter(row=>row.id!==id),current];
 const visits=[...previousVisits(history,{id,hostUnit:current.hostUnit}),current],charges=new Map();
 for(let i=0;i<visits.length;i+=15){
  await Promise.all(visits.slice(i,i+15).map(async r=>{
   charges.set(r.id,(await get(doc(db,'parkingCharges',r.id))).data());
  }));
 }
 return {...unitDue(history,charges,current),ledger:summarizeUnit(history,charges,current.hostUnit),checkedAt:Date.now()};
}
