import type { JSX } from 'react';
import { SignIn } from '@clerk/clerk-react';
import { isCitadelle, isOidc } from '../config/deploymentProfile';

export function SignInPage(): JSX.Element {
  if (isOidc) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-950 p-8 text-center">
          <img src="/printflow-logo-horizontal.svg" alt="PrintFlow POS" className="mx-auto mb-8 h-12" />
          <h1 className="text-2xl font-bold text-white">Employee sign in</h1>
          <p className="mt-3 text-slate-400">Use your approved business account.</p>
          <a href="/api/oidc/login" className="mt-8 inline-flex min-h-[52px] w-full items-center justify-center rounded-xl bg-orange-600 px-6 font-semibold text-white hover:bg-orange-500">
            Continue to sign in
          </a>
        </div>
      </div>
    );
  }
  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div
        className="w-full max-w-md rounded-2xl overflow-hidden"
        style={{
          background: 'linear-gradient(160deg, rgba(18,18,36,0.96) 0%, rgba(8,8,18,0.99) 100%)',
          border: '1px solid rgba(255,107,0,0.30)',
          borderTopColor: 'rgba(255,107,0,0.55)',
          boxShadow: 'inset 0 1px 0 rgba(255,107,0,0.12), 0 24px 64px rgba(0,0,0,0.75)',
          backdropFilter: 'blur(32px) saturate(1.6)',
          WebkitBackdropFilter: 'blur(32px) saturate(1.6)',
        }}
      >
        <SignIn
          routing="path"
          path="/sign-in"
          forceRedirectUrl="/dashboard"
          fallbackRedirectUrl="/dashboard"
          signUpUrl={isCitadelle ? undefined : '/signup'}
          withSignUp={!isCitadelle}
          appearance={{
            layout: {
              logoImageUrl: '/printflow-logo-horizontal.svg',
              logoLinkUrl: '/',
            },
            variables: {
              colorBackground: 'transparent',
              colorInputBackground: 'rgba(255,255,255,0.09)',
              colorInputText: '#f1f5f9',
              colorText: '#dde1ea',
              colorPrimary: '#ff6b00',
              colorNeutral: '#64748b',
              colorTextSecondary: '#94a3b8',
            },
            elements: {
              card: 'bg-transparent shadow-none border-0',
              formButtonPrimary: 'btn-primary',
              socialButtonsBlockButton: 'border border-white/25 bg-white/[0.08] hover:bg-white/[0.13] text-slate-100',
              formFieldInput: 'border-white/20 bg-white/[0.09]',
            },
          }}
        />
      </div>
    </div>
  );
}
