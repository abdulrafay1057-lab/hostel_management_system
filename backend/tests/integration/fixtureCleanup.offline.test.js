'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const mongoose = require('mongoose');
const path = require('node:path');
const { getModels, identityClaimOwnershipFilter, normalizeFixtureDocumentId, ownedChildRecordFilters } = require('./helpers/testDatabase');

test('fixture ownership normalizes API-returned ObjectId strings for exact raw-driver cleanup', () => {
    const id = new mongoose.Types.ObjectId('6b17d7874fb29e662c27d100');
    const normalized = normalizeFixtureDocumentId('User', String(id), getModels());
    assert.ok(normalized instanceof mongoose.Types.ObjectId);
    assert.equal(String(normalized), String(id));
    assert.equal(normalizeFixtureDocumentId('User', id), id);
    assert.throws(() => normalizeFixtureDocumentId('User', 'not-an-object-id'), /ObjectId/);
});

test('direct seeder fixture writes capture ownership baseline before the first write', () => {
    const source = fs.readFileSync(path.join(__dirname, 'database.integration.test.js'), 'utf8');
    const baselinePosition = source.indexOf('await fixtures.captureOwnershipBaseline();');
    const seedPosition = source.indexOf('seedResult = await seedDatabase();');

    assert.notEqual(baselinePosition, -1);
    assert.notEqual(seedPosition, -1);
    assert.ok(baselinePosition < seedPosition, 'fixture baseline must precede the seeder transaction');
});

test('identity claim fixture cleanup is bounded to exact tracked owner identifiers', () => {
    const studentId = 'student-fixture-id';
    const userId = 'user-fixture-id';
    const applicationId = 'application-fixture-id';

    assert.deepEqual(identityClaimOwnershipFilter(), null);
    assert.deepEqual(identityClaimOwnershipFilter({
        studentIds: [studentId], userIds: [userId], applicationIds: [applicationId]
    }), {
        $or: [
            { ownerType: 'student', ownerId: { $in: [studentId] } },
            { ownerType: 'user', ownerId: { $in: [userId] } },
            { linkedUserId: { $in: [userId] } },
            { ownerType: 'hostel_application', ownerId: { $in: [applicationId] } }
        ]
    });
});

test('operational fixture cleanup filters are restricted to tracked Student, User, and Room identifiers', () => {
    const studentId = 'student-fixture-id';
    const userId = 'user-fixture-id';
    const roomNumber = 'room-fixture-number';

    assert.deepEqual(ownedChildRecordFilters(), {});
    assert.deepEqual(ownedChildRecordFilters({ studentIds: [studentId], userIds: [userId], roomNumbers: [roomNumber] }), {
        User: { studentId: { $in: [studentId] } },
        AuthSession: { userId: { $in: [userId] } },
        Payment: { studentId: { $in: [studentId] } },
        FeeLiability: { studentId: { $in: [studentId] } },
        CheckInRecord: { $or: [{ studentId: { $in: [studentId] } }, { roomNumber: { $in: [roomNumber] } }] },
        MaintenanceTicket: { $or: [{ studentId: { $in: [studentId] } }, { room: { $in: [roomNumber] } }] },
        RegistrationCode: { $or: [{ studentId: { $in: [studentId] } }, { createdBy: { $in: [userId] } }] },
        HostelApplication: { studentId: { $in: [studentId] } },
        VisitorVisit: { studentId: { $in: [studentId] } },
        Complaint: { studentId: { $in: [studentId] } }
    });
});

test('Complaint API-created fixtures are tracked by exact response IDs and their Activity resource IDs', () => {
    const source = fs.readFileSync(path.join(__dirname, 'helpers', 'testServer.js'), 'utf8');
    const fixtureSource = fs.readFileSync(path.join(__dirname, 'helpers', 'testDatabase.js'), 'utf8');
    assert.ok(source.includes("pathname === '/api/complaints') track('Complaint', responseData?._id);"));
    assert.ok(source.includes('const complaintMutation = pathname.match('));
    assert.ok(fixtureSource.includes("['Complaint', 3]"));
    assert.ok(fixtureSource.includes("['FeeLiability', 3], ['FeeStructure', 3]"));
    assert.ok(fixtureSource.includes("['Allotment', 4], ['Bed', 5]"));
});

test('fee settlement API-created Payment fixtures are tracked by exact transaction ID before cleanup', () => {
    const source = fs.readFileSync(path.join(__dirname, 'helpers', 'testServer.js'), 'utf8');
    const fixtureSource = fs.readFileSync(path.join(__dirname, 'helpers', 'testDatabase.js'), 'utf8');
    assert.ok(source.includes("responseData?.recordType === 'fee_settlement'"));
    assert.ok(source.includes("transactionId: responseData.transactionId, recordType: 'fee_settlement'"));
    assert.ok(source.includes("fixtures.track('Payment', settlement._id)"));
    assert.ok(fixtureSource.includes("['FeeLiability', 3], ['FeeStructure', 3]"));
    assert.ok(fixtureSource.includes("['CheckInRecord', 1], ['Payment', 1]"));
});
