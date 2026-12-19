import {chargeLine} from '../js/wa-charge.mjs';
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
