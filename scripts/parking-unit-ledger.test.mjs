import test from 'node:test';import assert from 'node:assert/strict';
import {buildUnitParkingLedger} from '../js/parking-unit-ledger.mjs';
import {explainParkingCharge} from '../js/charge-explanation-model.mjs';
import {calendarForUnit} from '../js/charge-calendar-model.mjs';
const r=(id,start,end,plate='CAR1',category=1,created=start)=>({id,hostUnit:'TEST',vehicleType:'Kereta / 4x4',category:'Pelawat',stayOver:'Yes',status:'Pending',eta:start+'T00:00:00+08:00',etd:end+'T00:00:00+08:00',createdAt:created+'T00:00:00+08:00',unitCategory:'Kategori '+category,vehicleNo:plate,vehicleNumbers:[plate]});
test('same plate overlapping date has one owner, three usage dates and no duplicate charge',()=>{const x=buildUnitParkingLedger([r('a','2026-10-13','2026-10-14','vm 4200',2),r('b','2026-10-14','2026-10-15','VM4200',2)],{unit:'TEST',from:'2026-10-13'});assert.equal(x.state.mainUsageDays,3);assert.equal(x.daily.length,3);assert.deepEqual(x.plans.map(p=>p.totalSen),[500,500]);assert.equal(x.plans[1].lines[0].shared,true);assert.equal(x.plans[1].lines[0].amountSen,0)});
test('removing one overlapping registration retains dates covered by the other',()=>{for(const excludedId of ['a','b']){const x=buildUnitParkingLedger([r('a','2026-10-13','2026-10-14'),r('b','2026-10-14','2026-10-15')],{unit:'TEST',from:'2026-10-13',excludedId});assert.equal(x.daily.length,2);assert.equal(x.state.mainUsageDays,2);assert.ok(x.daily.some(l=>l.date==='2026-10-14'));assert.ok(x.daily.every(l=>l.ownerId!==excludedId));}});
test('earliest submission owns main slot; different plate is additional even in another request',()=>{const a=r('a','2026-10-13','2026-10-14','FIRST',1,'2026-10-12'),b=r('b','2026-10-13','2026-10-15','SECOND',1,'2026-10-11');const x=buildUnitParkingLedger([a,b],{unit:'TEST'});assert.equal(x.daily.find(l=>l.date==='2026-10-13'&&l.plate==='SECOND').role,'main');assert.equal(x.plans.find(p=>p.record.id==='a').totalSen,2000);assert.equal(x.state.mainUsageDays,3);const y=buildUnitParkingLedger([a,b],{unit:'TEST',excludedId:'b'});assert.equal(y.plans[0].totalSen,0);assert.ok(y.daily.every(l=>l.role==='main'));});
test('extra vehicle in same request is charged per date and promotes to main when alone',()=>{const a={...r('a','2026-10-13','2026-10-14'),vehicleNumbers:['CAR1','CAR2'],vehicleRowsDetailed:[{plate:'CAR1'},{plate:'CAR2',startDate:'2026-10-14',endDate:'2026-10-15'}]};const x=buildUnitParkingLedger([a],{unit:'TEST'});assert.equal(x.plans[0].totalSen,1000);assert.equal(x.state.mainUsageDays,3);assert.equal(x.daily.find(l=>l.date==='2026-10-15').role,'main');});
test('cooldown is based on last covered unit date, including additional vehicles',()=>{const rows=[r('a','2026-10-08','2026-10-09'),r('b','2026-10-13','2026-10-15')];const x=buildUnitParkingLedger(rows,{unit:'TEST',from:'2026-10-13'});assert.equal(x.plans.find(p=>p.record.id==='b').quote.mainStartDay,1);assert.equal(x.plans.find(p=>p.record.id==='b').totalSen,0);});
test('category 3 duplicate is charged once; additional uses its category rate',()=>{const x=buildUnitParkingLedger([r('a','2026-10-13','2026-10-14','SAME',3),r('b','2026-10-14','2026-10-15','SAME',3),r('c','2026-10-14','2026-10-14','OTHER',3)],{unit:'TEST'});assert.equal(x.daily.reduce((n,l)=>n+l.amountSen,0),7000);assert.equal(x.state.mainUsageDays,3)});
test('calendar and explanation sum allocated daily charges without counting shared date twice',()=>{const x=buildUnitParkingLedger([r('a','2026-10-13','2026-10-14','SAME',2),r('b','2026-10-14','2026-10-15','SAME',2)],{unit:'TEST'});const rows=x.plans.map(p=>({...p.record,parkingQuote:p.quote,parkingDailyBreakdown:p.lines,parkingLedgerVersion:x.version}));const c=calendarForUnit(rows,'2026-10');assert.equal(c.totalKnown,10);assert.equal(c.unknown,false);assert.equal(c.activeDays,3);assert.equal(explainParkingCharge(rows[1],null).days[0][3],0);});

test('explicit zero-counter snapshot preserves completed payment reset before later non-overlapping use',()=>{const a=r('a','2026-10-01','2026-10-03'),b={...r('b','2026-10-04','2026-10-06'),parkingPriorState:{exists:true,category:1,mainUsageDays:0}};const x=buildUnitParkingLedger([a,b],{unit:'TEST',from:'2026-10-04'});assert.equal(x.plans.length,1);assert.equal(x.plans[0].totalSen,0);assert.equal(x.state.mainUsageDays,3)});

test('a later independent cycle leaves an older overlapping reset outside recalculation',()=>{
 const reset={exists:true,category:1,mainUsageDays:0};
 const paid=r('paid','2026-11-30','2026-12-02','WSU777');
 const overlap={...r('overlap','2026-12-01','2026-12-02'),parkingPriorState:reset};
 const retained={...r('wpu','2026-12-05','2026-12-07','WPU7159'),parkingPriorState:reset};
 const duplicate={...retained,id:'duplicate',parkingUnused:true};
 const absent=r('apd','2026-12-12','2026-12-13','APD682');
 const rows=[paid,overlap,retained,duplicate,absent];
 assert.throws(()=>buildUnitParkingLedger(rows,{unit:'TEST',from:'2026-12-01'}),/reset bayaran bertindih/);
 const result=buildUnitParkingLedger(rows,{unit:'TEST',from:'2026-12-05',excludedId:'apd'});
 assert.deepEqual(result.plans.map(plan=>plan.record.id),['wpu']);
 assert.deepEqual(result.daily.map(day=>day.date),['2026-12-05','2026-12-06','2026-12-07']);
 assert.equal(result.state.mainUsageDays,3);
});
test('payment reset remains valid when category 1 changes to category 2',()=>{const a=r('a','2026-10-01','2026-10-03'),b={...r('b','2026-10-04','2026-10-06','CAR1',2),parkingPriorState:{exists:true,category:1,mainUsageDays:0}};const x=buildUnitParkingLedger([a,b],{unit:'TEST',from:'2026-10-04'});assert.equal(x.plans[0].quote.mainStartDay,1);assert.equal(x.plans[0].totalSen,1000)});
test('invalid parking dates identify the registration and date range',()=>{
 const record={...r('bad','2026-10-13','2026-10-14'),vehicleRowsDetailed:[{plate:'CAR1',startDate:'2026-10-15',endDate:'2026-10-14'}]};
 assert.throws(()=>buildUnitParkingLedger([record],{unit:'TEST'}),/Julat tarikh parkir tidak sah: bad \(2026-10-15 hingga 2026-10-14\)/);
});
