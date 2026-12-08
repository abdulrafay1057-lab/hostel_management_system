'use strict';

const TRANSFER_STATUSES = Object.freeze(['Pending', 'Approved', 'Rejected', 'Cancelled']);
const DECISION_ROLES = Object.freeze(['admin', 'warden']);
const transitionError = (message, status) => Object.assign(new Error(message), { status });

const validateTransferSubmission = ({ authenticatedStudentId, student, sourceAllotment, destinationBed }) => {
    if (!authenticatedStudentId || !student || String(student._id) !== String(authenticatedStudentId)) {
        throw transitionError('The authenticated Student record is required.', 403);
    }
    if (student.isArchived) throw transitionError('Archived Students cannot request a transfer.', 409);
    if (!sourceAllotment?._id || sourceAllotment.status !== 'active'
        || sourceAllotment.assignmentResolution !== 'verified'
        || String(sourceAllotment.studentId) !== String(authenticatedStudentId)
        || !sourceAllotment.bedId) {
        throw transitionError('Transfer requires the Student’s own active verified allotment.', 409);
    }
    if (!destinationBed?._id) throw transitionError('A canonical destination Bed is required.', 400);
    if (String(destinationBed._id) === String(sourceAllotment.bedId)) {
        throw transitionError('The destination Bed must differ from the current Bed.', 400);
    }

    // Availability is deliberately not frozen at submission: approval must
    // revalidate the destination Bed within its transaction.
    return Object.freeze({
        studentId: student._id,
        sourceAllotmentId: sourceAllotment._id,
        destinationBedId: destinationBed._id
    });
};

const buildTransferTransition = ({ request, targetStatus, actor, reason, now = new Date() }) => {
    if (!request) throw transitionError('Transfer request not found.', 404);
    if (!TRANSFER_STATUSES.includes(targetStatus) || targetStatus === 'Pending') {
        throw transitionError('Transfer request transition is not permitted.', 400);
    }
    if (request.status !== 'Pending') throw transitionError('Only a pending transfer request can be changed.', 409);
    if (!actor?._id) throw transitionError('An authenticated actor is required.', 401);
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
        throw transitionError('A valid transition timestamp is required.', 400);
    }

    if (targetStatus === 'Cancelled') {
        if (actor.role !== 'student' || String(actor.studentId || '') !== String(request.studentId)) {
            throw transitionError('Students may cancel only their own pending transfer request.', 403);
        }
        return { status: 'Cancelled', cancelledBy: actor._id, cancelledAt: now };
    }

    if (!DECISION_ROLES.includes(actor.role)) {
        throw transitionError('Only Admin or Warden may decide a transfer request.', 403);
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

module.exports = { DECISION_ROLES, TRANSFER_STATUSES, buildTransferTransition, validateTransferSubmission };
