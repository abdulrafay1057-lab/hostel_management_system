const isRole = (user, ...roles) => Boolean(user && roles.includes(user.role));

const denyUnlessRole = (req, res, ...roles) => {
    if (isRole(req.user, ...roles)) return false;
    res.status(req.user ? 403 : 401).json({
        success: false,
        message: req.user ? 'You do not have permission to perform this action.' : 'Authentication required. Please sign in again.'
    });
    return true;
};

const ownsStudentRecord = (user, studentId) => Boolean(
    user?.role === 'student'
    && user.studentId
    && String(user.studentId) === String(studentId)
);

module.exports = { denyUnlessRole, isRole, ownsStudentRecord };
