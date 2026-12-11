'use strict';

const RENEWAL_STATUSES = Object.freeze(['Pending', 'Approved', 'Rejected', 'Cancelled']);
const DECISION_ROLES = Object.freeze(['admin', 'warden']);

const transitionError = (message, status) => Object.assign(new Error(message), { status });

const validateRenewalSubmission = ({ authenticatedStudentId, student, allotment, academicSessionId, requestedSession, proposedAccommodationEndDate }) => {
    if (!authenticatedStudentId || !student || String(student._id) !== String(authenticatedStudentId)) {
        throw transitionError('The authenticated Student record is required.', 403);
    }
    if (student.isArchived) throw transitionError('Archived Students cannot request renewal.', 409);
    if (!allotment || allotment.status !== 'active' || String(allotment.studentId) !== String(authenticatedStudentId)) {
        throw transitionError('Renewal requires the Student’s own active canonical allotment.', 409);
    }
    if (!academicSessionId) throw transitionError('An Active academic session is required to submit a renewal request.', 409);
    if (typeof requestedSession !== 'string' || !requestedSession.trim() || requestedSession.trim().length > 100) {
        throw transitionError('A requested academic session between 1 and 100 characters is required.', 400);
    }
    if (!(proposedAccommodationEndDate instanceof Date) && typeof proposedAccommodationEndDate !== 'string') {
        throw transitionError('A valid proposed accommodation end date is required.', 400);
    }
    const endDate = proposedAccommodationEndDate instanceof Date
        ? proposedAccommodationEndDate
        : new Date(proposedAccommodationEndDate);
    if (Number.isNaN(endDate.getTime())) {
        throw transitionError('A valid proposed accommodation end date is required.', 400);
    }
    return Object.freeze({
        studentId: student._id,
        allotmentId: allotment._id,
        academicSessionId,
        requestedSession: requestedSession.trim(),
        proposedAccommodationEndDate: endDate
    });
};

const buildRenewalTransition = ({ request, targetStatus, actor, reason, now = new Date() }) => {
    if (!request) throw transitionError('Renewal request not found.', 404);
    if (!RENEWAL_STATUSES.includes(targetStatus) || targetStatus === 'Pending') {
        throw transitionError('Renewal request transition is not permitted.', 400);
    }
    if (request.status !== 'Pending') {
        throw transitionError('Only a pending renewal request can be changed.', 409);
    }
    if (!actor?._id) throw transitionError('An authenticated actor is required.', 401);
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
        throw transitionError('A valid transition timestamp is required.', 400);
    }

    if (targetStatus === 'Cancelled') {
        if (actor.role !== 'student' || String(actor.studentId || '') !== String(request.studentId)) {
            throw transitionError('Students may cancel only their own pending renewal request.', 403);
        }
        return { status: 'Cancelled', cancelledBy: actor._id, cancelledAt: now };
    }

    if (!DECISION_ROLES.includes(actor.role)) {
        throw transitionError('Only Admin or Warden may decide a renewal request.', 403);
    }
    if (targetStatus === 'Rejected' && (typeof reason !== 'string' || !reason.trim())) {
        throw transitionError('A rejection reason is required.', 400);
    }

    return {
        status: targetStatus,
        decidedBy: actor._id,
        decidedAt: now,
        decisionReason: targetStatus === 'Rejected' ? reason.trim() : null
    };
};

module.exports = { DECISION_ROLES, RENEWAL_STATUSES, buildRenewalTransition, validateRenewalSubmission };
