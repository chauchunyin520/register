import { adminListEvents } from '../../../utils/events_admin'

// GET /api/admin/events — all events for management, any status.
export default defineEventHandler(adminListEvents)
