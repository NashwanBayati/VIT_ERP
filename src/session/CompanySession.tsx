import { createContext, useContext } from 'react';
import type { AuthUser } from '../auth';
import type { MemberRole, Permissions } from '../company/permissions';

export type CompanySession = {
  user: AuthUser;
  companyId: string;
  trialEndsAt?: Date;
  role: MemberRole;
  permissions: Permissions;
  displayName?: string;
  onboardingStatus?: 'pending' | 'completed' | 'skipped';
  ownerUsername?: string;
};

export const CompanySessionContext = createContext<CompanySession | null>(null);

export function useCompanySession(): CompanySession {
  const session = useContext(CompanySessionContext);
  if (!session) throw new Error('Company session is unavailable');
  return session;
}

export function isCompanyAdmin(session: CompanySession): boolean {
  return session.role === 'owner' || session.role === 'admin';
}
