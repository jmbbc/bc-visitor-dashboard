import * as sdk from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js';
import {onAuthStateChanged} from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-auth.js';
import './firebase-init.js';
import {createUnitParkingLedgerStore} from './parking-unit-ledger-store.mjs?v=phase5';
if(new URLSearchParams(location.search).get('preview')!=='1'){
 let stop=null,stopReviews=null,generation=0;
 onAuthStateChanged(window.__AUTH,async user=>{
  stop?.();stopReviews?.();stop=null;stopReviews=null;document.getElementById('parkingLedgerStatus')?.remove();const token=++generation;if(!user||(await user.getIdTokenResult()).claims.admin!==true||token!==generation)return;
  const store=createUnitParkingLedgerStore({db:window.__FIRESTORE,auth:window.__AUTH,sdk}),inFlight=new Set(),pending=new Map();
  const host=document.getElementById('pageUnitSummary'),status=document.createElement('section');status.id='parkingLedgerStatus';status.className='card';status.style.cssText='padding:14px;margin:12px 0';status.innerHTML='<h4>Penyelarasan caj parkir</h4><p class="small muted">Plat sama pada tarikh sama dikira sekali. Penyelarasan automatik berjalan semasa dashboard admin aktif.</p><div data-ledger-reviews></div>';host?.append(status);
  const retryResults = document.createElement('div');
  status.append(retryResults);
  const activeRetries = new Set();

  async function retryUnit(unit, button) {
   if (activeRetries.has(unit)) return;
   activeRetries.add(unit);
   button.disabled = true;
   const feedback = document.createElement('p');
   feedback.setAttribute('role', 'status');
   feedback.textContent = unit + ': Sedang menghantar permintaan…';
   retryResults.prepend(feedback);
   const ref = sdk.doc(window.__FIRESTORE, 'parkingLedgerQueue', unit);
   let unsubscribe;
   let timeout;
   const finish = message => {
    unsubscribe?.();
    clearTimeout(timeout);
    activeRetries.delete(unit);
    feedback.textContent = unit + ': ' + message;
    for (const retry of status.querySelectorAll('[data-retry-unit]')) {
     if (retry.dataset.retryUnit === unit) retry.disabled = false;
    }
   };
   try {
    await sdk.updateDoc(ref, {status:'pending', requestedAt:sdk.serverTimestamp()});
    if (token !== generation) return;
    feedback.textContent = unit + ': Penyelarasan dalam giliran…';
    timeout = setTimeout(() => finish('Keputusan belum diterima. Semak status semula sebentar lagi.'), 60000);
    unsubscribe = sdk.onSnapshot(ref, {includeMetadataChanges:true}, snapshot => {
     if (token !== generation) { unsubscribe?.(); clearTimeout(timeout); return; }
     if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
     const job = snapshot.data();
     if (!job) finish('Rekod giliran tidak ditemui.');
     else if (job.status === 'done') finish('Penyelarasan selesai.');
     else if (job.status === 'review') finish('Masih perlu semakan. ' + (job.message || ''));
    }, error => finish('Status tidak dapat dimuat. ' + error.message));
   } catch (error) {
    finish('Permintaan gagal. ' + error.message);
   }
  }

  const list = status.querySelector('[data-ledger-reviews]');
  const pageSize = 50;
  let reviewPage = 0;
  let reviewDocs = [];
  function renderReviews() {
   list.replaceChildren();
   if (!reviewDocs.length) {
    list.textContent = 'Tiada penyelarasan tertangguh untuk semakan.';
    return;
   }
   const pageCount = Math.ceil(reviewDocs.length / pageSize);
   reviewPage = Math.min(reviewPage, pageCount - 1);
   list.innerHTML = '<div class="table-wrap ledger-review-table-wrap"><table class="ledger-review-table" aria-label="Penyelarasan caj parkir"><thead><tr><th scope="col">Unit</th><th scope="col">Isu</th><th scope="col">Tindakan</th></tr></thead><tbody></tbody></table></div>';
   const body = list.querySelector('tbody');
   const first = reviewPage * pageSize;
   for (const item of reviewDocs.slice(first, first + pageSize)) {
    const row = body.insertRow();
    const unit = document.createElement('th');
    unit.scope = 'row';
    unit.textContent = item.id;
    row.append(unit);
    const issue = row.insertCell();
    const action = row.insertCell();
    const message = item.data().message || '';
    const legacyLimit = /^Lebih 100 rekod; perlu semakan teknikal\.?$/i.test(message);
    const invalidDate = /Invalid date range|Invalid date|Use YYYY-MM-DD|Julat tarikh parkir tidak sah/i.test(message);
    const guidance = message.includes('reset bayaran bertindih')
      ? 'Semak tarikh parkir yang bertindih dan rekod bayaran yang memulakan kitaran baharu.'
      : invalidDate
        ? 'Semak tarikh masuk dan keluar pada pendaftaran. Tarikh keluar mesti pada atau selepas tarikh masuk.'
      : message.includes('Kategori asal tidak lengkap')
        ? 'Semak kategori atau baki tunggakan asal pada ID pendaftaran ini.'
        : /Lebih 100 rekod/i.test(message) ? 'Had lama telah dikemas kini. Cuba penyelarasan semula untuk menyemak kitaran parkir.' : '';
    issue.textContent = message || 'Caj berbayar atau pelarasan manual memerlukan semakan.';
    if (guidance) {
     const note = document.createElement('small');
     note.textContent = guidance;
     action.append(note);
     if (message === 'Kitaran memerlukan semakan: reset bayaran bertindih') {
      const finish = document.createElement('button');
      finish.type='button';
      finish.className='btn-ghost';
      finish.textContent='Guna keputusan cooldown';
      finish.addEventListener('click',async()=>{
       finish.disabled=true;
       const result=document.createElement('p');
       result.setAttribute('role','status');
       retryResults.prepend(result);
       try {
        const outcome=await store.reconcile({unit:item.id,queuedResponseId:item.data().responseId,applyCooldownDecision:true});
        if(outcome.skipped)throw Error('Giliran berubah. Muat semula senarai.');
        result.textContent=item.id+' — Penyelarasan selesai. Caj dan bayaran dikekalkan.';
        window.dispatchEvent(new CustomEvent('dashboard:parking-usage-corrected',{detail:{unit:item.id}}));
       } catch(error) {
        result.textContent=item.id+' — '+error.message;
        finish.disabled=false;
       }
      });
      action.append(finish);
     }
     if (!legacyLimit && !invalidDate && !message.includes('Kategori asal tidak lengkap')) continue;
    }
    if (/^\d+ rekod perlu semakan$/.test(message)) {
     const note = document.createElement('small');
     note.textContent = 'Cuba semula untuk mendapatkan ID dan sebab semakan.';
     action.append(note);
    }
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn-ghost';
    retry.textContent = 'Cuba semula';
    retry.setAttribute('aria-label', 'Cuba penyelarasan semula untuk ' + item.id);
    retry.dataset.retryUnit = item.id;
    retry.disabled = activeRetries.has(item.id);
    retry.addEventListener('click', async () => {
     if(!legacyLimit){retryUnit(item.id,retry);return;}
     retry.disabled=true;
     const feedback=document.createElement('p');
     feedback.setAttribute('role','status');
     feedback.textContent=item.id+' — Sedang menyelaras…';
     retryResults.prepend(feedback);
     try{
      const result=await store.reconcile({unit:item.id,queuedResponseId:item.data().responseId,retryLegacyLimit:true});
      if(result.skipped)throw Error('Giliran telah berubah. Muat semula senarai.');
      feedback.textContent=item.id+(result.affected?' — Masih perlu semakan.':' — Penyelarasan selesai.');
      window.dispatchEvent(new CustomEvent('dashboard:parking-usage-corrected',{detail:{unit:item.id}}));
     }catch(error){feedback.textContent=item.id+' — '+error.message;retry.disabled=false;}
    });
    action.append(retry);
    if (/^\d+ rekod perlu semakan:/.test(message) && message.includes('rekod bayaran dilindungi')) {
     const confirm = document.createElement('button');
     confirm.type = 'button';
     confirm.className = 'btn-ghost';
     confirm.textContent = 'Sahkan semakan dan kekalkan bayaran';
     confirm.addEventListener('click', async () => {
      const reason = window.prompt('Sebab mengesahkan semakan untuk ' + item.id + ' dan mengekalkan caj serta bayaran');
      if (reason === null) return;
      confirm.disabled = true;
      const feedback = document.createElement('p');
      feedback.setAttribute('role', 'status');
      retryResults.prepend(feedback);
      try {
       await store.confirmPaidReview(item.id, item.data(), reason);
       feedback.textContent = item.id + ' — Semakan selesai. Caj dan bayaran dikekalkan.';
       window.dispatchEvent(new CustomEvent('dashboard:parking-usage-corrected',{detail:{unit:item.id}}));
      } catch (error) {
       feedback.textContent = item.id + ' — ' + error.message;
       confirm.disabled = false;
      }
     });
     action.append(confirm);
    }
   }
   if (pageCount > 1) {
    const nav = document.createElement('nav');
    nav.className = 'ledger-review-pagination';
    nav.setAttribute('aria-label', 'Halaman semakan caj');
    nav.innerHTML = '<button type="button" class="btn-ghost">Sebelumnya</button><span aria-live="polite"></span><button type="button" class="btn-ghost">Seterusnya</button>';
    const [previous, label, next] = nav.children;
    label.textContent = (first + 1) + '–' + Math.min(first + pageSize, reviewDocs.length) + ' daripada ' + reviewDocs.length;
    previous.disabled = reviewPage === 0;
    next.disabled = reviewPage === pageCount - 1;
    previous.onclick = () => changeReviewPage(-1);
    next.onclick = () => changeReviewPage(1);
    list.append(nav);
   }

  }
  function changeReviewPage(offset) {
   reviewPage += offset;
   renderReviews();
   const buttons = [...list.querySelectorAll('.ledger-review-pagination button')].filter(button => !button.disabled);
   (offset < 0 ? buttons[0] : buttons.at(-1))?.focus();
  }
  stopReviews=sdk.onSnapshot(sdk.query(sdk.collection(window.__FIRESTORE,'parkingLedgerQueue'),sdk.where('status','==','review')),snapshot=>{
   reviewDocs = snapshot.docs;
   renderReviews();
  },error=>{list.textContent='Status penyelarasan tidak dapat dimuat: '+error.message;});
  async function process(unit,job){
   if(inFlight.has(unit)||token!==generation)return;inFlight.add(unit);
   try{const result=await store.reconcile({unit,queuedResponseId:job.responseId});for(const {key,registrationId,amountSen} of result.messages||[]){
     sdk.setDoc(sdk.doc(window.__FIRESTORE,'parkingMessageCharges',key),{registrationId,amountSen,at:sdk.serverTimestamp()})
       .catch(()=>console.warn('Caj WhatsApp tidak dapat dikongsi.'));
   }
   if(!result.skipped)window.dispatchEvent(new CustomEvent('dashboard:parking-usage-corrected',{detail:{unit}}));}
   catch(error){
    console.warn('Penyelarasan caj unit memerlukan semakan:',unit,error.message);if(token!==generation || error.code==='parking-admin-session-changed' || window.__AUTH.currentUser?.uid!==user.uid)return;
    await sdk.runTransaction(window.__FIRESTORE,async tx=>{const ref=sdk.doc(window.__FIRESTORE,'parkingLedgerQueue',unit),current=await tx.get(ref);if(token!==generation || window.__AUTH.currentUser?.uid!==user.uid)return;if(current.exists()&&current.data().status==='pending'&&current.data().responseId===job.responseId&&current.data().requestedAt?.isEqual(job.requestedAt))tx.update(ref,{status:'review',message:error.message,processedAt:sdk.serverTimestamp(),processedBy:user.uid});}).catch(()=>{});
   }finally{inFlight.delete(unit);const next=pending.get(unit);if(next?.requestedAt && (next.responseId!==job.responseId || !job.requestedAt || !next.requestedAt.isEqual(job.requestedAt)))process(unit,next);}
  }
  stop=sdk.onSnapshot(sdk.query(sdk.collection(window.__FIRESTORE,'parkingLedgerQueue'),sdk.where('status','==','pending'),sdk.limit(10)),{includeMetadataChanges:true},snapshot=>{
   pending.clear();
   for(const item of snapshot.docs){
    if(item.metadata.hasPendingWrites || item.metadata.fromCache)continue;
    const job=item.data();
    if(job.requestedAt)pending.set(item.id,job);
   }
   for(const [unit,job]of pending)process(unit,job);
  },error=>console.warn('Penyelarasan caj tidak tersedia:',error.message));
 });
}
