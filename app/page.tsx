'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import categoryData from '../content/categories.json';
import levelData from '../content/levels.json';
import themeData from '../content/themes.json';
import { CardFace, labelSizeClass, resolveCardVisual } from './card-face.mjs';

type Category = { id: string; name: string; words: string[]; visual?: { kind?: string; key?: string }; wordVisuals?: Record<string, string>; wordImages?: Record<string, string>; categoryImage?: string };
type Card = { id: string; type: 'word' | 'category'; label: string; categoryId: string; faceUp: boolean };
type Source = number | 'waste';
type DrawCycleState = { drawsRemaining: number; hadLegalMove: boolean; deadEnd: boolean; cycleId: number };
type Move = { kind: 'stack' | 'foundation' | 'draw' | 'redeal' | 'shuffle' | 'lifeline'; from: Source | 'stock'; fromIndex?: number; to?: number; cards: Card[]; moveCost?: number; drawCycleBefore?: DrawCycleState; previousLayout?: { tableau: Card[][]; stock: Card[]; waste: Card[] } };
type Level = { id: string; name: string; difficulty: number; difficultyScore: number; totalCards: number; categoryCount: number; wordCounts: number[]; cardCount: number };
type GameState = { categoryIds: string[]; tableau: Card[][]; stock: Card[]; waste: Card[]; foundations: (string | null)[]; completed: Record<string, string[]>; moves: number; history: Move[]; drawCycle: DrawCycleState };
type Settings = { themeId: string; reducedMotion: boolean; showStockCount: boolean; allowCategoryStack: boolean; interactionMode: 'click' | 'drag' };
type HintArrow = { from: { x: number; y: number }; to: { x: number; y: number } };
type ClearBest = { levelId: string; moves: number; isNewBest: boolean; previousBest?: number };
type TouchDrag = { card: Card; x: number; y: number };
type ThemeColors = Record<string, string> & {
  canvasStart: string; canvasEnd: string; wordFront: string; categoryFront: string;
  cardBack: string; cardBackStripe: string; wordText: string; categoryText: string;
  cardBorder: string; selectedBorder: string; uiText: string; uiMuted: string;
  uiSurface: string; uiRaised: string; uiRaisedText: string; uiBorder: string;
  uiAccent: string; uiAccentText: string;
};
type Theme = { id: string; name: string; colors: ThemeColors; cards: { borderWidth: number; borderRadius: number; shadow: string } };
type FlightRect = { left: number; top: number; width: number; height: number };
type FlyingCard = { card: Card; from: FlightRect; center: FlightRect; destination?: FlightRect; turn: number };
type ShuffleAnimation = { kind: 'shuffle' | 'lifeline'; phase: 'source' | 'gather' | 'mix' | 'scatter'; cards: FlyingCard[] };

const categories = new Map((categoryData.categories as Category[]).map((category) => [category.id, category]));
const themes = themeData.themes as Theme[];
const themeMap = new Map(themes.map((theme) => [theme.id, theme]));
const levels = levelData.levels.map((item) => ({ ...item, categoryCount: item.categoryCount, cardCount: item.totalCards })) as Level[];
const SAVE_KEY = 'solitaire-associations.save-v6';
const SETTINGS_KEY = 'solitaire-associations.settings-v1';
const PERSONAL_BESTS_KEY = 'solitaire-associations.personal-bests-v1';
const DEFAULT_SETTINGS: Settings = { themeId: 'default', reducedMotion: false, showStockCount: true, allowCategoryStack: true, interactionMode: 'drag' };

function validateLevels() {
  const available = new Map<number, number>();
  for (const category of categories.values()) available.set(category.words.length, (available.get(category.words.length) ?? 0) + 1);
  const ids = new Set<string>();
  for (const level of levels) {
    if (ids.has(level.id) || level.wordCounts.length !== level.categoryCount || level.categoryCount < 4 || level.categoryCount > 12) throw new Error(`Invalid level recipe: ${level.id}`);
    ids.add(level.id);
    const total = level.categoryCount + level.wordCounts.reduce((sum, count) => sum + count, 0);
    if (total !== level.totalCards || level.totalCards < 25 || level.totalCards > 75) throw new Error(`Invalid card total: ${level.id}`);
    const requested = new Map<number, number>();
    for (const count of level.wordCounts) requested.set(count, (requested.get(count) ?? 0) + 1);
    for (const [count, needed] of requested) if (needed > (available.get(count) ?? 0)) throw new Error(`Not enough ${count}-word categories for ${level.id}`);
  }
}
validateLevels();

function shuffled<T>(items: T[], seed: number) {
  const copy = [...items]; let state = seed || 1;
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const next = state % (index + 1);
    [copy[index], copy[next]] = [copy[next], copy[index]];
  }
  return copy;
}

function randomSeed() {
  if (typeof crypto !== 'undefined' && 'getRandomValues' in crypto) {
    const value = new Uint32Array(1);
    crypto.getRandomValues(value);
    return value[0] || 1;
  }
  return Math.floor(Math.random() * 0xffffffff) || 1;
}

function resolveCategoryIds(seed: number, level: Level) {
  const used = new Set<string>();
  return level.wordCounts.map((wordCount, index) => {
    const candidates = shuffled([...categories.values()].filter((category) => category.words.length === wordCount && !used.has(category.id)), seed + index * 7919);
    const selected = candidates[0];
    if (!selected) throw new Error(`Unable to resolve category recipe for ${level.id}`);
    used.add(selected.id);
    return selected.id;
  });
}

function dealRemainingCards(cards: Card[], seed: number) {
  const shuffledDeck = shuffled(cards.map((card) => ({ ...card, faceUp: false })), seed);
  const targetDeal = Math.round(shuffledDeck.length / 2);
  const starts = Array.from({ length: Math.max(1, Math.floor((shuffledDeck.length - 6) / 4) + 1) }, (_, index) => index);
  const firstColumnCount = starts.reduce((best, candidate) => Math.abs((4 * candidate) + 6 - targetDeal) < Math.abs((4 * best) + 6 - targetDeal) ? candidate : best, 0);
  const tableau = Array.from({ length: 4 }, (_, index) => shuffledDeck.splice(0, firstColumnCount + index));
  tableau.forEach((column) => {
    const top = column.at(-1);
    if (top) top.faceUp = true;
  });
  return { tableau, stock: shuffledDeck };
}

function makeGame(seed = 101, level = levels[0]): GameState {
  const categoryIds = resolveCategoryIds(seed, level);
  const activeCategories = categoryIds.map((id) => categories.get(id)!);
  const deck: Card[] = activeCategories.flatMap((category) => [
    { id: `category:${category.id}`, type: 'category' as const, label: category.name, categoryId: category.id, faceUp: false },
    ...category.words.map((word) => ({ id: `word:${category.id}:${word}`, type: 'word' as const, label: word, categoryId: category.id, faceUp: false })),
  ]);
  const { tableau, stock } = dealRemainingCards(deck, seed);
  return { categoryIds, tableau, stock, waste: [], foundations: Array(4).fill(null), completed: Object.fromEntries(activeCategories.map((category) => [category.id, []])), moves: 0, history: [], drawCycle: { drawsRemaining: stock.length, hadLegalMove: false, deadEnd: false, cycleId: 0 } };
}

function revealTop(column: Card[]) {
  return column.map((card, index) => index === column.length - 1 ? { ...card, faceUp: true } : card);
}

function restoreToColumn(column: Card[], cards: Card[], fromIndex = column.length) {
  const prefix = column.slice(0, fromIndex).map((card, index, source) => index === source.length - 1 ? { ...card, faceUp: false } : card);
  return [...prefix, ...cards.map((card) => ({ ...card, faceUp: true }))];
}

function normalizeGame(candidate: Partial<GameState>, level = levels[0]): GameState {
  const fresh = makeGame(101, level);
  if (!Array.isArray(candidate.categoryIds) || !candidate.categoryIds.length
    || !candidate.categoryIds.every(id => categories.has(id))) return fresh;
  const categoryIds = candidate.categoryIds;
  const activeCategories = categoryIds.map((id) => categories.get(id)!);
  const tableau = Array.isArray(candidate.tableau) ? candidate.tableau.map((column) => Array.isArray(column) ? column.map((card, index) => ({ ...card, faceUp: card.faceUp ?? index === column.length - 1 })) : []) : fresh.tableau;
  return {
    ...fresh,
    ...candidate,
    categoryIds,
    tableau,
    stock: Array.isArray(candidate.stock) ? candidate.stock : fresh.stock,
    waste: Array.isArray(candidate.waste) ? candidate.waste : [],
    foundations: Array.from({ length: 4 }, (_, index) => {
      const foundationId = Array.isArray(candidate.foundations) ? candidate.foundations[index] : null;
      return typeof foundationId === 'string' && categoryIds.includes(foundationId) ? foundationId : null;
    }),
    completed: Object.fromEntries(activeCategories.map((category) => [category.id, Array.isArray(candidate.completed?.[category.id]) ? candidate.completed[category.id] : []])),
    history: Array.isArray(candidate.history) ? candidate.history : [],
    drawCycle: candidate.drawCycle && typeof candidate.drawCycle === 'object'
      ? { drawsRemaining: Math.max(0, Math.min(candidate.stock?.length ?? 0, Number(candidate.drawCycle.drawsRemaining) || 0)), hadLegalMove: Boolean(candidate.drawCycle.hadLegalMove), deadEnd: Boolean(candidate.drawCycle.deadEnd), cycleId: Math.max(0, Number(candidate.drawCycle.cycleId) || 0) }
      : { drawsRemaining: Array.isArray(candidate.stock) ? candidate.stock.length : 0, hadLegalMove: Boolean(candidate.waste?.length), deadEnd: false, cycleId: 0 },
  } as GameState;
}

function hasLegalMove(game: GameState, allowCategoryStack: boolean) {
  const emptyColumns = game.tableau.flatMap((column, index) => column.length === 0 ? [index] : []);
  const sources: { source: Source; cards: Card[] }[] = [];
  game.tableau.forEach((column, index) => {
    const firstOpen = column.findIndex((card) => card.faceUp);
    if (firstOpen < 0) return;
    const openStack = column.slice(firstOpen);
    sources.push({ source: index, cards: openStack });
    // A category may be selected by itself when it is the exposed top card.
    const top = column.at(-1);
    if (top?.type === 'category') sources.push({ source: index, cards: [top] });
  });
  const wasteTop = game.waste.at(-1);
  if (wasteTop) sources.push({ source: 'waste', cards: [wasteTop] });

  for (const { source, cards } of sources) {
    if (emptyColumns.some((index) => index !== source)) return true;
    const card = cards[0];
    if (card.type === 'category') {
      if (cards.length !== 1) continue;
      if (game.foundations.some((foundation) => foundation === null)) return true;
      if (allowCategoryStack && game.tableau.some((column, index) => index !== source && column.at(-1)?.type === 'word' && column.at(-1)?.categoryId === card.categoryId)) return true;
      continue;
    }
    if (cards.some((item) => item.type !== 'word' || item.categoryId !== card.categoryId)) continue;
    if (game.foundations.includes(card.categoryId)) return true;
    if (game.tableau.some((column, index) => index !== source && column.at(-1)?.type === 'word' && column.at(-1)?.categoryId === card.categoryId)) return true;
  }
  return false;
}

export default function Home() {
  const [level, setLevel] = useState(() => levels[0]);
  const [game, setGame] = useState<GameState>(() => makeGame(101, levels[0]));
  const [selectedColumn, setSelectedColumn] = useState<Source | null>(null);
  const [selectedStart, setSelectedStart] = useState<number | null>(null);
  const [showLevels, setShowLevels] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [personalBests, setPersonalBests] = useState<Record<string, number>>({});
  const [clearBest, setClearBest] = useState<ClearBest | null>(null);
  const [celebratingSlot, setCelebratingSlot] = useState<number | null>(null);
  const [celebratingCategory, setCelebratingCategory] = useState<string | null>(null);
  const [message, setMessage] = useState('Move an uncovered category card to an empty foundation.');
  const [flash, setFlash] = useState<string | null>(null);
  const [saveReady, setSaveReady] = useState(false);
  const [personalBestsReady, setPersonalBestsReady] = useState(false);
  const [dismissedNoMoveNoticeKey, setDismissedNoMoveNoticeKey] = useState<string | null>(null);
  const canvasRef = useRef<HTMLElement>(null);
  const cardRefs = useRef<Record<string, HTMLElement | null>>({});
  const stockPileRef = useRef<HTMLButtonElement>(null);
  const wastePileRef = useRef<HTMLElement>(null);
  const levelMenuRef = useRef<HTMLElement>(null);
  const currentLevelRef = useRef<HTMLButtonElement>(null);
  const touchGesture = useRef<{ pointerId: number; source: Source; cardIndex?: number; card: Card; x: number; y: number; moved: boolean } | null>(null);
  const lastTouchDrop = useRef(0);
  const finishPointerDragRef = useRef<(clientX: number, clientY: number) => void>(() => {});
  const [hintArrow, setHintArrow] = useState<HintArrow | null>(null);
  const [touchDrag, setTouchDrag] = useState<TouchDrag | null>(null);
  const [shuffleAnimation, setShuffleAnimation] = useState<ShuffleAnimation | null>(null);
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());
  const theme = themeMap.get(settings.themeId) ?? themes[0];
  const shuffleCardIds = useMemo(() => new Set(shuffleAnimation?.cards.map((flight) => flight.card.id) ?? []), [shuffleAnimation]);
  const remaining = useMemo(() => game.tableau.reduce((total, column) => total + column.length, 0) + game.stock.length + game.waste.length, [game.tableau, game.stock, game.waste]);
  const selectedCards = selectedColumn === null ? [] : selectedColumn === 'waste' ? game.waste.slice(-1) : game.tableau[selectedColumn].slice(selectedStart ?? game.tableau[selectedColumn].length - 1);
  const selected = selectedCards[0] ?? null;
  const isComplete = remaining === 0;
  const noMovesAvailable = useMemo(() => !isComplete && !hasLegalMove(game, settings.allowCategoryStack), [game, isComplete, settings.allowCategoryStack]);
  const noMoveNoticeKey = `${game.drawCycle.cycleId}:${game.drawCycle.deadEnd ? 'full-cycle' : 'current'}`;
  const showNoMoveNotice = noMovesAvailable && dismissedNoMoveNoticeKey !== noMoveNoticeKey;
  const faceDownCardCount = useMemo(() => game.tableau.reduce((total, column) => total + column.filter((card) => !card.faceUp).length, 0), [game.tableau]);
  const categoryTotals = useMemo(() => {
    const totals = new Map(Object.entries(game.completed).map(([id, words]) => [id, words.length]));
    for (const pile of [...game.tableau, game.stock, game.waste]) {
      for (const card of pile) {
        if (card.type === 'word') totals.set(card.categoryId, (totals.get(card.categoryId) ?? 0) + 1);
      }
    }
    return totals;
  }, [game.completed, game.tableau, game.stock, game.waste]);

  function wrongCategory(text = 'Wrong category') {
    setFlash(text);
    window.setTimeout(() => setFlash(null), 900);
  }

  function dismissNoMoveNotice(key = noMoveNoticeKey) {
    setDismissedNoMoveNoticeKey(key);
  }

  function beginTouchDrag(event: ReactPointerEvent<HTMLButtonElement>, card: Card, source: Source, cardIndex?: number) {
    if (settings.interactionMode !== 'drag' || event.pointerType === 'mouse' || !event.isPrimary || touchGesture.current) return;
    touchGesture.current = { pointerId: event.pointerId, source, cardIndex, card, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function finishPointerDrag(clientX: number, clientY: number) {
    const gesture = touchGesture.current;
    touchGesture.current = null;
    setTouchDrag(null);
    if (!gesture?.moved) return;
    lastTouchDrop.current = performance.now();
    const target = document.elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>('[data-foundation-index], [data-card-id], [data-column-index]');
    if (!target) return;
    if (target.dataset.foundationIndex !== undefined) {
      moveToFoundation(Number(target.dataset.foundationIndex));
      return;
    }
    const column = target.closest<HTMLElement>('[data-column-index]')?.dataset.columnIndex;
    if (column === undefined || Number(column) === gesture.source) return;
    if (target.dataset.cardIndex !== undefined) select(Number(column), Number(target.dataset.cardIndex));
    else if (!target.querySelector('[data-card-id]')) moveToEmptyColumn(Number(column));
  }

  finishPointerDragRef.current = finishPointerDrag;
  const beginDragSelectRef = useRef(beginDragSelect);
  beginDragSelectRef.current = beginDragSelect;

  useEffect(() => {
    if (settings.interactionMode !== 'drag') return;
    function move(event: PointerEvent) {
      const gesture = touchGesture.current;
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      if (!gesture.moved) {
        if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 6) return;
        gesture.moved = true;
        beginDragSelectRef.current(gesture.source, gesture.cardIndex);
      }
      setTouchDrag({ card: gesture.card, x: event.clientX, y: event.clientY });
    }
    function release(event: PointerEvent) {
      if (touchGesture.current?.pointerId === event.pointerId) finishPointerDragRef.current(event.clientX, event.clientY);
    }
    function cancel(event: PointerEvent) {
      if (touchGesture.current?.pointerId !== event.pointerId) return;
      touchGesture.current = null;
      setTouchDrag(null);
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('lostpointercapture', cancel);
    return () => {
      touchGesture.current = null;
      setTouchDrag(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('lostpointercapture', cancel);
    };
  }, [settings.interactionMode]);

  useEffect(() => {
    if (!showSettings) return;
    const handleOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('.settings-panel, .settings-action')) return;
      setShowSettings(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointer);
    return () => document.removeEventListener('pointerdown', handleOutsidePointer);
  }, [showSettings]);

  useEffect(() => {
    if (!showLevels) return;
    const frame = window.requestAnimationFrame(() => {
      const menu = levelMenuRef.current;
      const current = currentLevelRef.current;
      if (menu && current) {
        const currentOffset = current.getBoundingClientRect().top - menu.getBoundingClientRect().top + menu.scrollTop;
        menu.scrollTop = Math.max(0, currentOffset - 4);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [showLevels, level.id]);

  useEffect(() => {
    if (shuffleAnimation?.phase !== 'mix') return;
    const timer = window.setTimeout(() => {
      const canvas = canvasRef.current;
      if (!canvas) { setShuffleAnimation(null); return; }
      const canvasRect = canvas.getBoundingClientRect();
      const rectFor = (element: HTMLElement): FlightRect => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left - canvasRect.left, top: rect.top - canvasRect.top, width: rect.width, height: rect.height };
      };
      setShuffleAnimation((current) => current ? {
        ...current,
        phase: 'scatter',
        cards: current.cards.map((flight) => {
          const target = cardRefs.current[flight.card.id] ?? stockPileRef.current;
          return { ...flight, destination: target ? rectFor(target) : flight.center };
        }),
      } : null);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [shuffleAnimation?.phase, game.tableau, game.stock]);

  useEffect(() => {
    if (shuffleAnimation?.phase !== 'scatter') return;
    const timer = window.setTimeout(() => setShuffleAnimation(null), 650);
    return () => window.clearTimeout(timer);
  }, [shuffleAnimation?.phase]);

  function showHintArrow(sourceKey: string, destinationKey: string) {
    window.requestAnimationFrame(() => {
      const canvas = canvasRef.current;
      const source = cardRefs.current[sourceKey];
      const destination = cardRefs.current[destinationKey];
      if (!canvas || !source || !destination) return;
      const canvasRect = canvas.getBoundingClientRect();
      const center = (element: HTMLElement) => { const rect = element.getBoundingClientRect(); return { x: rect.left - canvasRect.left + rect.width / 2, y: rect.top - canvasRect.top + rect.height / 2 }; };
      setHintArrow({ from: center(source), to: center(destination) });
      window.setTimeout(() => setHintArrow(null), 1100);
    });
  }

  useEffect(() => { if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js'); }, []);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
      if (saved && typeof saved === 'object') setSettings({ ...DEFAULT_SETTINGS, ...saved, themeId: typeof saved.themeId === 'string' && themeMap.has(saved.themeId) ? saved.themeId : DEFAULT_SETTINGS.themeId, interactionMode: saved.interactionMode === 'drag' ? 'drag' : 'click' });
    } catch { /* Use defaults when settings cannot be read. */ }
  }, []);
  useEffect(() => { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }, [settings]);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PERSONAL_BESTS_KEY) || '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        const valid: Record<string, number> = {};
        for (const item of levels) {
          const score = saved[item.id];
          if (Number.isSafeInteger(score) && score >= 0) valid[item.id] = score;
        }
        setPersonalBests(valid);
      }
    } catch { /* Ignore malformed local personal-best data. */ }
    setPersonalBestsReady(true);
  }, []);
  useEffect(() => { if (personalBestsReady) localStorage.setItem(PERSONAL_BESTS_KEY, JSON.stringify(personalBests)); }, [personalBests, personalBestsReady]);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
      const savedLevel = levels.find((item) => item.id === saved?.levelId);
      if ((saved?.schemaVersion === 5 || saved?.schemaVersion === 6) && savedLevel && saved?.game) { setLevel(savedLevel); setGame(normalizeGame(saved.game, savedLevel)); }
      else setGame(makeGame(randomSeed(), levels[0]));
    } catch { setGame(makeGame(randomSeed(), levels[0])); }
    setSaveReady(true);
  }, []);
  useEffect(() => { if (saveReady) localStorage.setItem(SAVE_KEY, JSON.stringify({ schemaVersion: 6, levelId: level.id, updatedAt: new Date().toISOString(), game })); }, [game, level, saveReady]);
  useEffect(() => {
    if (!saveReady || !personalBestsReady || !isComplete) return;
    const previousBest = personalBests[level.id];
    const isNewBest = previousBest === undefined || game.moves < previousBest;
    setClearBest((current) => current?.levelId === level.id && current.moves === game.moves
      ? current
      : { levelId: level.id, moves: game.moves, isNewBest, previousBest });
    if (isNewBest) setPersonalBests((current) => ({ ...current, [level.id]: game.moves }));
  }, [game.moves, isComplete, level.id, personalBestsReady, saveReady]);

  function select(source: Source, cardIndex?: number) {
    const column = source === 'waste' ? null : game.tableau[source];
    const index = source === 'waste' ? undefined : cardIndex;
    const card = source === 'waste' ? game.waste.at(-1) : column?.[index ?? column.length - 1];
    if (!card || isComplete) return;
    const stackStart = source === 'waste' ? null : card.type === 'category' ? (index ?? column!.length - 1) : column!.findIndex((item) => item.faceUp);
    // The waste card is always a new source selection, never a move destination.
    // This lets players switch from a selected tableau stack to the waste card
    // without triggering a category validation error.
    if (source === 'waste' && selectedColumn !== 'waste') {
      setSelectedColumn('waste'); setSelectedStart(null); setMessage(`“${card.label}” selected.`);
      return;
    }
    if (selectedColumn === source) { setSelectedColumn(null); setSelectedStart(null); setMessage('Card selection cleared.'); return; }
    if (selectedCards.length > 0 && source !== selectedColumn && card.type === 'category') {
      const sameCategory = selectedCards.every((item) => item.categoryId === card.categoryId);
      setMessage(sameCategory && selectedCards.every((item) => item.type === 'word') ? 'Not allowed' : 'Wrong category');
      wrongCategory(sameCategory && selectedCards.every((item) => item.type === 'word') ? 'Not allowed' : 'Wrong category');
      return;
    }
    if (selectedCards.length > 0 && source !== selectedColumn && card.type === 'word' && (selectedCards.some((item) => item.categoryId !== card.categoryId) || selectedCards.some((item) => item.type !== 'word') && selectedCards.length > 1)) { setMessage('Wrong category'); wrongCategory(); return; }
    if (selectedCards.length === 1 && selectedCards[0].type === 'category' && card.type === 'word' && selectedCards[0].categoryId === card.categoryId && !settings.allowCategoryStack) { setMessage('Not allowed'); wrongCategory('Not allowed'); return; }
    const canStackSelected = selectedCards.length > 0 && (selectedCards.every((item) => item.type === 'word') || (settings.allowCategoryStack && selectedCards.length === 1 && selectedCards[0].type === 'category'));
    if (canStackSelected && card.type === 'word' && selectedCards[0].categoryId === card.categoryId && source !== selectedColumn && source !== 'waste') { stackWord(source); return; }
    setSelectedColumn(source); setSelectedStart(stackStart); setMessage(`“${card.label}” and every open card in this stack selected.`);
  }

  function beginDragSelect(source: Source, cardIndex?: number) {
    const column = source === 'waste' ? null : game.tableau[source];
    const index = source === 'waste' ? undefined : cardIndex;
    const card = source === 'waste' ? game.waste.at(-1) : column?.[index ?? column.length - 1];
    if (!card || isComplete) return;
    const stackStart = source === 'waste' ? null : card.type === 'category' ? (index ?? column!.length - 1) : column!.findIndex((item) => item.faceUp);
    setSelectedColumn(source); setSelectedStart(stackStart); setMessage(`“${card.label}” and every open card in this stack selected.`);
  }

  function stackWord(destination: number) {
    if (selectedColumn === null || selectedCards.length === 0 || (selectedCards.some((card) => card.type !== 'word') && !(selectedCards.length === 1 && selectedCards[0].type === 'category')) || destination === selectedColumn) return;
    const target = game.tableau[destination].at(-1);
    if (!target || target.type !== 'word' || target.categoryId !== selectedCards[0].categoryId) { setMessage('Words may only stack on a word from the same category.'); wrongCategory(); return; }
    const cards = selectedCards;
    dismissNoMoveNotice();
    setGame((current) => ({ ...current,
      tableau: current.tableau.map((column, index) => index === destination ? [...column, ...cards.map((card) => ({ ...card, faceUp: true }))] : index === selectedColumn ? revealTop(column.slice(0, selectedStart ?? column.length - 1)) : column),
      waste: selectedColumn === 'waste' ? current.waste.slice(0, -1) : current.waste,
      moves: current.moves + 1, history: [...current.history, { kind: 'stack', from: selectedColumn, fromIndex: selectedStart ?? undefined, to: destination, cards, drawCycleBefore: current.drawCycle }],
      drawCycle: { ...current.drawCycle, hadLegalMove: true, deadEnd: false },
    }));
    setSelectedColumn(null); setSelectedStart(null); setMessage(selectedCards[0].type === 'category' ? 'Category card stacked on its matching word.' : 'Matched cards stacked together — a new card is uncovered.');
  }

  function moveToEmptyColumn(destination: number) {
    if (selectedColumn === null || selectedCards.length === 0 || game.tableau[destination].length > 0 || destination === selectedColumn) return;
    const cards = selectedCards;
    dismissNoMoveNotice();
    setGame((current) => ({ ...current,
      tableau: current.tableau.map((column, index) => index === destination ? cards.map((card) => ({ ...card, faceUp: true })) : index === selectedColumn ? revealTop(column.slice(0, selectedStart ?? column.length - 1)) : column),
      waste: selectedColumn === 'waste' ? current.waste.slice(0, -1) : current.waste,
      moves: current.moves + 1, history: [...current.history, { kind: 'stack', from: selectedColumn, fromIndex: selectedStart ?? undefined, to: destination, cards, drawCycleBefore: current.drawCycle }],
      drawCycle: { ...current.drawCycle, hadLegalMove: true, deadEnd: false },
    }));
    setSelectedColumn(null); setSelectedStart(null); setMessage('The open substack moved to the empty column.');
  }

  function moveToFoundation(slot: number) {
    if (selectedColumn === null || !selected) { setMessage('Choose an uncovered card first.'); return; }
    const foundation = game.foundations[slot];
    if (selected.type === 'category') {
      if (selectedCards.length !== 1) { setMessage('Move the category card by itself to its foundation.'); return; }
      if (foundation) { setMessage('That foundation already holds a category card.'); wrongCategory(); return; }
      if (game.foundations.includes(selected.categoryId)) { setMessage('That category has already been placed.'); return; }
      dismissNoMoveNotice();
      setGame((current) => ({ ...current,
        tableau: current.tableau.map((column, index) => index === selectedColumn ? revealTop(column.slice(0, selectedStart ?? column.length - 1)) : column),
        waste: selectedColumn === 'waste' ? current.waste.slice(0, -1) : current.waste,
        foundations: current.foundations.map((id, index) => index === slot ? selected.categoryId : id), moves: current.moves + 1, history: [...current.history, { kind: 'foundation', from: selectedColumn, fromIndex: selectedStart ?? undefined, to: slot, cards: selectedCards, drawCycleBefore: current.drawCycle }],
        drawCycle: { ...current.drawCycle, hadLegalMove: true, deadEnd: false },
      }));
      setSelectedColumn(null); setSelectedStart(null); setMessage(`${selected.label} is ready to receive matching words.`); return;
    }
    if (selectedCards.some((card) => card.type !== 'word' || card.categoryId !== selected.categoryId) || foundation !== selected.categoryId) { setMessage('These cards need their matching category foundation first.'); wrongCategory(); return; }
    const categoryComplete = currentCompletedCount(selected.categoryId) + selectedCards.length >= (categoryTotals.get(selected.categoryId) ?? 0);
    dismissNoMoveNotice();
    setGame((current) => ({ ...current,
      tableau: current.tableau.map((column, index) => index === selectedColumn ? revealTop(column.slice(0, selectedStart ?? column.length - 1)) : column),
      waste: selectedColumn === 'waste' ? current.waste.slice(0, -1) : current.waste,
      foundations: categoryComplete ? current.foundations.map((id, index) => index === slot ? null : id) : current.foundations,
      completed: { ...current.completed, [selected.categoryId]: [...current.completed[selected.categoryId], ...selectedCards.map((card) => card.label)] }, moves: current.moves + 1, history: [...current.history, { kind: 'foundation', from: selectedColumn, fromIndex: selectedStart ?? undefined, to: slot, cards: selectedCards, drawCycleBefore: current.drawCycle }],
      drawCycle: { ...current.drawCycle, hadLegalMove: true, deadEnd: false },
    }));
    setSelectedColumn(null); setSelectedStart(null);
    if (categoryComplete) { setCelebratingSlot(slot); setCelebratingCategory(selected.categoryId); window.setTimeout(() => { setCelebratingSlot(null); setCelebratingCategory(null); }, 1100); }
    setMessage(categoryComplete ? `${categories.get(foundation)!.name} is complete!` : `${selectedCards.length} matching cards added to ${categories.get(foundation)!.name}.`);
  }

  function drawCard() {
    const next = game.stock.at(-1);
    if (!next) { setMessage('The draw pile is empty.'); return; }
    dismissNoMoveNotice();
    setGame((current) => {
      const stock = current.stock.slice(0, -1);
      const waste = [...current.waste, { ...next, faceUp: true }];
      const partialGame = { ...current, stock, waste };
      const drawsRemaining = Math.max(0, current.drawCycle.drawsRemaining - 1);
      const hadLegalMove = current.drawCycle.hadLegalMove || hasLegalMove(partialGame, settings.allowCategoryStack);
      const deadEnd = drawsRemaining === 0 && !hadLegalMove;
      return { ...partialGame, moves: current.moves + 1, history: [...current.history, { kind: 'draw', from: 'stock', cards: [next], drawCycleBefore: current.drawCycle }], drawCycle: { drawsRemaining, hadLegalMove, deadEnd, cycleId: current.drawCycle.cycleId } };
    });
    setSelectedColumn(null); setSelectedStart(null); setMessage(`“${next.label}” is open. Move it when you can, or draw the next card.`);
  }

  function redeal() {
    if (game.stock.length > 0 || game.waste.length === 0 || isComplete) return;
    const cards = game.waste;
    dismissNoMoveNotice(`${game.drawCycle.cycleId + 1}:current`);
    setGame((current) => ({ ...current, stock: [...cards].reverse().map((card) => ({ ...card, faceUp: false })), waste: [], moves: current.moves + 1, history: [...current.history, { kind: 'redeal', from: 'stock', cards, drawCycleBefore: current.drawCycle }], drawCycle: { drawsRemaining: cards.length, hadLegalMove: false, deadEnd: false, cycleId: current.drawCycle.cycleId + 1 } }));
    setSelectedColumn(null); setSelectedStart(null); setMessage('Waste pile redealt into the stock.');
  }

  function createFlights(cards: Card[]) {
    const canvas = canvasRef.current;
    if (!canvas) return [];
    const canvasRect = canvas.getBoundingClientRect();
    const rectFor = (element: HTMLElement): FlightRect => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left - canvasRect.left, top: rect.top - canvasRect.top, width: rect.width, height: rect.height };
    };
    const stockIds = new Set(game.stock.map((card) => card.id));
    const wasteIds = new Set(game.waste.map((card) => card.id));
    return cards.flatMap((card, index) => {
      const source = cardRefs.current[card.id] ?? (stockIds.has(card.id) ? stockPileRef.current : null) ?? (wasteIds.has(card.id) ? wastePileRef.current : null) ?? stockPileRef.current ?? wastePileRef.current;
      if (!source) return [];
      const original = rectFor(source);
      const pileOffset = (stockIds.has(card.id) ? (index % 5) : wasteIds.has(card.id) ? (index % 3) : 0) * 1.5;
      const from = { ...original, left: original.left + pileOffset, top: original.top + pileOffset };
      const angle = index * 2.399;
      const radius = 5 + (index % 7) * 4;
      const center = { ...from, left: canvasRect.width / 2 - from.width / 2 + Math.cos(angle) * radius, top: canvasRect.height * .49 - from.height / 2 + Math.sin(angle) * radius };
      return [{ card: { ...card }, from, center, turn: ((index % 2 ? 1 : -1) * (12 + (index % 6) * 5)) }];
    });
  }

  function shuffleRemainingCards() {
    if (!game.drawCycle.deadEnd || isComplete) return;
    const cards = [...game.tableau.flat().filter((card) => !card.faceUp), ...game.stock, ...game.waste];
    const shuffledCards = shuffled(cards.map((card) => ({ ...card, faceUp: false })), randomSeed());
    let cursor = 0;
    const tableau = game.tableau.map((column) => {
      const hiddenCount = column.filter((card) => !card.faceUp).length;
      const hiddenCards = shuffledCards.slice(cursor, cursor + hiddenCount);
      cursor += hiddenCount;
      return [...hiddenCards, ...column.filter((card) => card.faceUp)];
    });
    const stock = shuffledCards.slice(cursor);
    dismissNoMoveNotice(`${game.drawCycle.cycleId + 1}:current`);
    setSelectedColumn(null); setSelectedStart(null); setMessage('Unfinished cards shuffled into a fresh layout.');
    if (settings.reducedMotion) {
      setGame((current) => ({ ...current, tableau, stock, waste: [], moves: current.moves + 20, history: [...current.history, { kind: 'shuffle', from: 'stock', cards: [], moveCost: 20, previousLayout: { tableau: current.tableau, stock: current.stock, waste: current.waste }, drawCycleBefore: current.drawCycle }], drawCycle: { drawsRemaining: stock.length, hadLegalMove: false, deadEnd: false, cycleId: current.drawCycle.cycleId + 1 } }));
      return;
    }

    const flights = createFlights(cards);
    if (!flights.length) {
      setGame((current) => ({ ...current, tableau, stock, waste: [], moves: current.moves + 20, history: [...current.history, { kind: 'shuffle', from: 'stock', cards: [], moveCost: 20, previousLayout: { tableau: current.tableau, stock: current.stock, waste: current.waste }, drawCycleBefore: current.drawCycle }], drawCycle: { drawsRemaining: stock.length, hadLegalMove: false, deadEnd: false, cycleId: current.drawCycle.cycleId + 1 } }));
      return;
    }
    setShuffleAnimation({ kind: 'shuffle', phase: 'source', cards: flights });
    window.requestAnimationFrame(() => setShuffleAnimation((current) => current ? { ...current, phase: 'gather' } : null));
    window.setTimeout(() => {
      setGame((current) => ({ ...current, tableau, stock, waste: [], moves: current.moves + 20, history: [...current.history, { kind: 'shuffle', from: 'stock', cards: [], moveCost: 20, previousLayout: { tableau: current.tableau, stock: current.stock, waste: current.waste }, drawCycleBefore: current.drawCycle }], drawCycle: { drawsRemaining: stock.length, hadLegalMove: false, deadEnd: false, cycleId: current.drawCycle.cycleId + 1 } }));
      setShuffleAnimation((current) => current ? { ...current, phase: 'mix' } : null);
    }, 540);
  }

  function freeOneFaceDownCardPerPile() {
    if (!game.drawCycle.deadEnd || isComplete) return;
    const seed = randomSeed();
    const cards = game.tableau.flatMap((column, index) => {
      const hidden = column.filter((card) => !card.faceUp);
      const selected = shuffled(hidden, seed + index * 7919)[0];
      return selected ? [selected] : [];
    });
    if (!cards.length) return;
    const ids = new Set(cards.map((card) => card.id));
    const tableau = game.tableau.map((column) => column.filter((card) => !ids.has(card.id)));
    const stock = [...game.stock, ...cards.map((card) => ({ ...card, faceUp: false }))];
    const applyLifeline = () => setGame((current) => ({
      ...current,
      tableau,
      stock,
      moves: current.moves + 20,
      history: [...current.history, { kind: 'lifeline', from: 'stock', cards, moveCost: 20, previousLayout: { tableau: current.tableau, stock: current.stock, waste: current.waste }, drawCycleBefore: current.drawCycle }],
      drawCycle: { drawsRemaining: stock.length, hadLegalMove: false, deadEnd: false, cycleId: current.drawCycle.cycleId + 1 },
    }));

    dismissNoMoveNotice(`${game.drawCycle.cycleId + 1}:current`);
    setSelectedColumn(null); setSelectedStart(null); setMessage('One hidden card from each pile moved to the stock.');
    if (settings.reducedMotion) { applyLifeline(); return; }
    const flights = createFlights(cards);
    if (!flights.length) { applyLifeline(); return; }
    setShuffleAnimation({ kind: 'lifeline', phase: 'source', cards: flights });
    window.requestAnimationFrame(() => setShuffleAnimation((current) => current ? { ...current, phase: 'gather' } : null));
    window.setTimeout(() => {
      applyLifeline();
      setShuffleAnimation((current) => current ? { ...current, phase: 'mix' } : null);
    }, 540);
  }

  function undo() {
    const latest = game.history.at(-1);
    if (!latest) { setMessage('There is no move to undo yet.'); return; }
    const previousCycle = latest.drawCycleBefore ?? game.drawCycle;
    dismissNoMoveNotice(`${previousCycle.cycleId}:${previousCycle.deadEnd ? 'full-cycle' : 'current'}`);
    setGame((current) => ({ ...current,
      tableau: latest.kind === 'shuffle' || latest.kind === 'lifeline' ? latest.previousLayout?.tableau ?? current.tableau : current.tableau.map((column, index) => index === latest.from ? restoreToColumn(column, latest.cards, latest.fromIndex) : latest.kind === 'stack' && index === latest.to ? column.slice(0, -latest.cards.length) : column),
      stock: latest.kind === 'shuffle' || latest.kind === 'lifeline' ? latest.previousLayout?.stock ?? current.stock : latest.kind === 'draw' ? [...current.stock, ...latest.cards.map((card) => ({ ...card, faceUp: false }))] : latest.kind === 'redeal' ? [] : current.stock,
      waste: latest.kind === 'shuffle' || latest.kind === 'lifeline' ? latest.previousLayout?.waste ?? current.waste : latest.kind === 'draw' ? current.waste.slice(0, -latest.cards.length) : latest.kind === 'redeal' ? latest.cards : latest.from === 'waste' ? [...current.waste, ...latest.cards.map((card) => ({ ...card, faceUp: true }))] : current.waste,
      foundations: latest.kind === 'foundation' ? latest.cards[0].type === 'category' ? current.foundations.map((id, index) => index === latest.to ? null : id) : current.foundations.map((id, index) => index === latest.to && id === null ? latest.cards[0].categoryId : id) : current.foundations,
      completed: latest.kind === 'foundation' && latest.cards[0].type === 'word' ? { ...current.completed, [latest.cards[0].categoryId]: current.completed[latest.cards[0].categoryId].slice(0, -latest.cards.length) } : current.completed,
      moves: Math.max(0, current.moves - (latest.moveCost ?? 1)), history: current.history.slice(0, -1), drawCycle: latest.drawCycleBefore ?? current.drawCycle,
    }));
    setSelectedColumn(null); setSelectedStart(null); setMessage('Last move undone.');
  }

  function hint() {
    if (isComplete) return;
    dismissNoMoveNotice();
    setGame((current) => ({ ...current, moves: current.moves + 1 }));
    const wasteCard = game.waste.at(-1);
    if (wasteCard) {
      if (wasteCard.type === 'category' && game.foundations.some((id) => id === null)) { const slot = game.foundations.findIndex((id) => id === null); setSelectedColumn('waste'); setMessage('Hint: move this category card to an empty foundation.'); showHintArrow(wasteCard.id, `foundation-${slot}`); return; }
      if (wasteCard.type === 'word' && game.foundations.includes(wasteCard.categoryId)) { const slot = game.foundations.findIndex((id) => id === wasteCard.categoryId); setSelectedColumn('waste'); setMessage(`Hint: “${wasteCard.label}” can move to its category foundation.`); showHintArrow(wasteCard.id, `foundation-${slot}`); return; }
    }
    const categoryColumn = game.tableau.findIndex((column) => column.at(-1)?.type === 'category');
    if (categoryColumn !== -1 && game.foundations.some((id) => id === null)) { const slot = game.foundations.findIndex((id) => id === null); setSelectedColumn(categoryColumn); setMessage('Hint: move this category card to an empty foundation.'); showHintArrow(game.tableau[categoryColumn].at(-1)!.id, `foundation-${slot}`); return; }
    const wordColumn = game.tableau.findIndex((column) => { const card = column.at(-1); return card?.type === 'word' && game.foundations.includes(card.categoryId); });
    if (wordColumn !== -1) { const card = game.tableau[wordColumn].at(-1)!; const slot = game.foundations.findIndex((id) => id === card.categoryId); setSelectedColumn(wordColumn); setMessage(`Hint: “${card.label}” can move to its category foundation.`); showHintArrow(card.id, `foundation-${slot}`); return; }
    for (let from = 0; from < game.tableau.length; from += 1) {
      const source = game.tableau[from].at(-1);
      if (!source || source.type !== 'word') continue;
      const destination = game.tableau.find((column, index) => index !== from && column.at(-1)?.type === 'word' && column.at(-1)!.categoryId === source.categoryId);
      if (destination) { const destinationCard = destination.at(-1)!; setSelectedColumn(from); setMessage(`Hint: stack “${source.label}” with its matching category.`); showHintArrow(source.id, destinationCard.id); return; }
    }
    setMessage('Hint: look for two uncovered words that belong together and stack one on the other.');
  }

  function restart() { dismissNoMoveNotice('0:current'); setClearBest(null); setGame(makeGame(randomSeed(), level)); setSelectedColumn(null); setSelectedStart(null); setMessage('New deal: uncover a category card or match two related words.'); }

  function currentCompletedCount(categoryId: string) {
    return game.completed[categoryId]?.length ?? 0;
  }

  function chooseLevel(nextLevel: typeof levels[number]) {
    dismissNoMoveNotice('0:current');
    setClearBest(null); setLevel(nextLevel); setGame(makeGame(randomSeed(), nextLevel)); setSelectedColumn(null); setSelectedStart(null); setCelebratingSlot(null); setCelebratingCategory(null); setShowLevels(false); setMessage(`Level ${nextLevel.difficulty} ready.`);
  }

  function goToNextLevel() {
    const currentIndex = levels.findIndex((item) => item.id === level.id);
    chooseLevel(levels[currentIndex + 1] ?? levels[0]);
  }

  function boardCardVisual(categoryId: string, label: string, type: Card['type']) {
    return resolveCardVisual(categories.get(categoryId), label, type === 'category', failedImages);
  }

  return <main className="app-shell" style={{ '--theme-canvas-start': theme.colors.canvasStart, '--theme-canvas-end': theme.colors.canvasEnd } as CSSProperties}><section
    ref={canvasRef}
    className={`game-canvas theme-${theme.id} interaction-${settings.interactionMode} ${settings.reducedMotion ? 'reduced-motion' : ''} ${shuffleAnimation ? 'shuffle-active' : ''}`}
    style={{
      '--theme-canvas-start': theme.colors.canvasStart,
      '--theme-canvas-end': theme.colors.canvasEnd,
      '--theme-word-front': theme.colors.wordFront,
      '--theme-category-front': theme.colors.categoryFront,
      '--theme-card-back': theme.colors.cardBack,
      '--theme-card-back-stripe': theme.colors.cardBackStripe,
      '--theme-word-text': theme.colors.wordText,
      '--theme-category-text': theme.colors.categoryText,
      '--theme-card-border': theme.colors.cardBorder,
      '--theme-selected-border': theme.colors.selectedBorder,
      '--theme-ui-text': theme.colors.uiText,
      '--theme-ui-muted': theme.colors.uiMuted,
      '--theme-ui-surface': theme.colors.uiSurface,
      '--theme-ui-raised': theme.colors.uiRaised,
      '--theme-ui-raised-text': theme.colors.uiRaisedText,
      '--theme-ui-border': theme.colors.uiBorder,
      '--theme-ui-accent': theme.colors.uiAccent,
      '--theme-ui-accent-text': theme.colors.uiAccentText,
      '--theme-card-border-width': `${theme.cards.borderWidth}px`,
      '--theme-card-radius': `${theme.cards.borderRadius}px`,
    } as CSSProperties}
    aria-label="Solitaire Associations game board"
    onPointerDownCapture={() => { lastTouchDrop.current = 0; }}
    onClickCapture={(event) => {
      if (event.detail && lastTouchDrop.current && performance.now() - lastTouchDrop.current < 500) {
        event.preventDefault();
        event.stopPropagation();
        lastTouchDrop.current = 0;
      }
    }}
    onErrorCapture={(event) => {
      if (!(event.target instanceof HTMLImageElement)) return;
      const source = event.target.getAttribute('src');
      if (source) setFailedImages((current) => current.has(source) ? current : new Set([...current, source]));
    }}
  >
    <header className="topbar"><button className="level-select top-level" onClick={() => setShowLevels((open) => !open)} aria-expanded={showLevels}>Level {level.difficulty} - {level.cardCount} cards</button><div className="topbar-right"><button className="top-action icon-action" onClick={hint} disabled={isComplete} aria-label="Hint" title="Hint"><span aria-hidden="true">💡</span></button><button className="top-action icon-action" onClick={undo} disabled={game.history.length === 0} aria-label="Undo" title="Undo"><img className="undo-icon" src="/undo-icon.png" alt="" aria-hidden="true" /></button><button className="restart icon-action" onClick={restart} aria-label="Restart level" title="Restart"><img className="restart-icon" src="/restart-icon.png" alt="" aria-hidden="true" /></button><button className="top-action icon-action settings-action" onClick={() => setShowSettings((open) => !open)} aria-expanded={showSettings} aria-label="Settings" title="Settings"><span aria-hidden="true">⚙︎</span></button></div>
    {showSettings && <section className="settings-panel" aria-label="Game settings"><div className="settings-heading"><strong>Settings</strong><button onClick={() => setShowSettings(false)} aria-label="Close settings">×</button></div><label><span>Theme</span><select value={settings.themeId} onChange={(event) => setSettings((current) => ({ ...current, themeId: event.target.value }))}>{themes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label><span>Interaction</span><select value={settings.interactionMode} onChange={(event) => setSettings((current) => ({ ...current, interactionMode: event.target.value === 'drag' ? 'drag' : 'click' }))}><option value="click">Click</option><option value="drag">Drag &amp; drop</option></select></label><label><span>Reduced motion</span><input type="checkbox" checked={settings.reducedMotion} onChange={(event) => setSettings((current) => ({ ...current, reducedMotion: event.target.checked }))} /></label><label><span>Show stock count</span><input type="checkbox" checked={settings.showStockCount} onChange={(event) => setSettings((current) => ({ ...current, showStockCount: event.target.checked }))} /></label><label><span>Allow category stacking</span><input type="checkbox" checked={settings.allowCategoryStack} onChange={(event) => setSettings((current) => ({ ...current, allowCategoryStack: event.target.checked }))} /></label></section>}
    </header>
    <p className="message" role="status" aria-live="polite" aria-atomic="true">{message}</p>
    {flash && <div className="flash-message" role="alert">{flash}</div>}
    {hintArrow && <svg className="hint-arrow-overlay" viewBox={`0 0 ${canvasRef.current?.clientWidth ?? 1} ${canvasRef.current?.clientHeight ?? 1}`} aria-hidden="true"><defs><marker id="hint-arrowhead" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L0,6 L7,3 z" /></marker></defs><path className="hint-arrow-path" d={`M ${hintArrow.from.x} ${hintArrow.from.y} Q ${(hintArrow.from.x + hintArrow.to.x) / 2 + 30} ${(hintArrow.from.y + hintArrow.to.y) / 2 - 35} ${hintArrow.to.x} ${hintArrow.to.y}`} markerEnd="url(#hint-arrowhead)" /></svg>}
    {touchDrag && (() => {
      const { card, x, y } = touchDrag;
      const visual = boardCardVisual(card.categoryId, card.label, card.type);
      return <div className={`touch-drag-ghost word-card ${card.type} uncovered full ${labelSizeClass(card.label)}`} style={{ left: x, top: y }} aria-hidden="true">
        <CardFace visual={visual} category={card.type === 'category'} />
      </div>;
    })()}
    {shuffleAnimation && <div className={`shuffle-flight-layer ${shuffleAnimation.kind}`} data-phase={shuffleAnimation.phase} aria-hidden="true">{shuffleAnimation.cards.map((flight, index) => {
      const target = shuffleAnimation.phase === 'scatter' ? flight.destination ?? flight.center : flight.center;
      const startCenterX = flight.from.left + flight.from.width / 2;
      const startCenterY = flight.from.top + flight.from.height / 2;
      const targetCenterX = target.left + target.width / 2;
      const targetCenterY = target.top + target.height / 2;
      const mixing = shuffleAnimation.phase === 'mix';
      const mixX = mixing ? Math.cos(index * 2.399) * 12 : 0;
      const mixY = mixing ? Math.sin(index * 2.399) * 12 : 0;
      const dx = shuffleAnimation.phase === 'source' ? 0 : targetCenterX - startCenterX + mixX;
      const dy = shuffleAnimation.phase === 'source' ? 0 : targetCenterY - startCenterY + mixY;
      const scaleX = shuffleAnimation.phase === 'gather' || mixing ? .58 : shuffleAnimation.phase === 'scatter' ? target.width / flight.from.width : 1;
      const scaleY = shuffleAnimation.phase === 'gather' || mixing ? .58 : shuffleAnimation.phase === 'scatter' ? target.height / flight.from.height : 1;
      const turn = shuffleAnimation.phase === 'source' ? 0 : shuffleAnimation.phase === 'scatter' ? 0 : flight.turn + (mixing ? (index % 2 ? 1 : -1) * 30 : 0);
      const visual = flight.card.faceUp ? boardCardVisual(flight.card.categoryId, flight.card.label, flight.card.type) : null;
      return <div key={flight.card.id} className={`word-card shuffle-flight-card ${flight.card.type} ${flight.card.faceUp ? `uncovered full ${labelSizeClass(flight.card.label)}` : 'covered'}`} style={{ left: flight.from.left, top: flight.from.top, width: flight.from.width, height: flight.from.height, transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scaleX}, ${scaleY}) rotate(${turn}deg)`, transitionDuration: shuffleAnimation.phase === 'gather' ? '460ms' : shuffleAnimation.phase === 'scatter' ? '540ms' : '220ms', transitionDelay: shuffleAnimation.phase === 'gather' ? `${(index % 12) * 7}ms` : '0ms' }}>{visual && <CardFace visual={visual} category={flight.card.type === 'category'} />}</div>;
    })}</div>}
    {showLevels && <section ref={levelMenuRef} className="level-menu" aria-label="Choose level">{levels.map((item) => { const cleared = personalBests[item.id] !== undefined; return <button ref={item.id === level.id ? currentLevelRef : undefined} className={`${item.id === level.id ? 'current' : ''} ${cleared ? 'cleared' : ''}`} key={item.id} onClick={() => chooseLevel(item)}><span>Level {item.difficulty}{cleared && <> <b className="level-cleared-check" aria-label="Cleared">✓</b></>}{cleared ? ` (best ${personalBests[item.id]} moves)` : ''}</span><small>{item.cardCount} cards, {item.categoryCount} categories</small></button>; })}</section>}
    {isComplete && <section className="level-complete" aria-live="polite"><span className="complete-sparkle">✦</span><div><strong>Level Cleared!</strong><small>All {level.categoryCount} categories are complete · {game.moves} moves</small>{clearBest?.levelId === level.id && clearBest.moves === game.moves && <small className="level-best-result">{clearBest.isNewBest ? clearBest.previousBest === undefined ? 'First personal best!' : `New personal best! Previous: ${clearBest.previousBest} moves` : `Personal best: ${personalBests[level.id]} moves`}</small>}</div><span className="complete-sparkle">✦</span></section>}
    {isComplete && <button className="next-level-button" onClick={goToNextLevel}>{levels.findIndex((item) => item.id === level.id) === levels.length - 1 ? <>Replay<br />Level 1</> : <>Next<br />Level</>}</button>}
    {showNoMoveNotice && <section className="stuck-panel" role="status" aria-live="polite"><button className="stuck-panel-close" onClick={() => dismissNoMoveNotice()} aria-label="Dismiss no-moves message" title="Dismiss">×</button><strong>{game.drawCycle.deadEnd ? 'No moves this cycle.' : game.stock.length ? 'No match. Open a card.' : game.waste.length ? 'No match. Redeal the waste.' : 'No legal moves. Undo or restart.'}</strong>{game.drawCycle.deadEnd && <div className="stuck-panel-actions"><button className="stuck-panel-action" onClick={shuffleRemainingCards} title="Shuffle the face-down cards, stock, and waste; costs 20 moves">Shuffle hidden · +20</button>{faceDownCardCount > 0 && <button className="stuck-panel-action" onClick={freeOneFaceDownCardPerPile} title="Move one random face-down card from each tableau pile to stock; costs 20 moves">Free 1 per pile · +20</button>}</div>}</section>}
    <div className="play-area">
    <section className="stock-row" aria-label="Draw pile">
      <div className="stock-moves"><span>Moves</span><strong>{game.moves}</strong></div>
    {game.waste.at(-1) ? (() => { const card = game.waste.at(-1)!; const visual = boardCardVisual(card.categoryId, card.label, card.type); return <button ref={(element) => { cardRefs.current[card.id] = element; wastePileRef.current = element; }} data-card-id={card.id} draggable={settings.interactionMode === 'drag' && !isComplete} onPointerDown={(event) => !isComplete && beginTouchDrag(event, card, 'waste')} onDragStart={() => { if (settings.interactionMode === 'drag') beginDragSelect('waste'); }} className={`waste-card ${card.type} ${labelSizeClass(card.label)} ${selectedColumn === 'waste' ? 'selected' : ''} ${shuffleCardIds.has(card.id) ? 'shuffle-moving' : ''}`} onClick={() => select('waste')} disabled={isComplete} aria-label={visual.alt}><CardFace visual={visual} category={card.type === 'category'} /></button>; })() : <div className="waste-empty" ref={(element) => { wastePileRef.current = element; }}>Open a card</div>}
      <button ref={stockPileRef} className={`stock-card ${!game.stock.length && game.waste.length ? 'redeal-card' : ''} ${shuffleAnimation ? 'shuffle-source-hidden' : ''}`} onClick={!game.stock.length && game.waste.length ? redeal : drawCard} disabled={isComplete || (!game.stock.length && !game.waste.length)} aria-label={!game.stock.length && game.waste.length ? 'Redeal waste pile' : 'Open next card'}>{!game.stock.length && game.waste.length ? <span className="redeal-label">Redeal</span> : settings.showStockCount && <span>{game.stock.length}</span>}</button>
    </section>
    <section className="foundation-row" aria-label="Category foundations">{game.foundations.map((categoryId, index) => { const category = categoryId ? categories.get(categoryId) ?? null : null; const completedWords = category ? game.completed[category.id] ?? [] : []; const latestWord = completedWords.at(-1); const latestWordClass = latestWord ? labelSizeClass(latestWord) : ''; const categoryVisual = category ? boardCardVisual(category.id, category.name, 'category') : null; const wordVisual = category && latestWord ? boardCardVisual(category.id, latestWord, 'word') : null; const celebrating = celebratingSlot === index && celebratingCategory ? categories.get(celebratingCategory) : null; return <button ref={(element) => { cardRefs.current[`foundation-${index}`] = element; }} data-foundation-index={index} className={`foundation ${category ? 'occupied' : ''} ${latestWord ? 'stacked' : ''} ${category ? labelSizeClass(category.name) : ''} ${celebrating ? 'completed' : ''}`} key={index} onClick={() => moveToFoundation(index)} onDragOver={(event) => { if (settings.interactionMode === 'drag') event.preventDefault(); }} onDrop={(event) => { if (settings.interactionMode === 'drag') { event.preventDefault(); moveToFoundation(index); } }} disabled={isComplete}>{celebrating ? <><span>✓ {celebrating.name}</span><small>Complete!</small></> : category ? <>{latestWord && wordVisual ? <><span className={`foundation-base`} aria-label={categoryVisual!.alt}><CardFace visual={categoryVisual!} category partial /></span><span className={`foundation-top ${latestWordClass}`} aria-label={wordVisual.alt}><CardFace visual={wordVisual} /><small>{completedWords.length}/{categoryTotals.get(category.id) ?? 0}</small></span></> : <span className={`foundation-alone`} aria-label={categoryVisual!.alt}><CardFace visual={categoryVisual!} category /><small>{completedWords.length}/{categoryTotals.get(category.id) ?? 0}</small></span>}</> : <span>Category</span>}</button>; })}</section>
    <section className="tableau" aria-label="Tableau cards">{game.tableau.map((column, columnIndex) => {
      return <div className="word-column" data-column-index={columnIndex} key={columnIndex} onClick={() => column.length === 0 && moveToEmptyColumn(columnIndex)} onKeyDown={(event) => { if (column.length === 0 && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); moveToEmptyColumn(columnIndex); } }} onDragOver={(event) => { if (settings.interactionMode === 'drag') event.preventDefault(); }} onDrop={(event) => { if (settings.interactionMode === 'drag' && column.length === 0) { event.preventDefault(); moveToEmptyColumn(columnIndex); } }} role={column.length === 0 ? 'button' : undefined} aria-label={column.length === 0 ? `Empty tableau column ${columnIndex + 1}` : undefined} aria-disabled={column.length === 0 ? selectedColumn === null || isComplete : undefined} tabIndex={column.length === 0 ? 0 : undefined}>{column.map((card, cardIndex) => {
        const accessible = card.faceUp;
        const active = selectedColumn === columnIndex && cardIndex >= (selectedStart ?? column.length);
        const fullyShown = cardIndex === column.length - 1;
        const lengthClass = labelSizeClass(card.label);
        const visual = boardCardVisual(card.categoryId, card.label, card.type);
        return <button ref={(element) => { cardRefs.current[card.id] = element; }} data-card-id={card.id} data-card-index={cardIndex} draggable={settings.interactionMode === 'drag' && accessible && !isComplete} onPointerDown={(event) => accessible && !isComplete && beginTouchDrag(event, card, columnIndex, cardIndex)} onDragStart={() => { if (settings.interactionMode === 'drag') beginDragSelect(columnIndex, cardIndex); }} onDragOver={(event) => { if (settings.interactionMode === 'drag') event.preventDefault(); }} onDrop={(event) => { if (settings.interactionMode === 'drag') { event.preventDefault(); select(columnIndex, cardIndex); } }} className={`word-card ${card.type} ${card.faceUp ? 'uncovered' : 'covered'} ${fullyShown ? 'full' : ''} ${lengthClass} ${active ? 'selected' : ''} ${shuffleCardIds.has(card.id) ? 'shuffle-moving' : ''}`} disabled={!accessible || isComplete} key={card.id} onClick={() => select(columnIndex, cardIndex)} aria-label={card.faceUp ? visual.alt : 'Face-down card'}>{card.faceUp ? <CardFace visual={visual} category={card.type === 'category'} partial={!fullyShown} /> : ''}</button>;
      })}</div>;
    })}</section>
    </div>
  </section></main>;
}
