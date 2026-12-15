export const isCitadelle = import.meta.env.VITE_DEPLOYMENT_PROFILE === 'citadelle';
export const isOidc = isCitadelle && import.meta.env.VITE_AUTH_PROVIDER === 'oidc';
