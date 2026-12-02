
// Import Express
const express = require('express');

// Create Express application
const app = express();

// Define server port
const PORT = 5000;

// Middleware to parse JSON requests
app.use(express.json());

// Basic test route
app.get('/', (req, res) => {
    res.send('Hostel Management System API is running!');
});

// Test API route
app.get('/api/test', (req, res) => {
    res.json({
        success: true,
        message: 'HMS Backend is working successfully!'
    });
});

// Start the server
app.listen(PORT, () => {
    console.log(`HMS Server is running on port ${PORT}`);
});
