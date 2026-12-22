import { Router } from 'express';
import { env } from '../../config/env';
import { authenticate } from '../../shared/middleware/authenticate';
import {
  demoLoginLimiter,
  loginEmailLimiter,
  loginIpLimiter,
} from '../../shared/middleware/rateLimit';
import { validate } from '../../shared/middleware/validate';
import {
  changePassword,
  demoLogin,
  login,
  logout,
  me,
} from './auth.controller';
import {
  changePasswordSchema,
  demoLoginSchema,
  loginSchema,
} from './auth.validation';

export const authRouter = Router();

authRouter.post('/login', loginIpLimiter, loginEmailLimiter, validate(loginSchema), login);

// Registered only when demo login is effectively enabled (outside
// production, or production showcase with ALLOW_DEMO_MODE_IN_PRODUCTION).
if (env.DEMO_LOGIN_ENABLED) {
  authRouter.post(
    '/demo-login',
    demoLoginLimiter,
    validate(demoLoginSchema),
    demoLogin,
  );
}

authRouter.get('/me', authenticate, me);
authRouter.post('/logout', authenticate, logout);
authRouter.patch(
  '/change-password',
  authenticate,
  validate(changePasswordSchema),
  changePassword,
);
