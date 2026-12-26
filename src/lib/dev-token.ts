/** Parses `dev:<uid>:<email>`; returns null when the token is not of that form. */
export function parseDevToken(
  token: string
): { uid: string; email: string } | null {
  if (!token.startsWith('dev:')) return null;
  const rest = token.slice(4);
  const i = rest.indexOf(':');
  if (i <= 0) return null;
  const uid = rest.slice(0, i);
  const email = rest.slice(i + 1);
  if (!uid || !email) return null;
  return { uid, email };
}
