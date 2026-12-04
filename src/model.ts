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

export interface ManualWaterReading {
  id: number;
  recordedAt: number;
  hotWater: number | null;
  coldWater: number | null;
}

export interface ElectricityReading {
  id: number;
  recordedAt: number;
  kwh: number;
}

export interface EonReading {
  meter: string;
  date: string;
  kwh: number;
  reason: string;
}

export interface EonStatus {
  enabled: boolean;
  connected: boolean;
  codePending: boolean;
  busy: boolean;
  lastSuccess: number | null;
  issue: string | null;
}

export interface EonSchedule {
  through: string;
  meter: string;
  rows: {date: string; cents: number}[];
  monthly?: {day: number; cents: number};
  historyExpanded?: boolean;
}

export interface Dashboard {
  eonSchedule?: EonSchedule;
  eonPayments?: {through:string; rows:{date:string; cents:number}[]};
  prices?: import('./pricing.ts').Prices;
  eonReadings: EonReading[];
  electricityReadings: ElectricityReading[];
  readings: Reading[];
  manualWaterReadings: ManualWaterReading[];
  notices: Notice[];
  scopes: { id: string; label: string }[];
  sync: { lastSuccess: number | null; lastAttempt: number | null; nextAttempt: number | null; status: string; issue: string | null; changes: number; snapshots: number };
  pushKey: string;
}
