// Somebody else signed in on another tab after this one did, and this tab then logged out. The
// sign-in page is told in its address not to open the app for the token it finds stored, since
// that token is the other person's. Reload keeps the address, and so do the links between the
// sign-in and register pages (`keepLeft`).
export const LEFT_PARAM = 'elsewhere';

export const leftAddress = `/login?${LEFT_PARAM}=1`;

export function isLeft(search: string): boolean {
  return new URLSearchParams(search).get(LEFT_PARAM) === '1';
}

export function keepLeft(path: string, search: string): string {
  return isLeft(search) ? `${path}?${LEFT_PARAM}=1` : path;
}
