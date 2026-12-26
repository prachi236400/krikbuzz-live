import bcrypt from 'bcrypt';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, signToken } from '../middleware/auth.js';
import { HttpError } from '../middleware/errorHandler.js';
import { validateBody } from '../middleware/validate.js';
import { User } from '../models/User.js';

const BCRYPT_ROUNDS = 10;

const signupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(60),
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  password: z.string().min(1, 'Password is required'),
});

export function createAuthRouter(): Router {
  const router = Router();

  router.post('/signup', validateBody(signupSchema), async (req, res, next) => {
    try {
      const { name, email, password } = req.body as z.infer<typeof signupSchema>;

      const existing = await User.findOne({ email }).lean();
      if (existing) {
        throw new HttpError(409, 'An account with this email already exists', 'EMAIL_EXISTS');
      }

      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      // Signup strictly enforces the 'fan' role regardless of any client payload
      const userDoc = await User.create({
        name,
        email,
        passwordHash,
        role: 'fan',
      });

      const user = {
        id: userDoc._id.toString(),
        name: userDoc.name,
        email: userDoc.email,
        role: userDoc.role,
      };
      const token = signToken(user);

      res.status(201).json({ token, user });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', validateBody(loginSchema), async (req, res, next) => {
    try {
      const { email, password } = req.body as z.infer<typeof loginSchema>;

      const userDoc = await User.findOne({ email }).select('+passwordHash');
      if (!userDoc) {
        throw new HttpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
      }

      const matches = await bcrypt.compare(password, userDoc.passwordHash);
      if (!matches) {
        throw new HttpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
      }

      const user = {
        id: userDoc._id.toString(),
        name: userDoc.name,
        email: userDoc.email,
        role: userDoc.role,
      };
      const token = signToken(user);

      res.status(200).json({ token, user });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, async (req, res, next) => {
    try {
      const userDoc = await User.findById(req.user!.id).lean();
      if (!userDoc) {
        throw new HttpError(401, 'User account not found', 'UNAUTHORIZED');
      }
      res.status(200).json({
        user: {
          id: userDoc._id.toString(),
          name: userDoc.name,
          email: userDoc.email,
          role: userDoc.role,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
