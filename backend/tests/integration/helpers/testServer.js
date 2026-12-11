'use strict';

const http = require('node:http');
const { once } = require('node:events');
const database = require('./testDatabase');
const { verifyHousingReadiness } = require('../../../config/databaseReadiness');

const HTTP_TIMEOUT_MS = 10_000;
const SERVER_CLOSE_TIMEOUT_MS = 10_000;

const closeHttpServer = async (server) => {
    if (!server || !server.listening) return;
    await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        }, SERVER_CLOSE_TIMEOUT_MS);
        timeout.unref();
        server.close((error) => {
            clearTimeout(timeout);
            if (error) reject(error);
            else resolve();
        });
    });
};

const withTestServer = async (work) => {
    const environment = database.captureTestEnvironment();
    let context;
    let server;
    let fixtures;
    let result;
    const failures = [];

    try {
        // Validate and set test-only process configuration before the app (and
        // its dotenv-dependent modules) is imported.
        database.configureApplicationIntegrationEnvironment();
        context = await database.connectTestDatabase();
        await database.prepareRequiredIndexes(context.db);
        const indexes = await database.verifyRequiredIndexes(context.db);
        if (!indexes.ready) {
            throw new Error(`Required integration indexes are not ready: ${indexes.missing.join(', ')}.`);
        }
        const counters = await database.prepareIdentifierCounters(context.db);
        if (!counters.payment || !counters.maintenance) {
            throw new Error('Payment and maintenance integration counters are not ready.');
        }
        // Registration activity is written within its transaction, so create
        // this collection outside that transaction before HTTP requests begin.
        await database.ensureTestCollection(context.db, 'Activity');

        const appPath = require.resolve('../../../server');
        if (require.cache[appPath]) {
            throw new Error('The Express application was imported before test environment configuration.');
        }
        const { app } = require(appPath);
        server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        fixtures = database.createFixtureManager(context.db);
        await fixtures.create('Hostel', { code: 'H01', name: 'Integration Hostel', status: 'Active' });
        await verifyHousingReadiness();

        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('The test HTTP server did not bind an ephemeral TCP port.');
        const baseUrl = `http://127.0.0.1:${address.port}`;

        const request = async (path, { method = 'GET', body, token, headers = {}, timeoutMs = HTTP_TIMEOUT_MS, sourceAddress } = {}) => {
            const requestHeaders = { accept: 'application/json', ...headers };
            const authToken = token && typeof token.then === 'function' ? await token : token;
            if (body !== undefined && !Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'content-type')) {
                requestHeaders['content-type'] = 'application/json';
            }
            if (authToken) requestHeaders.authorization = `Bearer ${authToken}`;

            let response;
            let text;
            if (sourceAddress !== undefined) {
                // Bind to a distinct loopback source address for test isolation.
                // This is a real socket address, not a forwarded-IP header or
                // a production rate-limit bypass.
                if (sourceAddress !== '127.0.0.2') throw new Error('Only the dedicated test loopback alias is supported.');
                const requestBody = body === undefined ? undefined : JSON.stringify(body);
                const result = await new Promise((resolve, reject) => {
                    const outgoing = http.request(new URL(path, baseUrl), {
                        method,
                        headers: requestHeaders,
                        localAddress: sourceAddress
                    }, (incoming) => {
                        const chunks = [];
                        incoming.on('data', (chunk) => chunks.push(chunk));
                        incoming.on('end', () => resolve({ status: incoming.statusCode, headers: incoming.headers, text: Buffer.concat(chunks).toString('utf8') }));
                    });
                    outgoing.setTimeout(timeoutMs, () => outgoing.destroy(new Error('Integration HTTP request timed out.')));
                    outgoing.on('error', reject);
                    if (requestBody !== undefined) outgoing.write(requestBody);
                    outgoing.end();
                });
                response = result;
                text = result.text;
            } else {
                let fetched;
                try {
                    fetched = await fetch(new URL(path, baseUrl), {
                        method,
                        headers: requestHeaders,
                        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                        signal: AbortSignal.timeout(timeoutMs)
                    });
                } catch (error) {
                    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
                        throw new Error(`Integration HTTP request ${method.toUpperCase()} ${path} timed out.`, { cause: error });
                    }
                    throw error;
                }
                response = fetched;
                text = await fetched.text();
            }
            let responseBody = null;
            if (text) {
                try {
                    responseBody = JSON.parse(text);
                } catch {
                    responseBody = text;
                }
            }
            if (fixtures && responseBody && response.status >= 200 && response.status < 300) {
                const pathname = new URL(path, baseUrl).pathname;
                const methodUpper = method.toUpperCase();
                const responseData = responseBody.data;
                const track = (modelName, id) => {
                    if (id !== undefined && id !== null) fixtures.track(modelName, id);
                };

                if (methodUpper === 'POST' && pathname === '/api/students') track('Student', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/rooms') track('Room', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/hostels') track('Hostel', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/payments') track('Payment', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/maintenance') track('MaintenanceTicket', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/accounts/staff') track('User', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/auth/register') track('User', responseBody.user?._id);
                if (methodUpper === 'POST' && /^\/api\/checkin\/(?:in|out)$/.test(pathname)) track('CheckInRecord', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/allotments') track('Allotment', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/renewals') track('RenewalRequest', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/transfers') track('TransferRequest', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/visitors') track('VisitorVisit', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/notices') track('Notice', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/complaints') track('Complaint', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/academic-sessions') track('AcademicSession', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/fees/structures') track('FeeStructure', responseData?._id);
                if (methodUpper === 'POST' && pathname === '/api/fees/liabilities') track('FeeLiability', responseData?._id);
                if (responseData?.recordType === 'fee_settlement' && typeof responseData.transactionId === 'string') {
                    fixtures.trackResource(responseData.transactionId);
                    const settlement = await context.models.Payment.findOne({
                        transactionId: responseData.transactionId, recordType: 'fee_settlement'
                    }).select('_id').lean();
                    if (!settlement) throw new Error('A successful fee settlement response could not be tracked by its exact transaction ID.');
                    fixtures.track('Payment', settlement._id);
                }
                if (methodUpper === 'POST' && /^\/api\/renewals\/[a-f\d]{24}\/(?:approve|reject|cancel)$/i.test(pathname)) fixtures.trackResource(pathname.split('/')[3]);
                for (const resourceId of [responseData?.transactionId, responseData?.ticketId, responseData?.applicationReference]) {
                    if (resourceId !== undefined && resourceId !== null) fixtures.trackResource(resourceId);
                }

                if (methodUpper === 'POST' && pathname === '/api/applications' && responseBody.applicationReference) {
                    fixtures.trackResource(responseBody.applicationReference);
                    const application = await context.models.HostelApplication.findOne({
                        applicationReference: responseBody.applicationReference
                    }).select('_id').lean();
                    if (!application) throw new Error('A successfully submitted integration application could not be tracked by its exact unique reference.');
                    fixtures.track('HostelApplication', application._id);
                }
                if (methodUpper === 'POST' && /^\/api\/auth\/registration-codes\/[^/]+$/.test(pathname)
                    && typeof responseBody.registrationCode === 'string') {
                    const studentId = pathname.split('/').pop();
                    fixtures.trackResource(studentId);
                    const { hashRegistrationCode } = require('../../../utils/registrationCode');
                    const code = await context.models.RegistrationCode.findOne({
                        studentId, codeHash: hashRegistrationCode(responseBody.registrationCode)
                    }).select('_id').lean();
                    if (!code) throw new Error('A successfully issued integration registration code could not be tracked by its exact Student and hash.');
                    fixtures.track('RegistrationCode', code._id);
                }
                const appMutation = pathname.match(/^\/api\/applications\/([a-f\d]{24})\/(?:review|decision|correct-verification|recover-access)$/i);
                if (appMutation) fixtures.trackResource(appMutation[1]);
                const studentMutation = pathname.match(/^\/api\/students\/([a-f\d]{24})$/i);
                if (studentMutation) fixtures.trackResource(studentMutation[1]);
                const accountMutation = pathname.match(/^\/api\/accounts\/staff\/([a-f\d]{24})\/(?:disable|enable)$/i);
                if (accountMutation) fixtures.trackResource(accountMutation[1]);
                const allotmentMutation = pathname.match(/^\/api\/allotments\/([a-f\d]{24})\/(?:release|transfer|resolve-legacy)$/i);
                if (allotmentMutation) fixtures.trackResource(allotmentMutation[1]);
                const visitorMutation = pathname.match(/^\/api\/visitors\/([a-f\d]{24})\/(?:check-in|check-out|deny|cancel)$/i);
                if (visitorMutation) fixtures.trackResource(visitorMutation[1]);
                const complaintMutation = pathname.match(/^\/api\/complaints\/([a-f\d]{24})\/(?:respond|cancel|accept-resolution|reopen|assign|start|request-information|internal-notes|resolve|reject)$/i);
                if (complaintMutation) fixtures.trackResource(complaintMutation[1]);
                const bedMutation = pathname.match(/^\/api\/beds\/([a-f\d]{24})(?:\/maintenance|\/archive)$/i);
                if (bedMutation) fixtures.trackResource(bedMutation[1]);
                const roomMutation = pathname.match(/^\/api\/rooms\/([a-f\d]{24})(?:\/archive)?$/i);
                if (roomMutation) fixtures.trackResource(roomMutation[1]);
                if (methodUpper === 'POST' && body?.decision === 'approve' && !body.studentId
                    && appMutation?.[0]?.endsWith('/decision')) {
                    track('Student', responseData?.studentId);
                }
                if (methodUpper !== 'GET' && responseData?._id) fixtures.trackResource(responseData._id);
            }
            return { status: response.status, headers: response.headers, body: responseBody };
        };

        result = await work({
            app,
            baseUrl,
            db: context.db,
            models: context.models,
            fixtures,
            request
        });
    } catch (error) {
        failures.push(error);
    }

    try {
        await closeHttpServer(server);
    } catch (error) {
        failures.push(new Error('Could not close the integration HTTP server.', { cause: error }));
    }
    if (fixtures) {
        try {
            await fixtures.cleanup();
        } catch (error) {
            failures.push(error);
        }
    }
    if (context) {
        try {
            await database.disconnectTestDatabase(context);
        } catch (error) {
            failures.push(new Error('Could not close the integration database connection.', { cause: error }));
        }
    }
    database.restoreTestEnvironment(environment);

    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'HTTP integration work or cleanup failed.');
    return result;
};

module.exports = { HTTP_TIMEOUT_MS, withTestServer };
