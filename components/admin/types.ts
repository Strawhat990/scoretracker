import { ExtraKey } from "@/lib/extraMarks";
import { Marks, Subject, SupportQueryRecord } from "@/types";

export interface AdminProfile {
  id: string;
  created_date: string;
  created_time: string;
  name: string | null;
  reg_no: string | null;
  updated_at: string | null;
  hasRecoveryPin: boolean;
  hasRecoveryKey: boolean;
  hasPinLocked?: boolean;
  hasGoogleLink?: boolean;
  googleEmail?: string | null;
  googleLastLoginAt?: string | null;
}

export interface AdminDevice {
  device_id: string;
  profile_id: string;
  first_seen_at: string;
  last_seen_at: string;
  claimed_at: string | null;
  revoked_at: string | null;
  isClaimed: boolean;
}

export interface AdminExtraMark {
  profile_id: string;
  type: ExtraKey | string;
  marks: number | null;
  updated_at?: string;
}

export interface AdminSecurityEvent {
  id: number;
  event_type: string;
  profile_id: string | null;
  device_id: string | null;
  ip_tag: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AdminOverviewData {
  admin: { username: string; exp: number };
  subjects: Subject[];
  profiles: AdminProfile[];
  marks: Marks[];
  extraMarks: AdminExtraMark[];
  devices: AdminDevice[];
  securityEvents: AdminSecurityEvent[];
  supportQueries: SupportQueryRecord[];
  openSupportCount: number;
  pinLockedCount?: number;
  profileSubjects: Record<string, Subject[]>;
}
