import { Outlet, Navigate } from 'react-router-dom';
import { SignedIn, SignedOut, RedirectToSignIn, useAuth } from '@clerk/clerk-react';
import { useAuthStore } from '../../store/authStore';
import { identityKey } from '../../lib/browserIdentity';
import type { User } from '../../types';
import { isOidc } from '../../config/deploymentProfile';

interface ProtectedRouteProps {
  allowedRoles?: User['role'][];
}

export function ProtectedRoute({ allowedRoles }: ProtectedRouteProps): React.JSX.Element {
  return isOidc ? <OidcProtectedRoute allowedRoles={allowedRoles} /> : <ClerkProtectedRoute allowedRoles={allowedRoles} />;
}

function OidcProtectedRoute({ allowedRoles }: ProtectedRouteProps): React.JSX.Element {
  const { user, isTokenReady, identityKey: verifiedKey, oidcSessionChecked } = useAuthStore();
  if (!oidcSessionChecked) return <div className="flex min-h-screen items-center justify-center p-6" role="status">Verifying your account…</div>;
  if (!user || !isTokenReady || !verifiedKey) return <Navigate to="/sign-in" replace />;
  if (allowedRoles && !allowedRoles.includes(user.role)) return <div className="flex min-h-screen items-center justify-center p-6">Access Denied</div>;
  return <Outlet key={verifiedKey} />;
}

function ClerkProtectedRoute({ allowedRoles }: ProtectedRouteProps): React.JSX.Element {
  const { user, isTokenReady, identityKey: verifiedKey, orgError } = useAuthStore();
  const { userId, orgId, isSignedIn } = useAuth();
  const expectedKey = userId && orgId ? identityKey({ userId, organizationId: orgId, slug: null }) : null;
  if (isSignedIn && (!expectedKey || !isTokenReady || verifiedKey !== expectedKey)) {
    return <div className="flex min-h-screen items-center justify-center p-6" role="status">{orgError ?? 'Verifying your account…'}</div>;
  }

  // Role check — only runs when user is loaded and allowedRoles is specified
  if (allowedRoles && user && !allowedRoles.includes(user.role)) {
    return (
      <div className="flex items-center justify-center min-h-screen p-6">
        <div className="text-center">
          <h2 className="text-xl font-bold text-gray-900">Access Denied</h2>
          <p className="mt-2 text-gray-500">
            You don&apos;t have permission to view this page.
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <SignedIn>
        <Outlet key={verifiedKey} />
      </SignedIn>
      <SignedOut>
        <RedirectToSignIn />
      </SignedOut>
    </>
  );
}
