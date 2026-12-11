'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('./helpers/testDatabase');
const { withTestServer } = require('./helpers/testServer');

const timeout = 240_000;
const summary = (response) => JSON.stringify({ status: response.status, body: response.body });

test('reporting HTTP endpoints reconcile canonical finance and operational records safely', { timeout: 900_000 }, async (t) => {
    await withTestServer(async ({ fixtures, models, request }) => {
        const { hashPassword, signToken: signJwtToken } = require('../../utils/auth');
        const signToken = async (claims, ...options) => {
            if (options.length) return signJwtToken(claims, ...options);
            const user = await models.User.findById(claims.id).select('_id role').lean();
            if (!user) throw new Error('Cannot issue an integration session for a missing fixture User.');
            return fixtures.issueToken(user, claims.role || user.role);
        };
        const unique = (prefix) => database.uniqueTestIdentifier(`report-${prefix}`);
        const passwordHash = await hashPassword('Reporting-integration-password-2026');
        const actors = {};
        const makeActor = async (role, student) => {
            const user = await fixtures.create('User', {
                name: `Report ${role} actor`, email: student?.email || `${unique(`user-${role}`)}@integration.invalid`,
                passwordHash, role, isActive: true, ...(student ? { studentId: student._id } : {})
            });
            actors[role] = { user, token: signToken({ id: String(user._id), role }) };
            return actors[role];
        };
        const makeStudent = (label, roomNumber = null) => fixtures.create('Student', {
            name: `Report Student ${label}`, registrationNumber: unique(`reg-${label}`),
            email: `${unique(`email-${label}`)}@integration.invalid`, phone: '03000000000',
            department: 'Integration Testing', roomNumber
        });
        const year = 2100 + Math.floor(Math.random() * 7000);
        const session = async (termYear) => fixtures.create('AcademicSession', {
            name: `Spring ${termYear}`, semester: 'Spring', year: termYear,
            startDate: new Date(`${termYear}-01-01T00:00:00.000Z`),
            endDate: new Date(`${termYear}-06-30T00:00:00.000Z`), status: 'Draft', submissionFence: 0,
            createdBy: actors.admin.user._id, updatedBy: actors.admin.user._id
        });
        const due = (day) => new Date(`${day}T00:00:00.000Z`);
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
        const dayStart = new Date(`${today}T00:00:00+05:00`);
        const previousDay = new Date(dayStart.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const futureDay = new Date(dayStart.getTime() + 48 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const nextDayStart = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

        const students = {
            verified: await makeStudent('verified', 'R-report-1'),
            unresolved: await makeStudent('unresolved', 'R-report-2'),
            unassigned: await makeStudent('unassigned')
        };
        await makeActor('admin');
        await makeActor('university_management');
        await makeActor('warden');
        await makeActor('office_staff');
        await makeActor('staff');
        await makeActor('security_staff');
        await makeActor('student', students.verified);
        const sessionA = await session(year);
        const sessionB = await session(year + 1);
        const emptySession = await session(year + 2);
        const hostel = await models.Hostel.findOne({ code: 'H01' }).lean();
        assert.ok(hostel, 'the shared test-server H01 fixture is present');
        const roomA = await fixtures.create('Room', {
            number: unique('room-a'), hostelId: hostel._id, type: 'Triple', floor: 1,
            capacity: 3, occupied: 1, unavailable: 1, status: 'Available', occupants: [students.verified.name]
        });
        const roomB = await fixtures.create('Room', {
            number: unique('room-b'), hostelId: hostel._id, type: 'Single', floor: 1,
            capacity: 1, occupied: 1, unavailable: 0, status: 'Full', occupants: []
        });
        const verifiedBed = await models.Bed.findOne({ roomId: roomA._id, label: 'B' }).lean();
        const verifiedAllotment = await models.Allotment.findOne({ studentId: students.verified._id, status: 'active' }).lean();
        assert.ok(verifiedBed && verifiedAllotment, 'Room fixture helper creates named Beds and the verified occupant allotment.');
        const unresolvedStudent = await models.Student.findById(students.unresolved._id);
        unresolvedStudent.roomNumber = roomB.number;
        await unresolvedStudent.save();
        await fixtures.create('Allotment', {
            studentId: students.unresolved._id, roomId: roomB._id, status: 'active',
            assignmentResolution: 'legacy-unresolved', academicSession: `Spring ${year}`
        });

        const structureA = await fixtures.create('FeeStructure', {
            academicSessionId: sessionA._id, name: 'Reporting fee A', category: 'Other', description: 'Synthetic report fixture',
            amountPaisa: 10000, currency: 'PKR', dueDate: due(previousDay), isActive: true, revision: 0, assessmentFence: 0,
            createdBy: actors.admin.user._id, updatedBy: actors.admin.user._id
        });
        const structureB = await fixtures.create('FeeStructure', {
            academicSessionId: sessionB._id, name: 'Reporting fee B', category: 'Other', description: 'Synthetic report fixture',
            amountPaisa: 20000, currency: 'PKR', dueDate: due(futureDay), isActive: true, revision: 0, assessmentFence: 0,
            createdBy: actors.admin.user._id, updatedBy: actors.admin.user._id
        });
        const liabilityA = await fixtures.create('FeeLiability', {
            studentId: students.verified._id, academicSessionId: sessionA._id, feeStructureId: structureA._id,
            assessedAmountPaisa: 10000, settledAmountPaisa: 2000, category: 'Other', description: 'Synthetic report liability A',
            currency: 'PKR', dueDate: due(previousDay), assessedBy: actors.admin.user._id, assessedAt: dayStart
        });
        const liabilityB = await fixtures.create('FeeLiability', {
            studentId: students.unassigned._id, academicSessionId: sessionA._id, feeStructureId: structureA._id,
            assessedAmountPaisa: 20000, settledAmountPaisa: 20000, category: 'Other', description: 'Synthetic report liability B',
            currency: 'PKR', dueDate: due(futureDay), assessedBy: actors.admin.user._id, assessedAt: dayStart
        });
        const raceLiability = await fixtures.create('FeeLiability', {
            studentId: students.unresolved._id, academicSessionId: sessionA._id, feeStructureId: structureA._id,
            assessedAmountPaisa: 1000, settledAmountPaisa: 0, category: 'Other', description: 'Synthetic concurrent report liability',
            currency: 'PKR', dueDate: due(futureDay), assessedBy: actors.admin.user._id, assessedAt: dayStart
        });
        const received = async ({ student, liability, sessionRef, amount, status = 'Paid', receivedAt, reversedAt }) => fixtures.create('Payment', {
            transactionId: unique('TX'), recordType: 'fee_settlement', student: student.name, studentId: student._id,
            reg: student.registrationNumber, description: 'Synthetic report settlement', amountPaisa: amount, currency: 'PKR',
            feeLiabilityId: liability._id, academicSessionId: sessionRef._id, feeStructureId: liability.feeStructureId,
            method: 'Cash', idempotencyKey: unique('idempotency'), date: new Date(receivedAt).toISOString().slice(0, 10),
            receivedAt, receivedBy: actors.admin.user._id, status,
            ...(status === 'Reversed' ? { reversal: { reversedAt, reversedBy: actors.admin.user._id, reason: 'Synthetic reporting test reversal' } } : {})
        });
        await received({ student: students.verified, liability: liabilityA, sessionRef: sessionA, amount: 2000, receivedAt: new Date(dayStart.getTime() + 10 * 60 * 60 * 1000) });
        await received({ student: students.verified, liability: liabilityA, sessionRef: sessionA, amount: 1000, status: 'Reversed', receivedAt: new Date(dayStart.getTime() - 14 * 60 * 60 * 1000), reversedAt: new Date(dayStart.getTime() + 12 * 60 * 60 * 1000) });
        await received({ student: students.unassigned, liability: liabilityB, sessionRef: sessionA, amount: 20000, receivedAt: nextDayStart });
        await fixtures.create('Payment', {
            transactionId: unique('legacy-TX'), recordType: 'legacy', student: students.unassigned.name,
            studentId: students.unassigned._id, reg: students.unassigned.registrationNumber,
            description: 'Synthetic legacy payment', amount: 999, date: today, status: 'Paid'
        });

        const applicationRegistration = unique('app-reg').slice(0, 50);
        const application = await fixtures.create('HostelApplication', {
            accessSecretHash: `sha256:${'a'.repeat(64)}`, applicantName: 'Synthetic Applicant',
            registrationNumber: applicationRegistration, registrationNumberKey: applicationRegistration.normalize('NFKC').trim().toLowerCase(),
            email: `${unique('app-email')}@integration.invalid`, phone: '03000000000', department: 'Integration Testing',
            academicSession: sessionA.name, academicSessionKey: sessionA.name.normalize('NFKC').trim().toLowerCase(), academicSessionId: sessionA._id,
            preferredHostelId: hostel._id, status: 'Pending', submittedAt: new Date(dayStart.getTime() + 9 * 60 * 60 * 1000),
            identityVerificationState: 'unverified'
        });
        await fixtures.create('RenewalRequest', {
            studentId: students.verified._id, allotmentId: verifiedAllotment._id, requestedSession: `Fall ${year}`,
            academicSessionId: sessionA._id, proposedAccommodationEndDate: due(futureDay), status: 'Pending'
        });
        await fixtures.create('TransferRequest', {
            studentId: students.verified._id, sourceAllotmentId: verifiedAllotment._id, destinationBedId: verifiedBed._id, status: 'Pending'
        });
        await fixtures.create('MaintenanceTicket', {
            ticketId: unique('maintenance'), room: roomA.number, studentId: students.verified._id,
            issue: 'Synthetic operational report fixture', priority: 'Low', date: today, status: 'Open'
        });
        const complaintSecret = 'REPORT_TEST_CONFIDENTIAL_COMPLAINT_CONTENT';
        await fixtures.create('Complaint', {
            studentId: students.verified._id, subject: 'Synthetic confidential complaint', description: complaintSecret,
            category: 'Other', status: 'Submitted', createdBy: actors.student.user._id, updatedBy: actors.student.user._id,
            statusHistory: [{ fromStatus: null, toStatus: 'Submitted', actorId: actors.student.user._id, actorRole: 'student', at: dayStart }],
            internalNotes: [{ authorId: actors.admin.user._id, authorRole: 'admin', content: complaintSecret, createdAt: dayStart }]
        });

        const call = (path, actor = actors.admin, options = {}) => request(path, { ...options, token: actor?.token });
        const expectStatus = (response, code, label) => assert.equal(response.status, code, `${label}: ${summary(response)}`);

        await t.test('financial snapshot reconciles assessments, managed payments, reversals, overdue balance and period activity', async () => {
            const path = `/api/reports/financial?academicSessionId=${sessionA._id}&from=${today}&to=${today}`;
            const report = await call(path);
            expectStatus(report, 200, 'Admin reads the filtered financial report');
            const data = report.body.data;
            assert.equal(data.current.assessedAmountPaisa, 31000);
            assert.equal(data.current.grossCollectedPaisa, 23000);
            assert.equal(data.current.reversedAmountPaisa, 1000);
            assert.equal(data.current.netCollectedPaisa, 22000);
            assert.equal(data.current.outstandingAmountPaisa, 9000);
            assert.equal(data.current.overdueAmountPaisa, 8000);
            assert.equal(data.current.collectionRatePercent, 70.97);
            assert.equal(data.period.grossCollectedPaisa, 2000);
            assert.equal(data.period.reversedAmountPaisa, 1000);
            assert.equal(data.period.netActivityPaisa, 1000);
            assert.equal(data.period.settlementCount, 1);
            assert.equal(data.period.reversalCount, 1);
            assert.equal(data.legacyPayments.count, 1);
            assert.equal(data.legacyPayments.amountTotal, 999);
            assert.equal(data.legacyPayments.currency, 'unspecified legacy unit');
            assert.equal(data.byCategory.find((item) => item.category === 'Other').liabilityCount, 3);
            assert.ok(data.definitions.currentBalances.includes('not restricted by the date range'));
            expectStatus(await call(`/api/reports/financial?academicSessionId=${emptySession._id}`), 200, 'Empty session has a safe financial report');
            const empty = (await call(`/api/reports/financial?academicSessionId=${emptySession._id}`)).body.data;
            assert.equal(empty.current.assessedAmountPaisa, 0);
            assert.equal(empty.current.collectionRatePercent, 0);
            expectStatus(await call(`/api/reports/financial?hostelId=${hostel._id}`), 400, 'Unsupported historical financial Hostel filter is rejected');
            expectStatus(await call(`/api/reports/financial?academicSessionId=${sessionB._id}`), 200, 'Canonical session filter is accepted');
            const sessionFiltered = (await call(`/api/reports/financial?academicSessionId=${sessionB._id}`)).body.data;
            assert.equal(sessionFiltered.current.assessedAmountPaisa, 0, 'Fee liabilities associated to session A are not inferred into session B.');
            assert.ok(sessionFiltered.unassociated.liabilitiesWithoutCanonicalSession >= 0);
            assert.equal(application.academicSessionId.toString(), sessionA._id.toString());
        });

        await t.test('operational report counts current inventory and workflows without inferring unavailable history', async () => {
            const path = `/api/reports/operational?academicSessionId=${sessionA._id}&hostelId=${hostel._id}&from=${today}&to=${today}`;
            const result = await call(path);
            expectStatus(result, 200, 'Admin reads the operational report');
            const data = result.body.data;
            assert.equal(data.inventory.rooms, 2);
            assert.equal(data.inventory.capacity, 4);
            assert.equal(data.inventory.occupiedAssignments, 2);
            assert.equal(data.inventory.verifiedAssignments, 1);
            assert.equal(data.inventory.unresolvedAssignments, 1);
            assert.equal(data.inventory.maintenanceBeds, 1);
            assert.equal(data.inventory.freeRoomCapacity, 1);
            assert.equal(data.inventory.totalNamedBeds, 4);
            assert.equal(data.inventory.occupiedVerifiedBeds, 1);
            assert.equal(data.inventory.availableNamedBeds, 2);
            assert.equal(data.inventory.bedsWithheldForUnresolvedOccupancy, 1);
            assert.equal(data.inventory.allocatableNamedBeds, 1);
            assert.equal(data.students.nonArchivedInstitutionalTotal, 3);
            assert.equal(data.students.assignedToActiveAllotment, 2);
            assert.equal(data.students.withoutActiveAllotment, 1);
            assert.deepEqual(data.workflows.applications.byStatus, { Pending: 1 });
            assert.equal(data.workflows.applications.hostelFilterMeaning, 'preferred-hostel request only');
            assert.deepEqual(data.workflows.renewals.byStatus, { Pending: 1 });
            assert.equal(data.workflows.transfers.sessionFilterApplied, false);
            assert.deepEqual(data.workflows.transfers.byStatus, { Pending: 1 });
            assert.deepEqual(data.workflows.maintenance.byStatus, { Open: 1 });
            assert.ok(data.limitations.some((item) => item.includes('Historical released')));
            assert.ok(data.limitations.some((item) => item.includes('Transfer requests and maintenance tickets')));
            assert.equal(data.hostels.length, 1);
            assert.equal(data.hostels[0].hostel.code, hostel.code);
            const hostile = await fixtures.create('Hostel', { code: '=1+1-EXPORT', name: 'Formula Injection Fixture', status: 'Active' });
            assert.ok(hostile._id);
        });

        await t.test('detailed and aggregate permissions, pagination, privacy and CSV safeguards', async () => {
            const adminDetails = await call(`/api/reports/financial/details?academicSessionId=${sessionA._id}&limit=1`);
            expectStatus(adminDetails, 200, 'Admin reads paginated liability details');
            assert.equal(adminDetails.body.limit, 1);
            assert.equal(adminDetails.body.total, 3);
            assert.equal(adminDetails.body.data.length, 1);
            assert.equal('bankReferenceNormalized' in adminDetails.body.data[0], false);
            assert.equal('passwordHash' in adminDetails.body.data[0], false);
            assert.equal('phone' in adminDetails.body.data[0].student, false);
            const adminOperations = await call(`/api/reports/operational/details?hostelId=${hostel._id}&limit=1`);
            expectStatus(adminOperations, 200, 'Admin reads bounded room detail');
            assert.equal(adminOperations.body.data.length, 1);
            const universityFinancial = await call('/api/reports/financial', actors.university_management);
            expectStatus(universityFinancial, 200, 'University Management reads aggregate financial report');
            assert.equal('details' in universityFinancial.body.data, false);
            assert.equal('byCategory' in universityFinancial.body.data, false);
            expectStatus(await call('/api/reports/financial/details', actors.university_management), 403, 'University Management cannot read detailed liability rows');
            expectStatus(await call('/api/reports/operational/details', actors.university_management), 403, 'University Management cannot read room detail');
            for (const role of ['warden', 'office_staff', 'staff', 'security_staff', 'student']) {
                expectStatus(await call('/api/reports/financial', actors[role]), 403, `${role} cannot read financial reports`);
                expectStatus(await call('/api/reports/operational', actors[role]), 403, `${role} cannot read operational reports`);
            }
            const csv = await call('/api/reports/export?type=operational');
            expectStatus(csv, 200, 'Admin exports operational aggregates');
            assert.match(csv.headers.get('content-type'), /text\/csv/);
            assert.match(csv.body, /'=1\+1-EXPORT Formula Injection Fixture/);
            assert.ok(csv.body.split('\r\n').length <= 5001);
            assert.doesNotMatch(csv.body, /REPORT_TEST_CONFIDENTIAL_COMPLAINT_CONTENT|bankReferenceNormalized|passwordHash|Internal Notes/i);
            const aggregateCsv = await call('/api/reports/export?type=financial', actors.university_management);
            expectStatus(aggregateCsv, 200, 'University Management exports aggregate financial metrics');
            assert.doesNotMatch(aggregateCsv.body, /Synthetic Applicant|Report Student|bankReference|REPORT_TEST_CONFIDENTIAL/i);
        });

        await t.test('concurrent settlement and report responses preserve financial reconciliation invariants', { timeout }, async () => {
            for (let index = 0; index < 5; index += 1) {
                const [report, settlement] = await Promise.all([
                    call(`/api/reports/financial?academicSessionId=${sessionA._id}`),
                    call(`/api/fees/liabilities/${raceLiability._id}/settlements`, actors.office_staff, {
                        method: 'POST', headers: { 'Idempotency-Key': unique(`race-${index}`) },
                        body: { amount: '1.00', method: 'Cash' }
                    })
                ]);
                expectStatus(report, 200, 'Financial report remains available during a settlement');
                expectStatus(settlement, 201, 'Concurrent fixture settlement succeeds');
                const current = report.body.data.current;
                assert.equal(current.netCollectedPaisa, current.grossCollectedPaisa - current.reversedAmountPaisa);
                assert.equal(current.netCollectedPaisa + current.outstandingAmountPaisa, current.assessedAmountPaisa,
                    `Report values must describe one consistent financial snapshot: ${summary(report)}`);
            }
        });
    });
});
