(() => {
  "use strict";

  const STORAGE_KEY = "joker-settings-v1";
  const DEFAULTS = Object.freeze({
    sound: true,
    haptics: true,
    speed: "normal",
  });

  const COPY = {
    ru: {
      title: "Настройки",
      soundLabel: "Звук",
      soundDesc: "Карты, козырь, взятки и клики",
      hapticsLabel: "Вибрация",
      hapticsDesc: "Тактильный отклик на телефоне",
      speedLabel: "Скорость игры",
      speedDesc: "Раздача карт и ход ботов",
      speedNormal: "Обычная",
      speedFast: "Быстрая",
      done: "Готово",
      closeAria: "Закрыть настройки",
    },
    en: {
      title: "Settings",
      soundLabel: "Sound",
      soundDesc: "Cards, trump, tricks, and taps",
      hapticsLabel: "Vibration",
      hapticsDesc: "Haptic feedback on phone",
      speedLabel: "Game speed",
      speedDesc: "Card deal and bot turns",
      speedNormal: "Normal",
      speedFast: "Fast",
      done: "Done",
      closeAria: "Close settings",
    },
  };

  function normalize(raw) {
    return {
      sound: typeof raw?.sound === "boolean" ? raw.sound : DEFAULTS.sound,
      haptics: typeof raw?.haptics === "boolean" ? raw.haptics : DEFAULTS.haptics,
      speed: raw?.speed === "fast" ? "fast" : "normal",
    };
  }

  function readStored() {
    try {
      const text = window.localStorage.getItem(STORAGE_KEY);
      return normalize(text ? JSON.parse(text) : DEFAULTS);
    } catch {
      return { ...DEFAULTS };
    }
  }

  function writeStored(next) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Session state still works if storage is blocked.
    }
  }

  let current = readStored();
  let overlay = null;
  let closeTimer = 0;

  function applyRootAttributes() {
    document.documentElement.dataset.gameSpeed = current.speed;
    document.documentElement.dataset.soundEnabled = current.sound ? "true" : "false";
    document.documentElement.dataset.hapticsEnabled = current.haptics ? "true" : "false";
  }

  function getLang() {
    return window.JokerI18n?.getLanguage?.() || window.JokerLanguage || "ru";
  }

  function getCopy() {
    return COPY[getLang()] || COPY.ru;
  }

  function emitChange() {
    applyRootAttributes();
    window.dispatchEvent(new CustomEvent("joker-settings-change", {
      detail: { ...current },
    }));
  }

  function setSettings(partial) {
    const next = normalize({ ...current, ...partial });
    const changed = next.sound !== current.sound
      || next.haptics !== current.haptics
      || next.speed !== current.speed;

    current = next;
    writeStored(current);
    syncModalState();
    if (changed) emitChange();
    return { ...current };
  }

  function ensureModal() {
    if (overlay?.isConnected) return overlay;

    overlay = document.createElement("div");
    overlay.id = "joker-settings-overlay";
    overlay.className = "settings-overlay";
    overlay.hidden = true;
    overlay.setAttribute("aria-hidden", "true");
    overlay.innerHTML = `
      <section class="settings-modal" role="dialog" aria-modal="true" aria-labelledby="joker-settings-title">
        <div class="settings-header">
          <h2 class="settings-title" id="joker-settings-title">Настройки</h2>
          <button class="settings-close" type="button" data-settings-close aria-label="Закрыть настройки">×</button>
        </div>
        <div class="settings-list">
          <div class="settings-row">
            <div class="settings-row-info">
              <span class="settings-row-icon" aria-hidden="true">🔊</span>
              <div class="settings-row-copy">
                <span class="settings-row-label" data-settings-sound-label>Звук</span>
                <span class="settings-row-desc" data-settings-sound-desc>Карты, козырь, взятки и клики</span>
              </div>
            </div>
            <button class="settings-switch" type="button" role="switch" aria-checked="true" data-settings-toggle="sound"></button>
          </div>
          <div class="settings-row">
            <div class="settings-row-info">
              <span class="settings-row-icon" aria-hidden="true">📳</span>
              <div class="settings-row-copy">
                <span class="settings-row-label" data-settings-haptics-label>Вибрация</span>
                <span class="settings-row-desc" data-settings-haptics-desc>Тактильный отклик на телефоне</span>
              </div>
            </div>
            <button class="settings-switch" type="button" role="switch" aria-checked="true" data-settings-toggle="haptics"></button>
          </div>
          <div class="settings-row">
            <div class="settings-row-info">
              <span class="settings-row-icon" aria-hidden="true">⚡</span>
              <div class="settings-row-copy">
                <span class="settings-row-label" data-settings-speed-label>Скорость игры</span>
                <span class="settings-row-desc" data-settings-speed-desc>Раздача карт и ход ботов</span>
              </div>
            </div>
            <div class="settings-segment" role="radiogroup" aria-label="Скорость игры">
              <button class="settings-speed-btn" type="button" data-settings-speed="normal">Обычная</button>
              <button class="settings-speed-btn" type="button" data-settings-speed="fast">Быстрая</button>
            </div>
          </div>
        </div>
        <div class="settings-footer">
          <button class="settings-done" type="button" data-settings-done>Готово</button>
        </div>
      </section>
    `;

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) {
        closeSettings();
        return;
      }

      if (event.target.closest("[data-settings-close], [data-settings-done]")) {
        closeSettings();
        return;
      }

      const toggleBtn = event.target.closest("[data-settings-toggle]");
      if (toggleBtn) {
        const key = toggleBtn.dataset.settingsToggle;
        if (key === "sound" || key === "haptics") {
          const nextValue = !current[key];
          setSettings({ [key]: nextValue });
          if (key === "haptics" && nextValue) {
            window.JokerAndroidSystem?.haptic?.("selection");
          }
          if (key === "sound" && nextValue && typeof playSound === "function") {
            playSound("bidSelect");
          }
        }
        return;
      }

      const speedBtn = event.target.closest("[data-settings-speed]");
      if (speedBtn) {
        setSettings({ speed: speedBtn.dataset.settingsSpeed });
        window.JokerAndroidSystem?.haptic?.("selection");
        if (typeof playSound === "function") playSound("bidSelect");
      }
    });

    (document.querySelector(".phone-screen") || document.body).append(overlay);
    syncModalLanguage();
    syncModalState();
    return overlay;
  }

  function syncModalLanguage() {
    if (!overlay) return;
    const t = getCopy();
    const set = (sel, text) => {
      const el = overlay.querySelector(sel);
      if (el) el.textContent = text;
    };
    set("#joker-settings-title", t.title);
    set("[data-settings-sound-label]", t.soundLabel);
    set("[data-settings-sound-desc]", t.soundDesc);
    set("[data-settings-haptics-label]", t.hapticsLabel);
    set("[data-settings-haptics-desc]", t.hapticsDesc);
    set("[data-settings-speed-label]", t.speedLabel);
    set("[data-settings-speed-desc]", t.speedDesc);
    set('[data-settings-speed="normal"]', t.speedNormal);
    set('[data-settings-speed="fast"]', t.speedFast);
    set("[data-settings-done]", t.done);
    overlay.querySelector("[data-settings-close]")?.setAttribute("aria-label", t.closeAria);
    overlay.querySelector(".settings-segment")?.setAttribute("aria-label", t.speedLabel);
    overlay.querySelector('[data-settings-toggle="sound"]')?.setAttribute("aria-label", t.soundLabel);
    overlay.querySelector('[data-settings-toggle="haptics"]')?.setAttribute("aria-label", t.hapticsLabel);
  }

  function syncModalState() {
    if (!overlay) return;
    overlay.querySelector('[data-settings-toggle="sound"]')?.setAttribute("aria-checked", String(current.sound));
    overlay.querySelector('[data-settings-toggle="haptics"]')?.setAttribute("aria-checked", String(current.haptics));
    overlay.querySelectorAll("[data-settings-speed]").forEach((btn) => {
      const active = btn.dataset.settingsSpeed === current.speed;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  function isOpen() {
    return Boolean(overlay && !overlay.hidden);
  }

  function openSettings() {
    const modalOverlay = ensureModal();
    window.clearTimeout(closeTimer);
    syncModalLanguage();
    syncModalState();
    modalOverlay.hidden = false;
    modalOverlay.setAttribute("aria-hidden", "false");
    window.JokerMenuOverlayState?.setOpen?.("settings", true);
    window.JokerYandex?.syncGameplay?.();
    requestAnimationFrame(() => modalOverlay.classList.add("is-visible"));
  }

  function closeSettings(immediate = false) {
    if (!overlay || overlay.hidden) return;
    window.clearTimeout(closeTimer);
    overlay.classList.remove("is-visible");
    const finish = () => {
      if (!overlay || overlay.classList.contains("is-visible")) return;
      overlay.hidden = true;
      overlay.setAttribute("aria-hidden", "true");
      window.JokerMenuOverlayState?.setOpen?.("settings", false);
      window.JokerYandex?.syncGameplay?.();
    };
    if (immediate) {
      finish();
      return;
    }
    closeTimer = window.setTimeout(finish, 145);
  }

  window.addEventListener("joker-language-change", syncModalLanguage);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOpen()) {
      event.preventDefault();
      closeSettings();
    }
  });
  window.addEventListener("joker-android-back", (event) => {
    if (isOpen()) {
      event.preventDefault();
      closeSettings();
    }
  });

  applyRootAttributes();

  window.JokerSettings = Object.freeze({
    get: () => ({ ...current }),
    set: setSettings,
    isSoundEnabled: () => current.sound,
    isHapticsEnabled: () => current.haptics,
    getSpeedMultiplier: () => (current.speed === "fast" ? 0.52 : 1),
    open: openSettings,
    close: closeSettings,
    isOpen,
  });
})();
