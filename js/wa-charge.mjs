export function chargeLine(sen){
 return Number.isSafeInteger(sen)&&sen>=0?'Jumlah caj parkir: RM '+(sen/100).toFixed(2):'';
}
export function watchCharge({sdk,db,key,id,done}){
 let stopped=false,off;
 function stop(){stopped=true;clearTimeout(timer);off?.();}
 const timer=setTimeout(()=>{stop();done(null)},12000);
 off=sdk.onSnapshot(sdk.doc(db,'parkingMessageCharges',key),snap=>{
  if(stopped||snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
  const data=snap.data();
  if(data?.registrationId!==id||!chargeLine(data.amountSen))return;
  stop();done(data.amountSen);
 },()=>{if(!stopped){stop();done(null)}});
 return stop;
}
