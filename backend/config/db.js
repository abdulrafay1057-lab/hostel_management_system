
const mongoose = require('mongoose');
const { config } = require('./env');

// Indexes are managed by deployment tooling and verified before the server listens.
mongoose.set('autoIndex', false);

const connectDB = async () => {
    try {
        await mongoose.connect(config.mongoUri, { autoIndex: false });

        console.log('MongoDB connected successfully!');
    }
    catch (error) {
        throw new Error('MongoDB connection failed. Verify MONGO_URI and database availability.', { cause: error });
    }
};

module.exports = connectDB;
