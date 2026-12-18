import test from 'node:test';
import assert from 'node:assert/strict';
import {unitDue} from '../js/parking-carry.mjs';
import {quoteFromUnitState} from '../js/unit-cooldown.mjs';
const row={id:'now',hostUnit:'TEST',category:'Pelawat',stayOver:'Yes',status:'Pending'};
const old={...row,id:'old',status:'Checked Out'};
const charges=new Map([['old',{registrationId:'old',amountSen:1500,paidSen:500}],['now',{registrationId:'now',amountSen:2000,paidSen:0}]]);
test('unit debt counts each checked visit once, excluding unused, other units and pending',()=>{
 const rows=[old,old,{...old,id:'unused',parkingUnused:true},{...old,id:'other',hostUnit:'B'},{...row,id:'pending'},row];
 assert.equal(unitDue(rows,charges,row).total,3000);
 assert.equal(unitDue([{...old,status:'Checked In'}],charges,row).carried,1000);
 assert.equal(unitDue([{...old,parkingReviewRequired:true}],charges,row).total,null);
 assert.equal(unitDue([{...old,id:'missing'}],charges,row).total,null);
 assert.equal(unitDue([{...old,eta:'2026-12-20'}],charges,{...row,eta:'2026-12-19'}).carried,0);
 const paid=new Map(charges);paid.set('old',{...paid.get('old'),paidSen:1600});
 assert.equal(unitDue(rows,paid,row).total,2000);
});
test('3 to 2 starts day one, overlapping use remains subject to review',()=>{
 const state={unitId:'TEST',category:3,mainUsageDays:7,lastAnyEnd:'2026-12-01',lastMainEnd:'2026-12-01',cycleStart:'2026-11-25'};
 const q=start=>quoteFromUnitState({unitId:'TEST',category:2,state,start,end:'2026-12-03'});
 assert.equal(q('2026-12-02').totalSen,500);
 assert.equal(q('2026-12-02').nextState.cycleStart,'2026-12-02');
 assert.equal(q('2026-12-01').status,'requires_review');
});
