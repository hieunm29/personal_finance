import { Hono } from 'hono'
import { zValidator } from '../middleware/validate'
import { createBudgetSchema, updateBudgetSchema, copyPreviousBudgetSchema, budgetFilterSchema } from '@pf/shared'
import {
  getBudget,
  upsertBudget,
  updateBudget,
  deleteBudget,
  copyPreviousBudget,
  getBudgetProgress,
  getBudgetHistory,
  getBudgetOverview,
  getBudgetSuggestion,
} from '../services/budgetService'

type Variables = { userId: string }
const budgetRoute = new Hono<{ Variables: Variables }>()

budgetRoute.get('/history', (c) => {
  const history = getBudgetHistory(c.get('userId'))
  return c.json({ data: history })
})

budgetRoute.get('/overview', zValidator('query', budgetFilterSchema), (c) => {
  return c.json({ data: getBudgetOverview(c.get('userId'), c.req.valid('query').month) })
})

budgetRoute.get('/suggestion', zValidator('query', budgetFilterSchema), (c) => {
  return c.json({ data: getBudgetSuggestion(c.get('userId'), c.req.valid('query').month) })
})

budgetRoute.get('/progress', zValidator('query', budgetFilterSchema), (c) => {
  const { month } = c.req.valid('query')
  const progress = getBudgetProgress(c.get('userId'), month)
  return c.json({ data: progress })
})

budgetRoute.get('/', zValidator('query', budgetFilterSchema), (c) => {
  const { month } = c.req.valid('query')
  const budget = getBudget(c.get('userId'), month)
  return c.json({ data: budget })
})

budgetRoute.post('/', zValidator('json', createBudgetSchema), (c) => {
  const budget = upsertBudget(c.get('userId'), c.req.valid('json'))
  return c.json({ data: budget }, 201)
})

budgetRoute.post('/copy-previous', zValidator('json', copyPreviousBudgetSchema), (c) => {
  const budget = copyPreviousBudget(c.get('userId'), c.req.valid('json').targetMonth)
  return c.json({ data: budget }, 201)
})

budgetRoute.put('/:id', zValidator('json', updateBudgetSchema), (c) => {
  const budget = updateBudget(c.get('userId'), c.req.param('id'), c.req.valid('json'))
  return c.json({ data: budget })
})

budgetRoute.delete('/:id', (c) => {
  deleteBudget(c.get('userId'), c.req.param('id'))
  return c.body(null, 204)
})

export default budgetRoute
