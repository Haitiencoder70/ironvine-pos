import { useAuthStore } from '../../store/authStore';

export function OidcProfilePage(): React.JSX.Element {
  const user = useAuthStore(state => state.user);
  return (
    <div className="mx-auto max-w-xl space-y-5 p-4 sm:p-6">
      <h1 className="text-2xl font-bold text-slate-100">My Profile</h1>
      <div className="card-cinema rounded-2xl p-6">
        <p className="text-lg font-semibold text-slate-100">{user?.firstName} {user?.lastName}</p>
        <p className="mt-1 text-sm text-slate-400">{user?.email}</p>
        <p className="mt-2 text-sm text-slate-400">PrintFlow role: {user?.role}</p>
      </div>
      <p className="text-sm text-slate-400">Contact your administrator to change your identity provider profile or PrintFlow permissions.</p>
    </div>
  );
}
