import {quoteFromUnitState} from './unit-cooldown.mjs';
import {datesInclusive,dailyRateSen} from './parking-policy.mjs';

export function chargeLine(sen){
 return Number.isSafeInteger(sen)&&sen>=0?'Caj parkir semasa: RM '+(sen/100).toFixed(2):'';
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

export function currentVisitQuote({unitId,category,decision,start,end,mainPlate='',vehicles=[]}) {
  const hasQuote=Number.isSafeInteger(decision?.totalSen) && decision.totalSen>=0 && decision.lines?.length;
  const quote=hasQuote ? decision : quoteFromUnitState({unitId,category,start,end});
  const normalize=plate=>String(plate||'').replace(/\s/g,'').toUpperCase();
  const seen=new Set(datesInclusive(start,end).map(date=>normalize(mainPlate)+'|'+date));
  let extraSen=0;
  for(const row of vehicles){
    const plate=normalize(row.plate);
    if(!plate || plate===normalize(mainPlate)) continue;
    for(const date of datesInclusive(row.startDate||start,row.endDate||end)){
      const key=plate+'|'+date;
      if(seen.has(key)) continue;
      seen.add(key);
      extraSen+=dailyRateSen(category,1,'additional');
    }
  }
  return {...quote,status:decision?.status==='quoted'?'quoted':'requires_review',
    totalSen:quote.totalSen+extraSen};
}
