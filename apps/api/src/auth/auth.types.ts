import type { Request } from 'express';

export type AuthenticatedUser = {
  id: string;
  username: string;
  displayName: string;
  role: 'ADMIN' | 'CASHIER';
  active: boolean;
};

export type AuthenticatedRequest = Request & {
  user?: AuthenticatedUser;
};
