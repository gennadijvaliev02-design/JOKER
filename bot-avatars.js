(() => {
  "use strict";

  const AVATAR_SPECS = Object.freeze({
    batman: Object.freeze({ id: "batman", src: "avatars/batman.png", alt: "Бэтмен" }),
    joker: Object.freeze({ id: "joker", src: "avatars/joker.png", alt: "Джокер" }),
    harley: Object.freeze({ id: "harley", src: "avatars/harley.png", alt: "Харли" }),
  });

  const AVATAR_CLASSES = ["is-avatar-batman", "is-avatar-joker", "is-avatar-harley"];
  const loadedSources = new Set();
  const failedSources = new Set();

  function resolveSpec(player) {
    if (!player || player.id === "human" || player.seat === "bottom") {
      return null;
    }

    const name = String(player.name || "").trim().toLowerCase();
    if (name.includes("бэтмен") || name.includes("batman")) return AVATAR_SPECS.batman;
    if (name.includes("джокер") || name.includes("joker")) return AVATAR_SPECS.joker;
    if (name.includes("харли") || name.includes("harley")) return AVATAR_SPECS.harley;

    if (player.id === "bot-1") return AVATAR_SPECS.batman;
    if (player.id === "bot-2") return AVATAR_SPECS.joker;
    if (player.id === "bot-3") return AVATAR_SPECS.harley;
    return null;
  }

  function clearAvatar(container) {
    if (!container) return;
    container.classList.remove("has-bot-avatar", "is-avatar-loaded", ...AVATAR_CLASSES);
    delete container.dataset.avatarKey;
    container.querySelector(":scope > .avatar-photo")?.remove();
  }

  function applyPhoto(container, spec) {
    if (!container || !spec || failedSources.has(spec.src)) {
      clearAvatar(container);
      return;
    }

    container.classList.remove(...AVATAR_CLASSES);
    container.classList.add("has-bot-avatar", `is-avatar-${spec.id}`);

    const existing = container.querySelector(":scope > .avatar-photo");
    if (existing && existing.dataset.avatarKey === spec.id) {
      if (loadedSources.has(spec.src) || (existing.complete && existing.naturalWidth > 0)) {
        loadedSources.add(spec.src);
        existing.classList.add("is-loaded");
        container.classList.add("is-avatar-loaded");
      }
      return;
    }

    existing?.remove();
    container.classList.remove("is-avatar-loaded");
    container.dataset.avatarKey = spec.id;

    const img = document.createElement("img");
    img.className = "avatar-photo";
    img.dataset.avatarKey = spec.id;
    img.src = spec.src;
    img.alt = spec.alt;
    img.draggable = false;
    img.decoding = "async";

    const markLoaded = () => {
      loadedSources.add(spec.src);
      img.classList.add("is-loaded");
      container.classList.add("is-avatar-loaded");
    };

    const markFailed = () => {
      failedSources.add(spec.src);
      clearAvatar(container);
    };

    if (loadedSources.has(spec.src)) {
      markLoaded();
    } else {
      img.addEventListener("load", markLoaded, { once: true });
      img.addEventListener("error", markFailed, { once: true });
    }

    container.append(img);

    if (img.complete && img.naturalWidth > 0) {
      markLoaded();
    } else if (img.complete && img.naturalWidth === 0) {
      markFailed();
    }
  }

  function applyToSeat(avatarEl, player) {
    if (!avatarEl) return;
    const spec = resolveSpec(player);
    if (!spec) {
      clearAvatar(avatarEl);
      return;
    }
    applyPhoto(avatarEl, spec);
  }

  function applyToBadge(badgeEl, player) {
    if (!badgeEl) return;
    const spec = resolveSpec(player);
    if (!spec) {
      clearAvatar(badgeEl);
      return;
    }

    let initial = badgeEl.querySelector(":scope > .avatar-initial");
    if (!initial) {
      const letter = badgeEl.textContent.trim().slice(0, 1);
      initial = document.createElement("span");
      initial.className = "avatar-initial";
      initial.textContent = letter;
      badgeEl.replaceChildren(initial);
    }

    applyPhoto(badgeEl, spec);
  }

  function getPreloadPaths() {
    return Object.values(AVATAR_SPECS).map((spec) => spec.src);
  }

  window.JokerAvatars = Object.freeze({
    resolveSpec,
    applyToSeat,
    applyToBadge,
    getPreloadPaths,
  });
})();
