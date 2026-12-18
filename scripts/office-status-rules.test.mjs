import {readFileSync} from 'node:fs';
import {initializeTestEnvironment,assertSucceeds,assertFails} from '@firebase/rules-unit-testing';
import {doc,collection,getDoc,getDocs,setDoc,serverTimestamp,Timestamp} from 'firebase/firestore';
if(!process.env.FIRESTORE_EMULATOR_HOST)throw Error('Firestore emulator required');
const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');
const env=await initializeTestEnvironment({projectId:'demo-office-status',firestore:{
  host,port:Number(port),rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')
}});
try{
  const guest=env.unauthenticatedContext().firestore();
  const admin=env.authenticatedContext('admin',{admin:true}).firestore();
  const data=()=>({state:'open',expiresAt:Timestamp.fromMillis(Date.now()+3600000),updatedAt:serverTimestamp(),updatedBy:'admin'});
  await assertFails(setDoc(doc(guest,'officeStatus','main'),data()));
  await assertSucceeds(setDoc(doc(admin,'officeStatus','main'),data()));
  await assertSucceeds(getDoc(doc(guest,'officeStatus','main')));
  await assertFails(getDocs(collection(guest,'officeStatus')));
  await assertFails(setDoc(doc(admin,'officeStatus','main'),{...data(),state:'invalid'}));
  await assertSucceeds(setDoc(doc(admin,'officeStatus','main'),{...data(),state:'closed'}));
  await assertSucceeds(setDoc(doc(admin,'officeStatus','main'),{...data(),state:'closed',expiresAt:Timestamp.fromMillis(Date.now()+3*86400000)}));
  await assertFails(setDoc(doc(admin,'officeStatus','main'),{...data(),state:'open',expiresAt:Timestamp.fromMillis(Date.now()+3*86400000)}));
  await assertFails(setDoc(doc(admin,'officeStatus','main'),{...data(),state:'closed',expiresAt:Timestamp.fromMillis(Date.now()+91*86400000)}));
  await assertFails(setDoc(doc(admin,'officeStatus','main'),{...data(),state:'closed',expiresAt:Timestamp.fromMillis(Date.now()-1000)}));
  console.log('Office status rules passed');
}finally{await env.cleanup();}
