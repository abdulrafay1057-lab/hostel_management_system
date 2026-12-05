const express = require('express');

const router = express.Router();

const {
    createStudent,
    getStudents,
    getStudentById,
    updateStudent,
    deleteStudent
} = require('../controllers/studentController');
const { requireAuth, requireRole } = require('../middleware/authMiddleware');

router.use(requireAuth);

// Register student
router.post('/', requireRole('admin', 'staff'), createStudent);

// Get all students
router.get('/', requireRole('admin', 'staff'), getStudents);

// Get single student
router.get('/:id', getStudentById);

// Update student
router.put('/:id', updateStudent);

// Delete student
router.delete('/:id', requireRole('admin'), deleteStudent);

module.exports = router;
