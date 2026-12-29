import { Router } from 'express'
import {
  clearNotificationsHandler,
  deleteNotificationHandler,
  listNotificationsHandler,
  markAllReadHandler,
  markReadHandler,
  unreadCountHandler,
} from '../controllers/notifications.controller.js'
import { requireAuth } from '../middleware/auth.js'

// Every notification route is scoped to the authenticated caller. There is no
// route that accepts a target user id — the recipient is always `req.auth`.
export const notificationsRouter = Router()

notificationsRouter.use(requireAuth)

notificationsRouter.get('/', listNotificationsHandler)
notificationsRouter.get('/unread-count', unreadCountHandler)
notificationsRouter.post('/read-all', markAllReadHandler)
notificationsRouter.post('/:id/read', markReadHandler)
notificationsRouter.delete('/:id', deleteNotificationHandler)
notificationsRouter.delete('/', clearNotificationsHandler)
