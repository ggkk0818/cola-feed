(function () {
  'use strict';

  var AUTH_STORAGE_KEY = 'feedServerAuth';
  var SMS_REQUIRED_CODE = 20201;
  var TIMER_INTERVAL_MS = 250;

  var form = document.getElementById('loginForm');
  var title = document.getElementById('loginTitle');
  var credentialStep = document.getElementById('credentialStep');
  var smsStep = document.getElementById('smsStep');
  var userNameInput = document.getElementById('userName');
  var passwordInput = document.getElementById('password');
  var loginBtn = document.getElementById('loginBtn');
  var loginError = document.getElementById('loginError');

  var phoneDigitInputs = Array.prototype.slice.call(
    document.querySelectorAll('.phone-digit')
  );
  var phonePrefix = document.getElementById('phonePrefix');
  var phoneSuffix = document.getElementById('phoneSuffix');
  var sendCodeBtn = document.getElementById('sendCodeBtn');
  var codeSection = document.getElementById('codeSection');
  var smsCodeDigitInputs = Array.prototype.slice.call(
    document.querySelectorAll('.sms-code-digit')
  );
  var smsMeta = document.getElementById('smsMeta');
  var smsStatus = document.getElementById('smsStatus');
  var smsError = document.getElementById('smsError');
  var verifyBtn = document.getElementById('verifyBtn');
  var backToLoginBtn = document.getElementById('backToLoginBtn');

  var state = {
    step: 'credentials',
    credentialBusy: false,
    challengeId: '',
    maskedPhone: '',
    phoneCompletion: '',
    codeSent: false,
    sending: false,
    verifying: false,
    resendAt: 0,
    expiresAt: 0,
  };
  var tickTimer = null;

  function readStoredAuth() {
    try {
      var raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
      if (!raw) {
        return null;
      }

      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.token !== 'string' || !parsed.token) {
        return null;
      }

      return parsed;
    } catch (error) {
      return null;
    }
  }

  function clearStoredAuth() {
    try {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch (error) {
      // Ignore storage failures (private mode, disabled storage, ...).
    }
  }

  function getSafeNextPath() {
    var next = new URLSearchParams(window.location.search).get('next');
    if (
      !next ||
      next.charAt(0) !== '/' ||
      next.indexOf('//') === 0 ||
      next.indexOf('\\') !== -1 ||
      next.indexOf('/login') === 0 ||
      /[\u0000-\u001f]/.test(next)
    ) {
      return './';
    }

    return next;
  }

  function showCredentialError(message) {
    loginError.textContent = message;
    loginError.hidden = false;
  }

  function hideCredentialError() {
    loginError.hidden = true;
    loginError.textContent = '';
  }

  function showSmsError(message) {
    smsError.textContent = message;
    smsError.hidden = false;
  }

  function hideSmsError() {
    smsError.hidden = true;
    smsError.textContent = '';
  }

  function setSmsStatus(message) {
    smsStatus.textContent = message || '';
    smsStatus.hidden = !message;
  }

  function setCredentialBusy(isBusy) {
    state.credentialBusy = isBusy;
    loginBtn.disabled = isBusy;
    loginBtn.textContent = isBusy ? '登录中...' : '登录';
    form.setAttribute('aria-busy', isBusy ? 'true' : 'false');
  }

  function digitsOnly(value, maxLength) {
    return String(value || '')
      .replace(/\D/g, '')
      .slice(0, maxLength);
  }

  function clearDigitInputs(inputs) {
    for (var index = 0; index < inputs.length; index += 1) {
      inputs[index].value = '';
    }
  }

  function setDigitInputsDisabled(inputs, disabled) {
    for (var index = 0; index < inputs.length; index += 1) {
      inputs[index].disabled = disabled;
    }
  }

  function getDigitValue(inputs) {
    var value = '';
    for (var index = 0; index < inputs.length; index += 1) {
      value += inputs[index].value;
    }
    return value;
  }

  function focusDigit(inputs, index) {
    if (index < 0 || index >= inputs.length) {
      return;
    }

    var input = inputs[index];
    input.focus();
    if (typeof input.select === 'function') {
      input.select();
    }
  }

  function focusFirstEmptyDigit(inputs) {
    for (var index = 0; index < inputs.length; index += 1) {
      if (!inputs[index].value) {
        focusDigit(inputs, index);
        return;
      }
    }
    focusDigit(inputs, 0);
  }

  // 当前请求期间数字输入框被禁用，等 finally 恢复控件后再设置焦点。
  function focusDigitWhenReady(inputs, index) {
    window.setTimeout(function () {
      if (state.step === 'sms' && !state.sending && !state.verifying) {
        focusDigit(inputs, index);
      }
    }, 0);
  }

  function focusFirstEmptyDigitWhenReady(inputs) {
    for (var index = 0; index < inputs.length; index += 1) {
      if (!inputs[index].value) {
        focusDigitWhenReady(inputs, index);
        return;
      }
    }
    focusDigitWhenReady(inputs, 0);
  }

  /**
   * 从 startIndex 开始把一串数字分配到连续输入框。单个数字会触发焦点
   * 后移；粘贴/短信自动填充多位数字时会依次填满后续输入框。
   */
  function fillDigits(inputs, startIndex, value) {
    var digits = digitsOnly(value, inputs.length - startIndex);
    if (!digits) {
      return;
    }

    var position = startIndex;
    for (var offset = 0; offset < digits.length; offset += 1) {
      inputs[position].value = digits.charAt(offset);
      position += 1;
    }

    var focusIndex = position < inputs.length ? position : inputs.length - 1;
    focusDigit(inputs, focusIndex);
  }

  function handleDigitBeforeInput(inputs, index, event) {
    if (
      !event.inputType ||
      event.inputType.indexOf('insert') !== 0 ||
      event.inputType === 'insertCompositionText'
    ) {
      return;
    }

    var text = event.data;
    if (
      (text === null || text === undefined || text === '') &&
      event.dataTransfer &&
      typeof event.dataTransfer.getData === 'function'
    ) {
      text =
        event.dataTransfer.getData('text/plain') ||
        event.dataTransfer.getData('text');
    }

    // 删除操作交给 keydown/原生 input 事件处理。
    if (typeof text !== 'string' || text === '') {
      return;
    }

    event.preventDefault();
    var digits = digitsOnly(text, inputs.length - index);
    if (!digits) {
      return;
    }

    inputs[index].value = '';
    fillDigits(inputs, index, digits);
    hideSmsError();
  }

  function bindDigitInputs(inputs) {
    for (var index = 0; index < inputs.length; index += 1) {
      (function (currentIndex) {
        var input = inputs[currentIndex];

        input.addEventListener('focus', function () {
          input.select();
        });
        input.addEventListener('click', function () {
          input.select();
        });

        input.addEventListener('keydown', function (event) {
          if (event.key === 'Backspace') {
            if (input.value) {
              // 当前格有数字时保留原生的“清空当前格”行为。
              return;
            }

            event.preventDefault();
            if (currentIndex > 0) {
              inputs[currentIndex - 1].value = '';
              focusDigit(inputs, currentIndex - 1);
              hideSmsError();
            }
            return;
          }

          if (
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) === -1
          ) {
            return;
          }

          event.preventDefault();
          var targetIndex = currentIndex;
          if (event.key === 'ArrowLeft') {
            targetIndex = Math.max(0, currentIndex - 1);
          } else if (event.key === 'ArrowRight') {
            targetIndex = Math.min(inputs.length - 1, currentIndex + 1);
          } else if (event.key === 'Home') {
            targetIndex = 0;
          } else if (event.key === 'End') {
            targetIndex = inputs.length - 1;
          }
          focusDigit(inputs, targetIndex);
        });

        input.addEventListener('beforeinput', function (event) {
          handleDigitBeforeInput(inputs, currentIndex, event);
        });

        input.addEventListener('input', function () {
          var digits = digitsOnly(input.value, inputs.length - currentIndex);
          if (!digits) {
            input.value = '';
            hideSmsError();
            return;
          }

          // 某些移动端自动填充会绕过 maxlength=1，直接写入多位数字。
          // 这里作为 beforeinput 未覆盖场景的兜底，同样依次分配。
          input.value = '';
          fillDigits(inputs, currentIndex, digits);
          hideSmsError();
        });

        input.addEventListener('paste', function (event) {
          var clipboard = event.clipboardData || window.clipboardData;
          if (!clipboard || typeof clipboard.getData !== 'function') {
            return;
          }

          var pasted = clipboard.getData('text/plain') || clipboard.getData('text');
          var digits = digitsOnly(pasted, inputs.length - currentIndex);
          event.preventDefault();
          if (!digits) {
            return;
          }

          input.value = '';
          fillDigits(inputs, currentIndex, digits);
          hideSmsError();
        });
      })(index);
    }
  }

  function secondsUntil(deadline) {
    return Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  }

  function padTwo(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function formatCountdown(totalSeconds) {
    var minutes = Math.floor(totalSeconds / 60);
    var seconds = totalSeconds % 60;
    return padTwo(minutes) + ':' + padTwo(seconds);
  }

  function stopTickTimer() {
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function ensureTickTimer() {
    if (tickTimer === null) {
      tickTimer = window.setInterval(handleTick, TIMER_INTERVAL_MS);
    }
  }

  function handleTick() {
    if (state.step !== 'sms') {
      return;
    }

    if (
      state.codeSent &&
      state.expiresAt > 0 &&
      secondsUntil(state.expiresAt) === 0 &&
      !state.sending &&
      !state.verifying
    ) {
      resetToCredentials('验证码已过期，请重新登录。');
      return;
    }

    updateSmsUi();
  }

  function updateSmsUi() {
    var codeRemaining = secondsUntil(state.expiresAt);
    var resendRemaining = secondsUntil(state.resendAt);

    codeSection.hidden = !state.codeSent;
    setDigitInputsDisabled(
      phoneDigitInputs,
      state.sending || state.verifying || state.codeSent
    );
    setDigitInputsDisabled(
      smsCodeDigitInputs,
      state.sending || state.verifying || !state.codeSent
    );
    verifyBtn.hidden = !state.codeSent;
    verifyBtn.disabled =
      state.verifying || state.sending || !state.codeSent || codeRemaining <= 0;
    verifyBtn.textContent = state.verifying ? '验证中...' : '验证并登录';
    backToLoginBtn.disabled = state.sending || state.verifying;

    sendCodeBtn.disabled =
      state.sending || state.verifying || resendRemaining > 0;
    if (state.sending) {
      sendCodeBtn.textContent = '发送中...';
    } else if (resendRemaining > 0) {
      sendCodeBtn.textContent = state.codeSent
        ? '重新发送（' + resendRemaining + ' 秒）'
        : resendRemaining + ' 秒后可重试';
    } else {
      sendCodeBtn.textContent = state.codeSent ? '重新发送' : '发送验证码';
    }
    sendCodeBtn.className = state.codeSent
      ? 'login-btn login-btn-secondary'
      : 'login-btn';

    if (state.codeSent && codeRemaining > 0) {
      smsMeta.textContent =
        '验证码有效期剩余 ' + formatCountdown(codeRemaining);
    } else {
      smsMeta.textContent = '';
    }
  }

  function showSmsStep(data) {
    state.step = 'sms';
    state.challengeId = data.challengeId;
    state.maskedPhone = data.maskedPhone || '';
    state.phoneCompletion = '';
    state.codeSent = false;
    state.sending = false;
    state.verifying = false;
    state.resendAt = 0;
    state.expiresAt = 0;

    var match = /^(\d{3})\*{6}(\d{2})$/.exec(state.maskedPhone);
    phonePrefix.textContent = match ? match[1] : state.maskedPhone;
    phoneSuffix.textContent = match ? match[2] : '';
    clearDigitInputs(phoneDigitInputs);
    clearDigitInputs(smsCodeDigitInputs);
    codeSection.hidden = true;
    hideCredentialError();
    hideSmsError();
    setSmsStatus('');

    passwordInput.value = '';
    credentialStep.hidden = true;
    smsStep.hidden = false;
    // 顶部标题保持“登录”，步骤标题由卡片内的“短信验证”说明。
    title.textContent = '登录';
    updateSmsUi();
    ensureTickTimer();
    focusDigit(phoneDigitInputs, 0);
  }

  function resetToCredentials(message) {
    stopTickTimer();
    state.step = 'credentials';
    state.challengeId = '';
    state.maskedPhone = '';
    state.phoneCompletion = '';
    state.codeSent = false;
    state.sending = false;
    state.verifying = false;
    state.resendAt = 0;
    state.expiresAt = 0;

    clearDigitInputs(phoneDigitInputs);
    clearDigitInputs(smsCodeDigitInputs);
    codeSection.hidden = true;
    smsStep.hidden = true;
    credentialStep.hidden = false;
    title.textContent = '登录';
    hideSmsError();
    setSmsStatus('');
    hideCredentialError();
    if (message) {
      showCredentialError(message);
    }

    setCredentialBusy(false);
    updateSmsUi();
    if (userNameInput.value.trim()) {
      passwordInput.focus();
    } else {
      userNameInput.focus();
    }
  }

  function storeAuthAndRedirect(data) {
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(data));
    window.location.replace(getSafeNextPath());
  }

  function stripPemMarkers(content) {
    return String(content)
      .replace(/-----BEGIN [^-]+-----/g, '')
      .replace(/-----END [^-]+-----/g, '')
      .replace(/\s+/g, '');
  }

  function wrapPemBody(base64Body, type) {
    var lines = base64Body.match(/.{1,64}/g);

    if (!lines || lines.length === 0) {
      throw new Error('RSA 公钥格式无效。');
    }

    return (
      '-----BEGIN ' +
      type +
      '-----\n' +
      lines.join('\n') +
      '\n-----END ' +
      type +
      '-----'
    );
  }

  function normalizePublicKey(publicKey) {
    var body = stripPemMarkers(publicKey);

    if (!body) {
      throw new Error('RSA 公钥不能为空。');
    }

    return wrapPemBody(body, 'PUBLIC KEY');
  }

  // jsencrypt treats the input as a byte string; encode UTF-8 first so that
  // non-ASCII passwords survive the round trip.
  function stringToUtf8Binary(value) {
    if (typeof window.TextEncoder === 'function') {
      var bytes = new window.TextEncoder().encode(String(value));
      var binary = '';
      for (var index = 0; index < bytes.length; index += 1) {
        binary += String.fromCharCode(bytes[index]);
      }
      return binary;
    }

    return unescape(encodeURIComponent(String(value)));
  }

  function encryptPassword(publicKey, password) {
    if (typeof window.JSEncrypt !== 'function') {
      throw new Error('加密组件加载失败，请刷新页面后重试。');
    }

    var encryptor = new window.JSEncrypt();
    encryptor.setPublicKey(normalizePublicKey(publicKey));

    var encrypted =
      typeof encryptor.encryptOAEP === 'function'
        ? encryptor.encryptOAEP(stringToUtf8Binary(password))
        : false;

    if (!encrypted) {
      throw new Error('密码加密失败，请刷新页面后重试。');
    }

    return encrypted;
  }

  async function fetchPublicKey() {
    var response = await window.fetch('api/auth/public-key', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      throw new Error('获取加密公钥失败，请稍后重试。');
    }

    var payload = await response.json();
    var publicKey = payload && payload.data && payload.data.publicKey;
    if (typeof publicKey !== 'string' || !publicKey) {
      throw new Error('获取加密公钥失败，请稍后重试。');
    }

    return publicKey;
  }

  async function readJson(response) {
    return response.json().catch(function () {
      return {};
    });
  }

  async function handleCredentialLogin() {
    if (state.credentialBusy) {
      return;
    }

    hideCredentialError();

    var userName = userNameInput.value.trim();
    var password = passwordInput.value;

    if (!userName || !password) {
      showCredentialError('请输入用户名和密码。');
      return;
    }

    setCredentialBusy(true);

    try {
      var publicKey = await fetchPublicKey();
      var encryptedPassword = encryptPassword(publicKey, password);

      var response = await window.fetch('api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          userName: userName,
          password: encryptedPassword,
        }),
      });
      var payload = await readJson(response);

      if (
        response.status === 202 &&
        payload &&
        payload.code === SMS_REQUIRED_CODE &&
        payload.data &&
        payload.data.twoFactorRequired === true &&
        typeof payload.data.challengeId === 'string'
      ) {
        showSmsStep(payload.data);
        return;
      }

      if (
        response.ok &&
        payload &&
        payload.code === 200 &&
        payload.data &&
        payload.data.token
      ) {
        storeAuthAndRedirect(payload.data);
        return;
      }

      throw new Error((payload && payload.message) || '用户名或密码错误。');
    } catch (error) {
      showCredentialError(
        error && error.message ? error.message : '登录失败，请稍后重试。'
      );
      passwordInput.value = '';
      passwordInput.focus();
    } finally {
      setCredentialBusy(false);
    }
  }

  function handleSmsFailure(payload, status, context) {
    var data = (payload && payload.data) || {};
    var reason = data.reason || '';
    var message = (payload && payload.message) || '操作失败，请稍后重试。';
    var retryAfterSeconds = Number(data.retryAfterSeconds);

    if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
      state.resendAt = Math.max(
        state.resendAt,
        Date.now() + retryAfterSeconds * 1000
      );
    }

    if (
      reason === 'SMS_PHONE_MISMATCH' ||
      reason === 'SMS_PHONE_COMPLETION_INVALID'
    ) {
      if (reason === 'SMS_PHONE_MISMATCH') {
        state.codeSent = false;
        state.expiresAt = 0;
        state.phoneCompletion = '';
      }
      showSmsError(message + '。');
      updateSmsUi();
      focusFirstEmptyDigitWhenReady(phoneDigitInputs);
      return;
    }

    if (reason === 'SMS_CODE_FORMAT_INVALID') {
      showSmsError(message + '。');
      updateSmsUi();
      focusFirstEmptyDigitWhenReady(smsCodeDigitInputs);
      return;
    }

    if (reason === 'SMS_CODE_INVALID') {
      var suffix =
        Number.isInteger(data.remainingAttempts)
          ? '，还可尝试 ' + data.remainingAttempts + ' 次。'
          : '。';
      showSmsError(message + suffix);
      clearDigitInputs(smsCodeDigitInputs);
      updateSmsUi();
      focusDigitWhenReady(smsCodeDigitInputs, 0);
      return;
    }

    if (reason === 'SMS_SEND_FAILED') {
      // 供应商明确拒绝时旧验证码也已经作废，不能继续展示验证码输入。
      state.codeSent = false;
      state.expiresAt = 0;
      showSmsError(
        message +
          (retryAfterSeconds > 0
            ? '，请在 ' + retryAfterSeconds + ' 秒后重试。'
            : '。')
      );
      updateSmsUi();
      return;
    }

    if (reason === 'SMS_SEND_RATE_LIMITED') {
      showSmsError(message + '。');
      updateSmsUi();
      return;
    }

    if (
      reason === 'SMS_AUTH_PAUSED' ||
      reason === 'SMS_CHALLENGE_INVALID' ||
      reason === 'SMS_CODE_EXPIRED' ||
      reason === 'SMS_CODE_DESTROYED' ||
      reason === 'SMS_USER_UNAVAILABLE' ||
      reason === 'SMS_AUTH_DISABLED' ||
      data.restartRequired === true
    ) {
      resetToCredentials(message);
      return;
    }

    if (status === 429 && data.scope) {
      showSmsError(message);
      updateSmsUi();
      return;
    }

    if (context === 'send' && status >= 500) {
      // 服务端可能已经占用发送额度；避免用户点击后立即再次请求。
      state.codeSent = false;
      state.expiresAt = 0;
      state.resendAt = Math.max(state.resendAt, Date.now() + 60 * 1000);
    } else if (context === 'verify' && status >= 500) {
      showSmsError(message + '。');
      updateSmsUi();
      return;
    }

    showSmsError(message);
    updateSmsUi();
  }

  async function handleSendCode() {
    if (state.step !== 'sms' || state.sending || state.verifying) {
      return;
    }

    hideSmsError();
    setSmsStatus('');

    var completion = state.codeSent
      ? state.phoneCompletion
      : getDigitValue(phoneDigitInputs);

    if (!/^\d{6}$/.test(completion)) {
      showSmsError('请输入手机号中缺少的 6 位数字。');
      focusFirstEmptyDigit(phoneDigitInputs);
      return;
    }

    state.phoneCompletion = completion;
    state.sending = true;
    updateSmsUi();

    try {
      var response = await window.fetch('api/auth/sms/send-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          challengeId: state.challengeId,
          phoneCompletion: completion,
        }),
      });
      var payload = await readJson(response);
      var data = (payload && payload.data) || {};

      if (
        response.ok &&
        payload &&
        payload.code === 200 &&
        Number.isFinite(Number(data.expiresInSeconds))
      ) {
        state.codeSent = true;
        state.expiresAt =
          Date.now() + Math.max(0, Number(data.expiresInSeconds)) * 1000;
        state.resendAt =
          Date.now() + Math.max(0, Number(data.retryAfterSeconds) || 0) * 1000;
        clearDigitInputs(smsCodeDigitInputs);
        setSmsStatus(
          data.deliveryUnknown
            ? '短信服务响应超时，请检查是否收到验证码，不要立即重复发送。'
            : '验证码已发送，请查收。'
        );
        focusDigitWhenReady(smsCodeDigitInputs, 0);
        return;
      }

      handleSmsFailure(payload, response.status, 'send');
    } catch (error) {
      // 浏览器未收到服务端响应时，短信可能已经发出；此时显示验证码输入，
      // 但先锁定重发 60 秒，避免重复调用。
      state.codeSent = true;
      state.expiresAt = Date.now() + 5 * 60 * 1000;
      state.resendAt = Date.now() + 60 * 1000;
      setSmsStatus(
        '网络异常，发送结果未知，请检查是否收到短信；不要立即重复发送。'
      );
      focusDigitWhenReady(smsCodeDigitInputs, 0);
    } finally {
      state.sending = false;
      updateSmsUi();
    }
  }

  async function handleVerify() {
    if (
      state.step !== 'sms' ||
      state.sending ||
      state.verifying ||
      !state.codeSent
    ) {
      return;
    }

    hideSmsError();
    var code = getDigitValue(smsCodeDigitInputs);

    if (!/^\d{4}$/.test(code)) {
      showSmsError('请输入 4 位数字验证码。');
      focusFirstEmptyDigit(smsCodeDigitInputs);
      return;
    }

    state.verifying = true;
    updateSmsUi();

    try {
      var response = await window.fetch('api/auth/sms/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          challengeId: state.challengeId,
          code: code,
        }),
      });
      var payload = await readJson(response);

      if (
        response.ok &&
        payload &&
        payload.code === 200 &&
        payload.data &&
        payload.data.token
      ) {
        storeAuthAndRedirect(payload.data);
        return;
      }

      if (payload && payload.data) {
        handleSmsFailure(payload, response.status, 'verify');
        return;
      }

      throw new Error((payload && payload.message) || '验证码认证失败，请稍后重试。');
    } catch (error) {
      showSmsError(
        error && error.message
          ? error.message
          : '网络异常，未能完成验证，请稍后重试。'
      );
    } finally {
      if (state.step === 'sms') {
        state.verifying = false;
        updateSmsUi();
      }
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();

    if (state.step === 'sms') {
      if (state.codeSent) {
        await handleVerify();
      } else {
        await handleSendCode();
      }
      return;
    }

    await handleCredentialLogin();
  }

  async function redirectIfAuthenticated() {
    var auth = readStoredAuth();
    if (!auth) {
      return false;
    }

    try {
      var response = await window.fetch('api/auth/me', {
        cache: 'no-store',
        headers: {
          Authorization: 'Bearer ' + auth.token,
          Accept: 'application/json',
        },
      });

      if (response.status === 401) {
        clearStoredAuth();
        return false;
      }

      if (response.ok) {
        window.location.replace(getSafeNextPath());
        return true;
      }
    } catch (error) {
      // Keep the stored token and let the user try logging in again.
    }

    return false;
  }

  async function init() {
    var redirected = await redirectIfAuthenticated();
    if (redirected) {
      return;
    }

    form.addEventListener('submit', handleSubmit);
    userNameInput.addEventListener('input', hideCredentialError);
    passwordInput.addEventListener('input', hideCredentialError);
    bindDigitInputs(phoneDigitInputs);
    bindDigitInputs(smsCodeDigitInputs);
    sendCodeBtn.addEventListener('click', handleSendCode);
    backToLoginBtn.addEventListener('click', function () {
      resetToCredentials('');
    });
    userNameInput.focus();
  }

  init();
})();
