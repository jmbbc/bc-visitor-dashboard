import {initializeTestEnvironment,assertFails} from '@firebase/rules-unit-testing';
import {doc,getDoc,setDoc,serverTimestamp,getDocs,collection} from 'firebase/firestore';
import {readFileSync} from 'node:fs';
const env=await initializeTestEnvironment({projectId:'demo-cleared-unit',firestore:{host:'127.0.0.1',port:8151,rules:readFileSync(process.env.PARKING_TEST_RULES||'firestore.rules','utf8')}});
try{
 const admin=env.authenticatedContext('a',{admin:true}).firestore(),guard=env.authenticatedContext('g',{guard:true}).firestore();
 const ref=db=>doc(db,'parkingUnitSummaries','A');
 const data={version:1,checkedAt:serverTimestamp(),charged:1000,paid:500,outstanding:500,credit:0,count:1,unpaid:1,unknownCount:0};
 await setDoc(ref(admin),data);
 await getDoc(ref(guard));
 await assertFails(setDoc(ref(guard),data));
 await assertFails(getDoc(ref(env.unauthenticatedContext().firestore())));
 await assertFails(getDocs(collection(guard,'parkingUnitSummaries')));
 await assertFails(setDoc(ref(admin),{...data,outstanding:0}));
 await assertFails(setDoc(ref(admin),{...data,name:'invalid'}));
 console.log('PASS summary permissions and totals');
}finally{await env.cleanup()}
