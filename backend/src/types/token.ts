export type TokenPayload = {
  sub: string;
  // Session id. Access tokens die with their session, so logout takes effect at once.
  sid: string;
  email: string;
  username: string;
  displayName?: string | null;
  iat?: number;
  exp?: number;
};
