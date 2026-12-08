'use strict';

const mongoose = require('mongoose');

const DIAGNOSTICS_ENABLED = '1';
const queryMetadata = new WeakMap();

const safeLocation = (stack) => {
    const lines = String(stack || '').split('\n');
    const frame = lines.find((line) => /backend[\\/](?:controllers|utils)[\\/]/i.test(line)
        && !line.includes('operationDiagnostics.js'));
    if (!frame) return 'backend source location unavailable';
    const match = frame.match(/backend[\\/](?:controllers|utils)[\\/][^):]+:\d+:\d+/i);
    return match ? match[0].replace(/\\/g, '/') : 'backend source location unavailable';
};

const safeMessage = (error) => {
    const raw = String(error?.message || 'Operation failed.');
    if (Number(error?.code) === 11000) return 'MongoDB reported a duplicate-key conflict.';
    const sanitized = raw
        .replace(/mongodb(?:\+srv)?:\/\/[^\s"'`]+/gi, '[database URI redacted]')
        .replace(/\bBearer\s+[^\s"'`]+/gi, 'Bearer [redacted]')
        .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[token redacted]')
        .replace(/(password|passwordHash|token|secret|registrationCode|codeHash|authorization)(\s*[:=]\s*)[^,;}\s]+/gi, '$1$2[redacted]')
        .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email redacted]')
        .replace(/\b[0-9a-f]{24}\b/gi, '[id redacted]')
        .replace(/dup key:\s*\{[^}]*\}/gi, 'duplicate key details redacted')
        .replace(/(["'`])[^"'`]*\1/g, '[quoted value redacted]')
        .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[long value redacted]')
        .replace(/[\r\n\t]+/g, ' ')
        .slice(0, 400);
    return sanitized || 'Operation failed.';
};

const diagnosticFor = (operation, error, stack, sourceLocation) => ({
    operation,
    errorName: String(error?.name || 'Error').slice(0, 80),
    ...(error?.code === undefined ? {} : { code: String(error.code).slice(0, 40) }),
    ...(error?.codeName === undefined ? {} : { codeName: String(error.codeName).slice(0, 80) }),
    message: safeMessage(error),
    sourceLocation: sourceLocation || safeLocation(stack || error?.stack)
});

const operationName = (modelName, op) => {
    const model = String(modelName || 'Mongoose');
    const action = String(op || 'operation');
    if (model === 'Room' && action === 'findOneAndUpdate') return 'Room.findOneAndUpdate';
    return `${model}.${action}`;
};

const patchProperty = (target, property, replacement, restorers) => {
    const hadOwnProperty = Object.hasOwn(target, property);
    const previousDescriptor = hadOwnProperty ? Object.getOwnPropertyDescriptor(target, property) : undefined;
    target[property] = replacement;
    restorers.push(() => {
        if (hadOwnProperty) Object.defineProperty(target, property, previousDescriptor);
        else delete target[property];
    });
};

const withOperationDiagnostics = async (label, work) => {
    if (process.env.HMS_ROOM_RELEASE_DIAGNOSTICS !== DIAGNOSTICS_ENABLED) {
        return { value: await work(), diagnostics: [] };
    }

    const diagnostics = [];
    const restorers = [];
    const installMethodWrapper = (target, methodName, describe, wrapResult = true) => {
        const original = target[methodName];
        if (typeof original !== 'function') return;
        patchProperty(target, methodName, function (...args) {
            const stack = new Error().stack;
            const operation = describe(this, args);
            let result;
            try {
                result = original.apply(this, args);
            } catch (error) {
                diagnostics.push(diagnosticFor(operation, error, stack));
                throw error;
            }
            if (wrapResult && result && typeof result.exec === 'function') {
                queryMetadata.set(result, { operation, stack, sourceLocation: safeLocation(stack) });
            }
            if (wrapResult && result && typeof result.then === 'function' && typeof result.exec !== 'function') {
                return result.catch((error) => {
                    diagnostics.push(diagnosticFor(operation, error, stack));
                    throw error;
                });
            }
            return result;
        }, restorers);
    };

    const modelNames = ['Room', 'Activity', 'Student', 'User', 'HostelApplication', 'IdentityClaim'];
    const models = Object.fromEntries(modelNames.map((name) => [name, mongoose.model(name)]));
    for (const modelName of modelNames) {
        const Model = models[modelName];
        for (const methodName of ['findOneAndUpdate', 'updateMany', 'findOneAndDelete', 'create']) {
            if (typeof Model[methodName] !== 'function') continue;
            installMethodWrapper(Model, methodName, (_model, args) => {
                if (modelName === 'Room' && methodName === 'findOneAndUpdate' && Array.isArray(args[1])) {
                    const set = args[1][0]?.$set || {};
                    if (set.occupied?.$max && set.occupants?.$let) return 'Room.releaseStudentFromCurrentRoom';
                    if (set.occupants?.$let) return 'Room.updateStudentNameInCurrentRoom';
                    if (set.occupied?.$add && set.occupants?.$concatArrays) return 'Room.claimRoomBed';
                    if (set.unavailable?.$add) return 'Room.blockRoomBed';
                    if (set.unavailable?.$subtract) return 'Room.releaseUnavailableBed';
                }
                return `${modelName}.${methodName}`;
            }, true);
        }
    }

    const queryPrototype = mongoose.Query.prototype;
    const originalExec = queryPrototype.exec;
    patchProperty(queryPrototype, 'exec', function (...args) {
        const metadata = queryMetadata.get(this);
        const operation = metadata?.operation || operationName(this.model?.modelName, this.op);
        const stack = metadata?.stack || new Error().stack;
        try {
            const pending = originalExec.apply(this, args);
            return Promise.resolve(pending).catch((error) => {
                diagnostics.push(diagnosticFor(operation, error, stack, metadata?.sourceLocation));
                throw error;
            });
        } catch (error) {
            diagnostics.push(diagnosticFor(operation, error, stack, metadata?.sourceLocation));
            throw error;
        }
    }, restorers);

    const originalCast = queryPrototype.cast;
    patchProperty(queryPrototype, 'cast', function (...args) {
        const metadata = queryMetadata.get(this);
        const operation = metadata?.operation || operationName(this.model?.modelName, this.op);
        const stack = metadata?.stack || new Error().stack;
        try {
            return originalCast.apply(this, args);
        } catch (error) {
            diagnostics.push(diagnosticFor(operation, error, stack, metadata?.sourceLocation));
            throw error;
        }
    }, restorers);

    const originalSave = models.Student.prototype.save;
    patchProperty(models.Student.prototype, 'save', function (...args) {
        const stack = new Error().stack;
        try {
            return Promise.resolve(originalSave.apply(this, args)).catch((error) => {
                diagnostics.push(diagnosticFor('Student.save', error, stack));
                throw error;
            });
        } catch (error) {
            diagnostics.push(diagnosticFor('Student.save', error, stack));
            throw error;
        }
    }, restorers);

    const originalStartSession = mongoose.startSession;
    patchProperty(mongoose, 'startSession', async function (...args) {
        const session = await originalStartSession.apply(this, args);
        const originalWithTransaction = session.withTransaction;
        session.withTransaction = async function (...transactionArgs) {
            try {
                return await originalWithTransaction.apply(this, transactionArgs);
            } catch (error) {
                diagnostics.push(diagnosticFor(`${label} transaction callback/commit`, error, new Error().stack));
                throw error;
            }
        };
        const originalEndSession = session.endSession;
        session.endSession = async function (...endArgs) {
            try {
                return await originalEndSession.apply(this, endArgs);
            } finally {
                session.withTransaction = originalWithTransaction;
                session.endSession = originalEndSession;
            }
        };
        return session;
    }, restorers);

    try {
        return { value: await work(), diagnostics };
    } catch (error) {
        try {
            Object.defineProperty(error, 'operationDiagnostics', { value: diagnostics, configurable: true });
        } catch {
            // The original operation error remains authoritative if it is immutable.
        }
        throw error;
    } finally {
        for (const restore of restorers.reverse()) restore();
    }
};

module.exports = { diagnosticFor, safeLocation, safeMessage, withOperationDiagnostics };
