import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initializeTestEnvironment,assertFails,assertSucceeds} from '@firebase/rules-unit-testing';
import {collection,doc,getDoc,getDocs,setDoc,writeBatch,Timestamp} from 'firebase/firestore';

const rules=readFileSync(process.env.BC_RULES_CANDIDATE || new URL('../firestore.rules',import.meta.url),'utf8');
const env=await initializeTestEnvironment({projectId:'demo-arrears-access',firestore:{host:'127.0.0.1',port:8151,rules}});
const publicDb=env.unauthenticatedContext().firestore();
const resident=env.authenticatedContext('resident',{firebase:{sign_in_provider:'password'}}).firestore();
const guard=env.authenticatedContext('guard',{guard:true,firebase:{sign_in_provider:'password'}}).firestore();
const admin=env.authenticatedContext('admin',{admin:true,firebase:{sign_in_provider:'password'}}).firestore();
const privateUnit=db=>doc(db,'units','A-1-1');
const publicBalance=db=>doc(db,'publicUnitArrears','A-1-1');
const data={arrears:true,arrearsAmount:180,category:'Kategori 2',lastUpdatedAt:Timestamp.now(),lastUpdatedBy:'admin',hostPhone:'0120000000'};
try {
  const batch=writeBatch(admin);
  batch.set(privateUnit(admin),data);
  batch.set(publicBalance(admin),{arrearsAmount:180});
  await assertSucceeds(batch.commit());
  assert.deepEqual((await assertSucceeds(getDoc(publicBalance(publicDb)))).data(),{arrearsAmount:180});
  await assertFails(getDocs(collection(publicDb,'publicUnitArrears')));
  await assertFails(getDocs(collection(publicDb,'units')));
  await assertFails(getDoc(privateUnit(publicDb)));
  await assertFails(getDoc(privateUnit(resident)));
  await assertSucceeds(getDoc(privateUnit(guard)));
  await assertFails(setDoc(publicBalance(publicDb),{arrearsAmount:180}));
  await assertFails(setDoc(publicBalance(guard),{arrearsAmount:180}));
  await assertFails(setDoc(publicBalance(admin),{arrearsAmount:180,hostPhone:'0120000000'}));
  await assertFails(setDoc(publicBalance(admin),{arrearsAmount:0}));
  await assertFails(setDoc(privateUnit(admin),{...data,arrearsAmount:0}));
  const update=writeBatch(admin);
  update.set(privateUnit(admin),{...data,arrears:false,arrearsAmount:0});
  update.set(publicBalance(admin),{arrearsAmount:0});
  await assertSucceeds(update.commit());
  assert.equal((await getDoc(publicBalance(publicDb))).data().arrearsAmount,0);
  console.log('PASS: exact public balance only; listing and private reads denied; synchronized admin writes verified.');
} finally {await env.cleanup();}
