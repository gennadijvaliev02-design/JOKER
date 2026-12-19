(() => {
  "use strict";

  if (window.__JOKER_YANDEX_BRIDGE__) return;
  window.__JOKER_YANDEX_BRIDGE__ = true;

  const isYandexBuild = document.documentElement.dataset.platform === "yandex"
    || typeof window.YaGames !== "undefined";

  const RU_LANGS = new Set(["ru", "be", "kk", "uk", "uz"]);

  let ysdk = null;
  let sdkReady = false;
  let loadingReadySent = false;
  let gameplayActive = false;
  let platformPaused = false;
  let tabHidden = Boolean(document.hidden);
  let audioSuspendedByPlatform = false;
  let manualPauseBeforePlatform = false;

  const statusLog = [];
  function record(eventName, detail) {
    statusLog.push({ at: Date.now(), event: eventName, detail });
    if (statusLog.length > 40) statusLog.shift();
  }

  function isMatchRunning() {
    const s = window.jokerState;
    return Boolean(s && s.started && s.phase !== "idle" && s.phase !== "finished");
  }

  function isAnyBlockingOverlayOpen() {
    const startScreen = document.getElementById("start-screen");
    if (startScreen && !startScreen.classList.contains("is-hidden")) return true;

    const gameDialog = document.getElementById("game-dialog");
    if (gameDialog && !gameDialog.hidden) return true;

    const scoreSheet = document.getElementById("score-sheet");
    if (scoreSheet && !scoreSheet.hidden) return true;

    const rulesCard = document.getElementById("rules-card");
    if (rulesCard && !rulesCard.hidden) return true;

    if (window.JokerSettings?.isOpen?.()) return true;

    const diffOverlay = document.querySelector(".difficulty-overlay.is-open, .difficulty-overlay:not([hidden])");
    if (diffOverlay && !diffOverlay.hidden) return true;

    return false;
  }

  function shouldGameplayBeActive() {
    return !platformPaused && !tabHidden && isMatchRunning() && !isAnyBlockingOverlayOpen();
  }

  function syncGameplayState(reason = "sync") {
    const desired = shouldGameplayBeActive();
    if (desired === gameplayActive) return;

    gameplayActive = desired;
    const api = ysdk?.features?.GameplayAPI;
    if (!api) {
      record(desired ? "gameplay-start-local" : "gameplay-stop-local", reason);
      return;
    }

    try {
      if (desired) {
        api.start?.();
        record("gameplay-start", reason);
      } else {
        api.stop?.();
        record("gameplay-stop", reason);
      }
    } catch (error) {
      record("gameplay-error", String(error));
    }
  }

  function updateAudioMuteState(reason) {
    const shouldMute = platformPaused || tabHidden;
    window.__JOKER_YANDEX_MUTED__ = shouldMute;

    const ctx = window.jokerState?.audioContext;
    if (!ctx || ctx.state === "closed") return;

    if (shouldMute) {
      if (ctx.state === "running") {
        audioSuspendedByPlatform = true;
        ctx.suspend?.().catch(() => {});
        record("audio-suspend", reason);
      }
      return;
    }

    if (audioSuspendedByPlatform) {
      audioSuspendedByPlatform = false;
      if (window.JokerSettings?.isSoundEnabled?.() !== false) {
        ctx.resume?.().catch(() => {});
        record("audio-resume", reason);
      }
    }
  }

  function handlePlatformPause(source) {
    if (platformPaused) return;
    manualPauseBeforePlatform = isAnyBlockingOverlayOpen();
    platformPaused = true;
    gameplayActive = false;
    updateAudioMuteState(source);
    record("platform-pause", { source, manualPauseBeforePlatform });
  }

  function handlePlatformResume(source) {
    if (!platformPaused) return;
    platformPaused = false;
    updateAudioMuteState(source);
    record("platform-resume", { source, manualPauseBeforePlatform });
    if (!manualPauseBeforePlatform) {
      syncGameplayState(source);
    }
    manualPauseBeforePlatform = false;
  }

  function mapYandexLang(rawLang) {
    const code = String(rawLang || "").trim().toLowerCase().slice(0, 2);
    if (!code) return null;
    return RU_LANGS.has(code) ? "ru" : "en";
  }

  function syncYandexLanguage() {
    const raw = ysdk?.environment?.i18n?.lang;
    const mapped = mapYandexLang(raw);
    if (!mapped) return;

    if (typeof window.JokerI18n?.setLanguage === "function") {
      window.JokerI18n.setLanguage(mapped);
      record("lang-sync", { raw, mapped });
    }
  }

  function sendLoadingReady() {
    if (loadingReadySent || !ysdk) return;
    loadingReadySent = true;
    try {
      ysdk.features?.LoadingAPI?.ready?.();
      record("loading-ready", "sent");
    } catch (error) {
      record("loading-ready-error", String(error));
    }
  }

  async function waitForInitialAssets() {
    if (document.readyState === "loading") {
      await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    }

    const preloadPromise = typeof window.JokerCardPreload?.ensureReady === "function"
      ? window.JokerCardPreload.ensureReady({ showProgress: false }).catch(() => false)
      : Promise.resolve(true);

    const timeoutPromise = new Promise((resolve) => window.setTimeout(resolve, 3500));
    await Promise.race([preloadPromise, timeoutPromise]);
  }

  async function initYandexSdk() {
    if (typeof window.YaGames?.init !== "function") {
      record("sdk-absent", "offline-or-android");
      return;
    }

    try {
      ysdk = await window.YaGames.init();
      window.ysdk = ysdk;
      sdkReady = true;
      record("sdk-init", "ok");

      syncYandexLanguage();

      if (typeof ysdk.on === "function") {
        ysdk.on("game_api_pause", () => handlePlatformPause("game_api_pause"));
        ysdk.on("game_api_resume", () => handlePlatformResume("game_api_resume"));
      }

      await waitForInitialAssets();
      sendLoadingReady();
      syncGameplayState("after-sdk-init");
    } catch (error) {
      record("sdk-init-error", String(error));
    }
  }

  function installYandexUxGuards() {
    document.documentElement.classList.add("is-yandex-games");
    if (document.body) {
      document.body.classList.add("is-yandex-games");
    } else {
      document.addEventListener("DOMContentLoaded", () => {
        document.body?.classList.add("is-yandex-games");
      }, { once: true });
    }

    document.addEventListener("contextmenu", (event) => {
      if (event.target?.closest?.("input, textarea")) return;
      event.preventDefault();
    });

    document.addEventListener("dragstart", (event) => {
      if (event.target?.closest?.("input, textarea")) return;
      event.preventDefault();
    });

    // Prevent accidental scroll with Space / Arrow keys inside desktop iframe.
    window.addEventListener("keydown", (event) => {
      if (event.target?.closest?.("input, textarea")) return;
      if (event.code === "Space" || event.code === "ArrowUp" || event.code === "ArrowDown") {
        event.preventDefault();
      }
    });
  }

  function installLifecycleHooks() {
    document.addEventListener("visibilitychange", () => {
      tabHidden = Boolean(document.hidden);
      updateAudioMuteState("visibilitychange");
      syncGameplayState("visibilitychange");
    });

    window.addEventListener("blur", () => {
      if (!isYandexBuild) return;
      tabHidden = true;
      updateAudioMuteState("window-blur");
      syncGameplayState("window-blur");
    });

    window.addEventListener("focus", () => {
      if (!isYandexBuild) return;
      tabHidden = Boolean(document.hidden);
      updateAudioMuteState("window-focus");
      syncGameplayState("window-focus");
    });

    const wrapGlobal = (name, reason) => {
      const fn = window[name];
      if (typeof fn !== "function" || fn.__jokerYandexWrapped) return;
      const wrapped = function yandexLifecycleWrapper(...args) {
        const result = fn.apply(this, args);
        window.setTimeout(() => syncGameplayState(reason), 0);
        return result;
      };
      wrapped.__jokerYandexWrapped = true;
      window[name] = wrapped;
    };

    wrapGlobal("startGame", "startGame");
    wrapGlobal("goToMainMenu", "goToMainMenu");
    wrapGlobal("showExitDialog", "showExitDialog");
    wrapGlobal("showEndGameDialog", "showEndGameDialog");
    wrapGlobal("finishMatch", "finishMatch");

    document.addEventListener("click", (event) => {
      if (event.target?.closest?.("#score-button, #score-close, #game-dialog button, [data-settings-close], [data-settings-done], #settings-button, #table-menu")) {
        window.setTimeout(() => syncGameplayState("ui-click"), 20);
      }
    }, true);

    window.addEventListener("joker-settings-change", () => {
      if (window.JokerSettings?.isSoundEnabled?.() === false) {
        const ctx = window.jokerState?.audioContext;
        if (ctx?.state === "running") ctx.suspend?.().catch(() => {});
      }
    });
  }

  function showInterstitial(onDone) {
    const finish = () => {
      try {
        onDone?.();
      } catch {
        // Ignore callback errors.
      }
    };

    if (!ysdk?.adv?.showFullscreenAdv) {
      finish();
      return false;
    }

    handlePlatformPause("fullscreen-adv");
    try {
      ysdk.adv.showFullscreenAdv({
        callbacks: {
          onOpen: () => handlePlatformPause("fullscreen-adv-open"),
          onClose: () => {
            handlePlatformResume("fullscreen-adv-close");
            finish();
          },
          onError: () => {
            handlePlatformResume("fullscreen-adv-error");
            finish();
          },
          onOffline: () => {
            handlePlatformResume("fullscreen-adv-offline");
            finish();
          },
        },
      });
      return true;
    } catch {
      handlePlatformResume("fullscreen-adv-throw");
      finish();
      return false;
    }
  }

  window.JokerYandex = Object.freeze({
    isYandex: () => isYandexBuild,
    isReady: () => sdkReady,
    isLoadingReadySent: () => loadingReadySent,
    isGameplayActive: () => gameplayActive,
    isPaused: () => platformPaused || tabHidden,
    syncGameplay: () => syncGameplayState("manual"),
    showInterstitial,
    getStatus: () => ({
      isYandexBuild,
      sdkReady,
      loadingReadySent,
      gameplayActive,
      platformPaused,
      tabHidden,
      log: statusLog.slice(-15),
    }),
  });

  if (isYandexBuild) {
    installYandexUxGuards();
  }
  installLifecycleHooks();

  if (isYandexBuild) {
    if (typeof window.YaGames?.init === "function") {
      initYandexSdk();
    } else {
      window.addEventListener("load", () => {
        if (!sdkReady && typeof window.YaGames?.init === "function") {
          initYandexSdk();
        }
      }, { once: true });
    }
  }
})();
