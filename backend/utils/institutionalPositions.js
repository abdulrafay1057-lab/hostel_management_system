'use strict';

const INSTITUTIONAL_POSITIONS = Object.freeze(['Provost', 'Deputy Provost', 'Senior Warden', 'Warden', 'Assistant Warden', 'Resident Warden']);
const POSITION_ROLES = Object.freeze(['admin', 'warden']);
const canHavePosition = (role) => POSITION_ROLES.includes(role);
const validPosition = (value) => value === null || INSTITUTIONAL_POSITIONS.includes(value);
const positionForUser = (user) => canHavePosition(user?.role) && INSTITUTIONAL_POSITIONS.includes(user?.institutionalPosition)
    ? user.institutionalPosition : null;
module.exports = { INSTITUTIONAL_POSITIONS, POSITION_ROLES, canHavePosition, validPosition, positionForUser };
