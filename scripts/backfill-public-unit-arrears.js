/* Copy unit balances to Firestore without copying any other unit fields.
   Uses Application Default Credentials. Writes require --apply. */
const {initializeApp} = require('firebase-admin/app');
const {getFirestore} = require('firebase-admin/firestore');

async function main() {
  const args = process.argv.slice(2);
  const projectId = args.find(arg => arg.startsWith('--project='))?.slice('--project='.length);
  if (!projectId) throw new Error('Specify --project=PROJECT_ID.');
  const apply = args.includes('--apply');
  const db = getFirestore(initializeApp({projectId}));
  const units = db.collection('units');
  const publicBalances = db.collection('publicUnitArrears');
  const snapshot = await units.select('arrearsAmount').get();
  let count = 0;
  for (const item of snapshot.docs) {
    if (!apply) {
      count += Number(Number.isFinite(item.get('arrearsAmount')));
      continue;
    }
    count += await db.runTransaction(async transaction => {
      const source = await transaction.get(item.ref);
      if (!source.exists) return 0;
      const amount = source.get('arrearsAmount');
      transaction.set(publicBalances.doc(item.id), {arrearsAmount: Number.isFinite(amount) ? amount : null});
      return Number(Number.isFinite(amount));
    });
  }
  console.log(`${apply ? 'Migrated' : 'Found'} ${snapshot.size} unit records, ${count} with a numeric balance.`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
