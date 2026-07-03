import { Router } from 'express';
import { publishBillingTrigger } from '../kafka/producer';
import { BillingCloseBody } from '../types';

const router = Router();

router.post('/billing/close', async (req, res) => {
  const body = req.body as BillingCloseBody;

  if (!body.customer_id || !body.period_start || !body.period_end) {
    return res.status(400).json({
      error: 'customer_id, period_start, and period_end are required',
    });
  }

  const trigger = {
    customer_id: body.customer_id,
    period_start: body.period_start,
    period_end: body.period_end,
    trigger_reason: 'admin_api',
    requested_at: new Date().toISOString(),
  };

  await publishBillingTrigger(trigger);
  return res.status(202).json({ status: 'queued', trigger });
});

export default router;
