import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMalaysiaClosure,officeHoursStatus,malaysiaInputValue} from '../js/office-hours.mjs';
test('scheduled closure expires back to normal schedule',()=>{
  const now=new Date('2026-12-18T10:00:00+08:00');
  const expiry=parseMalaysiaClosure('2026-12-21T10:00',now);
  assert.equal(expiry.toISOString(),'2026-12-21T02:00:00.000Z');
  assert.equal(officeHoursStatus(new Date('2026-12-21T09:59:00+08:00'),{state:'closed',expiresAt:expiry}).state,'closed');
  assert.equal(officeHoursStatus(expiry,{state:'closed',expiresAt:expiry}).state,'open');
  assert.equal(malaysiaInputValue(expiry),'2026-12-21T10:00');
  for(const value of ['2026-12-17T10:00','2027-02-30T10:00','2027-07-01T10:00','invalid'])
    assert.equal(parseMalaysiaClosure(value,now),null);
});
