// SAMPLE DATA: rooms, payments, maintenance and activity have no backend yet.
export type Room = { number: string; type: 'Single' | 'Double' | 'Triple' | 'Dorm'; floor: number; capacity: number; occupied: number; unavailable: number; status: 'Available' | 'Full' | 'Maintenance'; occupants: string[] }

export const sampleRooms: Room[] = [
  { number: '101', type: 'Double', floor: 1, capacity: 2, occupied: 2, unavailable: 0, status: 'Full', occupants: ['Amara Okafor', 'Lena Fischer'] },
  { number: '102', type: 'Double', floor: 1, capacity: 2, occupied: 1, unavailable: 0, status: 'Available', occupants: ['Noah Bennett'] },
  { number: '103', type: 'Single', floor: 1, capacity: 1, occupied: 1, unavailable: 0, status: 'Full', occupants: ['Priya Raman'] },
  { number: '201', type: 'Triple', floor: 2, capacity: 3, occupied: 2, unavailable: 0, status: 'Available', occupants: ['Diego Alvarez', 'Hana Sato'] },
  { number: '202', type: 'Triple', floor: 2, capacity: 3, occupied: 0, unavailable: 1, status: 'Maintenance', occupants: [] },
  { number: '203', type: 'Double', floor: 2, capacity: 2, occupied: 0, unavailable: 0, status: 'Available', occupants: [] },
  { number: '301', type: 'Dorm', floor: 3, capacity: 6, occupied: 4, unavailable: 0, status: 'Available', occupants: ['Omar Haddad', 'Chloe Martin', 'Ravi Patel', 'Jonas Weber'] },
  { number: '302', type: 'Dorm', floor: 3, capacity: 6, occupied: 6, unavailable: 0, status: 'Full', occupants: ['Six residents (sample)'] },
]

export type Payment = { id: string; student: string; reg: string; description: string; amount: number; date: string; status: 'Paid' | 'Overdue' | 'Upcoming' }
export const samplePayments: Payment[] = [
  { id: 'TX-1042', student: 'Amara Okafor', reg: 'REG-2201', description: 'Rent, June', amount: 450, date: '2025-06-01', status: 'Paid' },
  { id: 'TX-1041', student: 'Noah Bennett', reg: 'REG-2207', description: 'Rent, June', amount: 450, date: '2025-06-01', status: 'Paid' },
  { id: 'TX-1040', student: 'Priya Raman', reg: 'REG-2215', description: 'Rent, June', amount: 620, date: '2025-06-05', status: 'Overdue' },
  { id: 'TX-1039', student: 'Diego Alvarez', reg: 'REG-2230', description: 'Rent, June', amount: 380, date: '2025-06-01', status: 'Paid' },
  { id: 'TX-1038', student: 'Hana Sato', reg: 'REG-2233', description: 'Security deposit', amount: 200, date: '2025-05-28', status: 'Paid' },
  { id: 'TX-1037', student: 'Omar Haddad', reg: 'REG-2241', description: 'Rent, June', amount: 300, date: '2025-06-05', status: 'Overdue' },
  { id: 'TX-1036', student: 'Amara Okafor', reg: 'REG-2201', description: 'Rent, July', amount: 450, date: '2025-07-01', status: 'Upcoming' },
  { id: 'TX-1035', student: 'Noah Bennett', reg: 'REG-2207', description: 'Rent, July', amount: 450, date: '2025-07-01', status: 'Upcoming' },
  { id: 'TX-1034', student: 'Priya Raman', reg: 'REG-2215', description: 'Rent, May', amount: 620, date: '2025-05-02', status: 'Paid' },
  { id: 'TX-1033', student: 'Amara Okafor', reg: 'REG-2201', description: 'Rent, May', amount: 450, date: '2025-05-01', status: 'Paid' },
]

export type Ticket = { id: string; room: string; issue: string; priority: 'High' | 'Medium' | 'Low'; date: string; status: 'Open' | 'In progress' | 'Resolved'; notes?: string }
export const sampleTickets: Ticket[] = [
  { id: 'MR-31', room: '202', issue: 'Ceiling leak above the window', priority: 'High', date: '2025-06-12', status: 'In progress' },
  { id: 'MR-30', room: '103', issue: 'Door lock sticks when closing', priority: 'Medium', date: '2025-06-10', status: 'Open' },
  { id: 'MR-29', room: '301', issue: 'Two ceiling lights not working', priority: 'Low', date: '2025-06-08', status: 'Open' },
  { id: 'MR-28', room: '101', issue: 'Wi-Fi drops every evening', priority: 'Medium', date: '2025-06-04', status: 'Resolved' },
  { id: 'MR-27', room: 'Laundry', issue: 'Washer 2 out of order', priority: 'High', date: '2025-06-03', status: 'Open' },
]

export const sampleActivity = [
  { text: 'Room 102 bed B assigned to a new resident', time: '12 min ago', tone: 'brand' },
  { text: 'Payment of Rs. 450 received for Rent, June', time: '1 hr ago', tone: 'green' },
  { text: 'Maintenance request MR-31 marked In progress', time: '3 hr ago', tone: 'amber' },
  { text: 'Check-out processed for room 201', time: 'Yesterday', tone: 'slate' },
  { text: 'Reminder sent for 2 overdue payments', time: 'Yesterday', tone: 'red' },
]

export const departments = ['Computer Science', 'Engineering', 'Business', 'Medicine', 'Law', 'Arts & Humanities', 'Natural Sciences', 'Other']
export const money = (n: number) => `Rs. ${new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 }).format(n)}`
export const fmtDate = (d: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return 'Date unavailable'
  const date = new Date(`${d}T00:00:00.000Z`)
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== d ? 'Date unavailable' : date.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  })
}
