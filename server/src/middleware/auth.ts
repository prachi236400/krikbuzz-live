import type { NextFunction, Request, Response } from 'express';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { env } from '../config/env.js';
import { User, type UserRole } from '../models/User.js';
import { HttpError } from './errorHandler.js';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

interface JwtPayload {
  sub: string;
  name: string;
  email: string;
  role: UserRole;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function signToken(user: AuthUser): string {
  const payload: JwtPayload = {
    sub: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };
  return jwt.sign(payload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  });
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export function verifyToken(token: string): AuthUser {
  const decoded = jwt.verify(token, env.JWT_SECRET, {
    algorithms: ['HS256'],
  }) as JwtPayload;
  if (!decoded || !decoded.sub || !decoded.email || !decoded.role) {
    throw new HttpError(401, 'Invalid authentication token', 'INVALID_TOKEN');
  }
  return {
    id: decoded.sub,
    name: decoded.name,
    email: decoded.email,
    role: decoded.role,
  };
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    next(new HttpError(401, 'Authentication required', 'UNAUTHORIZED'));
    return;
  }

  try {
    req.user = verifyToken(token);
    next();
  } catch {
    next(new HttpError(401, 'Invalid or expired token', 'INVALID_TOKEN'));
  }
}

export async function requireAdmin(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) {
    next(new HttpError(401, 'Authentication required', 'UNAUTHORIZED'));
    return;
  }
  if (req.user.role !== 'admin') {
    next(new HttpError(403, 'Admin privileges required', 'FORBIDDEN'));
    return;
  }
  try {
    // Re-verify persisted role so demoted or deleted admin accounts cannot reuse stale JWTs
    const current = await User.findById(req.user.id).select('role').lean();
    if (!current || current.role !== 'admin') {
      next(new HttpError(403, 'Admin privileges required', 'FORBIDDEN'));
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}
