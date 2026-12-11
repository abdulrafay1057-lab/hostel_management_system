const Activity = require('../models/Activity');
const { denyUnlessRole } = require('../utils/accessControl');

const getActivity = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin')) return;
    try {
        const requestedLimit = Number.parseInt(req.query?.limit, 10);
        const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
            ? Math.min(requestedLimit, 100)
            : 50;
        const items = await Activity.find()
            .select('_id text tone actorId actorType actorName actorRole action resourceType resourceId verificationDescription createdAt')
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit);
        const data = items.map((item) => ({
            _id: item._id,
            text: item.text,
            tone: item.tone,
            actorId: item.actorId,
            actorType: item.actorType,
            actorName: item.actorName,
            actorRole: item.actorRole,
            action: item.action,
            resourceType: item.resourceType,
            resourceId: item.resourceId,
            verificationDescription: item.verificationDescription,
            createdAt: item.createdAt
        }));
        res.status(200).json({ success: true, count: data.length, data });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Unable to retrieve activity at this time.' });
    }
};

module.exports = { getActivity };
