require('./config/env');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const User = require('./models/User');
const { hashPassword } = require('./utils/auth');
const { isNewPasswordValid } = require('./utils/passwordPolicy');

const provisionAdmin = async ({ UserModel, passwordHasher, env = process.env }) => {
    const email = typeof env.INITIAL_ADMIN_EMAIL === 'string'
        ? env.INITIAL_ADMIN_EMAIL.trim().toLowerCase()
        : '';
    const password = typeof env.INITIAL_ADMIN_PASSWORD === 'string'
        ? env.INITIAL_ADMIN_PASSWORD
        : '';

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('INITIAL_ADMIN_EMAIL must contain a valid email address.');
    }
    if (!isNewPasswordValid(password)) {
        throw new Error('INITIAL_ADMIN_PASSWORD must contain 15 to 128 characters.');
    }

    const existing = await UserModel.findOne({ email: new RegExp(`^${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
    if (existing) return { created: false, reason: 'account-exists' };

    try {
        const user = await UserModel.create({
            name: 'Hostel Administrator',
            email,
            passwordHash: await passwordHasher(password),
            role: 'admin'
        });
        return { created: true, accountId: String(user._id) };
    } catch (error) {
        if (error.code === 11000) return { created: false, reason: 'account-exists' };
        throw error;
    }
};

const runProvisioning = async () => {
    await connectDB();
    try {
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
