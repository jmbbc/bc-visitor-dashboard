import {officeHoursStatus} from './office-hours.mjs';
const badge=document.getElementById('officeStatusBadge');
const detail=document.getElementById('officeStatusDetail');
const preview=['localhost','127.0.0.1','[::1]'].includes(location.hostname) || new URLSearchParams(location.search).get('preview')==='1';
let override=null,lastLoad=0;
function render(){
  const {state,detail:description}=officeHoursStatus(new Date(),override);
  badge.dataset.state=state;
  const label=({open:'Online',closed:'Offline',break:'Rehat',unknown:'Belum tersedia'})[state];
  if(badge.textContent!==label)badge.textContent=label;
  detail.textContent=description;
}
async function load(){
  lastLoad=Date.now();
  if(preview){try{const saved=JSON.parse(localStorage.getItem('office-status-override')||'null');override=saved?{...saved,expiresAt:new Date(saved.expiresAt)}:null;}catch{override=null;}render();return;}
  try{
    await import('./firebase-init.js');
    const {doc,getDocFromServer}=await import('https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js');
    const snapshot=await getDocFromServer(doc(window.__FIRESTORE,'officeStatus','main'));
    override=snapshot.exists()?snapshot.data():null;
  }catch{override=null;}
  render();
}
render();load();
// Recalculate locally without additional Firestore reads.
setInterval(render,30000);
window.addEventListener('pageshow',event=>{if(event.persisted)load();});
window.addEventListener('storage',event=>{if(preview&&event.key==='office-status-override')load();});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&Date.now()-lastLoad>=60000)load();});
