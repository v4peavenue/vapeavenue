export const PRIMARY_ADMIN_EMAILS: readonly string[] = [
  'vanhuxley24@gmail.com',
  'v4peavenue@gmail.com',
  'dutchlordsilvertongue24@gmail.com',
];

export const isPrimaryAdminEmail = (email?: string | null): boolean => {
  if (!email) return false;
  return PRIMARY_ADMIN_EMAILS.includes(email.toLowerCase().trim());
};
