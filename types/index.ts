export interface SubjectSubItemsConfig {
  count: number;
  maxEach: number;
  mode: "avg" | "sum";
  labelPrefix?: string;
  keyPrefix?: string;
  keys?: string[];
}

export interface SubjectComponent {
  key: string;
  label: string;
  shortLabel: string;
  group: "internal" | "end";
  maxRaw: number;
  weight: number;
  color?: string;
  subItems?: SubjectSubItemsConfig;
}

export interface Subject {
  code: string;
  short_name: string;
  full_name: string;
  sort_order: number;
  trimester: number;
  split_up?: SubjectComponent[];
  color_hex?: string | null;
  is_custom?: boolean;
  is_archived?: boolean;
}

export interface Marks {
  profile_id: string;
  subject_code: string;
  cia1: number | null;
  cia2: number | null;
  class_participation: number | null;
  mcq1?: number | null;
  mcq2?: number | null;
  mcq3?: number | null;
  mcq4?: number | null;
  mcq5?: number | null;
  cia3: number | null;
  end_sem: number | null;
  custom_marks?: Record<string, number | null>;
  updated_at?: string;
}

export type SupportCategory = "bug" | "sync_recovery" | "feature" | "grading" | "other";

export type SupportStatus = "open" | "in_progress" | "resolved";

export interface SupportQueryRecord {
  id: string;
  profile_id: string | null;
  device_id: string | null;
  sender_name: string | null;
  sender_email: string;
  reg_no: string | null;
  category: SupportCategory;
  subject: string;
  message: string;
  status: SupportStatus;
  admin_notes: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SupportConfigResponse {
  contactEmail: string | null;
  emailEnabled: boolean;
}

export const EMPTY_MARKS: Omit<Marks, "profile_id" | "subject_code"> = {
  cia1: null,
  cia2: null,
  class_participation: null,
  mcq1: null,
  mcq2: null,
  mcq3: null,
  mcq4: null,
  mcq5: null,
  cia3: null,
  end_sem: null,
};
