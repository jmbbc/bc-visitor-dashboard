export function chargeLine(sen){
 return Number.isSafeInteger(sen)&&sen>=0?'Jumlah caj parkir: RM '+(sen/100).toFixed(2):'';
}
export function watchCharge({sdk,db,key,id,done,tick=()=>{}}){
 let stopped=false,off;
 const deadline=Date.now()+5000;
 tick(5);
 const interval=setInterval(()=>tick(Math.max(1,Math.ceil((deadline-Date.now())/1000))),200);
 function stop(){stopped=true;clearInterval(interval);clearTimeout(timer);off?.();}
 const timer=setTimeout(()=>{stop();done(null)},5000);
 off=sdk.onSnapshot(sdk.doc(db,'parkingMessageCharges',key),snap=>{
  if(stopped||snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
  const data=snap.data();
  if(data?.registrationId!==id||!chargeLine(data.amountSen))return;
  stop();done(data.amountSen);
 },()=>{if(!stopped){stop();done(null)}});
 return stop;
}
