(() => {
  const schoolDomain = 'dshs.kr';
  const schoolEmail = /^[^@\s]+@dshs\.kr$/i;
  const sessionKey = 'oryang-school-google-session';
  const agreementKey = 'oryang-owner-agreement-google-v1';
  const pendingAgreementKey = 'oryang-owner-agreement-pending';
  const login = document.querySelector('#login');
  const board = document.querySelector('#member-board');
  const actions = document.querySelector('#member-actions');
  const form = document.querySelector('#login-form');
  const agreement = document.querySelector('#owner-agreement');
  const googleButton = document.querySelector('#google-login');
  const signOut = document.querySelector('#sign-out');
  const status = document.querySelector('#login-status');
  let client;
  let busy = true;
  let sessionVersion = 0;
  let boardUserId = null;

  function setBusy(value) {
    busy = value;
    googleButton.disabled = busy || !client || !agreement.checked;
  }

  function setStatus(message = '') {
    status.textContent = message;
    status.hidden = !message;
  }

  function showBoard(userId = null) {
    if (boardUserId === userId) return;
    boardUserId = userId;
    login.hidden = Boolean(userId);
    board.hidden = !userId;
    actions.hidden = !userId;
    window.dispatchEvent(new CustomEvent('oryang:board-access', {
      detail: userId ? { client, userId } : null,
    }));
  }

  function isSchoolUser(user) {
    return schoolEmail.test(user?.email ?? '')
      && Boolean(user.email_confirmed_at)
      && Boolean(user.app_metadata?.providers?.includes('google'))
      && !user.is_anonymous;
  }

  async function clearLogin(message) {
    sessionVersion++;
    showBoard();
    form.reset();
    setBusy(true);
    setStatus(message);
    try {
      await client.auth.signOut({ scope: 'local' });
    } catch {
      // Also clear this browser when the service cannot be reached.
    } finally {
      localStorage.removeItem(sessionKey);
      localStorage.removeItem(agreementKey);
      sessionStorage.removeItem(pendingAgreementKey);
      setBusy(false);
    }
  }

  async function restoreSession(session, version) {
    if (version !== sessionVersion) return;
    if (!session) {
      showBoard();
      setBusy(false);
      return;
    }

    const results = await Promise.all([
      client.auth.getUser(session.access_token),
      client.auth.getClaims(session.access_token),
    ]);
    if (version !== sessionVersion) return;
    const [{ data: userData, error: userError }, { data: claimData, error: claimError }] = results;
    if (userError || claimError) throw userError ?? claimError;

    const user = userData.user;
    const googleLogin = claimData?.claims?.amr?.some((entry) => entry.method === 'oauth');
    if (!isSchoolUser(user) || !googleLogin) {
      await clearLogin('@dshs.kr 학교 Google 계정만 사용할 수 있어요.');
      return;
    }
    // The checkbox was confirmed in this tab just before going to Google.
    if (sessionStorage.getItem(pendingAgreementKey)) {
      localStorage.setItem(agreementKey, user.id);
      sessionStorage.removeItem(pendingAgreementKey);
    }
    if (localStorage.getItem(agreementKey) !== user.id) {
      await clearLogin('필수 항목을 체크하고 다시 로그인해 주세요.');
      return;
    }
    setStatus();
    showBoard(user.id);
    setBusy(false);
  }

  // Read what Google/Supabase returned, and drop errors from the address bar.
  function readLoginReturn() {
    const url = new URL(location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    const get = (name) => url.searchParams.get(name) ?? hash.get(name);
    const result = {
      code: url.searchParams.has('code'),
      error: get('error'),
      description: get('error_description') ?? '',
    };
    if (result.error) {
      sessionStorage.removeItem(pendingAgreementKey);
      history.replaceState(null, '', url.pathname);
    }
    return result;
  }

  function returnMessage({ error, description }) {
    if (description.includes('@' + schoolDomain)) return '@dshs.kr 학교 Google 계정만 사용할 수 있어요.';
    if (error === 'access_denied') return 'Google 로그인을 취소했거나 허용되지 않은 계정이에요.';
    return 'Google 로그인을 마치지 못했어요. 다시 시도해 주세요.';
  }

  async function initialize() {
    const { supabaseUrl, supabasePublishableKey } = window.oryangAuthConfig ?? {};
    if (!supabaseUrl || !supabasePublishableKey) {
      setStatus('학교 Google 로그인 연결 설정이 필요해요.');
      return;
    }
    if (location.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(location.hostname)) {
      setStatus('index.html을 직접 열면 로그인할 수 없어요. 같은 폴더의 "사이트 열기.bat"을 더블클릭해 주세요.');
      return;
    }

    const loginReturn = readLoginReturn();
    try {
      const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.90.1/+esm');
      client = createClient(supabaseUrl, supabasePublishableKey, {
        auth: {
          flowType: 'pkce',
          storageKey: sessionKey,
          storage: localStorage,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      });
      setStatus(loginReturn.error ? returnMessage(loginReturn) : '');
      client.auth.onAuthStateChange((event, session) => {
        if (event === 'INITIAL_SESSION' && loginReturn.code && !session) {
          sessionStorage.removeItem(pendingAgreementKey);
          history.replaceState(null, '', location.pathname);
          setStatus('Google 로그인을 마치지 못했어요. 다시 시도해 주세요.');
        }
        const version = ++sessionVersion;
        setTimeout(() => {
          restoreSession(session, version).catch(() => {
            if (version !== sessionVersion) return;
            showBoard();
            setBusy(false);
            setStatus('이전 로그인 상태를 확인하지 못했어요. 새로고침하거나 다시 로그인해 주세요.');
          });
        }, 0);
      });
    } catch {
      setStatus('Google 로그인을 불러오지 못했어요. 새로고침해 주세요.');
    }
  }

  agreement.addEventListener('change', () => setBusy(busy));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!client || busy || !agreement.checked) return;
    setBusy(true);
    setStatus('Google 로그인 화면으로 이동하고 있어요.');
    sessionStorage.setItem(pendingAgreementKey, '1');
    try {
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: location.origin + location.pathname,
          // hd only narrows the account chooser. The server enforces the domain.
          queryParams: { hd: schoolDomain, prompt: 'select_account' },
        },
      });
      if (error) throw error;
    } catch {
      sessionStorage.removeItem(pendingAgreementKey);
      setBusy(false);
      setStatus('Google 로그인을 시작하지 못했어요. 다시 시도해 주세요.');
    }
  });
  // Coming back with the browser's Back button restores the page as it was left.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || !client || boardUserId) return;
    sessionStorage.removeItem(pendingAgreementKey);
    setStatus();
    setBusy(false);
  });
  signOut.addEventListener('click', async () => {
    await clearLogin('로그아웃했어요.');
    document.querySelector('#login-title').focus();
  });

  initialize();
})();
