import { Routes, Route } from 'react-router-dom';
import type { JSX } from 'react';
import { SettingsPage } from './settings/Settings';
import { OrganizationSettingsPage } from './settings/OrganizationSettings';
import { AddEditUserPage } from './settings/AddEditUser';
import { ProfilePage } from './settings/Profile';
import { isCitadelle } from '../config/deploymentProfile';

export function SettingsPageRouter(): JSX.Element {
  return (
    <Routes>
      <Route index element={<SettingsPage />} />
      {!isCitadelle && <Route path="billing" element={<SettingsPage initialTab="billing" />} />}
      <Route path="organization" element={<OrganizationSettingsPage />} />
      <Route path="users/new" element={<AddEditUserPage />} />
      <Route path="users/:id" element={<AddEditUserPage />} />
      <Route path="profile" element={<ProfilePage />} />
    </Routes>
  );
}
