import cors from 'cors';
import express from 'express';
import auditRoutes from './routes/audit';
import billingRoutes from './routes/billing';
import customerRoutes from './routes/customers';
import invoiceRoutes from './routes/invoices';
import usageRoutes from './routes/usage';
import pool from './db/postgres';
import redis from './redis';
import { kafkaConnected } from './kafka/producer';

const app = express();

app.use(cors({ origin: '*' }));
app.use(express.json());

app.use('/customers', customerRoutes);
app.use('/customers', usageRoutes);
app.use('/customers', invoiceRoutes);
app.use(auditRoutes);
app.use(billingRoutes);

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    await redis.ping();
    if (!kafkaConnected()) throw new Error('kafka producer not connected');
    return res.json({ status: 'ok' });
  } catch (err: any) {
    return res.status(503).json({ status: 'error', detail: err.message });
  }
});

export default app;
