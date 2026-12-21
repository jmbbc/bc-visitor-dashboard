import {chargeLine,currentVisitQuote} from '../js/wa-charge.mjs';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
const s=readFileSync(new URL('../js/visitor.js',import.meta.url),'utf8');
const build=vm.runInNewContext(s.slice(s.indexOf('function buildWhatsAppUrlForSecurity'),s.indexOf('// Detect iOS user agent'))+';buildWhatsAppUrlForSecurity',{chargeLine,SECURITY_WHATSAPP_NUMBER:'123',normalizeVehicleInput:x=>x});
for(const amount of [0,1050,null,undefined,-1]){
 test('WhatsApp total '+amount,()=>{
 const payload={category:'Pelawat',vehicleNumbers:['ABC123','DEF456'],waConfirmedSen:amount,parkingQuote:{mainTotalSen:9999}};
 const message=new URL(build(payload).waWebUrl).searchParams.get('text');
 assert.match(message,/ABC123/);assert.match(message,/DEF456/);
 assert.equal(message.split('Caj parkir semasa').length,2);
 if(amount!==0&&amount!==1050)assert.ok(message.includes('Caj parkir semasa: Dalam semakan'));
 if(amount===1050)assert.ok(message.endsWith('RM 10.50'));
 if(amount===0)assert.ok(message.endsWith('RM 0.00'));
 assert.ok(!message.includes('99.99'));
 });
}

test('Kategori 3 current visit despite missing history',()=>{
 const q=currentVisitQuote({unitId:'A-11-9',category:3,start:'2026-12-19',end:'2026-12-21',decision:{status:'requires_review',totalSen:null}});
 assert.equal(q.totalSen,4500);
 const message=new URL(build({category:'Pelawat',vehicleNumbers:['ABC123'],waConfirmedSen:q.totalSen,waEstimated:true,carryForwardSen:99999}).waWebUrl).searchParams.get('text');
 assert.ok(message.endsWith('RM 45.00 (Anggaran)'));
 assert.ok(!message.includes('999.99'));
});
test('Current visit category 1 and 2 free days',()=>{
 for(const [category,total] of [[1,0],[2,1000]]){
  const q=currentVisitQuote({unitId:'A-11-9',category,start:'2026-12-19',end:'2026-12-21'});
  assert.equal(q.totalSen,total);
 }
});
test('Additional plate counted once per date',()=>{
 const q=currentVisitQuote({unitId:'A-11-9',category:3,start:'2026-12-19',end:'2026-12-21',mainPlate:'ABC123',
 vehicles:[{plate:'ABC123'},{plate:'DEF456',startDate:'2026-12-19',endDate:'2026-12-20'},{plate:'DEF 456',startDate:'2026-12-20',endDate:'2026-12-21'}]});
 assert.equal(q.totalSen,12000);
});
