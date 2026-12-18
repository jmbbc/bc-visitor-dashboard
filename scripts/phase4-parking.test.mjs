import test from 'node:test';
import assert from 'node:assert/strict';
import {buildUnitParkingLedger} from '../js/parking-unit-ledger.mjs';
import {summarizeUnit,unitDue} from '../js/parking-carry.mjs';
const row=(id,plate,cat,start=1,end=3)=>({id,hostUnit:'TEST',vehicleType:'Kereta / 4x4',category:'Pelawat',stayOver:'Yes',status:'Checked Out',eta:'2026-12-0'+start,etd:'2026-12-0'+end,createdAt:'2026-11-2'+id,unitCategory:'Kategori '+cat,vehicleNo:plate,vehicleNumbers:[plate]});
for(const cat of [1,2,3])for(const size of [1,2,3])for(const paid of [0,0.5,1,1.2]){
 test('category '+cat+' cars '+size+' payment '+paid,()=>{
 const rows=Array.from({length:size},(_,i)=>row(String(i+1),'ABC'+(100+i),cat));
 rows.push(row('4','abc 100',cat));
 const x=buildUnitParkingLedger([...rows].reverse(),{unit:'TEST'});
 const expected=[0,0,1000,4500][cat]+(size-1)*[0,3000,4500,7500][cat];
 assert.equal(x.daily.length,size*3);
 const charges=new Map(x.plans.map(p=>[p.record.id,{registrationId:p.record.id,amountSen:p.totalSen,paidSen:Math.round(p.totalSen*paid)}]));
 assert.equal(charges.get('4').amountSen,0);
 const l=summarizeUnit(rows,charges,'TEST');
 assert.equal(l.charged,expected);assert.equal(l.outstanding,Math.max(0,expected-Math.round(expected*paid)));
 assert.equal(l.credit,Math.max(0,Math.round(expected*paid)-expected));
 assert.equal(unitDue(rows,charges,rows[0]).total,l.outstanding);
 });
}
for(const [a,b,amount] of [[3,2,0],[3,1,0],[1,2,500],[2,1,500],[1,3,1500],[2,3,1500]]){
 test('transition '+a+' to '+b,()=>{
 const x=buildUnitParkingLedger([row('1','CAR1',a),row('2','CAR2',b,4,4)],{unit:'TEST'});
 assert.equal(x.plans.find(p=>p.record.id==='2').totalSen,amount);
 });
}
