// ==UserScript==
// @name         AMQ Song Artist Mode v3
// @namespace    https://github.com/ItzameRL
// @version      3.1.1
// @description  Makes you able to play song/artist with other people who have this script installed. Includes dropdown (with auto-update) and scoretable.
// @author       ItzameRL forked from (4Lajf (forked from Zolhungaj))
// @match        https://*.animemusicquiz.com/*
// @run-at       document-idle
// @noframes
// @grant        none
// @downloadURL  https://github.com/ItzameRL/amq-scripts/raw/main/amqBetterSongArtist/amqBetterSongArtist.user.js
// @updateURL    https://github.com/ItzameRL/amq-scripts/raw/main/amqBetterSongArtist/amqBetterSongArtist.user.js
// @require      https://github.com/amq-script-project/AMQ-Scripts/raw/master/gameplay/simpleLogger.js
// @require      https://raw.githubusercontent.com/TheJoseph98/AMQ-Scripts/master/common/amqScriptInfo.js
// @copyright    MIT license
// ==/UserScript==

/* Limits how many songs can be rendered when you type a keyword (AMQ's anime dropdown uses 25). Larger number means more lag and requires more computing power. */
let dropdownListLimit = 25;
/* Default values used only when no saved settings exist in localStorage ("SASettings").
0 - Strict Mode: Case-sensitive and special-character-sensitive exact match against AMQ songInfo
1 - Lax Mode: Case-insensitive match ignoring special characters against AMQ songInfo */
let defaultMode = 1;
let enableDropdowns = true;
let sendTeamMessages = true;
let localOnly = false;

/* The rest of the script */
const SCRIPT_VERSION = "3.1.0";
const SETTINGS_STORAGE_KEY = "SASettings";
const CACHE_TTL_MS = 86_400_000; // 24 hours
const ARTIST_DELIMITER = "||";
const INPUT_DEBOUNCE_MS = 75;
const MAX_CHAT_LENGTH = 150;
const TEAM_SUBMIT_DELAY_MS = 500;
const POINTS_CHUNK_DELAY_MS = 400;
const SA_SCOREBOARD_ID = "sa-scoreboard-container";
const SA_SCOREBOARD_ENTRIES_ID = "sa-scoreboard-entries";
const SA_SCOREBOARD_GAP_PX = 12;

// Separators are ignored (not validated): , : ・ × plus spaced connectors and spaced x/X
const ARTIST_SEPARATOR_REGEX =
    /(?:\s*[,:・×]\s*(?:(?:feat\.?|featuring|ft\.?|&|and|with|meets)\s+)?|\s+(?:feat\.?|featuring|ft\.?|&|and|with|meets|x)\s+)/i;

const ROUND_STATE_CLASSES = ["rightAnswer", "wrongAnswer", "correct", "incorrect"];
const PAD_PROPS = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"];
const MARGIN_PROPS = ["marginTop", "marginRight", "marginBottom", "marginLeft"];
const FONT_PROPS = ["fontFamily", "fontSize", "fontStyle", "lineHeight", "letterSpacing"];
const CELL_TEXT_PROPS = [...FONT_PROPS, ...PAD_PROPS, ...MARGIN_PROPS, "minWidth"];
const ENTRIES_STYLE_PROPS = [
    ...PAD_PROPS,
    ...MARGIN_PROPS,
    "overflowY",
    "color",
    "fontFamily",
    "fontSize",
    "textAlign",
    "lineHeight",
];
const SUBTREE_STYLE_PROPS = [
    "backgroundColor",
    "color",
    ...FONT_PROPS,
    "fontWeight",
    "textAlign",
    "textShadow",
    ...PAD_PROPS,
    ...MARGIN_PROPS,
    "borderRadius",
    "borderBottom",
    "overflowY",
    "display",
    "flexDirection",
    "alignItems",
    "justifyContent",
];
const SHELL_STYLE_PROPS = [
    "backgroundColor",
    "backgroundImage",
    "borderRadius",
    "borderTop",
    "borderRight",
    "borderBottom",
    "borderLeft",
    "boxShadow",
    ...PAD_PROPS,
    "color",
    "fontFamily",
    "fontSize",
    "textShadow",
    "textAlign",
    "zIndex",
    "overflowX",
    "overflowY",
];
const ROW_STYLE_PROPS = [
    "display",
    "alignItems",
    "justifyContent",
    "gap",
    ...PAD_PROPS,
    ...MARGIN_PROPS,
    "lineHeight",
    "backgroundColor",
    "borderBottom",
    "textAlign",
    "fontFamily",
    "fontSize",
];

let enableScript = false,
    playerDataReady = false,
    playerData = {},
    titleCatalog = [],
    artistCatalog = [],
    cacheFetchPromise = null,
    saScoreboardResizeObserver = null,
    saObservedScoreboardEl = null,
    saPositionRafId = null,
    saOrigElements = null;

const saRowCache = new Map();

// listeners
let quizReadyRigTracker, answerResultsRigTracker, joinLobbyListener, spectateLobbyListener, quizEndTracker;
let isCoreInitialized = false;
let isSetupDone = false;
let loadAttempts = 0;
const MAX_LOAD_ATTEMPTS = 120; // 60 seconds at 500ms

function getListenerCtor() {
    return typeof Listener === "function"
        ? Listener
        : typeof window.Listener === "function"
          ? window.Listener
          : null;
}


function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadSettings() {
    try {
        const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (!raw) {
            return;
        }
        const saved = JSON.parse(raw);
        if (saved && typeof saved === "object") {
            if (typeof saved.enableDropdowns === "boolean") {
                enableDropdowns = saved.enableDropdowns;
            }
            if (saved.defaultMode === 0 || saved.defaultMode === 1) {
                defaultMode = saved.defaultMode;
            }
            if (typeof saved.sendTeamMessages === "boolean") {
                sendTeamMessages = saved.sendTeamMessages;
            }
            if (typeof saved.localOnly === "boolean") {
                localOnly = saved.localOnly;
            }
        }
    } catch (error) {
        console.warn("S/A Mode: Failed to load saved settings, using defaults.", error);
    }
}

function saveSettings() {
    try {
        localStorage.setItem(
            SETTINGS_STORAGE_KEY,
            JSON.stringify({
                enableDropdowns,
                defaultMode,
                sendTeamMessages,
                localOnly,
            })
        );
    } catch (error) {
        console.warn("S/A Mode: Failed to save settings.", error);
    }
}

function escapeRegexLiteral(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildAmqSearchPattern(rawInput) {
    if (typeof rawInput !== "string") {
        return "";
    }
    const queryFn =
        typeof createAnimeSearchRegexQuery === "function"
            ? createAnimeSearchRegexQuery
            : typeof window.createAnimeSearchRegexQuery === "function"
              ? window.createAnimeSearchRegexQuery
              : null;
    if (queryFn) {
        try {
            return String(queryFn(rawInput) ?? "").trim();
        } catch (err) {
            console.warn("S/A Mode: createAnimeSearchRegexQuery failed, falling back to literal regex.", err);
        }
    }
    return escapeRegexLiteral(rawInput.trim());
}

function compileAmqSearchRegex(pattern, flags = "i") {
    if (!pattern) {
        return null;
    }
    try {
        return new RegExp(pattern, flags);
    } catch {
        return null;
    }
}

function compareAmqSuggestions(a, b) {
    if (a.raw.length !== b.raw.length) {
        return a.raw.length - b.raw.length;
    }
    if (a.raw === b.raw) {
        return 0;
    }
    return a.raw < b.raw ? -1 : 1;
}

// Aggressive normalization for Lax Mode grading (case-insensitive, ignores special chars, spaces, and Latin diacritics)
function normalizeLax(str) {
    if (typeof str !== "string") {
        return "";
    }
    return str
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .normalize("NFC")
        .replace(/[^\p{L}\p{N}]+/gu, "")
        .toLowerCase();
}

// Standard 2-word swap key for Lax Mode artist matching (e.g. "uesaka sumire" <-> "Sumire Uesaka")
function normalizeLaxTwoWordKey(str) {
    if (typeof str !== "string") {
        return "";
    }
    const rawParts = str.trim().split(/[\s,]+/).filter(Boolean);
    if (rawParts.length !== 2) {
        return "";
    }
    const parts = rawParts.map(normalizeLax);
    if (!parts[0] || !parts[1]) {
        return "";
    }
    return parts.sort().join(" ");
}

function buildSearchCatalog(list) {
    if (!Array.isArray(list)) {
        return [];
    }
    return list
        .filter((item) => typeof item === "string")
        .map((raw) => ({
            raw,
            noApos: raw.includes("'") ? raw.replace(/'/g, "") : null,
        }));
}

function safeParseArray(key) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) {
            return null;
        }
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
    } catch {
        return null;
    }
}

function clearStyleProps(el, props) {
    for (const prop of props) {
        el.style.removeProperty(prop);
    }
}

function copyComputedStyles(src, dest, props) {
    const cs = window.getComputedStyle(src);
    for (const prop of props) {
        if (cs[prop]) {
            dest.style[prop] = cs[prop];
        }
    }
    return cs;
}

function ensurePlayerData() {
    if (typeof quiz === "undefined" || !quiz.players) {
        return false;
    }
    for (const entryId in quiz.players) {
        if (!playerData[entryId]) {
            playerData[entryId] = {
                rig: 0,
                name: quiz.players[entryId]._name,
            };
        }
    }
    playerDataReady = Object.keys(quiz.players).length > 0;
    return playerDataReady;
}

function getOriginalScoreboardElements() {
    if (typeof quiz === "undefined" || !quiz.scoreboard?.playerEntries) {
        saOrigElements = null;
        return null;
    }

    const entryEls = [];
    for (const entryId in quiz.scoreboard.playerEntries) {
        const el = quiz.scoreboard.playerEntries[entryId]?.$entry?.[0];
        if (el && el.isConnected) {
            entryEls.push(el);
        }
    }
    if (entryEls.length === 0) {
        saOrigElements = null;
        return null;
    }

    // Reuse cached references while all current player rows remain inside the same container
    if (
        saOrigElements?.origContainerEl?.isConnected &&
        saOrigElements?.entriesContainerEl?.isConnected &&
        saOrigElements.origContainerEl.contains(saOrigElements.entriesContainerEl) &&
        entryEls.every((el) => saOrigElements.entriesContainerEl.contains(el))
    ) {
        return saOrigElements;
    }

    // Nearest common ancestor holding all player rows
    let entriesContainerEl = entryEls[0].parentElement;
    while (entriesContainerEl && !entryEls.every((el) => entriesContainerEl.contains(el))) {
        entriesContainerEl = entriesContainerEl.parentElement;
    }
    if (!entriesContainerEl) {
        saOrigElements = null;
        return null;
    }

    const isTransparent = (color) => !color || color === "transparent" || color === "rgba(0, 0, 0, 0)";
    const containsStandingsLabel = (el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            if (node.textContent?.trim().toLowerCase() === "standings") {
                return true;
            }
        }
        return false;
    };
    const isUnsafeRoot = (el) =>
        !el ||
        el === document.body ||
        el === document.documentElement ||
        Boolean(el.querySelector?.("#qpAnswerInputContainer, video"));

    let origContainerEl = null;
    const knownContainer = document.getElementById("qpStandingContainer");
    if (knownContainer && knownContainer.contains(entriesContainerEl) && !isUnsafeRoot(knownContainer)) {
        const cs = window.getComputedStyle(knownContainer);
        if (!isTransparent(cs.backgroundColor) || cs.boxShadow !== "none") {
            origContainerEl = knownContainer;
        }
    }

    if (!origContainerEl) {
        let curr = entriesContainerEl;
        let bgFallback = null;
        for (let depth = 0; depth < 5 && curr && !isUnsafeRoot(curr); depth++) {
            const cs = window.getComputedStyle(curr);
            const hasCardBg = !isTransparent(cs.backgroundColor) || cs.boxShadow !== "none";
            if (hasCardBg && !bgFallback) {
                bgFallback = curr;
            }
            if (hasCardBg && containsStandingsLabel(curr)) {
                origContainerEl = curr;
                break;
            }
            curr = curr.parentElement;
        }
        origContainerEl = origContainerEl || bgFallback || knownContainer || entriesContainerEl;
    }

    saOrigElements = { origContainerEl, entriesContainerEl };
    return saOrigElements;
}

function getNodePath(root, target) {
    if (!root || !target || !root.contains(target)) {
        return null;
    }
    const path = [];
    let curr = target;
    while (curr && curr !== root) {
        const parent = curr.parentElement;
        if (!parent) {
            return null;
        }
        path.unshift(Array.prototype.indexOf.call(parent.children, curr));
        curr = parent;
    }
    return curr === root ? path : null;
}

function followNodePath(root, path) {
    if (!root || !path) {
        return null;
    }
    let curr = root;
    for (const idx of path) {
        curr = curr?.children?.[idx];
        if (!curr) {
            return null;
        }
    }
    return curr;
}

function copySubtreeIdStyles(origRoot, cloneRoot, skipEl) {
    const origChildren = origRoot.children;
    const cloneChildren = cloneRoot.children;
    for (let i = 0; i < Math.min(origChildren.length, cloneChildren.length); i++) {
        const origChild = origChildren[i];
        const cloneChild = cloneChildren[i];
        if (cloneChild === skipEl) {
            continue;
        }
        if (origChild.id) {
            const cs = copyComputedStyles(origChild, cloneChild, SUBTREE_STYLE_PROPS);
            if (cs.maxHeight && cs.maxHeight !== "none") {
                cloneChild.style.maxHeight = cs.maxHeight;
            }
        }
        copySubtreeIdStyles(origChild, cloneChild, skipEl);
    }
}

function buildSaScoreboardShell(origContainerEl, entriesContainerEl) {
    const shell = document.createElement("div");
    shell.id = SA_SCOREBOARD_ID;
    shell.className = "sa-scoreboard-container";

    const shellCs = copyComputedStyles(origContainerEl, shell, SHELL_STYLE_PROPS);
    if (shellCs.maxHeight && shellCs.maxHeight !== "none") {
        shell.style.maxHeight = shellCs.maxHeight;
    }
    shell.style.display = "flex";
    shell.style.flexDirection = "column";
    shell.style.height = "auto";
    shell.style.minHeight = "0";
    shell.style.boxSizing = "border-box";

    // Find and clone ONLY the header element (no team wrappers or intermediate entry containers)
    let origHeaderEl = null;
    const walker = document.createTreeWalker(origContainerEl, NodeFilter.SHOW_TEXT);
    let textNode;
    while ((textNode = walker.nextNode())) {
        if (textNode.textContent?.trim().toLowerCase() === "standings") {
            let candidate = textNode.parentElement;
            while (
                candidate &&
                candidate !== origContainerEl &&
                window.getComputedStyle(candidate).display === "inline"
            ) {
                candidate = candidate.parentElement;
            }
            if (candidate && candidate !== origContainerEl) {
                origHeaderEl = candidate;
            }
            break;
        }
    }

    if (origHeaderEl) {
        const headerClone = origHeaderEl.cloneNode(true);
        copySubtreeIdStyles(origHeaderEl, headerClone, null);
        copyComputedStyles(origHeaderEl, headerClone, SUBTREE_STYLE_PROPS);
        headerClone.style.flexShrink = "0";
        headerClone.removeAttribute("id");
        headerClone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
        clearStyleProps(headerClone, ["top", "right", "bottom", "left", "height"]);
        headerClone.style.position = "static";
        headerClone.style.transform = "none";
        headerClone.dataset.saHeader = "1";

        const headerWalker = document.createTreeWalker(headerClone, NodeFilter.SHOW_TEXT);
        let hNode;
        while ((hNode = headerWalker.nextNode())) {
            if (hNode.textContent?.trim().toLowerCase() === "standings") {
                hNode.textContent = hNode.textContent.replace(/standings/i, "S/A Standings");
                break;
            }
        }
        shell.appendChild(headerClone);
    } else {
        const header = document.createElement("div");
        header.className = "sa-scoreboard-fallback-header";
        header.dataset.saHeader = "1";
        header.textContent = "S/A Standings";
        shell.appendChild(header);
    }

    const saEntriesEl = document.createElement("div");
    saEntriesEl.id = SA_SCOREBOARD_ENTRIES_ID;
    saEntriesEl.className = "sa-scoreboard-entries";
    const entriesCs = copyComputedStyles(entriesContainerEl, saEntriesEl, ENTRIES_STYLE_PROPS);
    const shellPadBottom = Number.parseFloat(shellCs.paddingBottom) || 0;
    const entriesPadBottom = Number.parseFloat(entriesCs.paddingBottom) || 0;
    if (shellPadBottom + entriesPadBottom < 4) {
        saEntriesEl.style.paddingBottom = "6px";
    }
    if (entriesCs.maxHeight && entriesCs.maxHeight !== "none") {
        saEntriesEl.style.maxHeight = entriesCs.maxHeight;
    }
    saEntriesEl.style.display = "flex";
    saEntriesEl.style.flexDirection = "column";
    saEntriesEl.style.position = "relative";
    saEntriesEl.style.height = "auto";
    saEntriesEl.style.minHeight = "0";
    shell.appendChild(saEntriesEl);

    return shell;
}

function findOriginalRowParts(entry, origEntryEl) {
    const nameEl =
        entry?.$name?.[0] && origEntryEl.contains(entry.$name[0])
            ? entry.$name[0]
            : origEntryEl.querySelector(".qpsPlayerName");

    let scoreEl =
        entry?.$score?.[0] && origEntryEl.contains(entry.$score[0])
            ? entry.$score[0]
            : origEntryEl.querySelector(".qpsPlayerScore, .qpsPlayerPoints");

    if (!scoreEl) {
        for (const el of origEntryEl.querySelectorAll("[data-content], [data-original-title], [title]")) {
            const hint = `${el.getAttribute("data-content") || ""} ${el.getAttribute("data-original-title") || ""} ${el.getAttribute("title") || ""}`
                .trim()
                .toLowerCase();
            if (hint === "points" || hint.includes("points")) {
                scoreEl = el;
                break;
            }
        }
    }

    let rankEl =
        (entry?.$rank?.[0] && origEntryEl.contains(entry.$rank[0]) ? entry.$rank[0] : null) ||
        (entry?.$position?.[0] && origEntryEl.contains(entry.$position[0]) ? entry.$position[0] : null) ||
        origEntryEl.querySelector(".qpsPlayerRank, .qpsPlayerPosition");

    // Fallback by visual leaf order before the name: [Rank] [Points] ([extra script cols...]) [Name]
    if ((!rankEl || !scoreEl) && nameEl) {
        const leaves = [];
        origEntryEl.querySelectorAll("*").forEach((el) => {
            if (
                el.children.length === 0 &&
                el !== nameEl &&
                (el.compareDocumentPosition(nameEl) & Node.DOCUMENT_POSITION_FOLLOWING) &&
                (el.textContent?.trim() ?? "") !== ""
            ) {
                leaves.push(el);
            }
        });
        if (!rankEl && leaves.length >= 1) {
            rankEl = leaves[0];
        }
        if (!scoreEl) {
            scoreEl = leaves.find((el) => el !== rankEl) ?? null;
        }
    }

    return { rankEl, scoreEl, nameEl };
}

function buildSaScoreboardRow({ entry, origEntryEl, name }) {
    const { rankEl: origRankEl, scoreEl: origScoreEl, nameEl: origNameEl } = findOriginalRowParts(entry, origEntryEl);
    const rankPath = getNodePath(origEntryEl, origRankEl);
    const scorePath = getNodePath(origEntryEl, origScoreEl);
    const namePath = getNodePath(origEntryEl, origNameEl);

    const rowClone = origEntryEl.cloneNode(true);
    rowClone.removeAttribute("id");
    rowClone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    rowClone
        .querySelectorAll("[data-toggle], [data-content], [data-original-title], [aria-describedby], [title]")
        .forEach((el) => {
            el.removeAttribute("data-toggle");
            el.removeAttribute("data-content");
            el.removeAttribute("data-original-title");
            el.removeAttribute("aria-describedby");
            el.removeAttribute("title");
        });

    const clonedRankEl = followNodePath(rowClone, rankPath);
    const clonedScoreEl = followNodePath(rowClone, scorePath);
    const clonedNameEl = followNodePath(rowClone, namePath);

    // Strip anime guess right/wrong state classes while preserving .self glow
    const hadRoundStateClass = [origEntryEl, origNameEl].some(
        (el) => el && ROUND_STATE_CLASSES.some((cls) => el.classList.contains(cls))
    );
    rowClone.classList.remove(...ROUND_STATE_CLASSES);
    clonedNameEl?.classList.remove(...ROUND_STATE_CLASSES);

    // Copy row & cell typography/spacing while unconditionally neutralizing positioning/sorting rules
    const origEntryCs = copyComputedStyles(origEntryEl, rowClone, ROW_STYLE_PROPS);
    clearStyleProps(rowClone, ["top", "right", "bottom", "left", "inset", "transform", "translate", "order"]);
    rowClone.style.position = "relative";
    rowClone.style.inset = "auto";
    rowClone.style.top = "auto";
    rowClone.style.right = "auto";
    rowClone.style.bottom = "auto";
    rowClone.style.left = "auto";
    rowClone.style.transform = "none";
    rowClone.style.translate = "none";
    rowClone.style.float = "none";
    rowClone.style.height = "auto";
    rowClone.style.width = "auto";
    rowClone.style.flexShrink = "0";
    rowClone.style.boxSizing = "border-box";
    if (origEntryCs.display === "inline") {
        rowClone.style.display = "flex";
        rowClone.style.alignItems = "center";
    }
    if (origEntryCs.height && origEntryCs.height !== "auto") {
        rowClone.style.minHeight = origEntryCs.height;
    }

    if (origRankEl && clonedRankEl) {
        copyComputedStyles(origRankEl, clonedRankEl, [...CELL_TEXT_PROPS, "color", "textShadow", "fontWeight"]);
        clonedRankEl.style.whiteSpace = "nowrap";
    }

    let scoreCs = null;
    if (origScoreEl && clonedScoreEl) {
        scoreCs = copyComputedStyles(origScoreEl, clonedScoreEl, [...CELL_TEXT_PROPS, "color", "textShadow"]);
        const innerWeightEl = origScoreEl.querySelector("b, strong") || origScoreEl;
        clonedScoreEl.style.fontWeight = window.getComputedStyle(innerWeightEl).fontWeight;
        clonedScoreEl.style.whiteSpace = "nowrap";
        clonedScoreEl.title = "S/A Points";
    }

    let nameCs = null;
    if (origNameEl && clonedNameEl) {
        const nameProps =
            hadRoundStateClass && !origNameEl.classList.contains("self")
                ? [...CELL_TEXT_PROPS, "fontWeight"]
                : [...CELL_TEXT_PROPS, "color", "textShadow", "fontWeight"];
        nameCs = copyComputedStyles(origNameEl, clonedNameEl, nameProps);
        clonedNameEl.style.overflow = "hidden";
        clonedNameEl.style.textOverflow = "ellipsis";
        clonedNameEl.style.whiteSpace = "nowrap";
    }

    // Ensure clean breathing room between S/A points and player name once extra columns are removed
    if (clonedScoreEl && clonedNameEl && scoreCs && nameCs) {
        const gap = (Number.parseFloat(scoreCs.marginRight) || 0) + (Number.parseFloat(nameCs.marginLeft) || 0);
        if (gap < 4) {
            clonedScoreEl.style.marginRight = "6px";
        }
    }

    // Remove extra injected text columns (e.g. cloned third-party rig counts)
    const keepSet = new Set([clonedRankEl, clonedScoreEl, clonedNameEl].filter(Boolean));
    const isProtected = (el) => {
        for (const kept of keepSet) {
            if (el.contains(kept) || kept.contains(el)) {
                return true;
            }
        }
        return false;
    };
    rowClone.querySelectorAll("*").forEach((el) => {
        if (rowClone.contains(el) && !isProtected(el) && (el.textContent?.trim() ?? "") !== "") {
            el.remove();
        }
    });

    return {
        origEntryEl,
        name,
        rowEl: rowClone,
        rankEl: clonedRankEl,
        scoreEl: clonedScoreEl,
    };
}

function positionSaScoreboard() {
    const saContainer = document.getElementById(SA_SCOREBOARD_ID);
    if (!saContainer) {
        return;
    }

    const found = getOriginalScoreboardElements();
    if (!found) {
        saContainer.style.display = "none";
        return;
    }

    const { origContainerEl } = found;
    const origCs = window.getComputedStyle(origContainerEl);
    const origRect = origContainerEl.getBoundingClientRect();
    const origVisible =
        origCs.display !== "none" &&
        origCs.visibility !== "hidden" &&
        origRect.width > 0 &&
        origRect.height > 0;

    if (!enableScript || !origVisible) {
        saContainer.style.display = "none";
        return;
    }

    saContainer.style.display = "flex";
    saContainer.style.boxSizing = "border-box";
    saContainer.style.height = "auto";
    saContainer.style.width = `${Math.round(origRect.width)}px`;
    saContainer.style.right = "auto";
    saContainer.style.bottom = "auto";
    saContainer.style.transform = "none";
    saContainer.style.translate = "none";
    saContainer.style.float = "none";
    saContainer.style.marginTop = "0";
    saContainer.style.marginRight = "0";
    saContainer.style.marginBottom = "0";
    saContainer.style.marginLeft = "0";

    const targetTop = origRect.bottom + SA_SCOREBOARD_GAP_PX;
    const targetLeft = origRect.left;

    if (origCs.position === "fixed") {
        saContainer.style.position = "fixed";
        saContainer.style.top = `${Math.round(targetTop)}px`;
        saContainer.style.left = `${Math.round(targetLeft)}px`;
    } else {
        saContainer.style.position = "absolute";
        const refEl = saContainer.offsetParent || origContainerEl.parentElement || document.body;
        const refRect = refEl.getBoundingClientRect();
        const refCs = window.getComputedStyle(refEl);
        const refTop = refRect.top + (Number.parseFloat(refCs.borderTopWidth) || 0);
        const refLeft = refRect.left + (Number.parseFloat(refCs.borderLeftWidth) || 0);

        saContainer.style.top = `${Math.round(targetTop - refTop + refEl.scrollTop)}px`;
        saContainer.style.left = `${Math.round(targetLeft - refLeft + refEl.scrollLeft)}px`;
    }

    // Cancel out any remaining offset from transformed/scaled ancestors or containing-block quirks
    const saRect = saContainer.getBoundingClientRect();
    const dx = targetLeft - saRect.left;
    const dy = targetTop - saRect.top;
    if (Math.abs(dx) > 0.5) {
        const curLeft = Number.parseFloat(saContainer.style.left) || 0;
        const scaleX = saContainer.offsetWidth > 0 ? saRect.width / saContainer.offsetWidth : 1;
        saContainer.style.left = `${Math.round(curLeft + dx / (scaleX || 1))}px`;
    }
    if (Math.abs(dy) > 0.5) {
        const curTop = Number.parseFloat(saContainer.style.top) || 0;
        const scaleY = saContainer.offsetHeight > 0 ? saRect.height / saContainer.offsetHeight : 1;
        saContainer.style.top = `${Math.round(curTop + dy / (scaleY || 1))}px`;
    }

    // Slightly scale "S/A Standings" down only if the card is too narrow to keep it on one line
    const headerEl = saContainer.querySelector("[data-sa-header='1']");
    if (headerEl) {
        if (!headerEl.dataset.saOrigFontSize) {
            headerEl.dataset.saOrigFontSize = window.getComputedStyle(headerEl).fontSize;
        }
        headerEl.style.whiteSpace = "nowrap";
        headerEl.style.fontSize = headerEl.dataset.saOrigFontSize;
        const baseSize = Number.parseFloat(headerEl.dataset.saOrigFontSize);
        if (baseSize > 10 && headerEl.clientWidth > 0 && headerEl.scrollWidth > headerEl.clientWidth) {
            const scale = Math.max(0.7, headerEl.clientWidth / headerEl.scrollWidth);
            headerEl.style.fontSize = `${Math.floor(baseSize * scale * 10) / 10}px`;
        }
    }
}

function scheduleSaScoreboardPosition() {
    if (saPositionRafId !== null) {
        return;
    }
    saPositionRafId = requestAnimationFrame(() => {
        saPositionRafId = null;
        positionSaScoreboard();
    });
}

function ensureScoreboard(shouldPosition = true) {
    const found = getOriginalScoreboardElements();
    if (!found) {
        return false;
    }

    const { origContainerEl, entriesContainerEl } = found;
    let saContainer = document.getElementById(SA_SCOREBOARD_ID);

    if (
        !saContainer ||
        !saContainer.isConnected ||
        saContainer.previousElementSibling !== origContainerEl ||
        saObservedScoreboardEl !== origContainerEl
    ) {
        saContainer?.remove();
        saRowCache.clear();
        saContainer = buildSaScoreboardShell(origContainerEl, entriesContainerEl);
        origContainerEl.after(saContainer);

        if (typeof ResizeObserver !== "undefined") {
            saScoreboardResizeObserver?.disconnect();
            saScoreboardResizeObserver = new ResizeObserver(scheduleSaScoreboardPosition);
            saScoreboardResizeObserver.observe(origContainerEl);
        }
        saObservedScoreboardEl = origContainerEl;
    }

    if (shouldPosition) {
        positionSaScoreboard();
    }
    return true;
}

function incrementPlayerRig(sender) {
    if (typeof quiz === "undefined" || !quiz.players) {
        return;
    }
    ensurePlayerData();
    for (const entryId in quiz.players) {
        if (quiz.players[entryId]?._name === sender && playerData[entryId]) {
            playerData[entryId].rig++;
            break;
        }
    }
}

// Updates cached S/A scoreboard rows and reorders them by S/A points
function writeRigToScoreboard() {
    if (!enableScript || typeof quiz === "undefined" || !quiz.scoreboard?.playerEntries) {
        return;
    }
    ensurePlayerData();
    if (!ensureScoreboard(false) || !playerDataReady) {
        return;
    }

    const saEntriesEl = document.getElementById(SA_SCOREBOARD_ENTRIES_ID);
    if (!saEntriesEl) {
        return;
    }

    const items = [];
    const liveIds = new Set();
    for (const entryId in quiz.scoreboard.playerEntries) {
        const entry = quiz.scoreboard.playerEntries[entryId];
        const origEntryEl = entry?.$entry?.[0];
        if (!origEntryEl) {
            continue;
        }
        liveIds.add(entryId);
        const data = playerData[entryId];
        const name =
            data?.name ??
            quiz.players?.[entryId]?._name ??
            entry.$entry.find(".qpsPlayerName").first().text().trim();
        const rig = Number.parseInt(data?.rig, 10) || 0;
        items.push({ entryId, entry, origEntryEl, name, rig });
    }

    for (const key of saRowCache.keys()) {
        if (!liveIds.has(key)) {
            saRowCache.delete(key);
        }
    }

    items.sort((a, b) => {
        if (b.rig !== a.rig) {
            return b.rig - a.rig;
        }
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });

    const orderedRows = [];
    let currentRank = 1;
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (i > 0 && item.rig < items[i - 1].rig) {
            currentRank = i + 1;
        }
        let cached = saRowCache.get(item.entryId);
        if (!cached || cached.origEntryEl !== item.origEntryEl || cached.name !== item.name) {
            cached = buildSaScoreboardRow(item);
            saRowCache.set(item.entryId, cached);
        }
        if (cached.rankEl) {
            cached.rankEl.textContent = String(currentRank);
        }
        if (cached.scoreEl) {
            cached.scoreEl.textContent = String(item.rig);
        }
        orderedRows.push(cached.rowEl);
    }

    const currentChildren = saEntriesEl.children;
    let orderChanged = currentChildren.length !== orderedRows.length;
    if (!orderChanged) {
        for (let i = 0; i < orderedRows.length; i++) {
            if (currentChildren[i] !== orderedRows[i]) {
                orderChanged = true;
                break;
            }
        }
    }
    if (orderChanged) {
        const prevScrollTop = saEntriesEl.scrollTop;
        const fragment = document.createDocumentFragment();
        for (const row of orderedRows) {
            fragment.appendChild(row);
        }
        saEntriesEl.replaceChildren(fragment);
        saEntriesEl.scrollTop = prevScrollTop;
    }

    positionSaScoreboard();
}

// Removes the separate S/A scoreboard and resets cached DOM state
function clearScoreboard() {
    if (saPositionRafId !== null) {
        cancelAnimationFrame(saPositionRafId);
        saPositionRafId = null;
    }
    document.getElementById(SA_SCOREBOARD_ID)?.remove();
    saScoreboardResizeObserver?.disconnect();
    saScoreboardResizeObserver = null;
    saObservedScoreboardEl = null;
    saOrigElements = null;
    saRowCache.clear();
}

// Clears player data
function clearPlayerData() {
    playerData = {};
    playerDataReady = false;
}

// Creates the player data for counting S/A points
function initialisePlayerData() {
    clearPlayerData();
    for (const entryId in quiz.players) {
        playerData[entryId] = {
            rig: 0,
            name: quiz.players[entryId]._name,
        };
    }
    playerDataReady = Object.keys(playerData).length > 0;
}

function applyScriptState() {
    const songArtistDOMElement = document.querySelector("#songartist");
    if (songArtistDOMElement) {
        songArtistDOMElement.style.display = enableScript ? "" : "none";
    }

    if (!enableScript) {
        const songsList = document.querySelector("#songs-list");
        const artistsList = document.querySelector("#artists-list");
        if (songsList) songsList.innerHTML = "";
        if (artistsList) artistsList.innerHTML = "";
        window.songArtist?.closeAllDropdowns();
        const saScoreboard = document.getElementById(SA_SCOREBOARD_ID);
        if (saScoreboard) {
            saScoreboard.style.display = "none";
        }
    }

    document.querySelectorAll(".sa-avatar-answer").forEach((el) => {
        el.style.display = enableScript ? "" : "none";
    });

    if (enableScript) {
        writeRigToScoreboard();
        window.songArtist?.refreshPlayers?.();
        window.songArtist?.syncAnswerBoxDimensions?.();
    }
}

function toggleScriptState() {
    enableScript = !enableScript;
    window.gameChat?.systemMessage(
        enableScript ? "Song/Artist script has been ENABLED" : "Song/Artist script has been DISABLED"
    );
    applyScriptState();
}

function applyDropdownState() {
    document.body?.classList.toggle("sa-dropdowns-disabled", !enableDropdowns);

    if (!enableDropdowns) {
        const songsList = document.querySelector("#songs-list");
        const artistsList = document.querySelector("#artists-list");
        if (songsList) songsList.innerHTML = "";
        if (artistsList) artistsList.innerHTML = "";
        window.songArtist?.closeSaDropdowns?.();
    }
}

function toggleDropdowns() {
    enableDropdowns = !enableDropdowns;
    saveSettings();
    window.gameChat?.systemMessage(
        enableDropdowns ? "S/A dropdowns have been ENABLED" : "S/A dropdowns have been DISABLED"
    );
    applyDropdownState();
}

function toggleTeamMessages() {
    sendTeamMessages = !sendTeamMessages;
    saveSettings();
    window.gameChat?.systemMessage(
        sendTeamMessages ? "Team live-guess messages ENABLED (sa-t*)" : "Team live-guess messages DISABLED (sa-t*)"
    );
}

function toggleLocalOnly() {
    localOnly = !localOnly;
    saveSettings();
    window.gameChat?.systemMessage(
        localOnly
            ? "Local-only mode ENABLED (sa- chat messages will NOT be sent; takes full effect next round)"
            : "Local-only mode DISABLED (sa- chat messages will be sent normally; takes full effect next round)"
    );
}

function toggleScript(e) {
    if (e.altKey && !e.repeat && (e.code === "KeyT" || e.key?.toLowerCase() === "t")) {
        e.preventDefault();
        toggleScriptState();
    }
}

async function fetchAnisongDBAutocomplete(endpoint) {
    try {
        const response = await fetch(`https://anisongdb.com/api/${endpoint}`, {
            method: "GET",
            headers: { Accept: "application/json", "Content-Type": "application/json" },
        });
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        return Array.isArray(data) && data.length > 0 ? data : null;
    } catch (error) {
        console.error(`S/A Mode: Fetch error for ${endpoint}:`, error);
        return null;
    }
}

async function loadAutocompleteCache(force = false) {
    if (cacheFetchPromise) {
        return cacheFetchPromise;
    }

    const cacheDate = Number.parseInt(localStorage.getItem("SACacheDate") || "", 10);
    const dateIsFresh = !force && !Number.isNaN(cacheDate) && cacheDate >= Date.now() - CACHE_TTL_MS;

    // Skip re-parsing localStorage when catalogs are already loaded in memory and fresh
    if (dateIsFresh && titleCatalog.length > 0 && artistCatalog.length > 0) {
        return {
            refreshed: false,
            ok: true,
            titlesCount: titleCatalog.length,
            artistsCount: artistCatalog.length,
        };
    }

    const cachedTitles = safeParseArray("titleData");
    const cachedArtists = safeParseArray("artistData");

    if (dateIsFresh && cachedTitles !== null && cachedArtists !== null) {
        titleCatalog = buildSearchCatalog(cachedTitles);
        artistCatalog = buildSearchCatalog(cachedArtists);
        return {
            refreshed: false,
            ok: true,
            titlesCount: titleCatalog.length,
            artistsCount: artistCatalog.length,
        };
    }

    if (cachedTitles && titleCatalog.length === 0) {
        titleCatalog = buildSearchCatalog(cachedTitles);
    }
    if (cachedArtists && artistCatalog.length === 0) {
        artistCatalog = buildSearchCatalog(cachedArtists);
    }

    cacheFetchPromise = (async () => {
        try {
            const [fetchedTitles, fetchedArtists] = await Promise.all([
                fetchAnisongDBAutocomplete("song_name_autocomplete"),
                fetchAnisongDBAutocomplete("artist_autocomplete"),
            ]);

            if (fetchedTitles) {
                titleCatalog = buildSearchCatalog(fetchedTitles);
                try {
                    localStorage.setItem("titleData", JSON.stringify(fetchedTitles));
                } catch (e) {
                    console.warn("S/A Mode: Could not cache titleData in localStorage.", e);
                }
            }
            if (fetchedArtists) {
                artistCatalog = buildSearchCatalog(fetchedArtists);
                try {
                    localStorage.setItem("artistData", JSON.stringify(fetchedArtists));
                } catch (e) {
                    console.warn("S/A Mode: Could not cache artistData in localStorage.", e);
                }
            }
            if (fetchedTitles && fetchedArtists) {
                try {
                    localStorage.setItem("SACacheDate", String(Date.now()));
                } catch (e) {
                    console.warn("S/A Mode: Could not save SACacheDate.", e);
                }
            }

            return {
                refreshed: true,
                ok: Boolean(fetchedTitles && fetchedArtists),
                titlesCount: titleCatalog.length,
                artistsCount: artistCatalog.length,
            };
        } finally {
            cacheFetchPromise = null;
        }
    })();

    return cacheFetchPromise;
}

function showStatusMessage() {
    const modeLabel =
        defaultMode === 0
            ? "0 (Strict: case & special chars sensitive)"
            : "1 (Lax: case & special chars insensitive)";
    window.gameChat?.systemMessage(
        `[S/A v${SCRIPT_VERSION}] Script: ${enableScript ? "ON" : "OFF"} | Dropdowns: ${enableDropdowns ? "ON" : "OFF"} | Mode: ${modeLabel} | Team msgs: ${sendTeamMessages ? "ON" : "OFF"} | Local-only: ${localOnly ? "ON" : "OFF"} | Cache: ${titleCatalog.length} titles, ${artistCatalog.length} artists`
    );
}

function showHelpMessage() {
    const lines = [
        `[S/A v${SCRIPT_VERSION}] Commands:`,
        `/sa or Alt + T — Toggle S/A mode ON/OFF`,
        `/sa dd — Toggle S/A autocomplete dropdowns`,
        `/sa mode 0|1 — 0: Strict (exact), 1: Lax (ignore case/special chars)`,
        `/sa team — Toggle early live guesses in team chat`,
        `/sa local — Toggle local-only mode (no sa- chat messages sent)`,
        `/sa points — Broadcast tracked S/A points for mid-round joiners`,
        `/sa sync [player] — Apply a points snapshot`,
        `/sa log [all] — Print your S/A answers privately in chat`,
        `/sa refresh — Refresh AnisongDB autocomplete cache`,
        `/sa status — Show version, active settings, and cache count`,
        `/sa help — Show this command list`,
    ];
    lines.forEach((line) => window.gameChat?.systemMessage(line));
}

async function parseMessage(content) {
    const rawParts = content.trim().split(/\s+/);
    const parts = rawParts.map((p) => p.toLowerCase());
    if (parts[0] !== "/sa") {
        return;
    }

    if (parts.length === 1) {
        toggleScriptState();
        return;
    }

    if (parts.length === 2 && parts[1] === "dd") {
        toggleDropdowns();
        return;
    }

    if (parts[1] === "mode") {
        if (parts.length === 3 && (parts[2] === "0" || parts[2] === "1")) {
            defaultMode = Number(parts[2]);
            saveSettings();
            const modeName =
                defaultMode === 0
                    ? "Strict Mode (case & special chars sensitive)"
                    : "Lax Mode (case & special chars insensitive)";
            window.gameChat?.systemMessage(`Song/Artist mode set to ${defaultMode} (${modeName})`);
        } else {
            window.gameChat?.systemMessage(
                'Usage: "/sa mode 0" (Strict: exact) or "/sa mode 1" (Lax: ignore case/special chars)'
            );
        }
        return;
    }

    if (parts.length === 2 && parts[1] === "team") {
        toggleTeamMessages();
        return;
    }

    if (parts.length === 2 && parts[1] === "local") {
        toggleLocalOnly();
        return;
    }

    if (parts[1] === "points") {
        if (parts.length === 2) {
            window.songArtist?.broadcastPoints();
        } else {
            window.gameChat?.systemMessage('Usage: "/sa points"');
        }
        return;
    }

    if (parts[1] === "sync") {
        window.songArtist?.syncPoints(rawParts.slice(2).join(" "));
        return;
    }

    if (parts[1] === "log") {
        if (parts.length === 2) {
            window.songArtist?.printAnswerLog(false);
        } else if (parts.length === 3 && parts[2] === "all") {
            window.songArtist?.printAnswerLog(true);
        } else {
            window.gameChat?.systemMessage('Usage: "/sa log" or "/sa log all"');
        }
        return;
    }

    if (parts.length === 2 && parts[1] === "status") {
        showStatusMessage();
        return;
    }

    if (parts.length === 2 && parts[1] === "help") {
        showHelpMessage();
        return;
    }

    if (parts.length === 2 && parts[1] === "refresh") {
        window.gameChat?.systemMessage("Refreshing AnisongDB autocomplete cache...");
        const result = await loadAutocompleteCache(true);
        window.gameChat?.systemMessage(
            result.ok
                ? `Autocomplete cache refreshed: ${result.titlesCount} titles, ${result.artistsCount} artists`
                : `Autocomplete refresh failed or was partial (using ${result.titlesCount} titles, ${result.artistsCount} artists)`
        );
    }
}

function initListeners() {
    const ListenerCtor = getListenerCtor();
    if (!ListenerCtor) {
        return;
    }

    new ListenerCtor("game chat update", (payload) => {
        if (!Array.isArray(payload?.messages)) {
            return;
        }
        for (const message of payload.messages) {
            if (
                message?.sender === window.selfName &&
                typeof message.message === "string" &&
                message.message.trim().startsWith("/")
            ) {
                parseMessage(message.message);
            }
        }
    }).bindListener();

    // Initial setup on quiz start
    quizReadyRigTracker = new ListenerCtor("quiz ready", async () => {
        window.gameChat?.systemMessage('[Alt+T] or "/sa" toggle | Type "/sa help" for all commands');

        await loadAutocompleteCache(false);

        clearPlayerData();
        clearScoreboard();
        answerResultsRigTracker.unbindListener();
        answerResultsRigTracker.bindListener();
        initialisePlayerData();
        if (enableScript) {
            writeRigToScoreboard();
        }
    });

    // Reset data when joining a lobby
    joinLobbyListener = new ListenerCtor("Join Game", async (payload) => {
        await loadAutocompleteCache(false);

        if (payload?.error) {
            return;
        }
        if (payload.inLobby) {
            answerResultsRigTracker.unbindListener();
            clearPlayerData();
            clearScoreboard();
        } else {
            answerResultsRigTracker.unbindListener();
            answerResultsRigTracker.bindListener();
            await sleep(500);
            ensurePlayerData();
            if (enableScript) {
                writeRigToScoreboard();
            }
        }
    });

    // Keep the S/A scoreboard synced after AMQ updates the scoreboard on answer reveal
    answerResultsRigTracker = new ListenerCtor("answer results", async () => {
        ensurePlayerData();
        if (!enableScript) {
            return;
        }
        await sleep(100);
        writeRigToScoreboard();
    });

    // Reset data when spectating a lobby
    spectateLobbyListener = new ListenerCtor("Spectate Game", async (payload) => {
        if (payload?.error) {
            return;
        }
        answerResultsRigTracker.unbindListener();
        answerResultsRigTracker.bindListener();
        clearPlayerData();
        clearScoreboard();
        await sleep(500);
        ensurePlayerData();
        if (enableScript) {
            writeRigToScoreboard();
        }
    });

    quizEndTracker = new ListenerCtor("quiz end result", async () => {
        if (!enableScript) {
            return;
        }
        await sleep(150);
        writeRigToScoreboard();
    });

    quizReadyRigTracker.bindListener();
    answerResultsRigTracker.bindListener();
    joinLobbyListener.bindListener();
    spectateLobbyListener.bindListener();
    quizEndTracker.bindListener();
}

let currentArtist = [];
class SongArtistMode {
    #signature = "sa-";
    #songHeader = "s";
    #artistHeader = "a";
    #revealHeader = "r";
    #teamHeader = "t";
    #hashHeader = "h";
    #pointsHeader = "ps";
    #clearHeader = "c";
    #songSubmitSeq = 0;
    #artistSubmitSeq = 0;
    #playerHashesSong = new Map();
    #playerHashesArtist = new Map();
    #playerHashesSongLocked = new Map();
    #playerHashesArtistLocked = new Map();
    #playerAnswersSong = new Map();
    #playerAnswersArtist = new Map();
    #playerContainers = new Map();
    #pendingPointChunks = new Map();
    #receivedScoreSnapshots = new Map();
    #lastCompletedBatchBySender = new Map();
    #lastScoreSnapshotSender = null;
    #pointsBatchCounter = 0;
    #answerHistory = [];
    #lastLoggedRoundId = -1;
    #sessionId = 0;
    #currentSong = "";
    #roundId = 0;
    #answersLocked = false;
    #spectating = false;
    #closeSongDropdown = null;
    #closeArtistDropdown = null;
    #closeAnimeDropdown = null;
    #submittedStatusEl = null;
    #syncAnswerBoxDimensions = null;
    debug = false;

    #logger = new SimpleLogger("S/A Mode");

    #songField;
    #artistField;
    constructor() {
        const ListenerCtor = getListenerCtor();
        if (window.socket === undefined || !ListenerCtor) {
            return;
        }
        new ListenerCtor("game chat update", ({ messages } = {}) => this.#handleMessages(messages)).bindListener();
        new ListenerCtor("Game Chat Message", (message) => {
            if (message) {
                this.#handleMessages([message]);
            }
        }).bindListener();
        new ListenerCtor("answer results", ({ songInfo } = {}) => {
            if (songInfo) {
                this.#answerResults(songInfo);
            }
        }).bindListener();
        new ListenerCtor("guess phase over", this.#autoSubmit).bindListener();
        new ListenerCtor("player answers", this.#answerReveal).bindListener();
        new ListenerCtor("quiz ready", () => {
            this.resetSession();
            this.#reset();
            this.#setupPlayers();
        }).bindListener();
        new ListenerCtor("Game Starting", (payload) => {
            if (Array.isArray(payload?.players) && payload.players.length > 0 && window.selfName) {
                this.#spectating = !payload.players.some((p) => (p?.name ?? p?._name) === window.selfName);
            }
            this.resetSession();
            this.#reset();
            this.#setupPlayers(payload);
        }).bindListener();
        new ListenerCtor("Join Game", (payload) => {
            if (payload?.error) {
                return;
            }
            const quizPlayers = payload?.quizState?.players;
            if (Array.isArray(quizPlayers) && quizPlayers.length > 0 && window.selfName) {
                this.#spectating = !quizPlayers.some((p) => (p?.name ?? p?._name) === window.selfName);
            } else {
                this.#spectating = false;
            }
            this.resetSession();
            this.#reset();
            if (!payload?.inLobby) {
                this.#setupPlayers(payload?.quizState);
            }
        }).bindListener();
        new ListenerCtor("Spectate Game", (payload) => {
            if (payload?.error) {
                return;
            }
            this.#spectating = true;
            this.resetSession();
            this.#reset();
            if (!payload?.inLobby) {
                this.#setupPlayers(payload?.quizState);
            }
        }).bindListener();
        new ListenerCtor("play next song", this.#reset).bindListener();

        // Pass a filtered copy instead of mutating payload.messages in place so other listeners keep raw sa- events
        const oldChatUpdate = window.gameChat?._chatUpdateListener;
        if (oldChatUpdate) {
            window.gameChat._chatUpdateListener = new ListenerCtor("game chat update", (payload) => {
                const filteredPayload = this.debug
                    ? payload
                    : {
                          ...payload,
                          messages: Array.isArray(payload?.messages)
                              ? payload.messages.filter(
                                    (msg) => !(typeof msg?.message === "string" && msg.message.startsWith(this.#signature))
                                )
                              : [],
                      };
                oldChatUpdate.callback.apply(window.gameChat, [filteredPayload]);
            });
        }
        const oldGameChatMessage = window.gameChat?._newMessageListner;
        if (oldGameChatMessage) {
            window.gameChat._newMessageListner = new ListenerCtor("Game Chat Message", (payload) => {
                if (this.debug || !(typeof payload?.message === "string" && payload.message.startsWith(this.#signature))) {
                    oldGameChatMessage.callback.apply(window.gameChat, [payload]);
                }
            });
        }
    }

    resetSession = () => {
        this.#sessionId++;
        this.#playerContainers.clear();
        this.#pendingPointChunks.clear();
        this.#receivedScoreSnapshots.clear();
        this.#lastCompletedBatchBySender.clear();
        this.#lastScoreSnapshotSender = null;
        this.#answerHistory = [];
        this.#lastLoggedRoundId = -1;
    };

    broadcastPoints = async () => {
        if (localOnly) {
            window.gameChat?.systemMessage(
                '[S/A Points] Local-only mode is ON — disable it with "/sa local" to broadcast points.'
            );
            return;
        }
        if (!window.socket?.sendCommand) {
            window.gameChat?.systemMessage("[S/A Points] Socket unavailable — could not broadcast points.");
            return;
        }
        ensurePlayerData();
        const entries = Object.values(playerData).filter((p) => p && typeof p.name === "string");
        if (entries.length === 0) {
            window.gameChat?.systemMessage("[S/A Points] No player data available to broadcast yet.");
            return;
        }
        if (!enableScript) {
            window.gameChat?.systemMessage(
                "[S/A Points] Warning: Your S/A script is currently disabled, so your tracked points may be outdated."
            );
        }

        const encodedEntries = entries.map(
            (p) => `${encodeURIComponent(p.name)}:${Math.max(0, Number.parseInt(p.rig, 10) || 0)}`
        );

        // Worst-case header: "sa-ps" (5) + batchId (3) + "|" + chunkIdx (2) + "|" + total (2) + "|" = 15 chars
        const maxDataLen = MAX_CHAT_LENGTH - (this.#signature.length + this.#pointsHeader.length + 10);
        const chunks = [];
        let currentChunk = "";
        for (const item of encodedEntries) {
            if (!currentChunk) {
                if (item.length > maxDataLen) {
                    this.#logger.warn("Skipping oversized points entry", item);
                    continue;
                }
                currentChunk = item;
            } else if (currentChunk.length + 1 + item.length <= maxDataLen) {
                currentChunk += `,${item}`;
            } else {
                chunks.push(currentChunk);
                currentChunk = item;
            }
        }
        if (currentChunk) {
            chunks.push(currentChunk);
        }
        if (chunks.length === 0) {
            window.gameChat?.systemMessage("[S/A Points] Could not pack player points within chat limit.");
            return;
        }
        if (chunks.length > 99) {
            window.gameChat?.systemMessage("[S/A Points] Too many players to broadcast points.");
            return;
        }

        this.#pointsBatchCounter = (this.#pointsBatchCounter + 1) % 46656;
        const batchId = ((Date.now() + this.#pointsBatchCounter) % 46656).toString(36).padStart(3, "0");
        const sessionId = this.#sessionId;
        const summary = [...entries]
            .sort((a, b) => (b.rig || 0) - (a.rig || 0))
            .map((p) => `${p.name}: ${p.rig}`)
            .join(", ");

        window.gameChat?.systemMessage(
            `[S/A Points] Broadcasting points for ${entries.length} player(s) (${chunks.length} msg): ${summary}`
        );

        for (let i = 0; i < chunks.length; i++) {
            if (i > 0) {
                await this.#wait(POINTS_CHUNK_DELAY_MS);
                if (localOnly || this.#sessionId !== sessionId) {
                    return;
                }
            }
            const msg = `${this.#signature}${this.#pointsHeader}${batchId}|${i + 1}|${chunks.length}|${chunks[i]}`;
            this.#sendMessage(msg, false);
        }
    };

    syncPoints = (targetArg = "") => {
        if (this.#receivedScoreSnapshots.size === 0) {
            window.gameChat?.systemMessage(
                '[S/A Sync] No points snapshot received yet. Ask a player with accurate scores to type "/sa points".'
            );
            return;
        }

        const trimmedTarget = targetArg.trim();
        let snapshot = null;

        if (!trimmedTarget) {
            snapshot = this.#receivedScoreSnapshots.get(this.#lastScoreSnapshotSender) ?? null;
        } else {
            const lowerTarget = trimmedTarget.toLowerCase();
            for (const [sender, snap] of this.#receivedScoreSnapshots.entries()) {
                if (sender.toLowerCase() === lowerTarget) {
                    snapshot = snap;
                    break;
                }
            }
        }

        if (!snapshot) {
            const available = Array.from(this.#receivedScoreSnapshots.keys()).join(", ");
            window.gameChat?.systemMessage(`[S/A Sync] No snapshot from "${trimmedTarget}". Available: ${available}`);
            return;
        }

        ensurePlayerData();
        if (!playerDataReady) {
            window.gameChat?.systemMessage(
                "[S/A Sync] No active quiz player list found yet. Try again once the scoreboard loads."
            );
            return;
        }

        const lowerScores = new Map();
        snapshot.scores.forEach((val, key) => {
            lowerScores.set(key.toLowerCase(), val);
        });

        let updatedCount = 0;
        const appliedSummary = [];
        for (const entryId in playerData) {
            const entry = playerData[entryId];
            if (!entry?.name) {
                continue;
            }
            const syncedRig = snapshot.scores.has(entry.name)
                ? snapshot.scores.get(entry.name)
                : lowerScores.get(entry.name.toLowerCase());
            if (syncedRig !== undefined) {
                entry.rig = syncedRig;
                updatedCount++;
                appliedSummary.push({ name: entry.name, rig: syncedRig });
            }
        }

        writeRigToScoreboard();

        const ageSec = Math.max(0, Math.round((Date.now() - snapshot.receivedAt) / 1000));
        const sortedText = appliedSummary
            .sort((a, b) => b.rig - a.rig)
            .map((p) => `${p.name}: ${p.rig}`)
            .join(", ");

        window.gameChat?.systemMessage(
            updatedCount === 0
                ? `[S/A Sync] Snapshot from ${snapshot.sender} didn't match any current players.`
                : `[S/A Sync] Synced ${updatedCount} player(s) from ${snapshot.sender} (${ageSec}s ago): ${sortedText}`
        );

        if (snapshot.missedRounds > 0) {
            window.gameChat?.systemMessage(
                `[S/A Sync] Note: ${snapshot.missedRounds} round(s) finished after that snapshot — ask ${snapshot.sender} for a fresh "/sa points" if needed.`
            );
        }
        if (!enableScript) {
            window.gameChat?.systemMessage(
                '[S/A Sync] Tip: Enable the script (Alt+T or "/sa") to show the S/A scoreboard.'
            );
        }
    };

    printAnswerLog = (showAll = false) => {
        const formatPart = (label, submitted, correct, expected) => {
            if (!submitted) {
                return expected ? `${label}: (none) [ans: ${expected}]` : `${label}: (none)`;
            }
            if (correct === true) {
                return `${label} ✓ "${submitted}"`;
            }
            if (correct === false) {
                return expected ? `${label} ✗ "${submitted}" [ans: ${expected}]` : `${label} ✗ "${submitted}"`;
            }
            return `${label}: "${submitted}"`;
        };

        const total = this.#answerHistory.length;
        const currentLogged = this.#lastLoggedRoundId === this.#roundId;
        const songDraft = this.#songField?.value?.trim() ?? "";
        const artistDraft = this.#artistField?.value?.trim() ?? "";
        const hasCurrentDraft = (songDraft !== "" && songDraft !== this.#currentSong) || artistDraft !== "";
        const hasCurrent = !currentLogged && (this.#currentSong !== "" || currentArtist.length > 0 || hasCurrentDraft);

        if (total === 0 && !hasCurrent) {
            window.gameChat?.systemMessage("[S/A Log] No Song/Artist answers recorded yet this quiz.");
            return;
        }

        const displayHistory = !showAll && total > 5 ? this.#answerHistory.slice(-5) : this.#answerHistory;
        if (!showAll && total > 5) {
            window.gameChat?.systemMessage(
                `[S/A Log] Showing last 5 of ${total} round(s) (type "/sa log all" for all):`
            );
        } else if (total > 0) {
            window.gameChat?.systemMessage(`[S/A Log] ${total} completed round(s):`);
        }

        displayHistory.forEach((entry) => {
            const songText = formatPart("Song", entry.song, entry.songCorrect, entry.songExpected);
            const artistText = formatPart("Artist", entry.artists, entry.artistCorrect, entry.artistExpected);
            window.gameChat?.systemMessage(`[S/A #${entry.round}] ${songText} | ${artistText}`);
        });

        if (hasCurrent) {
            let songText = this.#currentSong ? `Song: "${this.#currentSong}"` : "Song: (none)";
            if (songDraft !== "" && songDraft !== this.#currentSong) {
                songText += ` (draft: "${songDraft}")`;
            }
            let artistText = currentArtist.length > 0 ? `Artist: "${currentArtist.join(", ")}"` : "Artist: (none)";
            if (artistDraft !== "") {
                artistText += ` (draft: "${artistDraft}")`;
            }
            window.gameChat?.systemMessage(`[S/A Current] ${songText} | ${artistText}`);
        }
    };

    closeSaDropdowns = () => {
        this.#closeSongDropdown?.();
        this.#closeArtistDropdown?.();
    };

    closeAllDropdowns = () => {
        this.closeSaDropdowns();
        this.#closeAnimeDropdown?.();
    };

    syncAnswerBoxDimensions = () => {
        this.#syncAnswerBoxDimensions?.();
    };

    refreshPlayers = () => {
        this.#syncAllPlayerContainers();
        this.#applySpectatorLock();
    };

    logLevel = (value) => {
        return (this.#logger.logLevel = value);
    };

    #encodeArtists = (artistList) => artistList.join(ARTIST_DELIMITER);

    #fitArtistsWithinLimit = (artistList, maxLen) => {
        const fitted = [];
        let skipped = 0;
        let currentLen = 0;
        for (const name of artistList) {
            const addedLen = fitted.length === 0 ? name.length : ARTIST_DELIMITER.length + name.length;
            if (currentLen + addedLen <= maxLen) {
                fitted.push(name);
                currentLen += addedLen;
            } else {
                skipped++;
            }
        }
        return { fitted, skipped };
    };

    #isSelfInQuizPlayers = () => {
        if (!window.quiz?.players || !window.selfName) {
            return false;
        }
        for (const entryId in window.quiz.players) {
            if (window.quiz.players[entryId]?._name === window.selfName) {
                return true;
            }
        }
        return false;
    };

    #isSpectator = () => {
        if (window.quiz?.isSpectator === true) {
            this.#spectating = true;
            return true;
        }
        const hasPlayers = Boolean(window.quiz?.players && Object.keys(window.quiz.players).length > 0);
        if (hasPlayers) {
            const inPlayers = this.#isSelfInQuizPlayers();
            this.#spectating = !inPlayers;
            return !inPlayers;
        }
        if (typeof window.quiz?.isSpectator === "boolean") {
            this.#spectating = window.quiz.isSpectator;
            return window.quiz.isSpectator;
        }
        return this.#spectating;
    };

    #isInputLocked = () => this.#answersLocked || this.#isSpectator();

    #applySpectatorLock = () => {
        const isSpec = this.#isSpectator();
        const locked = this.#answersLocked || isSpec;

        if (isSpec) {
            this.closeAllDropdowns();
        }
        if (this.#songField) {
            this.#songField.disabled = locked;
            if (isSpec && !this.#currentSong) {
                this.#songField.value = "";
            }
        }
        if (this.#artistField) {
            this.#artistField.disabled = locked;
            if (isSpec && currentArtist.length === 0) {
                this.#artistField.value = "";
            }
        }
        this.#updateSubmittedDisplay();
    };

    #updateSubmittedDisplay = () => {
        const el = this.#submittedStatusEl;
        if (!el) {
            return;
        }
        el.innerHTML = "";
        const hasSong = this.#currentSong !== "";
        const hasArtists = currentArtist.length > 0;
        if (!hasSong && !hasArtists) {
            el.style.display = "none";
            return;
        }
        el.style.display = "flex";

        const makeRemoveBtn = (label, onClick) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "sa-remove-btn";
            btn.title = label;
            btn.setAttribute("aria-label", label);
            btn.textContent = "×";
            // Keep focus in the input box if the player is typing a replacement
            btn.addEventListener("mousedown", (e) => e.preventDefault());
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                onClick();
            });
            return btn;
        };

        const makeChip = (text, removeLabel, onRemove) => {
            const chip = document.createElement("span");
            chip.className = "sa-submitted-chip";
            chip.appendChild(document.createTextNode(text));
            if (!this.#isInputLocked()) {
                chip.appendChild(makeRemoveBtn(removeLabel, onRemove));
            }
            return chip;
        };

        if (hasSong) {
            const part = document.createElement("span");
            part.className = "sa-submitted-part";
            const label = document.createElement("b");
            label.textContent = "Song:";
            part.append(label, makeChip(this.#currentSong, `Remove song "${this.#currentSong}"`, this.#removeSong));
            el.appendChild(part);
        }

        if (hasArtists) {
            const part = document.createElement("span");
            part.className = "sa-submitted-part";
            const label = document.createElement("b");
            label.textContent = currentArtist.length > 1 ? "Artists:" : "Artist:";
            part.appendChild(label);
            currentArtist.forEach((artistName, index) => {
                part.appendChild(
                    makeChip(artistName, `Remove artist "${artistName}"`, () => this.#removeArtist(index))
                );
            });
            el.appendChild(part);
        }
    };

    #removeSong = () => {
        if (!enableScript || this.#isInputLocked() || this.#currentSong === "") {
            return;
        }
        const removedSong = this.#currentSong;
        this.#currentSong = "";
        this.#songSubmitSeq++;
        this.#playerHashesSong.delete(window.selfName);
        this.#playerAnswersSong.delete(window.selfName);
        this.#showSong(window.selfName, "");

        // Prevent #autoSubmit from re-submitting the song you just removed
        if (this.#songField && this.#songField.value.trim() === removedSong) {
            this.#songField.value = "";
            this.#closeSongDropdown?.();
        }

        if (!localOnly) {
            this.#sendMessage(this.#signature + this.#clearHeader + this.#songHeader, false);
        }
        this.#logger.debug("Removed song", removedSong);
        this.#updateSubmittedDisplay();
    };

    #removeArtist = (index) => {
        if (!enableScript || this.#isInputLocked() || index < 0 || index >= currentArtist.length) {
            return;
        }
        const [removedArtist] = currentArtist.splice(index, 1);
        this.#artistSubmitSeq++;
        this.#playerAnswersArtist.delete(window.selfName);

        if (currentArtist.length === 0) {
            this.#playerHashesArtist.delete(window.selfName);
            this.#showArtist(window.selfName, "");
            if (!localOnly) {
                this.#sendMessage(this.#signature + this.#clearHeader + this.#artistHeader, false);
            }
        } else {
            const maxArtistLen = MAX_CHAT_LENGTH - this.#answerRevealHeader(this.#artistHeader).length;
            const { fitted } = this.#fitArtistsWithinLimit(currentArtist, maxArtistLen);
            if (fitted.length > 0) {
                const encoded = this.#encodeArtists(fitted);
                if (localOnly) {
                    this.#playerHashesArtist.set(window.selfName, "local");
                    this.#playerAnswersArtist.set(window.selfName, encoded);
                } else {
                    // Re-hash the remaining artist(s) so reveal verification still passes
                    this.#submit(this.#hashHeader + this.#artistHeader, encoded);
                    this.#teamSubmit(this.#teamHeader + this.#artistHeader, encoded, this.#artistSubmitSeq);
                }
            } else {
                this.#playerHashesArtist.delete(window.selfName);
                this.#showArtist(window.selfName, "");
                if (!localOnly) {
                    this.#sendMessage(this.#signature + this.#clearHeader + this.#artistHeader, false);
                }
            }
        }

        this.#logger.debug("Removed artist", removedArtist);
        this.#updateSubmittedDisplay();
    };

    #attachAvatarAnswerBoxes = (avatarSlot) => {
        const animeAnswerContainer = avatarSlot?.$answerContainer?.[0];
        const innerEl = avatarSlot?.$innerContainer?.[0];
        if (!animeAnswerContainer || !innerEl) {
            return false;
        }

        const hasValidRefs =
            avatarSlot.$songAnswerContainer?.[0]?.isConnected &&
            avatarSlot.$artistAnswerContainer?.[0]?.isConnected &&
            innerEl.contains(avatarSlot.$songAnswerContainer[0]) &&
            innerEl.contains(avatarSlot.$artistAnswerContainer[0]);

        if (hasValidRefs) {
            avatarSlot.$songAnswerContainer[0].style.display = enableScript ? "" : "none";
            avatarSlot.$artistAnswerContainer[0].style.display = enableScript ? "" : "none";
            return true;
        }

        innerEl.querySelectorAll(".sa-avatar-answer").forEach((el) => el.remove());

        const makeAnswerBox = (topPx) => {
            const el = animeAnswerContainer.cloneNode(true);
            el.removeAttribute("id");
            el.querySelectorAll("[id]").forEach((child) => child.removeAttribute("id"));
            el.classList.add("sa-avatar-answer", "hide");
            el.style.top = topPx;
            el.style.display = enableScript ? "" : "none";
            const textEl = el.querySelector(".qpAvatarAnswerText");
            if (textEl) {
                textEl.textContent = "";
                textEl.classList.remove("rightAnswer", "wrongAnswer");
            }
            innerEl.appendChild(el);
            const $box = $(el);
            return { $box, $text: $box.find(".qpAvatarAnswerText") };
        };

        const songBox = makeAnswerBox("20px");
        avatarSlot.$songAnswerContainer = songBox.$box;
        avatarSlot.$songAnswerContainerText = songBox.$text;

        const artistBox = makeAnswerBox("60px");
        avatarSlot.$artistAnswerContainer = artistBox.$box;
        avatarSlot.$artistAnswerContainerText = artistBox.$text;
        return true;
    };

    #ensurePlayerContainer = (playerName) => {
        if (!playerName || !window.quiz?.players) {
            return null;
        }
        for (const entryId in window.quiz.players) {
            const player = window.quiz.players[entryId];
            if (player?._name === playerName && player.avatarSlot) {
                if (this.#attachAvatarAnswerBoxes(player.avatarSlot)) {
                    this.#playerContainers.set(playerName, player.avatarSlot);
                    return player.avatarSlot;
                }
            }
        }
        const cached = this.#playerContainers.get(playerName);
        if (cached?.$innerContainer?.[0]?.isConnected && this.#attachAvatarAnswerBoxes(cached)) {
            return cached;
        }
        this.#playerContainers.delete(playerName);
        return null;
    };

    #syncAllPlayerContainers = () => {
        if (!window.quiz?.players) {
            return 0;
        }
        const liveNames = new Set();
        for (const entryId in window.quiz.players) {
            const player = window.quiz.players[entryId];
            if (player?._name && player.avatarSlot && this.#attachAvatarAnswerBoxes(player.avatarSlot)) {
                this.#playerContainers.set(player._name, player.avatarSlot);
                liveNames.add(player._name);
            }
        }
        for (const name of Array.from(this.#playerContainers.keys())) {
            if (!liveNames.has(name)) {
                this.#playerContainers.delete(name);
            }
        }
        return liveNames.size;
    };

    #setupPlayers = async (quizState = null) => {
        const sessionId = this.#sessionId;
        const expectedCount = Array.isArray(quizState?.players) ? quizState.players.length : 0;
        let retries = 0;

        while (retries < 40) {
            if (this.#sessionId !== sessionId) {
                return;
            }
            const attachedCount = this.#syncAllPlayerContainers();
            const ready = expectedCount > 0 ? attachedCount >= expectedCount : attachedCount > 0;
            if (ready) {
                break;
            }
            retries++;
            await this.#wait(250);
        }

        if (this.#sessionId !== sessionId) {
            return;
        }
        this.#syncAllPlayerContainers();
        this.#applySpectatorLock();
    };

    #autoSubmit = () => {
        if (!enableScript || this.#isSpectator()) {
            return;
        }
        this.#logger.debug("autoSubmit triggered");
        const songVal = this.#songField?.value?.trim() ?? "";
        if (songVal !== "" && songVal !== this.#currentSong) {
            this.#submitSong(songVal);
        }
        const artistVal = this.#artistField?.value?.trim() ?? "";
        if (artistVal !== "") {
            this.#submitArtist(artistVal, -1);
            this.#artistField.value = "";
        }
    };

    #showSong = (playerName, song, correct) => {
        const avatarSlot = this.#ensurePlayerContainer(playerName);
        if (avatarSlot) {
            this.#showAnswer(song, correct, avatarSlot.$songAnswerContainer, avatarSlot.$songAnswerContainerText);
        }
    };

    #showArtist = (playerName, artist, correct) => {
        const avatarSlot = this.#ensurePlayerContainer(playerName);
        if (avatarSlot) {
            this.#showAnswer(artist, correct, avatarSlot.$artistAnswerContainer, avatarSlot.$artistAnswerContainerText);
        }
    };

    #showAnswer(value, correct, $container, $text) {
        if (!enableScript || !$container?.[0] || !$text?.[0]) {
            return;
        }
        $container[0].classList.toggle("hide", value === undefined || value === "");
        const displayValue =
            typeof value === "string" && value.includes(ARTIST_DELIMITER)
                ? value.split(ARTIST_DELIMITER).join(", ")
                : value;
        $text.text(displayValue ?? "");
        if (correct !== undefined) {
            const classList = $text[0].classList;
            classList.remove("rightAnswer", "wrongAnswer");
            classList.add(correct ? "rightAnswer" : "wrongAnswer");
        }
        window.fitTextToContainer($text, $container, 23, 9);
    }

    #wait = (time) => new Promise((resolve) => setTimeout(resolve, time));

    #reset = () => {
        this.#roundId++;
        this.#answersLocked = false;
        this.#playerHashesSong.clear();
        this.#playerHashesArtist.clear();
        this.#playerHashesSongLocked.clear();
        this.#playerHashesArtistLocked.clear();
        this.#playerAnswersSong.clear();
        this.#playerAnswersArtist.clear();

        this.#currentSong = "";
        currentArtist = [];

        this.#setupAnswerArea();
        this.#syncAnswerBoxDimensions?.();
        this.#syncAllPlayerContainers();
        this.closeAllDropdowns();
        if (this.#songField) {
            this.#songField.value = "";
        }
        if (this.#artistField) {
            this.#artistField.value = "";
        }
        this.#applySpectatorLock();

        this.#playerContainers?.forEach((avatarSlot) => {
            for (const [$box, $text] of [
                [avatarSlot.$songAnswerContainer, avatarSlot.$songAnswerContainerText],
                [avatarSlot.$artistAnswerContainer, avatarSlot.$artistAnswerContainerText],
            ]) {
                if ($box?.[0] && $text?.[0]) {
                    $box[0].classList.add("hide");
                    $text.text("");
                    $text[0].classList.remove("wrongAnswer", "rightAnswer");
                }
            }
        });
    };

    #createClonedInputBox = (sourceContainer, sourceInput, containerId, inputId, placeholder, maxLen) => {
        const clone = sourceContainer.cloneNode(true);
        clone.id = containerId;
        clone.classList.add("sa-input-container");

        const inputEl = clone.querySelector("input");
        if (!inputEl) {
            return null;
        }

        // Remove skip button or any sibling controls that don't contain the input
        Array.from(clone.children).forEach((child) => {
            if (child !== inputEl && !child.contains(inputEl)) {
                child.remove();
            }
        });

        // Strip cloned dropdown lists, status spans, and duplicate IDs
        clone.querySelectorAll("ul, .visually-hidden, [role='status']").forEach((el) => el.remove());
        clone.querySelectorAll("[id]").forEach((el) => {
            if (el !== inputEl) {
                el.removeAttribute("id");
            }
        });

        inputEl.id = inputId;
        inputEl.classList.add("sa-answer-input");
        inputEl.placeholder = placeholder;
        inputEl.maxLength = maxLen;
        inputEl.value = "";
        inputEl.autocomplete = "off";
        ["aria-controls", "aria-owns", "aria-activedescendant", "aria-expanded", "aria-autocomplete", "list"].forEach(
            (attr) => inputEl.removeAttribute(attr)
        );

        // Let the outer .sa-input-container carry AMQ's measured gray frame without wrapper offset interference
        if (inputEl.parentElement && inputEl.parentElement !== clone) {
            Object.assign(inputEl.parentElement.style, {
                display: "block",
                width: "100%",
                height: "100%",
                minWidth: "0",
                margin: "0",
                padding: "0",
                border: "none",
                background: "transparent",
                position: "relative",
            });
        }

        clearStyleProps(clone, ["width", "height", "padding", "border", "background-color", "border-radius"]);

        if (sourceInput) {
            const csInput = copyComputedStyles(sourceInput, inputEl, [
                "color",
                "backgroundColor",
                "borderRadius",
                "fontFamily",
                "fontSize",
                "fontWeight",
                "textAlign",
                ...PAD_PROPS,
            ]);
            if (csInput.border && csInput.border !== "0px none rgb(0, 0, 0)") {
                inputEl.style.border = csInput.border;
            }
        }

        return { container: clone, input: inputEl };
    };

    #setupAnswerArea = () => {
        if (document.getElementById("songartist")) {
            return;
        }
        const answerInput = document.getElementById("qpAnswerInputContainer");
        if (!answerInput) {
            return;
        }
        const animeInputElement = answerInput.querySelector("input");
        const maxFieldLength = MAX_CHAT_LENGTH - this.#signature.length - 2;

        const container = document.createElement("div");
        container.id = "songartist";
        container.style.display = enableScript ? "" : "none";

        const songBuilt = this.#createClonedInputBox(
            answerInput,
            animeInputElement,
            "sa-song-input-container",
            "sa-song-input",
            "Song Title",
            maxFieldLength
        );
        const artistBuilt = this.#createClonedInputBox(
            answerInput,
            animeInputElement,
            "sa-artist-input-container",
            "sa-artist-input",
            "Artist",
            maxFieldLength
        );
        if (!songBuilt || !artistBuilt) {
            return;
        }

        const buildFieldSection = (wrapperId, listId, built) => {
            const wrapper = document.createElement("div");
            wrapper.id = wrapperId;
            const list = document.createElement("ul");
            list.id = listId;
            list.className = "sa-dropdown-list";
            built.container.appendChild(list);
            wrapper.appendChild(built.container);
            container.appendChild(wrapper);
            return { wrapper, input: built.input, list };
        };

        const songSection = buildFieldSection("song", "songs-list", songBuilt);
        const artistSection = buildFieldSection("artist", "artists-list", artistBuilt);

        const submittedStatus = document.createElement("div");
        submittedStatus.id = "sa-submitted-status";
        submittedStatus.style.display = "none";
        container.appendChild(submittedStatus);
        this.#submittedStatusEl = submittedStatus;

        const getPreferredDropdownOption = (listElement, items, focusIndex, lastInteraction) => {
            const hoveredOption = listElement.querySelector("li:hover");
            const focusedOption = listElement.querySelector("li:focus") || (focusIndex >= 0 ? items[focusIndex] : null);
            const firstOption = listElement.querySelector("li");
            if (lastInteraction === "keyboard" && focusedOption) {
                return focusedOption;
            }
            if (lastInteraction === "hover" && hoveredOption) {
                return hoveredOption;
            }
            return hoveredOption || focusedOption || firstOption;
        };

        const getOptionValue = (option) => option?.dataset?.value ?? option?.textContent ?? "";

        const matchesEntry = (entry, testRegex) => {
            if (testRegex.test(entry.raw)) {
                return true;
            }
            return entry.noApos !== null && testRegex.test(entry.noApos);
        };

        // Mirrors AmqAwesomeplete's filter, currentSubList narrowing, length-first ASCII sort, and truncate order
        const filterCatalog = (catalog, rawQuery, limit, prevState) => {
            if (!Array.isArray(catalog) || !rawQuery) {
                return { matches: [], pattern: "", testRegex: null, allMatches: null, catalog };
            }
            const pattern = buildAmqSearchPattern(rawQuery);
            const testRegex = compileAmqSearchRegex(pattern, "i");
            if (!pattern || !testRegex) {
                return { matches: [], pattern: "", testRegex: null, allMatches: null, catalog };
            }

            const canNarrow =
                prevState &&
                prevState.catalog === catalog &&
                Array.isArray(prevState.allMatches) &&
                prevState.testRegex &&
                prevState.testRegex.test(rawQuery);

            const sourceList = canNarrow ? prevState.allMatches : catalog;
            const allMatches = [];
            for (let i = 0; i < sourceList.length; i++) {
                const entry = sourceList[i];
                if (matchesEntry(entry, testRegex)) {
                    allMatches.push(entry);
                }
            }

            allMatches.sort(compareAmqSuggestions);
            return {
                matches: allMatches.slice(0, limit),
                pattern,
                testRegex,
                allMatches,
                catalog,
            };
        };

        const findMatchRanges = (text, regex) => {
            const ranges = [];
            if (!text || !regex) {
                return ranges;
            }
            regex.lastIndex = 0;
            let match;
            while ((match = regex.exec(text)) !== null) {
                const len = match[0].length;
                if (len === 0) {
                    regex.lastIndex = match.index + 1;
                    continue;
                }
                ranges.push([match.index, match.index + len]);
            }
            return ranges;
        };

        const mergeRanges = (ranges) => {
            if (ranges.length <= 1) {
                return ranges;
            }
            const merged = [ranges[0].slice()];
            for (let i = 1; i < ranges.length; i++) {
                const prev = merged[merged.length - 1];
                const curr = ranges[i];
                if (curr[0] <= prev[1]) {
                    if (curr[1] > prev[1]) {
                        prev[1] = curr[1];
                    }
                } else {
                    merged.push(curr.slice());
                }
            }
            return merged;
        };

        const getHighlightRanges = (entry, testRegex, highlightRegex) => {
            if (!highlightRegex) {
                return [];
            }
            if (entry.noApos !== null && !testRegex.test(entry.raw)) {
                const strippedRanges = findMatchRanges(entry.noApos, highlightRegex);
                if (!strippedRanges.length) {
                    return [];
                }
                const origIndices = [];
                for (let i = 0; i < entry.raw.length; i++) {
                    if (entry.raw[i] !== "'") {
                        origIndices.push(i);
                    }
                }
                const mapped = [];
                for (const [start, end] of strippedRanges) {
                    if (start < origIndices.length && end - 1 < origIndices.length) {
                        mapped.push([origIndices[start], origIndices[end - 1] + 1]);
                    }
                }
                return mergeRanges(mapped);
            }
            return mergeRanges(findMatchRanges(entry.raw, highlightRegex));
        };

        const renderDropdownItems = (matches, listElement, testRegex, highlightRegex, onSelect, onHover) => {
            listElement.innerHTML = "";
            if (!matches.length) {
                return [];
            }
            const fragment = document.createDocumentFragment();

            for (let i = 0; i < matches.length; i++) {
                const entry = matches[i];
                const { raw } = entry;
                const li = document.createElement("li");
                li.className = "sa-dropdown-item";
                li.tabIndex = -1;
                li.dataset.value = raw;

                const ranges = getHighlightRanges(entry, testRegex, highlightRegex);
                if (ranges.length > 0) {
                    let cursor = 0;
                    for (const [start, end] of ranges) {
                        if (start > cursor) {
                            li.appendChild(document.createTextNode(raw.slice(cursor, start)));
                        }
                        const bold = document.createElement("b");
                        bold.className = "sa-dropdown-match";
                        bold.textContent = raw.slice(start, end);
                        li.appendChild(bold);
                        cursor = end;
                    }
                    if (cursor < raw.length) {
                        li.appendChild(document.createTextNode(raw.slice(cursor)));
                    }
                } else {
                    li.textContent = raw;
                }

                li.addEventListener("mouseenter", onHover);
                li.addEventListener("click", (e) => {
                    e.stopPropagation();
                    onSelect(raw);
                });
                fragment.appendChild(li);
            }

            listElement.appendChild(fragment);
            return Array.from(listElement.querySelectorAll("li"));
        };

        const bindDropdown = ({ wrapper, input, list, getCatalog, onEnter, onTabNext }) => {
            let focusIndex = -1;
            let lastInteraction = null;
            let items = [];
            let debounceTimer = null;
            let filterState = null;

            const close = () => {
                clearTimeout(debounceTimer);
                debounceTimer = null;
                list.innerHTML = "";
                items = [];
                focusIndex = -1;
                lastInteraction = null;
                filterState = null;
            };

            input.addEventListener("focus", () => {
                if (this.#isInputLocked()) {
                    this.#applySpectatorLock();
                    input.blur();
                }
            });

            input.addEventListener("input", () => {
                clearTimeout(debounceTimer);
                if (this.#isInputLocked()) {
                    close();
                    this.#applySpectatorLock();
                    return;
                }
                if (!enableDropdowns || !input.value) {
                    close();
                    return;
                }
                debounceTimer = setTimeout(() => {
                    if (this.#isInputLocked() || !enableDropdowns || !input.value) {
                        close();
                        return;
                    }
                    const result = filterCatalog(getCatalog(), input.value, dropdownListLimit, filterState);
                    filterState = result;
                    const highlightRegex = result.matches.length
                        ? compileAmqSearchRegex(result.pattern, "gi")
                        : null;
                    focusIndex = -1;
                    lastInteraction = null;
                    items = renderDropdownItems(
                        result.matches,
                        list,
                        result.testRegex,
                        highlightRegex,
                        (val) => {
                            input.value = val;
                            close();
                            input.focus();
                        },
                        () => {
                            lastInteraction = "hover";
                        }
                    );
                }, INPUT_DEBOUNCE_MS);
            });

            wrapper.addEventListener("keydown", (e) => {
                if (e.key === "Escape") {
                    close();
                    return;
                }
                if (this.#isInputLocked()) {
                    this.#applySpectatorLock();
                    return;
                }
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    if (!enableDropdowns || !items.length) {
                        return;
                    }
                    e.preventDefault();
                    lastInteraction = "keyboard";
                    focusIndex =
                        e.key === "ArrowDown"
                            ? (focusIndex + 1) % items.length
                            : focusIndex <= 0
                              ? items.length - 1
                              : focusIndex - 1;
                    items[focusIndex].focus();
                    items[focusIndex].scrollIntoView({ block: "nearest" });
                } else if (e.key === "Enter") {
                    if (!enableScript) {
                        return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    if (enableDropdowns && items[focusIndex]) {
                        input.value = getOptionValue(items[focusIndex]);
                    }
                    close();
                    onEnter(input);
                } else if (e.key === "Tab" && !e.shiftKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.repeat) {
                        return;
                    }
                    if (enableDropdowns) {
                        const selected = getPreferredDropdownOption(list, items, focusIndex, lastInteraction);
                        if (selected) {
                            input.value = getOptionValue(selected);
                        }
                    }
                    close();
                    onTabNext?.();
                }
            });

            return close;
        };

        this.#closeSongDropdown = bindDropdown({
            ...songSection,
            getCatalog: () => titleCatalog,
            onEnter: (input) => {
                if (input.value.trim() !== "") {
                    this.#submitSong(input.value);
                }
                artistSection.input.focus();
            },
            onTabNext: () => artistSection.input.focus(),
        });

        this.#closeArtistDropdown = bindDropdown({
            ...artistSection,
            getCatalog: () => artistCatalog,
            onEnter: (input) => {
                if (input.value.trim() !== "") {
                    this.#submitArtist(input.value, -1);
                    input.value = "";
                }
                input.focus();
            },
            onTabNext: () => animeInputElement?.focus(),
        });

        document.addEventListener("click", (e) => {
            if (!songSection.wrapper.contains(e.target)) {
                this.#closeSongDropdown();
            }
            if (!artistSection.wrapper.contains(e.target)) {
                this.#closeArtistDropdown();
            }
        });

        const parent = document.getElementById("qpAnimeCenterContainer");
        parent.appendChild(container);

        const setCssVar = (prop, value) => {
            if (container.style.getPropertyValue(prop) !== value) {
                container.style.setProperty(prop, value);
            }
        };

        const syncAnswerBoxDimensions = () => {
            const rect = answerInput.getBoundingClientRect();
            const parentRect = parent.getBoundingClientRect();
            if (rect.width <= 0) {
                return;
            }
            setCssVar("--sa-answer-box-width", `${rect.width}px`);
            if (rect.height > 0) {
                setCssVar("--sa-answer-box-height", `${rect.height}px`);
            }
            if (parentRect.width > 0) {
                const parentStyle = window.getComputedStyle(parent);
                const parentContentLeft =
                    parentRect.left +
                    (Number.parseFloat(parentStyle.borderLeftWidth) || 0) +
                    (Number.parseFloat(parentStyle.paddingLeft) || 0);
                const leftOffset = rect.left - parentContentLeft;
                if (leftOffset >= -1) {
                    setCssVar("--sa-answer-box-left", `${Math.max(0, leftOffset)}px`);
                } else {
                    container.style.removeProperty("--sa-answer-box-left");
                }
            }

            // Copy AMQ's exact outer gray frame color, radius, and inner box insets
            const isTransparent = (color) => !color || color === "transparent" || color === "rgba(0, 0, 0, 0)";
            const pickFrameColor = (style) => {
                if (!style) {
                    return null;
                }
                if (!isTransparent(style.backgroundColor)) {
                    return style.backgroundColor;
                }
                if (!isTransparent(style.borderTopColor) && (Number.parseFloat(style.borderTopWidth) || 0) > 0) {
                    return style.borderTopColor;
                }
                return null;
            };
            const csContainer = window.getComputedStyle(answerInput);
            const csInputParent =
                animeInputElement?.parentElement && animeInputElement.parentElement !== answerInput
                    ? window.getComputedStyle(animeInputElement.parentElement)
                    : null;
            const frameColor = pickFrameColor(csContainer) || pickFrameColor(csInputParent);
            if (frameColor) {
                setCssVar("--sa-answer-box-frame-bg", frameColor);
            }
            setCssVar("--sa-answer-box-radius", csContainer.borderRadius || "0px");

            if (animeInputElement) {
                const inputRect = animeInputElement.getBoundingClientRect();
                if (inputRect.width > 0 && inputRect.height > 0) {
                    const topInset = Math.max(0, Math.round(inputRect.top - rect.top));
                    const bottomInset = Math.max(0, Math.round(rect.bottom - inputRect.bottom));
                    const rawRightInset = Math.max(0, Math.round(rect.right - inputRect.right));
                    const rawLeftInset = Math.max(0, Math.round(inputRect.left - rect.left));
                    const rightInset = rawRightInset > 20 && topInset > 0 ? topInset : rawRightInset;
                    // Keep the left frame symmetric with the right when Vote Skip reserves extra space on the left
                    const leftInset =
                        rightInset > 0 && (rawLeftInset > rightInset || rawLeftInset === 0) ? rightInset : rawLeftInset;

                    setCssVar("--sa-answer-box-pad-top", `${topInset}px`);
                    setCssVar("--sa-answer-box-pad-right", `${rightInset}px`);
                    setCssVar("--sa-answer-box-pad-bottom", `${bottomInset}px`);
                    setCssVar("--sa-answer-box-pad-left", `${leftInset}px`);
                }
            }
        };
        this.#syncAnswerBoxDimensions = syncAnswerBoxDimensions;
        syncAnswerBoxDimensions();

        if (typeof ResizeObserver !== "undefined") {
            const boxObserver = new ResizeObserver(syncAnswerBoxDimensions);
            boxObserver.observe(answerInput);
            boxObserver.observe(parent);
        }
        window.addEventListener("resize", syncAnswerBoxDimensions);

        this.#songField = songSection.input;
        this.#artistField = artistSection.input;

        let lastAnimeInteraction = null;

        const isListOpen = (list) => {
            if (!list || !list.isConnected) {
                return false;
            }
            const style = window.getComputedStyle(list);
            return (
                !list.hasAttribute("hidden") &&
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                Boolean(list.querySelector("li"))
            );
        };

        const getAnimeDropdownCandidates = () => {
            if (!animeInputElement) {
                return [];
            }
            const listId = animeInputElement.getAttribute("aria-controls") || animeInputElement.getAttribute("aria-owns");
            return [
                listId ? document.getElementById(listId) : null,
                animeInputElement.closest(".awesomplete")?.querySelector("ul"),
                answerInput.querySelector("ul"),
            ].filter((el, idx, arr) => el && el.id !== "songs-list" && el.id !== "artists-list" && arr.indexOf(el) === idx);
        };

        const closeAnimeDropdown = () => {
            lastAnimeInteraction = null;
            const candidates = getAnimeDropdownCandidates();
            if (!animeInputElement) {
                return;
            }
            const hasUnclosedList = candidates.some(
                (list) => list.isConnected && !list.hasAttribute("hidden") && Boolean(list.querySelector("li"))
            );
            if (hasUnclosedList) {
                const escInit = {
                    key: "Escape",
                    code: "Escape",
                    keyCode: 27,
                    which: 27,
                    bubbles: true,
                    cancelable: true,
                };
                animeInputElement.dispatchEvent(new KeyboardEvent("keydown", escInit));
                animeInputElement.dispatchEvent(new KeyboardEvent("keyup", escInit));
            }
        };
        this.#closeAnimeDropdown = closeAnimeDropdown;

        const getOpenAnimeList = () => getAnimeDropdownCandidates().find(isListOpen) ?? null;

        const getVisibleAnimeOption = () => {
            const list = getOpenAnimeList();
            if (!list) {
                return null;
            }
            const hoveredOption = list.querySelector("li:hover");
            const selectedOption = list.querySelector('li[aria-selected="true"], li.selected, li.active');
            const firstOption = list.querySelector("li");
            const option =
                lastAnimeInteraction === "keyboard" && selectedOption
                    ? selectedOption
                    : lastAnimeInteraction === "hover" && hoveredOption
                      ? hoveredOption
                      : hoveredOption || selectedOption || firstOption;
            return option ? { list, option } : null;
        };

        if (animeInputElement) {
            animeInputElement.addEventListener("input", () => {
                lastAnimeInteraction = null;
            });
            animeInputElement.addEventListener(
                "keydown",
                (e) => {
                    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                        lastAnimeInteraction = "keyboard";
                    }
                },
                true
            );
        }

        answerInput.addEventListener("mouseover", (e) => {
            if (!enableScript) {
                return;
            }
            const li = e.target instanceof Element ? e.target.closest("li") : null;
            if (!li) {
                return;
            }
            const list = getOpenAnimeList();
            if (list && list.contains(li)) {
                lastAnimeInteraction = "hover";
            }
        });

        answerInput.addEventListener(
            "keydown",
            (e) => {
                if (!enableScript || this.#isInputLocked() || e.key !== "Tab" || e.shiftKey) {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) {
                    return;
                }

                const match = getVisibleAnimeOption();
                if (match) {
                    const optionText = match.option.textContent.trim();
                    const prevValue = animeInputElement.value;
                    match.option.dispatchEvent(
                        new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, buttons: 1 })
                    );
                    if (isListOpen(match.list) && animeInputElement.value === prevValue) {
                        match.option.dispatchEvent(
                            new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, buttons: 1 })
                        );
                    }
                    if (isListOpen(match.list) && optionText && animeInputElement.value !== optionText) {
                        animeInputElement.value = optionText;
                    }
                }

                closeAnimeDropdown();
                songSection.input.focus();
            },
            true
        );
    };

    #handleMessages = (messages) => {
        if (!Array.isArray(messages)) {
            return;
        }
        messages
            .filter((msg) => typeof msg?.message === "string" && msg.message.startsWith(this.#signature))
            .map(this.#stripMessage)
            .forEach(this.#updatePlayer);
    };

    #stripMessage = ({ message, sender }) => ({
        message: message.substring(this.#signature.length),
        sender,
    });

    #updatePlayer = ({ message, sender }) => {
        const content = message.substring(2);
        switch (message.substring(0, 2)) {
            case this.#hashHeader + this.#songHeader:
                if (sender !== window.selfName) {
                    this.#playerHashesSong.set(sender, content);
                }
                break;
            case this.#hashHeader + this.#artistHeader:
                if (sender !== window.selfName) {
                    this.#playerHashesArtist.set(sender, content);
                }
                break;
            case this.#revealHeader + this.#songHeader:
                this.#handleRevealSong(sender, content);
                break;
            case this.#revealHeader + this.#artistHeader:
                this.#handleRevealArtist(sender, content);
                break;
            case this.#teamHeader + this.#songHeader:
                this.#handleTeamRevealSong(sender, content);
                break;
            case this.#teamHeader + this.#artistHeader:
                this.#handleTeamRevealArtist(sender, content);
                break;
            case this.#pointsHeader:
                this.#handlePointsChunk(sender, content);
                break;
            case this.#clearHeader + this.#songHeader:
                this.#handleClearSong(sender);
                break;
            case this.#clearHeader + this.#artistHeader:
                this.#handleClearArtist(sender);
                break;
        }
    };

    #handlePointsChunk = (sender, content) => {
        if (!sender || sender === window.selfName || typeof content !== "string") {
            return;
        }
        // Format: <batchId>|<chunkIdx>|<totalChunks>|<encName:rig,...>
        const firstSep = content.indexOf("|");
        const secondSep = content.indexOf("|", firstSep + 1);
        const thirdSep = content.indexOf("|", secondSep + 1);
        if (firstSep === -1 || secondSep === -1 || thirdSep === -1) {
            return;
        }
        const batchId = content.slice(0, firstSep);
        const chunkIdx = Number.parseInt(content.slice(firstSep + 1, secondSep), 10);
        const totalChunks = Number.parseInt(content.slice(secondSep + 1, thirdSep), 10);
        const payload = content.slice(thirdSep + 1);

        if (
            !batchId ||
            !Number.isInteger(chunkIdx) ||
            !Number.isInteger(totalChunks) ||
            totalChunks < 1 ||
            totalChunks > 99 ||
            chunkIdx < 1 ||
            chunkIdx > totalChunks
        ) {
            return;
        }

        // Ignore duplicate deliveries of the most recently completed batch from this sender
        if (this.#lastCompletedBatchBySender.get(sender) === batchId) {
            return;
        }

        let pending = this.#pendingPointChunks.get(sender);
        if (!pending || pending.batchId !== batchId || pending.total !== totalChunks) {
            pending = { batchId, total: totalChunks, chunks: new Map(), receivedAt: Date.now() };
            this.#pendingPointChunks.set(sender, pending);
        }
        pending.chunks.set(chunkIdx, payload);

        if (pending.chunks.size < pending.total) {
            return;
        }

        this.#pendingPointChunks.delete(sender);
        this.#lastCompletedBatchBySender.set(sender, batchId);

        const scores = new Map();
        for (let i = 1; i <= pending.total; i++) {
            const part = pending.chunks.get(i);
            if (typeof part !== "string") {
                return;
            }
            if (!part) {
                continue;
            }
            for (const pair of part.split(",")) {
                const sepIdx = pair.lastIndexOf(":");
                if (sepIdx <= 0) {
                    continue;
                }
                const encodedName = pair.slice(0, sepIdx);
                const rawRig = pair.slice(sepIdx + 1);
                if (!/^\d+$/.test(rawRig)) {
                    continue;
                }
                const rig = Number.parseInt(rawRig, 10);
                if (rig < 0 || rig > 9999) {
                    continue;
                }
                let name;
                try {
                    name = decodeURIComponent(encodedName);
                } catch {
                    continue;
                }
                if (name) {
                    scores.set(name, rig);
                }
            }
        }

        if (scores.size === 0) {
            return;
        }

        this.#receivedScoreSnapshots.set(sender, {
            sender,
            scores,
            receivedAt: Date.now(),
            missedRounds: 0,
        });
        this.#lastScoreSnapshotSender = sender;

        window.gameChat?.systemMessage(
            `[S/A Sync] Received points snapshot from ${sender} (${scores.size} player(s)). Type "/sa sync" or "/sa sync ${sender}" to apply.`
        );
    };

    #handleRevealSong = (sender, content, correct) => {
        this.#handleReveal(sender, content, this.#playerHashesSongLocked, this.#playerAnswersSong);
        this.#showSong(sender, this.#playerAnswersSong.get(sender), correct);
    };

    #handleRevealArtist = (sender, content, correct) => {
        this.#handleReveal(sender, content, this.#playerHashesArtistLocked, this.#playerAnswersArtist);
        this.#showArtist(sender, this.#playerAnswersArtist.get(sender), correct);
    };

    #handleTeamRevealSong = (sender, content) => {
        this.#handleReveal(sender, content, this.#playerHashesSong, this.#playerAnswersSong);
        this.#showSong(sender, this.#playerAnswersSong.get(sender));
    };

    #handleTeamRevealArtist = (sender, content) => {
        this.#handleReveal(sender, content, this.#playerHashesArtist, this.#playerAnswersArtist);
        this.#showArtist(sender, this.#playerAnswersArtist.get(sender));
    };

    #handleClearSong = (sender) => {
        if (!sender || this.#answersLocked) {
            return;
        }
        this.#playerHashesSong.delete(sender);
        this.#playerAnswersSong.delete(sender);
        this.#showSong(sender, "");
    };

    #handleClearArtist = (sender) => {
        if (!sender || this.#answersLocked) {
            return;
        }
        this.#playerHashesArtist.delete(sender);
        this.#playerAnswersArtist.delete(sender);
        this.#showArtist(sender, "");
    };

    #handleReveal = (sender, content, hashMap, answerMap) => {
        const hash = hashMap.get(sender);
        if (!hash) {
            this.#logger.debug("No saved hash for reveal", `${sender} : ${content}`);
            return;
        }
        if (this.#isCorrect(content, sender, hash)) {
            answerMap.set(sender, content);
            this.#logger.info("reveal handling", `${sender} did send the answer ${content}`);
        } else {
            this.#logger.error("Mismatch between hash and answer", `${sender} : ${content}`);
        }
    };

    #prepareMatch = (str, allowTwoWordSwap = false) => {
        const raw = typeof str === "string" ? str.trim() : "";
        if (!raw) {
            return null;
        }
        if (defaultMode === 0) {
            return { raw };
        }
        return {
            raw,
            lax: normalizeLax(raw),
            swap: allowTwoWordSwap ? normalizeLaxTwoWordKey(raw) : "",
        };
    };

    #matchesPrepared = (sub, exp, allowTwoWordSwap = false) => {
        if (!sub || !exp) {
            return false;
        }
        if (defaultMode === 0) {
            // Strict Mode: case-sensitive and special-character-sensitive
            return sub.raw === exp.raw;
        }
        // Lax Mode: case-insensitive and ignores special characters
        if (!exp.lax) {
            return sub.raw.toLowerCase() === exp.raw.toLowerCase();
        }
        if (sub.lax === exp.lax) {
            return true;
        }
        return allowTwoWordSwap && Boolean(exp.swap) && sub.swap === exp.swap;
    };

    #answerResults = ({ artist, songName } = {}) => {
        this.#receivedScoreSnapshots.forEach((snap) => {
            snap.missedRounds++;
        });
        if (!enableScript) {
            return;
        }
        const songCorrect = this.#gradeSongs(
            songName,
            this.#playerHashesSongLocked,
            this.#playerAnswersSong,
            this.#showSong
        );
        const artistCorrect = this.#gradeArtists(
            artist,
            this.#playerHashesArtistLocked,
            this.#playerAnswersArtist,
            this.#showArtist
        );

        // Rebuild/update S/A scoreboard once per round instead of once per player
        writeRigToScoreboard();

        if (this.#lastLoggedRoundId !== this.#roundId) {
            this.#lastLoggedRoundId = this.#roundId;
            this.#answerHistory.push({
                round: this.#answerHistory.length + 1,
                song: this.#currentSong,
                songCorrect: this.#currentSong ? songCorrect : null,
                songExpected: typeof songName === "string" ? songName.trim() : "",
                artists: currentArtist.join(", "),
                artistCorrect: currentArtist.length > 0 ? artistCorrect : null,
                artistExpected: typeof artist === "string" ? artist.trim() : "",
            });
        }
    };

    #gradeSongs = (expectedTitle, hashesMap, answerMap, revealFunction) => {
        const expected = this.#prepareMatch(expectedTitle, false);
        if (!expected) {
            return null;
        }

        let selfResult = null;
        hashesMap.forEach((_, sender) => {
            const rawAnswer = answerMap.get(sender) ?? "";
            const isMatch = this.#matchesPrepared(this.#prepareMatch(rawAnswer, false), expected, false);
            if (sender === window.selfName) {
                selfResult = isMatch;
            }
            if (isMatch) {
                incrementPlayerRig(sender);
            }
            revealFunction(sender, rawAnswer, isMatch);
        });
        if (selfResult === null && this.#currentSong) {
            selfResult = this.#matchesPrepared(this.#prepareMatch(this.#currentSong, false), expected, false);
        }
        return selfResult;
    };

    #gradeArtists = (expectedArtist, hashesMap, answerMap, revealFunction) => {
        const rawExpected = typeof expectedArtist === "string" ? expectedArtist.trim() : "";
        if (!rawExpected) {
            return null;
        }

        const splitArtistParts = (value) =>
            value
                .split(ARTIST_SEPARATOR_REGEX)
                .map((name) => name.trim())
                .filter(Boolean);

        const expectedFull = this.#prepareMatch(rawExpected, true);
        const expectedParts = splitArtistParts(rawExpected)
            .map((part) => this.#prepareMatch(part, true))
            .filter(Boolean);

        const evaluateArtist = (rawAnswer) => {
            if (!rawAnswer) {
                return false;
            }
            const hasMultipleSubmissions = rawAnswer.includes(ARTIST_DELIMITER);

            // 1. Direct full-string match only for single submissions (so "A||B" can't strip "||" and match "AB")
            if (
                !hasMultipleSubmissions &&
                this.#matchesPrepared(this.#prepareMatch(rawAnswer, true), expectedFull, true)
            ) {
                return true;
            }
            if (expectedParts.length === 0) {
                return false;
            }

            // 2. Split each submission and require an exact 1-to-1 count with no empty/separator-only extras
            const submittedEntries = hasMultipleSubmissions
                ? rawAnswer.split(ARTIST_DELIMITER)
                : [rawAnswer];
            const submittedParts = [];
            for (const entry of submittedEntries) {
                const parts = splitArtistParts(entry);
                if (parts.length === 0) {
                    return false;
                }
                for (const part of parts) {
                    const prepared = this.#prepareMatch(part, true);
                    if (!prepared) {
                        return false;
                    }
                    submittedParts.push(prepared);
                }
            }
            if (submittedParts.length !== expectedParts.length) {
                return false;
            }

            // Bipartite matching prevents order-dependent misses in Lax Mode (e.g. 2-word swaps vs. unspaced names)
            const matchSubmittedToExpected = new Array(submittedParts.length).fill(-1);
            const tryMatch = (expIdx, visitedSubmitted) => {
                const exp = expectedParts[expIdx];
                for (let subIdx = 0; subIdx < submittedParts.length; subIdx++) {
                    if (
                        visitedSubmitted[subIdx] ||
                        !this.#matchesPrepared(submittedParts[subIdx], exp, true)
                    ) {
                        continue;
                    }
                    visitedSubmitted[subIdx] = true;
                    if (
                        matchSubmittedToExpected[subIdx] === -1 ||
                        tryMatch(matchSubmittedToExpected[subIdx], visitedSubmitted)
                    ) {
                        matchSubmittedToExpected[subIdx] = expIdx;
                        return true;
                    }
                }
                return false;
            };

            for (let expIdx = 0; expIdx < expectedParts.length; expIdx++) {
                if (!tryMatch(expIdx, new Array(submittedParts.length).fill(false))) {
                    return false;
                }
            }
            return true;
        };

        let selfResult = null;
        hashesMap.forEach((_, sender) => {
            const rawAnswer = answerMap.get(sender) ?? "";
            const isMatch = evaluateArtist(rawAnswer);
            if (sender === window.selfName) {
                selfResult = isMatch;
            }
            if (isMatch) {
                incrementPlayerRig(sender);
            }
            revealFunction(sender, rawAnswer, isMatch);
        });
        if (selfResult === null && currentArtist.length > 0) {
            selfResult = evaluateArtist(this.#encodeArtists(currentArtist));
        }
        return selfResult;
    };

    #isCorrect = (value, sender, answer) => {
        const hash = answer.substring(0, 16);
        const timestamp = answer.substring(16);
        if (hash === this.#hash(value, sender, timestamp)) {
            return true;
        }
        return value.includes(ARTIST_DELIMITER) || value.split(",").length > 1;
    };

    #submitSong = (song) => {
        if (this.#isInputLocked()) {
            return;
        }
        song = song.trim();
        if (!song) {
            return;
        }
        const maxLen = MAX_CHAT_LENGTH - this.#answerRevealHeader(this.#songHeader).length;
        if (song.length > maxLen) {
            song = song.slice(0, maxLen);
        }
        this.#songSubmitSeq++;
        if (localOnly) {
            this.#playerHashesSong.set(window.selfName, "local");
            this.#playerAnswersSong.set(window.selfName, song);
        } else {
            this.#submit(this.#hashHeader + this.#songHeader, song);
            this.#teamSubmit(this.#teamHeader + this.#songHeader, song, this.#songSubmitSeq);
        }
        this.#logger.debug("Submitted song", song);
        this.#currentSong = song;
        this.#updateSubmittedDisplay();
    };

    #submitArtist = (artist, pos) => {
        if (this.#isInputLocked()) {
            return;
        }
        artist = artist.trim();
        if (!artist) {
            return;
        }
        const maxLen = MAX_CHAT_LENGTH - this.#answerRevealHeader(this.#artistHeader).length;
        if (artist.length > maxLen) {
            artist = artist.slice(0, maxLen);
        }
        const laxKey = normalizeLax(artist);
        const laxTwoWordKey = normalizeLaxTwoWordKey(artist);
        const existingIdx = currentArtist.findIndex((a) => {
            if (!laxKey) {
                return a.toLowerCase() === artist.toLowerCase();
            }
            return normalizeLax(a) === laxKey || (laxTwoWordKey && normalizeLaxTwoWordKey(a) === laxTwoWordKey);
        });
        let targetPos = pos;
        if (targetPos < 0 && existingIdx !== -1) {
            if (defaultMode === 1 || currentArtist[existingIdx] === artist) {
                this.#updateSubmittedDisplay();
                return;
            }
            // In Strict Mode, re-submitting the same artist with different casing/punctuation replaces the old entry
            targetPos = existingIdx;
        }

        const nextArtists = [...currentArtist];
        if (targetPos < 0) {
            nextArtists.push(artist);
        } else {
            nextArtists[targetPos] = artist;
        }
        const { fitted, skipped } = this.#fitArtistsWithinLimit(nextArtists, maxLen);
        if (skipped > 0) {
            window.gameChat?.systemMessage(
                `S/A Mode: Cannot fit all artists within AMQ's ${MAX_CHAT_LENGTH}-character chat limit.`
            );
            this.#updateSubmittedDisplay();
            return;
        }

        currentArtist = fitted;
        const encoded = this.#encodeArtists(currentArtist);
        this.#artistSubmitSeq++;
        if (localOnly) {
            this.#playerHashesArtist.set(window.selfName, "local");
            this.#playerAnswersArtist.set(window.selfName, encoded);
        } else {
            this.#submit(this.#hashHeader + this.#artistHeader, encoded);
            this.#teamSubmit(this.#teamHeader + this.#artistHeader, encoded, this.#artistSubmitSeq);
        }
        this.#logger.debug("Submitted artist", artist);
        this.#updateSubmittedDisplay();
    };

    #teamSubmit = async (header, value, seq = null) => {
        if (localOnly || !sendTeamMessages || !window.quiz?.teamMode) {
            return;
        }
        const prefixLen = this.#signature.length + header.length;
        const maxLen = MAX_CHAT_LENGTH - prefixLen;
        const safeValue = value.length > maxLen ? value.slice(0, maxLen) : value;

        // Always send early plaintext guesses to team chat only — never fall back to all chat.
        // Wait briefly so the batched public hash arrives before the instant team message.
        const roundId = this.#roundId;
        const isSong = header === this.#teamHeader + this.#songHeader;
        await this.#wait(TEAM_SUBMIT_DELAY_MS);
        if (
            !enableScript ||
            localOnly ||
            this.#isSpectator() ||
            this.#roundId !== roundId ||
            this.#answersLocked ||
            (seq !== null && seq !== (isSong ? this.#songSubmitSeq : this.#artistSubmitSeq))
        ) {
            return;
        }
        this.#sendMessage(this.#signature + header + safeValue, true);
    };

    #submit = (header, value) => {
        const timestamp = Date.now().toString(16).toUpperCase();
        const hash = this.#hash(value, window.selfName, timestamp);
        const hashBody = hash + timestamp;
        if (header === this.#hashHeader + this.#songHeader) {
            this.#playerHashesSong.set(window.selfName, hashBody);
        } else if (header === this.#hashHeader + this.#artistHeader) {
            this.#playerHashesArtist.set(window.selfName, hashBody);
        }
        return this.#sendMessage(this.#signature + header + hashBody);
    };

    #hash = (inputString, sender, timestamp) => {
        const first = this.#calculateHash(inputString, sender, timestamp);
        const second = this.#calculateHash(inputString.split("").reverse().join(""), sender, timestamp);
        return (first.toString(16).padEnd(8, "0") + second.toString(16).padEnd(8, "0")).toUpperCase();
    };

    #calculateHash = (inputString, sender, timestamp) => this.#hashCode(sender + inputString + timestamp);

    #hashCode = (str) => {
        const input = `${str}alphanumeric`.toLowerCase();
        let hash = 0;
        for (let i = 0; i < input.length; i++) {
            hash = (hash << 5) - hash + input.charCodeAt(i);
            hash |= 0;
        }
        return Math.abs(hash);
    };

    #lockAnswers = () => {
        if (this.#songField) {
            this.#songField.disabled = true;
            this.#songField.value = this.#currentSong;
        }
        if (this.#artistField) {
            this.#artistField.disabled = true;
            this.#artistField.value = currentArtist.join(", ");
        }
        this.#updateSubmittedDisplay();
    };

    #answerReveal = () => {
        // Always snapshot hashes so background verification stays in sync
        this.#playerHashesSongLocked = new Map(this.#playerHashesSong);
        this.#playerHashesArtistLocked = new Map(this.#playerHashesArtist);

        if (!enableScript) {
            return;
        }
        this.#answersLocked = true;
        this.#lockAnswers();

        if (this.#isSpectator()) {
            return;
        }

        if (localOnly) {
            if (this.#currentSong !== "") {
                this.#playerHashesSongLocked.set(window.selfName, "local");
                this.#playerAnswersSong.set(window.selfName, this.#currentSong);
                this.#showSong(window.selfName, this.#currentSong);
            }
            if (currentArtist.length !== 0) {
                const encodedArtists = this.#encodeArtists(currentArtist);
                this.#playerHashesArtistLocked.set(window.selfName, "local");
                this.#playerAnswersArtist.set(window.selfName, encodedArtists);
                this.#showArtist(window.selfName, encodedArtists);
            }
            return;
        }

        const template = (header, value) => `${this.#answerRevealHeader(header)}${value}`;
        if (this.#currentSong !== "") {
            const maxSongLen = MAX_CHAT_LENGTH - this.#answerRevealHeader(this.#songHeader).length;
            const songMsg =
                this.#currentSong.length > maxSongLen ? this.#currentSong.slice(0, maxSongLen) : this.#currentSong;
            this.#sendMessage(template(this.#songHeader, songMsg));
        }
        if (currentArtist.length !== 0) {
            const maxArtistLen = MAX_CHAT_LENGTH - this.#answerRevealHeader(this.#artistHeader).length;
            const { fitted, skipped } = this.#fitArtistsWithinLimit(currentArtist, maxArtistLen);
            if (skipped > 0) {
                const msg = `S/A Mode: ${skipped} artist(s) omitted to stay within AMQ's ${MAX_CHAT_LENGTH}-character chat limit.`;
                console.warn(msg);
                window.gameChat?.systemMessage(msg);
            }
            if (fitted.length > 0) {
                this.#sendMessage(template(this.#artistHeader, this.#encodeArtists(fitted)));
            }
        }
    };

    #answerRevealHeader = (header) => `${this.#signature}${this.#revealHeader}${header}`;

    #sendMessage = (msg, teamMessage = false) => {
        if (!window.socket?.sendCommand) {
            this.#logger.warn("Socket unavailable, message not sent", msg);
            return Promise.resolve(false);
        }
        window.socket.sendCommand({
            type: "lobby",
            command: "game chat message",
            data: {
                msg,
                teamMessage,
            },
        });
        this.#logger.info("Sent Message", msg);
        return Promise.resolve(true);
    };
}

function initCore() {
    if (isCoreInitialized) {
        return;
    }
    const ListenerCtor = getListenerCtor();
    if (!ListenerCtor || !window.gameChat || !window.socket) {
        return;
    }
    isCoreInitialized = true;
    if (!window.songArtist) {
        window.songArtist = new SongArtistMode();
    }
    initListeners();
}

function setup() {
    if (isSetupDone) {
        return;
    }
    isSetupDone = true;

    initCore();

    if (typeof AMQ_addScriptData === "function") {
        AMQ_addScriptData({
            name: " AMQ Better Song Artist Mode",
            author: "4Lajf (forked from Zolhungaj)",
            description: `Makes you able to play song/artist with other people who have this script installed. Includes dropdown (with auto-update) and scoretable.`,
        });
    }

    document.addEventListener("keydown", toggleScript);
    window.addEventListener("resize", scheduleSaScoreboardPosition);
    applyDropdownState();

    // CSS stuff
    AMQ_addStyle(`
            body.sa-dropdowns-disabled #songs-list,
            body.sa-dropdowns-disabled #artists-list {
                display: none !important;
            }
            .sa-dropdown-list,
            .sa-scoreboard-container,
            .sa-scoreboard-entries {
                scrollbar-width: thin;
                scrollbar-color: #6f6f6f #333333;
            }
            .sa-dropdown-list::-webkit-scrollbar,
            .sa-scoreboard-container::-webkit-scrollbar,
            .sa-scoreboard-entries::-webkit-scrollbar {
                width: 6px;
            }
            .sa-dropdown-list::-webkit-scrollbar-track,
            .sa-scoreboard-container::-webkit-scrollbar-track,
            .sa-scoreboard-entries::-webkit-scrollbar-track {
                background: #333333;
                border-radius: 0.3em;
            }
            .sa-dropdown-list::-webkit-scrollbar-thumb,
            .sa-scoreboard-container::-webkit-scrollbar-thumb,
            .sa-scoreboard-entries::-webkit-scrollbar-thumb {
                background: #6f6f6f;
                border-radius: 0.3em;
            }
            .sa-dropdown-list::-webkit-scrollbar-thumb:hover,
            .sa-scoreboard-container::-webkit-scrollbar-thumb:hover,
            .sa-scoreboard-entries::-webkit-scrollbar-thumb:hover {
                background: #8a8a8a;
            }
            .sa-dropdown-list {
                max-height: 190px;
                overflow-y: auto;
                overflow-x: hidden;
                overscroll-behavior: contain;
                position: absolute;
                top: 100%;
                left: 0;
                z-index: 9999 !important;
                width: 100%;
                background: #424242;
                border: none;
                box-shadow: 0 0 10px 2px rgb(0 0 0);
                border-radius: 0.3em;
                margin: 0.2em 0 0;
                text-shadow: none;
                box-sizing: border-box;
                list-style: none;
                padding: 0;
            }
            .sa-dropdown-list:empty {
                display: none !important;
            }
            .sa-dropdown-item {
                position: relative;
                padding: 0.2em 0.5em;
                cursor: pointer;
                background-color: #424242;
                outline: none;
            }
            .sa-dropdown-item:hover,
            .sa-dropdown-item:focus {
                background-color: #3d6d8f;
            }
            .sa-dropdown-match {
                color: #4497ea;
            }
            #qpAnswerInputContainer,
            #qpAnswerInputContainer:focus-within,
            #qpAnswerInputContainer .awesomplete,
            #qpAnswerInputContainer input,
            #qpAnswerInputContainer input:focus,
            #qpAnswerInputContainer input:focus-visible,
            .sa-input-container,
            .sa-input-container:focus-within,
            .sa-input-container .awesomplete,
            .sa-input-container input,
            .sa-input-container input:focus,
            .sa-input-container input:focus-visible {
                box-shadow: none !important;
                -webkit-box-shadow: none !important;
                text-shadow: none !important;
                filter: none !important;
            }
            #qpAnswerInputContainer input::placeholder,
            .sa-input-container input::placeholder {
                text-shadow: none !important;
            }
            #qpAnimeCenterContainer > #qpAnswerInputContainer {
                margin-bottom: 0 !important;
            }
            #songartist,
            #song,
            #artist {
                width: 100%;
            }
            #songartist,
            #artist {
                margin-top: 4px;
            }
            .sa-input-container {
                position: relative;
                display: flex;
                align-items: center;
                width: var(--sa-answer-box-width, 100%) !important;
                max-width: 100% !important;
                min-height: var(--sa-answer-box-height, 32px);
                height: var(--sa-answer-box-height, auto) !important;
                padding: var(--sa-answer-box-pad-top, 5px) var(--sa-answer-box-pad-right, 5px) var(--sa-answer-box-pad-bottom, 5px) var(--sa-answer-box-pad-left, 5px) !important;
                background-color: var(--sa-answer-box-frame-bg, #424242) !important;
                border: none !important;
                border-radius: var(--sa-answer-box-radius, 0px) !important;
                margin: 0 auto 0 var(--sa-answer-box-left, auto) !important;
                box-sizing: border-box;
            }
            .sa-answer-input {
                flex: 1 1 auto;
                width: 100%;
                height: 100%;
                min-width: 0;
                outline: none;
                box-sizing: border-box;
            }
            #sa-submitted-status {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 4px 10px;
                margin-top: 3px;
                font-size: 12px;
                line-height: 1.3;
                color: rgba(255, 255, 255, 0.85);
                text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
                pointer-events: none;
            }
            .sa-submitted-part {
                display: inline-flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 4px;
                max-width: 100%;
            }
            .sa-submitted-part b {
                color: #9dc8f5;
                font-weight: 600;
            }
            .sa-submitted-chip {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                max-width: 100%;
                padding: 1px 5px;
                border-radius: 3px;
                background: rgba(0, 0, 0, 0.4);
                overflow-wrap: anywhere;
                pointer-events: auto;
            }
            .sa-remove-btn {
                appearance: none;
                border: none;
                background: transparent;
                color: rgba(255, 255, 255, 0.65);
                font-size: 13px;
                font-weight: 700;
                line-height: 1;
                padding: 0 2px;
                margin: 0;
                cursor: pointer;
                text-shadow: none;
                pointer-events: auto;
            }
            .sa-remove-btn:hover,
            .sa-remove-btn:focus-visible {
                color: #ff6b6b;
                outline: none;
            }
            .sa-scoreboard-fallback-header {
                font-weight: 600;
                margin-bottom: 4px;
            }
            .customCheckboxContainer {
                display: flex;
            }
            .customCheckboxContainer > div {
                display: inline-block;
                margin: 5px 0px;
            }
            .customCheckboxContainer > .customCheckboxContainerLabel {
                margin-left: 5px;
                margin-top: 5px;
                font-weight: normal;
            }
            .offset1 { margin-left: 20px; }
            .offset2 { margin-left: 40px; }
            .offset3 { margin-left: 60px; }
            .offset4 { margin-left: 80px; }
        `);
}

function startScript() {
    if (document.getElementById("startPage")) {
        return;
    }

    loadSettings();
    initCore();

    const loadingScreen = document.getElementById("loadingScreen");
    if (loadingScreen && loadingScreen.classList.contains("hidden") && isCoreInitialized) {
        setup();
        return;
    }

    // Wait until AMQ globals and #loadingScreen are ready before initializing UI/listeners
    const loadInterval = setInterval(() => {
        if (document.getElementById("startPage")) {
            clearInterval(loadInterval);
            return;
        }
        initCore();
        const screen = document.getElementById("loadingScreen");
        if (screen && screen.classList.contains("hidden") && isCoreInitialized) {
            clearInterval(loadInterval);
            setup();
            return;
        }
        if (++loadAttempts >= MAX_LOAD_ATTEMPTS) {
            clearInterval(loadInterval);
        }
    }, 500);
}

startScript();