'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const PASSWORD = 'Integration-only-session-password-2026';
const INACTIVITY_MS = 30 * 60 * 1000;

test('real MongoDB session-backed authentication lifecycle and guards', { timeout: 240_000 }, async (t) => {
    await withTestServer(async ({ db, models, fixtures, request }) => {
        const { hashPassword, signToken, verifyToken } = require('../../utils/auth');
        const { hashSessionIdentifier, touchActiveSession } = require('../../utils/authSessions');
        const { verifyRequiredIndexes } = database;

        const metadataBefore = await db.collection('identitymigrationmetadata').findOne({ _id: 'canonical-identity-v1' });
        const countersBefore = await models.IdentifierCounter.find({ _id: { $in: ['payment', 'maintenance'] } }).sort({ _id: 1 }).lean();
        const activitiesBefore = await models.Activity.find({}).sort({ _id: 1 }).lean();
        const indexes = await verifyRequiredIndexes(db);
        assert.equal(indexes.ready, true);
        assert.equal(indexes.available.length, 35);
        const sessionIndexes = await db.collection('authsessions').listIndexes().toArray();
        const hashIndex = sessionIndexes.find((index) => JSON.stringify(index.key) === JSON.stringify({ sessionIdHash: 1 }));
        const activityIndex = sessionIndexes.find((index) => JSON.stringify(index.key) === JSON.stringify({ userId: 1, revokedAt: 1, lastActivityAt: -1 }));
        assert.equal(hashIndex?.unique, true, 'the physical session hash index must be unique');
        assert.equal(activityIndex?.unique, undefined, 'the session activity lookup index must be non-unique');

        const passwordHash = await hashPassword(PASSWORD);
        let sequence = 0;
        const email = (label) => `${database.uniqueTestIdentifier(`${label}-${++sequence}`)}@integration.invalid`;
        const createUser = async (role = 'staff', options = {}) => fixtures.create('User', {
            name: `Session Integration ${role}`,
            email: options.student ? options.student.email : email(role),
            passwordHash,
            role,
            isActive: true,
            ...(options.student ? { studentId: options.student._id } : {})
        });
        const login = async (user) => {
            const response = await request('/api/auth/login', {
                method: 'POST',
                body: { email: user.email, password: PASSWORD }
            });
            assert.equal(response.status, 200, `login for ${user.role}`);
            const decoded = verifyToken(response.body.token);
            assert.ok(decoded?.sid, 'successful login must issue a session-backed JWT');
            const record = await models.AuthSession.findOne({
                userId: user._id,
                sessionIdHash: hashSessionIdentifier(decoded.sid)
            }).select('+sessionIdHash').lean();
            assert.ok(record, 'successful login must persist the matching hashed session identifier');
            assert.notEqual(record.sessionIdHash, decoded.sid);
            assert.equal(record.absoluteExpiresAt.getTime(), decoded.exp * 1000);
            return { token: response.body.token, sid: decoded.sid, record };
        };
        // Keep the auth limiter's ten-attempt window meaningful for the entire
        // suite while sharing one protected Admin capability across its tests.
        const admin = await createUser('admin');
        const adminSession = await login(admin);

        await t.test('login creates a hashed session and authenticated requests monotonically update activity', async () => {
            const user = await createUser();
            const session = await login(user);
            assert.equal(session.record.revokedAt, null);
            assert.ok(session.record.createdAt instanceof Date);
            assert.ok(session.record.lastActivityAt instanceof Date);
            const first = await request('/api/auth/me', { token: session.token });
            assert.equal(first.status, 200);
            const afterRequest = await models.AuthSession.findById(session.record._id).lean();
            assert.ok(afterRequest.lastActivityAt >= session.record.lastActivityAt);

            const base = new Date(Date.now() + 2_000);
            const later = new Date(base.getTime() + 1_000);
            const earlier = new Date(base.getTime() + 100);
            const results = await Promise.all([
                touchActiveSession({ userId: user._id, identifier: session.sid, now: later }),
                touchActiveSession({ userId: user._id, identifier: session.sid, now: earlier })
            ]);
            assert.deepEqual(results, [true, true]);
            const concurrent = await models.AuthSession.findById(session.record._id).lean();
            assert.ok(concurrent.lastActivityAt >= later, 'concurrent older activity must not move the timestamp backward');
        });

        await t.test('30-minute inactivity and seven-day absolute expiry reject requests without refreshing expired sessions', async () => {
            const idleUser = await createUser();
            const idleSession = await login(idleUser);
            await models.AuthSession.updateOne({ _id: idleSession.record._id }, {
                $set: { lastActivityAt: new Date(Date.now() - INACTIVITY_MS + 15_000) }
            });
            assert.equal((await request('/api/auth/me', { token: idleSession.token })).status, 200, 'activity before the idle boundary remains valid');
            const expiredAt = new Date(Date.now() - INACTIVITY_MS);
            await models.AuthSession.updateOne({ _id: idleSession.record._id }, { $set: { lastActivityAt: expiredAt } });
            assert.equal((await request('/api/auth/me', { token: idleSession.token })).status, 401, 'the 30-minute boundary is expired');
            assert.equal((await models.AuthSession.findById(idleSession.record._id).lean()).lastActivityAt.getTime(), expiredAt.getTime());

            const absoluteSession = idleSession;
            const absoluteExpiredAt = new Date(Date.now() - 1);
            await models.AuthSession.collection.updateOne({ _id: absoluteSession.record._id }, { $set: { absoluteExpiresAt: absoluteExpiredAt } });
            assert.equal((await request('/api/auth/me', { token: absoluteSession.token })).status, 401, 'an expired server-side absolute lifetime is rejected');
            const unchanged = await models.AuthSession.findById(absoluteSession.record._id).lean();
            assert.equal(unchanged.absoluteExpiresAt.getTime(), absoluteExpiredAt.getTime());

            const legacy = signToken({ id: String(idleUser._id), role: idleUser.role });
            assert.equal((await request('/api/auth/me', { token: legacy })).status, 401, 'legacy JWT without sid is rejected');
        });

        await t.test('logout revokes only the current session and repeated logout is safe', async () => {
            const user = await createUser();
            const first = await login(user);
            const second = await login(user);
            const originalCreate = models.Activity.create;
            let logoutFailureInjected = false;
            models.Activity.create = function (...args) {
                const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                if (entries.some((entry) => entry?.action === 'auth.logout')) {
                    logoutFailureInjected = true;
                    return Promise.reject(new Error('controlled integration logout audit failure'));
                }
                return originalCreate.apply(this, args);
            };
            let failedLogout;
            try {
                failedLogout = await request('/api/auth/logout', { method: 'POST', token: first.token });
            } finally {
                models.Activity.create = originalCreate;
            }
            assert.equal(logoutFailureInjected, true);
            assert.equal(failedLogout.status, 503);
            assert.equal((await models.AuthSession.findById(first.record._id).lean()).revokedAt, null, 'failed logout audit must roll back revocation');

            const logout = await request('/api/auth/logout', { method: 'POST', token: first.token });
            assert.equal(logout.status, 200);
            const repeated = await request('/api/auth/logout', { method: 'POST', token: first.token });
            assert.equal(repeated.status, 200);
            const states = await models.AuthSession.find({ userId: user._id }).sort({ createdAt: 1 }).lean();
            assert.equal(states.length, 2);
            assert.equal(states.filter((entry) => entry.revocationReason === 'logout').length, 1);
            assert.equal((await request('/api/auth/me', { token: first.token })).status, 401);
            assert.equal((await request('/api/auth/me', { token: second.token })).status, 200);
        });

        await t.test('concurrent authenticated requests and logout leave the session revoked afterward', async () => {
            const user = await createUser();
            const session = await login(user);
            const race = await Promise.all([
                request('/api/auth/me', { token: session.token }),
                request('/api/auth/me', { token: session.token }),
                request('/api/auth/me', { token: session.token }),
                request('/api/auth/logout', { method: 'POST', token: session.token })
            ]);
            assert.equal(race[3].status, 200);
            for (const response of race.slice(0, 3)) assert.ok([200, 401].includes(response.status));
            assert.equal((await request('/api/auth/me', { token: session.token })).status, 401);
            const persisted = await models.AuthSession.findById(session.record._id).lean();
            assert.equal(persisted.revocationReason, 'logout');
        });

        await t.test('account disabling transactionally revokes every session for that account', async () => {
            const target = await createUser('warden');
            const targetSessions = [await login(target), await login(target)];
            const originalCreate = models.Activity.create;
            let disableFailureInjected = false;
            models.Activity.create = function (...args) {
                const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                if (entries.some((entry) => entry?.action === 'institutional_account.disable')) {
                    disableFailureInjected = true;
                    return Promise.reject(new Error('controlled integration disable audit failure'));
                }
                return originalCreate.apply(this, args);
            };
            let failedDisable;
            try {
                failedDisable = await request(`/api/accounts/staff/${target._id}/disable`, {
                    method: 'PATCH', token: adminSession.token
                });
            } finally {
                models.Activity.create = originalCreate;
            }
            assert.equal(disableFailureInjected, true);
            assert.equal(failedDisable.status, 500);
            assert.equal((await models.User.findById(target._id).lean()).isActive, true, 'failed disable audit must roll back account status');
            assert.ok((await models.AuthSession.find({ userId: target._id }).lean()).every((entry) => entry.revokedAt === null), 'failed disable audit must roll back session revocation');

            const response = await request(`/api/accounts/staff/${target._id}/disable`, {
                method: 'PATCH', token: adminSession.token
            });
            assert.equal(response.status, 200);
            const persistedUser = await models.User.findById(target._id).lean();
            assert.equal(persistedUser.isActive, false);
            const revoked = await models.AuthSession.find({ userId: target._id }).lean();
            assert.equal(revoked.length, 2);
            assert.ok(revoked.every((entry) => entry.revocationReason === 'account_disabled' && entry.revokedAt instanceof Date));
            for (const session of targetSessions) assert.equal((await request('/api/auth/me', { token: session.token })).status, 401);
        });

        await t.test('Student archival disables the linked account and revokes its sessions', async () => {
            const student = await fixtures.create('Student', {
                name: 'Session Archive Student', registrationNumber: database.uniqueTestIdentifier('session-reg'),
                email: email('session-student'), phone: '03000000000', department: 'Integration Testing', roomNumber: null
            });
            const account = await createUser('student', { student });
            const studentSession = await login(account);
            const originalCreate = models.Activity.create;
            let archiveFailureInjected = false;
            models.Activity.create = function (...args) {
                const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                if (entries.some((entry) => entry?.action === 'student.archive')) {
                    archiveFailureInjected = true;
                    return Promise.reject(new Error('controlled integration archive audit failure'));
                }
                return originalCreate.apply(this, args);
            };
            let failedArchive;
            try {
                failedArchive = await request(`/api/students/${student._id}`, { method: 'DELETE', token: adminSession.token });
            } finally {
                models.Activity.create = originalCreate;
            }
            assert.equal(archiveFailureInjected, true);
            assert.equal(failedArchive.status, 500);
            assert.equal((await models.Student.findById(student._id).lean()).isArchived, false, 'failed archival audit must roll back Student archival');
            assert.equal((await models.User.findById(account._id).lean()).isActive, true, 'failed archival audit must roll back linked account disable');
            assert.equal((await models.AuthSession.findOne({ userId: account._id }).lean()).revokedAt, null, 'failed archival audit must roll back session revocation');

            const response = await request(`/api/students/${student._id}`, { method: 'DELETE', token: adminSession.token });
            assert.equal(response.status, 200);
            const archived = await models.Student.findById(student._id).lean();
            const disabled = await models.User.findById(account._id).lean();
            const revoked = await models.AuthSession.find({ userId: account._id }).lean();
            assert.equal(archived.isArchived, true);
            assert.ok(archived.archivedAt instanceof Date);
            assert.equal(disabled.isActive, false);
            assert.equal(disabled.studentId, undefined);
            assert.equal(revoked.length, 1);
            assert.equal(revoked[0].revocationReason, 'account_disabled');
            assert.equal((await request('/api/auth/me', { token: studentSession.token })).status, 401);
        });

        await t.test('mandatory login audit failure rolls back session and login fence', async () => {
            const user = await createUser();
            const originalCreate = models.Activity.create;
            let injected = false;
            models.Activity.create = function (...args) {
                const entries = Array.isArray(args[0]) ? args[0] : [args[0]];
                if (entries.some((entry) => entry?.action === 'auth.login.success')) {
                    injected = true;
                    return Promise.reject(new Error('controlled integration audit failure'));
                }
                return originalCreate.apply(this, args);
            };
            let response;
            try {
                response = await request('/api/auth/login', { method: 'POST', body: { email: user.email, password: PASSWORD } });
            } finally {
                models.Activity.create = originalCreate;
            }
            assert.equal(injected, true, 'the intended transactional login Activity failure must execute');
            assert.equal(models.Activity.create, originalCreate, 'the Activity wrapper must be restored');
            assert.equal(response.status, 503);
            assert.equal(await models.AuthSession.countDocuments({ userId: user._id }), 0);
            const persistedUser = await models.User.findById(user._id).lean();
            assert.equal(persistedUser.authSessionFence || 0, 0);
            assert.equal(await models.Activity.countDocuments({ action: 'auth.login.success', actorId: user._id }), 0);
        });

        await t.test('MongoDB enforces physical unique session identifier hashes', async () => {
            const user = await createUser();
            const now = new Date();
            const fixture = await fixtures.create('AuthSession', {
                userId: user._id,
                sessionIdHash: 'a'.repeat(64),
                createdAt: now,
                lastActivityAt: now,
                absoluteExpiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
                revokedAt: null
            });
            await assert.rejects(models.AuthSession.create({
                userId: user._id,
                sessionIdHash: 'a'.repeat(64),
                createdAt: now,
                lastActivityAt: now,
                absoluteExpiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
                revokedAt: null
            }), (error) => error.code === 11000);
            assert.equal(await models.AuthSession.countDocuments({ _id: fixture._id }), 1);
            assert.equal(await models.AuthSession.countDocuments({ userId: user._id }), 1);
        });

        assert.deepEqual(
            await db.collection('identitymigrationmetadata').findOne({ _id: 'canonical-identity-v1' }),
            metadataBefore,
            'session integration must not alter completed business migration metadata'
        );
        assert.deepEqual(
            await models.IdentifierCounter.find({ _id: { $in: ['payment', 'maintenance'] } }).sort({ _id: 1 }).lean(),
            countersBefore,
            'authentication fixtures must not alter payment or maintenance counters'
        );
        for (const activity of activitiesBefore) {
            assert.deepEqual(await models.Activity.findById(activity._id).lean(), activity, 'pre-existing migration Activity must remain unchanged');
        }
    });
});
