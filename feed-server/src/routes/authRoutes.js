const express = require('express');
const { AuthError } = require('../services/authService');
const { LoginGuardError } = require('../services/loginGuardService');
const { createAuthMiddleware } = require('../middleware/auth');

function sendLoginBlocked(res, error) {
  res.set('Cache-Control', 'no-store');
  if (error.retryAfterSeconds > 0) {
    res.set('Retry-After', String(error.retryAfterSeconds));
  }

  res.status(error.statusCode).json({
    code: error.statusCode,
    data: {
      scope: error.scope,
      retryAfterSeconds: error.retryAfterSeconds,
    },
    message: error.message,
  });
}

function createAuthRouter(options) {
  const { authService, loginGuardService } = options;
  const router = express.Router();
  const authenticate = createAuthMiddleware(authService);

  router.get('/public-key', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      code: 200,
      data: authService.getPublicKeyInfo(),
      messagge: '成功',
    });
  });

  router.post('/login', (req, res) => {
    try {
      // 封禁只拦截新的登录请求，已经签发的 token 不受影响。
      if (loginGuardService) {
        loginGuardService.assertAllowed(req.ip);
      }

      const { userName, password } = req.body || {};
      let data;
      try {
        data = authService.login({
          userName,
          encryptedPassword: password,
        });
      } catch (error) {
        // 仅“用户名或密码错误”计入封禁统计；缺少用户名、密文无效等
        // 400 错误不计入，避免刷新页面后公钥失效误触发封禁。
        if (
          loginGuardService &&
          error instanceof AuthError &&
          error.code === 'INVALID_CREDENTIALS'
        ) {
          const blockedError = loginGuardService.recordFailure(req.ip);
          if (blockedError) {
            throw blockedError;
          }
        }

        throw error;
      }

      if (loginGuardService) {
        loginGuardService.recordSuccess(req.ip);
      }

      res.set('Cache-Control', 'no-store');
      res.json({
        code: 200,
        data,
        messagge: '成功',
      });
    } catch (error) {
      if (error instanceof LoginGuardError) {
        sendLoginBlocked(res, error);
        return;
      }

      if (error instanceof AuthError) {
        res.status(error.statusCode).json({
          code: error.statusCode,
          message: error.message,
        });
        return;
      }

      // eslint-disable-next-line no-console
      console.error('login error:', error.message);
      res.status(500).json({
        code: 500,
        message: '登录失败，请稍后重试',
      });
    }
  });

  router.get('/me', authenticate, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      code: 200,
      data: authService.describeSession(req.auth),
      messagge: '成功',
    });
  });

  router.post('/logout', authenticate, (req, res) => {
    authService.revokeSession(req.authToken);
    res.json({
      code: 200,
      data: null,
      messagge: '成功',
    });
  });

  return router;
}

module.exports = {
  createAuthRouter,
};
