import {readUnitDue} from './parking-carry.mjs?v=phase3';
export async function readSummary(db,sdk,id,unit,{refresh=false,admin=false}={}){
 const ref=sdk.doc(db,'parkingUnitSummaries',unit);
 if(!refresh){
  try{
   const data=(await sdk.getDocFromServer(ref)).data();
   const checkedAt=data?.checkedAt?.toMillis();
   const age=Date.now()-checkedAt;
   if(data?.version===1 && age>=0 && age<300000){
    return {cached:true,checkedAt,ledger:{...data,hostUnit:unit}};
   }
  }catch(error){
   if(error.code!=='permission-denied')throw error;
  }
 }
 const result=await readUnitDue(db,sdk,id);
 if(result.ledger.hostUnit!==unit)throw Error('Unit berubah.');
 if(admin){
  const {hostUnit,unknown,...totals}=result.ledger;
  try{
   await sdk.setDoc(ref,{...totals,unknownCount:unknown.length,version:1,checkedAt:sdk.serverTimestamp()});
  }catch{result.saveFailed=true;}
 }
 return result;
}
