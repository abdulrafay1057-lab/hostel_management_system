'use strict';

const SESSION_STATUSES = Object.freeze(['Draft', 'Active', 'Closed']);
const SESSION_SEMESTERS = Object.freeze(['Spring', 'Fall']);
const transitionError = (message, field = 'status') => Object.assign(new Error(message), { field });

const normalizeAcademicSessionName = (value) => {
    if (typeof value !== 'string') throw transitionError('Session name must be Spring or Fall followed by a four-digit year.', 'name');
    const match = /^\s*(spring|fall)\s+(\d{4})\s*$/i.exec(value);
    if (!match) throw transitionError('Session name must be Spring or Fall followed by a four-digit year.', 'name');
    const semester = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
    const year = Number(match[2]);
    if (year < 1000) throw transitionError('Academic session year must be between 1000 and 9999.', 'year');
    return Object.freeze({ name: `${semester} ${match[2]}`, semester, year });
};

const normalizeSessionDate = (value, field) => {
    let date;
    if (typeof value === 'string') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
            throw transitionError(`${field} must be a YYYY-MM-DD calendar date.`, field);
        }
        date = new Date(`${value}T00:00:00.000Z`);
        if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
            throw transitionError(`${field} must be a valid YYYY-MM-DD calendar date.`, field);
        }
        return date;
    }
    if (!(value instanceof Date) || Number.isNaN(value.getTime())
        || value.getUTCHours() !== 0 || value.getUTCMinutes() !== 0 || value.getUTCSeconds() !== 0 || value.getUTCMilliseconds() !== 0) {
        throw transitionError(`${field} must be a UTC-midnight calendar date.`, field);
    }
    date = new Date(value.getTime());
    return date;
};

const validateAcademicSession = ({ name, semester, year, startDate, endDate }) => {
    const normalized = normalizeAcademicSessionName(name);
    if (!SESSION_SEMESTERS.includes(semester) || semester !== normalized.semester) {
        throw transitionError('Semester must match the canonical session name.', 'semester');
    }
    if (!Number.isInteger(year) || year !== normalized.year) {
        throw transitionError('Year must match the canonical session name.', 'year');
    }
    const normalizedStart = normalizeSessionDate(startDate, 'startDate');
    const normalizedEnd = normalizeSessionDate(endDate, 'endDate');
    if (normalizedStart > normalizedEnd) throw transitionError('Session end date cannot precede its start date.', 'endDate');
    return Object.freeze({ ...normalized, startDate: normalizedStart, endDate: normalizedEnd });
};

const buildAcademicSessionTransition = ({ session, targetStatus, actorId, now = new Date() }) => {
    if (!session) throw transitionError('Academic session was not found.');
    if (!SESSION_STATUSES.includes(targetStatus) || targetStatus === 'Draft') {
        throw transitionError('Academic session lifecycle transition is invalid.');
    }
    if (!actorId) throw transitionError('An authenticated lifecycle actor is required.', 'activatedBy');
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
        throw transitionError('A valid lifecycle timestamp is required.', 'activatedAt');
    }
    if (session.status === 'Draft' && targetStatus === 'Active') {
        return { status: 'Active', activatedBy: actorId, activatedAt: now, updatedBy: actorId };
    }
    if (session.status === 'Active' && targetStatus === 'Closed') {
        if (session.activatedAt instanceof Date && now < session.activatedAt) {
            throw transitionError('Session closure cannot precede activation.', 'closedAt');
        }
        return { status: 'Closed', closedBy: actorId, closedAt: now, updatedBy: actorId };
    }
    throw transitionError('Only Draft sessions may be activated and only Active sessions may be closed. Closed sessions cannot be reopened.');
};

const normalizeAcademicSessionChanges = ({ current, changes }) => {
    const source = {
        name: changes.name === undefined ? current.name : changes.name,
        startDate: changes.startDate === undefined ? current.startDate : changes.startDate,
        endDate: changes.endDate === undefined ? current.endDate : changes.endDate
    };
    const identity = normalizeAcademicSessionName(source.name);
    const dates = validateAcademicSession({ ...identity, startDate: source.startDate, endDate: source.endDate });
    return Object.freeze({ name: dates.name, semester: dates.semester, year: dates.year, startDate: dates.startDate, endDate: dates.endDate });
};

module.exports = {
    SESSION_SEMESTERS,
    SESSION_STATUSES,
    buildAcademicSessionTransition,
    normalizeAcademicSessionChanges,
    normalizeAcademicSessionName,
    normalizeSessionDate,
    validateAcademicSession
};
