'use strict';

const NOTICE_CATEGORIES = Object.freeze(['General', 'Academic', 'Maintenance', 'Fees', 'Emergency']);
const NOTICE_PRIORITIES = Object.freeze(['Normal', 'Important']);
const NOTICE_AUDIENCE_TYPES = Object.freeze(['all', 'roles']);
const NOTICE_STATUSES = Object.freeze(['Draft', 'Published', 'Archived']);
const INSTITUTIONAL_ROLES = Object.freeze(['admin', 'warden', 'staff', 'office_staff', 'student', 'security_staff', 'university_management']);
const NOTICE_TITLE_MAX = 160;
const NOTICE_BODY_MAX = 10_000;

const noticeError = (message, status = 400) => Object.assign(new Error(message), { status });
const clean = (value, field, max) => {
    if (typeof value !== 'string') throw noticeError(`${field} must be plain text.`);
    const text = value.trim();
    if (!text) throw noticeError(`${field} is required.`);
    if ([...text].length > max) throw noticeError(`${field} must not exceed ${max} characters.`);
    if (field === 'Body' && /<\/?[a-z][^>]*>/i.test(text)) throw noticeError('Notice body must be plain text.');
    return text;
};
const parseOptionalDate = (value, field) => {
    if (value === undefined || value === null || value === '') return null;
    if (!(value instanceof Date) && (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value))) {
        throw noticeError(`${field} must be an ISO timestamp with a timezone.`);
    }
    const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
    if (Number.isNaN(date.getTime())) throw noticeError(`${field} must be a valid date.`);
    return date;
};

const validateNoticeExpiry = (expiresAt, publishedAt) => {
    if (expiresAt && publishedAt && (!Number.isFinite(new Date(expiresAt).getTime())
        || !Number.isFinite(new Date(publishedAt).getTime()) || new Date(expiresAt) <= new Date(publishedAt))) {
        throw noticeError('Expiry must be later than publication time.');
    }
};

const validateNoticeContent = (input = {}) => {
    if (!NOTICE_CATEGORIES.includes(input.category)) throw noticeError('A valid notice category is required.');
    const priority = input.priority === undefined ? 'Normal' : input.priority;
    if (!NOTICE_PRIORITIES.includes(priority)) throw noticeError('A valid notice priority is required.');
    const audienceType = input.audienceType === undefined ? 'all' : input.audienceType;
    if (!NOTICE_AUDIENCE_TYPES.includes(audienceType)) throw noticeError('A valid notice audience is required.');
    const audienceRoles = input.audienceRoles === undefined ? [] : input.audienceRoles;
    if (!Array.isArray(audienceRoles) || audienceRoles.some((role) => !INSTITUTIONAL_ROLES.includes(role))
        || new Set(audienceRoles).size !== audienceRoles.length) throw noticeError('Notice audience roles are invalid.');
    if ((audienceType === 'all' && audienceRoles.length) || (audienceType === 'roles' && !audienceRoles.length)) {
        throw noticeError('Notice audience roles must match the selected audience type.');
    }
    const expiresAt = parseOptionalDate(input.expiresAt, 'Expiry date');
    return Object.freeze({
        title: clean(input.title, 'Title', NOTICE_TITLE_MAX), body: clean(input.body, 'Body', NOTICE_BODY_MAX),
        category: input.category, priority, audienceType, audienceRoles: Object.freeze([...audienceRoles]), expiresAt
    });
};

const validateNoticeTransition = ({ notice, targetStatus, actorId, now = new Date() }) => {
    if (!notice) throw noticeError('Notice not found.', 404);
    if (!actorId) throw noticeError('An authenticated actor is required.', 401);
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw noticeError('A valid transition time is required.');
    if (targetStatus === 'Published' && notice.status === 'Draft') {
        validateNoticeExpiry(notice.expiresAt, now);
        return { status: 'Published', publishedBy: actorId, publishedAt: now };
    }
    if (targetStatus === 'Archived' && ['Draft', 'Published'].includes(notice.status)) {
        return { status: 'Archived', archivedBy: actorId, archivedAt: now };
    }
    throw noticeError('The requested notice lifecycle transition is not permitted.', 409);
};

const noticeVisibleTo = (notice, role, now = new Date()) => notice?.status === 'Published'
    && (!notice.expiresAt || new Date(notice.expiresAt) > now)
    && (notice.audienceType === 'all' || notice.audienceRoles?.includes(role));

module.exports = { INSTITUTIONAL_ROLES, NOTICE_AUDIENCE_TYPES, NOTICE_BODY_MAX, NOTICE_CATEGORIES, NOTICE_PRIORITIES, NOTICE_STATUSES, NOTICE_TITLE_MAX, noticeVisibleTo, validateNoticeContent, validateNoticeExpiry, validateNoticeTransition };
