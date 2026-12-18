import './firebase-init.js';
import {onAuthStateChanged} from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-auth.js';
import {doc,getDocFromServer,setDoc,serverTimestamp,Timestamp} from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js';
import {endOfMalaysiaDay,formatOfficeExpiry,malaysiaInputValue,parseMalaysiaClosure} from './office-hours.mjs';

const panel=document.getElementById('officeStatusAdmin');
const message=document.getElementById('officeStatusAdminMessage');
const form=document.getElementById('officeClosureForm');
const input=document.getElementById('officeClosedUntil');
const buttons=[...panel.querySelectorAll('[data-office-state]')];
const preview=new URLSearchParams(location.search).get('preview')==='1';
const labels={auto:'Automatik',open:'Buka hari ini',closed:'Tutup'};
const ref=()=>doc(window.__FIRESTORE,'officeStatus','main');
let authorized=false;
function display(data){
  const expiry=data?.expiresAt instanceof Date?data.expiresAt:data?.expiresAt?.toDate?.();
  const state=expiry>new Date()?data?.state:'auto';
  message.textContent=state==='closed'&&expiry?'Tutup hingga '+formatOfficeExpiry(expiry):
    'Status semasa · '+(labels[state]||'Automatik');
  buttons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.officeState===state)));
}
function busy(value){panel.querySelectorAll('button,input').forEach(el=>el.disabled=value);}
async function load(){
  try{
    if(preview){const saved=JSON.parse(localStorage.getItem('office-status-override')||'null');
      display(saved?{...saved,expiresAt:new Date(saved.expiresAt)}:null);return;}
    const snap=await getDocFromServer(ref());display(snap.exists()?snap.data():null);
  }catch{message.textContent='Status tidak dapat dimuatkan.';}
}
if(preview){panel.hidden=false;authorized=true;load();}
else onAuthStateChanged(window.__AUTH,async user=>{
  authorized=false;panel.hidden=true;
  if(!user)return;
  try{const token=await user.getIdTokenResult();if(window.__AUTH.currentUser!==user||token.claims.admin!==true)return;
    authorized=true;panel.hidden=false;await load();
  }catch{}
});
input.min=malaysiaInputValue(new Date(Date.now()+60000));
input.max=malaysiaInputValue(new Date(Date.now()+90*86400000));
async function save(state,expiresAt){
  if(!authorized)return;
  busy(true);message.textContent='Menyimpan status…';
  try{
    if(preview)localStorage.setItem('office-status-override',JSON.stringify({state,expiresAt}));
    else{
      const user=window.__AUTH.currentUser;
      if(!user||(await user.getIdTokenResult()).claims.admin!==true)throw Error('access');
      await setDoc(ref(),{state,expiresAt:Timestamp.fromDate(expiresAt),updatedAt:serverTimestamp(),updatedBy:user.uid});
    }
    display({state,expiresAt});message.textContent+=' · Disimpan'+(preview?' (pratonton)':'');
  }catch{message.textContent='Status gagal disimpan. Semak akses admin dan rules Firebase.';}
  finally{busy(false);}
}
buttons.forEach(button=>button.addEventListener('click',()=>save(button.dataset.officeState,endOfMalaysiaDay())));
form.addEventListener('submit',event=>{
  event.preventDefault();
  const expiresAt=parseMalaysiaClosure(input.value);
  if(!expiresAt){message.textContent='Pilih tarikh dan masa akan datang dalam tempoh 90 hari.';return;}
  save('closed',expiresAt);
});
