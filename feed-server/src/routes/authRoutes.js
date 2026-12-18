const express = require('express');
const { AuthError } = require('../services/authService');
const { LoginGuardError } = require('../services/loginGuardService');
const {
  SmsAuthError,
  SMS_AUTH_REQUIRED_CODE,
} = require('../services/smsAuthService');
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

function sendSmsAuthError(res, error) {
  res.set('Cache-Control', 'no-store');
  if (error.retryAfterSeconds > 0) {
    res.set('Retry-After', String(error.retryAfterSeconds));
  }

  const data = {
    reason: error.reason,
    ...error.data,
  };
  if (error.retryAfterSeconds > 0) {
    data.retryAfterSeconds = error.retryAfterSeconds;
  }

  res.status(error.statusCode).json({
    code: error.statusCode,
    data,
    message: error.message,
  });
}

function createAuthRouter(options) {
  const { authService, loginGuardService, smsAuthService, userService } =
    options;
  const router = express.Router();
  const authenticate = createAuthMiddleware(authService);
  const smsUsers = userService || authService.userService;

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
      let user;
      try {
        user = authService.verifyCredentials({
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

      if (smsAuthService && smsAuthService.enabled) {
        const challenge = smsAuthService.createChallenge(user);
        res.set('Cache-Control', 'no-store');
        res.status(202).json({
          code: SMS_AUTH_REQUIRED_CODE,
          data: challenge,
          message: '需要短信验证码认证',
        });
        return;
      }

      const data = authService.completeLogin(user);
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

      if (error instanceof SmsAuthError) {
        sendSmsAuthError(res, error);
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

  router.post('/sms/send-code', async (req, res) => {
    try {
      if (!smsAuthService) {
        throw new SmsAuthError('短信验证码认证未启用', {
          statusCode: 409,
          reason: 'SMS_AUTH_DISABLED',
        });
      }
      if (loginGuardService) {
        loginGuardService.assertAllowed(req.ip);
      }

      const { challengeId, phoneCompletion } = req.body || {};
      const data = await smsAuthService.sendCode({
        challengeId,
        phoneCompletion,
      });

      res.set('Cache-Control', 'no-store');
      res.json({
        code: 200,
        data,
        message: data.deliveryUnknown
          ? '短信服务响应超时，请检查是否收到验证码，不要立即重复发送'
          : '验证码已发送，请查收',
      });
    } catch (error) {
      if (error instanceof LoginGuardError) {
        sendLoginBlocked(res, error);
        return;
      }
      if (error instanceof SmsAuthError) {
        sendSmsAuthError(res, error);
        return;
      }

      // eslint-disable-next-line no-console
      console.error('sms send error:', error.message);
      res.set('Cache-Control', 'no-store');
      res.status(500).json({
        code: 500,
        message: '发送验证码失败，请稍后重试',
      });
    }
  });

  router.post('/sms/verify', (req, res) => {
    try {
      if (!smsAuthService) {
        throw new SmsAuthError('短信验证码认证未启用', {
          statusCode: 409,
          reason: 'SMS_AUTH_DISABLED',
        });
      }
      if (loginGuardService) {
        loginGuardService.assertAllowed(req.ip);
      }

      const { challengeId, code } = req.body || {};
      const verified = smsAuthService.verifyCode({ challengeId, code });
      const user = smsUsers.findById(verified.userId);
      if (!user) {
        throw new SmsAuthError('用户不存在或已失效，请重新登录', {
          statusCode: 401,
          reason: 'SMS_USER_UNAVAILABLE',
          data: { restartRequired: true },
        });
      }

      // 到这一步所有身份认证步骤才全部完成：创建会话、更新最后登录时间，
      // 并清除该 IP 的密码失败记录。
      const data = authService.completeLogin(user);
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
      if (error instanceof SmsAuthError) {
        sendSmsAuthError(res, error);
        return;
      }
      if (error instanceof AuthError) {
        res.set('Cache-Control', 'no-store');
        res.status(error.statusCode).json({
          code: error.statusCode,
          message: error.message,
        });
        return;
      }

      // eslint-disable-next-line no-console
      console.error('sms verify error:', error.message);
      res.set('Cache-Control', 'no-store');
      res.status(500).json({
        code: 500,
        message: '验证码认证失败，请稍后重试',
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
  sendSmsAuthError,
};
