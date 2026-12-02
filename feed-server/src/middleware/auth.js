const { hasAnyRole } = require('../auth/roles');
const {
  isInternalAddress,
  isLoopbackAddress,
  normalizeIp,
} = require('../utils/ipAddress');

function extractBearerToken(authorizationHeader) {
  if (typeof authorizationHeader !== 'string') {
    return '';
  }

  const match = authorizationHeader.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : '';
}

function sendUnauthorized(res, message = '未授权', reason = 'UNAUTHORIZED') {
  res.set('WWW-Authenticate', 'Bearer');
  res.status(401).json({
    code: 401,
    message,
    reason,
  });
}

function createAuthMiddleware(authService) {
  return function authenticate(req, res, next) {
    const token = extractBearerToken(req.headers.authorization);
    const session = token ? authService.getSession(token) : null;

    if (!session) {
      sendUnauthorized(res);
      return;
    }

    req.auth = session;
    req.authToken = token;
    next();
  };
}

function requireAnyRole(...allowedRoles) {
  return function authorize(req, res, next) {
    if (!req.auth || !hasAnyRole(req.auth.roles, allowedRoles)) {
      sendUnauthorized(res, '无权限访问', 'FORBIDDEN');
      return;
    }

    next();
  };
}

function isInternalRequest(req) {
  if (!isInternalAddress(req.ip)) {
    return false;
  }

  // 请求带有 X-Forwarded-For、但 req.ip 仍等于 TCP 对端地址时，说明该头
  // 未被信任的代理采用：既可能是代理未列入 TRUST_PROXY，也可能是客户端
  // 自行伪造。此时真实来源无法确认，按外网处理，避免配置错误导致鉴权
  // 被静默跳过。对端为回环时只能是本机请求或本机代理，仍按内网放行，
  // 否则本机经 Caddy/frpc 转发的调用（XFF 为 127.0.0.1）会被误伤。
  if (req.headers['x-forwarded-for']) {
    const peerAddress = normalizeIp(req.socket?.remoteAddress || '');
    if (
      peerAddress &&
      normalizeIp(req.ip) === peerAddress &&
      !isLoopbackAddress(peerAddress)
    ) {
      return false;
    }
  }

  return true;
}

/**
 * 内网/本机请求直接放行，外网请求必须携带有效 Bearer token 且具备指定角色。
 * 用于仍需兼容局域网匿名调用、但要防止公网滥用的接口。
 *
 * 判定基于 req.ip，因此 TRUST_PROXY 必须正确配置：反向代理或隧道后面的
 * 真实客户端地址来自 X-Forwarded-For，配置不当会把外网请求误判为内网。
 */
function createInternalNetworkAuth(authService, ...allowedRoles) {
  if (allowedRoles.length === 0) {
    throw new Error('createInternalNetworkAuth requires at least one role');
  }

  const authenticate = createAuthMiddleware(authService);
  const authorize = requireAnyRole(...allowedRoles);

  return function authenticateUnlessInternal(req, res, next) {
    if (isInternalRequest(req)) {
      next();
      return;
    }

    authenticate(req, res, () => {
      authorize(req, res, next);
    });
  };
}

module.exports = {
  extractBearerToken,
  sendUnauthorized,
  createAuthMiddleware,
  requireAnyRole,
  createInternalNetworkAuth,
};
