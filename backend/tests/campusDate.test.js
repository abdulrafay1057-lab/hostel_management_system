const assert = require('node:assert/strict');
const test = require('node:test');
const { CAMPUS_TIME_ZONE, todayInCampusTimeZone } = require('../utils/campusDate');

test('campus-local calendar date changes at Pakistan midnight, not UTC midnight', () => {
    assert.equal(CAMPUS_TIME_ZONE, 'Asia/Karachi');
    assert.equal(todayInCampusTimeZone(new Date('2026-12-05T18:59:59.999Z')), '2026-12-05');
    assert.equal(todayInCampusTimeZone(new Date('2026-12-05T19:00:00.000Z')), '2026-12-06');
});
