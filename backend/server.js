
// Load and validate configuration before importing modules that read it.
require('./config/env');
const express = require('express');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const { verifyIndexReadiness } = require('./config/indexReadiness');
const { verifyHousingReadiness, verifyIdentifierCounterReadiness, verifyTransactionReadiness } = require('./config/databaseReadiness');
const { verifyIdentityReadiness } = require('./config/identityReadiness');
const { config } = require('./config/env');
const { createGracefulShutdown } = require('./utils/shutdown');
const { createReadinessGate } = require('./utils/readinessGate');
const { runStartupStage, logStartupFailure } = require('./utils/runtimeDiagnostics');

const authRoutes = require('./routes/authRoutes');
const studentRoutes = require('./routes/studentRoutes');
const roomRoutes = require('./routes/roomRoutes');
const checkInRoutes = require('./routes/checkInRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const maintenanceRoutes = require('./routes/maintenanceRoutes');
const activityRoutes = require('./routes/activityRoutes');
const accountRoutes = require('./routes/accountRoutes');
const hostelRoutes = require('./routes/hostelRoutes');
const bedRoutes = require('./routes/bedRoutes');
const allotmentRoutes = require('./routes/allotmentRoutes');
const applicationRoutes = require('./routes/applicationRoutes');
const renewalRoutes = require('./routes/renewalRoutes');
const transferRoutes = require('./routes/transferRoutes');
const visitorRoutes = require('./routes/visitorRoutes');
const noticeRoutes = require('./routes/noticeRoutes');
const complaintRoutes = require('./routes/complaintRoutes');
const hostelServiceRoutes = require('./routes/hostelServiceRoutes');
const serviceRequestRoutes = require('./routes/serviceRequestRoutes');
const academicSessionRoutes = require('./routes/academicSessionRoutes');
const feeRoutes = require('./routes/feeRoutes');
const reportingRoutes = require('./routes/reportingRoutes');
const { cors, errorHandler, securityHeaders } = require('./middleware/securityMiddleware');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', config.trustedProxies);
app.use(securityHeaders);
app.use(cors(new Set(config.corsOrigins)));

const verifyStartupReadiness = async ({
    connect = connectDB,
    verifyTransactions = verifyTransactionReadiness,
    verifyIndexes = verifyIndexReadiness,
    verifyCounters = verifyIdentifierCounterReadiness,
    verifyHousing = verifyHousingReadiness,
    verifyIdentity = verifyIdentityReadiness,
    disconnect = () => mongoose.disconnect()
} = {}) => {
    let connected = false;
    try {
        await runStartupStage('connection', connect);
        connected = true;
        await runStartupStage('transactions', verifyTransactions);
        await runStartupStage('indexes', verifyIndexes);
        await runStartupStage('counters', verifyCounters);
        await runStartupStage('housing', verifyHousing);
        await runStartupStage('identity', verifyIdentity);
    } catch (error) {
        if (connected) {
            try {
                await disconnect();
            } catch {
                // Preserve the readiness failure as the startup error.
            }
        }
        throw error;
    }
};

const ensureServerlessReady = createReadinessGate(() => verifyStartupReadiness());
if (config.isVercelServerless) {
    app.use((req, res, next) => {
        ensureServerlessReady().then(() => next()).catch((error) => {
            logStartupFailure(error);
            if (!res.headersSent) {
                res.status(503).json({ success: false, message: 'Service is temporarily unavailable.' });
            }
        });
    });
}

// Middleware
app.use(express.json({ limit: '32kb' }));

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/students', studentRoutes);
app.use('/api/rooms', roomRoutes);
app.use('/api/checkin', checkInRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/maintenance', maintenanceRoutes);
app.use('/api/activity', activityRoutes);
app.use('/api/accounts', accountRoutes);
app.use('/api/hostels', hostelRoutes);
app.use('/api/beds', bedRoutes);
app.use('/api/allotments', allotmentRoutes);
app.use('/api/applications', applicationRoutes);
app.use('/api/renewals', renewalRoutes);
app.use('/api/transfers', transferRoutes);
app.use('/api/visitors', visitorRoutes);
app.use('/api/notices', noticeRoutes);
app.use('/api/complaints', complaintRoutes);
app.use('/api/hostel-services', hostelServiceRoutes);
app.use('/api/service-requests', serviceRequestRoutes);
app.use('/api/academic-sessions', academicSessionRoutes);
app.use('/api/fees', feeRoutes);
app.use('/api/reports', reportingRoutes);

// Test route
app.get('/', (req, res) => {
    res.send('Hostel Management System API is running!');
});

app.get('/api/test', (req, res) => {
    res.json({
        success: true,
        message: 'HMS Backend is working successfully!'
    });
});

app.use((req, res, next) => {
    const error = new Error('Route not found.');
    error.status = 404;
    next(error);
});

app.use(errorHandler);

// Start server after database connection
const startServer = async ({
    connect = connectDB,
    verifyTransactions = verifyTransactionReadiness,
    verifyIndexes = verifyIndexReadiness,
    verifyCounters = verifyIdentifierCounterReadiness,
    verifyHousing = verifyHousingReadiness,
    verifyIdentity = verifyIdentityReadiness,
    disconnect = () => mongoose.disconnect(),
    listen = (port, callback) => app.listen(port, callback),
    port = config.port
} = {}) => {
    await verifyStartupReadiness({ connect, verifyTransactions, verifyIndexes, verifyCounters, verifyHousing, verifyIdentity, disconnect });

    return listen(port, () => {
        console.log(`HMS Server is running on port ${port}`);
    });
};

if (require.main === module) {
    startServer().then((server) => {
        const shutdown = createGracefulShutdown({
            server,
            disconnect: () => mongoose.disconnect(),
            forceExit: () => process.exit(1)
        });
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
    }).catch((error) => {
        logStartupFailure(error);
        process.exitCode = 1;
    });
}

module.exports = { app, ensureServerlessReady, startServer };
