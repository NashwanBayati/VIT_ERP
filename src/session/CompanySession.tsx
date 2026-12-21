import { createContext, useContext } from 'react';
import type { AuthUser } from '../auth';

type CompanySession = { user: AuthUser; companyId: string; trialEndsAt?: Date };

export const CompanySessionContext = createContext<CompanySession | null>(null);

export function useCompanySession(): CompanySession {
  const session = useContext(CompanySessionContext);
  if (!session) throw new Error('Company session is unavailable');
  return session;
}
