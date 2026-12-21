import { Dashboard } from '../dashboard/Dashboard';
import { useCompanySession } from '../session/CompanySession';

export default function DashboardRoute() {
  const { user, companyId, trialEndsAt } = useCompanySession();
  return <Dashboard email={user.email} companyId={companyId} trialEndsAt={trialEndsAt} />;
}
