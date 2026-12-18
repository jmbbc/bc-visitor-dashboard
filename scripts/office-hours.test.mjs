import test from 'node:test';
import assert from 'node:assert/strict';
import {officeHoursStatus,endOfMalaysiaDay} from '../js/office-hours.mjs';
const status=s=>officeHoursStatus(new Date(s+'+08:00')).state;
test('office hours, breaks and weekend in Malaysia',()=>{
  for(const [time,state] of [
    ['2026-12-17T08:59','closed'],['2026-12-17T09:00','open'],
    ['2026-12-17T13:00','break'],['2026-12-17T14:00','open'],['2026-12-17T17:30','closed'],
    ['2026-12-18T12:30','break'],['2026-12-18T14:30','open'],
    ['2026-12-19T12:59','open'],['2026-12-19T13:00','closed'],['2026-12-20T10:00','closed'],
    ['2026-12-25T10:00','closed'],['2027-02-08T10:00','closed'],
    ['2027-06-08T10:00','closed'],['2027-08-16T10:00','closed'],
    ['2028-01-03T10:00','unknown']
  ])assert.equal(status(time),state,time);
});
test('admin override expires at Malaysia midnight',()=>{
  const now=new Date('2026-12-20T10:00:00+08:00'),expiresAt=endOfMalaysiaDay(now);
  assert.equal(expiresAt.toISOString(),'2026-12-20T16:00:00.000Z');
  assert.equal(officeHoursStatus(now,{state:'open',expiresAt}).state,'open');
  assert.equal(officeHoursStatus(new Date(expiresAt),{state:'open',expiresAt}).state,'closed');
});
