const Bed = require('../models/Bed');
const Room = require('../models/Room');
const Allotment = require('../models/Allotment');
const { denyUnlessRole } = require('../utils/accessControl');
const { sendTransactionError, withTransaction } = require('../utils/transactions');
const { archiveBed, assertCanonicalId, setBedMaintenance } = require('../utils/allotments');

const listRoomBeds = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden', 'staff', 'office_staff')) return;
    try {
        assertCanonicalId(req.params.roomId, 'Room');
        const room = await Room.findById(req.params.roomId).select('_id').lean();
        if (!room) return res.status(404).json({ success: false, message: 'Room not found.' });
        const beds = await Bed.find({ roomId: room._id, archivedAt: null }).sort({ label: 1 }).lean();
        const [active, unresolvedAssignments] = await Promise.all([
            Allotment.find({ roomId: room._id, status: 'active', assignmentResolution: 'verified' }).select('bedId').lean(),
            Allotment.countDocuments({ roomId: room._id, status: 'active', assignmentResolution: 'legacy-unresolved' })
        ]);
        const occupied = new Set(active.map((item) => String(item.bedId)));
        const data = beds.map((bed) => ({
            _id: bed._id,
            roomId: bed.roomId,
            label: bed.label,
            state: occupied.has(String(bed._id)) ? 'Occupied'
                : bed.operationalState === 'Maintenance' ? 'Maintenance'
                    : unresolvedAssignments > 0 ? 'Unverified' : 'Available'
        }));
        return res.json({ success: true, count: data.length, data, unresolvedAssignments, allocationBlockedByUnresolved: unresolvedAssignments > 0 });
    } catch (error) {
        if (error.status === 400) return res.status(400).json({ success: false, message: error.message });
        return res.status(500).json({ success: false, message: 'Unable to process the Bed request.' });
    }
};

const changeBedMaintenance = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        assertCanonicalId(req.params.bedId, 'Bed');
        const maintenance = req.body?.state === 'Maintenance';
        if (!maintenance && req.body?.state !== 'Available') return res.status(400).json({ success: false, message: 'Bed state must be Available or Maintenance.' });
        const bed = await withTransaction((session) => setBedMaintenance({ bedId: req.params.bedId, maintenance, actor: req.user, session }));
        return res.json({ success: true, data: { _id: bed._id, roomId: bed.roomId, label: bed.label, state: bed.operationalState } });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the Bed request.');
    }
};

const archiveBedController = async (req, res) => {
    if (denyUnlessRole(req, res, 'admin', 'warden')) return;
    try {
        assertCanonicalId(req.params.bedId, 'Bed');
        const result = await withTransaction((session) => archiveBed({ bedId: req.params.bedId, actor: req.user, session }));
        return res.json({ success: true, data: result });
    } catch (error) {
        return sendTransactionError(res, error, 'Unable to process the Bed request.');
    }
};

module.exports = { archiveBedController, changeBedMaintenance, listRoomBeds };
