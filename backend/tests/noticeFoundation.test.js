'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const Notice = require('../models/Notice');
const { REQUIRED_INDEXES, hasRequiredIndex } = require('../config/indexReadiness');
const { NOTICE_CATEGORIES, NOTICE_STATUSES, NOTICE_PRIORITIES, validateNoticeContent, validateNoticeTransition, noticeVisibleTo } = require('../utils/noticeLifecycle');

const id = () => new mongoose.Types.ObjectId();
const content = (overrides = {}) => ({ title: '  Term dates  ', body: '  The academic term begins Monday.  ', category: 'Academic', ...overrides });

test('Notice schema declares approved fields, timestamps, and non-unique indexes', () => {
    assert.deepEqual(NOTICE_CATEGORIES, ['General', 'Academic', 'Maintenance', 'Fees', 'Emergency']);
    assert.deepEqual(NOTICE_PRIORITIES, ['Normal', 'Important']);
    assert.deepEqual(NOTICE_STATUSES, ['Draft', 'Published', 'Archived']);
    for (const [field, ref] of [['createdBy', 'User'], ['updatedBy', 'User'], ['publishedBy', 'User'], ['archivedBy', 'User']]) {
        assert.equal(Notice.schema.path(field).options.ref, ref);
    }
    assert.equal(Notice.schema.options.timestamps, true);
    assert.ok(Notice.schema.indexes().every(([, options]) => options.unique !== true));
    const requirements = REQUIRED_INDEXES.filter((entry) => entry.model === 'Notice');
    assert.equal(requirements.length, 2);
    for (const requirement of requirements) assert.equal(hasRequiredIndex([{ key: requirement.keys }], requirement), true);
});

test('notice content trims and validates bounds, enums, role audience consistency and expiry values', () => {
    const result = validateNoticeContent(content({ audienceType: 'roles', audienceRoles: ['student', 'staff'], expiresAt: '2027-01-10T00:00:00Z' }));
    assert.equal(result.title, 'Term dates');
    assert.equal(result.body, 'The academic term begins Monday.');
    assert.deepEqual(result.audienceRoles, ['student', 'staff']);
    for (const value of [
        content({ title: ' ' }), content({ body: '<p>rich text</p>' }), content({ title: 'x'.repeat(161) }),
        content({ category: 'Other' }), content({ priority: 'Urgent' }), content({ audienceType: 'all', audienceRoles: ['student'] }),
        content({ audienceType: 'roles', audienceRoles: [] }), content({ audienceType: 'roles', audienceRoles: ['student', 'student'] }),
        content({ audienceType: 'roles', audienceRoles: ['root'] }), content({ expiresAt: 'invalid-date' })
    ]) assert.throws(() => validateNoticeContent(value), { status: 400 });
});

test('Draft, Published, and Archived lifecycle metadata and transition rules are enforced', async () => {
    const createdBy = id();
    const now = new Date('2027-01-01T00:00:00Z');
    const base = { ...content(), createdBy, updatedBy: createdBy };
    await new Notice(base).validate();
    await assert.rejects(new Notice({ ...base, status: 'Published' }).validate(), mongoose.Error.ValidationError);
    await assert.rejects(new Notice({ ...base, audienceType: 'roles', audienceRoles: [] }).validate(), mongoose.Error.ValidationError);
    await assert.rejects(new Notice({ ...base, expiresAt: new Date(now.getTime() - 1), status: 'Published', publishedBy: createdBy, publishedAt: now }).validate(), mongoose.Error.ValidationError);
    const published = validateNoticeTransition({ notice: { status: 'Draft', expiresAt: new Date(now.getTime() + 1000) }, targetStatus: 'Published', actorId: createdBy, now });
    assert.deepEqual(published, { status: 'Published', publishedBy: createdBy, publishedAt: now });
    assert.deepEqual(validateNoticeTransition({ notice: { status: 'Published' }, targetStatus: 'Archived', actorId: createdBy, now }), { status: 'Archived', archivedBy: createdBy, archivedAt: now });
    assert.throws(() => validateNoticeTransition({ notice: { status: 'Archived' }, targetStatus: 'Published', actorId: createdBy }), { status: 409 });
});

test('notice visibility filters expiry and role audiences without stored Expired status', () => {
    const now = new Date('2027-01-01T00:00:00Z');
    const published = { status: 'Published', audienceType: 'all', audienceRoles: [], expiresAt: null };
    assert.equal(noticeVisibleTo(published, 'student', now), true);
    assert.equal(noticeVisibleTo({ ...published, audienceType: 'roles', audienceRoles: ['warden'] }, 'student', now), false);
    assert.equal(noticeVisibleTo({ ...published, expiresAt: new Date(now.getTime()) }, 'admin', now), false);
    assert.equal(noticeVisibleTo({ ...published, status: 'Archived' }, 'admin', now), false);
});

test('expiry accepts explicit timezone timestamps, preserves no expiry and rejects publication boundary', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    assert.equal(validateNoticeContent(content()).expiresAt, null);
    assert.equal(validateNoticeContent(content({ expiresAt: '2027-01-01T05:00:01+05:00' })).expiresAt.toISOString(), '2027-01-01T00:00:01.000Z');
    for (const expiresAt of ['2027-01-01', '2027-01-01T05:00:00', 'invalid']) {
        assert.throws(() => validateNoticeContent(content({ expiresAt })), { status: 400 });
    }
    assert.throws(() => validateNoticeTransition({ notice: { status: 'Draft', expiresAt: now }, targetStatus: 'Published', actorId: id(), now }), { status: 400 });
    assert.equal(noticeVisibleTo({ status: 'Published', audienceType: 'all', expiresAt: null }, 'student', now), true);
});
