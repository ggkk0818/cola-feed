const express = require('express');
const { ADMIN_ROLES, ROLES, USER_ROLES } = require('../auth/roles');
const {
  createAuthMiddleware,
  requireAnyRole,
  createInternalNetworkAuth,
} = require('../middleware/auth');

function createApiRouter(options) {
  const { feedService, clientService, authService } = options;
  const router = express.Router();

  const authenticate = createAuthMiddleware(authService);
  const requireAdmin = requireAnyRole(...ADMIN_ROLES);
  const requireUser = requireAnyRole(...USER_ROLES);

  // 局域网与本机调用保持匿名，继续兼容现有调用方；
  // 外网请求必须携带喂奶管理员（角色 1/3）的 Bearer token。
  const requireFeedAccess = createInternalNetworkAuth(
    authService,
    ROLES.ADMIN,
    ROLES.FEED_ADMIN
  );

  router.post('/feed', requireFeedAccess, (req, res) => {
    const currentRecord = feedService.feedNow();

    res.json({
      code: 200,
      data: currentRecord,
      messagge: '成功',
    });

    clientService.triggerImmediateSync().catch((error) => {
      // eslint-disable-next-line no-console
      console.error('immediate client sync error:', error.message);
    });
  });

  router.get('/status', authenticate, requireUser, (req, res) => {
    res.json({
      code: 200,
      data: feedService.getStatus(),
      messagge: '成功',
    });
  });

  router.get('/clients', authenticate, requireAdmin, (req, res) => {
    res.json({
      code: 200,
      data: {
        clients: clientService.getClients(),
      },
      messagge: '成功',
    });
  });

  return router;
}

module.exports = {
  createApiRouter,
};
