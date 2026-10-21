(() => {
  "use strict";

  const POLL_INTERVAL_MS = 4000;
  const WAITING_TIMEOUT_MS = 30 * 60 * 1000; // 30分でポーリングをあきらめる（メールの確認期限30分と合わせる）
  const ASK_POLL_INTERVAL_MS = 3000;
  const CONTINUE_MARK = "この先を知りたければ「次を」とだけ送ってください。";

  // 携帯では、メールアプリへ移ると元のタブが休止・破棄されることがある。
  // sessionStorage だけだと消えるため、localStorage にも持つ（2026-10-21、携帯で途中で切れる対策）。
  const store = {
    get(k) { try { return localStorage.getItem(k) || sessionStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} try { sessionStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} try { sessionStorage.removeItem(k); } catch (e) {} },
  };

  // 通信が固まったまま戻ってこない（携帯の回線切替・画面オフ復帰）ことへの備え：1回ごとに時間を区切る。
  function fetchT(url, opts, ms) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms || 25000);
    return fetch(url, Object.assign({ cache: "no-store", signal: ctrl.signal }, opts || {}))
      .finally(() => clearTimeout(t));
  }

  const screens = {
    email: document.getElementById("screen-email"),
    waiting: document.getElementById("screen-waiting"),
    question: document.getElementById("screen-question"),
  };

  function showScreen(name) {
    Object.values(screens).forEach((el) => el.classList.remove("active"));
    screens[name].classList.add("active");
    if (name === "question") {
      // Renderが休止していたら、ここで早めに起こしておく（結果は待たない）。
      fetch("/api/warm").catch(() => {});
    }
  }

  function showError(el, msg) {
    el.textContent = msg;
    el.style.display = msg ? "block" : "none";
  }

  // ---------- 画面1: メールアドレス入力 ----------
  const emailInput = document.getElementById("email-input");
  const emailErr = document.getElementById("email-err");
  const emailSubmit = document.getElementById("email-submit");

  emailSubmit.addEventListener("click", async () => {
    const email = emailInput.value.trim();
    showError(emailErr, "");
    if (!email || !email.includes("@")) {
      showError(emailErr, "メールアドレスを入力してください。");
      return;
    }
    emailSubmit.disabled = true;
    try {
      const res = await fetch("/api/request-access", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        showError(emailErr, d.error || "送信に失敗しました。時間をおいてもう一度お試しください。");
        return;
      }
      const data = await res.json();
      store.set("qa_session_id", data.sessionId);
      showScreen("waiting");
      startWaitingPoll(data.sessionId);
    } catch (e) {
      showError(emailErr, "通信に失敗しました。時間をおいてもう一度お試しください。");
    } finally {
      emailSubmit.disabled = false;
    }
  });

  // ---------- 画面2: 確認待ち ----------
  const waitingStatus = document.getElementById("waiting-status");
  const waitingBack = document.getElementById("waiting-back");
  let waitingTimer = null;

  function stopWaitingPoll() {
    if (waitingTimer) { clearInterval(waitingTimer); waitingTimer = null; }
  }

  waitingBack.addEventListener("click", () => {
    stopWaitingPoll();
    store.del("qa_session_id");
    emailInput.value = "";
    showScreen("email");
  });

  let waitingSid = null;
  let waitingStartedAt = 0;

  // 1回分の確認。確認済みなら質問画面へ。pending なら何もしない（次を待つ）。
  async function checkWaitingOnce() {
    if (!waitingSid) return;
    if (Date.now() - waitingStartedAt > WAITING_TIMEOUT_MS) {
      stopWaitingPoll();
      waitingStatus.textContent =
        "確認が取れませんでした。メールが届いていないか、時間が経ちすぎています。もう一度お試しください。";
      return;
    }
    try {
      const res = await fetchT(`/api/session-status?sessionId=${encodeURIComponent(waitingSid)}`, {}, 15000);
      const data = await res.json();
      if (data.status === "confirmed") {
        stopWaitingPoll();
        showScreen("question");
        restoreAskState();
      } else if (data.status === "denied") {
        stopWaitingPoll();
        waitingStatus.textContent = "メールで「いいえ」が選ばれました。ご本人でない場合は、このままお待ちいただく必要はありません。";
      } else if (data.status === "expired" || data.status === "not_found") {
        stopWaitingPoll();
        store.del("qa_session_id");
        waitingStatus.textContent = "確認の期限が切れました。もう一度、最初からお試しください。";
      }
      // status === "pending" のときは、そのまま待つ
    } catch (e) {
      // 通信エラーは無視して次のポーリングを待つ
    }
  }

  function startWaitingPoll(sessionId) {
    waitingSid = sessionId;
    waitingStartedAt = Date.now();
    waitingStatus.textContent = "確認をお待ちしています…";
    stopWaitingPoll();
    waitingTimer = setInterval(checkWaitingOnce, POLL_INTERVAL_MS);
    checkWaitingOnce();
  }

  // ページを開き直したとき、すでに確認済みなら質問画面へ、確認待ちなら再開する。
  // （携帯では、メールアプリから戻ると、タブが作り直されていることがある）
  (async function resumeSession() {
    const sid = store.get("qa_session_id");
    if (!sid) return;
    try {
      const res = await fetchT(`/api/session-status?sessionId=${encodeURIComponent(sid)}`, {}, 15000);
      const data = await res.json();
      if (data.status === "confirmed") {
        showScreen("question");
        restoreAskState();
      } else if (data.status === "pending") {
        showScreen("waiting");
        startWaitingPoll(sid);
      } else {
        store.del("qa_session_id");
      }
    } catch (e) {
      // 通信が不安定なときは、確認待ち画面で再試行させる
      showScreen("waiting");
      startWaitingPoll(sid);
    }
  })();

  // 画面に戻ってきたら、待たずにすぐ確認する（携帯は画面オフ・アプリ切替でタイマーが止まる）。
  function onReturn() {
    if (document.visibilityState === "hidden") return;
    if (waitingTimer) checkWaitingOnce();
    if (pendingAskId) { askPollNow(); }
  }
  document.addEventListener("visibilitychange", onReturn);
  window.addEventListener("pageshow", onReturn);
  window.addEventListener("focus", onReturn);
  window.addEventListener("online", onReturn);

  // ---------- 画面3: 質問応答 ----------
  const questionInput = document.getElementById("question-input");
  const askErr = document.getElementById("ask-err");
  const askSend = document.getElementById("ask-send");
  const askClear = document.getElementById("ask-clear");
  const askEnd = document.getElementById("ask-end");
  const answerBox = document.getElementById("answer-box");

  // 回答待ち・直近の回答を覚えておく（携帯でタブが作り直されても、回答に戻れるように）
  let pendingAskId = null;
  let askTimer = null;
  function clearAskState() {
    pendingAskId = null;
    if (askTimer) { clearTimeout(askTimer); askTimer = null; }
    store.del("qa_pending_ask");
    store.del("qa_last_answer");
  }

  askClear.addEventListener("click", () => {
    clearAskState();
    questionInput.value = "";
    answerBox.innerHTML = "";
    showError(askErr, "");
  });

  askEnd.addEventListener("click", async () => {
    const sid = store.get("qa_session_id");
    if (sid) {
      try {
        await fetch("/api/end-session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId: sid }),
        });
      } catch (e) { /* 失敗しても画面は戻す */ }
    }
    store.del("qa_session_id");
    clearAskState();
    questionInput.value = "";
    answerBox.innerHTML = "";
    emailInput.value = "";
    showError(askErr, "");
    showScreen("email");
  });

  function sendQuestion(question) {
    const sid = store.get("qa_session_id");
    showError(askErr, "");
    if (!sid) {
      showError(askErr, "セッションが切れています。最初からやり直してください。");
      return;
    }
    if (!question) {
      showError(askErr, "質問を入力してください。");
      return;
    }
    askSend.disabled = true;
    answerBox.innerHTML = '<p class="loading"><span class="spinner" aria-hidden="true"></span>考えています…（休止からの再開で1分ほどかかることがあります。長くても数分お待ちください）</p>';
    store.del("qa_last_answer");
    fetchT("/api/ask", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: sid, question }),
    }, 30000)
      .then(async (res) => {
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          answerBox.innerHTML = "";
          showError(askErr, d.error || "送信に失敗しました。");
          askSend.disabled = false;
          return;
        }
        const data = await res.json();
        pendingAskId = data.askId;
        store.set("qa_pending_ask", data.askId);
        pollAskResult(data.askId);
      })
      .catch(() => {
        answerBox.innerHTML = "";
        showError(askErr, "通信に失敗しました。時間をおいてもう一度お試しください。");
        askSend.disabled = false;
      });
  }

  askSend.addEventListener("click", () => {
    sendQuestion(questionInput.value.trim());
  });

  function renderAnswer(text) {
    store.set("qa_last_answer", text);
    answerBox.innerHTML = "";
    const div = document.createElement("div");
    div.className = "answer";
    div.textContent = text;
    answerBox.appendChild(div);

    if (text.includes(CONTINUE_MARK)) {
      const btn = document.createElement("button");
      btn.className = "primary continue-btn";
      btn.textContent = "続きを見る（次を）";
      btn.addEventListener("click", () => sendQuestion("次を"));
      answerBox.appendChild(btn);
    }
  }

  function pollAskResult(askId) {
    pendingAskId = askId;
    if (askTimer) { clearTimeout(askTimer); askTimer = null; }
    askPollNow();
  }

  let askInFlight = false;
  // 前回の結果を見てから次を予約する（重なって連打しないため）。画面に戻ったときは、待たずに今すぐ。
  function askPollNow() {
    if (!pendingAskId || askInFlight) return;
    askInFlight = true;
    if (askTimer) { clearTimeout(askTimer); askTimer = null; }
    const askId = pendingAskId;
    fetchT(`/api/ask-status?askId=${encodeURIComponent(askId)}`, {}, 25000)
      .then((res) => res.json())
      .then((data) => {
        askInFlight = false;
        if (askId !== pendingAskId) return;
        if (data.status === "done") {
          pendingAskId = null; store.del("qa_pending_ask");
          renderAnswer(data.answer);
          askSend.disabled = false;
        } else if (data.status === "error") {
          pendingAskId = null; store.del("qa_pending_ask");
          answerBox.innerHTML = "";
          showError(askErr, data.error || "回答の生成に失敗しました。");
          askSend.disabled = false;
        } else if (data.status === "not_found") {
          pendingAskId = null; store.del("qa_pending_ask");
          answerBox.innerHTML = "";
          showError(askErr, "回答が見つかりませんでした。もう一度お試しください。");
          askSend.disabled = false;
        } else {
          // "processing" はそのまま待って、次のポーリングを予約する
          askTimer = setTimeout(askPollNow, ASK_POLL_INTERVAL_MS);
        }
      })
      .catch(() => {
        // 通信エラー（携帯の回線切替など）は無視して次のポーリングを予約する
        askInFlight = false;
        askTimer = setTimeout(askPollNow, ASK_POLL_INTERVAL_MS);
      });
  }

  // 質問画面に入ったとき：回答待ちが残っていれば続きを待ち、直近の回答があれば再表示する。
  function restoreAskState() {
    const pend = store.get("qa_pending_ask");
    const last = store.get("qa_last_answer");
    if (pend && !pendingAskId) {
      askSend.disabled = true;
      answerBox.innerHTML = '<p class="loading"><span class="spinner" aria-hidden="true"></span>回答を待っています…（画面を閉じずにお待ちください）</p>';
      pollAskResult(pend);
    } else if (last && !answerBox.firstChild) {
      renderAnswer(last);
    }
  }
})();
