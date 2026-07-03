export interface CreateCustomerBody {
  name: string;
  email: string;
  plan?: string;
  quota_limit?: number;
  quota_soft_pct?: number;
  billing_rate?: number;
}

export interface QuotaPatchBody {
  quota_limit: number;
  quota_soft_pct?: number;
}

export interface BillingCloseBody {
  customer_id: string;
  period_start: string;
  period_end: string;
}

export interface AuditVerifyBody {
  customer_id?: string;
}
