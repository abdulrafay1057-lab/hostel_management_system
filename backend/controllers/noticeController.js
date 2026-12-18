'use strict';

const mongoose = require('mongoose');
const Notice = require('../models/Notice');
const logActivity = require('../utils/logActivity');
const { withTransaction, sendTransactionError } = require('../utils/transactions');
const { noticeVisibleTo, validateNoticeContent, validateNoticeExpiry, validateNoticeTransition } = require('../utils/noticeLifecycle');

const MANAGERS = Object.freeze(['admin', 'warden']);
const PAGE_MAX = 100;
const ID = /^[a-f\d]{24}$/i;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const invalidBody = (body, allowed) => !body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some((key) => !allowed.includes(key));
const pageArgs = (query = {}) => {
    const page = query.page === undefined ? 1 : Number(query.page);
    const limit = query.limit === undefined ? 25 : Number(query.limit);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > PAGE_MAX) throw fail(`Pagination must use page >= 1 and limit from 1 to ${PAGE_MAX}.`);
    return { page, limit };
};
const readerFilter = (role, now) => ({
    status: 'Published',
    $and: [
        { $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }] },
        { $or: [{ audienceType: 'all' }, { audienceType: 'roles', audienceRoles: role }] }
    ]
});
const safeNotice = (notice) => ({
    _id: notice._id, title: notice.title, body: notice.body, category: notice.category, priority: notice.priority,
    audienceType: notice.audienceType, audienceRoles: notice.audienceRoles, status: notice.status,
    publishedAt: notice.publishedAt, expiresAt: notice.expiresAt, createdAt: notice.createdAt, updatedAt: notice.updatedAt
});

const createNoticeController = (deps = {}) => {
    const Model = deps.Notice || Notice;
    const transact = deps.withTransaction || withTransaction;
    const activity = deps.logActivity || logActivity;
    const now = deps.now || (() => new Date());
    const manager = (req) => MANAGERS.includes(req.user?.role);
    const run = (res, promise, fallback) => promise.catch((error) => sendTransactionError(res, error, fallback));

    const list = (req, res) => run(res, (async () => {
        const paging = pageArgs(req.query);
        const filter = readerFilter(req.user.role, now());
        const [rows, total] = await Promise.all([
            Model.find(filter).sort({ publishedAt: -1, _id: -1 }).skip((paging.page - 1) * paging.limit).limit(paging.limit).lean(),
            Model.countDocuments(filter)
        ]);
        return res.json({ success: true, data: rows.map(safeNotice), page: paging.page, limit: paging.limit, total });
    })(), 'Unable to load notices.');

    const detail = (req, res) => run(res, (async () => {
        if (!ID.test(req.params.id || '')) throw fail('A valid notice ID is required.');
        const notice = await Model.findById(req.params.id).lean();
        if (!notice || !noticeVisibleTo(notice, req.user.role, now())) throw fail('Notice not found.', 404);
        return res.json({ success: true, data: safeNotice(notice) });
    })(), 'Unable to load notice.');

    const manageList = (req, res) => run(res, (async () => {
        const paging = pageArgs(req.query);
        const filter = {};
        if (req.query.status !== undefined) {
            if (!['Draft', 'Published', 'Archived'].includes(req.query.status)) throw fail('Invalid notice status filter.');
            filter.status = req.query.status;
        }
        const [rows, total] = await Promise.all([
            Model.find(filter).sort({ createdAt: -1, _id: -1 }).skip((paging.page - 1) * paging.limit).limit(paging.limit).lean(),
            Model.countDocuments(filter)
        ]);
        return res.json({ success: true, data: rows.map(safeNotice), page: paging.page, limit: paging.limit, total });
    })(), 'Unable to load notice management records.');

    const manageDetail = (req, res) => run(res, (async () => {
        if (!ID.test(req.params.id || '')) throw fail('A valid notice ID is required.');
        const notice = await Model.findById(req.params.id).lean();
        if (!notice) throw fail('Notice not found.', 404);
        return res.json({ success: true, data: safeNotice(notice) });
    })(), 'Unable to load notice.');

    const create = (req, res) => run(res, (async () => {
        if (invalidBody(req.body, ['title', 'body', 'category', 'priority', 'audienceType', 'audienceRoles', 'expiresAt'])) throw fail('Unsupported notice fields were supplied.');
        const values = validateNoticeContent(req.body);
        const notice = await transact(async (session) => {
            const [created] = await Model.create([{ ...values, status: 'Draft', createdBy: req.user._id, updatedBy: req.user._id }], { session });
            await activity('Notice draft created', 'brand', { session, required: true, actor: req.user, action: 'notice.create', resourceType: 'notice', resourceId: created._id });
            return created;
        });
        return res.status(201).json({ success: true, data: safeNotice(notice) });
    })(), 'Unable to create notice.');

    const edit = (req, res) => run(res, (async () => {
        const id = req.params.id;
        if (!ID.test(id || '')) throw fail('A valid notice ID is required.');
        if (invalidBody(req.body, ['title', 'body', 'category', 'priority', 'audienceType', 'audienceRoles', 'expiresAt'])) throw fail('Unsupported notice fields were supplied.');
        const content = validateNoticeContent(req.body);
        const notice = await transact(async (session) => {
            const current = await Model.findById(id).session(session);
            if (!current) throw fail('Notice not found.', 404);
            const currentActive = current.status === 'Draft' || (current.status === 'Published' && (!current.expiresAt || current.expiresAt > now()));
            if (!currentActive) throw fail('Only Draft or active Published notices may be edited.', 409);
            if (current.status === 'Published') {
                validateNoticeExpiry(content.expiresAt, current.publishedAt);
                if (content.expiresAt && content.expiresAt <= now()) throw fail('Expiry must be in the future.');
            }
            const updated = await Model.findOneAndUpdate({ _id: id, status: current.status, updatedAt: current.updatedAt }, {
                $set: { ...content, updatedBy: req.user._id }
            }, { new: true, runValidators: true, session });
            if (!updated) throw fail('The notice changed concurrently. Refresh and retry.', 409);
            await activity('Notice updated', 'brand', { session, required: true, actor: req.user, action: 'notice.edit', resourceType: 'notice', resourceId: updated._id });
            return updated;
        });
        return res.json({ success: true, data: safeNotice(notice) });
    })(), 'Unable to edit notice.');

    const transition = (targetStatus) => (req, res) => run(res, (async () => {
        const id = req.params.id;
        if (!ID.test(id || '')) throw fail('A valid notice ID is required.');
        if (req.body && Object.keys(req.body).length) throw fail('This action does not accept request fields.');
        const notice = await transact(async (session) => {
            const current = await Model.findById(id).session(session);
            if (!current) throw fail('Notice not found.', 404);
            const change = validateNoticeTransition({ notice: current, targetStatus, actorId: req.user._id, now: now() });
            const updated = await Model.findOneAndUpdate({ _id: id, status: current.status, updatedAt: current.updatedAt }, { $set: { ...change, updatedBy: req.user._id } }, { new: true, runValidators: true, session });
            if (!updated) throw fail('The notice changed concurrently. Refresh and retry.', 409);
            await activity(targetStatus === 'Published' ? 'Notice published' : 'Notice archived', 'brand', {
                session, required: true, actor: req.user, action: targetStatus === 'Published' ? 'notice.publish' : 'notice.archive', resourceType: 'notice', resourceId: updated._id
            });
            return updated;
        });
        return res.json({ success: true, data: safeNotice(notice) });
    })(), 'Unable to update notice.');

    return { list, detail, manageList, manageDetail, create, edit, publish: transition('Published'), archive: transition('Archived') };
};

module.exports = { createNoticeController, MANAGERS, readerFilter, safeNotice };
