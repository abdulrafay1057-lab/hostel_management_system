const Activity = require('../models/Activity');

const logActivity = async (text, tone = 'brand', {
    session,
    required = false,
    actor,
    action,
    resourceType,
    resourceId
} = {}) => {
    const entry = { text, tone };
    if (actor?._id) entry.actorId = actor._id;
    if (actor?.name) entry.actorName = actor.name;
    if (actor?.role) entry.actorRole = actor.role;
    if (action) entry.action = action;
    if (resourceType) entry.resourceType = resourceType;
    if (resourceId !== undefined && resourceId !== null) entry.resourceId = String(resourceId);

    try {
        if (session) await Activity.create([entry], { session });
        else await Activity.create(entry);
    } catch {
        if (required) throw new Error('Unable to record the related activity.');
        // Activity logging should never fail an unrelated primary request.
    }
};

module.exports = logActivity;
