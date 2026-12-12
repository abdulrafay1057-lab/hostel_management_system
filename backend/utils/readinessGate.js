const createReadinessGate = (initialize) => {
    let readinessPromise = null;

    return () => {
        if (!readinessPromise) {
            readinessPromise = Promise.resolve()
                .then(initialize)
                .catch((error) => {
                    readinessPromise = null;
                    throw error;
                });
        }
        return readinessPromise;
    };
};

module.exports = { createReadinessGate };
