'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
require('../../models/Activity');
require('../../models/Room');
require('../../models/Student');
require('../../models/User');
const { diagnosticFor, withOperationDiagnostics } = require('./helpers/operationDiagnostics');

test('operation diagnostics capture a Mongoose cast failure without executing a database query', async () => {
    const previous = process.env.HMS_ROOM_RELEASE_DIAGNOSTICS;
    const originalExec = mongoose.Query.prototype.exec;
    const originalCast = mongoose.Query.prototype.cast;
    const Room = mongoose.model('Room');
    const originalFindOneAndUpdate = Room.findOneAndUpdate;
    process.env.HMS_ROOM_RELEASE_DIAGNOSTICS = '1';

    try {
        await assert.rejects(
            withOperationDiagnostics('offline cast verification', () => {
                const query = Room.findOneAndUpdate({ _id: 'not-a-mongodb-object-id' }, { $set: { status: 'Full' } });
                return query.cast();
            }),
            (error) => {
                assert.equal(error.name, 'CastError');
                assert.ok(Array.isArray(error.operationDiagnostics));
                assert.equal(error.operationDiagnostics[0].operation, 'Room.findOneAndUpdate');
                assert.equal(error.operationDiagnostics[0].errorName, 'CastError');
                assert.equal(typeof error.operationDiagnostics[0].sourceLocation, 'string');
                return true;
            }
        );
    } finally {
        if (previous === undefined) delete process.env.HMS_ROOM_RELEASE_DIAGNOSTICS;
        else process.env.HMS_ROOM_RELEASE_DIAGNOSTICS = previous;
    }

    assert.equal(mongoose.Query.prototype.exec, originalExec);
    assert.equal(mongoose.Query.prototype.cast, originalCast);
    assert.equal(Room.findOneAndUpdate, originalFindOneAndUpdate);
    assert.equal(mongoose.connection.readyState, 0, 'Offline diagnostics must not open a MongoDB connection.');
});

test('diagnostic messages redact database URIs, bearer tokens, and duplicate-key values', () => {
    const diagnostic = diagnosticFor('User.updateMany', Object.assign(new Error(
        'mongodb://user:password@localhost/db failed Bearer eyJsecret dup key: { email: "private@example.invalid" }'
    ), { code: 11000, codeName: 'DuplicateKey' }), 'Error: source\n    at run (backend/controllers/studentController.js:268:12)');

    assert.equal(diagnostic.message, 'MongoDB reported a duplicate-key conflict.');
    assert.equal(diagnostic.code, '11000');
    assert.equal(diagnostic.codeName, 'DuplicateKey');
    assert.equal(diagnostic.sourceLocation, 'backend/controllers/studentController.js:268:12');
    assert.equal(JSON.stringify(diagnostic).includes('private@example.invalid'), false);
    assert.equal(JSON.stringify(diagnostic).includes('password@'), false);
    assert.equal(JSON.stringify(diagnostic).includes('eyJsecret'), false);
});

test('non-duplicate diagnostic text removes common secret and personal-value forms', () => {
    const diagnostic = diagnosticFor('Room.releaseStudentFromCurrentRoom', new Error(
        'Rejected "Private Student Name" at private@example.invalid; token=opaque-secret-value Bearer abc.secret.signature from mongodb://localhost:27018/private'
    ));
    const serialized = JSON.stringify(diagnostic);

    assert.equal(serialized.includes('Private Student Name'), false);
    assert.equal(serialized.includes('private@example.invalid'), false);
    assert.equal(serialized.includes('opaque-secret-value'), false);
    assert.equal(serialized.includes('abc.secret.signature'), false);
    assert.equal(serialized.includes('mongodb://localhost'), false);
    assert.equal(diagnostic.message.includes('[quoted value redacted]'), true);
});
