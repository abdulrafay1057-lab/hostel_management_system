
const express = require('express');
const dotenv = require('dotenv');
const connectDB = require('./config/db');

const studentRoutes = require('./routes/studentRoutes');

dotenv.config();

const app = express();

// Middleware
app.use(express.json());

// Student API routes
app.use('/api/students', studentRoutes);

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

// Start server after database connection
const startServer = async () => {
    await connectDB();

    const PORT = process.env.PORT || 5000;

    app.listen(PORT, () => {
        console.log(`HMS Server is running on port ${PORT}`);
    });
};

startServer();
