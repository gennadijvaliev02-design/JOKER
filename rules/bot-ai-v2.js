(function () {
  "use strict";

  if (typeof state === "undefined") {
    console.warn("Joker Bot AI v2: game state is unavailable.");
    return;
  }

  if (window.__JOKER_BOT_AI_V2_INSTALLED__) {
    return;
  }
  window.__JOKER_BOT_AI_V2_INSTALLED__ = true;

  const SUIT_IDS = ["hearts", "diamonds", "clubs", "spades"];
  const SUIT_DECK_COUNTS = Object.freeze({
    hearts: 9,
    diamonds: 9,
    clubs: 8,
    spades: 8,
  });
  const SUIT_RANKS = Object.freeze({
    hearts: ["6", "7", "8", "9", "10", "J", "Q", "K", "A"],
    diamonds: ["6", "7", "8", "9", "10", "J", "Q", "K", "A"],
    clubs: ["7", "8", "9", "10", "J", "Q", "K", "A"],
    spades: ["7", "8", "9", "10", "J", "Q", "K", "A"],
  });

  // Synchronized decision cache so chooseLeadJokerAction / chooseJokerMode
  // always execute the exact action selected during chooseBotCard.
  let plannedJokerDecision = null;

  // Lightweight per-session human bidding tendency tracker (used by Hard).
  const humanTendency = {
    games: 0,
    overbids: 0,
    underbids: 0,
  };

  function getDifficulty() {
    const raw = typeof window.getAiDifficulty === "function"
      ? window.getAiDifficulty()
      : window.JOKER_AI_DIFFICULTY || "easy";
    if (raw === "hard" || raw === "medium" || raw === "easy") {
      return raw;
    }
    return "easy";
  }

  function isBotId(playerId) {
    return typeof playerId === "string" && playerId.startsWith("bot-");
  }

  function getHandSize() {
    return Math.max(
      1,
      Math.min(
        9,
        Number(
          state.currentHandSize
          || window.JokerRules?.getHandSize?.(state.currentPulka, state.currentGame)
          || 9,
        ),
      ),
    );
  }

  function getGamesInPulka() {
    const pulka = window.JokerRules?.getPulka?.(state.currentPulka);
    return Number(pulka?.games || pulka?.handSizes?.length || 4);
  }

  function getTrumpSuitSafe() {
    return state.trump?.type === "standard" ? state.trump.suit : null;
  }

  function isTrumpCard(card) {
    const trumpSuit = getTrumpSuitSafe();
    return Boolean(trumpSuit && card?.type === "standard" && card.suit === trumpSuit);
  }

  function getTargetTricks(player) {
    if (!player) return 0;
    if (typeof isFourHundredPulka === "function" && isFourHundredPulka()) {
      return 3;
    }
    return player.bid === "pass" ? 0 : Math.max(0, Number(player.bid) || 0);
  }

  function getLegalCards(playerId) {
    const hand = state.hands[playerId] || [];
    const legal = hand.filter((card) => {
      try {
        return isLegalCard(playerId, card);
      } catch {
        return false;
      }
    });
    return legal.length ? legal : hand;
  }

  function cardPower(card) {
    if (!card) return 0;
    if (card.type === "joker") return 100;
    return (isTrumpCard(card) ? 25 : 0) + (RANK_POWER[card.rank] || 0);
  }

  function stableHashRoll(seedText) {
    let hash = 2166136261;
    for (let i = 0; i < seedText.length; i += 1) {
      hash ^= seedText.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) / 4294967296;
  }

  function getBotIndex(playerId) {
    if (playerId === "bot-1") return 0;
    if (playerId === "bot-2") return 1;
    if (playerId === "bot-3") return 2;
    return 0;
  }

  function getPremiumInfo(playerId) {
    const playerIndex = state.players.findIndex((player) => player.id === playerId);
    const gamesInPulka = getGamesInPulka();
    if (playerIndex < 0) {
      return { onTrack: false, completed: 0, remaining: gamesInPulka };
    }

    const completedRows = (state.scoreRows || []).filter((row) => {
      return row?.type === "game"
        && row.pulka === state.currentPulka
        && row.game < state.currentGame
        && Array.isArray(row.entries);
    });

    const onTrack = completedRows.length > 0
      && completedRows.every((row) => Boolean(row.entries?.[playerIndex]?.fulfilled));

    return {
      onTrack,
      completed: completedRows.length,
      remaining: Math.max(1, gamesInPulka - state.currentGame + 1),
    };
  }

  function getMatchLeaderId() {
    let leaderId = null;
    let bestScore = -Infinity;

    for (const player of state.players || []) {
      let total = 0;
      try {
        total = calculateMatchTotal(player.id);
      } catch {
        total = 0;
      }
      if (total > bestScore) {
        bestScore = total;
        leaderId = player.id;
      }
    }

    return leaderId;
  }

  // =========================================================================
  // 1. HONEST CARD TRACKER (rebuilt deterministically from public state)
  // =========================================================================

  function getTrickLeadSuit(trickPlays) {
    const first = trickPlays?.[0];
    if (!first) return null;
    if (first.card?.type === "joker") {
      return first.jokerMode === "lead" ? first.jokerSuit || null : null;
    }
    return first.card?.suit || null;
  }

  function buildTableMemory(viewerId) {
    const trumpSuit = getTrumpSuitSafe();
    const ownHand = state.hands[viewerId] || [];
    const playedCards = state.playedCards || [];

    const playedSuitRanks = {
      hearts: new Set(),
      diamonds: new Set(),
      clubs: new Set(),
      spades: new Set(),
    };
    const ownSuitRanks = {
      hearts: new Set(),
      diamonds: new Set(),
      clubs: new Set(),
      spades: new Set(),
    };

    let playedJokers = 0;
    let ownJokers = 0;

    for (const play of playedCards) {
      const card = play?.card;
      if (!card) continue;
      if (card.type === "joker") {
        playedJokers += 1;
      } else if (playedSuitRanks[card.suit]) {
        playedSuitRanks[card.suit].add(card.rank);
      }
    }

    for (const card of ownHand) {
      if (!card) continue;
      if (card.type === "joker") {
        ownJokers += 1;
      } else if (ownSuitRanks[card.suit]) {
        ownSuitRanks[card.suit].add(card.rank);
      }
    }

    // Reconstruct every trick (completed + current) from state.playedCards
    // to infer true voids without ever peeking at opponent hands.
    const voidSuits = {};
    const maxKnownRankInSuit = {};
    for (const player of state.players || []) {
      voidSuits[player.id] = new Set();
      maxKnownRankInSuit[player.id] = {};
    }

    const tricks = [];
    let currentGroup = [];
    for (const play of playedCards) {
      if (play?.order === 0 && currentGroup.length > 0) {
        tricks.push(currentGroup);
        currentGroup = [];
      }
      currentGroup.push(play);
    }
    if (currentGroup.length > 0) {
      tricks.push(currentGroup);
    }

    for (const trick of tricks) {
      const lead = trick[0];
      const leadSuit = getTrickLeadSuit(trick);
      if (!leadSuit) continue;

      const isHighLeadJoker = lead?.card?.type === "joker"
        && lead.jokerMode === "lead"
        && lead.jokerCommand === "high";

      for (let i = 1; i < trick.length; i += 1) {
        const play = trick[i];
        const pid = play?.player?.id;
        const card = play?.card;
        if (!pid || !card || card.type === "joker") {
          // Playing a Joker is always legal and NEVER proves a void.
          continue;
        }

        if (card.suit !== leadSuit) {
          voidSuits[pid]?.add(leadSuit);
          // Under Joker rules, failing to follow lead suit requires playing trump if held.
          if (trumpSuit && leadSuit !== trumpSuit && card.suit !== trumpSuit) {
            voidSuits[pid]?.add(trumpSuit);
          }
        } else if (isHighLeadJoker) {
          // Under High Joker, follower MUST play their highest card of leadSuit.
          const prevCap = maxKnownRankInSuit[pid]?.[leadSuit];
          const power = RANK_POWER[card.rank] ?? 99;
          if (prevCap === undefined || power < prevCap) {
            maxKnownRankInSuit[pid][leadSuit] = power;
          }
        }
      }
    }

    const unseenSuitCounts = {};
    for (const suit of SUIT_IDS) {
      let seen = 0;
      for (const rank of SUIT_RANKS[suit]) {
        if (playedSuitRanks[suit].has(rank) || ownSuitRanks[suit].has(rank)) {
          seen += 1;
        }
      }
      unseenSuitCounts[suit] = Math.max(0, SUIT_DECK_COUNTS[suit] - seen);
    }

    const unseenJokers = Math.max(0, 2 - playedJokers - ownJokers);
    const totalOpponentCards = (state.players || []).reduce((sum, player) => {
      if (player.id === viewerId) return sum;
      return sum + (state.hands[player.id]?.length || 0);
    }, 0);
    const totalUnseenCards = Math.max(0, 36 - ownHand.length - playedCards.length);
    const inPlayRatio = totalUnseenCards > 0
      ? Math.min(1, totalOpponentCards / totalUnseenCards)
      : 0;

    function getUnseenHigherCount(card) {
      if (!card || card.type !== "standard") return 0;
      const ranks = SUIT_RANKS[card.suit] || [];
      const cardRankPower = RANK_POWER[card.rank] ?? 0;
      let count = 0;
      for (const rank of ranks) {
        if (
          (RANK_POWER[rank] ?? 0) > cardRankPower
          && !playedSuitRanks[card.suit].has(rank)
          && !ownSuitRanks[card.suit].has(rank)
        ) {
          count += 1;
        }
      }
      return count;
    }

    function isVoid(playerId, suit) {
      return Boolean(suit && voidSuits[playerId]?.has(suit));
    }

    function canOpponentBeatRank(playerId, suit, cardRankPower) {
      if (isVoid(playerId, suit)) return false;
      const cap = maxKnownRankInSuit[playerId]?.[suit];
      if (cap !== undefined && cap <= cardRankPower) return false;
      return true;
    }

    return {
      viewerId,
      trumpSuit,
      unseenSuitCounts,
      unseenTrumps: trumpSuit ? unseenSuitCounts[trumpSuit] : 0,
      unseenJokers,
      totalOpponentCards,
      totalUnseenCards,
      inPlayRatio,
      voidSuits,
      getUnseenHigherCount,
      isVoid,
      canOpponentBeatRank,
    };
  }

  // =========================================================================
  // 2. SMART TRUMP SELECTION (Pulka 2 / chooser-rotation)
  // =========================================================================

  function chooseBotTrumpV2(playerId) {
    const hand = state.hands[playerId] || [];
    const difficulty = getDifficulty();
    const jokers = hand.filter((card) => card.type === "joker").length;
    const standards = hand.filter((card) => card.type === "standard");

    if (difficulty === "easy") {
      if (jokers >= 2) return "no-trump";
      const counts = new Map();
      for (const card of standards) {
        counts.set(card.suit, (counts.get(card.suit) || 0) + 1 + (RANK_POWER[card.rank] || 0) * 0.01);
      }
      let bestSuit = SUIT_IDS[0];
      let bestVal = -1;
      for (const suit of SUIT_IDS) {
        const val = counts.get(suit) || 0;
        if (val > bestVal) {
          bestVal = val;
          bestSuit = suit;
        }
      }
      return bestSuit;
    }

    const suitScores = SUIT_IDS.map((suit) => {
      const cards = standards.filter((card) => card.suit === suit);
      const count = cards.length;
      const rankSum = cards.reduce((sum, card) => sum + (RANK_POWER[card.rank] || 0), 0);
      const hasAce = cards.some((card) => card.rank === "A");
      const hasKing = cards.some((card) => card.rank === "K");
      const hasQueen = cards.some((card) => card.rank === "Q");
      // 8-card suits (spades/clubs) represent a slightly higher share of that suit.
      const shortSuitEdge = SUIT_DECK_COUNTS[suit] === 8 && count >= 2 ? 4 : 0;

      let score = count * 34 + rankSum * 2.2 + shortSuitEdge;
      if (hasAce) score += 16;
      if (hasAce && hasKing) score += 14;
      if (hasKing && hasQueen) score += 8;
      if (count >= 2 && jokers >= 1) score += 10;
      if (count === 3) score += 26;

      return { suit, count, score, hasAce, hasKing };
    }).sort((a, b) => b.score - a.score);

    const best = suitScores[0];
    const aceCount = standards.filter((card) => card.rank === "A").length;
    const kingCount = standards.filter((card) => card.rank === "K").length;

    // Choose No-Trump with double Joker (unless holding a monster 3-card A/K suit)
    // or Joker + 2 off-suit Aces on Hard/Medium.
    if (jokers >= 2 && !(best.count === 3 && (best.hasAce || best.hasKing))) {
      return "no-trump";
    }
    if (jokers >= 1 && aceCount >= 2 && best.count <= 1) {
      return "no-trump";
    }
    if (difficulty === "hard" && aceCount >= 3 && best.count <= 1) {
      return "no-trump";
    }
    if (jokers >= 1 && aceCount >= 1 && kingCount >= 1 && best.count <= 1 && difficulty === "hard") {
      return "no-trump";
    }

    return best?.suit || SUIT_IDS[0];
  }

  // =========================================================================
  // 3. SMART BIDDING ENGINE (Easy / Medium / Hard, Aggression & Popular)
  // =========================================================================

  function getLegalBids() {
    const handSize = getHandSize();
    return BID_OPTIONS
      .filter((bid) => bid === "pass" || Number(bid) <= handSize)
      .filter((bid) => {
        try {
          return isBidAllowedForCurrentTurn(bid);
        } catch {
          return true;
        }
      });
  }

  function bidToNum(bid) {
    return bid === "pass" ? 0 : Math.max(0, Number(bid) || 0);
  }

  function numToBid(num) {
    return num <= 0 ? "pass" : num;
  }

  function closestLegalBid(targetNum) {
    const legal = getLegalBids();
    if (!legal.length) return "pass";
    return [...legal].sort((a, b) => {
      const diffA = Math.abs(bidToNum(a) - targetNum);
      const diffB = Math.abs(bidToNum(b) - targetNum);
      if (diffA !== diffB) return diffA - diffB;
      // Tie-break downwards to avoid -200 zero penalty.
      return bidToNum(a) - bidToNum(b);
    })[0];
  }

  function evaluateHandStrength(playerId, difficulty) {
    const hand = state.hands[playerId] || [];
    const handSize = getHandSize();
    const trumpSuit = getTrumpSuitSafe();
    const isLead = state.leadPlayerId === playerId;
    const jokers = hand.filter((card) => card.type === "joker");
    const standards = hand.filter((card) => card.type === "standard");

    let expected = 0;
    let guaranteed = 0;

    // 1. Jokers
    expected += jokers.length * (handSize === 1 ? 0.94 : 0.94);
    guaranteed += jokers.length;

    // Group standard cards by suit
    const bySuit = { hearts: [], diamonds: [], clubs: [], spades: [] };
    for (const card of standards) {
      if (bySuit[card.suit]) bySuit[card.suit].push(card);
    }

    // 2. Trump suit valuation (calibrated so 4 hands sum to ~8.8 tricks in 9-card deals)
    if (trumpSuit) {
      const trumps = bySuit[trumpSuit] || [];
      const tLen = trumps.length;
      const hasA = trumps.some((c) => c.rank === "A");
      const hasK = trumps.some((c) => c.rank === "K");
      const hasQ = trumps.some((c) => c.rank === "Q");

      for (const card of trumps) {
        if (card.rank === "A") {
          const val = handSize === 1 ? 0.84 : 0.92;
          expected += val;
          if (handSize >= 2) guaranteed += 1;
        } else if (card.rank === "K") {
          const val = hasA ? 0.84 : tLen >= 2 ? 0.62 : (handSize <= 2 ? 0.65 : 0.36);
          expected += val;
          if (hasA) guaranteed += 1;
        } else if (card.rank === "Q") {
          const val = (hasA && hasK) ? 0.74 : tLen >= 3 ? 0.44 : (handSize <= 2 ? 0.50 : 0.16);
          expected += val;
        } else if (card.rank === "J") {
          const val = tLen >= 3 ? 0.24 : (handSize <= 2 ? 0.42 : 0.08);
          expected += val;
        } else if (card.rank === "10") {
          expected += tLen >= 4 ? 0.14 : (handSize <= 2 ? 0.34 : 0.03);
        } else {
          // Low trumps win in very short deals or very long trump holdings.
          expected += handSize <= 2 ? 0.28 : (tLen >= 4 ? 0.08 : 0.0);
        }
      }

      // Extra length value when holding 4+ trumps in larger deals
      if (handSize >= 5 && tLen >= 4) {
        expected += (tLen - 3) * 0.32;
      }

      // Side-suit valuation under trump
      let ruffPotential = 0;
      for (const suit of SUIT_IDS) {
        if (suit === trumpSuit) continue;
        const cards = bySuit[suit] || [];
        const len = cards.length;
        const sHasA = cards.some((c) => c.rank === "A");
        const sHasK = cards.some((c) => c.rank === "K");

        if (len === 0 && handSize >= 5 && tLen >= 2) {
          ruffPotential += 0.28;
        } else if (len === 1 && !sHasA && handSize >= 6 && tLen >= 3) {
          ruffPotential += 0.12;
        }

        if (handSize <= 3) {
          // Short deal with trumps: side Aces are vulnerable to any trump.
          if (sHasA) expected += handSize === 1 ? 0.16 : 0.30;
          if (sHasK) expected += 0.08;
        } else {
          if (sHasA) {
            // Longer side suits get trumped more often.
            const aceVal = len <= 2 ? 0.72 : len === 3 ? 0.64 : len === 4 ? 0.48 : 0.34;
            expected += aceVal;
            if (len <= 3) guaranteed += 0.70;
          }
          if (sHasK) {
            const kingVal = sHasA && len <= 3 ? 0.42 : (len >= 2 && len <= 4 ? 0.24 : 0.06);
            expected += kingVal;
          }
          if (cards.some((c) => c.rank === "Q") && sHasA && sHasK && len <= 4) {
            expected += 0.14;
          }
        }
      }

      // Cap ruffing credit by available non-top trumps
      const spareTrumps = Math.max(0, tLen - (hasA ? 1 : 0) - (hasK ? 1 : 0));
      expected += Math.min(ruffPotential, spareTrumps * 0.38);
    } else {
      // 3. No-Trump valuation
      for (const suit of SUIT_IDS) {
        const cards = bySuit[suit] || [];
        const len = cards.length;
        const sHasA = cards.some((c) => c.rank === "A");
        const sHasK = cards.some((c) => c.rank === "K");
        const sHasQ = cards.some((c) => c.rank === "Q");

        if (handSize === 1) {
          if (sHasA) expected += isLead ? 0.86 : 0.32;
          else if (sHasK) expected += isLead ? 0.58 : 0.14;
          else if (sHasQ) expected += isLead ? 0.30 : 0.04;
        } else {
          if (sHasA) {
            expected += 0.85;
            guaranteed += 0.88;
          }
          if (sHasK) {
            expected += sHasA ? 0.64 : len >= 2 ? 0.44 : 0.16;
            if (sHasA) guaranteed += 0.60;
          }
          if (sHasQ) {
            expected += (sHasA && sHasK) ? 0.50 : (len >= 3 && (sHasA || sHasK)) ? 0.28 : 0.08;
          }
          if (cards.some((c) => c.rank === "J") && sHasA && sHasK && sHasQ) {
            expected += 0.26;
          }
          if (handSize >= 6 && len >= 4 && (sHasA || sHasK)) {
            expected += (len - 3) * 0.30;
          }
        }
      }
    }

    // Lead advantage in trick 1
    if (isLead && difficulty !== "easy") {
      expected += handSize <= 2 ? 0.12 : 0.08;
    }

    return {
      expected: Math.max(0, Math.min(handSize, expected)),
      guaranteed: Math.min(handSize, guaranteed),
      jokerCount: jokers.length,
      trumpCount: trumpSuit ? (bySuit[trumpSuit]?.length || 0) : 0,
    };
  }

  function chooseBotBidV2(playerId) {
    if (typeof isFourHundredPulka === "function" && isFourHundredPulka()) {
      return 3;
    }

    const difficulty = getDifficulty();
    const handSize = getHandSize();
    const isLastBidder = state.biddingIndex === state.biddingOrder.length - 1;
    const orderedSoFar = getOrderedBidTotal();
    const biddersDone = state.biddingIndex;
    const strength = evaluateHandStrength(playerId, difficulty);

    // --- Popular 1-card special tactics (Medium & Hard) ---
    if (handSize === 1 && difficulty !== "easy") {
      const previousOneBids = (state.players || []).filter((p) => p.bid === 1).length;
      if (previousOneBids >= 1) {
        if (!isLastBidder && isBidAllowedForCurrentTurn("pass")) {
          return "pass";
        }
        return closestLegalBid(1);
      }
      if (strength.jokerCount >= 1) {
        return closestLegalBid(1);
      }
      const card = state.hands[playerId]?.[0];
      const trumpSuit = getTrumpSuitSafe();
      if (trumpSuit && card?.type === "standard") {
        if (card.suit === trumpSuit) {
          const threshold = (RANK_POWER[card.rank] ?? 0) >= RANK_POWER["J"] ? 0.88 : 0.72;
          const roll = stableHashRoll(`bid1:${state.currentPulka}:${state.currentGame}:${playerId}:${card.id}`);
          return roll < threshold ? closestLegalBid(1) : (isBidAllowedForCurrentTurn("pass") ? "pass" : closestLegalBid(1));
        }
        return isBidAllowedForCurrentTurn("pass") ? "pass" : closestLegalBid(1);
      }
      if (!trumpSuit && state.leadPlayerId === playerId && card && (card.rank === "A" || card.rank === "K")) {
        return closestLegalBid(1);
      }
      return isBidAllowedForCurrentTurn("pass") ? "pass" : closestLegalBid(1);
    }

    // --- Easy mode: straightforward, slightly noisier beginner-friendly bidding ---
    if (difficulty === "easy") {
      const raw = strength.expected;
      const noise = (stableHashRoll(`easy-bid:${state.currentPulka}:${state.currentGame}:${playerId}`) - 0.5) * 0.9;
      let target = Math.round(raw + noise);
      if (handSize <= 2 && (strength.jokerCount >= 1 || strength.trumpCount >= 1)) {
        target = Math.max(1, Math.min(handSize, Math.round(raw)));
      }
      return closestLegalBid(Math.max(0, Math.min(handSize, target)));
    }

    // --- Medium & Hard contextual bidding ---
    let adjusted = strength.expected;

    // Slight bot-personality differentiation (small & disciplined, never breaks math)
    const botIdx = getBotIndex(playerId);
    const personalityBias = difficulty === "hard"
      ? (botIdx === 0 ? -0.08 : botIdx === 2 ? 0.08 : 0)
      : (botIdx === 0 ? -0.15 : botIdx === 2 ? 0.14 : 0);
    adjusted += personalityBias;

    // Popular 2-card deal with 2 trumps: bid 2 to control & pressure
    if (handSize === 2 && getTrumpSuitSafe() && strength.trumpCount === 2) {
      return closestLegalBid(2);
    }

    // Bidding table pressure adjustment
    const expectedShareBefore = (biddersDone / 4) * handSize;
    const tableDelta = orderedSoFar - expectedShareBefore;
    if (biddersDone >= 1 && handSize >= 4) {
      if (orderedSoFar >= handSize) {
        // Already over-ordered ("отнимается"): trim marginal tricks
        adjusted -= difficulty === "hard" ? 0.42 : 0.30;
      } else if (tableDelta >= 1.2) {
        adjusted -= 0.22;
      } else if (biddersDone >= 2 && orderedSoFar <= Math.max(1, Math.floor(handSize * 0.25))) {
        // Very passive table ("пихается"): tricks are slightly easier to win
        adjusted += 0.20;
      }
    }

    // Hard mode: human overbid/underbid table calibration
    if (difficulty === "hard" && humanTendency.games >= 3) {
      const human = getPlayerById("human");
      if (human?.bid !== null && human.bid !== "pass") {
        const overRate = humanTendency.overbids / humanTendency.games;
        if (overRate >= 0.45) adjusted += 0.10;
      }
    }

    // Pulka premium protection: when on track for premium, lean slightly safer
    const premium = getPremiumInfo(playerId);
    if (premium.onTrack && premium.remaining <= 2) {
      adjusted -= difficulty === "hard" ? 0.26 : 0.16;
    }

    // Avoid risky 1-bid with zero guaranteed tricks (protects from -200 penalty)
    let ideal = Math.round(Math.max(0, Math.min(handSize, adjusted)));
    if (ideal === 1 && strength.guaranteed < 0.7 && adjusted < 1.15 && handSize >= 4) {
      ideal = 0;
    }

    const candidateBid = numToBid(ideal);
    if (isBidAllowedForCurrentTurn(candidateBid)) {
      return candidateBid;
    }

    // Last-bidder forbidden total resolution: evaluate down vs up by EV
    const downNum = ideal - 1;
    const upNum = ideal + 1;
    const downBid = downNum >= 0 ? numToBid(downNum) : null;
    const upBid = upNum <= handSize ? numToBid(upNum) : null;
    const downLegal = downBid !== null && isBidAllowedForCurrentTurn(downBid);
    const upLegal = upBid !== null && isBidAllowedForCurrentTurn(upBid);

    if (downLegal && upLegal) {
      // Going down avoids -200 zero catastrophe; only go up if fractional strength strongly supports it.
      const fractionalExcess = adjusted - ideal;
      if (ideal === 0) {
        // Forced away from pass -> must bid 1
        return upBid;
      }
      if (ideal === 1 && strength.guaranteed < 0.85) {
        // Prefer Pass over jumping to 2 without solid controls
        return downBid;
      }
      if (fractionalExcess >= 0.28 && strength.guaranteed >= ideal) {
        return upBid;
      }
      return downBid;
    }

    if (downLegal) return downBid;
    if (upLegal) return upBid;
    return closestLegalBid(ideal);
  }

  // =========================================================================
  // 4. SIMULATION & ACCURATE MULTI-SEAT WIN PROBABILITY
  // =========================================================================

  function simulatePlayWinsNow(playerId, card, action) {
    const isLead = state.currentTrick.length === 0;
    const simulatedPlay = {
      player: getPlayerById(playerId),
      card,
      jokerMode: card.type === "joker" ? (isLead ? "lead" : (action?.jokerMode || "duck")) : null,
      jokerCommand: card.type === "joker" && isLead ? (action?.jokerCommand || "high") : null,
      jokerSuit: card.type === "joker" && isLead ? (action?.jokerSuit || getTrumpSuitSafe() || "hearts") : null,
      order: state.currentTrick.length,
    };

    state.currentTrick.push(simulatedPlay);
    try {
      const winner = getTrickWinner();
      return winner?.player?.id === playerId;
    } finally {
      state.currentTrick.pop();
    }
  }

  function getRemainingTrickPlayers(playerId) {
    const order = getPlayerOrderFrom(state.leadPlayerId);
    const myIndex = order.indexOf(playerId);
    if (myIndex < 0) return [];
    return order.slice(myIndex + 1);
  }

  function estimateWinProbability(playerId, card, action, memory) {
    const trick = state.currentTrick || [];
    const isLead = trick.length === 0;
    const remainingOpponents = getRemainingTrickPlayers(playerId);
    const seatsAfter = remainingOpponents.length;
    const trumpSuit = memory.trumpSuit;

    // 4th seat (last to play): exact deterministic outcome!
    if (seatsAfter === 0) {
      return simulatePlayWinsNow(playerId, card, action) ? 1 : 0;
    }

    // --- Joker play ---
    if (card.type === "joker") {
      if (!isLead) {
        if (action?.jokerMode === "duck") return 0;
        // "beat" Joker wins unless an opponent behind holds the 2nd Joker and chooses to beat.
        if (memory.unseenJokers <= 0) return 1;
        const activeRivals = remainingOpponents.filter((id) => {
          const opp = getPlayerById(id);
          return opp && getTargetTricks(opp) > (opp.tricks || 0);
        }).length;
        const pOtherJokerBeats = (seatsAfter / 3) * memory.inPlayRatio * (activeRivals > 0 ? 0.32 : 0.10);
        return Math.max(0.55, 1 - pOtherJokerBeats);
      }

      // Leading Joker
      const cmd = action?.jokerCommand || "high";
      const suit = action?.jokerSuit || trumpSuit || "hearts";

      if (cmd === "high") {
        // High Joker in trump suit or No-Trump is unbeatable by any standard card!
        if (!trumpSuit || suit === trumpSuit) {
          const pOtherJoker = memory.unseenJokers > 0 ? 0.14 * memory.inPlayRatio : 0;
          return Math.max(0.84, 1 - pOtherJoker);
        }

        // High Joker in a non-trump suit: loses if an opponent is void in `suit` and holds a trump.
        let pHold = 1;
        const unseenSuit = memory.unseenSuitCounts[suit] || 0;
        const unseenTrumps = memory.unseenTrumps || 0;

        for (const oppId of remainingOpponents) {
          let pRuff = 0;
          if (unseenTrumps > 0 && !memory.isVoid(oppId, trumpSuit)) {
            if (memory.isVoid(oppId, suit)) {
              pRuff = Math.min(0.88, 0.45 + unseenTrumps * 0.11) * memory.inPlayRatio;
            } else {
              const pVoidSuit = unseenSuit === 0 ? 1 : Math.max(0.03, Math.pow(2 / 3, unseenSuit));
              const pHasTrump = Math.min(0.82, 1 - Math.pow(2 / 3, unseenTrumps)) * memory.inPlayRatio;
              pRuff = pVoidSuit * pHasTrump * 0.78;
            }
          }
          pHold *= (1 - pRuff);
        }

        if (memory.unseenJokers > 0) {
          pHold *= (1 - 0.12 * memory.inPlayRatio);
        }
        return Math.max(0.05, Math.min(0.99, pHold));
      }

      // cmd === "take": loses to ANY trump or ANY card of `suit`!
      const unseenSuit = memory.unseenSuitCounts[suit] || 0;
      const unseenTrumps = trumpSuit ? (memory.unseenTrumps || 0) : 0;
      const eligibleSuitOpps = remainingOpponents.filter((id) => !memory.isVoid(id, suit)).length;
      const eligibleTrumpOpps = trumpSuit
        ? remainingOpponents.filter((id) => !memory.isVoid(id, trumpSuit)).length
        : 0;

      const effectiveSuitCards = eligibleSuitOpps > 0 ? unseenSuit * memory.inPlayRatio : 0;
      const effectiveTrumps = (suit !== trumpSuit && eligibleTrumpOpps > 0)
        ? unseenTrumps * memory.inPlayRatio
        : 0;
      const totalBeaters = effectiveSuitCards + effectiveTrumps;

      if (totalBeaters <= 0.05) {
        return 0.96; // Nobody can beat our "take" Joker!
      }
      // Probability nobody holds a card of `suit` or a trump
      return Math.max(0.02, Math.min(0.92, Math.exp(-0.95 * totalBeaters)));
    }

    // --- Standard card ---
    if (!isLead && !simulatePlayWinsNow(playerId, card, null)) {
      return 0;
    }

    const effectiveLeadSuit = isLead ? card.suit : (getTrickLeadSuit(trick) || card.suit);
    const cardIsTrump = isTrumpCard(card);
    const cardRankPower = RANK_POWER[card.rank] ?? 0;
    const unseenHigher = memory.getUnseenHigherCount(card);
    const unseenLeadSuit = memory.unseenSuitCounts[effectiveLeadSuit] || 0;
    const unseenTrumps = memory.unseenTrumps || 0;
    const activeSuitOpps = Math.max(1, remainingOpponents.filter((id) => !memory.isVoid(id, effectiveLeadSuit)).length);

    let pHold = 1;

    for (const oppId of remainingOpponents) {
      const opp = getPlayerById(oppId);
      const oppTarget = getTargetTricks(opp);
      const oppWantsTrick = opp && (opp.tricks || 0) < oppTarget;
      const oppAvoiding = opp && (opp.bid === "pass" || (opp.tricks || 0) >= oppTarget);
      let pOppBeats = 0;

      if (cardIsTrump) {
        // Can opponent overtrump?
        const mustFollowLead = !isLead && effectiveLeadSuit !== trumpSuit;
        const oppVoidInLead = mustFollowLead && memory.isVoid(oppId, effectiveLeadSuit);
        const oppMightBeVoidInLead = mustFollowLead
          ? (oppVoidInLead ? 1 : (unseenLeadSuit === 0 ? 1 : Math.pow(2 / 3, unseenLeadSuit)))
          : 1;

        if (unseenHigher > 0 && memory.canOpponentBeatRank(oppId, trumpSuit, cardRankPower)) {
          const share = Math.min(0.92, 1 - Math.pow(1 - (1 / Math.max(1.5, seatsAfter + 1)), unseenHigher));
          pOppBeats = Math.max(pOppBeats, share * oppMightBeVoidInLead * memory.inPlayRatio);
        }
      } else {
        // Card is in lead suit (non-trump)
        // 1) Opponent beats with higher card in leadSuit
        if (unseenHigher > 0 && memory.canOpponentBeatRank(oppId, effectiveLeadSuit, cardRankPower)) {
          const pHigher = 1 - Math.pow(1 - (1 / Math.max(1.5, activeSuitOpps + 0.6)), unseenHigher);
          pOppBeats = Math.max(pOppBeats, Math.min(0.93, pHigher * memory.inPlayRatio));
        }

        // 2) Opponent is void in leadSuit and trumps it
        if (trumpSuit && unseenTrumps > 0 && !memory.isVoid(oppId, trumpSuit)) {
          const pVoidLead = memory.isVoid(oppId, effectiveLeadSuit)
            ? 1
            : (unseenLeadSuit === 0 ? 1 : Math.min(0.85, Math.pow(2 / 3, Math.max(1, unseenLeadSuit))));
          const pHasTrump = Math.min(0.90, 1 - Math.pow(2 / 3, unseenTrumps)) * memory.inPlayRatio;
          const pRuff = pVoidLead * pHasTrump * (oppAvoiding ? 0.62 : 0.90);
          pOppBeats = 1 - (1 - pOppBeats) * (1 - pRuff);
        }
      }

      // 3) Unseen Joker threat from an opponent who wants the trick
      if (memory.unseenJokers > 0 && oppWantsTrick) {
        const oppCards = state.hands[oppId]?.length || 1;
        const pHasJoker = memory.totalUnseenCards > 0
          ? Math.min(0.55, (oppCards / memory.totalUnseenCards) * memory.unseenJokers)
          : 0;
        const urgencyFactor = (oppTarget - (opp.tricks || 0)) >= oppCards ? 0.85 : 0.25;
        pOppBeats = 1 - (1 - pOppBeats) * (1 - pHasJoker * urgencyFactor);
      }

      // If opponent is actively avoiding tricks and has choice, slightly reduce beat chance
      // (they still must play higher if forced or under High Joker, so keep realistic floor).
      if (oppAvoiding && !cardIsTrump && unseenLeadSuit >= 3) {
        pOppBeats *= 0.82;
      }

      pHold *= (1 - Math.max(0, Math.min(0.97, pOppBeats)));
    }

    return Math.max(0.01, Math.min(0.99, pHold));
  }

  // =========================================================================
  // 5. FUTURE HAND RESERVE & JOKER CANDIDATE GENERATOR
  // =========================================================================

  function estimateRemainingCardSafety(card, memory) {
    if (!card) return 0;
    if (card.type === "joker") return 0.96;

    const unseenHigher = memory.getUnseenHigherCount(card);
    if (isTrumpCard(card)) {
      if (unseenHigher === 0) return 0.92;
      return Math.max(0.10, 0.64 - unseenHigher * 0.14);
    }

    if (unseenHigher === 0) {
      const trumpRisk = memory.trumpSuit && memory.unseenTrumps > 0 ? 0.14 : 0;
      return Math.max(0.45, (card.rank === "A" ? 0.84 : 0.68) - trumpRisk);
    }
    return Math.max(0.03, 0.34 - unseenHigher * 0.09);
  }

  function estimateFutureReserve(playerId, excludedCardId, memory) {
    let total = 0;
    for (const card of state.hands[playerId] || []) {
      if (card.id === excludedCardId) continue;
      total += estimateRemainingCardSafety(card, memory);
    }
    return total;
  }

  function buildJokerCandidates(playerId, jokerCard, memory) {
    const isLead = state.currentTrick.length === 0;
    if (!isLead) {
      return [
        { card: jokerCard, action: { jokerMode: "beat" } },
        { card: jokerCard, action: { jokerMode: "duck" } },
      ];
    }

    const candidates = [];
    const trumpSuit = memory.trumpSuit;
    const ownHand = state.hands[playerId] || [];
    const remainingOpponents = getRemainingTrickPlayers(playerId);

    // 1) High Joker in trump suit (guaranteed winner against all standard cards)
    if (trumpSuit) {
      candidates.push({
        card: jokerCard,
        action: { jokerMode: "lead", jokerCommand: "high", jokerSuit: trumpSuit },
      });
    }

    // 2) Best non-trump High Joker suit (pulls enemy Ace/King when safe from trump ruff)
    let bestHighSideSuit = null;
    let bestHighSideScore = -Infinity;
    for (const suit of SUIT_IDS) {
      if (suit === trumpSuit) continue;
      const unseen = memory.unseenSuitCounts[suit] || 0;
      const ownInSuit = ownHand.filter((c) => c.type === "standard" && c.suit === suit);
      const hasKOrQ = ownInSuit.some((c) => c.rank === "K" || c.rank === "Q");
      const hasA = ownInSuit.some((c) => c.rank === "A");
      const knownVoids = remainingOpponents.filter((id) => memory.isVoid(id, suit)).length;
      const score = unseen * 12 - knownVoids * 35 + (hasKOrQ && !hasA ? 24 : 0) - ownInSuit.length * 4;
      if (score > bestHighSideScore) {
        bestHighSideScore = score;
        bestHighSideSuit = suit;
      }
    }
    if (bestHighSideSuit) {
      candidates.push({
        card: jokerCard,
        action: { jokerMode: "lead", jokerCommand: "high", jokerSuit: bestHighSideSuit },
      });
    }

    // 3) Best "take" Joker suit for safely dumping the Joker:
    // pick a NON-trump suit with MAX unseen cards among non-void opponents!
    let bestDumpSuit = null;
    let bestDumpScore = -Infinity;
    for (const suit of SUIT_IDS) {
      const unseen = memory.unseenSuitCounts[suit] || 0;
      const nonVoidOpps = remainingOpponents.filter((id) => !memory.isVoid(id, suit)).length;
      const isTrumpPenalty = suit === trumpSuit ? -45 : 0;
      const score = unseen * 18 + nonVoidOpps * 22 + isTrumpPenalty;
      if (score > bestDumpScore) {
        bestDumpScore = score;
        bestDumpSuit = suit;
      }
    }
    candidates.push({
      card: jokerCard,
      action: { jokerMode: "lead", jokerCommand: "take", jokerSuit: bestDumpSuit || "hearts" },
    });

    return candidates;
  }

  // =========================================================================
  // 6. UNIFIED CARD SCORING + HARD ENDGAME LOOKAHEAD
  // =========================================================================

  function buildPlayerContext(playerId) {
    const player = getPlayerById(playerId);
    const target = getTargetTricks(player);
    const tricks = player?.tricks || 0;
    const cardsLeft = state.hands[playerId]?.length || 0;
    const needed = Math.max(0, target - tricks);
    const isPass = player?.bid === "pass";
    const shouldAvoid = isPass || tricks >= target;
    const zeroDanger = target > 0 && tricks === 0;
    const mustTakeAll = needed > 0 && needed >= cardsLeft;
    const broken = (isPass && tricks > 0) || (!isPass && (tricks > target || needed > cardsLeft));
    const premium = getPremiumInfo(playerId);

    return {
      player,
      playerId,
      target,
      tricks,
      cardsLeft,
      needed,
      isPass,
      shouldAvoid,
      zeroDanger,
      mustTakeAll,
      broken,
      premium,
    };
  }

  function scoreCandidate(playerId, candidate, ctx, memory, difficulty, leaderId) {
    const { card, action } = candidate;
    const isLead = state.currentTrick.length === 0;
    const winProb = estimateWinProbability(playerId, card, action, memory);
    const futureReserve = estimateFutureReserve(playerId, card.id, memory);
    const remainingAfter = Math.max(0, ctx.cardsLeft - 1);
    const power = cardPower(card);
    const isJoker = card.type === "joker";
    const isLeadHighTrumpJoker = isJoker && isLead && action?.jokerCommand === "high"
      && memory.trumpSuit && action.jokerSuit === memory.trumpSuit;

    let score = 0;

    // --- Special Popular 1-card Joker sacrifice (when 2+ opponents bid 1 and bot passed) ---
    if (
      difficulty !== "easy"
      && getHandSize() === 1
      && ctx.isPass
      && isJoker
      && !(ctx.premium.onTrack && ctx.premium.completed >= 4)
    ) {
      const oppOneBidders = (state.players || []).filter((p) => p.id !== playerId && p.bid === 1).length;
      if (oppOneBidders >= 2) {
        if ((!isLead && action?.jokerMode === "beat") || (isLead && action?.jokerCommand === "high")) {
          return { candidate, score: 1500, winProb };
        }
      }
    }

    // =====================================================================
    // BRANCH A: AVOIDING TRICKS (pass OR already took >= target)
    // =====================================================================
    if (ctx.shouldAvoid) {
      const avoidMultiplier = ctx.premium.onTrack ? 1.35 : (ctx.isPass ? 1.15 : 1.0);
      // Hard priority: do NOT win this trick!
      score += (1 - winProb) * 1000 * avoidMultiplier;
      score -= winProb * 1150 * avoidMultiplier;

      // When safely losing this trick, shed the MOST dangerous standard card!
      // A Joker is a SAFETY VALVE when avoiding tricks (it can always duck or lead "take"),
      // NOT a dangerous card to throw away when a standard card already loses safely.
      if (!isJoker) {
        const danger = estimateRemainingCardSafety(card, memory);
        score += (1 - winProb) * (danger * 140 + power * 1.6);
        score -= winProb * power * 1.4;
      }

      if (isJoker) {
        if (!isLead && action?.jokerMode === "beat") {
          // Never beat with a Joker when avoiding tricks!
          score -= 1400;
        } else if (isLead && action?.jokerCommand === "high") {
          score -= 1400;
        } else if (!isLead && action?.jokerMode === "duck") {
          // Save the duckable Joker as a guaranteed escape valve whenever any standard card loses safely.
          score -= remainingAfter >= 1 ? 95 : 15;
        } else if (isLead && action?.jokerCommand === "take") {
          // Leading "take" Joker is a safe escape when winProb is tiny,
          // slightly prefer non-Joker safe exits if we have them.
          score -= 40;
        }
      }

      // Bonus for clearing a short dangerous suit when ducking
      if (!isJoker && winProb < 0.12 && !isTrumpCard(card)) {
        const suitLen = (state.hands[playerId] || []).filter((c) => c.type === "standard" && c.suit === card.suit).length;
        if (suitLen === 1 && (RANK_POWER[card.rank] ?? 0) >= RANK_POWER["Q"]) {
          score += 24;
        }
      }

      // Table war tie-breaker ONLY when safely losing (never overrides own safety!)
      if (difficulty !== "easy" && !isLead && winProb < 0.15) {
        const currentWinner = getCurrentWinningPlay()?.player;
        if (currentWinner && currentWinner.id !== playerId) {
          const wCtx = buildPlayerContext(currentWinner.id);
          if (wCtx.shouldAvoid) {
            score += wCtx.premium.onTrack ? 55 : 28;
          }
          if (currentWinner.id === leaderId && wCtx.shouldAvoid) {
            score += 25;
          }
        }
      }

      return { candidate, score: score - power * 0.001, winProb };
    }

    // =====================================================================
    // BRANCH B: BROKEN BID (e.g. needed > cardsLeft, already >= 1 trick)
    // =====================================================================
    if (ctx.broken && !ctx.zeroDanger) {
      // Bid is already lost, but we're safe from -200.
      // Each trick is +10, plus on Medium/Hard disrupt premium/leader opponents!
      score += winProb * 45;
      score -= winProb * power * 0.35;

      if (difficulty !== "easy" && !isLead) {
        const currentWinner = getCurrentWinningPlay()?.player;
        if (currentWinner && currentWinner.id !== playerId) {
          const wCtx = buildPlayerContext(currentWinner.id);
          const warWeight = difficulty === "hard" ? 1.5 : 1.0;

          if (wCtx.needed > 0 && !wCtx.broken) {
            // Steal trick from opponent trying to fulfill (especially on premium track or zero danger!)
            const stealVal = (wCtx.premium.onTrack ? 150 : 65) + (wCtx.zeroDanger ? 75 : 0);
            score += winProb * stealVal * warWeight;
          } else if (wCtx.shouldAvoid) {
            // Let fulfilled/passing opponent eat an extra trick!
            const feedVal = (wCtx.premium.onTrack ? 160 : 70) + (currentWinner.id === leaderId ? 55 : 0);
            score += (1 - winProb) * feedVal * warWeight;
          }
        }
      }

      return { candidate, score: score - power * 0.001, winProb };
    }

    // =====================================================================
    // BRANCH C: ACTIVELY TAKING TRICKS (needed > 0, or zeroDanger!)
    // =====================================================================
    const expectedAfter = ctx.tricks + winProb;
    const neededAfter = Math.max(0, ctx.target - expectedAfter);
    const reserveGap = futureReserve - neededAfter;
    const ownHand = state.hands[playerId] || [];
    const hasOwnJoker = ownHand.some((c) => c.type === "joker");
    const realZeroEmergency = ctx.zeroDanger && (
      ctx.cardsLeft <= 3
      || (ctx.cardsLeft <= 4 && futureReserve < 1.15)
      || (!hasOwnJoker && futureReserve < 0.75)
    );

    const urgency = ctx.mustTakeAll
      ? 3.4
      : realZeroEmergency
        ? (ctx.cardsLeft <= 2 ? 3.2 : 2.5)
        : (ctx.needed >= remainingAfter ? 2.1 : 1.15);

    // Core win reward (scales smoothly with real multi-seat winProb!)
    score += winProb * 285 * urgency;
    score -= (1 - winProb) * 85 * Math.max(1, ctx.needed);

    // Catastrophic shortfall check: losing this trick makes bid mathematically impossible
    if (remainingAfter < ctx.needed) {
      score -= (1 - winProb) * (ctx.premium.onTrack ? 1200 : 880);
    }

    // Zero-danger emergency (-200 / -250 penalty protection)
    if (ctx.zeroDanger) {
      if (ctx.cardsLeft <= 2) {
        score += winProb * 620;
      } else if (ctx.cardsLeft <= 3 || (!hasOwnJoker && futureReserve < 0.85)) {
        score += winProb * 340;
      }
    }

    // Future reserve health
    if (reserveGap < -0.25) {
      score -= 420 + Math.abs(reserveGap) * 140;
    } else if (reserveGap < 0.45) {
      score -= 65;
    } else {
      score += Math.min(85, reserveGap * 26);
    }

    // Conserve stronger cards when two options have similar winProb
    // (on 4th seat both 8♠ and A♠ have winProb=1 → 8♠ wins;
    //  on 2nd seat A♠ has winProb=0.92 vs 8♠=0.22 → A♠ easily wins!).
    score -= winProb * power * 0.95;

    // When deliberately losing this trick, throw away our weakest / least useful card
    score -= (1 - winProb) * (estimateRemainingCardSafety(card, memory) * 130 + power * 0.8);

    // Joker discipline when needing tricks:
    // Keeping a Joker preserves a guaranteed trick AND late-game control/ducking!
    // Never burn Jokers on Tricks 1–5 when remainingAfter >= needed and not in real emergency.
    if (isJoker) {
      const trickHasBeatJoker = !isLead && (state.currentTrick || []).some((play) => {
        return play?.card?.type === "joker" && (play.jokerMode === "beat" || play.jokerCommand === "high");
      });

      if (isLead && action?.jokerCommand === "take") {
        // NEVER lead "take" Joker when we need tricks!
        score -= 750;
      } else if (!isLead && action?.jokerMode === "duck") {
        // Ducking a Joker when we need tricks is worse than dumping a small standard card
        score -= 420;
      } else {
        const mustSpendJokerNow = ctx.mustTakeAll
          || remainingAfter < ctx.needed
          || (ctx.zeroDanger && ctx.cardsLeft <= 2)
          || (ctx.zeroDanger && ctx.cardsLeft <= 3 && futureReserve < 0.65);

        if (mustSpendJokerNow) {
          score += 110;
        } else {
          // Strong progressive conservation: save Jokers for mid/late tricks instead of Trick 1-4!
          const earlyTax = ctx.cardsLeft >= 7
            ? 680
            : ctx.cardsLeft >= 5
              ? 520
              : ctx.cardsLeft === 4
                ? 320
                : 160;
          score -= earlyTax;

          // Never waste the 2nd Joker on top of the 1st Joker on early/mid tricks when you can keep the master Joker!
          if (trickHasBeatJoker && ctx.cardsLeft >= 4) {
            score -= 260;
          }

          // When leading a Joker early, slightly extra preference to keep it unless we want to pull trumps on Hard late-midgame.
          if (isLead && ctx.cardsLeft >= 6) {
            score -= 120;
          }
        }

        if (isLeadHighTrumpJoker) {
          // Prefer high-trump Joker over risky side-suit high Joker when trumps remain
          score += memory.unseenTrumps > 0 ? 35 : 5;
        }
      }
    }

    // Hard & Medium tactical lead bonuses:
    if (difficulty !== "easy" && isLead && !isJoker) {
      // Pull trumps early when holding top trump + side Aces + need >= 2 tricks
      if (
        isTrumpCard(card)
        && memory.getUnseenHigherCount(card) === 0
        && memory.unseenTrumps > 0
        && ctx.needed >= 2
      ) {
        const hasSideAce = (state.hands[playerId] || []).some((c) => {
          return c.type === "standard" && c.suit !== memory.trumpSuit && c.rank === "A";
        });
        if (hasSideAce) {
          score += difficulty === "hard" ? 55 : 28;
        }
      }

      // Avoid leading a side-suit Ace into a known void opponent who still has trumps
      if (!isTrumpCard(card) && memory.trumpSuit && memory.unseenTrumps > 0) {
        const dangerousRuffers = getRemainingTrickPlayers(playerId).filter((oppId) => {
          return memory.isVoid(oppId, card.suit) && !memory.isVoid(oppId, memory.trumpSuit);
        }).length;
        if (dangerousRuffers > 0) {
          score -= dangerousRuffers * (difficulty === "hard" ? 75 : 45);
        }
      }
    }

    // Secondary table-war bonus on Medium/Hard when own plan is safe
    if (difficulty !== "easy" && !isLead && reserveGap >= 0.45) {
      const currentWinner = getCurrentWinningPlay()?.player;
      if (currentWinner && currentWinner.id !== playerId) {
        const wCtx = buildPlayerContext(currentWinner.id);
        const mult = difficulty === "hard" ? 1.45 : 1.0;
        if (wCtx.needed > 0 && winProb > 0.65) {
          score += (wCtx.premium.onTrack ? 55 : 22) * mult;
        }
        if (wCtx.shouldAvoid && winProb < 0.25) {
          score += (wCtx.premium.onTrack ? 50 : 20) * mult;
        }
        if (currentWinner.id === leaderId) {
          score += (wCtx.shouldAvoid && winProb < 0.25 ? 30 : winProb > 0.65 ? 20 : 0) * mult;
        }
      }
    }

    // Hard mode: exact endgame sequencing bonus for <= 3 cards left!
    // Checks whether winning now vs losing now leaves a clean exact-hit finish.
    if (difficulty === "hard" && ctx.cardsLeft <= 3 && ctx.cardsLeft >= 2) {
      const rest = (state.hands[playerId] || []).filter((c) => c.id !== card.id);
      const guaranteedRest = rest.filter((c) => {
        if (c.type === "joker") return true;
        return memory.getUnseenHigherCount(c) === 0 && (isTrumpCard(c) || !memory.trumpSuit || memory.unseenTrumps === 0);
      }).length;
      const safeLosersRest = rest.filter((c) => {
        if (c.type === "joker") return true; // can duck or lead take
        return !isTrumpCard(c) && memory.getUnseenHigherCount(c) >= 2;
      }).length;

      // If winning this trick completes our exact bid, make sure we won't be forced to overeat next!
      if (ctx.needed === 1 && winProb >= 0.7) {
        if (safeLosersRest >= remainingAfter) {
          score += 75;
        } else if (guaranteedRest > 0 && remainingAfter === 1) {
          // Dangerous: winning now leaves us on lead with a forced winning card -> overeat!
          score -= 130;
        }
      }
      // If we can lose this trick and STILL have enough guaranteed winners left, shedding a non-winner now is golden!
      if (winProb <= 0.15 && guaranteedRest >= ctx.needed) {
        score += 85;
      }
    }

    return { candidate, score: score - power * 0.001, winProb };
  }

  function chooseEasyCard(playerId, legalCards, ctx, memory) {
    const isLead = state.currentTrick.length === 0;
    const candidates = [];

    for (const card of legalCards) {
      if (card.type === "joker") {
        if (isLead) {
          candidates.push({
            card,
            action: ctx.shouldAvoid
              ? { jokerMode: "lead", jokerCommand: "take", jokerSuit: memory.trumpSuit === "hearts" ? "diamonds" : "hearts" }
              : { jokerMode: "lead", jokerCommand: "high", jokerSuit: memory.trumpSuit || "hearts" },
          });
        } else {
          candidates.push({
            card,
            action: { jokerMode: ctx.shouldAvoid ? "duck" : "beat" },
          });
        }
      } else {
        candidates.push({ card, action: null });
      }
    }

    if (ctx.shouldAvoid) {
      // Try to play a non-winning card; among losing cards dump highest standard card.
      const losing = candidates.filter((c) => !simulatePlayWinsNow(playerId, c.card, c.action));
      const pool = losing.length ? losing : candidates;
      pool.sort((a, b) => {
        if (losing.length) {
          const aScore = a.card.type === "joker" ? -10 : cardPower(a.card);
          const bScore = b.card.type === "joker" ? -10 : cardPower(b.card);
          return bScore - aScore;
        }
        return cardPower(a.card) - cardPower(b.card);
      });
      return pool[0];
    }

    // Needs tricks: take with a winning standard card if available, else Joker when urgent, else dump lowest.
    if (!isLead) {
      const winningStd = candidates.filter((c) => c.card.type === "standard" && simulatePlayWinsNow(playerId, c.card, null));
      if (winningStd.length) {
        // On 2nd seat play higher winner; on 4th seat play cheapest winner.
        winningStd.sort((a, b) => {
          return state.currentTrick.length >= 2
            ? cardPower(a.card) - cardPower(b.card)
            : cardPower(b.card) - cardPower(a.card);
        });
        return winningStd[0];
      }
      const jokerBeat = candidates.find((c) => c.card.type === "joker" && c.action?.jokerMode === "beat");
      if (jokerBeat && (ctx.mustTakeAll || (ctx.zeroDanger && ctx.cardsLeft <= 3))) {
        return jokerBeat;
      }
      const nonJokers = candidates.filter((c) => c.card.type !== "joker");
      const dumpPool = nonJokers.length ? nonJokers : candidates;
      dumpPool.sort((a, b) => cardPower(a.card) - cardPower(b.card));
      return dumpPool[0];
    }

    // Easy lead when needing tricks: lead strongest standard card (or Joker if urgent)
    const nonJokers = candidates.filter((c) => c.card.type !== "joker");
    if (nonJokers.length && !ctx.mustTakeAll) {
      nonJokers.sort((a, b) => cardPower(b.card) - cardPower(a.card));
      return nonJokers[0];
    }
    candidates.sort((a, b) => cardPower(b.card) - cardPower(a.card));
    return candidates[0];
  }

  function chooseBotCardV2(playerId) {
    const legalCards = getLegalCards(playerId);
    if (!legalCards.length) return null;

    const difficulty = getDifficulty();
    const memory = buildTableMemory(playerId);
    const ctx = buildPlayerContext(playerId);

    if (difficulty === "easy") {
      const picked = chooseEasyCard(playerId, legalCards, ctx, memory);
      if (picked?.card?.type === "joker" && picked.action) {
        plannedJokerDecision = {
          playerId,
          cardId: picked.card.id,
          trickNumber: state.trickNumber,
          trickLength: state.currentTrick.length,
          action: picked.action,
        };
      }
      return picked?.card || legalCards[0];
    }

    const candidates = [];
    for (const card of legalCards) {
      if (card.type === "joker") {
        candidates.push(...buildJokerCandidates(playerId, card, memory));
      } else {
        candidates.push({ card, action: null });
      }
    }

    const leaderId = getMatchLeaderId();
    const evaluated = candidates
      .map((candidate) => scoreCandidate(playerId, candidate, ctx, memory, difficulty, leaderId))
      .sort((a, b) => b.score - a.score);

    const best = evaluated[0]?.candidate;
    if (best?.card?.type === "joker" && best.action) {
      plannedJokerDecision = {
        playerId,
        cardId: best.card.id,
        trickNumber: state.trickNumber,
        trickLength: state.currentTrick.length,
        action: best.action,
      };
    }

    return best?.card || legalCards[0];
  }

  function getValidPlannedJoker(playerId, cardId = null) {
    if (!plannedJokerDecision) return null;
    if (
      plannedJokerDecision.playerId === playerId
      && plannedJokerDecision.trickNumber === state.trickNumber
      && plannedJokerDecision.trickLength === state.currentTrick.length
      && (!cardId || plannedJokerDecision.cardId === cardId)
    ) {
      return plannedJokerDecision.action;
    }
    return null;
  }

  function chooseLeadJokerActionV2(playerId) {
    const planned = getValidPlannedJoker(playerId);
    if (planned && (planned.jokerCommand === "high" || planned.jokerCommand === "take") && SUIT_IDS.includes(planned.jokerSuit)) {
      return { jokerCommand: planned.jokerCommand, jokerSuit: planned.jokerSuit };
    }

    const memory = buildTableMemory(playerId);
    const ctx = buildPlayerContext(playerId);
    const jokerCard = (state.hands[playerId] || []).find((c) => c.type === "joker")
      || { id: "joker-virtual", type: "joker" };
    const candidates = buildJokerCandidates(playerId, jokerCard, memory);
    const leaderId = getMatchLeaderId();
    const difficulty = getDifficulty();
    const best = candidates
      .map((candidate) => scoreCandidate(playerId, candidate, ctx, memory, difficulty, leaderId))
      .sort((a, b) => b.score - a.score)[0]?.candidate?.action;

    return {
      jokerCommand: best?.jokerCommand === "take" ? "take" : "high",
      jokerSuit: SUIT_IDS.includes(best?.jokerSuit) ? best.jokerSuit : (memory.trumpSuit || "hearts"),
    };
  }

  function chooseJokerModeV2(playerId, card) {
    if (state.currentTrick.length === 0) return "lead";

    const planned = getValidPlannedJoker(playerId, card?.id);
    if (planned && (planned.jokerMode === "beat" || planned.jokerMode === "duck")) {
      return planned.jokerMode;
    }

    const memory = buildTableMemory(playerId);
    const ctx = buildPlayerContext(playerId);
    if (ctx.shouldAvoid) {
      // Allow 1-card Popular Joker sacrifice on Medium/Hard
      if (getDifficulty() !== "easy" && getHandSize() === 1 && ctx.isPass) {
        const oppOnes = (state.players || []).filter((p) => p.id !== playerId && p.bid === 1).length;
        if (oppOnes >= 2 && !(ctx.premium.onTrack && ctx.premium.completed >= 4)) {
          return "beat";
        }
      }
      return "duck";
    }
    if (ctx.broken && !ctx.zeroDanger) {
      const wPlayer = getCurrentWinningPlay()?.player;
      const wCtx = wPlayer ? buildPlayerContext(wPlayer.id) : null;
      return wCtx && wCtx.needed > 0 && wCtx.premium.onTrack ? "beat" : "duck";
    }
    return "beat";
  }

  // =========================================================================
  // 7. INSTALL GLOBAL AI HOOKS WITH UNBREAKABLE FINAL LEGAL GUARD
  // =========================================================================

  function chooseSafeFallbackCard(playerId, legalCards) {
    if (!legalCards.length) return null;
    const standards = legalCards.filter((card) => card.type !== "joker");
    const pool = standards.length ? standards : legalCards;
    return [...pool].sort((a, b) => cardPower(a) - cardPower(b))[0];
  }

  chooseBotTrump = function guardedChooseBotTrumpV2(playerId) {
    try {
      const suit = chooseBotTrumpV2(playerId);
      if (suit === "no-trump" || SUIT_IDS.includes(suit)) {
        return suit;
      }
    } catch (error) {
      console.warn("Joker Bot AI v2 trump fallback", error);
    }
    return SUIT_IDS[0];
  };

  chooseBotBid = function guardedChooseBotBidV2(playerId) {
    try {
      const bid = chooseBotBidV2(playerId);
      if (
        (typeof isFourHundredPulka === "function" && isFourHundredPulka())
        || isBidAllowedForCurrentTurn(bid)
      ) {
        return bid;
      }
    } catch (error) {
      console.warn("Joker Bot AI v2 bid fallback", error);
    }
    return closestLegalBid(0);
  };

  chooseBotCard = function guardedChooseBotCardV2(playerId) {
    const legalCards = getLegalCards(playerId);
    if (!legalCards.length) return null;

    try {
      const chosen = chooseBotCardV2(playerId);
      if (chosen && legalCards.some((card) => card.id === chosen.id)) {
        return chosen;
      }
      console.warn("Joker Bot AI v2 guard replaced non-legal card", { playerId, chosenId: chosen?.id });
    } catch (error) {
      console.warn("Joker Bot AI v2 play fallback", { playerId, error });
    }

    return chooseSafeFallbackCard(playerId, legalCards);
  };

  chooseLeadJokerAction = function guardedChooseLeadJokerActionV2(playerId) {
    try {
      const action = chooseLeadJokerActionV2(playerId);
      if (
        action
        && (action.jokerCommand === "high" || action.jokerCommand === "take")
        && SUIT_IDS.includes(action.jokerSuit)
      ) {
        return action;
      }
    } catch (error) {
      console.warn("Joker Bot AI v2 lead joker fallback", error);
    }
    return { jokerCommand: "high", jokerSuit: getTrumpSuitSafe() || "hearts" };
  };

  chooseJokerMode = function guardedChooseJokerModeV2(playerId, card) {
    try {
      const mode = chooseJokerModeV2(playerId, card);
      if (state.currentTrick.length === 0) return "lead";
      if (mode === "beat" || mode === "duck") return mode;
    } catch (error) {
      console.warn("Joker Bot AI v2 joker mode fallback", error);
    }
    return state.currentTrick.length === 0 ? "lead" : "duck";
  };

  // Replace random chooseLeadJokerSuit so simulations stay deterministic everywhere
  chooseLeadJokerSuit = function deterministicLeadJokerSuitV2(playerId) {
    return chooseLeadJokerActionV2(playerId).jokerSuit;
  };

  // Track human bidding tendency cleanly from scored-game events
  window.addEventListener("joker-game-scored", () => {
    const human = getPlayerById("human");
    if (!human || human.bid === null || human.bid === "pass") return;
    if (typeof isFourHundredPulka === "function" && isFourHundredPulka()) return;
    const bidNum = Number(human.bid) || 0;
    humanTendency.games += 1;
    if ((human.tricks || 0) < bidNum) humanTendency.overbids += 1;
    else if ((human.tricks || 0) > bidNum) humanTendency.underbids += 1;
  });

  window.JokerBotAIv2 = Object.freeze({
    version: 2,
    getDifficulty,
    buildTableMemory,
    evaluateHandStrength,
    estimateWinProbability,
    inspect(playerId) {
      const memory = buildTableMemory(playerId);
      const ctx = buildPlayerContext(playerId);
      const legalCards = getLegalCards(playerId);
      const difficulty = getDifficulty();
      const leaderId = getMatchLeaderId();
      const candidates = [];
      for (const card of legalCards) {
        if (card.type === "joker") candidates.push(...buildJokerCandidates(playerId, card, memory));
        else candidates.push({ card, action: null });
      }
      return candidates
        .map((candidate) => scoreCandidate(playerId, candidate, ctx, memory, difficulty, leaderId))
        .sort((a, b) => b.score - a.score);
    },
  });
})();
