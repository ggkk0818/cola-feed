const express = require('express');
const helmet = require('helmet');
const path = require('path');
const { FeedService } = require('./src/services/feedService');
const { ClientService } = require('./src/services/clientService');
const { WeatherService } = require('./src/services/weatherService');
const { UserService } = require('./src/services/userService');
const { AuthService } = require('./src/services/authService');
const { LoginGuardService } = require('./src/services/loginGuardService');
const { SmsAuthService } = require('./src/services/smsAuthService');
const { AliyunSmsVerifySender } = require('./src/services/aliyunSmsVerifySender');
const { FoodService } = require('./src/services/foodService');
const { FoodClientService } = require('./src/services/foodClientService');
const { loadConfig } = require('./src/config/appConfig');
const { createAuthRouter } = require('./src/routes/authRoutes');
const { createApiRouter } = require('./src/routes/apiRoutes');
const { createFoodRouter } = require('./src/routes/foodRoutes');
const { createFoodClientRouter } = require('./src/routes/foodClientRoutes');

const app = express();
const config = loadConfig();
const {
  port,
  udpPort,
  dataDir,
  weather,
  trustProxy,
  loginGuard,
  smsAuth,
} = config;

// 经 Caddy/frp 等反向代理访问时，真实客户端 IP 由 X-Forwarded-For 携带。
// 只有信任代理地址后，Express 的 req.ip 才会采用它（配置项见 TRUST_PROXY）。
app.set('trust proxy', trustProxy);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        // 前端使用 Vue 完整版在浏览器内编译模板，需要 new Function()；
        // 其余脚本仍限制为同源，不使用 'unsafe-inline'。
        'script-src': ["'self'", "'unsafe-eval'"],
        // 服务仍支持局域网内直接以 HTTP 访问，强制升级子资源会使其无法加载；
        // 公网 HTTPS 由 Caddy 终止，HSTS 等其余安全头不受影响。
        'upgrade-insecure-requests': null,
      },
    },
  })
);

const feedService = new FeedService({
  dataDir,
  maxRecords: 12,
});

const weatherService = new WeatherService(weather);

const clientService = new ClientService({
  dataDir,
  feedService,
  weatherService,
  udpPort,
});

const userService = new UserService({ dataDir });
const authService = new AuthService({ userService });
const loginGuardService = new LoginGuardService({ dataDir, ...loginGuard });
const smsVerifySender = smsAuth.enabled
  ? new AliyunSmsVerifySender(smsAuth)
  : null;
const smsAuthService = new SmsAuthService({
  enabled: smsAuth.enabled,
  codeTtlMinutes: smsAuth.codeTtlMinutes,
  sender: smsVerifySender,
});
const foodService = new FoodService({ dataDir });
const foodClientService = new FoodClientService({
  dataDir,
  foodService,
  authService,
});

if (userService.users.length === 0) {
  // eslint-disable-next-line no-console
  console.warn(
    'users.json has no users; copy data/users.json into DATA_DIR to enable login.'
  );
}

if (loginGuard.disabled) {
  // eslint-disable-next-line no-console
  console.warn(
    'login guard is disabled by LOGIN_GUARD_DISABLED; failed logins will not be blocked.'
  );
}

app.use(express.json());
app.use(
  '/api/auth',
  createAuthRouter({
    authService,
    loginGuardService,
    smsAuthService,
    userService,
  })
);
app.use('/api', createApiRouter({ feedService, clientService, authService }));
// 辅食客户端路由先于辅食路由挂载，避免后者的 router 级鉴权
// 先于客户端路由执行。
app.use(
  '/api',
  createFoodClientRouter({ foodClientService, authService })
);
app.use('/api', createFoodRouter({ foodService, authService }));

// 辅食图片与 bin 文件保存在数据目录中，容器重建后仍可通过数据卷保留。
app.use(
  '/static/foodimg',
  express.static(foodService.foodImageDir, {
    maxAge: '30d',
    immutable: true,
    fallthrough: false,
  })
);

// 登录页使用 jsencrypt 在浏览器端完成 RSA-OAEP 加密。
app.get('/vendor/jsencrypt.min.js', (req, res) => {
  res.sendFile(require.resolve('jsencrypt'), {
    headers: {
      'Cache-Control': 'public, max-age=86400',
    },
  });
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    next();
    return;
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error && error.type === 'entity.parse.failed') {
    res.status(400).json({
      code: 400,
      data: null,
      message: '请求体不是有效的 JSON',
    });
    return;
  }

  if (error && error.type === 'entity.too.large') {
    res.status(413).json({
      code: 413,
      data: null,
      message: '请求体过大',
    });
    return;
  }

  next(error);
});

async function bootstrap() {
  await weatherService.start();
  clientService.start();

  app.listen(port, () => {
    const trustProxyLabel =
      trustProxy === false ? 'disabled' : String(trustProxy);
    // eslint-disable-next-line no-console
    console.log(
      `feed-server started on http://localhost:${port} (trust proxy: ${trustProxyLabel})`
    );
  });
}

bootstrap().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('feed-server bootstrap error:', error.message);
  process.exit(1);
});
