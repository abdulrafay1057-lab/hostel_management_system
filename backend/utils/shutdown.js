const createGracefulShutdown = ({
    server,
    disconnect,
    httpTimeoutMs = 10_000,
    disconnectTimeoutMs = 5_000,
    overallTimeoutMs = 16_000,
    forceExit,
    log = (message) => console.error(message)
}) => {
    let shutdownPromise;

    return (signal = 'shutdown') => {
        if (shutdownPromise) return shutdownPromise;
        const overallTimer = typeof forceExit === 'function'
            ? setTimeout(() => {
                log('HMS shutdown exceeded its overall deadline; terminating the server process.');
                forceExit();
            }, overallTimeoutMs)
            : null;
        shutdownPromise = (async () => {
            let closeError;
            let exceededPhaseDeadline = false;
            if (server?.listening) {
                await new Promise((resolve) => {
                    let finished = false;
                    let timer;
                    const finish = () => {
                        if (finished) return;
                        finished = true;
                        if (timer) clearTimeout(timer);
                        resolve();
                    };
                    timer = setTimeout(() => {
                        exceededPhaseDeadline = true;
                        log('HMS shutdown reached its request-drain timeout; closing remaining HTTP connections.');
                        try { server.closeAllConnections?.(); } catch { closeError = new Error('forced-close'); }
                        finish();
                    }, httpTimeoutMs);
                    try {
                        server.close((error) => {
                            if (error) closeError = error;
                            finish();
                        });
                    } catch (error) {
                        closeError = error;
                        finish();
                    }
                });
            }

            let disconnectTimer;
            const disconnected = await Promise.race([
                Promise.resolve().then(disconnect).then(
                    () => ({ ok: true, timedOut: false }),
                    () => ({ ok: false, timedOut: false })
                ),
                new Promise((resolve) => {
                    disconnectTimer = setTimeout(() => resolve({ ok: false, timedOut: true }), disconnectTimeoutMs);
                })
            ]);
            clearTimeout(disconnectTimer);
            if (!disconnected.ok) {
                exceededPhaseDeadline ||= disconnected.timedOut;
                log('HMS shutdown could not close the MongoDB connection cleanly.');
                process.exitCode = 1;
            }
            if (closeError) {
                log('HMS shutdown encountered an HTTP server close error.');
                process.exitCode = 1;
            }
            log(`HMS shutdown complete (${signal}).`);
            return exceededPhaseDeadline;
        })().then((exceededPhaseDeadline) => {
            if (overallTimer && !exceededPhaseDeadline) clearTimeout(overallTimer);
        }, (error) => {
            if (overallTimer) clearTimeout(overallTimer);
            throw error;
        });
        return shutdownPromise;
    };
};

module.exports = { createGracefulShutdown };
