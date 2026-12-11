'use strict';

const mongoose = require('mongoose');
const AcademicSession = require('../models/AcademicSession');
const Allotment = require('../models/Allotment');
const Bed = require('../models/Bed');
const FeeLiability = require('../models/FeeLiability');
const Hostel = require('../models/Hostel');
const HostelApplication = require('../models/HostelApplication');
const MaintenanceTicket = require('../models/MaintenanceTicket');
const Payment = require('../models/Payment');
const RenewalRequest = require('../models/RenewalRequest');
const Room = require('../models/Room');
const Student = require('../models/Student');
const TransferRequest = require('../models/TransferRequest');
const {
    MAX_EXPORT_ROWS, MAX_REPORT_PAGE_SIZE, campusDateStart, parseReportFilters,
    rangeMatch, summarizeFinancial, summarizeStatuses, toCsv
} = require('../utils/reportingAggregations');
const { denyUnlessRole } = require('../utils/accessControl');

const REPORT_READERS = Object.freeze(['admin', 'university_management']);
const ADMIN_ONLY = Object.freeze(['admin']);
const setNoStore = (res) => res.set('Cache-Control', 'no-store');
const safeObjectId = (value) => new mongoose.Types.ObjectId(value);
const first = (rows) => rows?.[0] || {};
const aggregate = (model, pipeline) => model.aggregate(pipeline);
const timeRange = (filters, field) => rangeMatch(filters, field);
const validPage = (query = {}) => {
    const page = query.page === undefined ? 1 : Number(query.page);
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_REPORT_PAGE_SIZE) {
        const error = new Error(`Page must be positive and limit must be between 1 and ${MAX_REPORT_PAGE_SIZE}.`);
        error.status = 400;
        throw error;
    }
    return { page, limit };
};

const createReportingController = (dependencies = {}) => {
    const models = {
        AcademicSession: dependencies.AcademicSession || AcademicSession,
        Allotment: dependencies.Allotment || Allotment,
        Bed: dependencies.Bed || Bed,
        FeeLiability: dependencies.FeeLiability || FeeLiability,
        Hostel: dependencies.Hostel || Hostel,
        HostelApplication: dependencies.HostelApplication || HostelApplication,
        MaintenanceTicket: dependencies.MaintenanceTicket || MaintenanceTicket,
        Payment: dependencies.Payment || Payment,
        RenewalRequest: dependencies.RenewalRequest || RenewalRequest,
        Room: dependencies.Room || Room,
        Student: dependencies.Student || Student,
        TransferRequest: dependencies.TransferRequest || TransferRequest
    };
    const now = dependencies.now || (() => new Date());
    const handleReadError = (res, error, fallback) => {
        if (Number.isInteger(error?.status) && error.status < 500) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        return res.status(500).json({ success: false, message: fallback });
    };
    const parseFilters = (query, options) => parseReportFilters(query, options);

    const financialData = async (filters, { detailed = false, page = 1, limit = 50 } = {}) => {
        if (filters.hostelId) {
            const error = new Error('Hostel filtering is unavailable for historical financial records because liabilities and settlements do not store an assessed Hostel reference.');
            error.status = 400;
            throw error;
        }
        const sessionFilter = filters.academicSessionId ? { academicSessionId: safeObjectId(filters.academicSessionId) } : {};
        const liabilityFilter = { ...sessionFilter };
        const paymentFilter = { recordType: 'fee_settlement', ...sessionFilter };
        const liabilityStages = [
            { $match: liabilityFilter },
            { $addFields: { outstandingPaisa: { $subtract: ['$assessedAmountPaisa', '$settledAmountPaisa'] } } },
            { $group: {
                _id: null,
                liabilityCount: { $sum: 1 },
                assessedAmountPaisa: { $sum: '$assessedAmountPaisa' },
                settledAmountPaisa: { $sum: '$settledAmountPaisa' },
                outstandingAmountPaisa: { $sum: '$outstandingPaisa' },
                overdueAmountPaisa: { $sum: { $cond: [
                    { $and: [{ $gt: ['$outstandingPaisa', 0] }, { $lt: ['$dueDate', campusDateStart(now())] }] },
                    '$outstandingPaisa', 0
                ] } }
            } }
        ];
        const paymentStages = [
            { $match: paymentFilter },
            { $facet: {
                current: [{ $group: {
                    _id: null,
                    grossCollectedPaisa: { $sum: '$amountPaisa' },
                    reversedPaisa: { $sum: { $cond: [{ $eq: ['$status', 'Reversed'] }, '$amountPaisa', 0] } }
                } }],
                receipts: [
                    { $match: timeRange(filters, 'receivedAt') },
                    { $group: { _id: null, amountPaisa: { $sum: '$amountPaisa' }, count: { $sum: 1 } } }
                ],
                reversals: [
                    { $match: { status: 'Reversed', ...timeRange(filters, 'reversal.reversedAt') } },
                    { $group: { _id: null, amountPaisa: { $sum: '$amountPaisa' }, count: { $sum: 1 } } }
                ]
            } }
        ];
        const legacyMatch = { recordType: { $ne: 'fee_settlement' } };
        if (filters.from || filters.to) {
            legacyMatch.date = {};
            if (filters.from) legacyMatch.date.$gte = filters.from;
            if (filters.to) legacyMatch.date.$lte = filters.to;
        }
        const legacyStages = [
            { $match: legacyMatch },
            { $group: { _id: null, count: { $sum: 1 }, amountTotal: { $sum: '$amount' } } }
        ];
        const [liabilityRows, paymentRows, legacyRows, liabilityUnassociatedCount, settlementUnassociatedCount, categoryRows] = await Promise.all([
            aggregate(models.FeeLiability, liabilityStages),
            aggregate(models.Payment, paymentStages),
            aggregate(models.Payment, legacyStages),
            models.FeeLiability.countDocuments({ $or: [{ academicSessionId: null }, { academicSessionId: { $exists: false } }] }),
            models.Payment.countDocuments({ recordType: 'fee_settlement', $or: [{ academicSessionId: null }, { academicSessionId: { $exists: false } }] }),
            aggregate(models.FeeLiability, [
                { $match: liabilityFilter },
                { $group: { _id: '$category', liabilityCount: { $sum: 1 }, assessedAmountPaisa: { $sum: '$assessedAmountPaisa' }, settledAmountPaisa: { $sum: '$settledAmountPaisa' } } },
                { $sort: { _id: 1 } }
            ])
        ]);
        const liability = first(liabilityRows);
        const payment = first(paymentRows);
        const legacy = first(legacyRows);
        const summary = summarizeFinancial({
            current: { ...liability, ...first(payment.current), settledAmountPaisa: liability.settledAmountPaisa },
            receipts: first(payment.receipts), reversals: first(payment.reversals), legacy
        });
        const result = {
            scope: 'canonical_fee_liabilities_and_fee_settlement_payments',
            filters: { academicSessionId: filters.academicSessionId || null, from: filters.from || null, to: filters.to || null },
            definitions: {
                currentBalances: 'Current liability balances are not restricted by the date range; academicSessionId filters by the stored canonical session reference.',
                periodActivity: 'Settlement receipts are grouped by receivedAt and reversals by reversal.reversedAt, using Asia/Karachi calendar-day boundaries.',
                legacyPayments: 'Legacy Payments are reported separately by their stored date; their numeric amount unit is unspecified and is never converted or included in PKR totals.'
            },
            ...summary,
            unassociated: {
                liabilitiesWithoutCanonicalSession: liabilityUnassociatedCount,
                settlementsWithoutCanonicalSession: settlementUnassociatedCount,
                hostelFilterSupported: false
            }
        };
        if (detailed) {
            const detailFilter = { ...liabilityFilter };
            if (filters.from || filters.to) detailFilter.assessedAt = { ...timeRange(filters, 'assessedAt').assessedAt };
            const detailPipeline = [
                { $match: detailFilter },
                { $sort: { assessedAt: -1, _id: -1 } },
                { $skip: (page - 1) * limit }, { $limit: Math.min(limit, MAX_REPORT_PAGE_SIZE) },
                { $lookup: { from: 'students', localField: 'studentId', foreignField: '_id', as: 'student' } },
                { $unwind: { path: '$student', preserveNullAndEmptyArrays: true } },
                { $lookup: { from: 'academicsessions', localField: 'academicSessionId', foreignField: '_id', as: 'session' } },
                { $unwind: { path: '$session', preserveNullAndEmptyArrays: true } },
                { $project: {
                    _id: 1, student: { name: '$student.name', registrationNumber: '$student.registrationNumber' },
                    academicSession: '$session.name', category: 1, description: 1, currency: 1,
                    assessedAmountPaisa: 1, settledAmountPaisa: 1, dueDate: 1, assessedAt: 1,
                    outstandingAmountPaisa: { $subtract: ['$assessedAmountPaisa', '$settledAmountPaisa'] }
                } }
            ];
            const [details, total] = await Promise.all([
                aggregate(models.FeeLiability, detailPipeline), models.FeeLiability.countDocuments(detailFilter)
            ]);
            result.details = details;
            result.pagination = { page, limit: Math.min(limit, MAX_REPORT_PAGE_SIZE), total };
            result.definitions.details = 'Admin-only current liability snapshots assessed within the requested date range; no settlement references, bank details, or reversal reasons are included.';
        }
        if (!dependencies.isAggregateViewer) {
            result.byCategory = categoryRows.map((row) => ({
                category: row._id || 'Uncategorized', liabilityCount: row.liabilityCount,
                assessedAmountPaisa: row.assessedAmountPaisa, settledAmountPaisa: row.settledAmountPaisa,
                outstandingAmountPaisa: row.assessedAmountPaisa - row.settledAmountPaisa
            }));
        }
        return result;
    };

    const financial = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...REPORT_READERS)) return;
        try {
            const filters = parseFilters(req.query);
            const report = await financialData(filters);
            if (req.user.role !== 'admin') {
                delete report.byCategory;
                report.unassociated = { ...report.unassociated, aggregateOnly: true };
            }
            return res.status(200).json({ success: true, data: report });
        } catch (error) { return handleReadError(res, error, 'Unable to generate the financial report.'); }
    };

    const financialDetails = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...ADMIN_ONLY)) return;
        try {
            const filters = parseFilters(req.query, { allowed: ['academicSessionId', 'from', 'to', 'page', 'limit'] });
            const { page, limit } = validPage(req.query);
            const report = await financialData(filters, { detailed: true, page, limit });
            return res.status(200).json({ success: true, data: report.details,
                page, limit, total: report.pagination.total });
        } catch (error) { return handleReadError(res, error, 'Unable to load financial details.'); }
    };

    const operationalData = async (filters, { includeHostelBreakdown = true } = {}) => {
        const hostelId = filters.hostelId ? safeObjectId(filters.hostelId) : null;
        const roomMatch = { archivedAt: null, ...(hostelId ? { hostelId } : {}) };
        const currentRooms = await aggregate(models.Room, [
            { $match: roomMatch },
            { $group: { _id: '$hostelId', roomCount: { $sum: 1 }, totalCapacity: { $sum: '$capacity' }, roomSnapshotOccupied: { $sum: '$occupied' }, roomSnapshotUnavailable: { $sum: '$unavailable' } } }
        ]);
        const currentBeds = await aggregate(models.Bed, [
            { $match: { archivedAt: null } },
            { $lookup: { from: 'rooms', localField: 'roomId', foreignField: '_id', as: 'room' } },
            { $unwind: '$room' },
            { $match: { 'room.archivedAt': null, ...(hostelId ? { 'room.hostelId': hostelId } : {}) } },
            { $lookup: {
                from: 'allotments', let: { bedId: '$_id' },
                pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$bedId', '$$bedId'] }, { $eq: ['$status', 'active'] }] } } }, { $project: { _id: 1 } }],
                as: 'activeAllotments'
            } },
            { $lookup: {
                from: 'allotments', let: { roomId: '$roomId' },
                pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$roomId', '$$roomId'] }, { $eq: ['$status', 'active'] }, { $eq: ['$assignmentResolution', 'legacy-unresolved'] }] } } }, { $project: { _id: 1 } }],
                as: 'unresolvedRoomAssignments'
            } },
            { $group: {
                _id: '$room.hostelId',
                totalBeds: { $sum: 1 },
                maintenanceBeds: { $sum: { $cond: [{ $eq: ['$operationalState', 'Maintenance'] }, 1, 0] } },
                occupiedVerifiedBeds: { $sum: { $cond: [{ $gt: [{ $size: '$activeAllotments' }, 0] }, 1, 0] } },
                availableNamedBeds: { $sum: { $cond: [{ $and: [{ $eq: ['$operationalState', 'Available'] }, { $eq: [{ $size: '$activeAllotments' }, 0] }] }, 1, 0] } },
                bedsWithheldForUnresolvedOccupancy: { $sum: { $cond: [{ $and: [{ $eq: ['$operationalState', 'Available'] }, { $eq: [{ $size: '$activeAllotments' }, 0] }, { $gt: [{ $size: '$unresolvedRoomAssignments' }, 0] }] }, 1, 0] } },
                allocatableNamedBeds: { $sum: { $cond: [{ $and: [{ $eq: ['$operationalState', 'Available'] }, { $eq: [{ $size: '$activeAllotments' }, 0] }, { $eq: [{ $size: '$unresolvedRoomAssignments' }, 0] }] }, 1, 0] } }
            } }
        ]);
        const activeAllotmentMatch = { status: 'active' };
        const activeAssignments = await aggregate(models.Allotment, [
            { $match: activeAllotmentMatch },
            { $lookup: { from: 'rooms', localField: 'roomId', foreignField: '_id', as: 'room' } },
            { $unwind: '$room' },
            { $match: { 'room.archivedAt': null, ...(hostelId ? { 'room.hostelId': hostelId } : {}) } },
            { $group: { _id: '$room.hostelId', activeAssignments: { $sum: 1 }, unresolvedAssignments: { $sum: { $cond: [{ $eq: ['$assignmentResolution', 'legacy-unresolved'] }, 1, 0] } }, verifiedAssignments: { $sum: { $cond: [{ $eq: ['$assignmentResolution', 'verified'] }, 1, 0] } } } }
        ]);
        const hostelFilter = hostelId ? { _id: hostelId, status: { $ne: 'Archived' } } : { status: { $ne: 'Archived' } };
        const hostels = await models.Hostel.find(hostelFilter).select('_id code name status').lean();
        const byId = (rows) => new Map(rows.map((row) => [String(row._id), row]));
        const roomMap = byId(currentRooms); const bedMap = byId(currentBeds); const allotmentMap = byId(activeAssignments);
        const hostelBreakdown = hostels.map((hostel) => {
            const room = roomMap.get(String(hostel._id)) || {};
            const bed = bedMap.get(String(hostel._id)) || {};
            const allotment = allotmentMap.get(String(hostel._id)) || {};
            const occupied = allotment.activeAssignments || 0;
            const unavailable = bed.maintenanceBeds || 0;
            const freeRoomCapacity = (room.totalCapacity || 0) - occupied - unavailable;
            return {
                hostel: { id: hostel._id, code: hostel.code, name: hostel.name, status: hostel.status },
                rooms: room.roomCount || 0, totalCapacity: room.totalCapacity || 0,
                occupiedAssignments: occupied, verifiedAssignments: allotment.verifiedAssignments || 0,
                unresolvedAssignments: allotment.unresolvedAssignments || 0,
                maintenanceBeds: unavailable, freeRoomCapacity,
                totalNamedBeds: bed.totalBeds || 0, occupiedVerifiedBeds: bed.occupiedVerifiedBeds || 0,
                availableNamedBeds: bed.availableNamedBeds || 0,
                bedsWithheldForUnresolvedOccupancy: bed.bedsWithheldForUnresolvedOccupancy || 0,
                allocatableNamedBeds: hostel.status === 'Active' ? bed.allocatableNamedBeds || 0 : 0,
                capacityInconsistency: freeRoomCapacity < 0,
                bedInventoryMismatch: (bed.totalBeds || 0) !== (room.totalCapacity || 0)
            };
        });
        const sum = (field) => hostelBreakdown.reduce((total, row) => total + (Number(row[field]) || 0), 0);
        const sessionId = filters.academicSessionId ? safeObjectId(filters.academicSessionId) : null;
        const dateWindow = (field) => timeRange(filters, field);
        const workflowGroup = async (model, match, field = 'createdAt') => aggregate(model, [
            { $match: { ...match, ...dateWindow(field) } },
            { $group: { _id: '$status', count: { $sum: 1 } } },
            { $sort: { _id: 1 } }
        ]);
        const applicationMatch = {
            ...(sessionId ? { academicSessionId: sessionId } : {}),
            ...(hostelId ? { preferredHostelId: hostelId } : {})
        };
        const renewalMatch = sessionId ? { academicSessionId: sessionId } : {};
        const [applicationRows, renewalRows, transferRows, maintenanceRows, studentRows,
            unassociatedApplications, unassociatedRenewals, unassociatedAllotments, historicalAllotments] = await Promise.all([
            workflowGroup(models.HostelApplication, applicationMatch, 'submittedAt'),
            workflowGroup(models.RenewalRequest, renewalMatch),
            workflowGroup(models.TransferRequest, {}),
            workflowGroup(models.MaintenanceTicket, {}),
            aggregate(models.Student, [
                { $match: { isArchived: { $ne: true } } },
                { $lookup: {
                    from: 'allotments', let: { studentId: '$_id' },
                    pipeline: [
                        { $match: { $expr: { $and: [{ $eq: ['$studentId', '$$studentId'] }, { $eq: ['$status', 'active'] }] } } },
                        { $limit: 1 }, { $project: { _id: 1 } }
                    ], as: 'activeAllotment'
                } },
                { $group: { _id: null, total: { $sum: 1 }, assigned: { $sum: { $cond: [{ $gt: [{ $size: '$activeAllotment' }, 0] }, 1, 0] } } } }
            ]),
            models.HostelApplication.countDocuments({ $or: [{ academicSessionId: null }, { academicSessionId: { $exists: false } }] }),
            models.RenewalRequest.countDocuments({ $or: [{ academicSessionId: null }, { academicSessionId: { $exists: false } }] }),
            models.Allotment.countDocuments({ status: 'active', $or: [{ academicSessionId: null }, { academicSessionId: { $exists: false } }] }),
            hostelId ? models.Allotment.countDocuments({ status: { $ne: 'active' } }) : Promise.resolve(0)
        ]);
        const statusFilters = { from: filters.from || null, to: filters.to || null };
        const studentStats = first(studentRows);
        const report = {
            filters: {
                academicSessionId: filters.academicSessionId || null, hostelId: filters.hostelId || null,
                from: statusFilters.from, to: statusFilters.to
            },
            inventory: {
                rooms: sum('rooms'), capacity: sum('totalCapacity'), occupiedAssignments: sum('occupiedAssignments'),
                verifiedAssignments: sum('verifiedAssignments'), unresolvedAssignments: sum('unresolvedAssignments'),
                maintenanceBeds: sum('maintenanceBeds'), freeRoomCapacity: sum('freeRoomCapacity'),
                totalNamedBeds: sum('totalNamedBeds'), occupiedVerifiedBeds: sum('occupiedVerifiedBeds'),
                availableNamedBeds: sum('availableNamedBeds'), allocatableNamedBeds: sum('allocatableNamedBeds'),
                bedsWithheldForUnresolvedOccupancy: sum('bedsWithheldForUnresolvedOccupancy'),
                capacityInconsistencies: hostelBreakdown.filter((row) => row.capacityInconsistency).length,
                roomsWithBedInventoryMismatch: hostelBreakdown.filter((row) => row.bedInventoryMismatch).length
            },
            students: {
                nonArchivedInstitutionalTotal: studentStats.total || 0,
                assignedToActiveAllotment: studentStats.assigned || 0,
                withoutActiveAllotment: Math.max(0, (studentStats.total || 0) - (studentStats.assigned || 0)),
                sessionFilterApplied: false
            },
            workflows: {
                applications: { byStatus: summarizeStatuses(applicationRows), sessionFilterApplied: Boolean(sessionId), hostelFilterMeaning: hostelId ? 'preferred-hostel request only' : null },
                renewals: { byStatus: summarizeStatuses(renewalRows), sessionFilterApplied: Boolean(sessionId), hostelFilterApplied: false },
                transfers: { byStatus: summarizeStatuses(transferRows), sessionFilterApplied: false, hostelFilterApplied: false },
                maintenance: { byStatus: summarizeStatuses(maintenanceRows), sessionFilterApplied: false, hostelFilterApplied: false }
            },
            unassociated: {
                applicationsWithoutCanonicalSession: unassociatedApplications,
                renewalsWithoutCanonicalSession: unassociatedRenewals,
                activeAllotmentsWithoutCanonicalSession: unassociatedAllotments,
                historicalAllotmentsWithoutStoredHostelReference: historicalAllotments
            },
            limitations: []
        };
        if (includeHostelBreakdown) report.hostels = hostelBreakdown;
        if (hostelId) {
            report.limitations.push('Hostel-filtered application counts represent preferredHostelId only; maintenance, renewal, and transfer records have no stored Hostel reference and are not filtered by Hostel.');
            report.limitations.push('Historical released, transferred, and cancelled allotments have no Hostel snapshot and are not attributed to the selected Hostel.');
        }
        if (sessionId) {
            report.limitations.push('Rooms, Beds, and current occupancy describe present inventory independent of academic session. Workflow records without a canonical academicSessionId remain unassociated and are not inferred from legacy strings or relationships.');
            report.limitations.push('Transfer requests and maintenance tickets have no stored canonical academicSessionId and are not filtered by session.');
        }
        if (filters.from || filters.to) {
            report.limitations.push('Date range filters workflow creation/submission and period-based financial activity; current inventory and current liability balances remain current-state measures.');
        }
        return report;
    };

    const operational = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...REPORT_READERS)) return;
        try {
            const filters = parseFilters(req.query);
            const report = await operationalData(filters, { includeHostelBreakdown: req.user.role === 'admin' });
            return res.status(200).json({ success: true, data: report });
        } catch (error) { return handleReadError(res, error, 'Unable to generate the operational report.'); }
    };

    const operationalDetails = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...ADMIN_ONLY)) return;
        try {
            const filters = parseFilters(req.query, { allowed: ['hostelId', 'page', 'limit'] });
            const { page, limit } = validPage(req.query);
            const match = { archivedAt: null, ...(filters.hostelId ? { hostelId: safeObjectId(filters.hostelId) } : {}) };
            const pipeline = [
                { $match: match }, { $sort: { number: 1, _id: 1 } }, { $skip: (page - 1) * limit }, { $limit: Math.min(limit, MAX_REPORT_PAGE_SIZE) },
                { $lookup: { from: 'hostels', localField: 'hostelId', foreignField: '_id', as: 'hostel' } },
                { $unwind: { path: '$hostel', preserveNullAndEmptyArrays: true } },
                { $lookup: { from: 'allotments', let: { roomId: '$_id' }, pipeline: [
                    { $match: { $expr: { $and: [{ $eq: ['$roomId', '$$roomId'] }, { $eq: ['$status', 'active'] }] } } },
                    { $group: { _id: '$assignmentResolution', count: { $sum: 1 } } }
                ], as: 'assignmentCounts' } },
                { $lookup: { from: 'beds', let: { roomId: '$_id' }, pipeline: [
                    { $match: { $expr: { $and: [{ $eq: ['$roomId', '$$roomId'] }, { $eq: ['$archivedAt', null] }] } } },
                    { $group: { _id: '$operationalState', count: { $sum: 1 } } }
                ], as: 'bedCounts' } },
                { $project: { _id: 1, hostel: { name: '$hostel.name', code: '$hostel.code' }, number: 1, capacity: 1, status: 1, archivedAt: 1, assignmentCounts: 1, bedCounts: 1 } }
            ];
            const [rows, total] = await Promise.all([aggregate(models.Room, pipeline), models.Room.countDocuments(match)]);
            return res.status(200).json({ success: true, data: rows, page, limit, total });
        } catch (error) { return handleReadError(res, error, 'Unable to load operational report details.'); }
    };

    const exportCsv = async (req, res) => {
        setNoStore(res);
        if (denyUnlessRole(req, res, ...REPORT_READERS)) return;
        try {
            const allowedQuery = ['type', 'academicSessionId', 'hostelId', 'from', 'to'];
            if (Object.keys(req.query || {}).some((key) => !allowedQuery.includes(key))
                || !['financial', 'operational'].includes(req.query?.type)) {
                const error = new Error('Choose a supported financial or operational CSV report and approved filters.');
                error.status = 400;
                throw error;
            }
            const filters = parseFilters(Object.fromEntries(Object.entries(req.query).filter(([key]) => key !== 'type')));
            const report = req.query.type === 'financial'
                ? await financialData(filters)
                : await operationalData(filters, { includeHostelBreakdown: req.user.role === 'admin' });
            let headers; let rows;
            if (req.query.type === 'financial') {
                headers = ['section', 'metric', 'value', 'currency', 'basis'];
                rows = [];
                for (const [metric, value] of Object.entries(report.current)) {
                    rows.push({ section: 'current', metric, value, currency: metric.endsWith('Paisa') ? 'PKR' : '', basis: 'current balances' });
                }
                for (const [metric, value] of Object.entries(report.period)) {
                    rows.push({ section: 'period', metric, value, currency: metric.endsWith('Paisa') ? 'PKR' : '', basis: 'selected receipt/reversal dates' });
                }
                rows.push({ section: 'legacy', metric: 'payment count', value: report.legacyPayments.count, currency: '', basis: 'separate legacy records' });
                rows.push({ section: 'legacy', metric: 'amount total', value: report.legacyPayments.amountTotal, currency: report.legacyPayments.currency, basis: 'unconverted legacy numeric unit' });
            } else {
                headers = ['section', 'hostel', 'metric', 'value', 'basis'];
                rows = Object.entries(report.inventory).map(([metric, value]) => ({ section: 'current inventory', hostel: '', metric, value, basis: 'current-state aggregate' }));
                if (req.user.role === 'admin') {
                    for (const hostel of report.hostels || []) {
                        for (const [metric, value] of Object.entries(hostel)) {
                            if (metric === 'hostel') continue;
                            rows.push({ section: 'hostel inventory', hostel: `${hostel.hostel.code} ${hostel.hostel.name}`, metric, value, basis: 'current-state aggregate' });
                        }
                    }
                }
                for (const [workflow, values] of Object.entries(report.workflows)) {
                    for (const [status, count] of Object.entries(values.byStatus)) rows.push({ section: workflow, hostel: '', metric: status, value: count, basis: 'status count' });
                }
            }
            if (rows.length > MAX_EXPORT_ROWS) {
                const error = new Error(`CSV export exceeds the ${MAX_EXPORT_ROWS} row limit.`);
                error.status = 413;
                throw error;
            }
            const csv = toCsv(headers, rows, { maxRows: MAX_EXPORT_ROWS });
            res.set('Content-Type', 'text/csv; charset=utf-8');
            res.set('Content-Disposition', `attachment; filename="qau-hms-${req.query.type}-report.csv"`);
            return res.status(200).send(csv);
        } catch (error) { return handleReadError(res, error, 'Unable to export the report.'); }
    };

    return { financial, financialDetails, operational, operationalDetails, exportCsv };
};

module.exports = { createReportingController, REPORT_READERS, ADMIN_ONLY };
