import './firebase-init.js';
import {onAuthStateChanged} from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-auth.js';
import {doc,getDocFromServer,setDoc,serverTimestamp,Timestamp} from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js';
import {endOfMalaysiaDay} from './office-hours.mjs';

const panel=document.getElementById('officeStatusAdmin');
const message=document.getElementById('officeStatusAdminMessage');
const buttons=[...panel.querySelectorAll('[data-office-state]')];
const preview=new URLSearchParams(location.search).get('preview')==='1';
const labels={auto:'Automatik',open:'Buka hari ini',closed:'Tutup hari ini'};
const ref=()=>doc(window.__FIRESTORE,'officeStatus','main');
function display(state){
  message.textContent=labels[state]?'Status semasa · '+labels[state]:'Status belum ditetapkan.';
  buttons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.officeState===state)));
}
function busy(value){buttons.forEach(button=>button.disabled=value);}
async function load(){
  if(preview){let saved;try{saved=JSON.parse(localStorage.getItem('office-status-override')||'null');}catch{}display(saved&&new Date(saved.expiresAt)>new Date()?saved.state:'auto');return;}
  try{const snap=await getDocFromServer(ref()),data=snap.exists()?snap.data():null;display(data?.expiresAt?.toDate()>new Date()?data.state:'auto');}
  catch{message.textContent='Status tidak dapat dimuatkan.';}
}
let authorized=false;
if(preview){panel.hidden=false;authorized=true;load();}
else onAuthStateChanged(window.__AUTH,async user=>{
  authorized=false;panel.hidden=true;
  if(!user)return;
  try{const token=await user.getIdTokenResult();if(window.__AUTH.currentUser!==user||token.claims.admin!==true)return;
    authorized=true;panel.hidden=false;await load();
  }catch{}
});
buttons.forEach(button=>button.addEventListener('click',async()=>{
  if(!authorized)return;
  const state=button.dataset.officeState;busy(true);message.textContent='Menyimpan status…';
  try{
    const expiresAt=endOfMalaysiaDay();
    if(preview){localStorage.setItem('office-status-override',JSON.stringify({state,expiresAt}));}
    else{
      const user=window.__AUTH.currentUser;
      if(!user||(await user.getIdTokenResult()).claims.admin!==true)throw Error('access');
      await setDoc(ref(),{state,expiresAt:Timestamp.fromDate(expiresAt),updatedAt:serverTimestamp(),updatedBy:user.uid});
    }
    display(state);message.textContent+=' · Disimpan'+(preview?' (pratonton)':'');
  }catch{message.textContent='Status gagal disimpan. Semak akses admin dan rules Firebase.';}
  finally{busy(false);}
}));
