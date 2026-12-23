import { createElement as h, useState } from 'react';

export const categoryGlyphs = {
  palette: '🎨',
  shapes: '◈',
  seasons: '🍃',
  directions: '🧭',
  'card-suits': '🃏',
  'five-senses': '🧍',
  'farm-animals': '🏡',
  weather: '🌦️',
  'musical-instruments': '🎶',
  'body-parts': '🫀',
  breakfast: '🍽️',
  sports: '🏅',
  drinks: '🥤',
};

const geometricGlyphs = {
  '◈': 'diamond-outline', '○': 'circle', '□': 'square', '△': 'triangle',
  '▭': 'rectangle', '★': 'star', '↑': 'north', '↓': 'south', '→': 'east', '←': 'west',
};

/** @param {string} glyph */
export function glyphArtwork(glyph) {
  const geometry = geometricGlyphs[/** @type {keyof typeof geometricGlyphs} */ (glyph)];
  if (geometry) return { geometry };
  const codepoints = [...glyph.replaceAll('\uFE0F', '')].map(char => char.codePointAt(0)?.toString(16));
  return { image: `/assets/glyphs/emoji_u${codepoints.join('_')}.png` };
}

/**
 * @typedef {{name: string, words: string[], visual?: {kind?: string, key?: string},
 * wordVisuals?: Record<string, string>, wordImages?: Record<string, string>, categoryImage?: string}} Category
 * @typedef {{kind: 'text' | 'image' | 'icon', value: string, alt: string}} Visual
 */

/** @param {Category | undefined} category @param {string} label @param {boolean} isCategory @param {Set<string>} [failedImages] @returns {Visual} */
export function resolveCardVisual(category, label, isCategory, failedImages) {
  const key = category?.visual?.key;
  if (category && key && (isCategory || category.words.includes(label))) {
    if (category.visual?.kind === 'image' && category.categoryImage
      && !failedImages?.has(category.categoryImage)
      && category.words.every(word => {
        const source = category.wordImages?.[word];
        return source && !failedImages?.has(source);
      })) {
      const value = isCategory ? category.categoryImage : category.wordImages?.[label];
      if (value) return { kind: 'image', value, alt: label };
    }
    if (category.visual?.kind === 'icon' && Object.hasOwn(categoryGlyphs, key) && category.words.every(word => category.wordVisuals?.[word])) {
      const glyph = isCategory ? categoryGlyphs[/** @type {keyof typeof categoryGlyphs} */ (key)] : category.wordVisuals?.[label];
      if (glyph) return { kind: 'icon', value: glyph, alt: label };
    }
  }
  return { kind: 'text', value: label, alt: label };
}

/** @param {string} label */
export function labelSizeClass(label) {
  return label.length <= 5 ? 'word-short' : label.length <= 7 ? 'word-medium' : '';
}

/** @param {{visual: Visual, category?: boolean, partial?: boolean, relativeAssets?: boolean}} props */
export function CardFace({ visual, category = false, partial = false, relativeAssets = false }) {
  const [failedImage, setFailedImage] = useState('');
  const artwork = visual.kind === 'icon' ? glyphArtwork(visual.value) : {};
  const source = visual.kind === 'image' ? visual.value : artwork.image;
  const showArtwork = !partial && visual.kind !== 'text' && source !== failedImage;
  return h('span', { className: 'card-face' },
    (category || !showArtwork) && h('span', { className: 'face-label' }, visual.alt),
    showArtwork && (source
      ? h('img', {
        className: 'face-art',
        src: relativeAssets ? source.replace(/^\//, './') : source,
        alt: '',
        draggable: false,
        onError: () => setFailedImage(source),
      })
      : h('span', { className: `face-art face-geometry geometry-${artwork.geometry}`, 'aria-hidden': true })),
  );
}
