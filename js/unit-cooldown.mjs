import {analyseUnitCycles} from './parking-cycles.mjs';
import {datesInclusive, dailyRateSen, POLICY_VERSION} from './parking-policy.mjs';

export function nextFreeParkingDate({category,lastAnyEnd}) {
  if(category===3)return null;
  if(![1,2].includes(category)||!/^\d{4}-\d{2}-\d{2}$/.test(String(lastAnyEnd||'')))return '';
  const date=new Date(`${lastAnyEnd}T00:00:00Z`);
  if(!Number.isFinite(date.getTime()))return '';
  date.setUTCDate(date.getUTCDate()+4);
  return date.toISOString().slice(0,10);
}

export function quoteFromUnitState({unitId, category, state = null, start, end, lastAnyEnd = end}) {
  const unit=String(unitId || '').trim().toUpperCase();
  const requested=datesInclusive(start,end);
  if(state?.pendingUsageCorrection)return {status:'requires_review',reason:'parking_usage_correction',totalSen:null};
  if(!unit || ![1,2,3].includes(category)) throw new Error('Unit atau kategori tidak sah.');
  if(requested.length>30) throw new Error('Maksimum 30 hari bagi satu permohonan.');
  // Category 3 has no free entitlement or cooldown balance: every requested
  // main-vehicle date is always RM15. Historical category transitions and
  // unmigrated usage therefore cannot make the current amount ambiguous.
  if(category===3){
    if(state?.unitId && state.unitId!==unit) throw new Error('Ringkasan unit tidak sah.');
    // Keep the accounting counter monotonic when a unit moves from Category
    // 1/2 to Category 3. Category 3 still charges RM15 for every requested
    // day; the carried counter exists only for continuity and Firestore state.
    const priorDays=state?.unitId===unit&&Number.isInteger(state.mainUsageDays)&&state.mainUsageDays>=0?state.mainUsageDays:0;
    const lines=requested.map((date,index)=>({date,day:priorDays+index+1,amountSen:dailyRateSen(3,priorDays+index+1,'main')}));
    if(state?.lastAnyEnd && start<=state.lastAnyEnd) return {
      status:'requires_review',reason:'overlapping_or_out_of_order',policyVersion:POLICY_VERSION,
      unitId:unit,lines,totalSen:lines.reduce((sum,line)=>sum+line.amountSen,0)
    };
    const anyEnd=lastAnyEnd<end?end:lastAnyEnd;
    return {status:'quoted',policyVersion:POLICY_VERSION,unitId:unit,lines,totalSen:lines.reduce((sum,line)=>sum+line.amountSen,0),
      nextState:{unitId:unit,category:3,cycleStart:state?.cycleStart||start,mainUsageDays:priorDays+requested.length,lastMainEnd:end,lastAnyEnd:anyEnd,policyVersion:POLICY_VERSION}};
  }
  if(state?.legacyMissingUsage === true) return {status:'requires_review',reason:'legacy_history_not_migrated',totalSen:null};
  let priorDays=0, cycleStart=start,categoryOneTransitionException=false;
  if(state) {
    if(state.unitId!==unit || !Number.isInteger(state.mainUsageDays) || state.mainUsageDays<0 || !state.lastAnyEnd) throw new Error('Ringkasan unit tidak sah.');
    // A zero-day compact state is an explicit entitlement reset. Keep the
    // historical end dates for audit, but do not let them re-apply cooldown.
    if(state.category===category&&state.mainUsageDays===0) state=null;
  }
  if(state) {
    const nextFree=new Date(`${state.lastAnyEnd}T00:00:00Z`); nextFree.setUTCDate(nextFree.getUTCDate()+4);
    const nextFreeKey=nextFree.toISOString().slice(0,10);
    if(start<=state.lastAnyEnd) return {status:'requires_review',reason:'overlapping_or_out_of_order',totalSen:null};
    if(start<nextFreeKey){
      categoryOneTransitionException=(category===1&&state.category===2)||([1,2].includes(category)&&state.category===3);
      // New applications use Category 2 rates without resetting an active Category 1 cycle.
      const categoryOneToTwoContinuation=state.category===1&&category===2;
      if(state.category!==category&&!categoryOneTransitionException&&!categoryOneToTwoContinuation)return {status:'requires_review',reason:'category_transition',totalSen:null};
      // Category 3 has no free entitlement. Moving from category 3 to 1 or 2
      // starts a fresh entitlement immediately. Category 2 to 1
      // keeps the same counter, but benefits from category 1's three free days.
      if([1,2].includes(category)&&state.category===3){priorDays=0;cycleStart=start;}
      else {priorDays=state.mainUsageDays;cycleStart=state.cycleStart;}
    }
  }
  // mainUsageDays is an accounting counter, not a registration quota. It may
  // continue beyond day 30 until the unit completes its three-day cooldown.
  // This preserves the paid-day sequence and prevents a new free entitlement.
  const lines=requested.map((date,index)=>({date,day:priorDays+index+1,amountSen:dailyRateSen(category,priorDays+index+1,'main')}));
  const anyEnd=lastAnyEnd<end?end:lastAnyEnd;
  return {status:'quoted',policyVersion:POLICY_VERSION,unitId:unit,lines,totalSen:lines.reduce((sum,line)=>sum+line.amountSen,0),
    nextState:{unitId:unit,category,cycleStart,mainUsageDays:priorDays+requested.length,lastMainEnd:end,lastAnyEnd:anyEnd,policyVersion:POLICY_VERSION}};
}

// Only call with complete, trusted unit history from an authorized data source.
// Does not read public responses, change past registrations or amend past charges.
export function quoteUnitContinuation({unitId, category, history, application}) {
  const unit=String(unitId || '').trim().toUpperCase();
  if(!unit || !Array.isArray(history) || !application) throw new Error('Sejarah unit diperlukan.');
  const normalize=row=>({...row,unitId:String(row.unitId || '').trim().toUpperCase()});
  const prior=history.map(normalize);
  const request=normalize(application);
  if(request.unitId!==unit || prior.some(row=>row.unitId!==unit)) throw new Error('Sejarah bukan milik unit ini.');
  if(prior.some(row=>row.id===request.id)) throw new Error('ID permohonan sudah digunakan.');
  const requestedDates=datesInclusive(request.start,request.end);
  if(prior.some(row=>row.state!=='cancelled_before_entry' && row.start>request.start)) {
    return {status:'requires_review',reason:'future_registration',totalSen:null};
  }
  const analysis=analyseUnitCycles({unitId:unit,cat:category,allocations:[...prior,request]});
  if(analysis.status==='requires_review') return {status:'requires_review',issues:analysis.issues,totalSen:null};
  const cycle=analysis.cycles.find(c=>c.ledger.some(line=>line.sourceIds.includes(request.id)));
  if(!cycle) throw new Error('Permohonan tidak aktif.');
  const lines=cycle.ledger.filter(line=>line.sourceIds.includes(request.id)).map(line=>({
    date:line.date,day:line.mainUsageDay,
    alreadyRegistered:line.sourceIds.some(id=>id!==request.id),
    amountSen:line.sourceIds.some(id=>id!==request.id)?0:line.candidateAmountSen
  }));
  if(lines.length!==requestedDates.length) throw new Error('Julat permohonan tidak lengkap.');
  return {status:'quoted',unitId:unit,lines,totalSen:lines.reduce((sum,line)=>sum+line.amountSen,0),
    cycleStart:cycle.start,nextFreeDate:cycle.nextEligibleDate,
    mainUsageDays:cycle.mainUsageDays,preserveExistingCharges:true};
}
