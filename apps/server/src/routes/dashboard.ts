import { Hono } from 'hono'
import { zValidator } from '../middleware/validate'
import { budgetFilterSchema } from '@pf/shared'
import { getDashboardData } from '../services/dashboardService'

type Variables = { userId: string }

const app = new Hono<{ Variables: Variables }>()

app.get('/', zValidator('query', budgetFilterSchema.partial()), (c) => {
  const { month } = c.req.valid('query')
  const currentMonth = new Date().toLocaleDateString('sv').substring(0, 7)
  const result = getDashboardData(c.get('userId'), month ?? currentMonth)
  return c.json({ data: result })
})

export default app
