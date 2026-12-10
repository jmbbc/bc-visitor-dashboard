import { doc, getDocFromServer } from 'https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js';

const form = document.getElementById('lookup');
const unit = document.getElementById('unit');
const status = document.getElementById('lookup-status');
const statement = document.getElementById('statement');
const amount = statement.querySelector('.amount');
const currency = new Intl.NumberFormat('ms-MY', {style: 'currency', currency: 'MYR'});
let requestId = 0;

unit.addEventListener('input', () => {
  requestId++;
  statement.hidden = true;
  status.textContent = '';
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const id = ++requestId;
  const number = unit.value.trim().toUpperCase().replace(/\s*-\s*/g, '-');
  statement.hidden = true;
  if (!/^[A-Z0-9]+-\d+-\d+$/.test(number)) {
    status.textContent = 'Masukkan nombor unit lengkap, contohnya B3-4-6.';
    return;
  }
  status.textContent = 'Sedang menyemak…';
  try {
    const snapshot = await getDocFromServer(doc(window.__FIRESTORE, 'publicUnitArrears', number));
    if (id !== requestId) return;
    const balance = snapshot.data()?.arrearsAmount;
    if (!Number.isFinite(balance)) {
      status.textContent = 'Jumlah tunggakan untuk unit ini belum tersedia.';
      return;
    }
    amount.textContent = currency.format(Math.max(0, balance));
    document.getElementById('balance-title').textContent = 'Jumlah tunggakan · ' + number;
    statement.hidden = false;
    status.textContent = 'Jumlah tunggakan dipaparkan.';
  } catch {
    if (id === requestId) status.textContent = 'Semakan tidak dapat dibuat. Sila cuba semula.';
  }
});
