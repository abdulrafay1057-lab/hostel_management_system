require('./config/env');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const User = require('./models/User');
const { hashPassword } = require('./utils/auth');
const { isNewPasswordValid } = require('./utils/passwordPolicy');
const { normalizeEmailKey } = require('./utils/canonicalIdentity');
const identityClaims = require('./utils/identityClaims');
const logActivity = require('./utils/logActivity');
const { withTransaction } = require('./utils/transactions');
const { assertIdentityReady: defaultAssertIdentityReady } = require('./config/identityReadiness');
const { verifyIdentityReadiness } = require('./config/identityReadiness');
const { verifyTransactionReadiness, verifyIdentifierCounterReadiness } = require('./config/databaseReadiness');
const { verifyIndexReadiness } = require('./config/indexReadiness');
const { verifyHousingReadiness } = require('./config/databaseReadiness');

const provisionAdmin = async ({ UserModel, passwordHasher, env = process.env, claims = identityClaims,
    transaction = withTransaction, activityLogger = logActivity, assertIdentityReady = defaultAssertIdentityReady }) => {
    let email;
    try { email = normalizeEmailKey(env.INITIAL_ADMIN_EMAIL); } catch {
        throw new Error('INITIAL_ADMIN_EMAIL must contain a valid email address.');
    }
    const password = typeof env.INITIAL_ADMIN_PASSWORD === 'string'
        ? env.INITIAL_ADMIN_PASSWORD
        : '';

    if (!isNewPasswordValid(password)) {
        throw new Error('INITIAL_ADMIN_PASSWORD must contain 15 to 128 characters.');
    }

    assertIdentityReady();
    try {
        const user = await transaction(async (session) => {
            await claims.assertEmailAvailable({ email, session });
            const [created] = await UserModel.create([{
                name: 'Hostel Administrator', email, passwordHash: await passwordHasher(password), role: 'admin'
            }], { session });
            await claims.acquireIndependentUserEmailClaim({ userId: created._id, email, session });
            await activityLogger('Initial administrator provisioned by controlled CLI', 'brand', {
                session, required: true, actorType: 'system', actorName: 'Administrator provisioning CLI',
                action: 'admin.provision', resourceType: 'user', resourceId: created._id
            });
            return created;
        });
        return { created: true, accountId: String(user._id) };
    } catch (error) {
        if (error.code === 11000 || error.code === 'IDENTITY_OWNERSHIP_CONFLICT' || error.status === 409) return { created: false, reason: 'account-exists' };
        throw error;
    }
};

const runProvisioning = async () => {
    await connectDB();
    try {
        await verifyTransactionReadiness();
        await verifyIndexReadiness();
        await verifyIdentifierCounterReadiness();
        await verifyHousingReadiness();
        await verifyIdentityReadiness();
        const result = await provisionAdmin({ UserModel: User, passwordHasher: hashPassword });
        if (!result.created) {
            console.error('Provisioning refused: an account already uses this email. No account was changed.');
            process.exitCode = 1;
            return;
        }
        console.log('Administrator provisioned.');
    } finally {
        await mongoose.disconnect();
    }
};

if (require.main === module) {
    runProvisioning().catch(() => {
        console.error('Administrator provisioning failed. No existing account was changed.');
        process.exitCode = 1;
    });
}

module.exports = { provisionAdmin };
