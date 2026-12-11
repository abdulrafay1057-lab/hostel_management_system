'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createReportingController } = require('../controllers/reportingController');
const { createReportingRouter } = require('../routes/reportingRoutes');

const response = () => ({
    statusCode: 200, headers: {}, body: undefined,
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; }
});

const makeModel = ({ aggregate = async () => [], countDocuments = async () => 0 } = {}) => ({ aggregate, countDocuments });

const reportingModels = (calls) => ({
    FeeLiability: makeModel({
        aggregate: async (pipeline) => {
            calls.push('FeeLiability.aggregate');
            return pipeline.some((stage) => stage.$group?._id === '$category')
                ? [{ _id: 'Other', liabilityCount: 1, assessedAmountPaisa: 1000, settledAmountPaisa: 250 }]
                : [{ liabilityCount: 1, assessedAmountPaisa: 1000, settledAmountPaisa: 250, outstandingAmountPaisa: 750, overdueAmountPaisa: 500 }];
        }, countDocuments: async () => 0
    }),
    Payment: makeModel({
        aggregate: async (pipeline) => {
            calls.push('Payment.aggregate');
            return pipeline.some((stage) => stage.$facet)
                ? [{ current: [{ grossCollectedPaisa: 250, reversedPaisa: 0 }], receipts: [{ amountPaisa: 250, count: 1 }], reversals: [] }]
                : [{ count: 0, amountTotal: 0 }];
        }, countDocuments: async () => 0
    })
});

test('financial API denies unsupported roles before reading report models', async () => {
    const calls = [];
    const controller = createReportingController(reportingModels(calls));
    const res = response();
    await controller.financial({ user: { role: 'office_staff' }, query: {} }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(calls.length, 0);
});

test('University Management receives aggregate financial output without detail or category rows', async () => {
    const calls = [];
    const controller = createReportingController(reportingModels(calls));
    const res = response();
    await controller.financial({ user: { role: 'university_management' }, query: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.currency, 'PKR');
    assert.equal(res.body.data.current.assessedAmountPaisa, 1000);
    assert.equal(res.body.data.current.netCollectedPaisa, 250);
    assert.equal('details' in res.body.data, false);
    assert.equal('byCategory' in res.body.data, false);
    assert.equal(calls.filter((call) => call === 'FeeLiability.aggregate').length, 2);
});

test('Admin financial details are bounded and generated with one shared report read', async () => {
    let liabilityCalls = 0;
    let detailProjection;
    const models = reportingModels([]);
    models.FeeLiability = makeModel({ aggregate: async (pipeline) => {
        liabilityCalls += 1;
        if (pipeline.at(-1)?.$project) {
            detailProjection = pipeline.at(-1).$project;
            return [{ _id: 'safe-id', assessedAmountPaisa: 1000, outstandingAmountPaisa: 1000 }];
        }
        return [{ liabilityCount: 1, assessedAmountPaisa: 1000, settledAmountPaisa: 0, outstandingAmountPaisa: 1000, overdueAmountPaisa: 0 }];
    }, countDocuments: async () => 1 });
    const controller = createReportingController(models);
    const res = response();
    await controller.financialDetails({ user: { role: 'admin' }, query: { limit: '10' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data[0]._id, 'safe-id');
    assert.equal(res.body.limit, 10);
    assert.equal(liabilityCalls, 3);
    assert.equal('bankReferenceNormalized' in detailProjection, false);
    assert.equal('internalNotes' in detailProjection, false);
    assert.equal('passwordHash' in detailProjection, false);
});

test('University Management cannot access detailed operational reports', async () => {
    const controller = createReportingController();
    const res = response();
    await controller.operationalDetails({ user: { role: 'university_management' }, query: {} }, res);
    assert.equal(res.statusCode, 403);
});

test('operational summary is aggregate-only for University Management and never reads complaint content', async () => {
    let complaintReads = 0;
    const empty = makeModel();
    const models = {
        Room: empty, Bed: empty, Allotment: empty, Student: empty, HostelApplication: empty,
        RenewalRequest: empty, TransferRequest: empty, MaintenanceTicket: empty,
        Hostel: { find: () => ({ select: () => ({ lean: async () => [] }) }) },
        Complaint: makeModel({ aggregate: async () => { complaintReads += 1; return []; }, countDocuments: async () => { complaintReads += 1; return 0; } })
    };
    const controller = createReportingController(models);
    const res = response();
    await controller.operational({ user: { role: 'university_management' }, query: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.inventory.capacity, 0);
    assert.equal(res.body.data.inventory.totalNamedBeds, 0);
    assert.equal(res.body.data.inventory.occupiedVerifiedBeds, 0);
    assert.equal('hostels' in res.body.data, false);
    assert.equal(complaintReads, 0);
});

test('report routes enforce role separation and place static detail routes before their summaries', () => {
    const roleRules = [];
    const router = createReportingRouter({
        controller: { financialDetails() {}, financial() {}, operationalDetails() {}, operational() {}, exportCsv() {} },
        authenticate: (_req, _res, next) => next(),
        roleGuard: (...roles) => { roleRules.push(roles); return (_req, _res, next) => next(); }
    });
    const routes = router.stack.filter((layer) => layer.route).map((layer) => ({ path: layer.route.path, method: Object.keys(layer.route.methods)[0] }));
    assert.deepEqual(routes.map(({ path }) => path), ['/financial/details', '/financial', '/operational/details', '/operational', '/export']);
    assert.deepEqual(roleRules, [['admin'], ['admin', 'university_management'], ['admin'], ['admin', 'university_management'], ['admin', 'university_management']]);
});

test('CSV export excludes unsupported hostel financial attribution and protects formula input', async () => {
    const models = reportingModels([]);
    const controller = createReportingController(models);
    const blocked = response();
    await controller.exportCsv({ user: { role: 'admin' }, query: { type: 'financial', hostelId: 'a'.repeat(24) } }, blocked);
    assert.equal(blocked.statusCode, 400);
    const safe = response();
    const emptyModels = reportingModels([]);
    emptyModels.FeeLiability.aggregate = async () => [];
    emptyModels.Payment.aggregate = async () => [];
    emptyModels.FeeLiability.countDocuments = async () => 0;
    emptyModels.Payment.countDocuments = async () => 0;
    const exportController = createReportingController(emptyModels);
    await exportController.exportCsv({ user: { role: 'admin' }, query: { type: 'financial' } }, safe);
    assert.equal(safe.statusCode, 200);
    assert.match(safe.headers['Content-Type'], /text\/csv/);
    assert.doesNotMatch(safe.body, /bankReference|complaint|internalNotes/i);
});
