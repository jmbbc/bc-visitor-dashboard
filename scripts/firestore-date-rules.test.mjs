import {readFileSync} from 'node:fs';
import {initializeTestEnvironment, assertSucceeds, assertFails} from '@firebase/rules-unit-testing';
import {doc, setDoc, updateDoc, Timestamp, deleteField} from 'firebase/firestore';

// Require the emulator explicitly so these fixtures never reach production.
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
const env = await initializeTestEnvironment({projectId:'demo-visitor-date-rules', firestore:{
  host, port:Number(port), rules:readFileSync(new URL('../firestore.rules', import.meta.url),'utf8')
}});
const eta = Timestamp.fromDate(new Date('2026-12-15T00:00:00Z'));
const earlier = Timestamp.fromDate(new Date('2026-12-14T00:00:00Z'));
const later = Timestamp.fromDate(new Date('2026-12-16T00:00:00Z'));
const base = {hostUnit:'A-1-1',hostName:'Test',category:'Pelawat',visitorName:'Test',
  vehicleNo:'TEST123',eta,createdAt:eta,updatedAt:eta,status:'Pending'};
try {
  const guest = env.unauthenticatedContext().firestore();
  const admin = env.authenticatedContext('test-admin',{admin:true}).firestore();
  for (const [id, fields] of [['later',{etd:later}],['same',{etd:eta}],['null',{etd:null}],['missing',{}]])
    await assertSucceeds(setDoc(doc(guest,'responses',id),{...base,...fields}));
  await assertFails(setDoc(doc(guest,'responses','earlier'),{...base,etd:earlier}));
  await assertFails(setDoc(doc(guest,'responses','invalid'),{...base,etd:'yesterday'}));
  const ref = doc(admin,'responses','later');
  await assertFails(updateDoc(ref,{etd:earlier}));
  await assertSucceeds(updateDoc(ref,{etd:eta}));
  await assertSucceeds(updateDoc(ref,{etd:deleteField()}));
  console.log('Firestore date rules: create and update cases passed');
} finally { await env.cleanup(); }
