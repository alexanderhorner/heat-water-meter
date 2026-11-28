export type Metric = 'heat' | 'hotWater' | 'coldWater' | 'other';

export interface Reading {
  scope: string;
  series: string;
  label: string;
  metric: Metric;
  period: string;
  unit: string;
  value: number;
  role: 'usage' | 'comparison' | 'estimate';
}

export interface Notice {
  id: string;
  createdAt: number;
  kind: 'anomaly' | 'weekly' | 'monthly' | 'sync';
  title: string;
  body: string;
}

export interface Dashboard {
  readings: Reading[];
  notices: Notice[];
  scopes: { id: string; label: string }[];
  sync: { lastSuccess: number | null; lastAttempt: number | null; nextAttempt: number | null; status: string; issue: string | null; changes: number; snapshots: number };
  pushKey: string;
}
