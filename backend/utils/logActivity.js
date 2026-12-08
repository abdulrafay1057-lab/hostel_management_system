const Activity = require('../models/Activity');

const logActivity = async (text, tone = 'brand', {
    session,
    required = false,
    actor,
    actorType,
    actorName,
    action,
    resourceType,
    resourceId,
    verificationDescription
} = {}) => {
    const entry = { text, tone };
    if (actor?._id) entry.actorId = actor._id;
    if (actorType) entry.actorType = actorType;
    if (actorName || actor?.name) entry.actorName = actorName || actor.name;
    if (actor?.role) entry.actorRole = actor.role;
    if (action) entry.action = action;
    if (resourceType) entry.resourceType = resourceType;
    if (resourceId !== undefined && resourceId !== null) entry.resourceId = String(resourceId);
    if (verificationDescription) entry.verificationDescription = verificationDescription;

    try {
        if (session) {
            const created = await Activity.create([entry], { session });
            return Array.isArray(created) ? created[0] : created;
        }
        return await Activity.create(entry);
    } catch {
        if (required) throw new Error('Unable to record the related activity.');
        // Activity logging should never fail an unrelated primary request.
    }
};

module.exports = logActivity;
