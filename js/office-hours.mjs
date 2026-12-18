// BKPP JPM: https://www.kabinet.gov.my/hari-kelepasan-am/
// HKA-2026.pdf and HKA_2027.pdf, Selangor column. Additional 2026 gazettes
// and provisional Sunday replacement dates are included separately.
const holidays={
  2026:{
    '01-01':'Tahun Baharu','02-01':'Thaipusam','02-02':'Cuti ganti Thaipusam','02-17':'Tahun Baharu Cina','02-18':'Tahun Baharu Cina',
    '03-07':'Nuzul Al-Quran','03-20':'Cuti tambahan Hari Raya','03-21':'Hari Raya Puasa',
    '03-22':'Hari Raya Puasa','03-23':'Cuti ganti Hari Raya','05-01':'Hari Pekerja',
    '05-27':'Hari Raya Qurban','05-31':'Hari Wesak','06-01':'Hari Keputeraan Agong',
    '06-02':'Cuti ganti Wesak','06-17':'Awal Muharam','08-25':'Maulidur Rasul',
    '08-31':'Hari Kebangsaan','09-16':'Hari Malaysia','10-25':'Cuti Jubli Perak Sultan Selangor',
    '10-26':'Cuti ganti Jubli Perak','11-08':'Hari Deepavali','11-09':'Cuti ganti Deepavali',
    '12-11':'Hari Keputeraan Sultan Selangor','12-25':'Hari Krismas'
  },
  2027:{
    '01-01':'Tahun Baharu','01-22':'Thaipusam','02-06':'Tahun Baharu Cina',
    '02-07':'Tahun Baharu Cina','02-08':'Cuti ganti Tahun Baharu Cina',
    '02-24':'Nuzul Al-Quran','03-10':'Hari Raya Puasa','03-11':'Hari Raya Puasa',
    '05-01':'Hari Pekerja','05-17':'Hari Raya Qurban','05-20':'Hari Wesak',
    '06-06':'Awal Muharam','06-07':'Hari Keputeraan Agong','06-08':'Cuti ganti Awal Muharam',
    '08-15':'Maulidur Rasul','08-16':'Cuti ganti Maulidur Rasul','08-31':'Hari Kebangsaan',
    '09-16':'Hari Malaysia','10-28':'Hari Deepavali','12-11':'Hari Keputeraan Sultan Selangor',
    '12-25':'Hari Krismas'
  }
};
export function malaysiaOfficeParts(now=new Date()){
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kuala_Lumpur',
    year:'numeric',month:'2-digit',day:'2-digit',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  }).formatToParts(now);
  const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));
  return {year:Number(p.year),date:p.month+'-'+p.day,day:p.weekday,minute:Number(p.hour)*60+Number(p.minute)};
}
export function officeHoursStatus(now=new Date(),override=null){
  const {year,date,day,minute}=malaysiaOfficeParts(now);
  const expiry=override?.expiresAt?.toDate?.() ?? (override?.expiresAt instanceof Date?override.expiresAt:null);
  if(expiry && expiry>now && ['open','closed'].includes(override.state))
    return {state:override.state,detail:override.state==='open'?'Dibuka oleh admin':'Ditutup oleh admin hingga '+formatOfficeExpiry(expiry)};
  if(!holidays[year])return {state:'unknown',detail:'Jadual cuti tahun ini belum dikemas kini'};
  const holiday=holidays[year][date];
  if(holiday)return {state:'closed',detail:'Cuti umum · '+holiday};
  if(day==='Sun')return {state:'closed',detail:'Tutup hari Ahad'};
  const saturday=day==='Sat', close=saturday?780:1050;
  if(minute<540||minute>=close)return {state:'closed',detail:saturday?'Waktu buka 9 pagi – 1 petang':'Waktu buka 9 pagi – 5:30 petang'};
  if(!saturday){
    const start=day==='Fri'?750:780, end=day==='Fri'?870:840;
    if(minute>=start&&minute<end)return {state:'break',detail:day==='Fri'?'Rehat hingga 2:30 petang':'Rehat hingga 2 petang'};
  }
  return {state:'open',detail:saturday?'Buka hingga 1 petang':'Buka hingga 5:30 petang'};
}
export function endOfMalaysiaDay(now=new Date()){
  const local=new Date(now.getTime()+8*3600000);
  return new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate()+1)-8*3600000);
}

export function formatOfficeExpiry(date){
  return new Intl.DateTimeFormat('ms-MY',{timeZone:'Asia/Kuala_Lumpur',day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true}).format(date);
}
export function malaysiaInputValue(date){
  return new Date(date.getTime()+8*3600000).toISOString().slice(0,16);
}
export function parseMalaysiaClosure(value,now=new Date()){
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return null;
  const date=new Date(value+':00+08:00');
  if(!Number.isFinite(date.getTime())||malaysiaInputValue(date)!==value||date<=now||date-now>90*86400000)return null;
  return date;
}
