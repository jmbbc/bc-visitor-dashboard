const PAGE_SIZE=100;
const MAX_PAGES=50;
const MAX_OVERNIGHT=400;

// Query the unit's visitor registrations in pages. Keep legacy Yes casing
// compatible with the ledger, and retain cancelled/unused overnight rows.
export async function loadParkingHistory({db, sdk, unit, includePendingDay=false}){
  const {collection,query,where,limit,startAfter,getDocs}=sdk;
  const refs=[];
  let cursor=null;
  for(let page=0;page<MAX_PAGES;page++){
    const constraints=[where('hostUnit','==',unit),where('category','==','Pelawat'),limit(PAGE_SIZE)];
    if(cursor)constraints.push(startAfter(cursor));
    const snapshot=await getDocs(query(collection(db,'responses'),...constraints));
    for(const row of snapshot.docs){
      const data=row.data();
      if(String(data.stayOver).toLowerCase()==='yes'||(includePendingDay&&['Pending','Pending Payment','Approved'].includes(data.status)))refs.push(row.ref);
    }
    if(refs.length>MAX_OVERNIGHT)throw Error('Terlalu banyak rekod parkir bermalam; semakan teknikal diperlukan.');
    if(snapshot.size<PAGE_SIZE)return refs;
    cursor=snapshot.docs.at(-1);
  }
  throw Error('Sejarah pelawat melebihi had semakan selamat.');
}
